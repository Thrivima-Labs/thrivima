//! Two-step verification state: TOTP secrets (sealed by the caller),
//! recovery-code hashes and the per-org requirement.

use crate::error::ApiResult;
use crate::util::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

#[derive(Debug, Clone, Default)]
pub struct TotpRow {
    pub secret_sealed: Option<String>,
    pub enabled_at: Option<i64>,
    pub last_step: Option<i64>,
    pub pending_secret_sealed: Option<String>,
    pub pending_created_at: Option<i64>,
}

impl TotpRow {
    pub fn enabled(&self) -> bool {
        self.enabled_at.is_some() && self.secret_sealed.is_some()
    }
}

pub fn totp(c: &Connection, user_id: &str) -> ApiResult<Option<TotpRow>> {
    Ok(c.query_row(
        "SELECT secret_sealed, enabled_at, last_step, pending_secret_sealed, pending_created_at
         FROM user_totp WHERE user_id = ?1",
        [user_id],
        |r| {
            Ok(TotpRow {
                secret_sealed: r.get(0)?,
                enabled_at: r.get(1)?,
                last_step: r.get(2)?,
                pending_secret_sealed: r.get(3)?,
                pending_created_at: r.get(4)?,
            })
        },
    )
    .optional()?)
}

pub fn totp_enabled(c: &Connection, user_id: &str) -> ApiResult<bool> {
    Ok(totp(c, user_id)?.is_some_and(|t| t.enabled()))
}

/// Start (or restart) an enrollment. An active secret stays in force until
/// the new one is confirmed, so replacing a phone never leaves a gap.
pub fn begin_enrollment(c: &Connection, user_id: &str, sealed: &str) -> ApiResult<()> {
    let now = now_ms();
    c.execute(
        "INSERT INTO user_totp (user_id, pending_secret_sealed, pending_created_at, created_at)
         VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(user_id) DO UPDATE SET pending_secret_sealed = excluded.pending_secret_sealed,
             pending_created_at = excluded.pending_created_at",
        params![user_id, sealed, now],
    )?;
    Ok(())
}

/// Make the pending secret the active one, with `step` as its first used step.
pub fn confirm_enrollment(c: &Connection, user_id: &str, step: i64) -> ApiResult<bool> {
    Ok(c.execute(
        "UPDATE user_totp SET secret_sealed = pending_secret_sealed, enabled_at = ?2, last_step = ?3,
             pending_secret_sealed = NULL, pending_created_at = NULL
         WHERE user_id = ?1 AND pending_secret_sealed IS NOT NULL",
        params![user_id, now_ms(), step],
    )? == 1)
}

/// Atomically confirm pending enrollment and replace recovery codes inside a single
/// `BEGIN IMMEDIATE` transaction so 2FA is never left enabled with zero recovery codes.
pub fn confirm_enrollment_with_recovery(
    c: &mut Connection,
    user_id: &str,
    step: i64,
    hashes: &[String],
) -> ApiResult<bool> {
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !confirm_enrollment(&tx, user_id, step)? {
        return Ok(false);
    }
    replace_recovery_codes_in(&tx, user_id, hashes)?;
    tx.commit()?;
    Ok(true)
}

/// Record `step` as used. `false` when it (or a later one) already was: the
/// one UPDATE is the replay check, so two requests with the same code
/// cannot both pass.
pub fn use_step(c: &Connection, user_id: &str, step: i64) -> ApiResult<bool> {
    Ok(c.execute(
        "UPDATE user_totp SET last_step = ?2
         WHERE user_id = ?1 AND enabled_at IS NOT NULL AND (last_step IS NULL OR last_step < ?2)",
        params![user_id, step],
    )? == 1)
}

/// Turn two-step verification off inside an existing transaction.
pub fn disable_in(c: &Connection, user_id: &str) -> ApiResult<bool> {
    let n = c.execute("DELETE FROM user_totp WHERE user_id = ?1", [user_id])?;
    c.execute(
        "DELETE FROM user_recovery_codes WHERE user_id = ?1",
        [user_id],
    )?;
    Ok(n > 0)
}

/// Turn two-step verification off: the secret and every recovery code go atomically.
pub fn disable(c: &mut Connection, user_id: &str) -> ApiResult<bool> {
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let removed = disable_in(&tx, user_id)?;
    tx.commit()?;
    Ok(removed)
}

/// Replace the account's recovery codes inside an existing transaction.
pub fn replace_recovery_codes_in(
    c: &Connection,
    user_id: &str,
    hashes: &[String],
) -> ApiResult<()> {
    c.execute(
        "DELETE FROM user_recovery_codes WHERE user_id = ?1",
        [user_id],
    )?;
    let now = now_ms();
    let mut st = c.prepare(
        "INSERT INTO user_recovery_codes (id, user_id, code_hash, created_at) VALUES (?1, ?2, ?3, ?4)",
    )?;
    for h in hashes {
        st.execute(params![new_id(), user_id, h, now])?;
    }
    Ok(())
}

/// Replace the account's recovery codes atomically.
pub fn replace_recovery_codes(
    c: &mut Connection,
    user_id: &str,
    hashes: &[String],
) -> ApiResult<()> {
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    replace_recovery_codes_in(&tx, user_id, hashes)?;
    tx.commit()?;
    Ok(())
}

/// Spend a recovery code. `true` exactly once per code.
pub fn consume_recovery_code(c: &Connection, user_id: &str, hash: &str) -> ApiResult<bool> {
    Ok(c.execute(
        "UPDATE user_recovery_codes SET used_at = ?3
         WHERE id = (SELECT id FROM user_recovery_codes
                     WHERE user_id = ?1 AND code_hash = ?2 AND used_at IS NULL LIMIT 1)",
        params![user_id, hash, now_ms()],
    )? == 1)
}

