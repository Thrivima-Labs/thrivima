//! Autodesk Inventor (`.ipt` / `.iam`) and Fusion 360 (`.f3d` / `.f3z`) conversion API.
//!
//! Invokes `tools/autodesk_convert.py` safely with strict extension validation,
//! size limits, execution timeout, and automatic temporary directory cleanup.

use super::{blobs::sanitize_file_name, load_doc, require};
use crate::auth::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::store::blobs;
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path as FsPath, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

const MAX_AUTODESK_BYTES: usize = 100 * 1024 * 1024;
const CONVERT_TIMEOUT: Duration = Duration::from_secs(60);

/// A node in the extracted Autodesk product structure.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutodeskProductNode {
    pub name: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedded_format: Option<String>,
}

/// Result of converting an Autodesk `.f3d`, `.f3z`, `.ipt`, or `.iam` file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutodeskConversion {
    pub format: String,
    pub source_file: String,
    pub output_format: Option<String>,
    pub output_filename: Option<String>,
    #[serde(skip)]
    pub output_bytes: Option<Vec<u8>>,
    pub part_count: usize,
    pub triangle_count: usize,
    pub product_tree: Vec<AutodeskProductNode>,
    pub metadata: Value,
    pub warnings: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct RawConvertJson {
    #[serde(default)]
    format: String,
    #[serde(default)]
    source_file: String,
    #[serde(default)]
    output_format: Option<String>,
    #[serde(default)]
    output_file: Option<String>,
    #[serde(default)]
    part_count: usize,
    #[serde(default)]
    triangle_count: usize,
    #[serde(default)]
    product_tree: Vec<AutodeskProductNode>,
    #[serde(default)]
    metadata: Value,
    #[serde(default)]
    warnings: Vec<String>,
}

fn find_autodesk_converter() -> (String, PathBuf) {
    let python = std::env::var("GC_AUTODESK_PYTHON")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "python3".to_string());
    let script = std::env::var("GC_AUTODESK_CONVERTER")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let installed = PathBuf::from("/usr/local/bin/autodesk_convert.py");
            if installed.exists() {
                installed
            } else {
                PathBuf::from("tools/autodesk_convert.py")
            }
        });
    (python, script)
}

fn validate_autodesk_filename(filename: &str) -> Result<String, String> {
    let clean = sanitize_file_name(filename)
        .ok_or_else(|| format!("invalid Autodesk filename `{filename}`"))?;
    let ext = clean
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "f3d" | "f3z" | "ipt" | "iam") {
        return Err(format!(
            "`{clean}` is not a Fusion 360 (.f3d, .f3z) or Inventor (.ipt, .iam) file"
        ));
    }
    Ok(clean)
}

struct TempWorkDir {
    path: PathBuf,
}

impl TempWorkDir {
    fn new() -> Result<Self, String> {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let id = SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let path = std::env::temp_dir().join(format!("gc_autodesk_{pid}_{id}"));
        std::fs::create_dir_all(&path)
            .map_err(|e| format!("failed to create Autodesk scratch dir: {e}"))?;
        Ok(Self { path })
    }
}

impl Drop for TempWorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn read_conversion_outputs(
    out_dir: &FsPath,
    stem: &str,
) -> Result<AutodeskConversion, String> {
    let result_raw = std::fs::read(out_dir.join("result.json"))
        .map_err(|e| format!("Autodesk converter did not write result.json: {e}"))?;
    let parsed: RawConvertJson = serde_json::from_slice(&result_raw)
        .map_err(|e| format!("invalid result.json from Autodesk converter: {e}"))?;

    let (output_bytes, output_filename) = if let Some(rel) = parsed.output_file.as_deref() {
        let safe_rel = FsPath::new(rel)
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| format!("invalid output_file `{rel}`"))?;
        let data = std::fs::read(out_dir.join(safe_rel))
            .map_err(|e| format!("failed to read converted geometry `{safe_rel}`: {e}"))?;
        let ext = parsed.output_format.as_deref().unwrap_or("stl");
        (Some(data), Some(format!("{stem}.{ext}")))
    } else {
        (None, None)
    };

    Ok(AutodeskConversion {
        format: parsed.format,
        source_file: parsed.source_file,
        output_format: parsed.output_format,
        output_filename,
        output_bytes,
        part_count: parsed.part_count,
        triangle_count: parsed.triangle_count,
        product_tree: parsed.product_tree,
        metadata: parsed.metadata,
        warnings: parsed.warnings,
    })
}

/// Synchronously convert Autodesk `.f3d`/`.f3z`/`.ipt`/`.iam` bytes via `tools/autodesk_convert.py`.
///
/// Enforces size limit, wall-clock timeout, and guaranteed temporary directory cleanup.
pub fn convert_autodesk_bytes(
    filename: &str,
    bytes: &[u8],
) -> Result<AutodeskConversion, String> {
    if bytes.is_empty() {
        return Err("Autodesk file is empty".into());
    }
    if bytes.len() > MAX_AUTODESK_BYTES {
        return Err(format!(
            "Autodesk file exceeds {} MiB limit",
            MAX_AUTODESK_BYTES / (1024 * 1024)
        ));
    }
    let clean = validate_autodesk_filename(filename)?;
    let stem = clean
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(&clean)
        .to_string();

    let work = TempWorkDir::new()?;
    let input_path = work.path.join(&clean);
    let out_dir = work.path.join("out");
    std::fs::write(&input_path, bytes)
        .map_err(|e| format!("failed to stage Autodesk input: {e}"))?;

    let (python, script) = find_autodesk_converter();
    let mut child = std::process::Command::new(&python)
        .arg(&script)
        .arg(&input_path)
        .arg(&out_dir)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to launch Autodesk converter ({python}): {e}"))?;

    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if start.elapsed() >= CONVERT_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!(
                        "Autodesk conversion timed out after {}s",
                        CONVERT_TIMEOUT.as_secs()
                    ));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                return Err(format!("Autodesk converter wait failed: {e}"));
            }
        }
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("failed to collect Autodesk converter output: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Autodesk conversion failed: {}", stderr.trim()));
    }

    read_conversion_outputs(&out_dir, &stem)
}

