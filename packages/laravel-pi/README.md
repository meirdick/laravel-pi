# laravel-pi

[Laravel for Rust](https://laravel.com/rust/docs) on a Raspberry Pi:

- A dashboard at `/pi`: live pins, the board with your parts and their wires, a card for each device, and a workbench for every header pin.
- An access code (`PI_ACCESS_CODE`) for the dashboard and your pages.
- `pi:*` commands: install, find a Pi, deploy to it, run commands on it, set its Wi-Fi, read its logs.
- Optional Wi-Fi setup on the Pi: a hotspot and a setup page when no network answers.

Docs: https://pi.meirdick.com. For a new app, start with `npx create-laravel-pi@latest my-app`.

## Install

```bash
cargo add laravel-pi laravel-rust-gpio
```

In `src/app.rs`:

```rust
providers.add(GpioServiceProvider::new());
providers.add(PiServiceProvider);
```

Then run `laravel pi:install`. It writes `src/hardware.rs`, switches the GPIO provider to `::wiring(hardware::wiring)`, adds the `PI_*` keys to `.env`, writes the agent skills, and offers `pi:setup`.

Open http://localhost:8000/pi.

## Set up the Pi

```bash
laravel pi:setup
```

It finds the Pi on your network, asks for your user name on the Pi, sets up key login with its own key (`~/.ssh/laravel-pi`, so an SSH agent such as 1Password does not ask on each deploy), saves `PI_HOST` in `.env`, and offers to install the cross-compiler (`cargo-zigbuild`, `zig`). Every step can be skipped. Flags: `--host`, `--user`, `--install-compiler`, `--no-install-compiler`. On a Raspberry Pi it stops: the app uses that Pi's real pins.

The dashboard header names the machine and says if the pins are real or simulated.

## Deploy

```bash
laravel pi:deploy
```

If `PI_HOST` is empty, it runs `pi:setup` first. Then it:

1. Builds the frontend and cross-compiles a release binary.
2. Copies the binary, `public/`, and `resources/views/` to `~/<app>` on the Pi (`PI_DIR` changes this).
3. On the first deploy, writes `.env` with a new `APP_KEY` and a 6-digit `PI_ACCESS_CODE`. Later deploys keep the Pi's `.env`.
4. Sets `TRUSTED_HOSTS` to the Pi's LAN addresses and runs `migrate --force`.
5. Installs and restarts the systemd services: `<app>` (the server, owns the pins), `<app>-worker` (the queue worker), and, with the `REVERB_*` keys, `<app>-reverb`.
6. Prints the URL, the dashboard URL, the access code, and the memory use.

Needs a 64-bit Raspberry Pi OS with NetworkManager, SSH, and passwordless `sudo` for your user.

## Commands

```text
laravel pi:install            # finish adding Laravel Pi after cargo add
laravel pi:setup              # find the Pi, set up key login, save PI_HOST
laravel pi:find               # find Raspberry Pis on this network
laravel pi:deploy             # build, copy, run as services
laravel pi:wifi               # save a Wi-Fi network on the Pi
laravel pi:status             # services, network, memory, temperature
laravel pi:logs --follow      # the server's log (--worker for the worker)
laravel pi:access-code        # the access code
laravel pi:restart            # restart the services
laravel pi:run gpio:status    # run an app command on the Pi
laravel pi:enable i2c         # turn on I2C, SPI, 1-Wire, or PWM on the Pi
laravel pi:ssh                # a shell in the app folder
laravel pi:skill              # copy the agent skill to .agents/skills/
laravel make:device Fan --pin 18  # a device with on, off, and toggle
```

## Devices

The home page shows a card for each device in `src/hardware.rs`, after the part cards. The device declares its card: readings, a chart, switches, sliders, text boxes, and buttons. The card updates live.

```rust
pins.servo("arm", 12);
pins.temperature("room", Sensor::Bme280 { address: 0x76 });
```

The JSON API for devices:

| Route | Does |
| --- | --- |
| `GET /api/pi/state` | Includes `devices`: name, kind, label, pins, bus, card, state, and error for each device |
| `GET /api/pi/devices/{name}` | One device, with its card and state |
| `POST /api/pi/devices/{name}/{action}` | Runs the action. The JSON body is the input. An empty body is `{}`. Returns the new state |

An unknown device gives 404. An unknown action or bad input gives 422. A device that real pins do not support yet gives 501. See the laravel-rust-gpio README for the `Device` trait.

## The access code

With `PI_ACCESS_CODE` set, every page and API call needs the code. A browser enters it once at `/pi/pair` and keeps a cookie (a hash of the code, `SameSite=Lax`). Scripts send `Authorization: Bearer <code>`. `/api/pi/pair` allows 10 tries per minute. With no code (a laptop), there is no lock.

The app serves plain HTTP, so the code crosses the LAN unencrypted. Do not expose the port to the internet.

## Config

| Key | Default | |
| --- | --- | --- |
| `PI_HOST` | empty | SSH target, such as `ada@raspberrypi.local`. Empty: `pi:setup` (or the first `pi:deploy`) finds the Pi and saves it |
| `PI_DIR` | `~/<app>` | App folder on the Pi |
| `PI_TARGET` | empty | Rust target for the Pi. Empty: `pi:setup` and `pi:deploy` ask the Pi. 64-bit OS: `aarch64-unknown-linux-gnu`; 32-bit OS: `armv7-unknown-linux-gnueabihf`; Pi Zero and Pi 1: `arm-unknown-linux-gnueabihf` |
| `PI_ACCESS_CODE` | empty | The access code. Empty: no lock |
| `PI_DASHBOARD` | `true` | Serve the dashboard at `/pi` |
| `TRUSTED_HOSTS` | empty | Extra hosts to answer in production. `*` answers any host |
| `PI_WIFI_SETUP` | `false` | Start a setup hotspot when no network answers at boot |
| `PI_WIFI_SETUP_SSID` | `<APP_NAME> Setup` | Name of the setup hotspot |
| `PI_WIFI_INTERFACE` | `wlan0` | Wi-Fi interface on the Pi |

## Wi-Fi setup

With `PI_WIFI_SETUP=true` on the Pi: at boot, if no network answers within 45 seconds, the Pi starts an open hotspot. Join it and open `http://10.42.0.1:8000/setup/wifi` to pick a network. If the Pi cannot join it, the hotspot comes back.

## Building the dashboard

The dashboard is a React app in `dashboard/`. The crate embeds `dashboard/dist/`. After a change:

```bash
cd dashboard && npm install && npm run build
```

## License

MIT
