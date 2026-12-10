# Laravel Pi

[Laravel for Rust](https://laravel.com/rust/docs) on a Raspberry Pi: a live GPIO dashboard, wiring diagrams, deploys, Wi-Fi setup, and `pi:*` commands. Docs: https://pi.meirdick.com. Course: https://learn.pi.meirdick.com.

Make an app:

```bash
npx create-laravel-pi@latest my-app
```

## What's here

| Folder | What it is |
| --- | --- |
| [`packages/laravel-pi`](packages/laravel-pi) | The `laravel-pi` crate: the dashboard at `/pi`, the access code, `pi:*` commands, and the course connection. On [crates.io](https://crates.io/crates/laravel-pi). |
| [`packages/npm/create-laravel-pi`](packages/npm/create-laravel-pi) | The installer, `npx create-laravel-pi`. On [npm](https://www.npmjs.com/package/create-laravel-pi). |
| [`starter-kit`](starter-kit) | The starter kit: an app with a front end and the dashboard. |
| [`skeleton`](skeleton) | The smallest app: the dashboard and no front end. |
| [`demos/doorbell`](demos/doorbell) | The doorbell demo: a press lights the porch and plays a chime. |
| [`learn-kit`](learn-kit) | The app for the course, connected to learn.pi.meirdick.com. |

Pins, parts, and `gpio:*` commands come from [laravel-rust-gpio](https://github.com/meirdick/laravel-rust-gpio).

## Releases

Push a tag such as `v0.6.1`. The release workflow publishes `laravel-pi` to crates.io, then `create-laravel-pi` to npm, then makes a GitHub release. Both registries use trusted publishing, so there are no tokens. A package whose version doesn't match the tag is skipped.

## License

MIT. See [LICENSE.md](LICENSE.md).
