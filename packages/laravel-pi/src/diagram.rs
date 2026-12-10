//! The wiring diagram on the Board page, in Wokwi's `diagram.json` format.
//!
//! An app can ship a `diagram.json` in its folder. A diagram saved from the
//! dashboard (an upload or the wiring editor) goes to `pi/diagram.json` on the
//! `local` disk and is shown instead, until it is reset. The browser draws the
//! diagram and checks the wiring; the server only stores it.

use laravel::prelude::*;
use laravel::storage;
use serde_json::{Value, json};

const SAVED: &str = "pi/diagram.json";
const APP_FILE: &str = "diagram.json";
const MAX_BYTES: usize = 512 * 1024;

/// The app's own `diagram.json`, if it has one.
fn app_diagram() -> Option<Value> {
    let bytes = std::fs::read(laravel::config().app.base_path.join(APP_FILE)).ok()?;
    serde_json::from_slice(&bytes)
        .inspect_err(|e| tracing::warn!("diagram.json is not valid JSON: {e}"))
        .ok()
}

/// The diagram saved from the dashboard, if there is one.
async fn saved_diagram() -> laravel::Result<Option<Value>> {
    let disk = storage::disk("local")?;
    if !disk.exists(SAVED).await? {
        return Ok(None);
    }
    Ok(serde_json::from_slice(&disk.get(SAVED).await?).ok())
}

/// The diagram to show: the saved one, else the app's, else `None`.
#[cfg(feature = "learn")]
pub(crate) async fn current() -> laravel::Result<Option<Value>> {
    Ok(match saved_diagram().await? {
        Some(saved) => Some(saved),
        None => app_diagram(),
    })
}

/// The shape check. The browser checks the parts and the wiring.
fn check(diagram: &Value) -> Result<(), &'static str> {
    let Some(object) = diagram.as_object() else {
        return Err("A diagram is a JSON object with \"parts\" and \"connections\".");
    };
    if !object.get("parts").is_some_and(Value::is_array) {
        return Err("The diagram has no \"parts\" list.");
    }
    if object.get("connections").is_some_and(|c| !c.is_array()) {
        return Err("\"connections\" must be a list.");
    }
    if diagram.to_string().len() > MAX_BYTES {
        return Err("The diagram is larger than 512 KB.");
    }
    Ok(())
}

/// `GET /api/pi/diagram`: `{ diagram, source, app, lesson }`. `diagram` is the one to
/// show: the saved one, else the app's. `source` is `saved`, `app`, or `null`.
/// `app` is the app's `diagram.json`, so the page can say when the two differ.
/// `lesson` is the course lesson open now, `{ title, url, diagram }`, or `null`.
pub async fn show() -> laravel::Result<Json<Value>> {
    let app = app_diagram();
    let (diagram, source) = match saved_diagram().await? {
        Some(saved) => (Some(saved), Some("saved")),
        None => (app.clone(), app.as_ref().map(|_| "app")),
    };
    #[cfg(feature = "learn")]
    let lesson = crate::learn::open_lesson();
    #[cfg(not(feature = "learn"))]
    let lesson: Option<Value> = None;
    Ok(Json(
        json!({ "diagram": diagram, "source": source, "app": app, "lesson": lesson }),
    ))
}

/// Saves `diagram` as the one to show, after the shape check. Answers 422 when it fails.
pub(crate) async fn save(diagram: &Value) -> laravel::Result<()> {
    if let Err(message) = check(diagram) {
        laravel::abort!(422, "{}", message);
    }
    let text =
        serde_json::to_string_pretty(diagram).map_err(|e| laravel::Error::msg(e.to_string()))?;
    storage::disk("local")?.put(SAVED, text).await?;
    Ok(())
}

/// `POST /api/pi/diagram`: save a diagram. The JSON body is the diagram.
pub async fn store(request: Request) -> laravel::Result<Json<Value>> {
    save(&request.json()?).await?;
    show().await
}

/// `DELETE /api/pi/diagram`: forget the saved diagram. Shows the app's `diagram.json` again.
pub async fn destroy() -> laravel::Result<Json<Value>> {
    let disk = storage::disk("local")?;
    if disk.exists(SAVED).await? {
        disk.delete(SAVED).await?;
    }
    show().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shape_check_names_the_problem() {
        assert!(check(&json!({ "version": 1, "parts": [], "connections": [] })).is_ok());
        assert!(check(&json!({ "parts": [] })).is_ok());
        assert_eq!(
            check(&json!([1, 2])),
            Err("A diagram is a JSON object with \"parts\" and \"connections\".")
        );
        assert_eq!(
            check(&json!({ "connections": [] })),
            Err("The diagram has no \"parts\" list.")
        );
        assert_eq!(
            check(&json!({ "parts": [], "connections": {} })),
            Err("\"connections\" must be a list.")
        );
        let big = "x".repeat(MAX_BYTES);
        assert_eq!(
            check(&json!({ "parts": [{ "id": big }] })),
            Err("The diagram is larger than 512 KB.")
        );
    }
}
