//! Electronics in the mechanical design (docs/electronics.md): board import,
//! the enclosure generator, apertures, clearance checks and panel export, one
//! endpoint with an `action`, like `/dfm`.
//!
//! `POST /documents/{id}/branches/{b}/electronics`
//!
//! - `boards`: the boards of the assembly, with whether the files they were
//!   imported from have moved on.
//! - `import_board`, `generate_enclosure`: build the ops, check them (apply
//!   them to a copy of the document and rebuild the Component they create),
//!   and save them as one undoable change, unless `dry_run` is true. A change
//!   that does not rebuild is refused and nothing is saved.
//! - `list_apertures`, `check`, `export_panel`: read-only.
//!
//! The geometry is `gc-electronics` (pure Rust); this file is the document
//! plumbing: reading the head, the stored files, the kernel's rebuild.

use super::vc::branch;
use super::{audit, load_doc, require, Body};
use crate::auth::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::geometry::GeometryError;
use crate::session::Edit;
use crate::store::blobs;
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use gc_core::{Document, Op, TabKind};
use gc_electronics::board::{Board, BoardError, Sidecar};
use gc_electronics::checks::{self, Limits};
use gc_electronics::dxf;
use gc_electronics::enclosure::{self, EnclosurePlan, BASE_BODY, LID_BODY};
use gc_electronics::import::{self, BoardRecord, FileRef, Mount, StoredFile, BOARDS};
use gc_electronics::panel;
use gc_electronics::params::EnclosureParams;
use gc_features::regen::Sources;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
pub struct FileIn {
    pub hash: String,
}

#[derive(Debug, Deserialize)]
pub struct Req {
    pub action: String,
    #[serde(default)]
    pub dry_run: bool,
    /// A board's id (from `boards`); the only board when absent.
    #[serde(default)]
    pub board: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub step: Option<FileIn>,
    #[serde(default)]
    pub kicad_pcb: Option<FileIn>,
    #[serde(default)]
    pub outline: Option<FileIn>,
    /// The sidecar, inline, or as a stored file.
    #[serde(default)]
    pub sidecar: Option<Value>,
    #[serde(default)]
    pub sidecar_file: Option<FileIn>,
    #[serde(default)]
    pub mount: Option<Mount>,
    /// Enclosure parameters; those not given keep their default, or the stored enclosure's.
    #[serde(default)]
    pub params: Option<Value>,
    #[serde(default)]
    pub limits: Option<Limits>,
    #[serde(default)]
    pub panel: Option<String>,
    #[serde(default)]
    pub labels: Option<bool>,
    /// The document version the import is made at, to record.
    #[serde(default)]
    pub version: Option<String>,
}

