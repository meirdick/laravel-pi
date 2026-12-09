//! The access code: with `PI_ACCESS_CODE` set, every page and API call needs it.
//!
//! Browsers enter it once at `/pi/pair` and keep a cookie (a hash of the
//! code, not the code). Scripts send `Authorization: Bearer <code>`.

use laravel::config::Section;
use laravel::cookie::{Cookie, SameSite};
use laravel::http::{Next, middleware};
use laravel::prelude::*;
use serde_json::json;

use crate::config::PiConfig;

/// The cookie that proves a browser entered the code.
pub const COOKIE: &str = "laravel_pi_access";

impl PiConfig {
    /// `true` when an access code is set.
    pub fn locked(&self) -> bool {
        !self.access_code.trim().is_empty()
    }

    /// `true` when `code` is the access code.
    pub fn accepts_code(&self, code: &str) -> bool {
        self.locked() && same(code.trim().as_bytes(), self.access_code.trim().as_bytes())
    }

    /// The cookie value for a paired browser.
    pub fn access_token(&self) -> String {
        use sha2::{Digest, Sha256};
        Sha256::digest(format!("laravel-pi-access:{}", self.access_code.trim()))
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    /// `true` when `token` came from [`PiConfig::access_token`].
    pub fn accepts_token(&self, token: &str) -> bool {
        self.locked() && same(token.as_bytes(), self.access_token().as_bytes())
    }

    /// `true` when the request carries the code or a paired cookie.
    pub fn allows(&self, request: &Request) -> bool {
        if !self.locked() {
            return true;
        }
        let bearer = request
            .header("authorization")
            .and_then(|value| value.strip_prefix("Bearer "))
            .is_some_and(|code| self.accepts_code(code));
        bearer
            || request
                .cookie(COOKIE)
                .is_some_and(|token| self.accepts_token(&token))
    }
}

/// Set by [`require_access_code`] on each request: `true` when the request
/// carries the code or a paired cookie. Read it in a web handler, where the
/// cookie itself is gone: the web group drops cookies it cannot decrypt.
#[derive(Debug, Clone, Copy)]
pub struct Paired(pub bool);

/// Compare without an early exit, so timing does not show how much matched.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// Paths that work without the code.
fn is_open(path: &str) -> bool {
    matches!(
        path,
        "/pi/pair" | "/api/pi/pair" | "/up" | "/favicon.ico" | "/robots.txt"
    ) || path.starts_with("/build/")
        || path.starts_with("/vendor/pi/")
        // A phone on the setup hotspot has no code yet.
        || (crate::setup::hotspot_on() && matches!(path, "/setup/wifi" | "/api/pi/wifi"))
}

/// The lock. [`crate::PiServiceProvider`] adds it to every request.
#[middleware]
pub async fn require_access_code(
    pi: Section<PiConfig>,
    mut request: Request,
    next: Next,
) -> laravel::Result<Response> {
    let paired = pi.locked() && pi.allows(&request);
    request.extensions_mut().insert(Paired(paired));
    if is_open(request.path()) || !pi.locked() || paired {
        return Ok(next.run(request).await);
    }
    if request.path().starts_with("/api/") {
        laravel::abort!(
            401,
            "Enter the access code at /pi/pair, or send Authorization: Bearer <code>."
        );
    }
    let next_path: String = url_escape(request.path());
    Ok(Redirect::to(format!("/pi/pair?next={next_path}")).into_response())
}

fn url_escape(path: &str) -> String {
    path.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[laravel::input]
#[validate(anyone)]
pub struct Pair {
    #[validate(required, max_length(64))]
    pub code: String,
}

/// `POST /api/pi/pair`: check the code and remember this browser.
pub async fn pair(pi: Section<PiConfig>, Valid(input): Valid<Pair>) -> laravel::Result<Response> {
    if !pi.locked() {
        return Ok(Json(json!({ "paired": true })).into_response());
    }
    if !pi.accepts_code(&input.code) {
        laravel::abort!(401, "That access code is wrong.");
    }
    let cookie = Cookie::new(COOKIE, pi.access_token())
        .forever()
        .same_site(SameSite::Lax);
    Ok(Json(json!({ "paired": true }))
        .with_cookie(cookie)
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_paths_and_escaping() {
        assert!(is_open("/pi/pair"));
        assert!(is_open("/vendor/pi/app.js"));
        assert!(!is_open("/pi"));
        assert!(!is_open("/api/pi/state"));
        assert_eq!(url_escape("/pi/board?x=1"), "/pi/board%3Fx%3D1");
    }
}
