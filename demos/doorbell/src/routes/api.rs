use laravel::prelude::*;

use crate::http::handlers::{doorbell, porch};

pub fn routes(route: &mut Router) {
    route.get("/doorbell", doorbell::status);
    route.post("/doorbell/ring", doorbell::ring);
    route.post("/porch-light/toggle", porch::toggle);
}
