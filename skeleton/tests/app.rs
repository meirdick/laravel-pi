use laravel::testing::prelude::*;

#[laravel::test]
async fn home_redirects_to_the_dashboard(app: Application) {
    app.get("/").await.assert_redirect_to("/pi");
}

#[laravel::test]
async fn the_dashboard_state_answers(app: Application) {
    app.get("/pi").await.assert_ok();
    app.get("/api/pi/state")
        .await
        .assert_ok()
        .assert_json_count_at("wiring", 0);
}
