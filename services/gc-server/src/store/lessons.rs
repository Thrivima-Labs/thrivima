//! Learn: per-account lesson progress (how far each lesson got).

use crate::error::ApiResult;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::BTreeMap;

/// Most lessons one account keeps progress for; the catalogue is far smaller.
pub const MAX_LESSONS: i64 = 500;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LessonProgress {
    /// Most steps ever ticked in one run.
    pub done: i64,
    pub total: i64,
    /// When the lesson was first finished.
    pub completed_at: Option<i64>,
    /// When the record last improved.
    pub updated_at: i64,
}

/// The record after a run ticked `done` of `total` steps: the best run is
/// kept, and so is the first completion. The same rule as the browser's
/// `merged()` in `apps/web/src/learn/progress.ts`, so local and server
/// progress agree.
pub fn merged(old: Option<&LessonProgress>, done: i64, total: i64, now: i64) -> LessonProgress {
    let total = total.max(0);
    let done = done.clamp(0, total);
    let best = old.map_or(done, |o| o.done.max(done)).min(total);
    let completed_at = old
        .and_then(|o| o.completed_at)
        .or_else(|| (done >= total && total > 0).then_some(now));
    let improved = old.is_none_or(|o| done > o.done);
    LessonProgress {
        done: best,
        total,
        completed_at,
        updated_at: if improved {
            now
        } else {
            old.map_or(now, |o| o.updated_at)
        },
    }
}

pub fn all(c: &Connection, user_id: &str) -> ApiResult<BTreeMap<String, LessonProgress>> {
    let mut st = c.prepare(
        "SELECT lesson_id, done, total, completed_at, updated_at FROM lesson_progress WHERE user_id = ?1",
    )?;
    let rows = st.query_map([user_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            LessonProgress {
                done: r.get(1)?,
                total: r.get(2)?,
                completed_at: r.get(3)?,
                updated_at: r.get(4)?,
            },
        ))
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn one(c: &Connection, user_id: &str, lesson_id: &str) -> ApiResult<Option<LessonProgress>> {
    Ok(c
        .query_row(
            "SELECT done, total, completed_at, updated_at FROM lesson_progress WHERE user_id = ?1 AND lesson_id = ?2",
            params![user_id, lesson_id],
            |r| {
                Ok(LessonProgress {
                    done: r.get(0)?,
                    total: r.get(1)?,
                    completed_at: r.get(2)?,
                    updated_at: r.get(3)?,
                })
            },
        )
        .optional()?)
}

/// Merge a run into the stored record. `Ok(None)` when the account already
/// holds [`MAX_LESSONS`] other lessons.
pub fn record(
    c: &Connection,
    user_id: &str,
    lesson_id: &str,
    done: i64,
    total: i64,
    now: i64,
) -> ApiResult<Option<LessonProgress>> {
    let old = one(c, user_id, lesson_id)?;
    if old.is_none() {
        let n: i64 = c.query_row(
            "SELECT COUNT(*) FROM lesson_progress WHERE user_id = ?1",
            [user_id],
            |r| r.get(0),
        )?;
        if n >= MAX_LESSONS {
            return Ok(None);
        }
    }
    let next = merged(old.as_ref(), done, total, now);
    if old.as_ref() != Some(&next) {
        c.execute(
            "INSERT INTO lesson_progress (user_id, lesson_id, done, total, completed_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(user_id, lesson_id) DO UPDATE SET done = excluded.done, total = excluded.total,
               completed_at = excluded.completed_at, updated_at = excluded.updated_at",
            params![
                user_id,
                lesson_id,
                next.done,
                next.total,
                next.completed_at,
                next.updated_at
            ],
        )?;
    }
    Ok(Some(next))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_best_run_and_the_first_completion() {
        let a = merged(None, 2, 5, 100);
        assert_eq!((a.done, a.completed_at, a.updated_at), (2, None, 100));
        // A shorter run later changes nothing.
        let b = merged(Some(&a), 1, 5, 200);
        assert_eq!(b, a);
        let c = merged(Some(&b), 5, 5, 300);
        assert_eq!((c.done, c.completed_at, c.updated_at), (5, Some(300), 300));
        // Finishing again keeps the first completion.
        let d = merged(Some(&c), 5, 5, 400);
        assert_eq!((d.completed_at, d.updated_at), (Some(300), 300));
        // Out-of-range counts are clamped.
        let e = merged(None, 9, 3, 1);
        assert_eq!((e.done, e.total, e.completed_at), (3, 3, Some(1)));
        assert_eq!(merged(None, -1, -2, 1).done, 0);
    }
}
