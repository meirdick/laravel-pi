//! `pi:setup`: find the Pi, set up key login, save `PI_HOST`, and check the
//! cross-compiler. `pi:deploy` uses it on the first deploy.

use std::net::Ipv4Addr;
use std::path::Path;

use laravel::console::Console;

use crate::config::PiConfig;
use crate::deploy as deployment;
use crate::find::{self, Found};
use crate::remote::Remote;

/// What `pi:setup` was told on the command line.
#[derive(Debug, Clone, Default)]
pub struct Options {
    /// The user name on the Pi. `None`: ask, with the local user name as the default.
    pub user: Option<String>,
    /// The Pi's address or hostname (`ada@raspberrypi.local` is also correct). `None`: scan.
    pub host: Option<String>,
    /// `Some(true)`: install the cross-compiler. `Some(false)`: do not. `None`: ask.
    pub install_compiler: Option<bool>,
    /// `false`: ask nothing, use defaults.
    pub interactive: bool,
}

/// The result of [`run`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// `PI_HOST` was saved with this value.
    Saved(String),
    /// No Pi was set. The app uses simulated pins on this computer.
    NoPi,
    /// This computer is a Raspberry Pi. Nothing was changed.
    ThisIsAPi,
}

/// Which hosts from a scan to offer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Choice {
    /// Exactly one Raspberry Pi.
    One(Ipv4Addr),
    /// More than one Raspberry Pi.
    Several(Vec<Ipv4Addr>),
    /// No Raspberry Pi, but these hosts answer SSH.
    Others(Vec<Ipv4Addr>),
    /// Nothing answers SSH.
    None,
}

/// The menu item that skips the Pi.
pub const SKIP: &str = "Skip (no Pi now)";

/// Pis first. With no Pi, every host that answers SSH.
pub fn choose(found: &[Found]) -> Choice {
    let pis: Vec<Ipv4Addr> = found.iter().filter(|h| h.is_pi()).map(|h| h.ip).collect();
    match pis.as_slice() {
        [one] => Choice::One(*one),
        [_, _, ..] => Choice::Several(pis),
        [] if found.is_empty() => Choice::None,
        [] => Choice::Others(found.iter().map(|h| h.ip).collect()),
    }
}

/// The question and the items for a list of hosts. The last item is [`SKIP`].
pub fn menu(choice: &Choice) -> Option<(&'static str, Vec<String>)> {
    let (question, ips) = match choice {
        Choice::Several(ips) => ("Which Pi?", ips),
        Choice::Others(ips) => ("No Raspberry Pi found. Is one of these hosts your Pi?", ips),
        Choice::One(_) | Choice::None => return None,
    };
    let mut items: Vec<String> = ips.iter().map(ToString::to_string).collect();
    items.push(SKIP.to_owned());
    Some((question, items))
}

/// Without questions: why no host was taken.
pub fn skip_reason(choice: &Choice) -> Option<&'static str> {
    match choice {
        Choice::Several(_) => Some("Found more than one Raspberry Pi. Pass --host to choose one."),
        Choice::Others(_) => Some("Found no Raspberry Pi. Pass --host to use another host."),
        Choice::One(_) | Choice::None => None,
    }
}

/// Without questions, take a Pi only when exactly one answers.
pub fn auto_pick(choice: &Choice) -> Option<Ipv4Addr> {
    match choice {
        Choice::One(ip) => Some(*ip),
        _ => None,
    }
}

/// The check before anything else: on a Raspberry Pi, `pi:setup` stops.
pub fn preflight(model: Option<&str>) -> Option<Outcome> {
    is_raspberry_pi(model).then_some(Outcome::ThisIsAPi)
}

/// `true` when `/proc/device-tree/model` names a Raspberry Pi.
pub fn is_raspberry_pi(model: Option<&str>) -> bool {
    model.is_some_and(|m| m.trim_start().starts_with("Raspberry Pi"))
}

fn board_model() -> Option<String> {
    std::fs::read_to_string("/proc/device-tree/model")
        .ok()
        .map(|s| s.trim_matches('\0').trim().to_owned())
}

