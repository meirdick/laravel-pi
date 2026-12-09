//! Wi-Fi setup on the Pi, with `PI_WIFI_SETUP=true`.
//!
//! At boot the server waits for a network. When none answers, it starts an
//! open setup hotspot. Join it from a phone or laptop and open
//! `http://10.42.0.1:8000/setup/wifi` (your `SERVER_PORT`) to pick a network. If the Pi cannot
//! join that network, the hotspot comes back, so the Pi never ends up
//! offline with no way in.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use laravel::prelude::*;
use laravel::process::Process;
use laravel::view::Html;
use serde_json::{Value, json};

use crate::config::PiConfig;
use crate::wifi::{self, HOTSPOT_CONNECTION, Network};

#[derive(Debug, Default, Clone)]
struct State {
    booted: bool,
    networks: Vec<Network>,
    message: Option<String>,
}

static STATE: LazyLock<Mutex<State>> = LazyLock::new(Mutex::default);

/// Set while the setup hotspot is up, so the access lock lets the setup page through.
static HOTSPOT: AtomicBool = AtomicBool::new(false);

/// `true` while the setup hotspot is up.
pub fn hotspot_on() -> bool {
    HOTSPOT.load(Ordering::Relaxed)
}

fn port() -> String {
    std::env::var("SERVER_PORT").unwrap_or_else(|_| "8000".to_owned())
}

async fn nmcli(args: &[&str]) -> Option<String> {
    let mut command = vec!["sudo", "-n", "nmcli"];
    command.extend_from_slice(args);
    let result = Process::new(command)
        .timeout(60.seconds())
        .run()
        .await
        .ok()?;
    result.successful().then(|| result.output().into_owned())
}

/// `true` when Wi-Fi or Ethernet has a connection other than the setup hotspot.
async fn online() -> bool {
    let Some(devices) = nmcli(&["-t", "-f", "TYPE,STATE,CONNECTION", "device"]).await else {
        return false;
    };
    devices.lines().any(|line| {
        let mut fields = line.splitn(3, ':');
        let (kind, state, connection) = (fields.next(), fields.next(), fields.next());
        matches!(kind, Some("wifi" | "ethernet"))
            && state.is_some_and(|s| s.starts_with("connected"))
            && connection != Some(HOTSPOT_CONNECTION)
    })
}

async fn hotspot_active() -> bool {
    nmcli(&["-t", "-f", "NAME", "connection", "show", "--active"])
        .await
        .is_some_and(|names| names.lines().any(|name| name == HOTSPOT_CONNECTION))
}

async fn scan(interface: &str) -> Vec<Network> {
    nmcli(&[
        "-t",
        "-f",
        "SSID,SIGNAL,SECURITY",
        "device",
        "wifi",
        "list",
        "ifname",
        interface,
        "--rescan",
        "yes",
    ])
    .await
    .map(|out| wifi::parse_scan(&out))
    .unwrap_or_default()
}

async fn start_hotspot(config: &PiConfig) {
    let ssid = config.setup_ssid(&laravel::config().app.name);
    let networks = scan(&config.wifi_interface).await;
    STATE.lock().unwrap().networks = networks;
    let _ = nmcli(&["connection", "delete", HOTSPOT_CONNECTION]).await;
    let args = wifi::hotspot_args(&config.wifi_interface, &ssid);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    if nmcli(&args).await.is_some()
        && nmcli(&["connection", "up", HOTSPOT_CONNECTION])
            .await
            .is_some()
    {
        HOTSPOT.store(true, Ordering::Relaxed);
        tracing::warn!(
            ssid,
            "no network: setup hotspot started. Join it and open http://10.42.0.1:{}/setup/wifi",
            port()
        );
    } else {
        tracing::error!(
            "no network, and the setup hotspot did not start. Check that NetworkManager runs and `sudo -n nmcli` works"
        );
    }
}

