//! The course relay, with the `learn` feature: the course site
//! (`PI_LEARN_RELAY`) sees this Pi.
//!
//! The server process posts the Pi's state to the relay about 150 ms after
//! pin events, every 2 seconds while a lesson page is watching, and every
//! 20 seconds otherwise. A learner pairs a browser by typing the code the Pi
//! shows.
//!
//! The relay answers each update with messages from the course: a lesson's
//! wiring diagram (kept as an offer until the learner uses it on the
//! dashboard), the open lesson (its drawing shows on the Board page while the
//! lesson is open), the learner's progress, try-it presses and switches, and
//! lesson commands to run, such as `blink 5`. Presses, switches and commands
//! only run with pretend pins, or on a real Pi after the learner allows it on
//! the dashboard. While a lesson page is watching, the Pi also keeps a listen
//! request open at the relay, so those arrive at once. The last few logged errors go to the course too, so its
//! helper can explain them.
//!
//! - `GET /api/pi/learn`: the code, the course link, whether a lesson is
//!   watching, the offered diagram, the progress, and the try-it setting.
//! - `POST /api/pi/learn/unpair`: ends every pairing and gets a new code.
//! - `POST /api/pi/learn/offer`: use the offered diagram. `DELETE` drops it.
//! - `POST /api/pi/learn/control`: `{ "allowed": true }` lets lessons press and
//!   switch parts on a real Pi.
//!
//! `PI_LEARN=false` turns it off.

use std::collections::VecDeque;
use std::fmt::Debug;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use laravel::config::Section;
use laravel::http::client;
use laravel::prelude::*;
use laravel::storage;
use laravel_rust_gpio::{Gpio, GpioEvent, Level, PartKind};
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
/// A diagram the course sent, until the learner uses or drops it.
const OFFER_FILE: &str = "pi/course-offer.json";
/// The learner's progress, as the course sent it.
const PROGRESS_FILE: &str = "pi/course-progress.json";
/// Whether lessons may press and switch parts on a real Pi.
const CONTROL_FILE: &str = "pi/course-control.json";
const MAX_PROGRESS_BYTES: usize = 64 * 1024;
/// The most recent errors kept for the course.
const MAX_ERRORS: usize = 5;
/// How long a listen request may wait. The relay answers within 25 seconds.
const LISTEN_TIMEOUT: Duration = Duration::from_secs(35);
/// How long a lesson command may run before it is stopped.
const RUN_TIMEOUT: Duration = Duration::from_secs(60);
/// The newest lesson commands kept for the course, with their output.
const MAX_RUNS: usize = 5;
/// The end of a command's output kept for the course.
const MAX_OUTPUT: usize = 4000;
/// Commands a lesson may not run: they serve, change the database, or reach the Pi from a computer.
const NOT_FROM_LESSONS: &[&str] = &[
    "serve",
    "migrate",
    "help",
    "list",
    "tinker",
    "test",
    "gpio:watch",
    "gpio:skill",
];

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
    relay_within(pi, action, body, REQUEST_TIMEOUT).await
}

async fn relay_within(
    pi: &LearnConfig,
    action: &str,
    body: Option<Value>,
    timeout: Duration,
) -> laravel::Result<client::Response> {
    let identity = identity().await?;
    let url = format!("{}/relay/pis/{}/{action}", pi.relay_url(), identity.id);
    let mut request = client::post(url)
        .token(&identity.secret)
        .accept_json()
        .timeout(timeout);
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
    /// The diagram a lesson sent, without the diagram itself: `{ title, url, sent_at_ms }`.
    pub offer: Option<Value>,
    /// The learner's progress, as the course sent it.
    pub progress: Option<Value>,
    /// `pretend` (lessons may always press and switch: no real pins), `allowed`, or `off`.
    pub control: &'static str,
}

