//! `pi:install`: finish adding Laravel Pi to an app after `cargo add` and the two provider lines.

use std::path::Path;

use laravel::console::Console;

use crate::connect;

/// `src/hardware.rs` for an app that has none.
pub const HARDWARE_RS: &str = include_str!("../stubs/hardware.rs");

const ENV_KEYS: [(&str, &str, &str); 4] = [
    (
        "BROADCAST_QUEUE_CONNECTION",
        "sync",
        "# Pin events broadcast inline, not as one queue job each.",
    ),
    (
        "GPIO_DRIVER",
        "auto",
        "# auto: real pins on a Pi, simulated pins elsewhere. Also: linux, rppal, mock.",
    ),
    (
        "PI_HOST",
        "",
        "# The Pi for `laravel pi:deploy`, such as ada@raspberrypi.local. Set by `laravel pi:setup`.",
    ),
    (
        "PI_ACCESS_CODE",
        "",
        "# Empty on a laptop: no lock. `pi:deploy` sets one on the Pi.",
    ),
];

/// What `pi:install` does to `src/app.rs`.
#[derive(Debug, PartialEq, Eq)]
pub enum AppChange {
    /// `GpioServiceProvider::wiring(..)` is already there.
    Already,
    /// The new text.
    Changed(String),
    /// No `GpioServiceProvider::new()` to change.
    NotFound,
}

/// Change `GpioServiceProvider::new()` to `::wiring(hardware::wiring)` and import `crate::hardware`.
pub fn use_wiring(app: &str) -> AppChange {
    if app.contains("GpioServiceProvider::wiring(") {
        return AppChange::Already;
    }
    if !app.contains("GpioServiceProvider::new()") {
        return AppChange::NotFound;
    }
    let changed = app.replace(
        "GpioServiceProvider::new()",
        "GpioServiceProvider::wiring(hardware::wiring)",
    );
    AppChange::Changed(add_import("use crate::hardware;", &changed))
}

/// Add a `use crate::..;` line to a source file, sorted among its other `use crate::` lines.
pub fn add_import(import: &str, app: &str) -> String {
    let mut lines: Vec<&str> = app.lines().collect();
    if lines.iter().any(|l| l.trim() == import) {
        return app.to_owned();
    }
    let crate_uses: Vec<usize> = (0..lines.len())
        .filter(|&i| lines[i].starts_with("use crate::"))
        .collect();
    if !crate_uses.is_empty() {
        // Sorted among the `use crate::` lines.
        let at = crate_uses
            .iter()
            .copied()
            .find(|&i| lines[i] > import)
            .unwrap_or(crate_uses[crate_uses.len() - 1] + 1);
        lines.insert(at, import);
    } else if let Some(last) = (0..lines.len())
        .rev()
        .find(|&i| lines[i].starts_with("use "))
    {
        // A new group after the last `use` statement, which can span lines.
        let end = (last..lines.len())
            .find(|&i| lines[i].trim_end().ends_with(';'))
            .unwrap_or(last);
        lines.splice(end + 1..end + 1, ["", import]);
    } else {
        lines.splice(0..0, [import, ""]);
    }
    let mut out = lines.join("\n");
    if app.ends_with('\n') {
        out.push('\n');
    }
    out
}

/// Add the Laravel Pi keys that are missing from an env file.
pub fn add_env_keys(env: &str) -> String {
    let has = |key: &str| env.lines().any(|l| l.starts_with(&format!("{key}=")));
    let missing: Vec<String> = ENV_KEYS
        .iter()
        .filter(|(key, _, _)| !has(key))
        .map(|(key, value, comment)| format!("{comment}\n{key}={value}"))
        .collect();
    if missing.is_empty() {
        return env.to_owned();
    }
    let head = env.trim_end();
    let gap = if head.is_empty() { "" } else { "\n\n" };
    format!("{head}{gap}{}\n", missing.join("\n"))
}

