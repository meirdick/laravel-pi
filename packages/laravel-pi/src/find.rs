//! `pi:find`: look for Raspberry Pis on the local network.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

use tokio::io::AsyncReadExt;
use tokio::net::{TcpStream, UdpSocket};
use tokio::task::JoinSet;

/// MAC prefixes of Raspberry Pi boards (Raspberry Pi Foundation and Raspberry Pi Ltd).
const PI_PREFIXES: [&str; 7] = [
    "b8:27:eb", "dc:a6:32", "e4:5f:01", "d8:3a:dd", "2c:cf:67", "28:cd:c1", "88:a2:9e",
];

/// A host that answers SSH.
#[derive(Debug, Clone)]
pub struct Found {
    pub ip: Ipv4Addr,
    pub ssh: String,
    pub app: bool,
    pub mac: Option<String>,
}

impl Found {
    /// `true` when the MAC address belongs to a Raspberry Pi.
    pub fn is_pi(&self) -> bool {
        self.mac.as_deref().is_some_and(is_pi_mac)
    }
}

pub fn is_pi_mac(mac: &str) -> bool {
    let mac = mac.to_lowercase();
    PI_PREFIXES.iter().any(|prefix| mac.starts_with(prefix))
}

/// This machine's address on the network that has the default route.
pub async fn local_ipv4() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").await.ok()?;
    // Connecting a UDP socket sends nothing; it only picks the route.
    socket.connect("8.8.8.8:53").await.ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() => Some(ip),
        _ => None,
    }
}

async fn open(ip: Ipv4Addr, port: u16) -> Option<TcpStream> {
    tokio::time::timeout(
        Duration::from_millis(700),
        TcpStream::connect(SocketAddr::from((ip, port))),
    )
    .await
    .ok()?
    .ok()
}

async fn probe(ip: Ipv4Addr, app_port: u16) -> Option<Found> {
    let mut stream = open(ip, 22).await?;
    let mut banner = [0u8; 128];
    let read = tokio::time::timeout(Duration::from_secs(2), stream.read(&mut banner))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(0);
    let ssh = String::from_utf8_lossy(&banner[..read])
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .to_owned();
    Some(Found {
        ip,
        ssh,
        app: open(ip, app_port).await.is_some(),
        mac: None,
    })
}

/// Scan the /24 network around `local` for SSH hosts.
pub async fn scan(local: Ipv4Addr, app_port: u16) -> Vec<Found> {
    let [a, b, c, _] = local.octets();
    let mut tasks = JoinSet::new();
    for d in 1..=254u8 {
        let ip = Ipv4Addr::new(a, b, c, d);
        if ip != local {
            tasks.spawn(probe(ip, app_port));
        }
    }
    let mut found = Vec::new();
    while let Some(result) = tasks.join_next().await {
        if let Ok(Some(host)) = result {
            found.push(host);
        }
    }
    let table = arp_table();
    for host in &mut found {
        host.mac = table
            .iter()
            .find(|(ip, _)| *ip == host.ip)
            .map(|(_, mac)| mac.clone());
    }
    found.sort_by_key(|host| (!host.is_pi(), host.ip));
    found
}

/// IP and MAC pairs from the ARP cache (Linux `/proc/net/arp`, else `arp -an`).
fn arp_table() -> Vec<(Ipv4Addr, String)> {
    if let Ok(text) = std::fs::read_to_string("/proc/net/arp") {
        return text
            .lines()
            .skip(1)
            .filter_map(|line| {
                let cols: Vec<&str> = line.split_whitespace().collect();
                let ip = cols.first()?.parse().ok()?;
                let mac = cols.get(3)?;
                (*mac != "00:00:00:00:00:00").then(|| (ip, (*mac).to_owned()))
            })
            .collect();
    }
    let Ok(output) = std::process::Command::new("arp").arg("-an").output() else {
        return Vec::new();
    };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let ip = line.split('(').nth(1)?.split(')').next()?.parse().ok()?;
            let mac = line.split(" at ").nth(1)?.split_whitespace().next()?;
            mac.contains(':').then(|| (ip, normalize_mac(mac)))
        })
        .collect()
}

/// macOS prints `b8:27:eb:1:2:3`; pad each part to two digits.
fn normalize_mac(mac: &str) -> String {
    mac.split(':')
        .map(|part| format!("{part:0>2}"))
        .collect::<Vec<_>>()
        .join(":")
        .to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_raspberry_pi_macs() {
        assert!(is_pi_mac("B8:27:EB:12:34:56"));
        assert!(is_pi_mac("2c:cf:67:00:00:01"));
        assert!(is_pi_mac("88:a2:9e:00:00:01"));
        assert!(!is_pi_mac("34:fd:70:c1:b4:a2"));
        assert_eq!(normalize_mac("b8:27:eb:1:2:3"), "b8:27:eb:01:02:03");
    }
}