/// Write `KEY=value` to the env file at `path`, replacing an existing line.
pub fn set_env(path: &Path, key: &str, value: &str) -> std::io::Result<()> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let line = format!("{key}={value}");
    let prefix = format!("{key}=");
    let mut found = false;
    let mut lines: Vec<String> = text
        .lines()
        .map(|l| {
            if l.starts_with(&prefix) {
                found = true;
                line.clone()
            } else {
                l.to_owned()
            }
        })
        .collect();
    if !found {
        lines.push(line);
    }
    std::fs::write(path, lines.join("\n") + "\n")
}

fn no_pi(console: &mut Console) -> Outcome {
    console.info(
        "No Pi set. The app uses simulated pins on this computer. Run `laravel pi:setup` when you have a Pi.",
    );
    Outcome::NoPi
}

/// Find the Pi, set up key login, save `PI_HOST`, and check the cross-compiler.
pub async fn run(console: &mut Console, options: Options) -> laravel::Result<Outcome> {
    if let Some(outcome) = preflight(board_model().as_deref()) {
        console.info("This computer is a Raspberry Pi. The app uses its real pins here.");
        return Ok(outcome);
    }

    let (flag_user, address) = match options.host.as_deref().map(str::trim) {
        Some(host) if !host.is_empty() => match host.split_once('@') {
            Some((user, ip)) => (Some(user.to_owned()), ip.to_owned()),
            None => (None, host.to_owned()),
        },
        _ => match find_pi(console, options.interactive).await? {
            Some(address) => (None, address),
            None => return Ok(no_pi(console)),
        },
    };

    let user = match flag_user.or_else(|| options.user.clone()) {
        Some(user) => user,
        None => {
            let me = std::env::var("USER").unwrap_or_else(|_| "pi".to_owned());
            console
                .ask("Your user name on the Pi (from Raspberry Pi Imager)")
                .default(me)
                .await?
        }
    };
    let host = format!("{}@{}", user.trim(), address.trim());

    // laravel-pi logs in with its own key, so no SSH agent asks to approve each deploy.
    let key = crate::remote::ensure_key()?;
    let public = format!("{}.pub", key.display());
    if !Remote::new(host.clone()).reachable().await {
        // A login that works already (another key, or an agent) copies the
        // key without a password. Otherwise ssh-copy-id asks for it once.
        let quiet = std::process::Command::new("ssh-copy-id")
            .args([
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=10",
                "-i",
                &public,
                &host,
            ])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if !quiet {
            console.warn(format!("{host} does not accept key login yet."));
            let copy = options.interactive
                && console
                    .confirm(format!(
                        "Copy laravel-pi's SSH key to {host} now? It asks for your Pi password once."
                    ))
                    .default(true)
                    .await?;
            if !copy {
                console.info(format!(
                    "Set up key login, then run `laravel pi:setup` again: ssh-copy-id -i {public} {host}"
                ));
                return Ok(no_pi(console));
            }
            let ok = std::process::Command::new("ssh-copy-id")
                .args(["-i", &public, &host])
                .status()
                .is_ok_and(|s| s.success());
            if !ok {
                return Err(laravel::Error::msg(format!(
                    "ssh-copy-id did not finish. Check that SSH is on (Raspberry Pi Imager, OS customisation), then run: ssh-copy-id -i {public} {host}"
                )));
            }
        }
        if !Remote::new(host.clone()).reachable().await {
            return Err(laravel::Error::msg(format!(
                "copied the key, but {host} still does not accept it. Check ~/.ssh/authorized_keys on the Pi"
            )));
        }
        console.success(format!(
            "{host} accepts laravel-pi's key ({}).",
            key.display()
        ));
    }

    set_env(Path::new(".env"), "PI_HOST", &host)
        .map_err(|e| laravel::Error::msg(format!("could not write PI_HOST to .env: {e}")))?;
    console.success(format!("Saved PI_HOST={host} in .env."));

    let mut target = laravel::config().section::<PiConfig>().target.clone();
    if target.trim().is_empty() {
        match deployment::detect_target(&Remote::new(host.clone())).await {
            Ok(found) => {
                console.info(format!("The Pi needs the Rust target {found}."));
                target = found;
            }
            Err(error) => {
                console.warn(error.to_string());
                return Ok(Outcome::Saved(host));
            }
        }
    }
    let install = options
        .install_compiler
        .or((!options.interactive).then_some(false));
    if let Err(error) = ensure_compiler(console, &target, install).await {
        console.warn(error.to_string());
    }
    console.info("Next: `laravel pi:deploy`.");
    Ok(Outcome::Saved(host))
}