/// The code, the course link, and whether a lesson is watching. Gets a new
/// code when the current one has less than a minute left.
pub async fn status(pi: &LearnConfig, gpio: &Gpio) -> Status {
    let code = current_code(pi).await;
    let offer = read_json(OFFER_FILE).await.map(|mut offer| {
        if let Some(fields) = offer.as_object_mut() {
            fields.remove("diagram");
        }
        offer
    });
    let progress = read_json(PROGRESS_FILE).await;
    let control = control_mode(gpio).await;
    let link = link();
    let code = code.filter(|_| link.connected);
    Status {
        offer,
        progress,
        control,
        relay: pi.relay_url(),
        course_url: pi.relay_url(),
        connected: link.connected,
        watching: link.connected && link.watching,
        expires_at_ms: code.as_ref().map(|code| code.expires_at_ms),
        code: code.map(|code| code.code),
    }
}

/// `GET /api/pi/learn`
pub async fn show(pi: Section<LearnConfig>, gpio: Inject<Gpio>) -> Json<Status> {
    Json(status(&pi, &gpio).await)
}

/// `POST /api/pi/learn/unpair`: ends every pairing on the course site, then
/// gets a new code.
pub async fn unpair(pi: Section<LearnConfig>, gpio: Inject<Gpio>) -> laravel::Result<Json<Status>> {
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
    Ok(Json(status(&pi, &gpio).await))
}

/// `POST /api/pi/learn/offer`: show the diagram the course sent on the Board page.
pub async fn use_offer(
    pi: Section<LearnConfig>,
    gpio: Inject<Gpio>,
) -> laravel::Result<Json<Status>> {
    let Some(offer) = read_json(OFFER_FILE).await else {
        laravel::abort!(404, "The course has not sent a diagram.");
    };
    crate::diagram::save(&offer["diagram"]).await?;
    storage::disk("local")?.delete(OFFER_FILE).await?;
    Ok(Json(status(&pi, &gpio).await))
}

/// `DELETE /api/pi/learn/offer`: drop the diagram the course sent.
pub async fn drop_offer(
    pi: Section<LearnConfig>,
    gpio: Inject<Gpio>,
) -> laravel::Result<Json<Status>> {
    let disk = storage::disk("local")?;
    if disk.exists(OFFER_FILE).await? {
        disk.delete(OFFER_FILE).await?;
    }
    Ok(Json(status(&pi, &gpio).await))
}

#[laravel::input]
#[validate(anyone)]
pub struct Control {
    #[validate(required)]
    pub allowed: bool,
}

/// `POST /api/pi/learn/control`: let lessons press and switch parts on a real Pi, or stop them.
pub async fn control(
    pi: Section<LearnConfig>,
    gpio: Inject<Gpio>,
    Valid(body): Valid<Control>,
) -> laravel::Result<Json<Status>> {
    write_json(CONTROL_FILE, &json!({ "allowed": body.allowed })).await?;
    Ok(Json(status(&pi, &gpio).await))
}

/// A JSON file on the `local` disk, or `None` when it is missing or broken.
async fn read_json(path: &str) -> Option<Value> {
    let disk = storage::disk("local").ok()?;
    if !disk.exists(path).await.ok()? {
        return None;
    }
    serde_json::from_slice(&disk.get(path).await.ok()?).ok()
}

async fn write_json(path: &str, value: &Value) -> laravel::Result<()> {
    let text =
        serde_json::to_string_pretty(value).map_err(|e| laravel::Error::msg(e.to_string()))?;
    storage::disk("local")?.put(path, text).await?;
    Ok(())
}

/// Whether lessons may press and switch parts: always with pretend pins, and on
/// a real Pi only after the learner allows it on the dashboard.
async fn control_mode(gpio: &Gpio) -> &'static str {
    if !gpio.is_hardware() {
        return "pretend";
    }
    let allowed = read_json(CONTROL_FILE)
        .await
        .is_some_and(|c| c["allowed"] == true);
    if allowed { "allowed" } else { "off" }
}

