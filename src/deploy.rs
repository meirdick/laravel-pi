//! `pi:deploy`: build for the Pi, copy the app, and run it as systemd services:
//! the server, the queue worker, and, with the Reverb keys, Reverb.

use std::path::Path;

use laravel::process::{OutputKind, Process};

use crate::remote::{Remote, quote};
use crate::reverb::ReverbKeys;

/// The `.env` the first deploy writes on the Pi. Later deploys keep the Pi's `.env`.
const ENV_TEMPLATE: &str = include_str!("../stubs/env.pi");

/// Points `APP_URL` at this Pi and its `SERVER_PORT`, on every deploy, so a
/// changed port shows in links. An `APP_URL` set by hand, such as a domain, stays.
const APP_URL_SCRIPT: &str = r#"port="$(grep '^SERVER_PORT=' .env | cut -d= -f2)"
url="http://$(hostname).local:${port:-8000}"
if grep -Eq '^APP_URL=(http://[A-Za-z0-9-]+\.local(:[0-9]+)?/?)?$' .env; then
    sed -i "s|^APP_URL=.*|APP_URL=$url|" .env
elif ! grep -q '^APP_URL=' .env; then
    echo "APP_URL=$url" >> .env
fi
"#;

/// What to deploy, and where.
#[derive(Debug, Clone)]
pub struct Plan {
    /// Binary name, from the app's `Cargo.toml` (`target/<triple>/release/<app>`).
    pub app: String,
    /// App name for humans (`APP_NAME`).
    pub name: String,
    pub remote: Remote,
    /// Folder on the Pi. Empty: `~/<app>`.
    pub dir: String,
    pub target: String,
    /// The Reverb keys from this computer's `.env`. The deploy copies them to
    /// the Pi, so they match the key Vite builds into the pages.
    pub reverb: Option<ReverbKeys>,
}

impl Plan {
    pub fn binary(&self) -> String {
        format!("target/{}/release/{}", self.target, self.app)
    }

    /// The service names: `<app>` (server) and `<app>-worker`.
    pub fn units(&self) -> (String, String) {
        (self.app.clone(), format!("{}-worker", self.app))
    }

    /// The Reverb service: `<app>-reverb`.
    pub fn reverb_unit(&self) -> String {
        format!("{}-reverb", self.app)
    }
}

/// Run a local build step and show its output.
pub async fn local(args: &[&str]) -> laravel::Result<()> {
    let result = Process::new(args.to_vec())
        .forever()
        .on_output(|output| match output.kind() {
            OutputKind::Stdout => print!("{}", output.text()),
            OutputKind::Stderr => eprint!("{}", output.text()),
        })
        .run()
        .await?;
    if result.failed() {
        return Err(laravel::Error::msg(format!("`{}` failed", args.join(" "))));
    }
    Ok(())
}

/// `true` when a program is on PATH.
pub async fn installed(program: &str, version_flag: &str) -> bool {
    Process::new([program, version_flag])
        .run()
        .await
        .is_ok_and(|r| r.successful())
}

/// The cross-compile command: `cargo zigbuild` if installed, else `cross`.
pub async fn build_command(target: &str) -> laravel::Result<Vec<String>> {
    if installed("cargo-zigbuild", "--version").await {
        return Ok(["cargo", "zigbuild", "--release", "--target", target]
            .map(str::to_owned)
            .to_vec());
    }
    if installed("cross", "--version").await {
        return Ok(["cross", "build", "--release", "--target", target]
            .map(str::to_owned)
            .to_vec());
    }
    Err(laravel::Error::msg(format!(
        "no cross-compiler found. Install one:\n  cargo install cargo-zigbuild   # also needs zig (https://ziglang.org)\n  rustup target add {target}"
    )))
}

/// The binary name from the app's `Cargo.toml`: `[[bin]] name`, else `[package] name`.
pub fn binary_name(manifest: &str) -> Option<String> {
    let mut section = "";
    let mut package = None;
    let mut bin = None;
    for line in manifest.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            section = line;
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if key.trim() != "name" {
            continue;
        }
        let value = value.trim().trim_matches('"').to_owned();
        match section {
            "[package]" => package = package.or(Some(value)),
            "[[bin]]" => bin = bin.or(Some(value)),
            _ => {}
        }
    }
    bin.or(package)
}

