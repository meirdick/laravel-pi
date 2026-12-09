//! Wi-Fi on the Pi through NetworkManager (`nmcli`).
//!
//! Network names are used exactly as given: a name with a trailing space is
//! a different network, so nothing here trims it.

use serde::Serialize;

use crate::remote::quote;

/// Name of the NetworkManager connection for the setup hotspot.
pub const HOTSPOT_CONNECTION: &str = "laravel-pi-setup";

/// A network in a scan.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Network {
    pub ssid: String,
    pub signal: u8,
    pub secured: bool,
}

/// Check a network name and password before they reach `nmcli`.
pub fn validate(ssid: &str, password: &str) -> Result<(), String> {
    if ssid.is_empty() || ssid.len() > 32 {
        return Err("A network name has 1 to 32 bytes.".into());
    }
    if !password.is_empty() && !(8..=63).contains(&password.len()) {
        return Err(
            "A Wi-Fi password has 8 to 63 characters. Leave it empty for an open network.".into(),
        );
    }
    Ok(())
}

/// The connection name for a saved network.
pub fn connection_name(ssid: &str) -> String {
    format!("wifi-{ssid}")
}

/// Arguments for `nmcli` that save a network (and replace a saved one with the same name).
pub fn add_args(interface: &str, ssid: &str, password: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "connection",
        "add",
        "type",
        "wifi",
        "ifname",
        interface,
        "con-name",
        &connection_name(ssid),
        "ssid",
        ssid,
        "connection.autoconnect",
        "yes",
    ]
    .iter()
    .map(|arg| (*arg).to_owned())
    .collect();
    if !password.is_empty() {
        args.extend(["wifi-sec.key-mgmt", "wpa-psk", "wifi-sec.psk", password].map(str::to_owned));
    }
    args
}

/// Arguments for `nmcli` that create the open setup hotspot.
pub fn hotspot_args(interface: &str, ssid: &str) -> Vec<String> {
    [
        "connection",
        "add",
        "type",
        "wifi",
        "ifname",
        interface,
        "con-name",
        HOTSPOT_CONNECTION,
        "autoconnect",
        "no",
        "ssid",
        ssid,
        "802-11-wireless.mode",
        "ap",
        "802-11-wireless.band",
        "bg",
        "ipv4.method",
        "shared",
    ]
    .iter()
    .map(|arg| (*arg).to_owned())
    .collect()
}

/// A shell script that saves a network on the Pi. `--now` connects at once.
pub fn save_script(interface: &str, ssid: &str, password: &str, now: bool) -> String {
    let name = quote(&connection_name(ssid));
    let add = add_args(interface, ssid, password)
        .iter()
        .map(|arg| quote(arg))
        .collect::<Vec<_>>()
        .join(" ");
    let mut script = format!(
        "set -e\nsudo -n nmcli connection delete {name} >/dev/null 2>&1 || true\nsudo -n nmcli {add} >/dev/null\necho saved\n"
    );
    if now {
        script.push_str(&format!(
            "sudo -n nmcli connection up {name} >/dev/null && echo connected\n"
        ));
    }
    script
}

/// Parse `nmcli -t -f SSID,SIGNAL,SECURITY device wifi list`. Strongest first, one entry per name.
pub fn parse_scan(output: &str) -> Vec<Network> {
    let mut networks: Vec<Network> = Vec::new();
    for line in output.lines() {
        let fields = split_terse(line);
        let [ssid, signal, security] = fields.as_slice() else {
            continue;
        };
        if ssid.is_empty() {
            continue;
        }
        let network = Network {
            ssid: ssid.clone(),
            signal: signal.parse().unwrap_or(0),
            secured: !security.is_empty() && security != "--",
        };
        match networks.iter_mut().find(|n| n.ssid == network.ssid) {
            Some(known) if known.signal < network.signal => *known = network,
            Some(_) => {}
            None => networks.push(network),
        }
    }
    networks.sort_by_key(|n| std::cmp::Reverse(n.signal));
    networks
}

/// Split one `nmcli -t` line on `:`, honoring `\:` and `\\` escapes.
fn split_terse(line: &str) -> Vec<String> {
    let mut fields = vec![String::new()];
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                if let Some(next) = chars.next() {
                    fields.last_mut().unwrap().push(next);
                }
            }
            ':' => fields.push(String::new()),
            c => fields.last_mut().unwrap().push(c),
        }
    }
    fields
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_spaces_in_network_names() {
        let args = add_args("wlan0", "Garden Guest ", "garden-pass");
        assert!(args.contains(&"Garden Guest ".to_owned()));
        assert!(
            save_script("wlan0", "Garden Guest ", "garden-pass", false).contains("'Garden Guest '")
        );
    }

    #[test]
    fn open_networks_have_no_security() {
        assert!(
            !add_args("wlan0", "Cafe", "")
                .iter()
                .any(|a| a == "wifi-sec.psk")
        );
    }

    #[test]
    fn validates_names_and_passwords() {
        assert!(validate("Home", "short").is_err());
        assert!(validate("", "").is_err());
        assert!(validate(&"x".repeat(33), "").is_err());
        assert!(validate("Home", "").is_ok());
        assert!(validate("Home", "password").is_ok());
    }

    #[test]
    fn parses_scans_with_escaped_colons() {
        let scan = "Home:80:WPA2\nCafe\\: Main:40:\nHome:90:WPA2\n:70:WPA2\n";
        assert_eq!(
            parse_scan(scan),
            vec![
                Network {
                    ssid: "Home".into(),
                    signal: 90,
                    secured: true
                },
                Network {
                    ssid: "Cafe: Main".into(),
                    signal: 40,
                    secured: false
                },
            ]
        );
    }
}
