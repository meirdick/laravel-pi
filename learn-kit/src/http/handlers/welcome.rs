use laravel::inertia::{self, Page, props};
use laravel::prelude::*;
use laravel_rust_gpio::Gpio;

/// `GET /`
pub async fn show(gpio: Inject<Gpio>) -> laravel::Result<Page> {
    Ok(inertia::render(
        "Welcome",
        props! {
            // Off when hardware.rs has no status_led, so the page still opens.
            led_on => gpio.led("status_led").is_on().unwrap_or(false),
            driver => gpio.driver_name(),
            host => laravel_pi::config::hostname(),
        },
    ))
}