/// Copy the build, the public assets, the views, and `diagram.json` to the Pi.
pub async fn upload(plan: &Plan, dir: &str) -> laravel::Result<()> {
    plan.remote
        .output(&format!(
            "mkdir -p {d}/storage {d}/resources {d}/public",
            d = quote(dir)
        ))
        .await?;
    // Keep files the new build dropped: the old server and open pages may
    // still ask for them. `install_script` removes them after the restart.
    if Path::new("public").is_dir() {
        plan.remote
            .sync("public/", &format!("{dir}/public/"), false)
            .await?;
    }
    if Path::new("resources/views").is_dir() {
        plan.remote
            .sync("resources/views/", &format!("{dir}/resources/views/"), true)
            .await?;
    }
    if Path::new("diagram.json").is_file() {
        plan.remote
            .sync("diagram.json", &format!("{dir}/diagram.json"), false)
            .await?;
    }
    plan.remote
        .sync(&plan.binary(), &format!("{dir}/{}.new", plan.app), false)
        .await?;
    Ok(())
}

/// Every file in `public/`, relative to it, such as `build/assets/app-1.js`.
/// `None` when the app has no `public/` folder.
pub fn public_files(public: &Path) -> Option<Vec<String>> {
    fn walk(dir: &Path, prefix: &str, files: &mut Vec<String>) -> std::io::Result<()> {
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
            if entry.file_type()?.is_dir() {
                walk(&entry.path(), &format!("{name}/"), files)?;
            } else {
                files.push(name);
            }
        }
        Ok(())
    }
    let mut files = Vec::new();
    walk(public, "", &mut files).ok()?;
    files.sort();
    Some(files)
}

