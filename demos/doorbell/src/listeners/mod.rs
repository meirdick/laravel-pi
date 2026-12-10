use laravel::event::{Event, listener};
use laravel::prelude::*;
use laravel::time::ToSpan;
use laravel_rust_gpio::{ButtonPressed, Gpio};

/// A ring lights the porch for two minutes and plays the chime.
///
/// `on_for` runs a durable workflow, so the light still goes off if the
/// queue worker restarts during the two minutes.
#[listener]
pub async fn ring(event: Event<ButtonPressed>, gpio: Inject<Gpio>) -> laravel::Result<()> {
    if event.is("doorbell") {
        gpio.relay("porch_light").on_for(2.minutes()).await?;
        gpio.buzzer("chime").chime().await?;
    }
    Ok(())
}
