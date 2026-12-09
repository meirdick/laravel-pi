//! The course relay, with the `learn` feature: the course site
//! (`PI_LEARN_RELAY`) sees this Pi.
//!
//! The server process posts the Pi's state to the relay about 150 ms after
//! pin events, every 2 seconds while a lesson page is watching, and every
//! 20 seconds otherwise. A learner pairs a browser by typing the code the Pi
//! shows. The relay is read-only: the course site can't change the pins.
//!
//! - `GET /api/pi/learn`: the code, the course link, and whether a lesson is watching.
//! - `POST /api/pi/learn/unpair`: ends every pairing and gets a new code.
//!
//! `PI_LEARN=false` turns it off.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use laravel::config::Section;
use laravel::http::client;
use laravel::prelude::*;
use laravel::storage;
use laravel_rust_gpio::{Gpio, GpioEvent};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::broadcast::error::RecvError;
use tokio::time::Instant;

/// This Pi's id and secret, on the `local` disk.
const IDENTITY_FILE: &str = "pi/learn.json";
/// Between updates while a lesson page is watching.
const WATCHING_EVERY: Duration = Duration::from_secs(2);
/// Between updates while no one is watching.
const IDLE_EVERY: Duration = Duration::from_secs(20);
/// Between tries while the relay can't be reached.
const OFFLINE_EVERY: Duration = Duration::from_secs(30);
/// How long to collect pin events before sending them.
const BATCH_DELAY: Duration = Duration::from_millis(150);
/// Get a new code when the current one has less than this left.
const REFRESH_BEFORE: Duration = Duration::from_secs(60);
/// The longest a code works.
const CODE_LIFETIME: Duration = Duration::from_secs(15 * 60);
/// The most events kept while waiting to send them.
const MAX_EVENTS: usize = 40;
/// The longest one relay request may take.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

/// Settings for the course connection, from `.env`. Separate from
/// [`PiConfig`](crate::PiConfig), so apps without the feature see no change.
#[derive(Debug, Clone, Section)]
pub struct LearnConfig {
    /// Connect to the course site, so its lessons see this Pi.
    #[env("PI_LEARN", default = true)]
    pub enabled: bool,

    /// The course site and its relay.
    #[env("PI_LEARN_RELAY", default = "https://learn.pi.meirdick.com")]
    pub relay: String,
}

impl LearnConfig {
    /// The relay's base URL, without a trailing slash.
    pub fn relay_url(&self) -> String {
        self.relay.trim().trim_end_matches('/').to_owned()
    }
}

/// This Pi's name and password on the relay: 32 lowercase hex characters each.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Identity {
    pub id: String,
    pub secret: String,
}

impl Identity {
    fn generate() -> Self {
        Self {
            id: laravel::str::uuid().simple().to_string(),
            secret: laravel::str::uuid().simple().to_string(),
        }
    }

    /// The identity in `bytes`, if it is a valid one.
    fn parse(bytes: &[u8]) -> Option<Self> {
        serde_json::from_slice::<Self>(bytes)
            .ok()
            .filter(|identity| is_hex32(&identity.id) && is_hex32(&identity.secret))
    }
}

