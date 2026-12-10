# Laravel Pi skeleton

The smallest Laravel Pi app: a Laravel for Rust app that drives Raspberry Pi hardware, with the dashboard at `/pi` and no frontend. On a laptop, the pins are simulated. On a Pi, the same code drives real pins.

Docs: https://pi.meirdick.com

## Start

```bash
npx create-laravel-pi@latest my-app --template skeleton
cd my-app
laravel dev
```

Open http://localhost:8000. It goes to the dashboard at `/pi`, which shows every pin, live.

Install the [Laravel CLI](https://laravel.com/rust/docs/installation) first, for `laravel dev` and the other `laravel` commands.

## What is in the skeleton

| File | What it does |
| --- | --- |
| `src/hardware.rs` | Your parts. Empty: add yours here, for example `pins.led("status_led", 17);`. |
| `src/listeners/mod.rs` | Your listeners, for example on `ButtonPressed`. |
| `src/console/mod.rs` | Your commands. |
| `src/routes/web.rs` | Your routes. `/` redirects to `/pi`. |

The dashboard (`/pi`), the access code, and the `pi:*` commands come from the `laravel-pi` crate. The pins, the parts, and the `gpio:*` commands come from `laravel-rust-gpio`.

## Deploy to a Raspberry Pi

```bash
laravel pi:setup     # find the Pi, set up key login, save PI_HOST
laravel pi:deploy    # build for the Pi, copy, run as two services
```

## Tests

```bash
cargo test                    # mock driver, any machine
cargo clippy --all-targets
```
