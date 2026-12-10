//! The doorbell's parts: which part is on which pin. Use the names
//! everywhere: `gpio.relay("porch_light")` in code, `laravel gpio:on
//! porch_light` in a terminal. The dashboard at `/pi` draws them.
//!
//! BCM numbers, not physical pin numbers: GPIO 17 is physical pin 11.

use laravel_rust_gpio::Wiring;

pub fn wiring(pins: &mut Wiring) {
    pins.led("status_led", 17);
    pins.buzzer("chime", 18);
    // Most relay modules switch on when their input is LOW. If yours
    // switches on HIGH, remove `.active_low()`.
    pins.relay("porch_light", 22).active_low();
    pins.relay("relay_2", 23).active_low();
    pins.button("doorbell", 27);
}
