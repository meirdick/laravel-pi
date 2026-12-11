//! Artisan-style commands: `laravel pi:setup`, `pi:deploy`, `pi:find`, `pi:wifi`, `pi:status`,
//! `pi:logs`, `pi:access-code`, `pi:restart`, `pi:ssh`, `pi:skill`.
//!
//! They run on your laptop, in the app folder, and reach the Pi over SSH
//! (`PI_HOST` in `.env`, or `--host`).

use laravel::console::{Console, command, escape_markup};

use crate::config::PiConfig;
use crate::connect;
use crate::deploy::{self as deployment, Plan};
use crate::find;
use crate::remote::{Remote, quote};
use crate::wifi;

fn plan(host: Option<String>) -> laravel::Result<Plan> {
    let config = laravel::config().section::<PiConfig>().clone();
    let host = host
        .or_else(|| Some(config.host.clone()).filter(|h| !h.trim().is_empty()))
        .ok_or_else(|| {
            laravel::Error::msg(
                "no Pi is set. Run `laravel pi:setup` to find it, or set PI_HOST=user@host in .env",
            )
        })?;
    let manifest = std::fs::read_to_string("Cargo.toml").map_err(|_| {
        laravel::Error::msg("run this command in your app folder (the folder with Cargo.toml)")
    })?;
    let app = deployment::binary_name(&manifest)
        .ok_or_else(|| laravel::Error::msg("Cargo.toml has no package name"))?;
    Ok(Plan {
        app,
        name: laravel::config().app.name.clone(),
        remote: Remote::new(host),
        dir: config.dir,
        target: config.target,
        reverb: crate::reverb::ReverbKeys::from_config(&laravel::config()),
    })
}

async fn connect(console: &mut Console, plan: &Plan) -> laravel::Result<String> {
    let remote = plan.remote.clone();
    console
        .spin(
            format!("Connecting to {}", plan.remote.host),
            async move || remote.output("true").await.map(drop),
        )
        .await?;
    deployment::resolve_dir(plan).await
}

/// Finish adding Laravel Pi after `cargo add`: src/hardware.rs, src/app.rs, .env, agent skills, and the Pi.
#[command("pi:install")]
pub async fn install(
    /// Run `pi:setup` at the end without asking.
    #[arg(long)]
    pi: bool,
    /// Do not set up a Pi.
    #[arg(long)]
    no_pi: bool,
    console: &mut Console,
) -> laravel::Result<()> {
    let setup_pi = match (pi, no_pi) {
        (true, true) => return Err(laravel::Error::msg("use --pi or --no-pi, not both")),
        (true, false) => Some(true),
        (false, true) => Some(false),
        (false, false) => None,
    };
    crate::install::run(console, setup_pi).await
}

/// Find the Pi on this network, set up key login, save PI_HOST, and check
/// the cross-compiler. Safe to run again.
#[command("pi:setup")]
pub async fn setup_pi(
    /// Your user name on the Pi. Default: ask (your user name on this computer).
    #[arg(long)]
    user: Option<String>,
    /// The Pi's address or hostname, such as raspberrypi.local. Default: scan this network.
    #[arg(long)]
    host: Option<String>,
    /// Install cargo-zigbuild and zig if they are missing, without asking.
    #[arg(long)]
    install_compiler: bool,
    /// Do not install cargo-zigbuild and zig.
    #[arg(long)]
    no_install_compiler: bool,
    console: &mut Console,
) -> laravel::Result<()> {
    let install_compiler = match (install_compiler, no_install_compiler) {
        (true, true) => {
            return Err(laravel::Error::msg(
                "use --install-compiler or --no-install-compiler, not both",
            ));
        }
        (true, false) => Some(true),
        (false, true) => Some(false),
        (false, false) => None,
    };
    let interactive = console.is_interactive();
    connect::run(
        console,
        connect::Options {
            user,
            host,
            install_compiler,
            interactive,
        },
    )
    .await?;
    Ok(())
}