/// Async wrapper invoking `tools/autodesk_convert.py` via `tokio::process::Command` with timeout.
pub async fn convert_autodesk_bytes_async(
    filename: &str,
    bytes: &[u8],
) -> Result<AutodeskConversion, String> {
    if bytes.is_empty() {
        return Err("Autodesk file is empty".into());
    }
    if bytes.len() > MAX_AUTODESK_BYTES {
        return Err(format!(
            "Autodesk file exceeds {} MiB limit",
            MAX_AUTODESK_BYTES / (1024 * 1024)
        ));
    }
    let clean = validate_autodesk_filename(filename)?;
    let stem = clean
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(&clean)
        .to_string();

    let work = TempWorkDir::new()?;
    let input_path = work.path.join(&clean);
    let out_dir = work.path.join("out");
    tokio::fs::write(&input_path, bytes)
        .await
        .map_err(|e| format!("failed to stage Autodesk input: {e}"))?;

    let (python, script) = find_autodesk_converter();
    let output = tokio::time::timeout(
        CONVERT_TIMEOUT,
        tokio::process::Command::new(&python)
            .arg(&script)
            .arg(&input_path)
            .arg(&out_dir)
            .output(),
    )
    .await
    .map_err(|_| {
        format!(
            "Autodesk conversion timed out after {}s",
            CONVERT_TIMEOUT.as_secs()
        )
    })?
    .map_err(|e| format!("failed to launch Autodesk converter ({python}): {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Autodesk conversion failed: {}", stderr.trim()));
    }

    read_conversion_outputs(&out_dir, &stem)
}

/// Request body for `POST /api/documents/{id}/autodesk/convert`.
#[derive(Debug, Deserialize)]
pub struct ConvertAutodeskReq {
    /// Hash of an already-uploaded blob in the document (preferred).
    #[serde(default)]
    pub blob_hash: Option<String>,
    /// File name (required with `content_base64`; optional override with `blob_hash`).
    #[serde(default)]
    pub filename: Option<String>,
    /// Inline base64-encoded file bytes (alternative to `blob_hash`).
    #[serde(default)]
    pub content_base64: Option<String>,
}

/// `POST /api/documents/{id}/autodesk/convert`: convert a Fusion 360 (`.f3d`/`.f3z`)
/// or Inventor (`.ipt`/`.iam`) file, store any extracted STEP/STL in the document's
/// blob store, and return the product tree + converted blob metadata.
pub async fn convert_autodesk(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Json(req): Json<ConvertAutodeskReq>,
) -> ApiResult<Json<Value>> {
    let (_info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_edit(),
        "editor role required to convert Autodesk files",
    )?;

    let (filename, raw_bytes): (String, Vec<u8>) = if let Some(hash) = req.blob_hash.clone() {
        let did = id.clone();
        let h = hash.clone();
        let (blob_info, data) = st
            .db
            .call(move |c| {
                let info = blobs::info(c, &did, &h)?;
                let data = blobs::bytes(c, &did, &h)?;
                Ok::<_, ApiError>((info, data))
            })
            .await?;
        let data = data.ok_or_else(|| ApiError::not_found(format!("blob `{hash}`")))?;
        let name = req
            .filename
            .clone()
            .or_else(|| blob_info.map(|b| b.name))
            .ok_or_else(|| ApiError::bad("filename is required for Autodesk conversion"))?;
        (name, data)
    } else if let Some(b64) = req.content_base64.as_deref() {
        let name = req
            .filename
            .clone()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| ApiError::bad("filename is required with content_base64"))?;
        let data = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| ApiError::bad(format!("invalid base64 payload: {e}")))?;
        (name, data)
    } else {
        return Err(ApiError::bad(
            "provide either `blob_hash` or `content_base64` + `filename`",
        ));
    };

    let conv = convert_autodesk_bytes_async(&filename, &raw_bytes)
        .await
        .map_err(ApiError::bad)?;

    let mut converted_blob = Value::Null;
    if let (Some(out_bytes), Some(out_name)) = (&conv.output_bytes, &conv.output_filename) {
        let (did, uid, n, data) = (
            id.clone(),
            ctx.uid().to_string(),
            out_name.clone(),
            out_bytes.clone(),
        );
        let (blob, _added) = st
            .db
            .call(move |c| blobs::put(c, &did, &n, &data, &uid))
            .await?;
        converted_blob = json!({
            "hash": blob.hash,
            "name": blob.name,
            "size": blob.size,
            "mime": blob.mime,
            "format": conv.output_format,
        });
    }

    Ok(Json(json!({
        "ok": true,
        "format": conv.format,
        "source_file": conv.source_file,
        "output_format": conv.output_format,
        "converted_blob": converted_blob,
        "part_count": conv.part_count,
        "triangle_count": conv.triangle_count,
        "product_tree": conv.product_tree,
        "metadata": conv.metadata,
        "warnings": conv.warnings,
    })))
}
