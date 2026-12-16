//! Retention and dissolution windows.

use crate::model::{Millis, Review, ReviewScope, Settings};
use crate::{ensure, Result};

pub const DAY_MS: Millis = 86_400_000;
pub const DEFAULT_FINDING_RETENTION_DAYS: i64 = 30;
pub const DEFAULT_REVIEW_DISSOLVE_DAYS: i64 = 15;
/// JavaScript's maximum safe integer: keeps stored times readable by any JSON consumer.
const MAX_SAFE: i64 = 9_007_199_254_740_991;

pub fn deadline(at: Millis, days: i64) -> Result<Millis> {
    let result = days.checked_mul(DAY_MS).and_then(|span| at.checked_add(span));
    ensure!(
        days >= 1 && days <= MAX_SAFE && matches!(result, Some(r) if r.abs() <= 8_640_000_000_000_000),
        "Duration must be a positive whole number of days within the supported date range"
    );
    Ok(result.unwrap())
}

pub fn retention_ms(settings: &Settings) -> Millis {
    settings.finding_retention_days.unwrap_or(DEFAULT_FINDING_RETENTION_DAYS) * DAY_MS
}

pub fn dissolve_deadline(review: &Review) -> Millis {
    review
        .dissolve_at
        .unwrap_or(review.created_at + DEFAULT_REVIEW_DISSOLVE_DAYS * DAY_MS)
}

pub fn review_available(review: &Review, now: Millis) -> bool {
    review.dissolved_at.is_none() && review.expires_at > now && dissolve_deadline(review) > now
}

pub fn review_name(name: Option<&str>, focus: Option<&str>, scope: &ReviewScope) -> String {
    if let Some(name) = name.map(str::trim).filter(|n| !n.is_empty()) {
        return name.to_string();
    }
    if let Some(first) = focus
        .map(str::trim)
        .filter(|f| !f.is_empty())
        .and_then(|f| f.lines().next())
    {
        return first.chars().take(80).collect();
    }
    format!("Review · {}", scope.mode)
}
