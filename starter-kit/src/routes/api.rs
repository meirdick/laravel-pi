use laravel::prelude::*;

use crate::http::handlers::led;

pub fn routes(route: &mut Router) {
    route.get("/led", led::show);
    route.post("/led/toggle", led::toggle);
}
