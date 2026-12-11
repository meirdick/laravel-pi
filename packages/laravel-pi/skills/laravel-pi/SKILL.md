---
name: laravel-pi
description: The laravel-pi crate for Laravel for Rust on a Raspberry Pi. The dashboard at /pi, the PI_ACCESS_CODE lock, trusted hosts, the pi:* commands (pi:setup, pi:find, pi:deploy, pi:wifi, pi:status, pi:logs, pi:access-code, pi:restart, pi:ssh, pi:skill), make:device, the Reverb relay for pin events, and the Wi-Fi setup hotspot (PI_WIFI_SETUP). Use when deploying to a Pi, finding a Pi, changing its Wi-Fi, reading its logs, or working with the dashboard or the access code.
---

# laravel-pi

## Setup

- `Cargo.toml`: `laravel-pi = "0.6"` and `laravel-rust-gpio = "0.4"`.
- `src/app.rs`, after the GPIO provider:

```rust
providers.add(GpioServiceProvider::wiring(hardware::wiring));
providers.add(PiServiceProvider);
```

The provider adds:

- The dashboard: `/pi` (home), `/pi/board` (the parts and their wires), `/pi/wiring` (breadboard editor for `diagram.json`), `/pi/workbench` (every header pin), `/pi/pair`. A prebuilt React app, served from `/vendor/pi/`. `PI_DASHBOARD=false` turns it off.
- A JSON API under `/api/pi`: `GET /state`, `GET /stream` (Server-Sent Events), `POST /pins/{bcm}/toggle|write|mode|pwm|pulse|press`, `POST /onboard-led/toggle`, `/buzzer`, `/relays/{bcm}/timer`, `/all-off`, `/pair`, `GET /devices/{name}`, `POST /devices/{name}/{action}`, `GET|POST|DELETE /diagram`, and with the `learn` feature `GET /learn`, `POST /learn/unpair`.
- The course connection (cargo feature `learn`, off by default; the learn kit turns it on): the server posts the parts, pins, events, and diagram to the course relay (`PI_LEARN_RELAY`, default https://learn.pi.meirdick.com), and the dashboard's Learn card shows a code a learner types on a lesson page. The course can send a diagram offer (Use it on the Learn card), progress, and try-it presses and switches (pretend pins, or a real Pi with "Let lessons use my parts"); recent errors and warnings go to the course helper. Identity in `storage/app/private/pi/learn.json`. `PI_LEARN=false` turns it off.
- A wiring diagram: `diagram.json` in the app folder (Wokwi format; the Pi is `board-raspberry-pi`, pins `GPIO17`, `GND.1`; part ids are the names in `src/hardware.rs`). `pi:deploy` copies it. A diagram saved from `/pi/wiring` goes to `storage/app/private/pi/diagram.json` and wins until removed. Keep it in step with `src/hardware.rs`.
- Device cards: the home page shows a card for each device (`pins.device(..)`, `pins.servo(..)`, `pins.temperature(..)`, and the other built-ins), after the part cards. The device's `Card` sets the controls. `GET /state` includes `devices`. `POST /devices/{name}/{action}` takes the input as the JSON body (empty body: `{}`) and returns `{name, state}`. Unknown device: 404. Unknown action or bad input: 422. Not supported on real pins: 501. Device events on `/stream` carry the new `state`.
- The access lock: with `PI_ACCESS_CODE` set, every page and API call needs the code. Browsers enter it once at `/pi/pair` and keep a cookie. Scripts send `Authorization: Bearer <code>`. Open without the code: `/pi/pair`, `/api/pi/pair`, `/up`, `/vendor/pi/*`, `/build/*`, and the Wi-Fi setup page while the hotspot is on.
- Trusted hosts in production: `localhost`, `*.local`, the hostname, the hotspot address, and `TRUSTED_HOSTS`.

## Commands

They run on the developer's machine, in the app folder, and reach the Pi over SSH.

| Command | Does |
| --- | --- |
| `pi:install [--pi\|--no-pi]` | After `cargo add` and the two providers (`GpioServiceProvider::new()`): writes `src/hardware.rs`, switches to `::wiring(hardware::wiring)`, adds `PI_*` to `.env`, writes skills, offers `pi:setup`. Idempotent. |
| `pi:find` | Scans this machine's /24 network for SSH hosts. Marks Raspberry Pis. Shows if the app port is open. |
| `pi:setup [--host] [--user] [--install-compiler\|--no-install-compiler]` | Finds the Pi, asks for the user, sets up key login with laravel-pi's own key (`~/.ssh/laravel-pi`; every `pi:*` command then skips the SSH agent), saves `PI_HOST`, offers to install the cross-compiler. Skippable; stops on a Pi. |
| `pi:deploy [host] [--skip-assets]` | With no `PI_HOST`: runs `pi:setup` first. Then: `npm run build`, cross-compile, rsync, `.env`, systemd units (server, worker, and `<app>-reverb` when the `REVERB_*` keys are set and the binary has `reverb:start`), migrate, restart. Copies the local `REVERB_APP_ID/KEY/SECRET` to the Pi. Prints URL, dashboard URL, access code, memory. |
| `pi:wifi [ssid] [--password] [--now] [--host]` | Saves a network with `nmcli`. No `ssid`: pick from a scan on the Pi. |
| `pi:status [--host]` | Services, Wi-Fi network, IP, uptime, temperature, memory, free disk. |
| `pi:logs [--worker] [--follow] [--lines N] [--host]` | `journalctl` for the server or the worker. |
| `pi:access-code` | Prints `PI_ACCESS_CODE` from the Pi's `.env`. |
| `pi:restart` | Restarts the server, then the worker. |
| `pi:run [--host] <command...>` | Runs `./<app> <command...>` in the app folder on the Pi. Returns its exit code. Use it for `gpio:*` on real pins. |
| `pi:enable <i2c\|spi\|1-wire\|pwm> [--reboot] [--host]` | Turns the interface on with `raspi-config nonint` (PWM: adds `dtoverlay=pwm-2chan` to config.txt). Prints `already on` when nothing changes. Needs a reboot. |
| `pi:ssh` | Interactive shell in the app folder. |
| `pi:skill` | Copies this skill into `.agents/skills/laravel-pi/`. |
| `make:device <Name> --pin <bcm>` | Writes `src/devices/<snake>.rs` (a `Device` with `on`, `off`, `toggle`, `set {on}`; a switch and a toggle button), adds it to `src/devices/mod.rs` and `pub mod devices;` to `src/lib.rs`, and wires `pins.device("<snake>", <Name> { pin }).label(..)` in `src/hardware.rs`. Stops if the file exists. |

Services are named after the binary: `<app>`, `<app>-worker`, and `<app>-reverb`. The folder is `~/<app>` unless `PI_DIR` is set.

## Rules

- Do not use `-n`, `-q` or `-v` as short flags in app commands. The console reserves them.
- Do not trim Wi-Fi network names. `"Home "` and `"Home"` are different networks.
- The first deploy writes the Pi's `.env`. Later deploys keep it, update `TRUSTED_HOSTS`, and add a missing `PI_ACCESS_CODE` (renaming a 0.1 `APP_ACCESS_CODE`). To change a setting on the Pi, edit `~/<app>/.env` (`pi:ssh`) and run `pi:restart`.
- Do not enable `PI_WIFI_SETUP` on a Pi where another program manages Wi-Fi.

## Reverb

- With `REVERB_APP_ID`, `REVERB_APP_KEY`, and `REVERB_APP_SECRET` set and `BROADCAST_CONNECTION` not `reverb`, the server sends `ButtonPressed`, `InputChanged`, `PinChanged`, and `DeviceChanged` to Reverb on the private `gpio` channel (`private-gpio`), as `gpio.button.pressed`, `gpio.input.changed`, `gpio.pin.changed`, `gpio.device.changed`. One task sends them in order with `send_now`: never a queue job, never blocks a listener, drops the oldest when Reverb falls behind.
- Keep `BROADCAST_CONNECTION=discard` and `BROADCAST_QUEUE_CONNECTION=sync`, so pin changes never fill the jobs table.
- The app registers the channel: `channel.via("reverb"); channel.private("gpio", async || true);` in `src/routes/channels.rs`, and `.channels(routes::channels::routes)` in `src/app.rs`. Without `via("reverb")`, `/broadcasting/auth` answers 403. The access code guards that route.
- Echo: `configureEcho({ broadcaster: 'reverb', namespace: false, wsHost: window.location.hostname })`; listen for `'.gpio.pin.changed'` (leading dot).
- Needs the `reverb` feature on `laravel-rust` for `reverb:start`.

## Wi-Fi setup hotspot

With `PI_WIFI_SETUP=true`, the provider registers:

- `GET /setup/wifi`: the network picker page.
- `POST /api/pi/wifi`: saves `{ssid, password}` and switches networks. If the switch fails, the hotspot comes back.
- A tick, every minute in the server: 45 seconds after boot, if the Pi is offline and the hotspot is off, it starts the open hotspot `PI_WIFI_SETUP_SSID` (default `<APP_NAME> Setup`, address `10.42.0.1`).

## Module API

- `laravel_pi::remote::Remote::new(host)`: `.output(script)`, `.stream(script)`, `.sync(from, to, delete)`, `.reachable()`.
- `laravel_pi::remote::quote(value)`: POSIX shell quoting. Quote every value you put in a remote script.
- `laravel_pi::wifi::{validate, save_script, parse_scan}`.
- `laravel_pi::find::{local_ipv4, scan}`.
- `PiConfig::{locked, allows, hosts}`.
