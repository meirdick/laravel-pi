use std::time::Duration;

use laravel::broadcast;
use laravel::testing::prelude::*;

fn reverb_app() -> Application {
    app::testing::configure()
        .with_envs([
            ("REVERB_APP_ID", "laravel-pi"),
            ("REVERB_APP_KEY", "key"),
            ("REVERB_APP_SECRET", "secret"),
        ])
        .create()
}

#[laravel::test(app = reverb_app)]
async fn pin_changes_go_straight_to_reverb_on_the_private_gpio_channel(app: Application) {
    let broadcasts = broadcast::fake();

    app.post("/api/pi/pins/17/toggle").await.assert_ok();

    // The server forwards pin events on a background task.
    let mut relayed = Vec::new();
    for _ in 0..100 {
        relayed = broadcasts
            .broadcast_named("gpio.pin.changed")
            .into_iter()
            .filter(|record| record.connection == "reverb")
            .collect();
        if !relayed.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(relayed.len(), 1, "one pin change, one message to Reverb");
    assert_eq!(relayed[0].channels, ["private-gpio"]);
    assert!(!relayed[0].queued, "a pin change must not become a queue job");
    assert_eq!(relayed[0].payload["pin"], 17);
    assert_eq!(relayed[0].payload["name"], "status_led");
}