/// Add `pub mod {name};` to `src/lib.rs` in sorted order, if it is missing.
pub fn add_module(name: &str, lib: &str) -> String {
    let module = |l: &str| {
        let l = l.trim_start();
        l.strip_prefix("pub ")
            .unwrap_or(l)
            .strip_prefix("mod ")?
            .strip_suffix(';')
            .map(str::to_owned)
    };
    let mut lines: Vec<&str> = lib.lines().collect();
    let mods: Vec<(usize, String)> = (0..lines.len())
        .filter_map(|i| Some((i, module(lines[i])?)))
        .collect();
    if mods.iter().any(|(_, module)| module == name) {
        return lib.to_owned();
    }
    let at = match mods.iter().find(|(_, module)| module.as_str() > name) {
        Some(&(mut at, _)) => {
            // Keep attributes such as #[path = ".."] on their module.
            while at > 0 && lines[at - 1].starts_with("#[") {
                at -= 1;
            }
            at
        }
        None => mods.last().map_or(0, |(i, _)| i + 1),
    };
    let line = format!("pub mod {name};");
    lines.insert(at, &line);
    let mut out = lines.join("\n");
    if lib.ends_with('\n') || lib.is_empty() {
        out.push('\n');
    }
    out
}

fn io(path: &str) -> impl Fn(std::io::Error) -> laravel::Error + '_ {
    move |e| laravel::Error::msg(format!("could not write {path}: {e}"))
}

/// Write the laravel-pi agent skill to `.agents/skills/laravel-pi/SKILL.md`.
pub fn write_skill() -> laravel::Result<&'static str> {
    let path = ".agents/skills/laravel-pi/SKILL.md";
    std::fs::create_dir_all(".agents/skills/laravel-pi")
        .and_then(|()| std::fs::write(path, include_str!("../skills/laravel-pi/SKILL.md")))
        .map_err(io(path))?;
    Ok(path)
}

