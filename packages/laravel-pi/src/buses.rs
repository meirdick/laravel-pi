//! `pi:enable`: turn on a bus or PWM on the Pi.

/// A Pi interface that `pi:enable` can turn on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Interface {
    I2c,
    Spi,
    OneWire,
    Pwm,
}

impl Interface {
    /// Parse the name a user types: `i2c`, `spi`, `1-wire` (or `onewire`, `w1`), `pwm`.
    pub fn parse(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "i2c" => Some(Self::I2c),
            "spi" => Some(Self::Spi),
            "1-wire" | "1wire" | "onewire" | "one-wire" | "w1" => Some(Self::OneWire),
            "pwm" => Some(Self::Pwm),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::I2c => "I2C",
            Self::Spi => "SPI",
            Self::OneWire => "1-Wire (GPIO 4)",
            Self::Pwm => "hardware PWM (GPIO 18 and 19)",
        }
    }

    /// The shell script that turns the interface on. It prints `already` or `changed`.
    pub fn script(self) -> String {
        let raspi = |name: &str| {
            format!(
                "command -v raspi-config >/dev/null || {{ echo 'raspi-config is missing: this is not Raspberry Pi OS' >&2; exit 3; }}\n\
                 if [ \"$(sudo -n raspi-config nonint get_{name})\" = 0 ]; then echo already; \
                 else sudo -n raspi-config nonint do_{name} 0 && echo changed; fi"
            )
        };
        match self {
            Self::I2c => raspi("i2c"),
            Self::Spi => raspi("spi"),
            Self::OneWire => raspi("onewire"),
            Self::Pwm => "config=/boot/firmware/config.txt\n\
                 [ -f \"$config\" ] || config=/boot/config.txt\n\
                 if grep -qE '^dtoverlay=pwm(-2chan)?([,]|$)' \"$config\"; then echo already; \
                 else echo 'dtoverlay=pwm-2chan' | sudo -n tee -a \"$config\" >/dev/null && echo changed; fi"
                .to_owned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Interface;

    #[test]
    fn names_parse() {
        assert_eq!(Interface::parse("I2C"), Some(Interface::I2c));
        assert_eq!(Interface::parse("1-wire"), Some(Interface::OneWire));
        assert_eq!(Interface::parse("w1"), Some(Interface::OneWire));
        assert_eq!(Interface::parse("pwm"), Some(Interface::Pwm));
        assert_eq!(Interface::parse("uart"), None);
    }

    #[test]
    fn raspi_config_turns_on_the_bus_once() {
        let script = Interface::I2c.script();
        assert!(script.contains("raspi-config nonint get_i2c"));
        assert!(script.contains("raspi-config nonint do_i2c 0 && echo changed"));
        assert!(Interface::OneWire.script().contains("do_onewire 0"));
    }

    #[test]
    fn pwm_adds_the_overlay_once() {
        let script = Interface::Pwm.script();
        assert!(script.contains("/boot/firmware/config.txt"));
        assert!(script.contains("grep -qE '^dtoverlay=pwm(-2chan)?([,]|$)'"));
        assert!(script.contains("echo 'dtoverlay=pwm-2chan' | sudo -n tee -a"));
    }

    #[test]
    fn pwm_script_runs_once_on_a_config_copy() {
        let dir = std::env::temp_dir().join(format!("pi-enable-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let config = dir.join("config.txt");
        std::fs::write(&config, "dtparam=audio=on\n").unwrap();
        let script = Interface::Pwm
            .script()
            .replace("/boot/firmware/config.txt", config.to_str().unwrap())
            .replace("sudo -n ", "");
        let run = || {
            let out = std::process::Command::new("bash")
                .arg("-c")
                .arg(&script)
                .output()
                .unwrap();
            String::from_utf8(out.stdout).unwrap().trim().to_owned()
        };
        assert_eq!(run(), "changed");
        assert_eq!(run(), "already");
        let text = std::fs::read_to_string(&config).unwrap();
        assert_eq!(text.matches("dtoverlay=pwm-2chan").count(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
