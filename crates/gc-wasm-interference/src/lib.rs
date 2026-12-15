//! Assembly clash and contact checks, and cam kinematics (setup, readouts),
//! for the browser, loaded on demand in a
//! Web Worker (`apps/web/src/kernel/interference.ts`).
//!
//! Built for repeated use on the same geometry: each distinct mesh is sent
//! once under a key ([`geometry_add`]; 266 SO-101 instances share ~85 meshes)
//! and its BVH is cached; [`check`] then only carries ids and transforms.

use gc_assembly::interference::{
    Clash, CollisionSet, Contact, Geometry, InterferenceOptions, TOUCH_TOLERANCE,
};
use gc_assembly::Transform;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

thread_local! {
    static GEOMETRY: RefCell<HashMap<String, Arc<Geometry>>> = RefCell::new(HashMap::new());
}

/// Cache a mesh under `key` (part-space mm; empty `indices` = triangle soup),
/// replacing any earlier one. Returns its triangle count (0: nothing usable,
/// and the key is left unset).
#[wasm_bindgen]
pub fn geometry_add(key: &str, positions: &[f32], indices: &[u32]) -> u32 {
    let p: Vec<f64> = positions.iter().map(|&v| f64::from(v)).collect();
    GEOMETRY.with_borrow_mut(|g| match Geometry::new(&p, indices) {
        Some(geom) => {
            let n = geom.triangle_count() as u32;
            g.insert(key.to_string(), Arc::new(geom));
            n
        }
        None => {
            g.remove(key);
            0
        }
    })
}

#[wasm_bindgen]
pub fn geometry_has(key: &str) -> bool {
    GEOMETRY.with_borrow(|g| g.contains_key(key))
}

#[wasm_bindgen]
pub fn geometry_remove(key: &str) {
    GEOMETRY.with_borrow_mut(|g| g.remove(key));
}

#[wasm_bindgen]
pub fn geometry_clear() {
    GEOMETRY.with_borrow_mut(|g| g.clear());
}

#[derive(Deserialize)]
struct Placed {
    id: String,
    geometry: String,
    transform: Transform,
}

#[derive(Deserialize, Default)]
struct Options {
    #[serde(default)]
    resolution: Option<usize>,
    #[serde(default)]
    tolerance: Option<f64>,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize)]
struct Request {
    instances: Vec<Placed>,
    #[serde(default = "yes")]
    clashes: bool,
    /// Contact tolerance (mm); `None` = no contact pass.
    #[serde(default)]
    contacts: Option<f64>,
    #[serde(default)]
    options: Options,
    /// Restrict both passes to these pairs (a selection).
    #[serde(default)]
    pairs: Option<Vec<[String; 2]>>,
}

#[derive(Serialize)]
struct Response {
    clashes: Vec<Clash>,
    contacts: Vec<Contact>,
    /// Geometry keys that were never added (their instances were skipped).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    missing: Vec<String>,
    ms: f64,
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = Date, js_name = now)]
    fn date_now() -> f64;
}

fn now_ms() -> f64 {
    #[cfg(target_arch = "wasm32")]
    {
        date_now()
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs_f64() * 1e3)
            .unwrap_or(0.0)
    }
}

/// `request_json`: `{ instances: [{ id, geometry, transform: [16] row-major }],
/// clashes?: bool (default true), contacts?: tolerance mm, options?: {
/// resolution, tolerance (default 0.02 mm: touching is not a clash) },
/// pairs?: [[a, b]] }` → `{ clashes: [{ a, b, volume_estimate,
/// penetration_depth, point }], contacts: [{ a, b, distance, overlap, depth }],
/// missing?: [key], ms }` or `{ error }`.
#[wasm_bindgen]
pub fn check(request_json: &str) -> String {
    let t0 = now_ms();
    let req: Request = match serde_json::from_str(request_json) {
        Ok(r) => r,
        Err(e) => return serde_json::json!({ "error": e.to_string() }).to_string(),
    };
    let mut missing = Vec::new();
    let set = GEOMETRY.with_borrow(|g| {
        let placed: Vec<(String, Arc<Geometry>, Transform)> = req
            .instances
            .into_iter()
            .filter_map(|p| match g.get(&p.geometry) {
                Some(geom) => Some((p.id, geom.clone(), p.transform)),
                None => {
                    if !missing.contains(&p.geometry) {
                        missing.push(p.geometry);
                    }
                    None
                }
            })
            .collect();
        CollisionSet::from_shared(placed)
    });
    let pairs: Option<Vec<[&str; 2]>> = req
        .pairs
        .as_ref()
        .map(|ps| ps.iter().map(|[a, b]| [a.as_str(), b.as_str()]).collect());
    let opts = InterferenceOptions {
        resolution: req.options.resolution.unwrap_or(16),
        tolerance: req.options.tolerance.unwrap_or(TOUCH_TOLERANCE),
    };
    let clashes = if req.clashes {
        set.clashes_among(pairs.as_deref(), &opts)
    } else {
        Vec::new()
    };
    let contacts = match req.contacts {
        Some(tol) => set.contacts_among(pairs.as_deref(), tol),
        None => Vec::new(),
    };
    let out = Response {
        clashes,
        contacts,
        missing,
        ms: now_ms() - t0,
    };
    serde_json::to_string(&out)
        .unwrap_or_else(|e| serde_json::json!({ "error": e.to_string() }).to_string())
}

// ---------------------------------------------------------------- cams

fn error_json(e: impl std::fmt::Display) -> String {
    serde_json::json!({ "error": e.to_string() }).to_string()
}

