use laravel::Application;
use laravel::foundation::ApplicationBuilder;
use laravel_pi::PiServiceProvider;
use laravel_rust_gpio::GpioServiceProvider;

use crate::hardware;
use crate::routes;

laravel::db::migrations!(fn migrations = "database/migrations");

pub fn configure() -> ApplicationBuilder {
    Application::configure()
        .with_providers(|providers| {
            providers.add(GpioServiceProvider::wiring(hardware::wiring));
            providers.add(PiServiceProvider);
        })
        .with_migrations(migrations())
        .with_schema(laravel::db::schema!("database/schema"))
        .with_routing(|routing, _| {
            routing.web(routes::web::routes).health("/up");
        })
}

pub fn create() -> Application {
    configure().create()
}