// ---- Messages from the course ----

/// What the relay hands over with an update reply, in the order the course sent it.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum FromCourse {
    /// A lesson's wiring diagram. Kept as an offer until the learner uses it.
    Diagram {
        title: String,
        url: String,
        diagram: Value,
    },
    /// The learner's progress, kept as sent.
    Progress { progress: Value },
    /// Press a button, as if someone pushed it.
    Press { part: String },
    /// Switch an output part on or off.
    Switch { part: String, on: bool },
    /// The lesson page that is open, with its drawing. The Board page shows it while it is open.
    Lesson {
        title: String,
        url: String,
        diagram: Option<Value>,
    },
    /// Run one of the app's commands, as `laravel <command> <args>` would.
    Run {
        id: String,
        command: String,
        #[serde(default)]
        args: Vec<String>,
    },
}

/// The lesson open in the course, while a lesson page watches this Pi.
static LESSON: Mutex<Option<Value>> = Mutex::new(None);
/// The newest lesson commands, oldest first.
static RUNS: Mutex<VecDeque<Value>> = Mutex::new(VecDeque::new());
/// Wakes the relay client to send an update now.
static NUDGE: tokio::sync::Notify = tokio::sync::Notify::const_new();
/// Set while the listen loop runs.
static LISTENING: AtomicBool = AtomicBool::new(false);

/// The lesson open in the course, `{ title, url, diagram }`, for the Board page.
pub(crate) fn open_lesson() -> Option<Value> {
    LESSON.lock().unwrap_or_else(|p| p.into_inner()).clone()
}

pub(crate) fn recent_runs() -> Vec<Value> {
    RUNS.lock()
        .unwrap_or_else(|p| p.into_inner())
        .iter()
        .cloned()
        .collect()
}

/// Adds or replaces the run with `run["id"]`.
fn record_run(run: Value) {
    let mut runs = RUNS.lock().unwrap_or_else(|p| p.into_inner());
    runs.retain(|r| r["id"] != run["id"]);
    runs.push_back(run);
    while runs.len() > MAX_RUNS {
        runs.pop_front();
    }
}

/// Why a lesson may not run `command` with `args`, or `None` when it may.
fn refuse_run(command: &str, args: &[String]) -> Option<String> {
    let name_ok = !command.is_empty()
        && command.len() <= 40
        && command.starts_with(|c: char| c.is_ascii_lowercase())
        && command
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_'));
    if !name_ok {
        return Some(format!("\"{command}\" is not a command name."));
    }
    // The app's own commands, and gpio:*; never pi:*, cache:*, db:* and the like.
    let allowed = (!command.contains(':') || command.starts_with("gpio:"))
        && !NOT_FROM_LESSONS.contains(&command);
    if !allowed {
        return Some(format!(
            "A lesson can't run {command}. Run it on your computer."
        ));
    }
    let arg_ok = |a: &String| {
        !a.is_empty()
            && a.len() <= 40
            && !a.starts_with('-')
            && a.chars().all(|c| {
                c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '=' | '+' | '-')
            })
    };
    if args.len() > 8 || !args.iter().all(arg_ok) {
        return Some("Those arguments can't come from a lesson.".to_owned());
    }
    None
}

/// The end of `text`, at most [`MAX_OUTPUT`] bytes.
fn tail(text: &str) -> String {
    if text.len() <= MAX_OUTPUT {
        return text.to_owned();
    }
    let mut start = text.len() - MAX_OUTPUT;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    format!("…{}", &text[start..])
}