/// The script that installs and starts the app on the Pi.
///
/// It keeps the Pi's `.env`, adds an access code and trusted hosts, runs
/// migrations, writes the systemd units, and restarts them. A binary with
/// `reverb:start` and a `.env` with `REVERB_APP_KEY` also get a Reverb unit.
/// Once the new server runs, it removes the files in `public/` that are not
/// in `public` (the app's own [`public_files`]).
pub fn install_script(plan: &Plan, dir: &str, public: Option<&[String]>) -> String {
    let (server, worker) = plan.units();
    let prune = public.map_or_else(String::new, |files| {
        format!(
            r#"# The new server runs: remove the public files the new build no longer has.
if [ -d public ]; then
    find public -type f | sed 's|^public/||' | sort > .public-now
    sort > .public-keep <<'KEEP'
{}
KEEP
    comm -23 .public-now .public-keep | while IFS= read -r file; do rm -f -- "public/$file"; done
    rm -f .public-now .public-keep
    find public -mindepth 1 -type d -empty -delete
fi
"#,
            files.join("\n")
        )
    });
    let env = ENV_TEMPLATE.replace("{{APP_NAME}}", &plan.name.replace('"', ""));
    let reverb_env = plan.reverb.as_ref().map_or_else(String::new, |keys| {
        format!(
            r#"sed -i '/^REVERB_\(APP_ID\|APP_KEY\|APP_SECRET\|HOST\|PORT\|SCHEME\)=/d' .env
cat >> .env <<'ENV'
REVERB_APP_ID={}
REVERB_APP_KEY={}
REVERB_APP_SECRET={}
REVERB_HOST=127.0.0.1
REVERB_PORT=8080
REVERB_SCHEME=http
ENV
"#,
            keys.app_id, keys.key, keys.secret
        )
    });
    format!(
        r#"set -euo pipefail
dir={dir}
app={app}
server={server}
worker={worker}
reverb={reverb}
cd "$dir"
user="$(id -un)"
groups=""
getent group gpio >/dev/null && groups="gpio"

if [ ! -f .env ]; then
    cat > .env <<'ENV'
{env}ENV
    key="base64:$(head -c 32 /dev/urandom | base64)"
    sed -i "s|^APP_KEY=.*|APP_KEY=$key|" .env
    echo "created .env"
fi
{app_url}# 0.1 called it APP_ACCESS_CODE.
sed -i 's/^APP_ACCESS_CODE=/PI_ACCESS_CODE=/' .env
if ! grep -q '^PI_ACCESS_CODE=.' .env; then
    sed -i '/^PI_ACCESS_CODE=/d' .env
    echo "PI_ACCESS_CODE=$(shuf -i 100000-999999 -n 1)" >> .env
fi
ips="$(hostname -I | tr ' ' '\n' | grep -v ':' | grep -v '^$' | paste -sd, -)"
if grep -q '^TRUSTED_HOSTS=' .env; then
    sed -i "s|^TRUSTED_HOSTS=.*|TRUSTED_HOSTS=$ips|" .env
else
    echo "TRUSTED_HOSTS=$ips" >> .env
fi
# Pin events broadcast inline, not as one queue job each.
grep -q '^BROADCAST_QUEUE_CONNECTION=' .env || echo 'BROADCAST_QUEUE_CONNECTION=sync' >> .env
{reverb_env}
sudo -n systemctl stop "$worker" 2>/dev/null || true
mv "$app.new" "$app"
chmod +x "$app"
./"$app" migrate --force

sudo -n tee /etc/systemd/system/"$server".service >/dev/null <<UNIT
[Unit]
Description=$app (Laravel Pi server)
After=network-online.target
Wants=network-online.target

[Service]
User=$user
SupplementaryGroups=$groups
WorkingDirectory=$dir
ExecStartPre=+/bin/sh -c 'chmod a+w /sys/class/leds/ACT/brightness /sys/class/leds/ACT/trigger 2>/dev/null || true'
ExecStart=$dir/$app
Restart=always
RestartSec=2
MemoryMax=200M

[Install]
WantedBy=multi-user.target
UNIT

sudo -n tee /etc/systemd/system/"$worker".service >/dev/null <<UNIT
[Unit]
Description=$app (Laravel Pi queue worker)
After=$server.service
Wants=$server.service

[Service]
User=$user
SupplementaryGroups=$groups
WorkingDirectory=$dir
Environment=GPIO_DRIVER=remote
ExecStart=$dir/$app queue:work --sleep=1
Restart=always
RestartSec=2
TimeoutStopSec=30
MemoryMax=100M

[Install]
WantedBy=multi-user.target
UNIT

reverb_on=""
if grep -q '^REVERB_APP_KEY=.' .env && ./"$app" reverb:start --help >/dev/null 2>&1; then
    sudo -n tee /etc/systemd/system/"$reverb".service >/dev/null <<UNIT
[Unit]
Description=$app (Laravel Pi Reverb)
After=network-online.target
Wants=network-online.target

[Service]
User=$user
WorkingDirectory=$dir
ExecStart=$dir/$app reverb:start
Restart=always
RestartSec=2
MemoryMax=100M

[Install]
WantedBy=multi-user.target
UNIT
    reverb_on=1
elif [ -f /etc/systemd/system/"$reverb".service ]; then
    sudo -n systemctl disable --now --quiet "$reverb" || true
    sudo -n rm -f /etc/systemd/system/"$reverb".service
fi

sudo -n systemctl daemon-reload
sudo -n systemctl enable --quiet "$server" "$worker"
if [ -n "$reverb_on" ]; then
    sudo -n systemctl enable --quiet "$reverb"
    sudo -n systemctl restart "$reverb"
fi
sudo -n systemctl restart "$server"
sleep 2
sudo -n systemctl restart "$worker"
sleep 2
if ! systemctl is-active --quiet "$server"; then
    echo "!! $server did not start. Last log lines:"
    sudo -n journalctl -u "$server" -n 20 --no-pager
    exit 1
fi
{prune}echo "url=$(grep '^APP_URL=' .env | cut -d= -f2-)"
echo "code=$(grep '^PI_ACCESS_CODE=' .env | cut -d= -f2)"
echo "reverb=${{reverb_on:+$reverb}}"
pids="$(pgrep -f "^$dir/$app" | paste -sd, -)"
echo "memory=$( [ -n "$pids" ] && ps -o rss= -p "$pids" | awk '{{s+=$1}} END {{printf "%.0f MB", s/1024}}')"
"#,
        app_url = APP_URL_SCRIPT,
        dir = quote(dir),
        app = quote(&plan.app),
        server = quote(&server),
        worker = quote(&worker),
        reverb = quote(&plan.reverb_unit()),
    )
}