/// Scan this network and pick a Pi. `None`: no Pi was picked.
async fn find_pi(console: &mut Console, interactive: bool) -> laravel::Result<Option<String>> {
    let Some(local) = find::local_ipv4().await else {
        console.warn("This computer has no IPv4 network.");
        return Ok(None);
    };
    let hosts = console
        .spin(
            format!("Looking for a Raspberry Pi on {local}/24"),
            async move || Ok::<_, laravel::Error>(find::scan(local, 8000).await),
        )
        .await?;
    let choice = choose(&hosts);
    if !interactive {
        if let Some(ip) = auto_pick(&choice) {
            console.success(format!("Found a Raspberry Pi at {ip}."));
            return Ok(Some(ip.to_string()));
        }
        if let Some(reason) = skip_reason(&choice) {
            console.warn(reason);
        }
        return Ok(None);
    }
    if let Choice::One(ip) = choice {
        let use_it = console
            .confirm(format!("Found a Raspberry Pi at {ip}. Use it?"))
            .default(true)
            .await?;
        return Ok(use_it.then(|| ip.to_string()));
    }
    if let Some((question, items)) = menu(&choice) {
        let picked = console.choice(question, items).await?;
        return Ok((picked != SKIP).then_some(picked));
    }
    let answer = console
        .ask("No Pi found. Its address or hostname (empty: skip)")
        .default("")
        .await?;
    Ok(Some(answer.trim().to_owned()).filter(|a| !a.is_empty()))
}

/// Return the build command for `target`. Install cargo-zigbuild and zig if
/// they are missing: `Some(true)` installs, `Some(false)` does not, `None` asks.
pub async fn ensure_compiler(
    console: &mut Console,
    target: &str,
    install: Option<bool>,
) -> laravel::Result<Vec<String>> {
    if let Ok(command) = deployment::build_command(target).await {
        ensure_target(console, target).await;
        return Ok(command);
    }
    console.warn("Building for the Pi needs cargo-zigbuild and zig.");
    let install = match install {
        Some(install) => install,
        None => {
            console
                .confirm(format!(
                    "Install them now? (cargo install cargo-zigbuild, rustup target add {target}, pip install ziglang)"
                ))
                .default(true)
                .await?
        }
    };
    if !install {
        return deployment::build_command(target).await;
    }
    deployment::local(&["cargo", "install", "--locked", "cargo-zigbuild"]).await?;
    deployment::local(&["rustup", "target", "add", target]).await?;
    if !deployment::installed("zig", "version").await {
        let pip = if deployment::installed("pip3", "--version").await {
            "pip3"
        } else {
            "pip"
        };
        if deployment::local(&[pip, "install", "--user", "ziglang"])
            .await
            .is_err()
        {
            console.warn("Install zig yourself: https://ziglang.org/download/");
        }
    }
    deployment::build_command(target).await
}

