//! `pi:deploy`: build for the Pi, copy the app, and run it as two systemd services.

use std::path::Path;

use laravel::process::{OutputKind, Process};

use crate::remote::{Remote, quote};

/// The `.env` the first deploy writes on the Pi. Later deploys keep the Pi's `.env`.
const ENV_TEMPLATE: &str = include_str!("../stubs/env.pi");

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
}

impl Plan {
    pub fn binary(&self) -> String {
        format!("target/{}/release/{}", self.target, self.app)
    }

    /// The service names: `<app>` (server) and `<app>-worker`.
    pub fn units(&self) -> (String, String) {
        (self.app.clone(), format!("{}-worker", self.app))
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

/// Copy the build, the public assets, and the views to the Pi.
pub async fn upload(plan: &Plan, dir: &str) -> laravel::Result<()> {
    plan.remote
        .output(&format!(
            "mkdir -p {d}/storage {d}/resources {d}/public",
            d = quote(dir)
        ))
        .await?;
    if Path::new("public").is_dir() {
        plan.remote
            .sync("public/", &format!("{dir}/public/"), true)
            .await?;
    }
    if Path::new("resources/views").is_dir() {
        plan.remote
            .sync("resources/views/", &format!("{dir}/resources/views/"), true)
            .await?;
    }
    plan.remote
        .sync(&plan.binary(), &format!("{dir}/{}.new", plan.app), false)
        .await?;
    Ok(())
}

/// The script that installs and starts the app on the Pi.
///
/// It keeps the Pi's `.env`, adds an access code and trusted hosts, runs
/// migrations, writes the two systemd units, and restarts them.
pub fn install_script(plan: &Plan, dir: &str) -> String {
    let (server, worker) = plan.units();
    let env = ENV_TEMPLATE.replace("{{APP_NAME}}", &plan.name.replace('"', ""));
    format!(
        r#"set -euo pipefail
dir={dir}
app={app}
server={server}
worker={worker}
cd "$dir"
user="$(id -un)"
groups=""
getent group gpio >/dev/null && groups="gpio"

if [ ! -f .env ]; then
    cat > .env <<'ENV'
{env}ENV
    key="base64:$(head -c 32 /dev/urandom | base64)"
    sed -i "s|^APP_KEY=.*|APP_KEY=$key|" .env
    sed -i "s|^APP_URL=.*|APP_URL=http://$(hostname).local:8000|" .env
    echo "created .env"
fi
# 0.1 called it APP_ACCESS_CODE.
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

sudo -n systemctl daemon-reload
sudo -n systemctl enable --quiet "$server" "$worker"
sudo -n systemctl restart "$server"
sleep 2
sudo -n systemctl restart "$worker"
sleep 2
if ! systemctl is-active --quiet "$server"; then
    echo "!! $server did not start. Last log lines:"
    sudo -n journalctl -u "$server" -n 20 --no-pager
    exit 1
fi
port="$(grep '^SERVER_PORT=' .env | cut -d= -f2)"
echo "url=http://$(hostname).local:${{port:-8000}}"
echo "code=$(grep '^PI_ACCESS_CODE=' .env | cut -d= -f2)"
pids="$(pgrep -f "^$dir/$app" | paste -sd, -)"
echo "memory=$( [ -n "$pids" ] && ps -o rss= -p "$pids" | awk '{{s+=$1}} END {{printf "%.0f MB", s/1024}}')"
"#,
        dir = quote(dir),
        app = quote(&plan.app),
        server = quote(&server),
        worker = quote(&worker),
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

    #[test]
    fn the_install_script_quotes_and_names_units() {
        let plan = Plan {
            app: "laravel-pi".into(),
            name: "Laravel Pi".into(),
            remote: Remote::new("pi@raspberrypi.local"),
            dir: String::new(),
            target: "aarch64-unknown-linux-gnu".into(),
        };
        let script = install_script(&plan, "/home/pi/laravel-pi");
        assert!(script.contains("dir='/home/pi/laravel-pi'"));
        assert!(script.contains("worker='laravel-pi-worker'"));
        assert!(script.contains("APP_NAME=\"Laravel Pi\""));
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
