use laravel::event::{Event, listener};
use laravel::prelude::*;
use laravel_rust_gpio::{ButtonPressed, Gpio};

/// A press of the button toggles the LED.
#[listener]
pub async fn toggle_led(event: Event<ButtonPressed>, gpio: Inject<Gpio>) -> laravel::Result<()> {
    if event.is("button") {
        gpio.led("status_led").toggle()?;
    }
    Ok(())
}
