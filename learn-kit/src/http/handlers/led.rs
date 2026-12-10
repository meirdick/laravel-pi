use laravel::prelude::*;
use laravel_rust_gpio::Gpio;
use serde_json::{Value, json};

/// `GET /api/led`
pub async fn show(gpio: Inject<Gpio>) -> laravel::Result<Json<Value>> {
    Ok(Json(json!({ "on": gpio.led("status_led").is_on()? })))
}

/// `POST /api/led/toggle`
pub async fn toggle(gpio: Inject<Gpio>) -> laravel::Result<Json<Value>> {
    Ok(Json(json!({ "on": gpio.led("status_led").toggle()? })))
}