fn is_hex32(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

static IDENTITY: tokio::sync::OnceCell<Identity> = tokio::sync::OnceCell::const_new();

/// This Pi's identity: read from `pi/learn.json`, or made and saved on first use.
pub async fn identity() -> laravel::Result<Identity> {
    IDENTITY
        .get_or_try_init(|| async {
            let disk = storage::disk("local")?;
            if disk.exists(IDENTITY_FILE).await? {
                if let Some(identity) = Identity::parse(&disk.get(IDENTITY_FILE).await?) {
                    return Ok(identity);
                }
                tracing::warn!("Learn: {IDENTITY_FILE} is not valid. Making a new one.");
            }
            let identity = Identity::generate();
            let text = serde_json::to_string_pretty(&identity)
                .map_err(|e| laravel::Error::msg(e.to_string()))?;
            disk.put(IDENTITY_FILE, text).await?;
            Ok(identity)
        })
        .await
        .cloned()
}

/// A pairing code from the relay.
#[derive(Debug, Clone)]
struct Code {
    code: String,
    expires_at_ms: u64,
    /// When to get a new one, on this machine's clock.
    refresh_at: Instant,
}

/// How long a code is good for, before the minute when a new one is due.
/// `relay_now_ms` is the relay's clock (its `Date` header), or this one's, so a
/// Pi with a wrong clock still counts right.
fn fresh_for(expires_at_ms: u64, relay_now_ms: u64) -> Duration {
    Duration::from_millis(expires_at_ms.saturating_sub(relay_now_ms))
        .min(CODE_LIFETIME)
        .saturating_sub(REFRESH_BEFORE)
}

/// Milliseconds since 1970 in an HTTP `Date` header.
fn http_date_ms(value: &str) -> Option<u64> {
    let timestamp = laravel::time::fmt::rfc2822::DateTimeParser::new()
        .parse_timestamp(value)
        .ok()?;
    u64::try_from(timestamp.as_millisecond()).ok()
}

fn now_ms() -> u64 {
    GpioEvent::now_ms()
}

/// What the relay client knows, for `GET /api/pi/learn`.
#[derive(Debug, Default)]
struct Link {
    code: Option<Code>,
    /// The last relay request worked.
    connected: bool,
    /// The last update said a browser is watching.
    watching: bool,
    /// The relay can't be reached and that was logged.
    outage: bool,
}

static LINK: LazyLock<Mutex<Link>> = LazyLock::new(Mutex::default);
/// One code request at a time.
static CODE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// Set while the relay client runs.
static RUNNING: AtomicBool = AtomicBool::new(false);

fn link() -> MutexGuard<'static, Link> {
    LINK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn went_online() {
    let mut link = link();
    link.connected = true;
    if link.outage {
        link.outage = false;
        tracing::info!("Learn: connected to the course site again.");
    }
}

/// Logs once per outage, not on every try.
fn went_offline(relay: &str, error: &laravel::Error) {
    let mut link = link();
    link.connected = false;
    link.watching = false;
    if !link.outage {
        link.outage = true;
        tracing::warn!(
            "Learn: can't reach the course site at {relay}: {error}. Trying again every {} seconds.",
            OFFLINE_EVERY.as_secs()
        );
    }
}

/// `POST R/relay/pis/{id}/{action}` with the secret. Fails on any status but 2xx.
async fn relay(
    pi: &LearnConfig,
    action: &str,
    body: Option<Value>,
) -> laravel::Result<client::Response> {
    let identity = identity().await?;
    let url = format!("{}/relay/pis/{}/{action}", pi.relay_url(), identity.id);
    let mut request = client::post(url)
        .token(&identity.secret)
        .accept_json()
        .timeout(REQUEST_TIMEOUT);
    if let Some(body) = body {
        request = request.json(body);
    }
    let response = request.await?;
    if response.status() == 403 {
        return Err(laravel::Error::msg(format!(
            "the course site does not know this Pi's secret. Delete storage/app/{IDENTITY_FILE} to start over"
        )));
    }
    if !response.successful() {
        return Err(laravel::Error::msg(format!(
            "the course site answered {}",
            response.status()
        )));
    }
    Ok(response)
}

/// `POST R/relay/pis/{id}/code`: a new code.
async fn new_code(pi: &LearnConfig) -> laravel::Result<Code> {
    #[derive(Deserialize)]
    struct Reply {
        code: String,
        expires_at_ms: u64,
    }
    let response = relay(pi, "code", None).await?;
    let reply: Reply = response.json()?;
    let relay_now = response
        .header("date")
        .and_then(http_date_ms)
        .unwrap_or_else(now_ms);
    Ok(Code {
        refresh_at: Instant::now() + fresh_for(reply.expires_at_ms, relay_now),
        code: reply.code,
        expires_at_ms: reply.expires_at_ms,
    })
}

/// The current code, or a new one when it has less than a minute left.
/// `None` when the relay can't be reached.
async fn current_code(pi: &LearnConfig) -> Option<Code> {
    let _one_at_a_time = CODE_LOCK.lock().await;
    if let Some(code) = link().code.clone()
        && Instant::now() < code.refresh_at
    {
        return Some(code);
    }
    match new_code(pi).await {
        Ok(code) => {
            went_online();
            link().code = Some(code.clone());
            Some(code)
        }
        Err(error) => {
            went_offline(&pi.relay_url(), &error);
            None
        }
    }
}

/// What `GET /api/pi/learn` returns.
#[derive(Debug, Clone, Serialize)]
pub struct Status {
    /// `PI_LEARN_RELAY`.
    pub relay: String,
    /// Where the learner types the code.
    pub course_url: String,
    /// `true` when the Pi reaches the relay.
    pub connected: bool,
    /// `true` when a lesson page is watching this Pi.
    pub watching: bool,
    /// The code to type, such as `KTR-482`. `None` while not connected.
    pub code: Option<String>,
    /// When the code stops working, on the relay's clock.
    pub expires_at_ms: Option<u64>,
}

/// The code, the course link, and whether a lesson is watching. Gets a new
/// code when the current one has less than a minute left.
pub async fn status(pi: &LearnConfig) -> Status {
    let code = current_code(pi).await;
    let link = link();
    let code = code.filter(|_| link.connected);
    Status {
        relay: pi.relay_url(),
        course_url: pi.relay_url(),
        connected: link.connected,
        watching: link.connected && link.watching,
        expires_at_ms: code.as_ref().map(|code| code.expires_at_ms),
        code: code.map(|code| code.code),
    }
}

/// `GET /api/pi/learn`
pub async fn show(pi: Section<LearnConfig>) -> Json<Status> {
    Json(status(&pi).await)
}

/// `POST /api/pi/learn/unpair`: ends every pairing on the course site, then
/// gets a new code.
pub async fn unpair(pi: Section<LearnConfig>) -> laravel::Result<Json<Status>> {
    {
        let _one_at_a_time = CODE_LOCK.lock().await;
        if let Err(error) = relay(&pi, "unpair", None).await {
            went_offline(&pi.relay_url(), &error);
            laravel::abort!(
                503,
                "The Pi can't reach the course site right now, so the pairing did not end. Try again soon."
            );
        }
        went_online();
        let mut link = link();
        link.code = None;
        link.watching = false;
    }
    Ok(Json(status(&pi).await))
}

/// The Pi's state for the relay. The first four come from `/api/pi/state`.
fn snapshot(gpio: &Gpio, diagram: Option<Value>) -> Value {
    json!({
        "wiring": gpio.parts(),
        "devices": gpio.devices(),
        "pins": gpio.snapshots(),
        "telemetry": gpio.telemetry(),
        "diagram": diagram,
    })
}

/// The body of `POST R/relay/pis/{id}/update`. Leaves out `events` when there are none.
fn update_body(snapshot: Value, events: &[GpioEvent]) -> Value {
    let mut body = json!({
        "version": env!("CARGO_PKG_VERSION"),
        "snapshot": snapshot,
    });
    if !events.is_empty() {
        body["events"] = json!(events);
    }
    body
}

/// Adds `event`, keeping only the newest [`MAX_EVENTS`].
fn keep(events: &mut Vec<GpioEvent>, event: GpioEvent) {
    events.push(event);
    if events.len() > MAX_EVENTS {
        events.drain(..events.len() - MAX_EVENTS);
    }
}

/// Sends the state and `events`. Returns whether a lesson page is watching.
async fn send_update(pi: &LearnConfig, gpio: &Gpio, events: &[GpioEvent]) -> laravel::Result<bool> {
    #[derive(Deserialize)]
    struct Reply {
        #[serde(default)]
        watching: bool,
    }
    let diagram = crate::diagram::current().await.unwrap_or_else(|error| {
        tracing::debug!("Learn: could not read the wiring diagram: {error}");
        None
    });
    let body = update_body(snapshot(gpio, diagram), events);
    let reply: Reply = relay(pi, "update", Some(body)).await?.json()?;
    Ok(reply.watching)
}

/// Clears [`RUNNING`] when the client stops, even by a panic, so the tick
/// starts it again.
struct Running;

impl Drop for Running {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

/// The `pi-learn` tick: starts the relay client in the server process, and
/// starts it again if it stopped.
pub async fn start(pi: Section<LearnConfig>, gpio: Inject<Gpio>) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let pi = LearnConfig::clone(&pi);
    // `laravel::task::spawn`, not `tokio::spawn`: the HTTP client needs the app context.
    laravel::task::spawn(async move {
        let _running = Running;
        run(pi, gpio).await;
    });
}

async fn run(pi: LearnConfig, gpio: Inject<Gpio>) {
    let course = pi.relay_url();
    let mut announced = false;
    let announce = async |announced: &mut bool| {
        if *announced {
            return;
        }
        if let Some(code) = current_code(&pi).await {
            *announced = true;
            tracing::info!("Learn: open {course} and type the code {}", code.code);
        }
    };
    announce(&mut announced).await;

    let mut rx = gpio.subscribe();
    let mut subscribed = true;
    let mut events: Vec<GpioEvent> = Vec::new();
    let mut next = Instant::now();
    let mut flush_at: Option<Instant> = None;
    loop {
        let wake = flush_at.map_or(next, |at| at.min(next));
        tokio::select! {
            received = rx.recv(), if subscribed => match received {
                Ok(event) => {
                    keep(&mut events, event);
                    // Send events right away, in small batches, so a lesson that was
                    // just opened sees a press without waiting for the next update.
                    // During an outage they wait for the next try instead.
                    if flush_at.is_none() && link().connected {
                        flush_at = Some(Instant::now() + BATCH_DELAY);
                    }
                }
                Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => subscribed = false,
            },
            () = tokio::time::sleep_until(wake) => {
                flush_at = None;
                let batch = std::mem::take(&mut events);
                let wait = match send_update(&pi, &gpio, &batch).await {
                    Ok(watching) => {
                        went_online();
                        link().watching = watching;
                        announce(&mut announced).await;
                        if watching { WATCHING_EVERY } else { IDLE_EVERY }
                    }
                    Err(error) => {
                        went_offline(&course, &error);
                        // Keep the events for the next try.
                        for event in std::mem::replace(&mut events, batch) {
                            keep(&mut events, event);
                        }
                        OFFLINE_EVERY
                    }
                };
                next = Instant::now() + wait;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identities_are_32_lowercase_hex() {
        let identity = Identity::generate();
        assert!(is_hex32(&identity.id), "{}", identity.id);
        assert!(is_hex32(&identity.secret), "{}", identity.secret);
        assert_ne!(identity.id, identity.secret);
        assert_ne!(identity, Identity::generate());
    }

    #[test]
    fn a_saved_identity_reads_back() {
        let identity = Identity::generate();
        let text = serde_json::to_string_pretty(&identity).unwrap();
        assert_eq!(Identity::parse(text.as_bytes()), Some(identity));
    }

    #[test]
    fn a_broken_identity_file_is_not_used() {
        let good = "0123456789abcdef0123456789abcdef";
        assert!(Identity::parse(b"").is_none());
        assert!(Identity::parse(b"not json").is_none());
        assert!(Identity::parse(format!(r#"{{"id":"{good}"}}"#).as_bytes()).is_none());
        let upper = good.to_uppercase();
        assert!(
            Identity::parse(format!(r#"{{"id":"{upper}","secret":"{good}"}}"#).as_bytes())
                .is_none()
        );
        assert!(
            Identity::parse(format!(r#"{{"id":"{good}","secret":"abc"}}"#).as_bytes()).is_none()
        );
        assert!(
            Identity::parse(format!(r#"{{"id":"{good}","secret":"{good}"}}"#).as_bytes()).is_some()
        );
    }

    #[test]
    fn codes_are_renewed_a_minute_before_they_expire() {
        let now = 1_000_000;
        let minutes = |n: u64| Duration::from_secs(n * 60);
        assert_eq!(fresh_for(now + 15 * 60_000, now), minutes(14));
        assert_eq!(fresh_for(now + 90_000, now), Duration::from_secs(30));
        assert_eq!(fresh_for(now + 30_000, now), Duration::ZERO);
        assert_eq!(fresh_for(now - 5, now), Duration::ZERO);
        // A wrong clock can't make a code last longer than a code lives.
        assert_eq!(fresh_for(now + 600 * 60_000, now), minutes(14));
    }

    #[test]
    fn the_relay_clock_comes_from_the_date_header() {
        assert_eq!(
            http_date_ms("Wed, 09 Dec 2026 10:00:00 GMT"),
            Some(1_796_810_400_000)
        );
        assert_eq!(http_date_ms("yesterday"), None);
    }

    #[test]
    fn the_snapshot_has_the_state_and_the_diagram() {
        let gpio = Gpio::mock();
        let mut wiring = laravel_rust_gpio::Wiring::new();
        wiring.led("status_led", 17);
        gpio.wire(&wiring).unwrap();
        gpio.set_up();

        let diagram = json!({ "parts": [], "connections": [] });
        let snapshot = snapshot(&gpio, Some(diagram.clone()));
        let keys: Vec<&str> = snapshot
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys.len(), 5);
        for key in ["wiring", "devices", "pins", "telemetry", "diagram"] {
            assert!(keys.contains(&key), "{key}");
        }
        assert_eq!(snapshot["wiring"][0]["name"], "status_led");
        assert_eq!(snapshot["wiring"][0]["pin"], 17);
        assert_eq!(snapshot["pins"], json!(gpio.snapshots()));
        assert_eq!(snapshot["diagram"], diagram);
        assert!(snapshot["telemetry"].is_object());

        assert_eq!(super::snapshot(&gpio, None)["diagram"], Value::Null);
    }

    #[test]
    fn updates_carry_the_version_and_events_oldest_first() {
        let gpio = Gpio::mock();
        let mut rx = gpio.subscribe();
        gpio.pin(17).high().unwrap();
        gpio.pin(17).low().unwrap();
        let events = vec![rx.try_recv().unwrap(), rx.try_recv().unwrap()];

        let body = update_body(json!({ "pins": [] }), &events);
        assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(body["snapshot"], json!({ "pins": [] }));
        assert_eq!(body["events"][0]["level"], "high");
        assert_eq!(body["events"][1]["level"], "low");
        for key in [
            "id",
            "timestamp_ms",
            "kind",
            "pin",
            "name",
            "label",
            "level",
            "mode",
            "pwm",
            "message",
            "state",
        ] {
            assert!(body["events"][0].get(key).is_some(), "{key}");
        }

        let quiet = update_body(json!({}), &[]);
        assert!(quiet.get("events").is_none());
    }

    #[test]
    fn only_the_newest_events_are_kept() {
        let gpio = Gpio::mock();
        let mut rx = gpio.subscribe();
        let mut events = Vec::new();
        for _ in 0..(MAX_EVENTS + 5) {
            gpio.pin(17).toggle().unwrap();
            keep(&mut events, rx.try_recv().unwrap());
        }
        assert_eq!(events.len(), MAX_EVENTS);
        assert!(events.windows(2).all(|pair| pair[0].id < pair[1].id));
        assert_eq!(
            events.last().unwrap().id,
            events[0].id + MAX_EVENTS as u64 - 1
        );
    }
}
