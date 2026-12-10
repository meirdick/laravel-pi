use laravel::testing::prelude::*;
use laravel_pi::PiConfig;

const CODE: &str = "123456";

fn locked_app() -> Application {
    app::testing::configure().with_env("PI_ACCESS_CODE", CODE).create()
}

/// The cookie a browser sends after pairing: plain, in the raw header.
fn paired_cookie() -> String {
    let pi = PiConfig {
        host: String::new(),
        dir: String::new(),
        target: String::new(),
        access_code: CODE.to_owned(),
        trusted_hosts: Vec::new(),
        dashboard: true,
        wifi_setup: false,
        wifi_setup_ssid: String::new(),
        wifi_interface: String::new(),
    };
    format!("laravel_pi_access={}", pi.access_token())
}

#[laravel::test(app = locked_app)]
async fn pages_need_the_code(app: Application) {
    app.get("/pi").await.assert_redirect_to("/pi/pair?next=/pi");
    app.get("/api/pi/state").await.assert_unauthorized();
    app.post("/api/pi/pair")
        .json(json!({ "code": "000000" }))
        .await
        .assert_unauthorized();
}

#[laravel::test(app = locked_app)]
async fn a_paired_browser_opens_the_dashboard(app: Application) {
    app.post("/api/pi/pair")
        .json(json!({ "code": CODE }))
        .await
        .assert_ok()
        .assert_header_contains("set-cookie", "SameSite=Lax");

    // The dashboard must see the pairing, or it shows the code page again.
    app.get("/pi")
        .header("cookie", paired_cookie())
        .await
        .assert_ok()
        .assert_see(r#""paired":true"#);
    app.get("/").header("cookie", paired_cookie()).await.assert_ok();
    app.get("/api/pi/state")
        .header("cookie", paired_cookie())
        .await
        .assert_ok();
}