/// Runs a lesson command in its own process, as `laravel <command>` does, and keeps its output for the course.
async fn run_command(id: String, command: String, args: Vec<String>) {
    let started = now_ms();
    let base = json!({ "id": id, "command": command, "args": args, "started_at_ms": started });
    let finish = |status: &str, output: String| {
        let mut run = base.clone();
        run["status"] = json!(status);
        run["output"] = json!(tail(&output));
        run["finished_at_ms"] = json!(now_ms());
        record_run(run);
        NUDGE.notify_one();
    };
    let mut running = base.clone();
    running["status"] = json!("running");
    record_run(running);
    NUDGE.notify_one();

    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(error) => return finish("failed", format!("Could not find the app to run: {error}")),
    };
    let child = tokio::process::Command::new(exe)
        .arg(&command)
        .args(&args)
        .current_dir(&laravel::config().app.base_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn();
    let child = match child {
        Ok(child) => child,
        Err(error) => return finish("failed", format!("Could not start {command}: {error}")),
    };
    match tokio::time::timeout(RUN_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(out)) => {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            finish(
                if out.status.success() {
                    "done"
                } else {
                    "failed"
                },
                text,
            );
        }
        Ok(Err(error)) => finish("failed", format!("{command} stopped: {error}")),
        Err(_) => finish(
            "failed",
            format!(
                "{command} ran longer than {} seconds, so it was stopped.",
                RUN_TIMEOUT.as_secs()
            ),
        ),
    }
}

pub(crate) async fn take_message(gpio: &Gpio, message: Value) {
    let message = match serde_json::from_value::<FromCourse>(message) {
        Ok(message) => message,
        Err(error) => return tracing::debug!("Learn: skipped a message from the course: {error}"),
    };
    if let Err(error) = apply(gpio, message).await {
        tracing::warn!("Learn: {error}");
    }
}

async fn apply(gpio: &Gpio, message: FromCourse) -> laravel::Result<()> {
    match message {
        FromCourse::Diagram {
            title,
            url,
            diagram,
        } => {
            write_json(
                OFFER_FILE,
                &json!({ "title": title, "url": url, "diagram": diagram, "sent_at_ms": now_ms() }),
            )
            .await?;
            tracing::info!(
                "Learn: the course sent the wiring for \"{title}\". Open the dashboard to use it."
            );
        }
        FromCourse::Progress { progress } => {
            if progress.to_string().len() <= MAX_PROGRESS_BYTES {
                write_json(PROGRESS_FILE, &progress).await?;
            }
        }
        FromCourse::Press { part } => try_it(gpio, &part, None).await?,
        FromCourse::Switch { part, on } => try_it(gpio, &part, Some(on)).await?,
        FromCourse::Lesson {
            title,
            url,
            diagram,
        } => {
            *LESSON.lock().unwrap_or_else(|p| p.into_inner()) =
                Some(json!({ "title": title, "url": url, "diagram": diagram }));
        }
        FromCourse::Run { id, command, args } => {
            let refused = if control_mode(gpio).await == "off" {
                Some("Lessons may not run commands on this Pi. Turn on \"Let lessons use my parts\" on the dashboard.".to_owned())
            } else {
                refuse_run(&command, &args)
            };
            if let Some(reason) = refused {
                record_run(
                    json!({ "id": id, "command": command, "args": args, "status": "refused", "output": reason, "started_at_ms": now_ms(), "finished_at_ms": now_ms() }),
                );
                NUDGE.notify_one();
                return Err(laravel::Error::msg(format!(
                    "a lesson asked to run {command}: {reason}"
                )));
            }
            tracing::info!("Learn: a lesson runs {command} {}", args.join(" "));
            laravel::task::spawn(run_command(id, command, args));
        }
    }
    Ok(())
}

