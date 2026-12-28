//! Persistent per-user COTS / vendor platform registry (`cots_platforms`).
//!
//! Each user starts with the built-in platforms (`step_parts`, `robocraze`,
//! `sharvi`) enabled and can toggle any platform ON/OFF, add custom vendor
//! storefronts (Shopify, WooCommerce, Auto-detect, or URL-only), test live
//! search/fetch capability, and remove custom platforms.

use crate::error::{ApiError, ApiResult};
use crate::util::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CotsPlatform {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub base_url: String,
    /// `step_parts` | `shopify` | `woocommerce` | `auto` | `url_only`
    pub adapter: String,
    pub currency: String,
    pub region: String,
    pub enabled: bool,
    pub builtin: bool,
    pub last_test_ok: Option<bool>,
    pub last_test_adapter: Option<String>,
    pub last_test_message: Option<String>,
    pub last_tested_at: Option<i64>,
}

const DEFAULTS: &[(&str, &str, &str, &str, &str, &str)] = &[
    (
        "step_parts",
        "step.parts (16,800+ STEP)",
        "https://api.step.parts",
        "step_parts",
        "USD",
        "GLOBAL",
    ),
    (
        "simready_central",
        "NVIDIA SimReady Central (Robotics & Factories)",
        "https://github.com/NVIDIA-Omniverse/simready-central",
        "simready",
        "USD",
        "GLOBAL",
    ),
    (
        "robocraze",
        "Robocraze",
        "https://robocraze.com",
        "shopify",
        "INR",
        "IN",
    ),
    (
        "sharvi",
        "Sharvi Electronics",
        "https://sharvielectronics.com",
        "woocommerce",
        "INR",
        "IN",
    ),
];

fn row_to_platform(r: &rusqlite::Row<'_>) -> rusqlite::Result<CotsPlatform> {
    let test_ok: Option<i64> = r.get(9)?;
    Ok(CotsPlatform {
        id: r.get(0)?,
        slug: r.get(1)?,
        name: r.get(2)?,
        base_url: r.get(3)?,
        adapter: r.get(4)?,
        currency: r.get(5)?,
        region: r.get(6)?,
        enabled: r.get::<_, i64>(7)? != 0,
        builtin: r.get::<_, i64>(8)? != 0,
        last_test_ok: test_ok.map(|v| v != 0),
        last_test_adapter: r.get(10)?,
        last_test_message: r.get(11)?,
        last_tested_at: r.get(12)?,
    })
}

/// Seed built-in defaults once for `user_id` (idempotent via `INSERT OR IGNORE`).
pub fn ensure_defaults(conn: &Connection, user_id: &str) -> ApiResult<()> {
    let now = now_ms();
    for (slug, name, base_url, adapter, currency, region) in DEFAULTS {
        let id = format!("cp_{}_{}", slug, new_id());
        conn.execute(
            "INSERT OR IGNORE INTO cots_platforms
             (id, user_id, slug, name, base_url, adapter, currency, region, enabled, builtin, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, 1, ?9, ?9)",
            params![id, user_id, slug, name, base_url, adapter, currency, region, now],
        )?;
    }
    Ok(())
}

