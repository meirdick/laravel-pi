use laravel::testing::prelude::*;
use laravel_rust_gpio::{Gpio, Sensor, Wiring};

#[laravel::test]
async fn the_welcome_page_shows_the_led(app: Application) {
    app.get("/")
        .await
        .assert_inertia()
        .component("Welcome")
        .equals("led_on", false)
        .equals("driver", "mock");
}

#[laravel::test]
async fn the_welcome_page_opens_without_the_led(app: Application) {
    // Lessons rename and remove parts; the page must still open.
    let gpio = app.resolve::<Gpio>().await;
    let mut wiring = Wiring::new();
    wiring.button("button", 27);
    gpio.wire(&wiring).unwrap();
    gpio.set_up();

    app.get("/")
        .await
        .assert_inertia()
        .component("Welcome")
        .equals("led_on", false);
}

#[laravel::test]
async fn the_led_toggles_over_the_api(app: Application) {
    app.post("/api/led/toggle")
        .await
        .assert_ok()
        .assert_json_path("on", true);

    let gpio = app.resolve::<Gpio>().await;
    gpio.assert_high("status_led");
    app.get("/api/led").await.assert_json_path("on", true);
}

#[laravel::test]
async fn a_button_press_toggles_the_led(app: Application) {
    let gpio = app.resolve::<Gpio>().await;
    gpio.assert_low("status_led");

    gpio.simulate_press("button").unwrap();
    gpio.wait_for_high("status_led").await;
}

#[laravel::test]
async fn the_dashboard_knows_the_wiring(app: Application) {
    app.get("/pi").await.assert_ok();
    app.get("/api/pi/state")
        .await
        .assert_ok()
        .assert_json_path("telemetry.driver", "mock")
        .assert_json_path("wiring.0.name", "status_led")
        .assert_json_path("wiring.1.kind", "button");
}

#[laravel::test]
async fn the_dashboard_names_the_machine(app: Application) {
    app.get("/pi").await.assert_ok().assert_see(r#""host":"#);
    app.get("/").await.assert_inertia().component("Welcome").has("host");
}

#[laravel::test]
async fn the_dashboard_runs_device_actions(app: Application) {
    // The starter's parts, plus a servo, a display, and a sensor.
    let gpio = app.resolve::<Gpio>().await;
    let mut wiring = Wiring::new();
    app::hardware::wiring(&mut wiring);
    wiring.servo("arm", 12);
    wiring.display("screen", 0x3c);
    wiring.temperature("room", Sensor::Bme280 { address: 0x76 });
    gpio.wire(&wiring).unwrap();
    gpio.set_up();

    app.get("/api/pi/state")
        .await
        .assert_ok()
        .assert_json_count_at("devices", 3)
        .assert_json_path("devices.0.name", "arm")
        .assert_json_path("devices.0.kind", "servo")
        .assert_json_path("devices.0.card.controls.0.type", "slider");

    app.post("/api/pi/devices/arm/set")
        .json(json!({ "angle": 90 }))
        .await
        .assert_ok()
        .assert_json_path("state.angle", 90.0);
    gpio.assert_device_state("arm", "angle", 90);
    app.get("/api/pi/devices/arm")
        .await
        .assert_ok()
        .assert_json_path("device.state.angle", 90.0);

    app.post("/api/pi/devices/screen/set")
        .json(json!({ "text": "Hello" }))
        .await
        .assert_ok();
    // An empty body is `{}`.
    app.post("/api/pi/devices/screen/clear")
        .await
        .assert_ok()
        .assert_json_path("state.text", "");

    // `null` frees a simulated value again.
    app.post("/api/pi/devices/room/simulate")
        .json(json!({ "temperature": 99 }))
        .await
        .assert_json_path("state.temperature", 99);
    let freed = app
        .post("/api/pi/devices/room/simulate")
        .json(json!({ "temperature": null }))
        .await
        .assert_ok()
        .json();
    assert_ne!(freed["state"]["temperature"], json!(99));

    app.post("/api/pi/devices/arm/set")
        .json(json!({ "angle": 500 }))
        .await
        .assert_unprocessable();
    app.post("/api/pi/devices/arm/spin").await.assert_unprocessable();
    app.get("/api/pi/devices/garage").await.assert_not_found();
    app.post("/api/pi/devices/garage/set").await.assert_not_found();
}