/// A try-it button on a lesson: press a button (`on` is `None`) or switch an output part.
async fn try_it(gpio: &Gpio, name: &str, on: Option<bool>) -> laravel::Result<()> {
    if control_mode(gpio).await == "off" {
        return Err(laravel::Error::msg(format!(
            "a lesson asked to use {name}, but lessons may not press or switch parts on this Pi. Allow it on the dashboard."
        )));
    }
    let Some(part) = gpio.parts().into_iter().find(|part| part.name == name) else {
        return Err(laravel::Error::msg(format!(
            "a lesson asked to use {name}, and the app has no part with that name."
        )));
    };
    match (part.kind, on) {
        (PartKind::Button, None) => gpio.simulate_press(part.pin)?,
        (PartKind::Led | PartKind::Buzzer | PartKind::Relay | PartKind::Output, Some(on)) => {
            gpio.pin(part.pin)
                .write(Level::from(on != part.active_low))?;
        }
        _ => {
            return Err(laravel::Error::msg(format!(
                "a lesson can't do that to {name}."
            )));
        }
    }
    Ok(())
}

// ---- Recent errors, for the course helper ----

static ERRORS: LazyLock<Mutex<VecDeque<Value>>> = LazyLock::new(Mutex::default);

fn recent_errors() -> Vec<Value> {
    ERRORS
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .iter()
        .cloned()
        .collect()
}

/// A log layer that keeps the last [`MAX_ERRORS`] errors the app logged, and
/// warnings outside this crate: a listener that fails, such as one that names a
/// part `src/hardware.rs` doesn't have, only logs a warning.
pub(crate) struct ErrorLog;

impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for ErrorLog {
    fn on_event(&self, event: &tracing::Event<'_>, _: tracing_subscriber::layer::Context<'_, S>) {
        let level = *event.metadata().level();
        let ours = event
            .metadata()
            .target()
            .starts_with(env!("CARGO_CRATE_NAME"));
        if !(level == tracing::Level::ERROR || (level == tracing::Level::WARN && !ours)) {
            return;
        }
        #[derive(Default)]
        struct Text(String, Vec<String>);
        impl tracing::field::Visit for Text {
            fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn Debug) {
                if field.name() == "message" {
                    self.0 = format!("{value:?}");
                } else {
                    self.1.push(format!("{}={value:?}", field.name()));
                }
            }
            fn record_str(&mut self, field: &tracing::field::Field, value: &str) {
                if field.name() == "message" {
                    self.0 = value.to_owned();
                } else {
                    self.1.push(format!("{}={value}", field.name()));
                }
            }
        }
        let mut text = Text::default();
        event.record(&mut text);
        let mut message = [text.0, text.1.join(" ")]
            .into_iter()
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        if message.len() > 600 {
            let mut end = 600;
            while !message.is_char_boundary(end) {
                end -= 1;
            }
            message.truncate(end);
        }
        let mut errors = ERRORS.lock().unwrap_or_else(|p| p.into_inner());
        errors.push_back(json!({ "timestamp_ms": now_ms(), "target": event.metadata().target(), "message": message }));
        while errors.len() > MAX_ERRORS {
            errors.pop_front();
        }
    }
}

/// What the course reads besides the pins: the saved diagram, the progress it
/// sent, whether lessons may press and switch parts, and the recent errors.
struct Extras {
    diagram: Option<Value>,
    progress: Option<Value>,
    control: &'static str,
}