/// Build the app for the Pi, copy it, and run it as a service.
#[command("pi:deploy")]
pub async fn deploy(
    /// SSH target, such as ada@raspberrypi.local. Default: PI_HOST.
    host: Option<String>,
    /// Skip `npm run build`.
    #[arg(long)]
    skip_assets: bool,
    console: &mut Console,
) -> laravel::Result<()> {
    let host = match host {
        Some(host) => Some(host),
        None if laravel::config()
            .section::<PiConfig>()
            .host
            .trim()
            .is_empty() =>
        {
            console.info("PI_HOST is not set. Looking for a Raspberry Pi on this network.");
            let interactive = console.is_interactive();
            let options = connect::Options {
                interactive,
                ..connect::Options::default()
            };
            match connect::run(console, options).await? {
                connect::Outcome::Saved(host) => Some(host),
                connect::Outcome::ThisIsAPi => {
                    return Err(laravel::Error::msg(
                        "this computer is a Raspberry Pi. To deploy to another Pi, pass its address: laravel pi:deploy ada@raspberrypi.local",
                    ));
                }
                connect::Outcome::NoPi => {
                    return Err(laravel::Error::msg(
                        "pi:deploy needs a Pi. Run `laravel pi:setup`, or set PI_HOST=user@host in .env",
                    ));
                }
            }
        }
        None => None,
    };
    let mut plan = plan(host)?;
    let dir = connect(console, &plan).await?;
    if plan.target.trim().is_empty() {
        plan.target = deployment::detect_target(&plan.remote).await?;
    }
    let build = connect::ensure_compiler(console, &plan.target, None).await?;

    if !skip_assets && std::path::Path::new("package.json").is_file() {
        console.step("Building the frontend");
        deployment::local(&["npm", "run", "build"]).await?;
    }
    console.step(format!("Building for {}", plan.target));
    let build: Vec<&str> = build.iter().map(String::as_str).collect();
    deployment::local(&build).await?;

    console.step(format!("Copying to {}:{dir}", plan.remote.host));
    deployment::upload(&plan, &dir).await?;

    console.step("Installing services");
    let output = plan
        .remote
        .output(&deployment::install_script(
            &plan,
            &dir,
            deployment::public_files(std::path::Path::new("public")).as_deref(),
        ))
        .await?;
    let value = |key: &str| {
        output
            .lines()
            .find_map(|line| line.strip_prefix(&format!("{key}=")))
            .unwrap_or("")
            .to_owned()
    };
    let (server, worker) = plan.units();
    console.success(format!("Deployed {} to {}.", plan.app, plan.remote.host));
    console.table(
        ["", ""],
        [
            ["Open", value("url").as_str()],
            ["Dashboard", format!("{}/pi", value("url")).as_str()],
            ["Access code", value("code").as_str()],
            [
                "Services",
                [server, worker, value("reverb")]
                    .into_iter()
                    .filter(|unit| !unit.is_empty())
                    .collect::<Vec<_>>()
                    .join(", ")
                    .as_str(),
            ],
            ["Memory", value("memory").as_str()],
        ],
    );
    Ok(())
}