pub fn recovery_codes_left(c: &Connection, user_id: &str) -> ApiResult<i64> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM user_recovery_codes WHERE user_id = ?1 AND used_at IS NULL",
        [user_id],
        |r| r.get(0),
    )?)
}

/// The name of an organization the user belongs to that requires two-step
/// verification for password sign-in, if any.
pub fn required_by(c: &Connection, user_id: &str) -> ApiResult<Option<String>> {
    Ok(c.query_row(
        "SELECT o.name FROM orgs o JOIN org_members m ON m.org_id = o.id
         WHERE m.user_id = ?1 AND m.consented = 1 AND o.require_totp = 1 ORDER BY o.created_at LIMIT 1",
        [user_id],
        |r| r.get(0),
    )
    .optional()?)
}

pub fn org_requires(c: &Connection, org_id: &str) -> ApiResult<bool> {
    Ok(c.query_row(
        "SELECT require_totp FROM orgs WHERE id = ?1",
        [org_id],
        |r| r.get::<_, i64>(0),
    )
    .optional()?
    .unwrap_or(0)
        == 1)
}

pub fn set_org_requires(c: &Connection, org_id: &str, on: bool) -> ApiResult<()> {
    c.execute(
        "UPDATE orgs SET require_totp = ?2 WHERE id = ?1",
        params![org_id, i64::from(on)],
    )?;
    Ok(())
}

/// Members of an org without two-step verification (who will be asked to
/// set it up at their next password sign-in), and how many sign in only
/// with SSO (no password, so never asked).
pub fn org_coverage(c: &Connection, org_id: &str) -> ApiResult<(i64, i64, i64)> {
    Ok(c.query_row(
        "SELECT COUNT(*),
                SUM(CASE WHEN t.enabled_at IS NOT NULL THEN 1 ELSE 0 END),
                SUM(CASE WHEN u.password_hash = '!' THEN 1 ELSE 0 END)
         FROM org_members m JOIN users u ON u.id = m.user_id
         LEFT JOIN user_totp t ON t.user_id = m.user_id
         WHERE m.org_id = ?1",
        [org_id],
        |r| {
            Ok((
                r.get(0)?,
                r.get::<_, Option<i64>>(1)?.unwrap_or(0),
                r.get::<_, Option<i64>>(2)?.unwrap_or(0),
            ))
        },
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{orgs, users, Db};

    #[tokio::test]
    async fn enrollment_replay_and_recovery_codes() {
        let db = Db::open_in_memory().unwrap();
        db.call(|c| {
            let u = users::create(c, "Ada", "ada@example.com", "x")?;
            assert!(!totp_enabled(c, &u.id)?);
            begin_enrollment(c, &u.id, "sealed-1")?;
            // Started is not on.
            assert!(!totp_enabled(c, &u.id)?);
            assert!(!use_step(c, &u.id, 5)?);
            assert!(confirm_enrollment(c, &u.id, 10)?);
            assert!(totp_enabled(c, &u.id)?);
            // A second confirmation has nothing pending.
            assert!(!confirm_enrollment(c, &u.id, 11)?);
            // Steps only move forward.
            assert!(!use_step(c, &u.id, 10)?);
            assert!(!use_step(c, &u.id, 9)?);
            assert!(use_step(c, &u.id, 11)?);
            // Re-enrolling keeps the old secret active until confirmed.
            begin_enrollment(c, &u.id, "sealed-2")?;
            let row = totp(c, &u.id)?.unwrap();
            assert_eq!(row.secret_sealed.as_deref(), Some("sealed-1"));
            assert_eq!(row.pending_secret_sealed.as_deref(), Some("sealed-2"));
            assert!(confirm_enrollment(c, &u.id, 12)?);
            assert_eq!(
                totp(c, &u.id)?.unwrap().secret_sealed.as_deref(),
                Some("sealed-2")
            );

            let hashes: Vec<String> = (0..10).map(|i| format!("h{i}")).collect();
            replace_recovery_codes(c, &u.id, &hashes)?;
            assert_eq!(recovery_codes_left(c, &u.id)?, 10);
            assert!(consume_recovery_code(c, &u.id, "h3")?);
            assert!(!consume_recovery_code(c, &u.id, "h3")?, "single use");
            assert!(!consume_recovery_code(c, &u.id, "nope")?);
            assert_eq!(recovery_codes_left(c, &u.id)?, 9);
            // Another account cannot spend them.
            let b = users::create(c, "Bob", "bob@example.com", "x")?;
            assert!(!consume_recovery_code(c, &b.id, "h4")?);
            // New codes replace the old ones.
            replace_recovery_codes(c, &u.id, &["n1".to_string()])?;
            assert!(!consume_recovery_code(c, &u.id, "h4")?);
            assert_eq!(recovery_codes_left(c, &u.id)?, 1);

            assert!(disable(c, &u.id)?);
            assert!(!totp_enabled(c, &u.id)?);
            assert_eq!(recovery_codes_left(c, &u.id)?, 0);

            let o = orgs::create(c, "Acme", &u.id)?;
            assert_eq!(required_by(c, &u.id)?, None);
            set_org_requires(c, &o.id, true)?;
            assert!(org_requires(c, &o.id)?);
            assert_eq!(required_by(c, &u.id)?.as_deref(), Some("Acme"));
            assert_eq!(required_by(c, &b.id)?, None);
            assert_eq!(org_coverage(c, &o.id)?, (1, 0, 0));
            Ok(())
        })
        .await
        .unwrap();
    }
}
