//! Persistent document thumbnails (client viewport captures & server-rendered isometric fallbacks).

use crate::error::ApiResult;
use crate::util::now_ms;
use rusqlite::{params, Connection, OptionalExtension};

#[derive(Debug, Clone)]
pub struct DocThumbnail {
    pub document_id: String,
    pub branch_id: String,
    pub tab_id: String,
    pub seq: u64,
    pub source: String,
    pub content_type: String,
    pub data: Option<Vec<u8>>,
    pub updated_at: i64,
}

pub fn get(conn: &Connection, document_id: &str) -> ApiResult<Option<DocThumbnail>> {
    Ok(conn
        .query_row(
            "SELECT document_id, branch_id, tab_id, seq, source, content_type, data, updated_at
               FROM doc_thumbnails
              WHERE document_id = ?1",
            [document_id],
            |r| {
                Ok(DocThumbnail {
                    document_id: r.get(0)?,
                    branch_id: r.get(1)?,
                    tab_id: r.get(2)?,
                    seq: r.get::<_, i64>(3)? as u64,
                    source: r.get(4)?,
                    content_type: r.get(5)?,
                    data: r.get(6)?,
                    updated_at: r.get(7)?,
                })
            },
        )
        .optional()?)
}

pub struct PutThumbnail<'a> {
    pub document_id: &'a str,
    pub branch_id: &'a str,
    pub tab_id: &'a str,
    pub seq: u64,
    pub source: &'a str,
    pub content_type: &'a str,
    pub data: Option<&'a [u8]>,
}

pub fn put(conn: &Connection, rec: &PutThumbnail<'_>) -> ApiResult<i64> {
    let now = now_ms();
    conn.execute(
        "INSERT INTO doc_thumbnails (document_id, branch_id, tab_id, seq, source, content_type, data, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(document_id) DO UPDATE SET
            branch_id    = excluded.branch_id,
            tab_id       = excluded.tab_id,
            seq          = excluded.seq,
            source       = excluded.source,
            content_type = excluded.content_type,
            data         = excluded.data,
            updated_at   = excluded.updated_at",
        params![
            rec.document_id,
            rec.branch_id,
            rec.tab_id,
            rec.seq as i64,
            rec.source,
            rec.content_type,
            rec.data,
            now
        ],
    )?;
    Ok(now)
}

/// Extract distinct tab ids touched in the most recent `limit` ops on `branch_id`, newest first.
pub fn recent_edited_tabs(
    conn: &Connection,
    branch_id: &str,
    limit: i64,
) -> ApiResult<Vec<String>> {
    let mut st =
        conn.prepare("SELECT op FROM ops WHERE branch_id = ?1 ORDER BY seq DESC LIMIT ?2")?;
    let rows = st.query_map(params![branch_id, limit], |r| r.get::<_, String>(0))?;
    let mut out = Vec::new();
    for raw in rows {
        let s = raw?;
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&s) {
            extract_tab_ids(&v, &mut out);
        }
    }
    Ok(out)
}

fn extract_tab_ids(v: &serde_json::Value, out: &mut Vec<String>) {
    if let Some(tab) = v.get("tab").and_then(|t| t.as_str()) {
        if !tab.is_empty() && !out.iter().any(|x| x == tab) {
            out.push(tab.to_string());
        }
    }
    if let Some(id) = v
        .get("tab")
        .and_then(|t| t.get("id"))
        .and_then(|x| x.as_str())
    {
        if !id.is_empty() && !out.iter().any(|x| x == id) {
            out.push(id.to_string());
        }
    }
    if let Some(ops) = v.get("ops").and_then(|o| o.as_array()) {
        for sub in ops.iter().rev() {
            extract_tab_ids(sub, out);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Db;

    #[tokio::test]
    async fn stores_updates_and_reads_doc_thumbnails() {
        let db = Db::open_in_memory().unwrap();
        db.call(|c| {
            let now = now_ms();
            c.execute("INSERT INTO users (id, name, email, password_hash, created_at) VALUES ('u1','A','a@b','h',?1)", [now])?;
            c.execute("INSERT INTO orgs (id, name, created_at) VALUES ('o1','O',?1)", [now])?;
            c.execute("INSERT INTO projects (id, org_id, name, description, created_by, created_at) VALUES ('p1','o1','P','','u1',?1)", [now])?;
            c.execute("INSERT INTO documents (id, project_id, name, description, folder, created_by, created_at, updated_at) VALUES ('d1','p1','Untitled','','','u1',?1,?1)", [now])?;

            assert!(get(c, "d1")?.is_none());
            let png = b"\x89PNG\r\n\x1a\ntest";
            let ts = put(
                c,
                &PutThumbnail {
                    document_id: "d1",
                    branch_id: "b1",
                    tab_id: "ps1",
                    seq: 5,
                    source: "auto",
                    content_type: "image/png",
                    data: Some(png),
                },
            )?;
            assert!(ts > 0);

            let row = get(c, "d1")?.unwrap();
            assert_eq!(row.seq, 5);
            assert_eq!(row.tab_id, "ps1");
            assert_eq!(row.source, "auto");
            assert_eq!(row.data.as_deref(), Some(png.as_slice()));

            // Client capture overwrites seamlessly
            let webp = b"RIFFxxxxWEBPtest";
            put(
                c,
                &PutThumbnail {
                    document_id: "d1",
                    branch_id: "b1",
                    tab_id: "ps2",
                    seq: 7,
                    source: "client",
                    content_type: "image/webp",
                    data: Some(webp),
                },
            )?;
            let row2 = get(c, "d1")?.unwrap();
            assert_eq!(row2.seq, 7);
            assert_eq!(row2.source, "client");
            assert_eq!(row2.content_type, "image/webp");
            assert_eq!(row2.data.as_deref(), Some(webp.as_slice()));
            Ok(())
        })
        .await
        .unwrap();
    }
}
