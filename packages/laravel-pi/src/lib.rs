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
//! laravel pi:deploy             # build for the Pi, copy, run as services
//! laravel pi:wifi               # save a Wi-Fi network on the Pi
//! laravel pi:status             # services, network, memory, temperature
//! laravel pi:logs --follow      # the server's log
//! laravel pi:access-code        # show the access code
//! laravel pi:restart            # restart the services
//! laravel pi:run gpio:status    # run an app command on the Pi
//! laravel pi:enable i2c         # turn on I2C, SPI, 1-Wire, or PWM on the Pi
//! laravel pi:ssh                # open a shell in the app folder
//! laravel make:device Fan --pin 18  # a device with on, off, and toggle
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
pub mod diagram;
pub mod find;
pub mod install;
#[cfg(feature = "learn")]
pub mod learn;
pub mod make;
pub mod remote;
pub mod reverb;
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
            #[cfg(feature = "learn")]
            let learn = app.config().section::<learn::LearnConfig>().enabled;
            app.routing()
                .assets("pi", laravel::embed!("dashboard/dist"));
            app.routing().web(|route| {
                route.get("/pi", dashboard::page);
                route.get("/pi/board", dashboard::page);
                route.get("/pi/wiring", dashboard::page);
                route.get("/pi/workbench", dashboard::page);
                route.get("/pi/pair", dashboard::page);
            });
            app.routing().api(move |route| {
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
                route.get("/pi/diagram", crate::diagram::show);
                route.post("/pi/diagram", crate::diagram::store);
                route.delete("/pi/diagram", crate::diagram::destroy);
                #[cfg(feature = "learn")]
                if learn {
                    route.get("/pi/learn", crate::learn::show);
                    route.post("/pi/learn/unpair", crate::learn::unpair);
                    route.post("/pi/learn/offer", crate::learn::use_offer);
                    route.delete("/pi/learn/offer", crate::learn::drop_offer);
                    route.post("/pi/learn/control", crate::learn::control);
                }
            });
        }

        #[cfg(feature = "learn")]
        if app.config().section::<learn::LearnConfig>().enabled {
            app.logging().layer(learn::ErrorLog);
            app.ticks()
                .every(1.minutes(), learn::start)
                .name("pi-learn")
                .immediately()
                .when(|host| host.is_server());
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

#[cfg(test)]
mod tests {
    use laravel::testing::prelude::*;
    use laravel_rust_gpio::GpioServiceProvider;

    fn app() -> Application {
        Application::configure()
            .with_providers(|providers| {
                providers.add(GpioServiceProvider::new());
                providers.add(super::PiServiceProvider);
            })
            .create()
    }

    #[cfg(not(feature = "learn"))]
    #[laravel::test(app = app)]
    async fn the_learn_routes_need_the_learn_feature(app: Application) {
        app.get("/api/pi/state").await.assert_status(200);
        app.get("/api/pi/learn").await.assert_status(404);
        app.post("/api/pi/learn/unpair").await.assert_status(404);
    }

    #[cfg(feature = "learn")]
    #[laravel::test(app = app)]
    async fn the_learn_route_shows_the_code(app: Application) {
        use laravel::http::client;
        use serde_json::json;

        let _disk = laravel::storage::fake("local").unwrap();
        let http = client::fake()
            .with(
                "learn.pi.meirdick.com/relay/pis/*/code",
                json!({ "code": "KTR-482", "expires_at_ms": 4_102_444_800_000u64 }),
            )
            .prevent_stray_requests();

        app.get("/api/pi/learn")
            .await
            .assert_status(200)
            .assert_json_path("relay", "https://learn.pi.meirdick.com")
            .assert_json_path("course_url", "https://learn.pi.meirdick.com")
            .assert_json_path("connected", true)
            .assert_json_path("watching", false)
            .assert_json_path("code", "KTR-482")
            .assert_json_path("expires_at_ms", 4_102_444_800_000u64)
            .assert_json_path("control", "pretend");
        http.assert_sent(|request| {
            request.method() == laravel::http::Method::POST
                && request.header("authorization").is_some_and(|value| {
                    value.len() == "Bearer ".len() + 32 && value.starts_with("Bearer ")
                })
        });
    }

    #[cfg(feature = "learn")]
    #[laravel::test(app = app)]
    async fn a_diagram_from_the_course_waits_for_the_learner(app: Application) {
        use laravel::http::client;
        use laravel_rust_gpio::Gpio;
        use serde_json::json;

        let _disk = laravel::storage::fake("local").unwrap();
        let _http = client::fake()
            .with(
                "learn.pi.meirdick.com/relay/pis/*/code",
                json!({ "code": "KTR-482", "expires_at_ms": 4_102_444_800_000u64 }),
            )
            .prevent_stray_requests();
        let diagram = json!({ "version": 1, "parts": [{ "id": "led1", "type": "wokwi-led" }], "connections": [] });
        crate::learn::take_message(
            &Gpio::mock(),
            json!({ "type": "diagram", "title": "Push the button", "url": "https://learn.pi.meirdick.com/lights-and-buttons/button-led/", "diagram": diagram }),
        )
        .await;

        // Offered, not shown yet, and the offer leaves the diagram out.
        app.get("/api/pi/diagram")
            .await
            .assert_json_path("source", serde_json::Value::Null);
        let status = app.get("/api/pi/learn").await;
        status.assert_json_path("offer.title", "Push the button");
        assert!(status.json()["offer"].get("diagram").is_none());

        app.post("/api/pi/learn/offer")
            .await
            .assert_status(200)
            .assert_json_path("offer", serde_json::Value::Null);
        app.get("/api/pi/diagram")
            .await
            .assert_json_path("source", "saved")
            .assert_json_path("diagram.parts.0.id", "led1");
        app.post("/api/pi/learn/offer").await.assert_status(404);
    }

    #[cfg(feature = "learn")]
    #[laravel::test(app = app)]
    async fn the_open_lesson_shows_on_the_board_and_refused_commands_say_why(app: Application) {
        use laravel_rust_gpio::Gpio;
        use serde_json::json;

        let _disk = laravel::storage::fake("local").unwrap();
        let gpio = Gpio::mock();
        let diagram = json!({ "version": 1, "parts": [{ "id": "status_led", "type": "wokwi-led" }], "connections": [] });
        crate::learn::take_message(
            &gpio,
            json!({ "type": "lesson", "title": "Your first blink", "url": "https://learn.pi.meirdick.com/get-started/first-blink/", "diagram": diagram }),
        )
        .await;
        app.get("/api/pi/diagram")
            .await
            .assert_json_path("lesson.title", "Your first blink")
            .assert_json_path("lesson.diagram.parts.0.id", "status_led")
            // The saved drawing is left alone.
            .assert_json_path("source", serde_json::Value::Null);

        // A lesson may not deploy, serve, or reach other command groups.
        for command in ["pi:deploy", "serve", "cache:clear"] {
            crate::learn::take_message(
                &gpio,
                json!({ "type": "run", "id": command, "command": command, "args": [] }),
            )
            .await;
        }
        crate::learn::take_message(
            &gpio,
            json!({ "type": "run", "id": "flag", "command": "blink", "args": ["--help"] }),
        )
        .await;
        let runs = crate::learn::recent_runs();
        for id in ["pi:deploy", "serve", "cache:clear", "flag"] {
            let run = runs
                .iter()
                .find(|r| r["id"] == id)
                .unwrap_or_else(|| panic!("no run {id}"));
            assert_eq!(run["status"], "refused", "{id}");
        }
    }
}
