//! CAM geometry from the exact kernel: sections of one part in a setup's
//! work coordinate system, for gc-cam to build 2.5D toolpaths on (the mesh
//! alone would make circles polygons at the display tessellation).

use crate::regen::regenerate_config;
use gc_core::Document;
use gc_occt::Frame;
use serde::Deserialize;
use serde_json::{json, Value};

/// The setup's WCS in model space: origin and unit axes (right-handed).
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Wcs {
    pub origin: [f64; 3],
    pub x: [f64; 3],
    pub z: [f64; 3],
}

fn add(a: [f64; 3], b: [f64; 3], s: f64) -> [f64; 3] {
    [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
}

/// Closed section loops of `part` (a body id or name; the first solid when
/// empty) at each WCS height in `levels`, as flat x, y pairs in the WCS.
pub fn cam_sections(
    doc: &Document,
    tab: &str,
    configuration: Option<&str>,
    part: &str,
    wcs: &Wcs,
    levels: &[f64],
    deflection: f64,
) -> Result<Value, String> {
    // R8-B: threads are machined on their own; CAM sees the pre-thread solid.
    let rg = crate::regen::thread_model::without_modeled_threads(|| {
        regenerate_config(doc, tab, None, configuration)
    })?;
    let body = rg
        .bodies
        .iter()
        .find(|b| !part.is_empty() && (b.id == part || b.name == part))
        .or_else(|| part.is_empty().then(|| rg.bodies.first()).flatten())
        .ok_or_else(|| format!("part `{part}` is not in this Component"))?;
    let mut sections = Vec::with_capacity(levels.len());
    for &z in levels.iter().take(400) {
        let plane = Frame::with_x(add(wcs.origin, wcs.z, z), wcs.z, wcs.x);
        let wires = body
            .shape
            .section_with(&plane, deflection)
            .map_err(|e| e.to_string())?;
        let loops: Vec<Vec<f64>> = wires
            .into_iter()
            .filter(|w| w.closed && w.points.len() >= 3)
            .map(|w| w.points.iter().flat_map(|p| [p[0], p[1]]).collect())
            .collect();
        sections.push(json!({ "z": z, "loops": loops }));
    }
    Ok(json!({ "part": body.id, "sections": sections }))
}
