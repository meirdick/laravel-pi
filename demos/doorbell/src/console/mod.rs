use laravel::console::{Console, command};
use laravel::container::Inject;
use laravel::time::ToSpan;
use laravel_rust_gpio::Gpio;

/// Blink the status LED.
#[command("blink")]
async fn blink(
    /// How many times.
    #[arg(default_value_t = 3)]
    times: u32,
    console: &mut Console,
    gpio: Inject<Gpio>,
) -> laravel::Result<()> {
    console.info(format!("Blinking status_led {times} times."));
    gpio.led("status_led").blink(times, 250.milliseconds()).await?;
    Ok(())
}

/// Ring the doorbell, as if a visitor pressed it.
#[command("ring")]
async fn ring(console: &mut Console, gpio: Inject<Gpio>) -> laravel::Result<()> {
    gpio.simulate_press("doorbell")?;
    console.success("Ding dong.");
    Ok(())
}
