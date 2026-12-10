//! Your parts: which part is on which pin. Use the names everywhere:
//! `gpio.led("status_led")` in code, `laravel gpio:toggle status_led` in a
//! terminal. The dashboard at `/pi` draws them.
//!
//! BCM numbers, not physical pin numbers: GPIO 17 is physical pin 11.

use laravel_rust_gpio::Wiring;

pub fn wiring(pins: &mut Wiring) {
    // LED + 330 Ω resistor: GPIO 17 (pin 11) to GND (pin 9).
    pins.led("status_led", 17);
    // Push button: GPIO 27 (pin 13) to GND (pin 14). No resistor needed.
    pins.button("button", 27);
}
