use laravel::foundation::ApplicationBuilder;
use laravel::{Application, inertia};
use laravel_pi::PiServiceProvider;
use laravel_rust_gpio::GpioServiceProvider;

use crate::hardware;
use crate::http::middleware::HandleInertiaRequests;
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
            routing
                .web(routes::web::routes)
                .api(routes::api::routes)
                .health("/up");
        })
        .with_middleware(|middleware, _| {
            middleware.web(|web| {
                web.append(inertia::middleware(HandleInertiaRequests));
            });
        })
}

pub fn create() -> Application {
    configure().create()
}