/// Find Raspberry Pis on this network.
#[command("pi:find")]
pub async fn find_pis(console: &mut Console) -> laravel::Result<u8> {
    let Some(local) = find::local_ipv4().await else {
        console.error("This machine has no IPv4 network.");
        return Ok(1);
    };
    let port: u16 = std::env::var("SERVER_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8000);
    let hosts = console
        .spin(format!("Scanning {local}/24 for SSH"), async move || {
            Ok::<_, laravel::Error>(find::scan(local, port).await)
        })
        .await?;
    if hosts.is_empty() {
        console.warn("No SSH hosts found. Check that the Pi is on this network and SSH is on.");
        return Ok(1);
    }
    let rows: Vec<[String; 5]> = hosts
        .iter()
        .map(|h| {
            [
                h.ip.to_string(),
                if h.is_pi() { "yes".into() } else { "".into() },
                h.ssh.clone(),
                if h.app {
                    format!("port {port} open")
                } else {
                    String::new()
                },
                h.mac.clone().unwrap_or_default(),
            ]
        })
        .collect();
    console.table(
        ["IP", "Raspberry Pi", "SSH", "App", "MAC"],
        rows.iter().map(|r| r.each_ref()),
    );
    if let Some(pi) = hosts.iter().find(|h| h.is_pi()) {
        console.info(format!(
            "Set PI_HOST=pi@{} in .env, or pass it: laravel pi:deploy pi@{}",
            pi.ip, pi.ip
        ));
    }
    Ok(0)
}

/// Save a Wi-Fi network on the Pi.
#[command("pi:wifi")]
pub async fn wifi_network(
    /// Network name, exactly as it appears (spaces count). Default: pick from a scan.
    ssid: Option<String>,
    /// Wi-Fi password. Default: ask.
    #[arg(long)]
    password: Option<String>,
    /// Connect now. The SSH session drops if the Pi leaves this network.
    #[arg(long)]
    now: bool,
    /// SSH target. Default: PI_HOST.
    #[arg(long)]
    host: Option<String>,
    console: &mut Console,
) -> laravel::Result<()> {
    let plan = plan(host)?;
    connect(console, &plan).await?;
    let interface = laravel::config()
        .section::<PiConfig>()
        .wifi_interface
        .clone();

    let ssid = match ssid {
        Some(ssid) => ssid,
        None => {
            let remote = plan.remote.clone();
            let scan_script = format!(
                "sudo -n nmcli -t -f SSID,SIGNAL,SECURITY device wifi list ifname {} --rescan yes",
                quote(&interface)
            );
            let networks = console
                .spin("Scanning for networks on the Pi", async move || {
                    remote.output(&scan_script).await
                })
                .await
                .map(|out| wifi::parse_scan(&out))
                .unwrap_or_default();
            if networks.is_empty() {
                console.ask("Network name").required(true).await?
            } else {
                let names: Vec<String> = networks.iter().map(|n| n.ssid.clone()).collect();
                console.choice("Which network?", names).searchable().await?
            }
        }
    };
    let password = match password {
        Some(password) => password,
        None => {
            console
                .password(format!(
                    "Password for \"{}\" (empty for an open network)",
                    escape_markup(&ssid)
                ))
                .validate(|p: &String| {
                    if p.is_empty() || (8..=63).contains(&p.len()) {
                        Ok(())
                    } else {
                        Err("Use 8 to 63 characters, or leave it empty.")
                    }
                })
                .await?
        }
    };
    wifi::validate(&ssid, &password).map_err(laravel::Error::msg)?;

    let output = plan
        .remote
        .output(&wifi::save_script(&interface, &ssid, &password, now))
        .await?;
    if output.contains("connected") {
        console.success(format!("The Pi joined \"{ssid}\"."));
    } else {
        console.success(format!(
            "Saved \"{ssid}\" on the Pi. It joins that network when its current one is not available. Use --now to switch at once."
        ));
    }
    Ok(())
}

/// Show the Pi's services, network, memory, and temperature.
#[command("pi:status")]
pub async fn status(
    /// SSH target. Default: PI_HOST.
    #[arg(long)]
    host: Option<String>,
    console: &mut Console,
) -> laravel::Result<()> {
    let plan = plan(host)?;
    let dir = connect(console, &plan).await?;
    let (server, worker) = plan.units();
    let script = format!(
        r#"echo "server=$(systemctl is-active {server})"
echo "worker=$(systemctl is-active {worker})"
echo "wifi=$(nmcli -t -f active,ssid device wifi 2>/dev/null | grep '^yes:' | cut -d: -f2-)"
echo "ip=$(hostname -I | cut -d' ' -f1)"
echo "uptime=$(uptime -p)"
echo "temp=$(awk '{{printf "%.1f C", $1/1000}}' /sys/class/thermal/thermal_zone0/temp 2>/dev/null)"
pids="$(pgrep -f "^{dir_raw}/{app_raw}" | paste -sd, -)"
echo "memory=$( [ -n "$pids" ] && ps -o rss= -p "$pids" | awk '{{s+=$1}} END {{printf "%.0f MB", s/1024}}')"
echo "disk=$(df -h {dir} | awk 'NR==2 {{print $4 " free"}}')"
"#,
        server = quote(&server),
        worker = quote(&worker),
        dir = quote(&dir),
        dir_raw = dir.replace(['"', '$', '`', '\\'], ""),
        app_raw = plan.app.replace(['"', '$', '`', '\\'], ""),
    );
    let output = plan.remote.output(&script).await?;
    let rows: Vec<[String; 2]> = output
        .lines()
        .filter_map(|line| line.split_once('='))
        .map(|(k, v)| [k.to_owned(), v.to_owned()])
        .collect();
    console.table(
        ["", plan.remote.host.as_str()],
        rows.iter().map(|r| r.each_ref()),
    );
    Ok(())
}

/// Show the app's logs on the Pi.
#[command("pi:logs")]
pub async fn logs(
    /// Show the queue worker's logs instead of the server's.
    #[arg(long)]
    worker: bool,
    /// Keep showing new lines.
    #[arg(short, long)]
    follow: bool,
    /// How many lines.
    #[arg(long, default_value_t = 100)]
    lines: u32,
    /// SSH target. Default: PI_HOST.
    #[arg(long)]
    host: Option<String>,
) -> laravel::Result<()> {
    let plan = plan(host)?;
    let (server, worker_unit) = plan.units();
    let unit = if worker { worker_unit } else { server };
    let follow = if follow { " -f" } else { "" };
    plan.remote
        .stream(&format!(
            "sudo -n journalctl -u {} -n {lines} --no-pager{follow}",
            quote(&unit)
        ))
        .await
}

/// Show the access code for the app on the Pi.
#[command("pi:access-code")]
pub async fn access_code(
    /// SSH target. Default: PI_HOST.
    #[arg(long)]
    host: Option<String>,
    console: &mut Console,
) -> laravel::Result<()> {
    let plan = plan(host)?;
    let dir = connect(console, &plan).await?;
    let code = plan
        .remote
        .output(&format!(
            "grep '^PI_ACCESS_CODE=' {}/.env | cut -d= -f2",
            quote(&dir)
        ))
        .await?;
    match code.trim() {
        "" => console.warn("No access code is set. Anyone on the network can use the app."),
        code => console.line(code),
    }
    Ok(())
}

/// Restart the app's services on the Pi.
#[command("pi:restart")]
pub async fn restart(
    /// SSH target. Default: PI_HOST.
    #[arg(long)]
    host: Option<String>,
    console: &mut Console,
) -> laravel::Result<()> {
    let plan = plan(host)?;
    let (server, worker) = plan.units();
    plan.remote
        .output(&format!(
            "sudo -n systemctl restart {s} && sleep 2 && sudo -n systemctl restart {w} && systemctl is-active {s} {w}",
            s = quote(&server),
            w = quote(&worker)
        ))
        .await?;
    console.success(format!("Restarted {server} and {worker}."));
    Ok(())
}

/// Turn on I2C, SPI, 1-Wire, or hardware PWM on the Pi. Then reboot it.
#[command("pi:enable")]
pub async fn enable(
    /// `i2c`, `spi`, `1-wire`, or `pwm`.
    interface: String,
    /// SSH target. Default: PI_HOST.
    #[arg(long)]
    host: Option<String>,
    /// Reboot the Pi after a change, without asking.
    #[arg(long)]
    reboot: bool,
    console: &mut Console,
) -> laravel::Result<()> {
    let Some(interface) = crate::buses::Interface::parse(&interface) else {
        return Err(laravel::Error::msg(format!(
            "unknown interface `{interface}`. Use i2c, spi, 1-wire, or pwm"
        )));
    };
    let plan = plan(host)?;
    let out = plan.remote.output(&interface.script()).await?;
    if out.trim().ends_with("already") {
        console.info(format!("{} is already on.", interface.label()));
        return Ok(());
    }
    console.success(format!(
        "Turned on {}. It works after a reboot.",
        interface.label()
    ));
    let now = reboot
        || (console.is_interactive()
            && console.confirm("Reboot the Pi now?").default(false).await?);
    if now {
        // The connection drops when the Pi goes down; that is expected.
        let _ = plan.remote.output("sudo -n systemctl reboot").await;
        console.info("The Pi is rebooting. It answers again in about a minute.");
    } else {
        console.info("Reboot the Pi later: `laravel pi:ssh`, then `sudo reboot`.");
    }
    Ok(())
}

/// Open a shell on the Pi, in the app folder.
#[command("pi:ssh")]
pub async fn ssh(
    /// SSH target. Default: PI_HOST.
    #[arg(long)]
    host: Option<String>,
) -> laravel::Result<u8> {
    let plan = plan(host)?;
    let dir = deployment::resolve_dir(&plan).await?;
    let status = std::process::Command::new("ssh")
        .args(crate::remote::ssh_options())
        .args([
            "-t",
            &plan.remote.host,
            &format!("cd {} 2>/dev/null; exec bash -l", quote(&dir)),
        ])
        .status()
        .map_err(|e| laravel::Error::msg(format!("could not start ssh: {e}")))?;
    Ok(status.code().unwrap_or(1).clamp(0, 255) as u8)
}

/// Run an app command on the Pi, such as `laravel pi:run gpio:press button`.
#[command("pi:run", trailing_var_arg = true)]
pub async fn run(
    /// SSH target. Default: PI_HOST.
    #[arg(long)]
    host: Option<String>,
    /// The command and its arguments.
    #[arg(required = true, allow_hyphen_values = true, num_args = 1..)]
    command: Vec<String>,
) -> laravel::Result<u8> {
    let plan = plan(host)?;
    let dir = deployment::resolve_dir(&plan).await?;
    let mut ssh = std::process::Command::new("ssh");
    ssh.args(crate::remote::ssh_options());
    if std::io::IsTerminal::is_terminal(&std::io::stdin()) {
        ssh.arg("-t");
    }
    let status = ssh
        .args([
            &plan.remote.host,
            &crate::deploy::run_line(&dir, &plan.app, &command),
        ])
        .status()
        .map_err(|e| laravel::Error::msg(format!("could not start ssh: {e}")))?;
    Ok(status.code().unwrap_or(1).clamp(0, 255) as u8)
}

/// Copy the laravel-pi agent skill into `.agents/skills/`.
#[command("pi:skill")]
pub async fn skill(console: &mut Console) -> laravel::Result<()> {
    let path = crate::install::write_skill()?;
    console.success(format!("Wrote {path}."));
    Ok(())
}

/// Create a device on one pin with on, off, and toggle, and wire it in src/hardware.rs.
#[command("make:device")]
pub async fn make_device(
    /// The device type, such as Fan or DeskFan.
    name: String,
    /// The BCM pin it is on, such as 18.
    #[arg(long)]
    pin: u8,
    console: &mut Console,
) -> laravel::Result<()> {
    crate::make::device(console, &name, pin)
}