fn to_json_string<T: Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap_or_else(error_json)
}

#[derive(Deserialize)]
struct CamAssembly {
    #[serde(default)]
    instances: Vec<gc_assembly::Instance>,
    #[serde(default)]
    connectors: Vec<gc_assembly::MateConnector>,
    #[serde(default)]
    mates: Vec<gc_assembly::Mate>,
    #[serde(default)]
    relations: Vec<gc_assembly::Relation>,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum CamRequest {
    Setup {
        // Boxed: the setup dwarfs the other requests (clippy::large_enum_variant).
        setup: Box<gc_assembly::CamSetup>,
    },
    Explain {
        relation: String,
        driver: f64,
        follower: f64,
    },
    Inspect {
        relation: String,
        #[serde(default)]
        at: Option<f64>,
        #[serde(default)]
        table_step: Option<f64>,
    },
}

/// Cams. `request_json` = `{ "op": "setup", "setup": CamSetup }` →
/// `{ "kind": RelationKind }` (a cam relation built from the poses as they
/// stand), or `{ "op": "inspect", "relation": id, "at": deg?, "table_step": deg? }`
/// → `CamReport` at the instances' transforms. A profile or follower that
/// cannot work gives `{ "error": … }` with the reason and the angle.
/// `{ "op": "explain", "relation", "driver": °, "follower" }` at the solved
/// poses → `{ "message" }`: what an unmet cam demands, at which angle.
/// Lives here, not in gc-wasm, to keep that module's first load small.
#[wasm_bindgen]
pub fn assembly_cam(assembly_json: &str, request_json: &str) -> String {
    // Only what a cam reads: the whole model's deserializer would double this module.
    let a = match serde_json::from_str::<CamAssembly>(assembly_json) {
        Ok(c) => gc_assembly::Assembly {
            instances: c.instances,
            connectors: c.connectors,
            mates: c.mates,
            relations: c.relations,
            ..Default::default()
        },
        Err(e) => return error_json(e),
    };
    match serde_json::from_str::<CamRequest>(request_json) {
        Ok(CamRequest::Setup { setup }) => match gc_assembly::cam_relation(&a, &setup) {
            Ok(k) => serde_json::json!({ "kind": k }).to_string(),
            Err(e) => error_json(e),
        },
        Ok(CamRequest::Explain {
            relation,
            driver,
            follower,
        }) => serde_json::json!({
            "message": gc_assembly::cam_explain(&a, &relation, driver, follower)
        })
        .to_string(),
        Ok(CamRequest::Inspect {
            relation,
            at,
            table_step,
        }) => {
            let pose = |id: &str| a.instance(id).map(|i| i.transform);
            match gc_assembly::cam_report(&a, &relation, &pose, at, table_step) {
                Ok(r) => to_json_string(&r),
                Err(e) => error_json(e),
            }
        }
        Err(e) => error_json(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn cube(s: f32) -> (Vec<f32>, Vec<u32>) {
        let mut p = Vec::new();
        for i in 0..8u32 {
            for bit in [1, 2, 4] {
                p.push(if i & bit != 0 { s } else { 0.0 });
            }
        }
        let quads = [
            [0, 2, 3, 1],
            [4, 5, 7, 6],
            [0, 1, 5, 4],
            [2, 6, 7, 3],
            [0, 4, 6, 2],
            [1, 3, 7, 5],
        ];
        let idx = quads
            .iter()
            .flat_map(|q| [q[0], q[1], q[2], q[0], q[2], q[3]])
            .collect();
        (p, idx)
    }

    fn at(x: f64, y: f64, z: f64) -> Value {
        serde_json::json!([1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1])
    }

    #[test]
    fn cached_geometry_clashes_and_contacts() {
        let (p, i) = cube(10.0);
        assert_eq!(geometry_add("box", &p, &i), 12);
        assert!(geometry_has("box"));
        let req = serde_json::json!({
            "instances": [
                { "id": "a", "geometry": "box", "transform": at(0.0, 0.0, 0.0) },
                { "id": "b", "geometry": "box", "transform": at(8.0, 0.0, 0.0) },
                { "id": "top", "geometry": "box", "transform": at(0.0, 0.0, 10.0) },
                { "id": "ghost", "geometry": "nope", "transform": at(0.0, 0.0, 0.0) },
            ],
            "contacts": 0.2,
        });
        let out: Value = serde_json::from_str(&check(&req.to_string())).unwrap();
        let clashes = out["clashes"].as_array().unwrap();
        assert_eq!(clashes.len(), 1, "{out}");
        assert_eq!(clashes[0]["a"], "a");
        assert_eq!(clashes[0]["b"], "b");
        // a–b overlap, a–top and b–top touch.
        let contacts = out["contacts"].as_array().unwrap();
        assert_eq!(contacts.len(), 3, "{out}");
        assert_eq!(out["missing"], serde_json::json!(["nope"]));
        assert!(out["ms"].as_f64().unwrap() >= 0.0);
        // A selection only checks its pairs.
        let req = serde_json::json!({
            "instances": req["instances"],
            "clashes": false,
            "contacts": 0.2,
            "pairs": [["top", "a"]],
        });
        let out: Value = serde_json::from_str(&check(&req.to_string())).unwrap();
        assert_eq!(out["clashes"].as_array().unwrap().len(), 0);
        assert_eq!(out["contacts"].as_array().unwrap().len(), 1, "{out}");
        geometry_clear();
        assert!(!geometry_has("box"));
        assert!(check("{").contains("error"));
    }
}