pub fn list_for_user(conn: &Connection, user_id: &str) -> ApiResult<Vec<CotsPlatform>> {
    ensure_defaults(conn, user_id)?;
    let mut st = conn.prepare(
        "SELECT id, slug, name, base_url, adapter, currency, region, enabled, builtin,
                last_test_ok, last_test_adapter, last_test_message, last_tested_at
         FROM cots_platforms
         WHERE user_id = ?1
         ORDER BY builtin DESC, CASE slug WHEN 'step_parts' THEN 0 WHEN 'simready_central' THEN 1 WHEN 'robocraze' THEN 2 WHEN 'sharvi' THEN 3 ELSE 4 END, name ASC",
    )?;
    let rows = st.query_map([user_id], row_to_platform)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn get_for_user(conn: &Connection, user_id: &str, id: &str) -> ApiResult<Option<CotsPlatform>> {
    ensure_defaults(conn, user_id)?;
    conn.query_row(
        "SELECT id, slug, name, base_url, adapter, currency, region, enabled, builtin,
                last_test_ok, last_test_adapter, last_test_message, last_tested_at
         FROM cots_platforms
         WHERE user_id = ?1 AND (id = ?2 OR slug = ?2)",
        params![user_id, id],
        row_to_platform,
    )
    .optional()
    .map_err(Into::into)
}

pub fn create(
    conn: &Connection,
    user_id: &str,
    slug: &str,
    name: &str,
    base_url: &str,
    adapter: &str,
    currency: &str,
    region: &str,
    enabled: bool,
) -> ApiResult<CotsPlatform> {
    ensure_defaults(conn, user_id)?;
    let id = format!("cp_{}", new_id());
    let now = now_ms();
    let res = conn.execute(
        "INSERT INTO cots_platforms
         (id, user_id, slug, name, base_url, adapter, currency, region, enabled, builtin, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10, ?10)",
        params![id, user_id, slug, name, base_url, adapter, currency, region, if enabled { 1 } else { 0 }, now],
    );
    match res {
        Ok(_) => get_for_user(conn, user_id, &id)?
            .ok_or_else(|| ApiError::internal("created platform missing")),
        Err(rusqlite::Error::SqliteFailure(e, _))
            if e.code == rusqlite::ErrorCode::ConstraintViolation =>
        {
            Err(ApiError::conflict(format!(
                "a platform with slug '{slug}' already exists"
            )))
        }
        Err(e) => Err(e.into()),
    }
}

pub fn update(
    conn: &Connection,
    user_id: &str,
    id: &str,
    name: Option<&str>,
    base_url: Option<&str>,
    adapter: Option<&str>,
    currency: Option<&str>,
    region: Option<&str>,
    enabled: Option<bool>,
) -> ApiResult<CotsPlatform> {
    let existing = get_for_user(conn, user_id, id)?
        .ok_or_else(|| ApiError::not_found("platform"))?;
    let next_name = name.unwrap_or(&existing.name);
    // Keep built-in base_url/adapter immutable if not overridden cleanly (allow toggling enabled freely).
    let next_url = if existing.builtin {
        &existing.base_url
    } else {
        base_url.unwrap_or(&existing.base_url)
    };
    let next_adapter = if existing.builtin {
        &existing.adapter
    } else {
        adapter.unwrap_or(&existing.adapter)
    };
    let next_currency = currency.unwrap_or(&existing.currency);
    let next_region = region.unwrap_or(&existing.region);
    let next_enabled = enabled.unwrap_or(existing.enabled);
    let now = now_ms();
    conn.execute(
        "UPDATE cots_platforms
         SET name = ?1, base_url = ?2, adapter = ?3, currency = ?4, region = ?5, enabled = ?6, updated_at = ?7
         WHERE user_id = ?8 AND id = ?9",
        params![
            next_name,
            next_url,
            next_adapter,
            next_currency,
            next_region,
            if next_enabled { 1 } else { 0 },
            now,
            user_id,
            existing.id
        ],
    )?;
    get_for_user(conn, user_id, &existing.id)?
        .ok_or_else(|| ApiError::internal("updated platform missing"))
}

pub fn record_test_result(
    conn: &Connection,
    user_id: &str,
    id: &str,
    ok: bool,
    detected_adapter: &str,
    message: &str,
) -> ApiResult<Option<CotsPlatform>> {
    let Some(existing) = get_for_user(conn, user_id, id)? else {
        return Ok(None);
    };
    let now = now_ms();
    // If custom platform was set to `auto` and live test detected shopify/woocommerce, upgrade its adapter automatically!
    let next_adapter = if !existing.builtin
        && existing.adapter == "auto"
        && matches!(detected_adapter, "shopify" | "woocommerce")
    {
        detected_adapter
    } else {
        &existing.adapter
    };
    conn.execute(
        "UPDATE cots_platforms
         SET adapter = ?1, last_test_ok = ?2, last_test_adapter = ?3, last_test_message = ?4, last_tested_at = ?5, updated_at = ?5
         WHERE user_id = ?6 AND id = ?7",
        params![
            next_adapter,
            if ok { 1 } else { 0 },
            detected_adapter,
            message,
            now,
            user_id,
            existing.id
        ],
    )?;
    get_for_user(conn, user_id, &existing.id)
}

pub fn delete(conn: &Connection, user_id: &str, id: &str) -> ApiResult<()> {
    let existing = get_for_user(conn, user_id, id)?
        .ok_or_else(|| ApiError::not_found("platform"))?;
    if existing.builtin {
        return Err(ApiError::bad(
            "built-in platforms cannot be deleted; toggle them off instead",
        ));
    }
    conn.execute(
        "DELETE FROM cots_platforms WHERE user_id = ?1 AND id = ?2",
        params![user_id, existing.id],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Db;

    #[test]
    fn seeds_defaults_toggles_and_crud_custom_platforms() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn.lock().unwrap();
        let list = list_for_user(&conn, "u1").unwrap();
        assert_eq!(list.len(), 4);
        assert!(list.iter().all(|p| p.enabled && p.builtin));

        // Toggle robocraze off
        let toggled = update(&conn, "u1", "robocraze", None, None, None, None, None, Some(false)).unwrap();
        assert!(!toggled.enabled);

        // Built-in cannot be deleted
        assert!(delete(&conn, "u1", "robocraze").is_err());

        // Create custom platform and record auto-detected test result
        let created = create(
            &conn,
            "u1",
            "quartz",
            "Quartz Components",
            "https://quartzcomponents.com",
            "auto",
            "INR",
            "IN",
            true,
        )
        .unwrap();
        assert!(!created.builtin);
        assert_eq!(created.adapter, "auto");

        let tested = record_test_result(&conn, "u1", &created.id, true, "shopify", "Found 5 items").unwrap().unwrap();
        assert_eq!(tested.adapter, "shopify");
        assert_eq!(tested.last_test_ok, Some(true));

        delete(&conn, "u1", &created.id).unwrap();
        assert_eq!(list_for_user(&conn, "u1").unwrap().len(), 4);
    }
}
