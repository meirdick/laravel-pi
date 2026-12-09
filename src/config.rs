use laravel::config::Section;

/// Settings for `laravel-pi`, from `.env`.
#[derive(Debug, Clone, Section)]
pub struct PiConfig {
    /// SSH target for `pi:*` commands, such as `ada@raspberrypi.local`.
    /// Empty: `pi:deploy` finds the Pi and asks.
    #[env("PI_HOST", default = "")]
    pub host: String,

    /// App folder on the Pi. Empty: `~/<app binary name>`.
    #[env("PI_DIR", default = "")]
    pub dir: String,

    /// Rust target for the Pi. Empty: ask the Pi (64-bit Raspberry Pi OS:
    /// `aarch64-unknown-linux-gnu`; 32-bit: `armv7-unknown-linux-gnueabihf`;
    /// Pi Zero and Pi 1: `arm-unknown-linux-gnueabihf`).
    #[env("PI_TARGET", default = "")]
    pub target: String,

    /// Code that unlocks the dashboard, the API, and the app's pages. Empty:
    /// no lock (a laptop). `pi:deploy` sets one on the Pi.
    #[env("PI_ACCESS_CODE", default = "")]
    pub access_code: String,

    /// Extra hosts to answer in production, comma-separated, such as the Pi's
    /// LAN address. `*` answers any host.
    #[env("TRUSTED_HOSTS", separator = ",")]
    pub trusted_hosts: Vec<String>,

    /// The dashboard (`/pi`). Turn it off to serve only your own pages.
    #[env("PI_DASHBOARD", default = true)]
    pub dashboard: bool,

    /// On the Pi: start a setup hotspot when no network answers at boot,
    /// and serve the Wi-Fi setup page at `/setup/wifi`.
    #[env("PI_WIFI_SETUP", default = false)]
    pub wifi_setup: bool,

    /// Name of the setup hotspot. Empty: `<APP_NAME> Setup`.
    #[env("PI_WIFI_SETUP_SSID", default = "")]
    pub wifi_setup_ssid: String,

    /// Wi-Fi interface on the Pi.
    #[env("PI_WIFI_INTERFACE", default = "wlan0")]
    pub wifi_interface: String,
}

impl PiConfig {
    /// The setup hotspot name.
    pub fn setup_ssid(&self, app_name: &str) -> String {
        if self.wifi_setup_ssid.trim().is_empty() {
            let mut name: String = format!("{app_name} Setup").chars().take(32).collect();
            name.truncate(name.trim_end().len());
            name
        } else {
            self.wifi_setup_ssid.clone()
        }
    }

    /// Hosts the app answers in production: loopback, mDNS (`*.local`), this
    /// machine's hostname, and `TRUSTED_HOSTS`.
    pub fn hosts(&self) -> Vec<String> {
        let mut hosts = vec![
            "localhost".to_owned(),
            "127.0.0.1".to_owned(),
            "*.local".to_owned(),
            // The setup hotspot's address.
            "10.42.0.1".to_owned(),
        ];
        if let Ok(name) = std::fs::read_to_string("/etc/hostname") {
            let name = name.trim();
            if !name.is_empty() {
                hosts.push(name.to_owned());
            }
        }
        hosts.extend(
            self.trusted_hosts
                .iter()
                .map(|host| host.trim().to_owned())
                .filter(|host| !host.is_empty()),
        );
        hosts
    }
}

/// This machine's name: `/etc/hostname`, then the `hostname` command, then
/// `this computer`.
pub fn hostname() -> String {
    std::fs::read_to_string("/etc/hostname")
        .ok()
        .or_else(|| {
            std::process::Command::new("hostname")
                .output()
                .ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        })
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "this computer".to_owned())
}
