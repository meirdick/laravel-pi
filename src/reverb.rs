//! Pin events to Reverb, next to the Server-Sent Events stream.
//!
//! With the Reverb keys set (`REVERB_APP_ID`, `REVERB_APP_KEY`,
//! `REVERB_APP_SECRET`), the server publishes `ButtonPressed`,
//! `InputChanged`, `PinChanged`, and `DeviceChanged` on the private `gpio`
//! channel, under their broadcast names, such as `gpio.pin.changed`.
//!
//! One task publishes them in order, straight to Reverb. A pin change never
//! becomes a queue job, and a slow or stopped Reverb never holds up a
//! listener. When Reverb falls behind, the oldest events are dropped.

use std::sync::OnceLock;

use laravel::broadcast::{self, Broadcast};
use laravel::config::broadcasting::ConnectionConfig;
use laravel::event::{Event, listener};
use laravel_rust_gpio::{ButtonPressed, DeviceChanged, InputChanged, PinChanged};
use serde_json::Value;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::broadcast::{Receiver, Sender};

/// The private channel the pin events go to. Browsers subscribe to `private-gpio`.
pub const CHANNEL: &str = "gpio";

/// How many events wait for Reverb before the oldest are dropped.
const BACKLOG: usize = 256;

static EVENTS: OnceLock<Option<Sender<(String, Value)>>> = OnceLock::new();

/// `REVERB_APP_ID`, `REVERB_APP_KEY`, and `REVERB_APP_SECRET`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReverbKeys {
    pub app_id: String,
    pub key: String,
    pub secret: String,
}

impl ReverbKeys {
    /// The keys, when all three are set.
    pub fn from_config(config: &laravel::config::Config) -> Option<Self> {
        let Some(ConnectionConfig::Reverb(reverb)) = config.broadcasting.connections.get("reverb")
        else {
            return None;
        };
        let keys = [&reverb.app_id, &reverb.key, &reverb.secret];
        if keys.iter().any(|k| k.is_empty() || k.contains('\n')) {
            return None;
        }
        Some(Self {
            app_id: reverb.app_id.clone(),
            key: reverb.key.clone(),
            secret: reverb.secret.clone(),
        })
    }
}

/// `true` when the Reverb keys are set, and the app's broadcasts do not go
/// to Reverb already. With `BROADCAST_CONNECTION=reverb`, the framework
/// publishes the pin events itself, on the public `gpio` channel.
pub fn enabled(config: &laravel::config::Config) -> bool {
    ReverbKeys::from_config(config).is_some() && config.broadcasting.default != "reverb"
}

fn relay(event: &impl Broadcast) {
    let events = EVENTS.get_or_init(|| {
        enabled(&laravel::config()).then(|| {
            let (events, rx) = tokio::sync::broadcast::channel(BACKLOG);
            laravel::task::spawn(publish(rx));
            events
        })
    });
    let Some(events) = events else {
        return;
    };
    match event.broadcast_with() {
        // No receiver only while the task starts or after it stopped.
        Ok(payload) => drop(events.send((event.broadcast_as().to_owned(), payload))),
        Err(error) => tracing::debug!(%error, "a pin event has no broadcast payload"),
    }
}

async fn publish(mut rx: Receiver<(String, Value)>) {
    let mut down = false;
    loop {
        match rx.recv().await {
            Ok((name, payload)) => {
                let sent = broadcast::private(CHANNEL)
                    .send_now(name, payload)
                    .via("reverb")
                    .await;
                match sent {
                    Ok(()) if down => {
                        down = false;
                        tracing::info!("Reverb is back. Pin events reach it again");
                    }
                    Err(error) if !down => {
                        down = true;
                        tracing::warn!(%error, "could not send pin events to Reverb. Is `reverb:start` running?");
                    }
                    _ => {}
                }
            }
            Err(RecvError::Lagged(skipped)) => {
                tracing::debug!(skipped, "Reverb fell behind; dropped the oldest pin events");
            }
            Err(RecvError::Closed) => break,
        }
    }
}

#[listener]
pub async fn relay_button_pressed(event: Event<ButtonPressed>) -> laravel::Result<()> {
    relay(&*event);
    Ok(())
}

#[listener]
pub async fn relay_input_changed(event: Event<InputChanged>) -> laravel::Result<()> {
    relay(&*event);
    Ok(())
}

#[listener]
pub async fn relay_pin_changed(event: Event<PinChanged>) -> laravel::Result<()> {
    relay(&*event);
    Ok(())
}

#[listener]
pub async fn relay_device_changed(event: Event<DeviceChanged>) -> laravel::Result<()> {
    relay(&*event);
    Ok(())
}
