//! Persistent history of structural analysis (FEA) study runs per document, branch and tab.

use crate::error::{ApiError, ApiResult};
use crate::util::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use serde_json::Value;

/// Maximum runs retained per (document, branch, tab) to keep storage bounded.
const MAX_RUNS_PER_TAB: i64 = 100;

#[derive(Debug, Clone)]
pub struct NewFeaRun {
    pub document_id: String,
    pub branch_id: String,
    pub tab_id: String,
    pub seq: u64,
    pub user_id: Option<String>,
    pub label: Option<String>,
    pub source: String,
    pub field_hash: Option<String>,
    pub part_id: Option<String>,
    pub part_name: Option<String>,
    pub material_key: Option<String>,
    pub material_name: Option<String>,
    pub print_up: Option<String>,
    pub infill: Option<f64>,
    pub target_sf: f64,
    pub min_sf: f64,
    pub max_vm_mpa: f64,
    pub max_defl_mm: f64,
    pub governed_by: String,
    pub verdict: String,
    pub critical_height_mm: Option<f64>,
    pub weak_spot: Option<[f64; 3]>,
    pub fixture_count: i64,
    pub load_count: i64,
    pub setup_json: String,
    pub result_json: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FeaRunSummary {
    pub id: String,
    pub document_id: String,
    pub branch_id: String,
    pub tab_id: String,
    pub seq: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub part_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub part_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub material_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub material_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub print_up: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub infill: Option<f64>,
    pub target_sf: f64,
    pub min_sf: f64,
    pub max_vm_mpa: f64,
    pub max_defl_mm: f64,
    pub governed_by: String,
    pub verdict: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub critical_height_mm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weak_spot_mm: Option<[f64; 3]>,
    pub fixture_count: i64,
    pub load_count: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FeaRunDetail {
    #[serde(flatten)]
    pub summary: FeaRunSummary,
    pub setup: Value,
    pub result: Value,
}

fn summary_from_row(r: &Row) -> rusqlite::Result<FeaRunSummary> {
    let weak_str: Option<String> = r.get("weak_spot_json")?;
    let weak_spot_mm = weak_str
        .as_deref()
        .and_then(|s| serde_json::from_str::<[f64; 3]>(s).ok());
    Ok(FeaRunSummary {
        id: r.get("id")?,
        document_id: r.get("document_id")?,
        branch_id: r.get("branch_id")?,
        tab_id: r.get("tab_id")?,
        seq: r.get::<_, i64>("seq")? as u64,
        user_id: r.get("user_id")?,
        user_name: r.get("user_name")?,
        label: r.get("label")?,
        source: r.get("source")?,
        field_hash: r.get("field_hash")?,
        part_id: r.get("part_id")?,
        part_name: r.get("part_name")?,
        material_key: r.get("material_key")?,
        material_name: r.get("material_name")?,
        print_up: r.get("print_up")?,
        infill: r.get("infill")?,
        target_sf: r.get("target_sf")?,
        min_sf: r.get("min_sf")?,
        max_vm_mpa: r.get("max_vm_mpa")?,
        max_defl_mm: r.get("max_defl_mm")?,
        governed_by: r.get("governed_by")?,
        verdict: r.get("verdict")?,
        critical_height_mm: r.get("critical_height_mm")?,
        weak_spot_mm,
        fixture_count: r.get("fixture_count")?,
        load_count: r.get("load_count")?,
        created_at: r.get("created_at")?,
    })
}

/// Record a solved FEA study. If the latest run on the same (document, branch, tab)
/// matches the exact same revision (`seq`), setup JSON and `field_hash`, returns its
/// existing id instead of creating a duplicate entry.
pub fn record(conn: &Connection, run: &NewFeaRun) -> ApiResult<String> {
    if let Some((prev_id, prev_seq, prev_hash, prev_setup)) = conn
        .query_row(
            "SELECT id, seq, field_hash, setup_json
               FROM fea_runs
              WHERE document_id = ?1 AND branch_id = ?2 AND tab_id = ?3
              ORDER BY created_at DESC, rowid DESC
              LIMIT 1",
            params![run.document_id, run.branch_id, run.tab_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)? as u64,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?
    {
        if prev_seq == run.seq
            && prev_hash == run.field_hash
            && prev_setup == run.setup_json
            && run.label.is_none()
        {
            return Ok(prev_id);
        }
    }

    let id = format!("fea_{}", new_id());
    let now = now_ms();
    let weak_spot_json = run
        .weak_spot
        .map(|p| serde_json::to_string(&p).unwrap_or_default());
    conn.execute(
        "INSERT INTO fea_runs (
            id, document_id, branch_id, tab_id, seq, user_id, label, source, field_hash,
            part_id, part_name, material_key, material_name, print_up, infill,
            target_sf, min_sf, max_vm_mpa, max_defl_mm, governed_by, verdict,
            critical_height_mm, weak_spot_json, fixture_count, load_count,
            setup_json, result_json, created_at
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9,
            ?10, ?11, ?12, ?13, ?14, ?15,
            ?16, ?17, ?18, ?19, ?20, ?21,
            ?22, ?23, ?24, ?25,
            ?26, ?27, ?28
        )",
        params![
            id,
            run.document_id,
            run.branch_id,
            run.tab_id,
            run.seq as i64,
            run.user_id,
            run.label,
            run.source,
            run.field_hash,
            run.part_id,
            run.part_name,
            run.material_key,
            run.material_name,
            run.print_up,
            run.infill,
            run.target_sf,
            run.min_sf,
            run.max_vm_mpa,
            run.max_defl_mm,
            run.governed_by,
            run.verdict,
            run.critical_height_mm,
            weak_spot_json,
            run.fixture_count,
            run.load_count,
            run.setup_json,
            run.result_json,
            now,
        ],
    )?;

    // Auto-prune older entries beyond MAX_RUNS_PER_TAB for this tab.
    conn.execute(
        "DELETE FROM fea_runs
          WHERE document_id = ?1 AND branch_id = ?2 AND tab_id = ?3
            AND id NOT IN (
                SELECT id FROM fea_runs
                 WHERE document_id = ?1 AND branch_id = ?2 AND tab_id = ?3
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT ?4
            )",
        params![run.document_id, run.branch_id, run.tab_id, MAX_RUNS_PER_TAB],
    )?;

    Ok(id)
}

/// List recorded FEA runs for a document branch (optionally filtered to one tab), newest first.
pub fn list(
    conn: &Connection,
    document_id: &str,
    branch_id: &str,
    tab_id: Option<&str>,
    limit: i64,
) -> ApiResult<Vec<FeaRunSummary>> {
    let lim = limit.clamp(1, MAX_RUNS_PER_TAB);
    let mut out = Vec::new();
    if let Some(tab) = tab_id {
        let mut st = conn.prepare(
            "SELECT f.*, u.name AS user_name
               FROM fea_runs f
               LEFT JOIN users u ON u.id = f.user_id
              WHERE f.document_id = ?1 AND f.branch_id = ?2 AND f.tab_id = ?3
              ORDER BY f.created_at DESC, f.rowid DESC
              LIMIT ?4",
        )?;
        let rows = st.query_map(params![document_id, branch_id, tab, lim], summary_from_row)?;
        for r in rows {
            out.push(r?);
        }
    } else {
        let mut st = conn.prepare(
            "SELECT f.*, u.name AS user_name
               FROM fea_runs f
               LEFT JOIN users u ON u.id = f.user_id
              WHERE f.document_id = ?1 AND f.branch_id = ?2
              ORDER BY f.created_at DESC, f.rowid DESC
              LIMIT ?3",
        )?;
        let rows = st.query_map(params![document_id, branch_id, lim], summary_from_row)?;
        for r in rows {
            out.push(r?);
        }
    }
    Ok(out)
}

/// Fetch one recorded FEA run with its full setup and result JSON.
pub fn get(
    conn: &Connection,
    document_id: &str,
    branch_id: &str,
    run_id: &str,
) -> ApiResult<FeaRunDetail> {
    conn.query_row(
        "SELECT f.*, u.name AS user_name
           FROM fea_runs f
           LEFT JOIN users u ON u.id = f.user_id
          WHERE f.id = ?1 AND f.document_id = ?2 AND f.branch_id = ?3",
        params![run_id, document_id, branch_id],
        |r| {
            let summary = summary_from_row(r)?;
            let setup_s: String = r.get("setup_json")?;
            let result_s: String = r.get("result_json")?;
            let setup = serde_json::from_str(&setup_s).unwrap_or(Value::Object(Default::default()));
            let result =
                serde_json::from_str(&result_s).unwrap_or(Value::Object(Default::default()));
            Ok(FeaRunDetail {
                summary,
                setup,
                result,
            })
        },
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("FEA study run not found"))
}

/// Update the custom label of a recorded FEA run (blank/None clears it).
pub fn rename(
    conn: &Connection,
    document_id: &str,
    branch_id: &str,
    run_id: &str,
    label: Option<&str>,
) -> ApiResult<FeaRunSummary> {
    let cleaned = label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(120).collect::<String>());
    let changed = conn.execute(
        "UPDATE fea_runs SET label = ?1 WHERE id = ?2 AND document_id = ?3 AND branch_id = ?4",
        params![cleaned, run_id, document_id, branch_id],
    )?;
    if changed == 0 {
        return Err(ApiError::not_found("FEA study run not found"));
    }
    Ok(get(conn, document_id, branch_id, run_id)?.summary)
}

/// Delete a recorded FEA run.
pub fn delete(
    conn: &Connection,
    document_id: &str,
    branch_id: &str,
    run_id: &str,
) -> ApiResult<()> {
    let changed = conn.execute(
        "DELETE FROM fea_runs WHERE id = ?1 AND document_id = ?2 AND branch_id = ?3",
        params![run_id, document_id, branch_id],
    )?;
    if changed == 0 {
        return Err(ApiError::not_found("FEA study run not found"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Db;

    fn seed_doc(conn: &Connection) -> (String, String) {
        let now = now_ms();
        conn.execute(
            "INSERT INTO users (id, name, email, password_hash, created_at) VALUES ('u1', 'Ada', 'a@test.com', 'h', ?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO orgs (id, name, created_at) VALUES ('o1', 'Org', ?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO projects (id, org_id, name, description, created_by, created_at) VALUES ('p1', 'o1', 'Proj', '', 'u1', ?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO documents (id, project_id, name, description, folder, created_by, created_at, updated_at) VALUES ('d1', 'p1', 'Mount', '', '', 'u1', ?1, ?1)",
            params![now],
        )
        .unwrap();
        ("d1".into(), "b1".into())
    }

    fn sample_run(doc_id: &str, branch_id: &str, seq: u64, sf: f64, hash: &str) -> NewFeaRun {
        NewFeaRun {
            document_id: doc_id.into(),
            branch_id: branch_id.into(),
            tab_id: "tab1".into(),
            seq,
            user_id: Some("u1".into()),
            label: None,
            source: "panel".into(),
            field_hash: Some(hash.into()),
            part_id: Some("body1".into()),
            part_name: Some("Mirror Stem Arm".into()),
            material_key: Some("petg".into()),
            material_name: Some("PETG".into()),
            print_up: Some("+y".into()),
            infill: Some(0.4),
            target_sf: 2.0,
            min_sf: sf,
            max_vm_mpa: 10.2,
            max_defl_mm: 0.3,
            governed_by: "filament".into(),
            verdict: "Safe".into(),
            critical_height_mm: Some(2.2),
            weak_spot: Some([86.2, -12.6, -19.6]),
            fixture_count: 1,
            load_count: 4,
            setup_json: r#"{"study":{"material":"petg"}}"#.into(),
            result_json: r#"{"verdict":"Safe","min_safety_factor":{"value":3.43}}"#.into(),
        }
    }

    #[tokio::test]
    async fn records_deduplicates_renames_and_deletes_runs() {
        let db = Db::open_in_memory().unwrap();
        db.call(|c| {
            let (doc_id, br) = seed_doc(c);
            let r1 = sample_run(&doc_id, &br, 10, 3.0, "h1");
            let id1 = record(c, &r1)?;
            // Identical seq + hash + setup deduplicates cleanly
            let id1_dup = record(c, &r1)?;
            assert_eq!(id1, id1_dup);

            // Model changed (seq 12) -> records new entry
            let r2 = sample_run(&doc_id, &br, 12, 3.43, "h2");
            let id2 = record(c, &r2)?;
            assert_ne!(id1, id2);

            let items = list(c, &doc_id, &br, Some("tab1"), 20)?;
            assert_eq!(items.len(), 2);
            assert_eq!(items[0].id, id2);
            assert_eq!(items[0].min_sf, 3.43);
            assert_eq!(items[0].part_name.as_deref(), Some("Mirror Stem Arm"));
            assert_eq!(items[0].user_name.as_deref(), Some("Ada"));

            let renamed = rename(c, &doc_id, &br, &id2, Some("Sculpted I-beam PETG"))?;
            assert_eq!(renamed.label.as_deref(), Some("Sculpted I-beam PETG"));

            let detail = get(c, &doc_id, &br, &id2)?;
            assert_eq!(detail.summary.seq, 12);
            assert_eq!(detail.result["verdict"], "Safe");

            delete(c, &doc_id, &br, &id1)?;
            assert_eq!(list(c, &doc_id, &br, Some("tab1"), 20)?.len(), 1);
            Ok(())
        })
        .await
        .unwrap();
    }
}
