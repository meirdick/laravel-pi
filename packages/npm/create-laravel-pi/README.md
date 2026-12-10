# create-laravel-pi

Create a [Laravel Pi](https://pi.meirdick.com) app: a Laravel for Rust app that runs on a Raspberry Pi and drives its GPIO pins, with a live dashboard.

```bash
npx create-laravel-pi@latest
```

It guides you through the setup:

1. Checks Rust, Node, and the Laravel CLI.
2. Asks which app: the starter kit (an LED and a button), the skeleton (the dashboard only), the doorbell demo, or the learn kit (the starter kit connected to the course at https://learn.pi.meirdick.com).
3. Asks if it should look for a Raspberry Pi after the build, and your user name on the Pi.
4. Creates the app, installs, builds, and creates the database.
5. Finds the Pi, sets up key login, and saves `PI_HOST` in `.env`. With no Pi, the app uses simulated pins on this computer.

Then:

```bash
cd my-app
laravel dev          # simulated pins on this computer: http://localhost:8000
laravel pi:deploy    # put the app on the Pi
```

Needs Rust 1.99+, Node.js 22.18+, and the [Laravel CLI](https://laravel.com/rust/docs/installation). Works on Linux, macOS, and WSL.

## Add Laravel Pi to an app you have

In a Laravel for Rust 0.2 app:

```bash
npx create-laravel-pi@latest .
```

It adds the crates, writes `src/hardware.rs`, shows the change to `src/app.rs` and asks before it writes it, and adds the `PI_*` keys to `.env`. Without npx: `cargo add laravel-rust-gpio laravel-pi`, add the two providers, and run `laravel pi:install`. See [Installation](https://pi.meirdick.com/docs/installation/).

## Options

`npx create-laravel-pi@latest my-app --template skeleton`. With `npm create laravel-pi@latest`, put the options after `--`.

| Option | Meaning |
| --- | --- |
| `--template <name>` | `skeleton`, `starter`, `doorbell`, or `learn` |
| `--demo` | Same as `--template doorbell` |
| `--pi` / `--no-pi` | Look for a Raspberry Pi after the build, or not |
| `--user <name>` | Your user name on the Pi |
| `--install-compiler` / `--no-install-compiler` | Install the cross-compiler if it is missing, or not |
| `--no-install` | Do not run `npm install` |
| `--no-git` | Do not run `git init` |
| `--no-build` | Do not build the app or create its database |

With no terminal (for example in CI), it asks nothing: it uses the starter kit and skips the Pi check unless you give `--pi`.

See the [docs](https://pi.meirdick.com/docs/).

## License

MIT