/// The app folder on the Pi: `PI_DIR`, or `~/<app>`.
pub async fn resolve_dir(plan: &Plan) -> laravel::Result<String> {
    if !plan.dir.trim().is_empty() {
        return Ok(plan.dir.trim().to_owned());
    }
    let home = plan.remote.output("printf %s \"$HOME\"").await?;
    Ok(format!("{}/{}", home.trim(), plan.app))
}

/// The shell line that tells [`target_for`] what the Pi runs.
pub const ARCH_PROBE: &str = "dpkg --print-architecture 2>/dev/null; uname -m";

/// The Rust target for a Pi, from the output of [`ARCH_PROBE`]:
/// the Debian architecture (`arm64`, `armhf`), then the machine (`aarch64`, `armv7l`, `armv6l`).
pub fn target_for(probe: &str) -> Option<&'static str> {
    let words: Vec<&str> = probe.split_whitespace().collect();
    let machine = words.last().copied().unwrap_or("");
    let arch = if words.len() > 1 { words[0] } else { "" };
    match (arch, machine) {
        ("arm64", _) | ("", "aarch64") => Some("aarch64-unknown-linux-gnu"),
        ("armhf", "armv6l") | ("", "armv6l") => Some("arm-unknown-linux-gnueabihf"),
        ("armhf", _) | ("", "armv7l") => Some("armv7-unknown-linux-gnueabihf"),
        _ => None,
    }
}

/// Ask the Pi which Rust target fits its OS and CPU.
pub async fn detect_target(remote: &Remote) -> laravel::Result<String> {
    let probe = remote.output(ARCH_PROBE).await?;
    target_for(&probe).map(str::to_owned).ok_or_else(|| {
        laravel::Error::msg(format!(
            "unknown CPU on the Pi ({}). Set PI_TARGET in .env, for example aarch64-unknown-linux-gnu",
            probe.split_whitespace().collect::<Vec<_>>().join(" ")
        ))
    })
}

