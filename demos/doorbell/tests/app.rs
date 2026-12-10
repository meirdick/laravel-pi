use laravel::testing::prelude::*;
use laravel_rust_gpio::Gpio;

#[laravel::test]
async fn the_doorbell_page_shows_the_porch_light(app: Application) {
    app.get("/")
        .await
        .assert_inertia()
        .component("Doorbell")
        .equals("state.porch_light", false)
        .equals("driver", "mock");
}

#[laravel::test]
async fn the_relays_start_off(app: Application) {
    let gpio = app.resolve::<Gpio>().await;
    // Active-low relays are off while their pin is HIGH.
    gpio.assert_high("porch_light");
    gpio.assert_high("relay_2");
}

#[laravel::test]
async fn the_porch_light_toggles_over_the_api(app: Application) {
    app.post("/api/porch-light/toggle")
        .await
        .assert_ok()
        .assert_json_path("on", true);

    let gpio = app.resolve::<Gpio>().await;
    gpio.assert_low("porch_light");
    gpio.assert_not_changed("chime");
}

#[laravel::test]
async fn a_ring_lights_the_porch_and_chimes(app: Application) {
    app.post("/api/doorbell/ring").await.assert_ok();

    let gpio = app.resolve::<Gpio>().await;
    gpio.wait_for_played("chime").await;
    gpio.wait_for_low("porch_light").await;
    gpio.assert_not_changed("status_led");
}

#[laravel::test]
async fn the_dashboard_draws_every_part(app: Application) {
    app.get("/api/pi/state")
        .await
        .assert_ok()
        .assert_json_count_at("wiring", 5)
        .assert_json_path("wiring.2.name", "porch_light")
        .assert_json_path("wiring.2.active_low", true);
}
