---
name: laravel-rust-gpio
description: Raspberry Pi GPIO in a Laravel for Rust app with laravel-rust-gpio 0.4. Declare parts and devices in src/hardware.rs, drive pins and parts (LED, button, buzzer, relay) by name, use devices (servo, dimmer, temperature sensor, display, SPI, or your own Device type), react to ButtonPressed and InputChanged with listeners, queue PulsePin/TogglePin/BeepBuzzer jobs, run RelayTimer workflows, use gpio:* commands, and test on the mock driver. Use whenever code touches GPIO pins, parts, hardware events, or hardware tests.
---

# laravel-rust-gpio

Pins on a Pi (`linux` driver, the Linux GPIO character device), simulated pins elsewhere (`mock` driver). Same code on both. The `rppal` driver is an optional Cargo feature.

## Declare the parts once

```rust
// src/hardware.rs
use laravel_rust_gpio::Wiring;

pub fn wiring(pins: &mut Wiring) {
    pins.led("status_led", 17);                 // BCM numbers, 2-27
    pins.button("doorbell", 27);                // pull-up, press = LOW, dispatches ButtonPressed
    pins.buzzer("chime", 18);
    pins.relay("porch_light", 22).active_low(); // most relay boards switch on LOW
    pins.input("motion", 5);                    // dispatches InputChanged on both edges
}

// src/app.rs
providers.add(GpioServiceProvider::wiring(hardware::wiring));
```

The server sets each part up at boot: label, direction, pull resistor, edge watch. An active-low output starts HIGH (off). Every process knows the names.

## Drive pins and parts

Inject `Inject<Gpio>` in handlers, listeners, and commands. Outside them: `laravel_rust_gpio::gpio().await?`.

```rust
gpio.pin(17).high()?;                    // any pin by number or name
gpio.pin("status_led").toggle()?;        // returns the new Level
gpio.pins([17, 22]).low()?;

gpio.led("status_led").toggle()?;        // every part: on, off, toggle -> bool, is_on
gpio.led("status_led").blink(3, 200.milliseconds()).await?;
gpio.relay("porch_light").on()?;         // knows it is active-low: drives LOW
gpio.relay("porch_light").on_for(2.minutes()).await?;  // durable RelayTimer workflow
gpio.buzzer("chime").chime().await?;     // or beep(hz, duration), play(&[(hz, ms)])
gpio.button("doorbell").is_pressed()?;
gpio.onboard_led().toggle()?;            // the Pi's green ACT LED, no wiring
```

Durations take `std::time::Duration` or `laravel::time::ToSpan` (`200.milliseconds()`).

`GpioError` maps to HTTP status: an unknown name or invalid pin is `422`, a missing driver `503`. Return it with `?`.

## Devices

A device is a part type with actions and a dashboard card. Declare it in the wiring:

```rust
pins.device("fan", Fan { pin: 18 });                         // your own Device type
pins.temperature("room", Sensor::Bme280 { address: 0x76 });  // or Sensor::Ds18b20 { id }
pins.servo("arm", 12);                                       // 0-180 degrees, 50 Hz PWM
pins.dimmer("lamp", 13);                                     // 0-100 %, 1 kHz PWM
pins.display("screen", 0x3c);                                // SSD1306 text
pins.spi("adc", 0);                                          // chip select 0
```

```rust
gpio.device("fan").act("boost", json!({}))?;   // -> new state (Value)
gpio.device("fan").state()?;                   // -> Value
gpio.servo("arm").angle(90)?;
gpio.dimmer("lamp").level(40)?;
gpio.temperature("room").celsius()?;           // also humidity(), pressure(), simulate(json)
gpio.display("screen").show("Hello\nworld")?;
gpio.spi_device("adc").transfer(&[0x01, 0x80])?;
gpio.devices();                                // every device: name, kind, label, pins, bus, card, state, error
```

Real pins:

- BME280 on `/dev/i2c-1`. DS18B20 from `/sys/bus/w1/devices/<id>`. A reading is kept for 2 s. `simulate` works only on the mock driver.
- SSD1306: 128x64, 6x10 font, one line per `\n`. `clear` blanks it.
- SPI: `/dev/spidev0.<cs>`, mode 0, 1 MHz, full duplex.
- Servo and dimmer: hardware PWM on GPIO 12, 13, 18, 19 when a PWM overlay connects the pin, else software PWM.
- A bus that is off gives `GpioError::Bus` (503). The text says how to turn it on.

