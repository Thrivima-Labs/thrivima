//! Append-only audit log of security-relevant actions.

use crate::error::ApiResult;
use crate::store::json_col;
use crate::util::now_ms;
use rusqlite::{params_from_iter, Connection};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct AuditEntry {
    pub id: i64,
    pub org_id: Option<String>,
    pub actor_id: Option<String>,
    pub actor_name: Option<String>,
    pub action: String,
    pub target_type: String,
    pub target_id: Option<String>,
    pub ip: Option<String>,
    pub details: serde_json::Value,
    pub created_at: i64,
}

/// What happened, to what; written by handlers via [`record`].
pub struct Event<'a> {
    pub org_id: Option<&'a str>,
    pub actor_id: Option<&'a str>,
    pub action: &'a str,
    pub target_type: &'a str,
    pub target_id: Option<&'a str>,
    pub ip: &'a str,
    pub details: serde_json::Value,
}

pub fn record(c: &Connection, e: Event<'_>) -> ApiResult<i64> {
    c.execute(
        "INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, ip, details, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        rusqlite::params![
            e.org_id,
            e.actor_id,
            e.action,
            e.target_type,
            e.target_id,
            e.ip,
            e.details.to_string(),
            now_ms()
        ],
    )?;
    Ok(c.last_insert_rowid())
}

#[derive(Debug, Default, Clone)]
pub struct AuditFilter {
    pub action: Option<String>,
    pub actor_id: Option<String>,
    pub target_id: Option<String>,
    pub since: Option<i64>,
    pub until: Option<i64>,
    /// Exclusive id cursor (ids grow with time and are unique).
    pub before_id: Option<i64>,
    pub limit: i64,
}

/// Entries strictly scoped to `org_id` (never leaks personal `org_id IS NULL`
/// account events across organizations).
pub fn query(c: &Connection, org_id: &str, f: &AuditFilter) -> ApiResult<Vec<AuditEntry>> {
    let mut sql = String::from(
        "SELECT a.*, u.name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.org_id = ?1",
    );
    let mut args: Vec<rusqlite::types::Value> = vec![org_id.to_string().into()];
    let mut push = |cond: &str, v: rusqlite::types::Value, sql: &mut String| {
        args.push(v);
        sql.push_str(&format!(" AND {cond} ?{}", args.len()));
    };
    if let Some(a) = &f.action {
        push("a.action =", a.clone().into(), &mut sql);
    }
    if let Some(a) = &f.actor_id {
        push("a.actor_id =", a.clone().into(), &mut sql);
    }
    if let Some(t) = &f.target_id {
        push("a.target_id =", t.clone().into(), &mut sql);
    }
    if let Some(s) = f.since {
        push("a.created_at >=", s.into(), &mut sql);
    }
    if let Some(u) = f.until {
        push("a.created_at <", u.into(), &mut sql);
    }
    if let Some(b) = f.before_id {
        push("a.id <", b.into(), &mut sql);
    }
    sql.push_str(&format!(
        " ORDER BY a.id DESC LIMIT {}",
        f.limit.clamp(1, 50_000)
    ));
    let mut st = c.prepare(&sql)?;
    let rows = st.query_map(params_from_iter(args.iter()), |r| {
        Ok(AuditEntry {
            id: r.get("id")?,
            org_id: r.get("org_id")?,
            actor_id: r.get("actor_id")?,
            actor_name: r.get("actor_name")?,
            action: r.get("action")?,
            target_type: r.get("target_type")?,
            target_id: r.get("target_id")?,
            ip: r.get("ip")?,
            details: json_col(r.get("details")?).unwrap_or(serde_json::Value::Null),
            created_at: r.get("created_at")?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}
