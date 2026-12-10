# Laravel Pi

The Laravel Pi Learn app: the starter kit, connected to the course at https://learn.pi.meirdick.com. On a laptop, a mock driver simulates the pins. On a Pi, the same code drives real pins.

The welcome page and the dashboard show a code. Type it on the course site, and each lesson ticks your steps as your app does them. The course reads your app's parts, pins and events. A lesson can also send its wiring diagram to your dashboard, and press and switch parts from the page: always with pretend pins, and on a real Pi only after you turn on "Let lessons use my parts" on the dashboard. `PI_LEARN=false` in `.env` turns the connection off.

Docs: https://pi.meirdick.com

## Start

```bash
npx create-laravel-pi@latest my-app --template learn
cd my-app
laravel dev
```

Open http://localhost:8000. The welcome page shows the status LED. The dashboard at http://localhost:8000/pi shows every pin, live.

Install the [Laravel CLI](https://laravel.com/rust/docs/installation) first, for `laravel dev` and the other `laravel` commands.

## What is in the kit

| File | What it does |
| --- | --- |
| `src/hardware.rs` | Your parts: an LED on GPIO 17 and a button on GPIO 27. Add yours here. |
| `src/listeners/mod.rs` | A press of the button toggles the LED. |
| `src/console/mod.rs` | `laravel blink`: blinks the LED. |
| `src/http/handlers/led.rs` | `GET /api/led` and `POST /api/led/toggle`. |
| `resources/js/pages/Welcome.tsx` | The welcome page. |

The dashboard (`/pi`), the access code, and the `pi:*` commands come from the `laravel-pi` crate. The pins, the parts, and the `gpio:*` commands come from `laravel-rust-gpio`.

## Try it

```bash
laravel blink                 # blink the LED 3 times
laravel gpio:press button     # press the button: the LED toggles
laravel gpio:status           # every pin, with its part
laravel gpio:watch            # print each pin change
```

## Wire it

- LED: GPIO 17 (pin 11) to a 330 Ω resistor, to the LED's long leg. The short leg to GND (pin 9).
- Button: GPIO 27 (pin 13) to one leg, GND (pin 14) to the other.

> Pi GPIO is 3.3 V. Never connect 5 V to a GPIO pin.

## Deploy to a Raspberry Pi

```bash
laravel pi:deploy
```

The first time, it finds the Pi on your network, asks for your user name on the Pi, and saves `PI_HOST` in `.env`. It builds for the Pi, copies the app, and runs it as two services: the server (owns the pins) and the queue worker. It prints the URL and the access code.

More: `laravel pi:status`, `laravel pi:logs --follow`, `laravel pi:wifi`, `laravel pi:access-code`, `laravel pi:restart`, `laravel pi:ssh`.

## Tests

```bash
cargo test                    # mock driver, any machine
cargo clippy --all-targets
npm run types:check
```