/// The Pi's state for the relay. The first four come from `/api/pi/state`.
fn snapshot(gpio: &Gpio, extras: Extras) -> Value {
    json!({
        "wiring": gpio.parts(),
        "devices": gpio.devices(),
        "pins": gpio.snapshots(),
        "telemetry": gpio.telemetry(),
        "diagram": extras.diagram,
        "progress": extras.progress,
        "control": extras.control,
        "errors": recent_errors(),
        "runs": recent_runs(),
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

/// The relay's answer to an update.
#[derive(Deserialize)]
struct Reply {
    /// A lesson page is watching.
    #[serde(default)]
    watching: bool,
    /// Messages the course left since the last update.
    #[serde(default)]
    messages: Vec<Value>,
}

/// Sends the state and `events`.
async fn send_update(
    pi: &LearnConfig,
    gpio: &Gpio,
    events: &[GpioEvent],
) -> laravel::Result<Reply> {
    let diagram = crate::diagram::current().await.unwrap_or_else(|error| {
        tracing::debug!("Learn: could not read the wiring diagram: {error}");
        None
    });
    let extras = Extras {
        diagram,
        progress: read_json(PROGRESS_FILE).await,
        control: control_mode(gpio).await,
    };
    let body = update_body(snapshot(gpio, extras), events);
    Ok(relay(pi, "update", Some(body)).await?.json()?)
}

/// While a lesson page watches, keeps a listen request waiting at the relay, so
/// its presses, switches and commands arrive at once instead of with the next update.
async fn listen(pi: LearnConfig, gpio: Inject<Gpio>) {
    struct Listening;
    impl Drop for Listening {
        fn drop(&mut self) {
            LISTENING.store(false, Ordering::SeqCst);
        }
    }
    let _listening = Listening;
    while link().watching {
        let reply = match relay_within(&pi, "listen", None, LISTEN_TIMEOUT).await {
            Ok(response) => response
                .json::<Reply>()
                .map_err(|e| laravel::Error::msg(e.to_string())),
            Err(error) => Err(error),
        };
        match reply {
            Ok(reply) => {
                let busy = !reply.messages.is_empty();
                for message in reply.messages {
                    take_message(&gpio, message).await;
                }
                if busy {
                    NUDGE.notify_one();
                }
                if !reply.watching {
                    stop_watching();
                }
            }
            // A relay before 0.6.2's has no listen; the updates still carry messages.
            Err(error) => {
                tracing::debug!("Learn: listen failed: {error}");
                tokio::time::sleep(WATCHING_EVERY * 5).await;
            }
        }
    }
}

fn stop_watching() {
    link().watching = false;
    *LESSON.lock().unwrap_or_else(|p| p.into_inner()) = None;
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
            () = NUDGE.notified() => {
                // A try-it or a command changed something: send it soon.
                if flush_at.is_none() {
                    flush_at = Some(Instant::now() + BATCH_DELAY);
                }
            },
            () = tokio::time::sleep_until(wake) => {
                flush_at = None;
                let batch = std::mem::take(&mut events);
                let wait = match send_update(&pi, &gpio, &batch).await {
                    Ok(reply) => {
                        went_online();
                        if reply.watching {
                            link().watching = true;
                            if !LISTENING.swap(true, Ordering::SeqCst) {
                                laravel::task::spawn(listen(pi.clone(), gpio.clone()));
                            }
                        } else {
                            stop_watching();
                        }
                        announce(&mut announced).await;
                        let busy = !reply.messages.is_empty();
                        for message in reply.messages {
                            take_message(&gpio, message).await;
                        }
                        // A try-it press changes pins: send that back right away.
                        if busy {
                            Duration::from_millis(200)
                        } else if reply.watching {
                            WATCHING_EVERY
                        } else {
                            IDLE_EVERY
                        }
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
    fn lessons_run_the_apps_own_commands_and_gpio_only() {
        let none: Vec<String> = vec![];
        let args = |a: &[&str]| a.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert_eq!(refuse_run("blink", &args(&["5"])), None);
        assert_eq!(refuse_run("gpio:press", &args(&["button"])), None);
        assert_eq!(
            refuse_run(
                "gpio:device",
                &args(&["weather", "simulate", "temperature=30"])
            ),
            None
        );
        for command in [
            "pi:deploy",
            "pi:ssh",
            "db:seed",
            "migrate",
            "serve",
            "gpio:watch",
            "Blink",
            "",
            "a b",
        ] {
            assert!(refuse_run(command, &none).is_some(), "{command}");
        }
        for bad in ["--force", "-x", "a;b", "$(id)", "a b"] {
            assert!(refuse_run("blink", &args(&[bad])).is_some(), "{bad}");
        }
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
        let extras = |diagram| Extras {
            diagram,
            progress: Some(json!({ "done": 3 })),
            control: "pretend",
        };
        let snapshot = snapshot(&gpio, extras(Some(diagram.clone())));
        let keys: Vec<&str> = snapshot
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys.len(), 9);
        for key in [
            "wiring",
            "devices",
            "pins",
            "telemetry",
            "diagram",
            "progress",
            "control",
            "errors",
            "runs",
        ] {
            assert!(keys.contains(&key), "{key}");
        }
        assert_eq!(snapshot["wiring"][0]["name"], "status_led");
        assert_eq!(snapshot["wiring"][0]["pin"], 17);
        assert_eq!(snapshot["pins"], json!(gpio.snapshots()));
        assert_eq!(snapshot["diagram"], diagram);
        assert!(snapshot["telemetry"].is_object());
        assert_eq!(snapshot["progress"], json!({ "done": 3 }));
        assert_eq!(snapshot["control"], "pretend");
        assert!(snapshot["errors"].is_array());

        assert_eq!(super::snapshot(&gpio, extras(None))["diagram"], Value::Null);
    }

    #[tokio::test]
    async fn lessons_press_and_switch_pretend_parts_by_name() {
        let gpio = Gpio::mock();
        let mut wiring = laravel_rust_gpio::Wiring::new();
        wiring.led("status_led", 17);
        wiring.relay("lamp", 4).active_low();
        wiring.button("button", 27);
        gpio.wire(&wiring).unwrap();
        gpio.set_up();
        let mut rx = gpio.subscribe();

        take_message(
            &gpio,
            json!({ "type": "switch", "part": "status_led", "on": true }),
        )
        .await;
        assert!(gpio.pin(17).is_high().unwrap());
        // On, for an active-low part, is LOW.
        take_message(
            &gpio,
            json!({ "type": "switch", "part": "lamp", "on": true }),
        )
        .await;
        assert!(gpio.pin(4).is_low().unwrap());
        take_message(
            &gpio,
            json!({ "type": "switch", "part": "status_led", "on": false }),
        )
        .await;
        assert!(gpio.pin(17).is_low().unwrap());

        while rx.try_recv().is_ok() {}
        take_message(&gpio, json!({ "type": "press", "part": "button" })).await;
        let press = std::iter::from_fn(|| rx.try_recv().ok()).find(|e| e.kind == "interrupt");
        assert_eq!(press.and_then(|e| e.pin), Some(27));

        // Unknown parts, wrong actions, and unknown messages change nothing.
        take_message(&gpio, json!({ "type": "press", "part": "status_led" })).await;
        take_message(
            &gpio,
            json!({ "type": "switch", "part": "nope", "on": true }),
        )
        .await;
        take_message(&gpio, json!({ "type": "reboot" })).await;
        assert!(gpio.pin(17).is_low().unwrap());
    }

    #[test]
    fn the_error_log_keeps_the_newest_errors_only() {
        use tracing_subscriber::layer::SubscriberExt;
        let subscriber = tracing_subscriber::registry().with(ErrorLog);
        tracing::subscriber::with_default(subscriber, || {
            tracing::warn!(target: "laravel_rust_gpio::events", error = "no part is named `status_lde`", "dispatching failed");
            let first = recent_errors().into_iter().last().unwrap();
            assert_eq!(
                first["message"],
                "dispatching failed error=no part is named `status_lde`"
            );
            assert_eq!(first["target"], "laravel_rust_gpio::events");

            tracing::warn!("our own warning, such as the relay being down");
            tracing::info!("not a problem");
            for n in 0..(MAX_ERRORS + 2) {
                tracing::error!(pin = 17, "boom {n}");
            }
        });
        let errors = recent_errors();
        assert_eq!(errors.len(), MAX_ERRORS);
        assert_eq!(
            errors.last().unwrap()["message"],
            format!("boom {} pin=17", MAX_ERRORS + 1)
        );
        assert!(
            errors
                .iter()
                .all(|e| !e["message"].as_str().unwrap().contains("own warning"))
        );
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
