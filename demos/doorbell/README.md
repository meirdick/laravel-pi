# Laravel Pi doorbell demo

A press on the doorbell lights the porch for two minutes and plays a chime. Built on the [Laravel Pi starter kit](../../starter-kit). On a laptop, a mock driver simulates the pins. On a Pi, the same code drives real pins.

Docs: https://pi.meirdick.com

## Start

```bash
npx create-laravel-pi@latest my-doorbell --demo
cd my-doorbell
laravel dev
```

Open http://localhost:8000 and click "Ring the doorbell". The dashboard at http://localhost:8000/pi/board draws the parts and their wires.

## The code

| File | What it does |
| --- | --- |
| `src/hardware.rs` | The parts and their pins. |
| `src/listeners/mod.rs` | The ring: `gpio.relay("porch_light").on_for(2.minutes())` and `gpio.buzzer("chime").chime()`. |
| `src/console/mod.rs` | `laravel ring` and `laravel blink`. |
| `src/http/handlers/` | The page, `POST /api/doorbell/ring`, `POST /api/porch-light/toggle`. |
| `resources/js/pages/Doorbell.tsx` | The page. |
| `tests/app.rs` | Feature tests on the mock driver. |

`on_for` runs a durable workflow: the run is stored in SQLite, so the porch light still goes off if the queue worker restarts during the two minutes.

## Wiring

All parts are optional. Each part you leave out is simulated on the dashboard.

| Part | BCM | Header pin | Notes |
| --- | --- | --- | --- |
| Status LED | 17 | 11 | 330 Ω resistor in series, short leg to GND |
| Chime (passive piezo buzzer) | 18 | 12 | Other leg to GND |
| Porch light (relay 1) | 22 | 15 | Relay module IN1 |
| Relay 2 | 23 | 16 | Relay module IN2 |
| Doorbell (push button) | 27 | 13 | Other leg to GND. Uses the internal pull-up |

The relays are active-low: most relay modules switch on when their input is LOW. If yours switches on HIGH, remove `.active_low()` in `src/hardware.rs`.

> Pi GPIO is 3.3 V. Never connect 5 V to a GPIO pin. Use a relay module with an opto-isolated input that accepts 3.3 V logic. Do not switch mains voltage on a breadboard.

## Deploy to a Raspberry Pi

```bash
laravel pi:deploy
```

The first time, it finds the Pi, asks for your user name on it, and saves `PI_HOST` in `.env`. It prints the URL and the access code.

## Tests

```bash
cargo test
```
