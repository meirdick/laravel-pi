//! `make:device`: write a device with on, off, and toggle, and wire it.

use std::path::Path;

use laravel::console::Console;
use laravel::str::Str;

use crate::install::{add_import, add_module};

/// The names a device type gets: `DeskFan` is struct `DeskFan`, file and
/// part name `desk_fan`, and label `Desk Fan`.
#[derive(Debug, PartialEq, Eq)]
pub struct DeviceName {
    pub type_name: String,
    pub snake: String,
    pub label: String,
}

impl DeviceName {
    pub fn parse(name: &str) -> laravel::Result<Self> {
        let valid = name.starts_with(|c: char| c.is_ascii_alphabetic())
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if !valid {
            return Err(laravel::Error::msg(format!(
                "device name `{name}` can only have letters, digits, and underscores, and starts with a letter, such as Fan"
            )));
        }
        let type_name = name.studly();
        let snake = type_name.snake();
        let label = snake.headline();
        Ok(Self {
            type_name,
            snake,
            label,
        })
    }
}

/// `src/devices/{snake}.rs`.
pub fn device_rs(name: &DeviceName) -> String {
    include_str!("../stubs/device.rs")
        .replace("{{ Type }}", &name.type_name)
        .replace("{{ kind }}", &name.snake)
}

/// Add `mod {snake};` and `pub use {snake}::{Type};` to `src/devices/mod.rs`.
pub fn add_to_devices_mod(name: &DeviceName, devices: &str) -> String {
    let module = format!("mod {};", name.snake);
    if devices.lines().any(|l| l.trim() == module) {
        return devices.to_owned();
    }
    let head = devices.trim_end();
    let gap = if head.is_empty() { "" } else { "\n" };
    format!(
        "{head}{gap}{module}\npub use {}::{};\n",
        name.snake, name.type_name
    )
}

/// Add the device to `pub fn wiring` in `src/hardware.rs`. `None` when there
/// is no `wiring` function to change.
pub fn add_to_wiring(name: &DeviceName, pin: u8, hardware: &str) -> Option<String> {
    let call = wiring_line(name, pin);
    if hardware.contains(call.trim()) {
        return Some(hardware.to_owned());
    }
    let mut lines: Vec<String> = hardware.lines().map(str::to_owned).collect();
    let start = lines
        .iter()
        .position(|l| l.starts_with("pub fn wiring(") && l.trim_end().ends_with('{'))?;
    let end = (start..lines.len()).find(|&i| lines[i] == "}")?;
    // The stub names it `_pins` while no part is declared.
    lines[start] = lines[start].replace("_pins:", "pins:");
    lines.insert(end, call);
    let mut out = lines.join("\n");
    if hardware.ends_with('\n') {
        out.push('\n');
    }
    Some(add_import(
        &format!("use crate::devices::{};", name.type_name),
        &out,
    ))
}

fn wiring_line(name: &DeviceName, pin: u8) -> String {
    format!(
        "    pins.device(\"{}\", {} {{ pin: {pin} }}).label(\"{}\");",
        name.snake, name.type_name, name.label
    )
}

fn io(path: &str) -> impl Fn(std::io::Error) -> laravel::Error + '_ {
    move |e| laravel::Error::msg(format!("could not write {path}: {e}"))
}

fn update(path: &str, change: impl FnOnce(&str) -> String) -> laravel::Result<bool> {
    let before = std::fs::read_to_string(path).unwrap_or_default();
    let after = change(&before);
    if after == before {
        return Ok(false);
    }
    std::fs::write(path, after).map_err(io(path))?;
    Ok(true)
}

