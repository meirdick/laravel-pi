use laravel::inertia::{self, Page, props};
use laravel::prelude::*;
use laravel_rust_gpio::Gpio;
use serde_json::{Value, json};

fn state(gpio: &Gpio) -> laravel::Result<Value> {
    Ok(json!({
        "porch_light": gpio.relay("porch_light").is_on()?,
        "chime": gpio.buzzer("chime").is_on()?,
    }))
}

/// `GET /`
pub async fn show(gpio: Inject<Gpio>) -> laravel::Result<Page> {
    Ok(inertia::render(
        "Doorbell",
        props! {
            state => state(&gpio)?,
            driver => gpio.driver_name(),
            host => laravel_pi::config::hostname(),
        },
    ))
}

/// `GET /api/doorbell`
pub async fn status(gpio: Inject<Gpio>) -> laravel::Result<Json<Value>> {
    Ok(Json(state(&gpio)?))
}

/// `POST /api/doorbell/ring`: press the doorbell from the browser.
pub async fn ring(gpio: Inject<Gpio>) -> laravel::Result<Json<Value>> {
    gpio.simulate_press("doorbell")?;
    Ok(Json(json!({ "rang": true })))
}
