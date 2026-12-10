# Laravel for Rust Application

This is a Laravel Pi app: a Laravel for Rust application that drives Raspberry Pi GPIO, with an Inertia + React + TypeScript + Tailwind frontend.

## Project Layout

- `src/app.rs` — Application configuration: providers (with the wiring), migrations, routing, middleware.
- `src/hardware.rs` — The wiring: which part is on which pin (`pins.led("status_led", 17)`). Use the names everywhere.
- `diagram.json` — Not shipped here: the first lesson has the learner draw their wiring on the dashboard's Wiring page (`/pi/wiring`), and its last step checks that it was saved. A saved diagram lives in `storage/app/private/pi/diagram.json`; a `diagram.json` in the app folder (Wokwi format, part ids are the names in `src/hardware.rs`) would also count.
- `src/listeners/mod.rs` — `ButtonPressed` listener: a press toggles the LED.
- `src/console/mod.rs` — Console commands (`laravel blink`).
- `src/routes/` — Route definitions (`web.rs`, `api.rs`).
- `src/http/handlers/` — Request handlers organized by resource.
- `src/http/middleware/` — Application middleware (`HandleInertiaRequests`).
- `src/config/` — Application configuration structs.
- `database/migrations/` — SQL migrations (cache, jobs, workflows).
- `resources/js/pages/` — Inertia React page components.
- The dashboard (`/pi`), the access code (`PI_ACCESS_CODE`), trusted hosts, and `pi:*` commands come from the `laravel-pi` crate. Pins, parts, and `gpio:*` commands come from `laravel-rust-gpio`.
- The course connection: `laravel-pi` with the `learn` feature (Cargo.toml). The welcome page and the dashboard show a code for https://learn.pi.meirdick.com; the course then reads the parts, pins, events and recent errors through a relay. It can send a diagram (the Learn card offers it), the open lesson (the Board page shows its drawing), progress, try-it presses and switches, and lesson commands to run (the app's own commands and `gpio:*`, never `pi:*`); presses, switches and commands work only with pretend pins, or on a real Pi after "Let lessons use my parts" on the Learn card. `PI_LEARN=false` turns it off. Lessons rename and remove parts, so pages must not assume `status_led` exists.
- `tests/` — Feature tests (`#[laravel::test]`). Tests force `GPIO_DRIVER=mock`.

## Commands

- Run tests: `cargo test` (filter by name, e.g. `cargo test posts`)
- Run app commands: `laravel <command>` (e.g. `laravel route:list`, `laravel list`, `laravel migrate`), or `cargo run -- <command>` if the `laravel` CLI is not installed
- Lint Rust: `cargo clippy --all-targets`
- Format Rust: `cargo fmt`
- Typecheck frontend: `npm run types:check`
- Lint/format frontend: `npm run check` / `npm run check:fix`
- Build frontend assets: `npm run build` (or `npm run build:ssr` for SSR)

## Conventions

- Check the installed framework docs first. Never guess Laravel for Rust APIs from Laravel PHP or other Rust frameworks—use the `writing-laravel-rust-apps` skill to locate and read the exact Markdown docs for the installed `laravel-rust` version.
- Check sibling files before adding new code and match the application's existing patterns. Be disciplined about creating new folders—organize cleanly by domain, keep a model's factory and policy in the same file as the model, and group small sets of events or listeners together rather than splitting every type into its own file.
- Keep handlers lean and resource-oriented, using standard CRUD actions (`index`, `show`, `create`, `store`, `edit`, `update`, `destroy`). When an operation doesn't fit those verbs, create a focused sub-resource handler module rather than adding custom verb functions to an existing resource.
- Write expressive, direct, idiomatic Rust. Favor clear domain names, short cohesive functions, and shallow structure over layers of indirection (no speculative repositories or abstract wrappers). Use comments sparingly—only for a non-obvious *why*, never to narrate what the code does.
- Keep tests straightforward and focused on app behavior. Write HTTP feature tests (`app.get`, `app.post`, etc.) with subsystem fakes (`queue::fake`, `mail::fake`, etc.), and test jobs, listeners, and scheduled logic directly in their own test files. Verify changes with real tests rather than throwaway scripts, and do not test framework behavior itself.

## Skills

Load the relevant skill under `.agents/skills/` when working on these areas:

- `writing-laravel-rust-apps` — Locating version-matched framework docs, application structure, resource handlers, action functions, and Rust style.
- `database-and-models` — Models, typed queries, relationships, forward-only migrations, schema builder, and factories.
- `validation-and-input` — Typed request bodies (`Valid<T>`), query structs (`Query<T>`), authorization hooks, and custom rules.
- `queues-and-workflows` — Queued jobs, durable workflows, events, listeners, and scheduled tasks.
- `testing-laravel-rust-apps` — Writing feature tests, database/factory/seeder setup, faking subsystems, and testing jobs and scheduled code directly.
- `inertia-frontend` — Building Inertia v3 + React + TypeScript pages, forms, shared props, and Vite Plus assets.
- `laravel-rust-gpio` — GPIO pins, LED/button/buzzer/relay parts, hardware events and listeners, and the mock driver.
- `laravel-pi` — The dashboard, the access code, `pi:*` commands (find, deploy, wifi, status, logs), and Wi-Fi setup on the Pi.
- `upgrading-laravel-rust` — Upgrading `laravel-rust` to the latest release and applying applicable changes from the bundled `docs/upgrade.md`.
