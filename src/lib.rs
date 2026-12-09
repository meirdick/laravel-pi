//! # laravel-pi
//!
//! Laravel for Rust on a Raspberry Pi:
//!
//! - A dashboard at `/pi`: live pins, the board with your parts, a pin workbench.
//! - An access code (`PI_ACCESS_CODE`) for the dashboard and your pages.
//! - `pi:*` commands: find a Pi, deploy to it, set its Wi-Fi, read its logs.
//! - Optional Wi-Fi setup on the Pi (`PI_WIFI_SETUP=true`).
//!
//! ```text
//! laravel pi:install            # finish adding Laravel Pi after cargo add
//! laravel pi:setup              # find the Pi, set up key login, save PI_HOST
//! laravel pi:find               # find Raspberry Pis on this network
//! laravel pi:deploy             # build for the Pi, copy, run as two services
//! laravel pi:wifi               # save a Wi-Fi network on the Pi
//! laravel pi:status             # services, network, memory, temperature
//! laravel pi:logs --follow      # the server's log
//! laravel pi:access-code        # show the access code
//! laravel pi:restart            # restart the services
//! laravel pi:run gpio:status    # run an app command on the Pi
//! laravel pi:enable i2c         # turn on I2C, SPI, 1-Wire, or PWM on the Pi
//! laravel pi:ssh                # open a shell in the app folder
//! ```
//!
//! Register the provider in `src/app.rs`, after the GPIO provider:
//!
//! ```ignore
//! providers.add(GpioServiceProvider::wiring(hardware::wiring));
//! providers.add(PiServiceProvider);
//! ```

pub mod access;
pub mod buses;
pub mod commands;
pub mod config;
pub mod connect;
pub mod dashboard;
pub mod deploy;
pub mod find;
pub mod install;
pub mod remote;
pub mod setup;
pub mod wifi;

use laravel::config::{Config, Env};
use laravel::container::Registrar;
use laravel::foundation::ServiceProvider;
use laravel::http::middleware::Throttle;
use laravel::time::ToSpan;

pub use config::PiConfig;

/// Adds the dashboard, the access code, the `pi:*` commands, trusted hosts,
/// and, with `PI_WIFI_SETUP=true`, the Wi-Fi setup hotspot.
pub struct PiServiceProvider;

impl ServiceProvider for PiServiceProvider {
    fn config(&self, config: &mut Config, env: &Env) {
        config.discover(env!("CARGO_CRATE_NAME"), env);
    }

    fn register(&self, app: &mut Registrar) {
        app.discover(env!("CARGO_CRATE_NAME"));
        let config = app.config().section::<PiConfig>().clone();

        app.middleware().trust_hosts(config.hosts());
        app.middleware().append(access::require_access_code);

        app.routing().api(|route| {
            route
                .post("/pi/pair", access::pair)
                .middleware(Throttle::per_minute(10).bucket("pi-pair"));
        });

        if config.dashboard {
            app.routing()
                .assets("pi", laravel::embed!("dashboard/dist"));
            app.routing().web(|route| {
                route.get("/pi", dashboard::page);
                route.get("/pi/board", dashboard::page);
                route.get("/pi/workbench", dashboard::page);
                route.get("/pi/pair", dashboard::page);
            });
            app.routing().api(|route| {
                use dashboard::*;
                route.get("/pi/state", state);
                route.get("/pi/stream", stream);
                route.post("/pi/pins/{pin}/toggle", toggle);
                route.post("/pi/pins/{pin}/write", write);
                route.post("/pi/pins/{pin}/mode", mode);
                route.post("/pi/pins/{pin}/pwm", pwm);
                route.post("/pi/pins/{pin}/pulse", pulse);
                route.post("/pi/pins/{pin}/press", press);
                route.post("/pi/onboard-led/toggle", onboard_led);
                route.post("/pi/buzzer", buzzer);
                route.post("/pi/relays/{pin}/timer", relay_timer);
                route.get("/pi/devices/{name}", device);
                route.post("/pi/devices/{name}/{action}", device_act);
                route.post("/pi/all-off", all_off);
            });
        }

        if config.wifi_setup {
            app.routing().web(|route| {
                route.get("/setup/wifi", setup::show);
            });
            app.routing().api(|route| {
                route.post("/pi/wifi", setup::store);
            });
            app.ticks()
                .every(1.minutes(), setup::watch_network)
                .name("pi-wifi-setup")
                .immediately()
                .when(|host| host.is_server());
        }
    }
}
