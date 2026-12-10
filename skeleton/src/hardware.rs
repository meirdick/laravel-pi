//! Your parts: which part is on which pin. Use the names everywhere:
//! `gpio.led("status_led")` in code, `laravel gpio:toggle status_led` in a
//! terminal. The dashboard at `/pi` draws them.
//!
//! BCM numbers, not physical pin numbers: GPIO 17 is physical pin 11.

use laravel_rust_gpio::Wiring;

pub fn wiring(_pins: &mut Wiring) {
    // Add your parts here. For example, an LED with a 330 Ω resistor from
    // GPIO 17 (pin 11) to GND (pin 9):
    // pins.led("status_led", 17);
}