/// Runs every minute in the server. Starts the setup hotspot when there is no network.
pub async fn watch_network() -> laravel::Result<()> {
    if Process::new(["nmcli", "--version"])
        .run()
        .await
        .map(|r| r.failed())
        .unwrap_or(true)
    {
        return Ok(());
    }
    let first = !std::mem::replace(&mut STATE.lock().unwrap().booted, true);
    if first {
        // Give saved networks time to connect after boot.
        for _ in 0..15 {
            if online().await {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }
    let active = hotspot_active().await;
    HOTSPOT.store(active, Ordering::Relaxed);
    if !online().await && !active {
        let config = laravel::config().section::<PiConfig>().clone();
        start_hotspot(&config).await;
    }
    Ok(())
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// `GET /setup/wifi`: pick a network for the Pi.
pub async fn show() -> laravel::Result<Html> {
    let config = laravel::config().section::<PiConfig>().clone();
    let state = STATE.lock().unwrap().clone();
    let networks = if state.networks.is_empty() {
        scan(&config.wifi_interface).await
    } else {
        state.networks
    };
    let options: String = networks
        .iter()
        .map(|n| {
            format!(
                "<option value=\"{v}\">{v} ({s}%{lock})</option>",
                v = escape(&n.ssid),
                s = n.signal,
                lock = if n.secured { ", password" } else { ", open" }
            )
        })
        .collect();
    let message = state
        .message
        .map(|m| format!("<p class=\"note\">{}</p>", escape(&m)))
        .unwrap_or_default();
    let name = escape(&laravel::config().app.name);
    Ok(Html::raw(
        include_str!("../stubs/setup-wifi.html")
            .replace("{{NAME}}", &name)
            .replace("{{OPTIONS}}", &options)
            .replace("{{MESSAGE}}", &message),
    ))
}

#[laravel::input]
#[validate(anyone)]
pub struct SaveNetwork {
    #[validate(required, max_length(32))]
    pub ssid: String,
    #[validate(max_length(63))]
    pub password: Option<String>,
}

/// `POST /api/pi/wifi`: save a network. In setup mode, switch to it.
pub async fn store(Valid(input): Valid<SaveNetwork>) -> laravel::Result<Json<Value>> {
    let config = laravel::config().section::<PiConfig>().clone();
    let password = input.password.unwrap_or_default();
    if let Err(message) = wifi::validate(&input.ssid, &password) {
        laravel::abort!(422, "{message}");
    }
    let _ = nmcli(&["connection", "delete", &wifi::connection_name(&input.ssid)]).await;
    let args = wifi::add_args(&config.wifi_interface, &input.ssid, &password);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    if nmcli(&args).await.is_none() {
        laravel::abort!(
            500,
            "NetworkManager did not save the network. Check that `sudo -n nmcli` works for the app user."
        );
    }

    let switching = hotspot_active().await;
    if switching {
        let ssid = input.ssid.clone();
        tokio::spawn(async move {
            // Let this response reach the browser before the hotspot goes away.
            tokio::time::sleep(Duration::from_secs(3)).await;
            let _ = nmcli(&["connection", "down", HOTSPOT_CONNECTION]).await;
            if nmcli(&["connection", "up", &wifi::connection_name(&ssid)])
                .await
                .is_some()
            {
                STATE.lock().unwrap().message = None;
                HOTSPOT.store(false, Ordering::Relaxed);
                tracing::info!(ssid, "joined the network");
            } else {
                STATE.lock().unwrap().message = Some(format!(
                    "Could not join \"{ssid}\". Check the password and try again."
                ));
                let _ = nmcli(&["connection", "up", HOTSPOT_CONNECTION]).await;
                tracing::warn!(ssid, "could not join the network; setup hotspot is back");
            }
        });
    }
    let host = std::fs::read_to_string("/etc/hostname").unwrap_or_default();
    Ok(Json(json!({
        "saved": input.ssid,
        "switching": switching,
        "url": format!("http://{}.local:{}", host.trim(), port()),
    })))
}