/// Add the Rust target with rustup if it is missing. Without rustup, do nothing.
async fn ensure_target(console: &mut Console, target: &str) {
    let installed = std::process::Command::new("rustup")
        .args(["target", "list", "--installed"])
        .output();
    let Ok(installed) = installed else { return };
    if String::from_utf8_lossy(&installed.stdout)
        .lines()
        .any(|line| line.trim() == target)
    {
        return;
    }
    console.info(format!("Adding the Rust target {target}."));
    if let Err(error) = deployment::local(&["rustup", "target", "add", target]).await {
        console.warn(error.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host(last: u8, mac: Option<&str>) -> Found {
        Found {
            ip: Ipv4Addr::new(192, 0, 2, last),
            ssh: "SSH-2.0-OpenSSH_9.2".to_owned(),
            app: false,
            mac: mac.map(str::to_owned),
        }
    }

    fn temp_env(text: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("laravel-pi-env-{}", rand_suffix()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(".env");
        std::fs::write(&path, text).unwrap();
        path
    }

    fn rand_suffix() -> String {
        format!("{:?}", std::time::SystemTime::now()).replace(|c: char| !c.is_ascii_digit(), "")
    }

    #[test]
    fn set_env_replaces_a_key_and_keeps_the_rest() {
        let path = temp_env("A=1\nPI_HOST=\nB=2\n");
        set_env(&path, "PI_HOST", "ada@192.0.2.23").unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "A=1\nPI_HOST=ada@192.0.2.23\nB=2\n"
        );
    }

    #[test]
    fn set_env_appends_a_missing_key() {
        let path = temp_env("A=1\n");
        set_env(&path, "PI_HOST", "x").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "A=1\nPI_HOST=x\n");
    }

    #[test]
    fn without_questions_only_one_pi_is_taken() {
        let one = Choice::One(Ipv4Addr::new(192, 0, 2, 23));
        let two = Choice::Several(vec![
            Ipv4Addr::new(192, 0, 2, 23),
            Ipv4Addr::new(192, 0, 2, 24),
        ]);
        assert_eq!(auto_pick(&one), Some(Ipv4Addr::new(192, 0, 2, 23)));
        assert_eq!(auto_pick(&two), None);
        assert_eq!(auto_pick(&Choice::None), None);
    }

    #[test]
    fn on_a_pi_setup_stops_first() {
        assert_eq!(
            preflight(Some("Raspberry Pi 5 Model B Rev 1.0")),
            Some(Outcome::ThisIsAPi)
        );
        assert_eq!(preflight(Some("Development Host (linux)")), None);
        assert_eq!(preflight(None), None);
    }

    #[test]
    fn every_host_menu_can_skip() {
        let pis = Choice::Several(vec![
            Ipv4Addr::new(192, 0, 2, 23),
            Ipv4Addr::new(192, 0, 2, 24),
        ]);
        let (question, options) = menu(&pis).unwrap();
        assert_eq!(question, "Which Pi?");
        assert_eq!(options, vec!["192.0.2.23", "192.0.2.24", SKIP]);

        let others = Choice::Others(vec![Ipv4Addr::new(192, 0, 2, 40)]);
        let (question, options) = menu(&others).unwrap();
        assert!(question.starts_with("No Raspberry Pi found."));
        assert_eq!(options, vec!["192.0.2.40", SKIP]);

        assert!(menu(&Choice::One(Ipv4Addr::new(192, 0, 2, 23))).is_none());
        assert!(menu(&Choice::None).is_none());
    }

    #[test]
    fn without_questions_the_reason_is_given() {
        let pis = Choice::Several(vec![
            Ipv4Addr::new(192, 0, 2, 23),
            Ipv4Addr::new(192, 0, 2, 24),
        ]);
        assert_eq!(
            skip_reason(&pis),
            Some("Found more than one Raspberry Pi. Pass --host to choose one.")
        );
        let others = Choice::Others(vec![Ipv4Addr::new(192, 0, 2, 40)]);
        assert_eq!(
            skip_reason(&others),
            Some("Found no Raspberry Pi. Pass --host to use another host.")
        );
        assert_eq!(skip_reason(&Choice::None), None);
    }

    #[test]
    fn a_pi_model_is_detected() {
        assert!(is_raspberry_pi(Some("Raspberry Pi Zero 2 W Rev 1.0")));
        assert!(!is_raspberry_pi(Some("Generic x86")));
        assert!(!is_raspberry_pi(None));
    }

    #[test]
    fn one_pi_is_chosen() {
        let found = [host(23, Some("2c:cf:67:00:00:01")), host(40, None)];
        assert_eq!(choose(&found), Choice::One(Ipv4Addr::new(192, 0, 2, 23)));
    }

    #[test]
    fn several_pis_need_a_choice() {
        let found = [
            host(23, Some("2c:cf:67:00:00:01")),
            host(24, Some("b8:27:eb:00:00:02")),
        ];
        assert_eq!(
            choose(&found),
            Choice::Several(vec![
                Ipv4Addr::new(192, 0, 2, 23),
                Ipv4Addr::new(192, 0, 2, 24)
            ])
        );
    }

    #[test]
    fn no_pi_offers_other_ssh_hosts() {
        assert_eq!(
            choose(&[host(40, None)]),
            Choice::Others(vec![Ipv4Addr::new(192, 0, 2, 40)])
        );
        assert_eq!(choose(&[]), Choice::None);
    }
}
