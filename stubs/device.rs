use laravel_rust_gpio::{Card, Device, Gpio, GpioError, GpioResult};
use serde_json::{Value, json};

/// A part on one pin that switches on and off.
///
/// ```ignore
/// gpio.device("{{ kind }}").act("on", json!({}))?;
/// gpio.device("{{ kind }}").act("toggle", json!({}))?;
/// ```
pub struct {{ Type }} {
    pub pin: u8,
}

impl Device for {{ Type }} {
    fn kind(&self) -> &str {
        "{{ kind }}"
    }

    fn pins(&self) -> Vec<u8> {
        vec![self.pin]
    }

    fn card(&self) -> Card {
        Card::new().switch("on", "Power").button("toggle", "Toggle")
    }

    fn set_up(&self, gpio: &Gpio) -> GpioResult<()> {
        gpio.pin(self.pin).make_output().map(drop)
    }

    fn state(&self, gpio: &Gpio) -> GpioResult<Value> {
        Ok(json!({ "on": gpio.pin(self.pin).is_high()? }))
    }

    fn act(&self, gpio: &Gpio, action: &str, input: &Value) -> GpioResult<()> {
        let pin = gpio.pin(self.pin);
        match action {
            "on" => pin.high(),
            "off" => pin.low(),
            "toggle" => pin.toggle().map(drop),
            // The card's switch sends `set` with `{"on": true}` or `{"on": false}`.
            "set" => match input["on"].as_bool() {
                Some(on) => pin.write(on.into()),
                None => Err(GpioError::bad_input("send `on` as true or false")),
            },
            _ => Err(GpioError::unknown_action(action)),
        }
    }
}
