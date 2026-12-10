use laravel::prelude::*;
use laravel_rust_gpio::Gpio;
use serde_json::{Value, json};

/// `POST /api/porch-light/toggle`
pub async fn toggle(gpio: Inject<Gpio>) -> laravel::Result<Json<Value>> {
    Ok(Json(json!({ "on": gpio.relay("porch_light").toggle()? })))
}
