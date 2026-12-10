//! The dashboard at `/pi`: live pins, the board with your parts, and a pin
//! workbench. A prebuilt React app (`dashboard/dist`), embedded in the binary.
//!
//! JSON API under `/api/pi`, live updates over Server-Sent Events. Devices
//! (`pins.servo(..)`, `pins.device(..)`) have their own routes:
//! `GET /api/pi/devices/{name}` and `POST /api/pi/devices/{name}/{action}`.

use std::time::Duration;

use laravel::config::Section;
use laravel::http::sse::{Event, EventStream};
use laravel::prelude::*;
use laravel::view::Html;
use laravel_rust_gpio::{BeepBuzzer, Gpio, Level, PinMode, PulsePin, RASPBERRY_PI_HEADER};
use serde_json::{Value, json};

use crate::access::Paired;
use crate::config::PiConfig;

const SHELL: &str = r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{TITLE}}</title>
<link rel="stylesheet" href="{{CSS}}">
<script>window.LaravelPi = {{BOOT}};</script>
<script type="module" src="{{JS}}"></script>
</head>
<body>
<div id="app"></div>
</body>
</html>
"#;

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// `GET /pi`, `/pi/board`, `/pi/workbench`, `/pi/pair`: the dashboard shell.
pub async fn page(pi: Section<PiConfig>, gpio: Inject<Gpio>, request: Request) -> Html {
    let name = laravel::config().app.name.clone();
    let boot = json!({
        "base": "/pi",
        "api": "/api/pi",
        "name": name,
        "locked": pi.locked(),
        "paired": request.extension::<Paired>().is_some_and(|paired| paired.0),
        "laravelVersion": laravel::VERSION,
        "driver": gpio.driver_name(),
        "host": crate::config::hostname(),
    });
    // `</` inside a script tag would end it.
    let boot = boot.to_string().replace("</", "<\\/");
    Html::raw(
        SHELL
            .replace("{{TITLE}}", &escape(&format!("{name} · Laravel Pi")))
            .replace("{{CSS}}", &laravel::url::vendor_asset("pi", "style.css"))
            .replace("{{JS}}", &laravel::url::vendor_asset("pi", "app.js"))
            .replace("{{BOOT}}", &boot),
    )
}

/// `GET /api/pi/state`
pub async fn state(gpio: Inject<Gpio>) -> Json<Value> {
    Json(json!({
        "pins": gpio.snapshots(),
        "header": RASPBERRY_PI_HEADER.as_slice(),
        "wiring": gpio.parts(),
        "devices": gpio.devices(),
        "telemetry": gpio.telemetry(),
        "events": gpio.recent_events(40),
    }))
}