/// Set up `src/hardware.rs`, `src/app.rs`, `.env`, the agent skills, and (if asked) the Pi.
pub async fn run(console: &mut Console, setup_pi: Option<bool>) -> laravel::Result<()> {
    if !Path::new("src/app.rs").exists() {
        return Err(laravel::Error::msg(
            "run this command in your app folder (the folder with src/app.rs)",
        ));
    }
    let interactive = console.is_interactive();

    // Ask first, then write.
    let app = std::fs::read_to_string("src/app.rs").map_err(io("src/app.rs"))?;
    let app_change = match use_wiring(&app) {
        AppChange::Changed(after) => {
            console.line("src/app.rs:");
            console.line("  - GpioServiceProvider::new()");
            console.line("  + GpioServiceProvider::wiring(hardware::wiring)");
            console.line("  + use crate::hardware;");
            let apply = !interactive || console.confirm("Change src/app.rs?").default(true).await?;
            if apply {
                AppChange::Changed(after)
            } else {
                AppChange::NotFound
            }
        }
        other => other,
    };

    if Path::new("src/hardware.rs").exists() {
        console.info("src/hardware.rs is there. No change.");
    } else {
        std::fs::write("src/hardware.rs", HARDWARE_RS).map_err(io("src/hardware.rs"))?;
        console.success("Wrote src/hardware.rs. Declare your parts there.");
    }
    if let Ok(lib) = std::fs::read_to_string("src/lib.rs") {
        let after = add_module("hardware", &lib);
        if after != lib {
            std::fs::write("src/lib.rs", after).map_err(io("src/lib.rs"))?;
            console.success("Added `pub mod hardware;` to src/lib.rs.");
        }
    }

    match app_change {
        AppChange::Already => console.info("src/app.rs uses hardware::wiring. No change."),
        AppChange::Changed(after) => {
            std::fs::write("src/app.rs", after).map_err(io("src/app.rs"))?;
            console.success(
                "Changed src/app.rs. The parts in src/hardware.rs show after the next build.",
            );
        }
        AppChange::NotFound => {
            console.warn("src/app.rs not changed. In `with_providers`, use these lines:");
            console.line("    providers.add(GpioServiceProvider::wiring(hardware::wiring));");
            console.line("    providers.add(PiServiceProvider);");
        }
    }

    for path in [".env", ".env.example"] {
        let Ok(text) = std::fs::read_to_string(path) else {
            continue;
        };
        let after = add_env_keys(&text);
        if after != text {
            std::fs::write(path, after).map_err(io(path))?;
            console.success(format!("Added the Laravel Pi keys to {path}."));
        }
    }

    let path = write_skill()?;
    console.success(format!("Wrote {path}."));
    let gpio_skill = std::env::current_exe()
        .ok()
        .and_then(|exe| {
            std::process::Command::new(exe)
                .arg("gpio:skill")
                .output()
                .ok()
        })
        .is_some_and(|out| out.status.success());
    if gpio_skill {
        console.success("Wrote .agents/skills/laravel-rust-gpio/SKILL.md.");
    } else {
        console.warn("Could not write the laravel-rust-gpio skill. Run `laravel gpio:skill`.");
    }

    let has_pi = !laravel::config()
        .section::<crate::config::PiConfig>()
        .host
        .trim()
        .is_empty();
    let setup_pi = match setup_pi {
        Some(answer) => answer,
        None if has_pi || !interactive => false,
        None => console.confirm("Set up a Pi now?").default(true).await?,
    };
    if setup_pi {
        connect::run(
            console,
            connect::Options {
                user: None,
                host: None,
                install_compiler: None,
                interactive,
            },
        )
        .await?;
    } else if !has_pi {
        console.info("No Pi set. The app uses simulated pins on this computer. Run `laravel pi:setup` when you have a Pi.");
    }
    console.info("Next: `laravel dev`, then open /pi.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP_NEW: &str = "use laravel::foundation::ApplicationBuilder;
use laravel::{Application, inertia};
use laravel_pi::PiServiceProvider;
use laravel_rust_gpio::GpioServiceProvider;

use crate::http::middleware::HandleInertiaRequests;
use crate::routes;

pub fn configure() -> ApplicationBuilder {
    Application::configure()
        .with_providers(|providers| {
            providers.add(GpioServiceProvider::new());
            providers.add(PiServiceProvider);
        })
}
";

    #[test]
    fn new_becomes_wiring_with_a_sorted_import() {
        let AppChange::Changed(after) = use_wiring(APP_NEW) else {
            panic!("no change")
        };
        assert!(after.contains("providers.add(GpioServiceProvider::wiring(hardware::wiring));"));
        assert!(
            after.contains(
                "use crate::hardware;\nuse crate::http::middleware::HandleInertiaRequests;"
            )
        );
        assert!(!after.contains("::new()"));
    }

    #[test]
    fn wiring_already_used_is_no_change() {
        let app = APP_NEW
            .replace(
                "GpioServiceProvider::new()",
                "GpioServiceProvider::wiring(hardware::wiring)",
            )
            .replace(
                "use crate::routes;",
                "use crate::hardware;\nuse crate::routes;",
            );
        assert_eq!(use_wiring(&app), AppChange::Already);
    }

    #[test]
    fn no_gpio_provider_is_not_found() {
        assert_eq!(use_wiring("pub fn configure() {}\n"), AppChange::NotFound);
    }

    #[test]
    fn import_goes_after_a_multi_line_use_when_there_is_no_crate_group() {
        let app = "use laravel::{\n    Application,\n    inertia,\n};\nuse laravel_rust_gpio::GpioServiceProvider;\n\nfn f() { GpioServiceProvider::new(); }\n";
        let AppChange::Changed(after) = use_wiring(app) else {
            panic!("no change")
        };
        assert!(after.starts_with(
            "use laravel::{\n    Application,\n    inertia,\n};\nuse laravel_rust_gpio::GpioServiceProvider;\n\nuse crate::hardware;\n\nfn f()"
        ));
    }

    #[test]
    fn existing_hardware_import_is_kept_once() {
        let app = APP_NEW.replace(
            "use crate::routes;",
            "use crate::hardware;\nuse crate::routes;",
        );
        let AppChange::Changed(after) = use_wiring(&app) else {
            panic!("no change")
        };
        assert_eq!(after.matches("use crate::hardware;").count(), 1);
    }

    #[test]
    fn missing_env_keys_are_added_with_comments() {
        let after = add_env_keys("APP_NAME=x\nPI_HOST=pi@a.local\n");
        assert!(after.contains("\nGPIO_DRIVER=auto\n"));
        assert!(after.contains("\nPI_ACCESS_CODE=\n"));
        assert_eq!(after.matches("PI_HOST=").count(), 1);
        assert_eq!(add_env_keys(&after), after);
    }

    #[test]
    fn hardware_module_is_added_in_order() {
        assert_eq!(
            add_module("hardware", "pub mod app;\npub mod http;\n"),
            "pub mod app;\npub mod hardware;\npub mod http;\n"
        );
        assert_eq!(
            add_module("hardware", "pub mod app;\n"),
            "pub mod app;\npub mod hardware;\n"
        );
        assert_eq!(
            add_module("hardware", "pub mod hardware;\n"),
            "pub mod hardware;\n"
        );
        assert_eq!(
            add_module(
                "hardware",
                "pub mod app;\n#[path = \"x.rs\"]\npub mod zed;\n"
            ),
            "pub mod app;\npub mod hardware;\n#[path = \"x.rs\"]\npub mod zed;\n"
        );
    }
}