/// The shell line `pi:run` sends to the Pi: run the app binary in its folder.
pub fn run_line(dir: &str, app: &str, command: &[String]) -> String {
    let mut line = format!("cd {} && exec ./{}", quote(dir), quote(app));
    for part in command {
        line.push(' ');
        line.push_str(&quote(part));
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_binary_name() {
        assert_eq!(
            binary_name("[package]\nname = \"laravel-pi\"\n[lib]\nname = \"app\"\n").as_deref(),
            Some("laravel-pi")
        );
        assert_eq!(
            binary_name("[package]\nname = \"x\"\n[[bin]]\nname = \"server\"\n").as_deref(),
            Some("server")
        );
    }

    /// Runs the APP_URL step on an `.env` and answers its `APP_URL` line.
    #[cfg(unix)]
    fn app_url_after_deploy(env: &str) -> String {
        let dir =
            std::env::temp_dir().join(format!("pi-app-url-{}", laravel::str::uuid().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(".env"), env).unwrap();
        let ok = std::process::Command::new("bash")
            .args(["-c", APP_URL_SCRIPT])
            .current_dir(&dir)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        let text = std::fs::read_to_string(dir.join(".env")).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        text.lines()
            .find(|l| l.starts_with("APP_URL="))
            .unwrap()
            .to_owned()
    }

    #[cfg(unix)]
    #[test]
    fn app_url_follows_the_server_port() {
        let host = String::from_utf8(
            std::process::Command::new("hostname")
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap();
        let host = host.trim();
        // The first deploy's .env, with the port changed by hand.
        assert_eq!(
            app_url_after_deploy("APP_URL=http://raspberrypi.local:8000\nSERVER_PORT=8080\n"),
            format!("APP_URL=http://{host}.local:8080")
        );
        // An earlier deploy wrote port 8000; the port moved since.
        assert_eq!(
            app_url_after_deploy(&format!(
                "SERVER_PORT=9000\nAPP_URL=http://{host}.local:8000\n"
            )),
            format!("APP_URL=http://{host}.local:9000")
        );
        // No SERVER_PORT: the server's default.
        assert_eq!(
            app_url_after_deploy("APP_URL=\n"),
            format!("APP_URL=http://{host}.local:8000")
        );
        // An address set by hand stays.
        assert_eq!(
            app_url_after_deploy("APP_URL=https://porch.example.com\nSERVER_PORT=8080\n"),
            "APP_URL=https://porch.example.com"
        );
    }

    #[test]
    fn the_install_script_quotes_and_names_units() {
        let plan = Plan {
            app: "laravel-pi".into(),
            name: "Laravel Pi".into(),
            remote: Remote::new("pi@raspberrypi.local"),
            dir: String::new(),
            target: "aarch64-unknown-linux-gnu".into(),
            reverb: None,
        };
        let script = install_script(&plan, "/home/pi/laravel-pi", None);
        assert!(script.contains("dir='/home/pi/laravel-pi'"));
        assert!(script.contains("worker='laravel-pi-worker'"));
        assert!(script.contains("APP_NAME=\"Laravel Pi\""));
        assert!(script.contains("reverb='laravel-pi-reverb'"));
        assert!(!script.contains("REVERB_APP_SECRET="));

        let with_reverb = Plan {
            reverb: Some(ReverbKeys {
                app_id: "pi".into(),
                key: "the-key".into(),
                secret: "the-secret".into(),
            }),
            ..plan.clone()
        };
        let script = install_script(&with_reverb, "/home/pi/laravel-pi", None);
        assert!(!script.contains("public-keep"));

        // Stale assets go only once the new server runs, so open pages keep working.
        let public = ["build/assets/app-2.js".to_owned()];
        let pruning = install_script(&plan, "/home/pi/laravel-pi", Some(&public));
        let started = pruning.find("did not start").unwrap();
        let pruned = pruning.find("comm -23").unwrap();
        assert!(started < pruned);
        assert!(pruning.contains("<<'KEEP'\nbuild/assets/app-2.js\nKEEP\n"));
        assert!(script.contains(
            "REVERB_APP_KEY=the-key\nREVERB_APP_SECRET=the-secret\nREVERB_HOST=127.0.0.1\n"
        ));
        assert_eq!(
            plan.binary(),
            "target/aarch64-unknown-linux-gnu/release/laravel-pi"
        );
    }
}

#[cfg(test)]
mod run_tests {
    use super::run_line;

    #[test]
    fn a_command_runs_in_the_app_folder() {
        assert_eq!(
            run_line(
                "/home/ada/my-app",
                "my-app",
                &["gpio:press".into(), "button".into()]
            ),
            "cd '/home/ada/my-app' && exec ./'my-app' 'gpio:press' 'button'"
        );
    }

    #[test]
    fn arguments_are_quoted() {
        assert_eq!(
            run_line(
                "/srv/app",
                "app",
                &["say".into(), "it's on; rm -rf /".into()]
            ),
            r"cd '/srv/app' && exec ./'app' 'say' 'it'\''s on; rm -rf /'"
        );
    }
}

#[cfg(test)]
mod target_tests {
    use super::target_for;

    #[test]
    fn sixty_four_bit_os_is_aarch64() {
        assert_eq!(
            target_for("arm64\naarch64\n"),
            Some("aarch64-unknown-linux-gnu")
        );
    }

    #[test]
    fn thirty_two_bit_os_on_a_64_bit_cpu_is_armv7() {
        assert_eq!(
            target_for("armhf\naarch64\n"),
            Some("armv7-unknown-linux-gnueabihf")
        );
        assert_eq!(
            target_for("armhf\narmv7l\n"),
            Some("armv7-unknown-linux-gnueabihf")
        );
    }

    #[test]
    fn a_pi_zero_or_pi_1_is_armv6() {
        assert_eq!(
            target_for("armhf\narmv6l\n"),
            Some("arm-unknown-linux-gnueabihf")
        );
    }

    #[test]
    fn without_dpkg_the_machine_decides() {
        assert_eq!(target_for("aarch64\n"), Some("aarch64-unknown-linux-gnu"));
        assert_eq!(target_for("armv6l\n"), Some("arm-unknown-linux-gnueabihf"));
    }

    #[test]
    fn other_cpus_are_unknown() {
        assert_eq!(target_for("amd64\nx86_64\n"), None);
        assert_eq!(target_for(""), None);
    }
}