/// `GET /api/pi/stream`: each pin change with the new pin states, and
/// telemetry every 2 seconds.
pub async fn stream(gpio: Inject<Gpio>) -> EventStream {
    let mut rx = gpio.subscribe();
    EventStream::channel(async move |sender| {
        let mut heartbeat = tokio::time::interval(Duration::from_secs(2));
        loop {
            tokio::select! {
                event = rx.recv() => match event {
                    Ok(event) => {
                        let payload = json!({
                            "event": event,
                            "pins": gpio.snapshots(),
                            "telemetry": gpio.telemetry(),
                        });
                        sender.send(Event::new("gpio", Json(payload))).await?;
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                },
                _ = heartbeat.tick() => {
                    sender.send(Event::new("telemetry", Json(gpio.telemetry()))).await?;
                }
            }
        }
        Ok(())
    })
}

/// `POST /api/pi/pins/{pin}/toggle`
pub async fn toggle(Params(pin): Params<u8>, gpio: Inject<Gpio>) -> laravel::Result<Json<Value>> {
    let level = gpio.pin(pin).toggle()?;
    Ok(Json(json!({ "pin": gpio.snapshot(pin)?, "level": level })))
}

#[laravel::input]
#[validate(anyone)]
pub struct Write {
    #[validate(required, one_of("high", "low"))]
    pub level: String,
}

/// `POST /api/pi/pins/{pin}/write`
pub async fn write(
    Params(pin): Params<u8>,
    gpio: Inject<Gpio>,
    Valid(body): Valid<Write>,
) -> laravel::Result<Json<Value>> {
    gpio.pin(pin).write(Level::from(body.level == "high"))?;
    Ok(Json(json!({ "pin": gpio.snapshot(pin)? })))
}

#[laravel::input]
#[validate(anyone)]
pub struct Mode {
    #[validate(required, one_of("output", "input", "pull_up", "pull_down"))]
    pub mode: String,
    #[validate(max_length(40))]
    pub label: Option<String>,
}

/// `POST /api/pi/pins/{pin}/mode`: direction, pull resistor, and an optional label.
pub async fn mode(
    Params(pin): Params<u8>,
    gpio: Inject<Gpio>,
    Valid(body): Valid<Mode>,
) -> laravel::Result<Json<Value>> {
    let mut handle = gpio.pin(pin);
    if let Some(label) = body
        .label
        .as_deref()
        .map(str::trim)
        .filter(|l| !l.is_empty())
    {
        handle = handle.label(label)?;
    }
    match body.mode.as_str() {
        "output" => handle.make_output()?,
        "pull_up" => handle.pull_up()?,
        "pull_down" => handle.pull_down()?,
        _ => handle.make_input()?,
    };
    Ok(Json(json!({ "pin": gpio.snapshot(pin)? })))
}

#[laravel::input]
#[validate(anyone)]
pub struct Pwm {
    #[validate(between(1.0, 10000.0))]
    pub frequency_hz: Option<f64>,
    #[validate(between(0.0, 1.0))]
    pub duty_cycle: Option<f64>,
    pub stop: Option<bool>,
}

/// `POST /api/pi/pins/{pin}/pwm`: start or stop software PWM.
pub async fn pwm(
    Params(pin): Params<u8>,
    gpio: Inject<Gpio>,
    Valid(body): Valid<Pwm>,
) -> laravel::Result<Json<Value>> {
    if body.stop.unwrap_or(false) {
        gpio.pin(pin).stop_pwm()?;
    } else {
        gpio.pin(pin).pwm(
            body.frequency_hz.unwrap_or(440.0),
            body.duty_cycle.unwrap_or(0.5),
        )?;
    }
    Ok(Json(json!({ "pin": gpio.snapshot(pin)? })))
}

#[laravel::input]
#[validate(anyone)]
pub struct Pulse {
    #[validate(between(25, 5000))]
    pub duration_ms: Option<u64>,
}

/// `POST /api/pi/pins/{pin}/pulse`: queue a [`PulsePin`] job.
pub async fn pulse(
    Params(pin): Params<u8>,
    gpio: Inject<Gpio>,
    Valid(body): Valid<Pulse>,
) -> laravel::Result<Json<Value>> {
    gpio.snapshot(pin)?;
    let ms = body.duration_ms.unwrap_or(400);
    PulsePin::new(pin, Duration::from_millis(ms))
        .dispatch()
        .await?;
    Ok(Json(
        json!({ "queued": "PulsePin", "pin": pin, "duration_ms": ms }),
    ))
}

/// `POST /api/pi/pins/{pin}/press`: press a button without touching it.
pub async fn press(Params(pin): Params<u8>, gpio: Inject<Gpio>) -> laravel::Result<Json<Value>> {
    gpio.simulate_press(pin)?;
    Ok(Json(json!({ "pressed": true, "pin": gpio.snapshot(pin)? })))
}

/// `GET /api/pi/devices/{name}`: one device, with its card and state.
///
/// When the state cannot be read, `state` is `null` and `error` tells why.
pub async fn device(
    Params(name): Params<String>,
    gpio: Inject<Gpio>,
) -> laravel::Result<Json<Value>> {
    Ok(Json(json!({ "device": gpio.device(&name).info()? })))
}

/// `POST /api/pi/devices/{name}/{action}`: run a device action. The JSON body
/// is the input of the action. An empty body is `{}`. Returns the new state.
///
/// An unknown device answers 404, an unknown action or bad input 422.
pub async fn device_act(
    Params((name, action)): Params<(String, String)>,
    gpio: Inject<Gpio>,
    request: Request,
) -> laravel::Result<Json<Value>> {
    let input: Value = request.parse()?;
    let state = gpio.device(&name).act(&action, input)?;
    Ok(Json(json!({ "name": name, "state": state })))
}

/// `POST /api/pi/onboard-led/toggle`
pub async fn onboard_led(gpio: Inject<Gpio>) -> laravel::Result<Json<Value>> {
    let on = gpio.onboard_led().toggle()?;
    Ok(Json(json!({ "on": on, "telemetry": gpio.telemetry() })))
}

#[laravel::input]
#[validate(anyone)]
pub struct Buzzer {
    #[validate(required, between(2, 27))]
    pub pin: u8,
    #[validate(one_of("chime", "beep"))]
    pub mode: Option<String>,
    #[validate(between(50.0, 8000.0))]
    pub frequency_hz: Option<f64>,
    #[validate(between(20, 2000))]
    pub duration_ms: Option<u64>,
}

/// `POST /api/pi/buzzer`: play the chime, or queue one beep.
pub async fn buzzer(
    gpio: Inject<Gpio>,
    Valid(body): Valid<Buzzer>,
) -> laravel::Result<Json<Value>> {
    let mode = body.mode.unwrap_or_else(|| "chime".to_owned());
    if mode == "beep" {
        BeepBuzzer::new(
            body.pin,
            body.frequency_hz.unwrap_or(880.0),
            Duration::from_millis(body.duration_ms.unwrap_or(160)),
        )
        .dispatch()
        .await?;
    } else {
        gpio.buzzer(body.pin).chime().await?;
    }
    Ok(Json(json!({ "pin": body.pin, "mode": mode })))
}

#[laravel::input]
#[validate(anyone)]
pub struct Timer {
    #[validate(required, between(1, 3600))]
    pub seconds: u64,
}

/// `POST /api/pi/relays/{pin}/timer`: switch a relay on, and off again after
/// `seconds`, in a durable workflow.
pub async fn relay_timer(
    Params(pin): Params<u8>,
    gpio: Inject<Gpio>,
    Valid(body): Valid<Timer>,
) -> laravel::Result<Json<Value>> {
    let run = gpio
        .relay(pin)
        .on_for(Duration::from_secs(body.seconds))
        .await?;
    Ok(Json(
        json!({ "workflow": "RelayTimer", "run": run, "pin": pin, "seconds": body.seconds }),
    ))
}

/// `POST /api/pi/all-off`: switch every output and part off, and stop PWM.
pub async fn all_off(gpio: Inject<Gpio>) -> laravel::Result<Json<Value>> {
    for snapshot in gpio.snapshots() {
        if snapshot.mode == PinMode::Input {
            continue;
        }
        let pin = gpio.pin(snapshot.bcm);
        if snapshot.pwm.is_some() {
            pin.stop_pwm()?;
        }
        match gpio.part(snapshot.bcm) {
            Some(part) => pin.write(Level::from(part.active_low))?,
            None => pin.low()?,
        }
    }
    Ok(Json(json!({ "pins": gpio.snapshots() })))
}