/// Write `src/devices/{snake}.rs`, export it, and wire it on `pin`.
pub fn device(console: &mut Console, name: &str, pin: u8) -> laravel::Result<()> {
    if !Path::new("src/lib.rs").exists() {
        return Err(laravel::Error::msg(
            "run this command in your app folder (the folder with src/lib.rs)",
        ));
    }
    if pin > 27 {
        return Err(laravel::Error::msg(format!(
            "GPIO {pin} is not a header pin. Use a BCM number from 0 to 27"
        )));
    }
    let name = DeviceName::parse(name)?;
    let path = format!("src/devices/{}.rs", name.snake);
    if Path::new(&path).exists() {
        return Err(laravel::Error::msg(format!("{path} exists")));
    }

    std::fs::create_dir_all("src/devices").map_err(io("src/devices"))?;
    std::fs::write(&path, device_rs(&name)).map_err(io(&path))?;
    console.success(format!("Wrote {path}."));
    update("src/devices/mod.rs", |text| add_to_devices_mod(&name, text))?;
    if update("src/lib.rs", |text| add_module("devices", text))? {
        console.success("Added `pub mod devices;` to src/lib.rs.");
    }

    let hardware = std::fs::read_to_string("src/hardware.rs").unwrap_or_default();
    match add_to_wiring(&name, pin, &hardware) {
        Some(after) => {
            if after != hardware {
                std::fs::write("src/hardware.rs", after).map_err(io("src/hardware.rs"))?;
            }
            console.success(format!(
                "Wired `{}` on GPIO {pin} in src/hardware.rs.",
                name.snake
            ));
        }
        None => {
            console.warn("src/hardware.rs not changed. In `pub fn wiring`, add:");
            console.line(wiring_line(&name, pin).trim());
        }
    }
    console.info(format!(
        "Try it: `laravel gpio:device {} toggle`, or the card at /pi.",
        name.snake
    ));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fan() -> DeviceName {
        DeviceName::parse("Fan").unwrap()
    }

    #[test]
    fn names_come_from_one_word_or_several() {
        assert_eq!(
            DeviceName::parse("desk_fan").unwrap(),
            DeviceName {
                type_name: "DeskFan".into(),
                snake: "desk_fan".into(),
                label: "Desk Fan".into(),
            }
        );
        assert_eq!(DeviceName::parse("DeskFan").unwrap().snake, "desk_fan");
        assert!(DeviceName::parse("2fan").is_err());
        assert!(DeviceName::parse("../fan").is_err());
    }

    #[test]
    fn the_stub_gets_the_type_and_kind() {
        let text = device_rs(&DeviceName::parse("DeskFan").unwrap());
        assert!(text.contains("pub struct DeskFan {"));
        assert!(text.contains("impl Device for DeskFan {"));
        assert!(text.contains("\"desk_fan\""));
        assert!(!text.contains("{{"));
    }

    #[test]
    fn devices_mod_gets_each_device_once() {
        let one = add_to_devices_mod(&fan(), "");
        assert_eq!(one, "mod fan;\npub use fan::Fan;\n");
        let two = add_to_devices_mod(&DeviceName::parse("Pump").unwrap(), &one);
        assert_eq!(
            two,
            "mod fan;\npub use fan::Fan;\nmod pump;\npub use pump::Pump;\n"
        );
        assert_eq!(add_to_devices_mod(&fan(), &two), two);
    }

    #[test]
    fn the_empty_stub_wiring_gets_the_device_and_its_import() {
        let after = add_to_wiring(&fan(), 18, crate::install::HARDWARE_RS).unwrap();
        assert!(after.contains("pub fn wiring(pins: &mut Wiring) {"));
        assert!(after.contains(
            "    // pins.led(\"status_led\", 17);\n    pins.device(\"fan\", Fan { pin: 18 }).label(\"Fan\");\n}\n"
        ));
        assert!(after.contains("use laravel_rust_gpio::Wiring;\n\nuse crate::devices::Fan;\n"));
        assert_eq!(add_to_wiring(&fan(), 18, &after).unwrap(), after);
    }

    #[test]
    fn wiring_with_parts_keeps_them_and_adds_the_device_last() {
        let hardware = "use laravel_rust_gpio::Wiring;\n\npub fn wiring(pins: &mut Wiring) {\n    pins.led(\"status_led\", 17);\n}\n\npub fn other() {\n}\n";
        let after = add_to_wiring(&fan(), 18, hardware).unwrap();
        assert!(after.contains(
            "    pins.led(\"status_led\", 17);\n    pins.device(\"fan\", Fan { pin: 18 }).label(\"Fan\");\n}\n\npub fn other() {\n}\n"
        ));
    }

    #[test]
    fn no_wiring_function_is_not_found() {
        assert_eq!(add_to_wiring(&fan(), 18, "pub fn other() {}\n"), None);
    }
}