fn geo_err(e: GeometryError) -> ApiError {
    match e {
        GeometryError::NoTab(t) => ApiError::not_found(format!("tab `{t}`")),
        GeometryError::Failed(m) => ApiError::bad(m),
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn board_err(e: BoardError) -> ApiError {
    ApiError::bad(e.to_string())
}

/// The assembly tab and its `boards` records.
fn assembly_of(doc: &Document) -> (Option<String>, Vec<BoardRecord>) {
    let mut asm = None;
    let mut recs = Vec::new();
    for t in doc.ordered_tabs() {
        if let TabKind::Assembly(d) = &t.kind {
            if asm.is_none() {
                asm = Some(t.id.clone());
            }
            if let Some(c) = d.collections.get(BOARDS) {
                recs.extend(
                    c.values()
                        .filter_map(|v| serde_json::from_value::<BoardRecord>(v.clone()).ok()),
                );
            }
        }
    }
    (asm, recs)
}

fn context(doc: &Document, doc_id: &str) -> import::Context {
    let (asm, recs) = assembly_of(doc);
    let has_instances = doc.tabs.values().any(|t| matches!(&t.kind, TabKind::Assembly(d) if d.collections.get("instances").is_some_and(|m| !m.is_empty())));
    import::Context {
        document_id: doc_id.into(),
        assembly_tab: asm,
        existing_tabs: doc.tabs.keys().cloned().collect(),
        existing_boards: recs.into_iter().map(|r| r.id).collect(),
        last_tab_order: doc.ordered_tabs().last().map(|t| t.order.clone()),
        assembly_has_instances: has_instances,
        now: now(),
    }
}

fn pick_board(recs: &[BoardRecord], want: Option<&str>) -> ApiResult<BoardRecord> {
    match want {
        Some(id) => recs
            .iter()
            .find(|r| r.id == id || r.name == id)
            .cloned()
            .ok_or_else(|| {
                ApiError::bad(format!(
                    "board `{id}`: this document has {}",
                    if recs.is_empty() {
                        "no boards: import one first (import_board)".to_string()
                    } else {
                        format!(
                            "the boards {}",
                            recs.iter()
                                .map(|r| format!("`{}`", r.id))
                                .collect::<Vec<_>>()
                                .join(", ")
                        )
                    }
                ))
            }),
        None => match recs {
            [one] => Ok(one.clone()),
            [] => Err(ApiError::bad(
                "this document has no boards: import one first (import_board)",
            )),
            many => Err(ApiError::bad(format!(
                "this document has several boards ({}): say which one with `board`",
                many.iter()
                    .map(|r| format!("`{}`", r.id))
                    .collect::<Vec<_>>()
                    .join(", ")
            ))),
        },
    }
}

async fn blob(st: &AppState, doc: &str, f: &FileIn) -> ApiResult<(blobs::BlobInfo, Vec<u8>)> {
    let (d, h) = (doc.to_string(), f.hash.clone());
    st.db
        .call(move |c| {
            let info = blobs::info(c, &d, &h)?.ok_or_else(|| {
                ApiError::bad(format!("no file {h} in this document: upload it first"))
            })?;
            let bytes = blobs::bytes(c, &d, &h)?
                .ok_or_else(|| ApiError::bad(format!("no file {h} in this document")))?;
            Ok((info, bytes))
        })
        .await
}

fn merge_params(base: &EnclosureParams, over: Option<&Value>) -> ApiResult<EnclosureParams> {
    let mut v = serde_json::to_value(base).map_err(ApiError::internal)?;
    if let Some(Value::Object(o)) = over {
        let m = v.as_object_mut().expect("object");
        for (k, x) in o {
            m.insert(k.clone(), x.clone());
        }
    } else if over.is_some_and(|x| !x.is_null()) {
        return Err(ApiError::bad("params must be an object"));
    }
    serde_json::from_value(v).map_err(|e| ApiError::bad(format!("params: {e}")))
}

fn stored_params(rec: &BoardRecord) -> EnclosureParams {
    rec.enclosure
        .as_ref()
        .and_then(|e| e.get("params"))
        .and_then(|p| serde_json::from_value(p.clone()).ok())
        .unwrap_or_default()
}

/// Rebuild `tab` of `doc` and report what failed, and each body.
async fn rebuild(st: &AppState, doc: &Document, tab: &str) -> ApiResult<Value> {
    let names: std::collections::HashMap<String, String> = match doc.tabs.get(tab).map(|t| &t.kind)
    {
        Some(TabKind::PartStudio(ps)) => ps
            .features
            .iter()
            .map(|(k, f)| (k.clone(), f.name.clone()))
            .collect(),
        _ => return Err(ApiError::bad(format!("tab `{tab}` is not a Component"))),
    };
    st.geometry
        .with_part_studio(
            doc,
            tab,
            None,
            Sources::new(),
            Box::new(move |rg| {
                let errors: Vec<Value> = rg.status.iter().filter(|(_, s)| s.status == "error").map(|(k, s)| json!({ "feature": names.get(k).cloned().unwrap_or_else(|| k.clone()), "id": k, "message": s.message })).collect();
                let warnings: Vec<Value> = rg.status.iter().filter(|(_, s)| s.status == "warning").map(|(k, s)| json!({ "feature": names.get(k).cloned().unwrap_or_else(|| k.clone()), "message": s.message })).collect();
                let bodies: Vec<Value> = rg
                    .bodies
                    .iter()
                    .map(|b| {
                        let bb = b.shape.bounding_box().ok().flatten();
                        json!({
                            "id": b.id,
                            "name": b.name,
                            "volume_mm3": b.shape.volume().ok(),
                            "bbox": bb.map(|x| json!({ "min": x.min, "max": x.max })),
                        })
                    })
                    .collect();
                Ok(json!({ "errors": errors, "warnings": warnings, "bodies": bodies }))
            }),
        )
        .await
        .map_err(geo_err)
}

fn refuse_if_broken(r: &Value, what: &str) -> ApiResult<()> {
    let errors = r["errors"].as_array().cloned().unwrap_or_default();
    if errors.is_empty() {
        return Ok(());
    }
    let list: Vec<String> = errors
        .iter()
        .map(|e| {
            format!(
                "{}: {}",
                e["feature"].as_str().unwrap_or("?"),
                e["message"].as_str().unwrap_or("failed")
            )
        })
        .collect();
    Err(ApiError::bad(format!(
        "{what} does not rebuild ({}). Nothing was saved.",
        list.join("; ")
    )))
}

fn apply_all(doc: &mut Document, ops: &[Op]) -> ApiResult<()> {
    for (i, op) in ops.iter().enumerate() {
        gc_core::apply(doc, op)
            .map_err(|e| ApiError::bad(format!("the change is not valid (op {i}): {e}")))?;
    }
    Ok(())
}

pub async fn electronics(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<Req>,
) -> ApiResult<Json<Value>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    let (_, doc) = st.hub.head(&id, &br.id).await?;
    let (_, recs) = assembly_of(&doc);

    let save = |ops: Vec<Op>, label: String| {
        let (st, id, brid, uid) = (st.clone(), id.clone(), br.id.clone(), ctx.uid().to_string());
        async move {
            let applied = st
                .hub
                .edit(
                    &id,
                    &brid,
                    0,
                    &uid,
                    access,
                    None,
                    Edit::Op {
                        op: Op::Batch { ops },
                        summary: crate::vcs::summary::clean_label(Some(&label)),
                        bypass_protection: false,
                        expect_seq: None,
                        base: None,
                        op_id: None,
                    },
                )
                .await?;
            Ok::<_, ApiError>(applied.seq)
        }
    };

    match req.action.as_str() {
        "boards" => {
            let stored: Vec<StoredFile> = {
                let d = id.clone();
                st.db.call(move |c| blobs::list(c, &d)).await?.into_iter().map(|f| StoredFile { hash: f.hash, name: f.name, created_at: f.created_at }).collect()
            };
            let boards: Vec<Value> = recs
                .iter()
                .map(|r| {
                    let status = import::source_status(r, &stored);
                    let moved = status.iter().any(|s| s.state != "current" && s.state != "inline");
                    json!({
                        "id": r.id, "name": r.name, "source": r.source, "tab": r.tab,
                        "instances": r.bodies.iter().map(|x| x.instance.clone()).collect::<Vec<_>>(),
                        "size_mm": { "width": r.board.bbox().1[0] - r.board.bbox().0[0], "height": r.board.bbox().1[1] - r.board.bbox().0[1], "thickness": r.board.thickness },
                        "connectors": r.board.connectors.len(), "mounting_holes": r.board.holes.len(), "components": r.board.components.len(),
                        "pinned": r.pinned, "imported_at": r.imported_at, "source_moved": moved, "source_status": status,
                        "enclosure": r.enclosure,
                    })
                })
                .collect();
            Ok(Json(json!({ "ok": true, "boards": boards })))
        }

        "import_board" | "import_kicad_pcb" => {
            require(access.can_edit(), "editor role required to import boards")?;
            let mut c = context(&doc, &id);
            let mut files: Vec<FileRef> = Vec::new();
            let mut warnings: Vec<String> = Vec::new();

            if let Some(f) = &req.kicad_pcb {
                let (info, bytes) = blob(&st, &id, f).await?;
                let fname = info.name.clone();
                let bname = req
                    .name
                    .clone()
                    .unwrap_or_else(|| fname.trim_end_matches(".kicad_pcb").to_string());
                let detailed = tokio::task::spawn_blocking(move || {
                    let text = String::from_utf8_lossy(&bytes);
                    gc_electronics::parse_kicad_pcb_detailed(&text, &bname)
                })
                .await
                .map_err(ApiError::internal)?
                .map_err(board_err)?;
                let board = detailed.board;
                let keepouts = detailed.keepouts.len();
                warnings.extend(board.warnings.clone());
                files.push(FileRef {
                    role: "kicad_pcb".into(),
                    name: info.name,
                    hash: info.hash,
                    inline: false,
                });
                let tabs = import::dxf_tab(&c, &board);
                let bodies = vec![("brd_ex_board".to_string(), board.name.clone())];
                c.now = now();
                let mount = req.mount.clone().unwrap_or_default();
                let fin = import::finish(
                    &c,
                    &tabs,
                    &board,
                    &bodies,
                    "kicad_pcb",
                    files,
                    &mount,
                    req.version.clone(),
                )
                .map_err(|e| ApiError::bad(e.to_string()))?;
                let mut all = tabs.ops.clone();
                all.extend(fin.ops.clone());
                let mut d2 = doc.clone();
                apply_all(&mut d2, &all)?;
                let built = rebuild(&st, &d2, &tabs.tab).await?;
                refuse_if_broken(&built, "the KiCad board")?;
                let seq = if req.dry_run {
                    None
                } else {
                    Some(save(all, format!("Import KiCad PCB {}", board.name)).await?)
                };
                return Ok(Json(json!({
                    "ok": true,
                    "dry_run": req.dry_run,
                    "applied": seq.is_some(),
                    "board": fin.record.id,
                    "name": board.name,
                    "part_studio": tabs.tab,
                    "assembly": fin.assembly_tab,
                    "instances": fin.record.bodies.iter().map(|x| x.instance.clone()).collect::<Vec<_>>(),
                    "source": "kicad_pcb",
                    "pinned": fin.record.pinned,
                    "size_mm": { "width": board.bbox().1[0] - board.bbox().0[0], "height": board.bbox().1[1] - board.bbox().0[1], "thickness": board.thickness },
                    "mounting_holes": board.holes.len(),
                    "keepout_zones": keepouts,
                    "connectors": board.connectors.iter().map(|k| json!({ "id": k.id, "name": k.name, "edge": k.edge.name(), "position": k.position })).collect::<Vec<_>>(),
                    "components": board.components.len(),
                    "bodies": built["bodies"],
                    "warnings": warnings,
                })));
            }

            let mut sidecar: Option<Sidecar> = match &req.sidecar {
                Some(v) => Some(serde_json::from_value(v.clone()).map_err(|e| ApiError::bad(format!("sidecar: {e}")))?),
                None => None,
            };
            if let Some(f) = &req.sidecar_file {
                let (info, bytes) = blob(&st, &id, f).await?;
                let sc: Sidecar = serde_json::from_slice(&bytes).map_err(|e| ApiError::bad(format!("{}: {e}", info.name)))?;
                sidecar = Some(sc);
                files.push(FileRef { role: "sidecar".into(), name: info.name, hash: info.hash, inline: false });
            }
            let outline = match &req.outline {
                Some(f) => {
                    let (info, bytes) = blob(&st, &id, f).await?;
                    let fname = info.name.clone();
                    let o = tokio::task::spawn_blocking(move || {
                        let text = String::from_utf8_lossy(&bytes);
                        dxf::read_outline(&text)
                    })
                    .await
                    .map_err(ApiError::internal)?
                    .map_err(|e| ApiError::bad(format!("{fname}: {e}")))?;
                    warnings.extend(o.warnings.clone());
                    files.push(FileRef { role: "outline".into(), name: info.name, hash: info.hash, inline: false });
                    Some(o)
                }
                None => None,
            };

            let (tabs, board, source, bodies) = if let Some(f) = &req.step {
                let (info, _) = blob(&st, &id, f).await?;
                let name = req.name.clone().or_else(|| sidecar.as_ref().and_then(|s| s.name.clone())).unwrap_or_else(|| info.name.trim_end_matches(".step").trim_end_matches(".stp").to_string());
                let tabs = import::step_tab(&c, &name, &info.name, &info.hash);
                files.insert(0, FileRef { role: "step".into(), name: info.name.clone(), hash: info.hash.clone(), inline: false });
                let mut d2 = doc.clone();
                apply_all(&mut d2, &tabs.ops)?;
                let r = rebuild(&st, &d2, &tabs.tab).await?;
                refuse_if_broken(&r, &info.name)?;
                let bodies: Vec<(String, String)> = r["bodies"].as_array().into_iter().flatten().map(|b| (b["id"].as_str().unwrap_or("").to_string(), b["name"].as_str().unwrap_or("Part").to_string())).collect();
                if bodies.is_empty() {
                    return Err(ApiError::bad(format!("{} has no solid bodies to import", info.name)));
                }
                // The board's frame is the file's. Without an outline or size in the sidecar, the outline is the bounding
                // rectangle of the board body: the widest thin body of the file.
                let mut sc = sidecar.clone().unwrap_or_default();
                if sc.outline.is_none() && sc.size.is_none() && outline.is_none() {
                    let flat = r["bodies"].as_array().into_iter().flatten().filter_map(|b| {
                        let (mn, mx) = (b["bbox"]["min"].as_array()?, b["bbox"]["max"].as_array()?);
                        let g = |a: &Vec<Value>, i: usize| a[i].as_f64().unwrap_or(0.0);
                        Some(([g(mn, 0), g(mn, 1), g(mn, 2)], [g(mx, 0), g(mx, 1), g(mx, 2)], b["name"].as_str().unwrap_or("").to_string()))
                    });
                    // The widest body in plan is the board. A file that fuses the parts into it has a tall one: then the
                    // sidecar's thickness (1.6 mm if it gives none) is taken from the body's underside.
                    let best = flat.max_by(|x, y| ((x.1[0] - x.0[0]) * (x.1[1] - x.0[1])).total_cmp(&((y.1[0] - y.0[0]) * (y.1[1] - y.0[1]))));
                    let Some((lo, mut hi, bname)) = best else {
                        return Err(ApiError::bad("the STEP file has no bodies to take the board's outline from: give it in the sidecar (`outline` or `size`)"));
                    };
                    let actual_h = hi[2] - lo[2];
                    if actual_h > 4.0 {
                        let fallback_t = sc.thickness.unwrap_or(1.6);
                        hi[2] = lo[2] + fallback_t;
                        warnings.push(format!("thickness: `{bname}` is {:.1} mm tall (the board is fused with its parts), so the board is taken as {:.2} mm thick from its underside", actual_h, fallback_t));
                    }
                    sc.origin = Some([lo[0], lo[1]]);
                    sc.size = Some([hi[0] - lo[0], hi[1] - lo[1]]);
                    if sc.thickness.is_none() {
                        sc.thickness = Some(hi[2] - lo[2]);
                    }
                    if sc.bottom_z.is_none() {
                        sc.bottom_z = Some(lo[2]);
                    }
                    warnings.push(format!("outline: none given, so the bounding rectangle of `{bname}` is used (give `outline` or an outline DXF for the exact shape)"));
                }
                if sc.name.is_none() {
                    sc.name = Some(name.clone());
                }
                let board = Board::from_sidecar(&sc, outline.as_ref()).map_err(board_err)?;
                (tabs, board, "step", bodies)
            } else {
                let Some(sc) = sidecar.clone() else {
                    return Err(ApiError::bad("import_board needs a STEP file (`step`), or an outline DXF (`outline`) with a sidecar (`sidecar` or `sidecar_file`)"));
                };
                let mut sc = sc;
                if let Some(n) = &req.name {
                    sc.name = Some(n.clone());
                }
                let board = Board::from_sidecar(&sc, outline.as_ref()).map_err(board_err)?;
                let tabs = import::dxf_tab(&c, &board);
                let bodies = vec![("brd_ex_board".to_string(), board.name.clone())];
                (tabs, board, "dxf", bodies)
            };
            warnings.extend(board.warnings.clone());
            // A sidecar given inline is not a stored file: pin its content through the hash of its canonical JSON text.
            if sidecar.is_some() && req.sidecar_file.is_none() {
                let text = serde_json::to_vec(&sidecar).map_err(ApiError::internal)?;
                files.push(FileRef { role: "sidecar".into(), name: "sidecar (inline)".into(), hash: blobs::hash(&text), inline: true });
            }
            c.now = now();
            let mount = req.mount.clone().unwrap_or_default();
            let fin = import::finish(&c, &tabs, &board, &bodies, source, files, &mount, req.version.clone()).map_err(|e| ApiError::bad(e.to_string()))?;
            let mut all = tabs.ops.clone();
            all.extend(fin.ops.clone());
            let mut d2 = doc.clone();
            apply_all(&mut d2, &all)?;
            let built = rebuild(&st, &d2, &tabs.tab).await?;
            refuse_if_broken(&built, "the board")?;
            let seq = if req.dry_run { None } else { Some(save(all, format!("Import board {}", board.name)).await?) };
            Ok(Json(json!({
                "ok": true,
                "dry_run": req.dry_run,
                "applied": seq.is_some(),
                "board": fin.record.id,
                "name": board.name,
                "part_studio": tabs.tab,
                "assembly": fin.assembly_tab,
                "instances": fin.record.bodies.iter().map(|x| x.instance.clone()).collect::<Vec<_>>(),
                "source": source,
                "pinned": fin.record.pinned,
                "size_mm": { "width": board.bbox().1[0] - board.bbox().0[0], "height": board.bbox().1[1] - board.bbox().0[1], "thickness": board.thickness },
                "mounting_holes": board.holes.len(),
                "connectors": board.connectors.iter().map(|k| json!({ "id": k.id, "name": k.name, "edge": k.edge.name(), "position": k.position })).collect::<Vec<_>>(),
                "components": board.components.len(),
                "bodies": built["bodies"],
                "warnings": warnings.into_iter().chain(built["warnings"].as_array().into_iter().flatten().map(|w| w["message"].as_str().unwrap_or("").to_string())).collect::<Vec<_>>(),
            })))
        }

        "generate_enclosure" | "list_apertures" | "check" | "export_panel" => {
            if req.action == "generate_enclosure" {
                require(access.can_edit(), "editor role required to generate enclosures")?;
            }
            let rec = pick_board(&recs, req.board.as_deref())?;
            if req.action == "export_panel" && !(access.can_edit() || access.can_export) {
                let which = req.panel.clone().unwrap_or_else(|| "lid".into());
                audit(
                    &st,
                    Some(info.org_id.clone()),
                    Some(ctx.user.id.clone()),
                    "export.denied",
                    "document",
                    Some(id.clone()),
                    &ctx.ip,
                    json!({ "format": "dxf", "kind": "panel", "board": rec.id, "panel": which }),
                )
                .await?;
                return Err(ApiError::forbidden(
                    "export permission required to export panel DXF",
                ));
            }
            let params = merge_params(&stored_params(&rec), req.params.as_ref())?;
            let ectx = enclosure::Context { existing_tabs: doc.tabs.keys().cloned().collect(), last_tab_order: doc.ordered_tabs().last().map(|t| t.order.clone()) };
            let limits = req.limits.unwrap_or_default();
            let (plan, violations): (EnclosurePlan, _) = {
                let board = rec.board.clone();
                let params2 = params.clone();
                tokio::task::spawn_blocking(move || -> Result<_, String> {
                    let plan = enclosure::plan(&board, &params2, &ectx).map_err(|e| e.to_string())?;
                    let violations = checks::clearances(&board, &plan.shell, &params2, limits);
                    Ok((plan, violations))
                })
                .await
                .map_err(ApiError::internal)?
                .map_err(ApiError::bad)?
            };
            let ap_json = |p: &EnclosurePlan| serde_json::to_value(&p.apertures).expect("apertures");

            match req.action.as_str() {
                "list_apertures" => Ok(Json(json!({
                    "ok": true, "board": rec.id, "apertures": ap_json(&plan), "report": plan.report,
                    "cut": plan.apertures.iter().filter(|a| a.status != gc_electronics::ApertureStatus::Outside).count(),
                }))),
                "check" => Ok(Json(json!({
                    "ok": true, "board": rec.id, "limits": limits,
                    "clearance_violations": violations, "apertures": plan.report,
                    "interference": { "instances": rec.bodies.iter().map(|x| x.instance.clone()).chain(rec.enclosure.as_ref().and_then(|e| e["instances"].as_object()).into_iter().flat_map(|m| m.values().filter_map(|v| v.as_str().map(str::to_string)))).collect::<Vec<_>>(), "note": "board against enclosure: run the assembly's interference check on these instances" },
                }))),
                "export_panel" => {
                    let which = req.panel.clone().unwrap_or_else(|| "lid".into());
                    let labels = req.labels.unwrap_or(true);
                    let (ex, available) = {
                        let board = rec.board.clone();
                        let which2 = which.clone();
                        tokio::task::spawn_blocking(move || -> Result<_, String> {
                            let ex = panel::export(&board, &plan, &params, &which2, labels)
                                .map_err(|e| e.to_string())?;
                            let available = panel::panels_of(&plan);
                            Ok((ex, available))
                        })
                        .await
                        .map_err(ApiError::internal)?
                        .map_err(ApiError::bad)?
                    };
                    audit(
                        &st,
                        Some(info.org_id.clone()),
                        Some(ctx.user.id.clone()),
                        "export",
                        "document",
                        Some(id.clone()),
                        &ctx.ip,
                        json!({ "format": "dxf", "kind": "panel", "board": rec.id, "panel": which }),
                    )
                    .await?;
                    Ok(Json(json!({ "ok": true, "board": rec.id, "panel": ex, "available": available })))
                }
                _ => {
                    // generate_enclosure
                    let (asm, _) = assembly_of(&doc);
                    let Some(asm) = asm else { return Err(ApiError::bad("the document has no assembly: import the board first")) };
                    // The enclosure goes where the board is now.
                    let board_inst = rec.bodies.first().map(|b| b.instance.clone()).unwrap_or_default();
                    let transform = match &doc.tabs[&asm].kind {
                        TabKind::Assembly(d) => d.collections.get("instances").and_then(|m| m.get(&board_inst)).and_then(|i| i.get("transform")).cloned(),
                        _ => None,
                    }
                    .or_else(|| rec.mount.transform(&rec.board).ok().map(|t| json!(t)))
                    .unwrap_or(Value::Null);
                    let mut ops = plan.ops.clone();
                    let (base_i, lid_i) = (format!("{}_enc_base", rec.id), format!("{}_enc_lid", rec.id));
                    for (iid, body, name) in [(&base_i, BASE_BODY, "Enclosure base"), (&lid_i, LID_BODY, "Enclosure lid")] {
                        ops.push(Op::SetEntry {
                            tab: asm.clone(),
                            collection: "instances".into(),
                            id: iid.clone(),
                            value: Some(json!({ "id": iid, "name": name, "kind": "part", "source": { "document": id, "tab": plan.tab_id, "part": body, "configuration": null }, "transform": transform, "fixed": false, "suppressed": false, "hidden": false })),
                        });
                    }
                    let mut rec2 = rec.clone();
                    rec2.enclosure = Some(json!({
                        "tab": plan.tab_id, "params": params, "instances": { "base": base_i, "lid": lid_i },
                        "features": plan.features.iter().map(|f| f.id.clone()).collect::<Vec<_>>(),
                    }));
                    ops.push(Op::SetEntry { tab: asm.clone(), collection: BOARDS.into(), id: rec.id.clone(), value: Some(serde_json::to_value(&rec2).map_err(ApiError::internal)?) });
                    let mut d2 = doc.clone();
                    apply_all(&mut d2, &ops)?;
                    let built = rebuild(&st, &d2, &plan.tab_id).await?;
                    refuse_if_broken(&built, "the enclosure")?;
                    let part_count = built["bodies"].as_array().map(|a| a.len()).unwrap_or(0);
                    let seq = if req.dry_run { None } else { Some(save(ops, format!("Generate enclosure for {}", rec.name)).await?) };
                    let cut = plan.apertures.iter().filter(|a| a.status != gc_electronics::ApertureStatus::Outside).count();
                    Ok(Json(json!({
                        "ok": true, "dry_run": req.dry_run, "applied": seq.is_some(), "board": rec.id,
                        "part_studio": plan.tab_id, "parts": part_count, "instances": [base_i, lid_i],
                        "features": plan.features, "standoffs": plan.standoffs, "lid_bosses": plan.bosses, "vents": plan.vents,
                        "apertures": ap_json(&plan), "apertures_cut": cut, "report": plan.report,
                        "clearance_violations": violations, "bodies": built["bodies"],
                        "warnings": built["warnings"],
                        "interference_instances": rec.bodies.iter().map(|x| x.instance.clone()).chain([base_i.clone(), lid_i.clone()]).collect::<Vec<_>>(),
                    })))
                }
            }
        }
        other => Err(ApiError::bad(format!("unknown action `{other}`: boards, import_board, generate_enclosure, list_apertures, check or export_panel"))),
    }
}