Turn the buses on, on the Pi, then reboot:

- I2C: `sudo raspi-config nonint do_i2c 0`
- SPI: `sudo raspi-config nonint do_spi 0`
- 1-Wire: add `dtoverlay=w1-gpio` to `/boot/firmware/config.txt` (data on GPIO 4)
- Hardware PWM: add `dtoverlay=pwm-2chan` (GPIO 18 and 19). `laravel pi:enable pwm` does this.

The user must be in the `gpio`, `i2c`, and `spi` groups.

Your own type implements `Device`: `kind`, `card`, `state(gpio) -> Value`, `act(gpio, action, input)`. Optional: `pins`, `bus`, `set_up`, `every` (poll interval, for sensors). For an unknown action return `GpioError::unknown_action(action)`; for bad input `GpioError::bad_input(msg)`. Card controls: `reading`, `chart`, `switch`, `slider`, `text`, `button`. A switch, slider, or text box sends action `set` with `{key: value}`.

Only the server calls `set_up`, `state`, `act`, and polls `every`. Other processes go through the GPIO bridge.

## React to hardware

```rust
use laravel::event::{Event, listener};
use laravel::prelude::*;
use laravel_rust_gpio::{ButtonPressed, Gpio};

#[listener]
pub async fn ring(event: Event<ButtonPressed>, gpio: Inject<Gpio>) -> laravel::Result<()> {
    if event.is("doorbell") {
        gpio.relay("porch_light").on_for(2.minutes()).await?;
        gpio.buzzer("chime").chime().await?;
    }
    Ok(())
}
```

Events: `ButtonPressed { pin, name, label, level }`, `InputChanged` (same fields), `PinChanged` (on every write, toggle, PWM, mode change), `DeviceChanged { name, state }` (after each device action and each polled change). `event.is(name)` matches the part name or the pin number. A button watched in code: `gpio.button(27).watch()?`.

## Jobs and workflows

```rust
PulsePin::new("status_led", 500.milliseconds()).dispatch().await?;
TogglePin::new("status_led").dispatch().await?;
BeepBuzzer::new("chime", 880.0, 150.milliseconds()).dispatch().await?;
```

Only the HTTP server opens the GPIO hardware. The queue worker and commands send each pin call to it over a Unix socket (`storage/gpio.sock`, the GPIO bridge), so the dashboard sees every change.

## Commands

```text
laravel gpio:status            # every pin: part, label, mode, level, PWM
laravel gpio:on porch_light    # also gpio:off, gpio:toggle, gpio:read
laravel gpio:pulse 17 500
laravel gpio:press doorbell    # press a button without touching it
laravel gpio:watch             # print each pin change
laravel gpio:device            # list devices; gpio:device arm set angle=90
laravel gpio:skill             # copy this skill into .agents/skills/
```

## Test on the mock driver

Tests force `GPIO_DRIVER=mock`.

```rust
#[laravel::test]
async fn a_ring_chimes(app: Application) {
    let gpio = app.resolve::<Gpio>().await;
    gpio.simulate_press("doorbell")?;
    gpio.wait_for_played("chime").await;     // listeners run in the background
    gpio.assert_low("porch_light");          // active-low relay: on
    gpio.assert_not_changed("status_led");
}
```

Assertions: `assert_high`, `assert_low`, `assert_output`, `assert_input`, `assert_changed`, `assert_not_changed`, `assert_played`, `assert_device_state(name, key, value)`. Waits (3 s): `wait_for_high`, `wait_for_low`, `wait_for_played`. Checks: `changed(pin)`, `played(pin)`, `events_for(pin)`.

## Config (.env)

- `GPIO_DRIVER=auto`: `auto` | `linux` | `rppal` | `mock` | `remote`. `auto` uses the running server, then `linux` on a Pi, then mock. `rppal` needs `default-features = false, features = ["rppal"]`.
- `GPIO_DEBOUNCE_MS=50`, `GPIO_HISTORY_LIMIT=100`, `GPIO_SOCKET=storage/gpio.sock`.

Pi GPIO is 3.3 V. Never connect 5 V to a GPIO pin.
