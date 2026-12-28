//! Drawing view geometry from exact B-rep: implements
//! [`gc_drawing::ViewProvider`] with OCCT hidden-line removal.
//!
//! Edge ids are the persistent edge names of [`crate::regen::edge_names`]
//! (prefixed with the body id), so dimensions attached to them survive
//! upstream edits the same way fillets do.

use std::cell::RefCell;
use std::collections::HashMap;

use gc_core::model::TabKind;
use gc_core::Document;
use gc_drawing::cutpath::HalfSpace;
use gc_drawing::projection::{ProjectOptions, SectionCut, ViewFrame, ViewProvider};
use gc_drawing::{DrawingError, Polyline, SourceRef, ViewFace, ViewGeometry};
use gc_occt::{Frame, OpResult, Shape};

use crate::regen::{self, BodyKind, Regen};
use crate::thread::ThreadInfo;

type V3 = [f64; 3];

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn mul(a: V3, s: f64) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn perr(e: impl std::fmt::Display) -> DrawingError {
    DrawingError::Provider(e.to_string())
}

/// What `hlr` draws beyond the camera frame.
struct HlrDraw<'a> {
    options: &'a ProjectOptions,
    hidden: bool,
    /// Section views keep thread lines only on the material that remains.
    clip: Option<&'a SectionCut>,
}

/// The bodies a drawing view shows, with their persistent edge names.
struct Model {
    shape: Shape,
    /// Edge index of the compound → persistent name.
    edge_names: Vec<String>,
    bbox: (V3, V3),
    /// Cosmetic threads on the bodies this view shows.
    threads: Vec<ThreadInfo>,
    /// R7-B: bend centre lines of a flat-pattern view (thin lines, as threads are).
    bends: Vec<[V3; 2]>,
    /// Face index of the compound → persistent name (body-prefixed when
    /// the view shows several bodies, as edge names are).
    face_names: Vec<String>,
    /// Each body's id and solid: section caps and areas per body.
    bodies: Vec<(String, Shape)>,
    /// Each body's colour (same order), for shaded views.
    colors: Vec<[u8; 3]>,
    /// Each body's opacity `0.0..=1.0` (same order), for shaded views.
    opacities: Vec<f32>,
    /// Model datums (the Component's `pmi` datums): letter → face name.
    datums: Vec<(String, String)>,
    /// Named planes (plane features by id and name, model datums on planar
    /// faces by letter): (name, point, normal).
    planes: Vec<(String, V3, V3)>,
    /// Exploded assembly center trail segments (assembled center → exploded center).
    explode_trails: Vec<[V3; 2]>,
}

/// OCCT-backed view provider over one document. Regenerations are cached
/// per (tab, configuration) so a sheet with many views rebuilds each part once.
pub struct OcctViews<'a> {
    doc: &'a Document,
    regens: RefCell<HashMap<(String, Option<String>), Regen>>,
    models: RefCell<HashMap<String, std::rc::Rc<Model>>>,
}

impl<'a> OcctViews<'a> {
    pub fn new(doc: &'a Document) -> Self {
        Self {
            doc,
            regens: RefCell::default(),
            models: RefCell::default(),
        }
    }

    /// Regenerates a Component once per (tab, configuration) for this provider.
    fn ensure_regen(&self, tab: &str, configuration: Option<&str>) -> Result<(), DrawingError> {
        let rkey = (tab.to_string(), configuration.map(str::to_string));
        if self.regens.borrow().contains_key(&rkey) {
            return Ok(());
        }
        // Honor explicit `representation: "modeled"` threads (and per-part
        // `thread_representation: "modeled"` overrides) so 2D drawing views
        // project real 3D helical thread profiles, while cosmetic/simplified
        // threads stay fast plain cylinders.
        // From the regeneration cache (its own slot per Component and configuration): a
        // sheet is drawn again on every drawing edit, and rebuilding the part each time
        // cost seconds on a heavy one, and gave new shapes that missed HLR_CACHE.
        let slot = format!(
            "drawing|{}|{}|{}",
            self.doc.id,
            tab,
            configuration.unwrap_or("")
        );
        let rg = regen::cache::regenerate(self.doc, tab, None, configuration, &slot)
            .map(|(rg, _)| rg)
            .map_err(perr)?;
        self.regens.borrow_mut().insert(rkey, rg);
        Ok(())
    }

    fn model(
        &self,
        src: &SourceRef,
        exploded: Option<&str>,
    ) -> Result<std::rc::Rc<Model>, DrawingError> {
        let is_assembly = matches!(
            self.doc.tabs.get(&src.tab).map(|t| &t.kind),
            Some(TabKind::Assembly(_))
        );
        let key = format!(
            "{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}",
            src.tab,
            src.part.as_deref().unwrap_or(""),
            src.configuration.as_deref().unwrap_or(""),
            src.flat,
            if is_assembly {
                exploded.unwrap_or("")
            } else {
                ""
            },
            src.display_state.as_deref().unwrap_or("")
        );
        if let Some(m) = self.models.borrow().get(&key) {
            return Ok(m.clone());
        }
        if is_assembly {
            let m = std::rc::Rc::new(self.assembly_model(src, exploded)?);
            self.models.borrow_mut().insert(key, m.clone());
            return Ok(m);
        }
        let rkey = (src.tab.clone(), src.configuration.clone());
        self.ensure_regen(&src.tab, src.configuration.as_deref())?;
        let regens = self.regens.borrow();
        let rg = &regens[&rkey];
        let bodies: Vec<&regen::Body> = rg
            .bodies
            .iter()
            .filter(|b| !matches!(b.kind, BodyKind::Surface))
            .filter(|b| match src.part.as_deref() {
                None | Some("") => true,
                Some(p) => b.id == p || b.name == p,
            })
            .collect();
        if bodies.is_empty() {
            return Err(DrawingError::Provider(format!(
                "no part `{}` in tab `{}`",
                src.part.as_deref().unwrap_or("*"),
                src.tab
            )));
        }
        // R7-B: a flat-pattern view shows the sheet laid flat in XY, side A up, with its bend lines.
        if src.flat {
            let b = bodies.iter().find(|b| b.sheet.is_some()).ok_or_else(|| {
                DrawingError::Provider("a flat-pattern view needs a sheet-metal part".into())
            })?;
            let (shape, bends) = regen::sheet::flat_in_world(b).map_err(perr)?;
            let bb = shape
                .bounding_box()
                .map_err(perr)?
                .ok_or_else(|| DrawingError::Provider("empty flat pattern".into()))?;
            let m = std::rc::Rc::new(Model {
                shape,
                edge_names: Vec::new(),
                bbox: (bb.min, bb.max),
                threads: Vec::new(),
                bends,
                face_names: Vec::new(),
                bodies: Vec::new(),
                colors: Vec::new(),
                opacities: Vec::new(),
                datums: Vec::new(),
                planes: Vec::new(),
                explode_trails: Vec::new(),
            });
            self.models.borrow_mut().insert(key, m.clone());
            return Ok(m);
        }
        let props = match self.doc.tabs.get(&src.tab).map(|t| &t.kind) {
            Some(TabKind::PartStudio(ps)) => ps.collections.get("parts"),
            _ => None,
        };
        let colors: Vec<[u8; 3]> = bodies
            .iter()
            .map(|b| crate::shade::part_rgb(props.and_then(|c| c.get(&b.id)), b.color))
            .collect();
        let opacities: Vec<f32> = bodies
            .iter()
            .map(|b| crate::shade::part_opacity(props.and_then(|c| c.get(&b.id))))
            .collect();
        let shapes: Vec<Shape> = bodies.iter().map(|b| b.shape.clone()).collect();
        let shape = if shapes.len() == 1 {
            shapes[0].clone()
        } else {
            Shape::compound(&shapes).map_err(perr)?
        };
        // The compound's edge order is the bodies' edge lists concatenated;
        // OCCT dedupes shared edges, which bodies never have.
        let mut edge_names = Vec::new();
        let mut face_names = Vec::new();
        for b in &bodies {
            let prefix = if bodies.len() > 1 {
                format!("{}/", b.id)
            } else {
                String::new()
            };
            edge_names.extend(
                regen::edge_names(b)
                    .into_iter()
                    .map(|n| format!("{prefix}{n}")),
            );
            face_names.extend(b.faces.iter().map(|n| format!("{prefix}{n}")));
        }
        // Model datums: `pmi` datum items on a face of a shown body.
        let mut datums = Vec::new();
        let mut planes: Vec<(String, V3, V3)> = Vec::new();
        if let Some(TabKind::PartStudio(ps)) = self.doc.tabs.get(&src.tab).map(|t| &t.kind) {
            for it in ps
                .collections
                .get("pmi")
                .into_iter()
                .flat_map(|c| c.values())
            {
                if it["type"] != "datum" {
                    continue;
                }
                let (Some(letter), Some(r)) = (it["letter"].as_str(), it["refs"][0].as_str())
                else {
                    continue;
                };
                let name = r.strip_prefix("face:").unwrap_or(r);
                if let Some(f) = face_names
                    .iter()
                    .find(|f| *f == name || f.rsplit_once('/').is_some_and(|(_, n)| n == name))
                {
                    datums.push((letter.to_string(), f.clone()));
                }
            }
            for (id, fr) in &rg.planes {
                planes.push((id.clone(), fr.origin, fr.n));
                if let Some(f) = ps.features.get(id) {
                    planes.push((f.name.clone(), fr.origin, fr.n));
                }
            }
        }
        let bb = shape
            .bounding_box()
            .map_err(perr)?
            .ok_or_else(|| DrawingError::Provider("empty model".into()))?;
        let threads = rg
            .threads()
            .into_iter()
            .filter(|t| bodies.iter().any(|b| b.id == t.body) && !is_modeled_thread(rg, t))
            .collect();
        // A datum on a planar face is also a named plane (sections on "A").
        if let Ok(fs) = shape.faces() {
            for (letter, face) in &datums {
                let Some(i) = face_names.iter().position(|f| f == face) else {
                    continue;
                };
                if let Some(d) = fs
                    .get(i)
                    .filter(|d| matches!(d.surface, gc_occt::SurfaceType::Plane))
                {
                    if let Some(n) = d.normal {
                        planes.push((letter.clone(), d.centroid, n));
                    }
                }
            }
        }
        let m = std::rc::Rc::new(Model {
            shape,
            edge_names,
            bbox: (bb.min, bb.max),
            threads,
            bends: Vec::new(),
            face_names,
            bodies: bodies
                .iter()
                .map(|b| (b.id.clone(), b.shape.clone()))
                .collect(),
            colors,
            opacities,
            datums,
            planes,
            explode_trails: Vec::new(),
        });
        self.models.borrow_mut().insert(key, m.clone());
        Ok(m)
    }

    /// Model bounding box of a source, `[[min], [max]]` (for auto layout).
    pub fn bbox(&self, src: &SourceRef) -> Result<[V3; 2], DrawingError> {
        self.bbox_exploded(src, None)
    }

    /// The bounding box of an assembly exploded as a view's `exploded` says,
    /// so a layout of exploded views leaves room for the parts' travel.
    pub fn bbox_exploded(
        &self,
        src: &SourceRef,
        exploded: Option<&str>,
    ) -> Result<[V3; 2], DrawingError> {
        let m = self.model(src, exploded)?;
        Ok([m.bbox.0, m.bbox.1])
    }

    fn hlr(
        &self,
        m: &Model,
        shape: &Shape,
        frame: &ViewFrame,
        origin: V3,
        draw: &HlrDraw<'_>,
        derived: Option<&Names>,
    ) -> Result<ViewGeometry, DrawingError> {
        let r = hlr_cached(shape, mul(frame.dir, -1.0), frame.up).map_err(perr)?;
        // HLR coordinates are relative to the model origin; shift to the view origin.
        let o = frame.project(origin, [0.0; 3]);
        let to_local = |pts: &[[f64; 2]]| -> Polyline {
            pts.iter().map(|p| [p[0] - o[0], p[1] - o[1]]).collect()
        };
        let lines = |ls: &[gc_occt::HlrLine]| -> Vec<Polyline> {
            ls.iter()
                .filter(|l| l.points.len() >= 2)
                .map(|l| to_local(&l.points))
                .collect()
        };
        let mut g = ViewGeometry {
            visible: lines(&r.visible.sharp),
            smooth: if draw.options.tangent {
                lines(&r.visible.smooth)
            } else {
                Vec::new()
            },
            outlines: lines(&r.visible.outline),
            origin,
            ..ViewGeometry::default()
        };
        if draw.hidden {
            g.hidden = lines(&r.hidden.sharp);
            g.hidden.extend(lines(&r.hidden.outline));
        }
        // Names of the drawn shape: the model's own, or those a broken-out
        // cut carried over through its history.
        let names: Option<(&[String], &[String])> = match derived {
            Some(n) => Some((&n.edges, &n.faces)),
            None if std::ptr::eq(shape, &m.shape) => Some((&m.edge_names, &m.face_names)),
            None => None,
        };
        let edge_name = |i: u32| -> Option<&String> {
            names
                .and_then(|(e, _)| e.get(i as usize))
                .filter(|n| !n.is_empty())
        };
        for l in r.visible.all() {
            if let Some(name) = l.source_edge.and_then(edge_name) {
                g.edges.push((name.clone(), to_local(&l.points)));
            }
        }
        // Circles seen face-on carry diameter dimensions and centre marks.
        if let Ok(edges) = shape.edges() {
            for e in edges {
                let Some(c) = e.circle else { continue };
                if dot(c.axis, frame.dir).abs() < 0.999 {
                    continue;
                }
                let name = edge_name(e.index)
                    .cloned()
                    .unwrap_or_else(|| format!("c{}", e.index));
                g.circles
                    .push((name, frame.project(c.center, origin), c.radius));
            }
        }
        densify_circles(&mut g);
        if let Some((edges, faces)) = names {
            g.faces = view_faces(m, edges, faces, shape, &r, frame, origin);
        }
        if let Ok(vs) = shape.vertices() {
            for (i, v) in vs.into_iter().enumerate() {
                g.vertices.push((format!("v{i}"), frame.project(v, origin)));
            }
        }
        if draw.options.threads {
            g.threads = crate::thread::view_lines(&m.threads, frame, origin, draw.clip);
        }
        for [a, b] in &m.bends {
            g.threads
                .push(vec![frame.project(*a, origin), frame.project(*b, origin)]);
        }
        for [a, b] in &m.explode_trails {
            let p0 = frame.project(*a, origin);
            let p1 = frame.project(*b, origin);
            if (p0[0] - p1[0]).hypot(p0[1] - p1[1]) > 0.5 {
                g.explode_lines.push(vec![p0, p1]);
            }
        }
        Ok(g)
    }
}

/// Edge and face names of a shape derived from a view's model (a
/// broken-out cut), by index; empty where an element has no name.
struct Names {
    edges: Vec<String>,
    faces: Vec<String>,
}

/// Names of a section's kept half `r` (a body with these names cut by the
/// keep box, input 0). Edges and faces the cut left or trimmed keep the model's names. An
/// edge the plane made lies on one model face: it is named `cut:<face>`,
/// and `cut:<face>#2`… when the plane crosses that face more than once (a
/// bore cut along its axis gives two lines), in edge order, which is stable
/// for the same model and plane.
fn cut_names(edge_names: &[String], face_names: &[String], r: &OpResult) -> Names {
    let mut edges = vec![String::new(); r.shape.count(gc_occt::TopoKind::Edge)];
    let mut faces = vec![String::new(); r.shape.count(gc_occt::TopoKind::Face)];
    for (i, name) in edge_names.iter().enumerate() {
        if let Some(h) = r.history.edge(0, i as u32) {
            for &j in &h.modified {
                if let Some(slot) = edges.get_mut(j as usize) {
                    *slot = name.clone();
                }
            }
        }
    }
    for (i, name) in face_names.iter().enumerate() {
        if let Some(h) = r.history.face(0, i as u32) {
            for &j in &h.modified {
                if let Some(slot) = faces.get_mut(j as usize) {
                    *slot = name.clone();
                }
            }
        }
    }
    if let Ok(table) = r.shape.edge_faces() {
        let mut seen: HashMap<String, usize> = HashMap::new();
        for (e, slot) in edges.iter_mut().enumerate() {
            if !slot.is_empty() {
                continue;
            }
            let named: Vec<&String> = table
                .get(e)
                .into_iter()
                .flatten()
                .filter_map(|&f| faces.get(f as usize).filter(|n| !n.is_empty()))
                .collect();
            // Between a model face and the unnamed cap: an edge of the cut.
            let [face] = named.as_slice() else { continue };
            let n = seen.entry((*face).clone()).or_insert(0);
            *n += 1;
            *slot = if *n == 1 {
                format!("cut:{face}")
            } else {
                format!("cut:{face}#{n}")
            };
        }
    }
    Names { edges, faces }
}

/// Row-major 4×4 product `a · b`.
fn mat_mul(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut m = [0.0; 16];
    for r in 0..4 {
        for c in 0..4 {
            m[r * 4 + c] = (0..4).map(|k| a[r * 4 + k] * b[k * 4 + c]).sum();
        }
    }
    m
}

fn mat_point(m: &[f64; 16], p: V3) -> V3 {
    [0, 1, 2].map(|i| m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3])
}

fn mat_dir(m: &[f64; 16], v: V3) -> V3 {
    [0, 1, 2].map(|i| m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2])
}

/// A cosmetic thread carried into assembly coordinates with its part.
fn thread_moved(t: &ThreadInfo, m: &[f64; 16]) -> ThreadInfo {
    let mut t = t.clone();
    t.axis_origin = mat_point(m, t.axis_origin);
    t.start = mat_point(m, t.start);
    t.end = mat_point(m, t.end);
    t.axis_dir = mat_dir(m, t.axis_dir);
    if let Some(a) = t.arc.as_mut() {
        a.u = mat_dir(m, a.u);
        a.v = mat_dir(m, a.v);
    }
    t
}

/// True when `t` was actually cut as 3D helical geometry on its solid, so
/// drawing views show the real modeled thread rather than cosmetic lines.
fn is_modeled_thread(rg: &Regen, t: &ThreadInfo) -> bool {
    rg.thread_reports().iter().any(|r| {
        r.feature == t.feature
            && r.body == t.body
            && r.face == t.face
            && r.representation == regen::thread_model::Representation::Modeled
            && r.geometry.is_some()
            && r.error.is_none()
    })
}

/// One part placed in an assembly view: its instance path, the solid in
/// assembly coordinates, its names, threads.
struct Placed {
    path: String,
    shape: Shape,
    color: [u8; 3],
    opacity: f32,
    edges: Vec<String>,
    faces: Vec<String>,
    threads: Vec<ThreadInfo>,
    trail: Option<[V3; 2]>,
}

/// How far an assembly view is exploded: a number of steps (fractions
/// play part of a step), a step id (exploded up to and including it), or
/// anything else (`"all"`): fully.
fn explode_amount(exploded: &str, steps: &[(String, gc_assembly::ExplodeStep)]) -> f64 {
    if let Ok(t) = exploded.trim().parse::<f64>() {
        return t.clamp(0.0, steps.len() as f64);
    }
    steps
        .iter()
        .position(|(id, _)| id == exploded)
        .map_or(steps.len() as f64, |i| (i + 1) as f64)
}

thread_local! {
    /// The last assembly compounds built on this thread, by what they were
    /// built from: a stable shape keeps HLR_CACHE answering when a drawing
    /// edit draws the sheet again.
    static ASSEMBLY_CACHE: RefCell<Vec<(String, Vec<Shape>, Shape)>> = const { RefCell::new(Vec::new()) };
}

impl OcctViews<'_> {
    /// An Assembly tab as one model: every shown instance's part at its
    /// current (optionally exploded) position, names prefixed with the
    /// instance path so dimensions and balloons tell the parts apart.
    fn assembly_model(
        &self,
        src: &SourceRef,
        exploded: Option<&str>,
    ) -> Result<Model, DrawingError> {
        let state = src.display_state.as_deref().and_then(|want| {
            let Some(TabKind::Assembly(a)) = self.doc.tabs.get(&src.tab).map(|t| &t.kind) else {
                return None;
            };
            a.collections
                .get("display_states")?
                .values()
                .filter_map(|v| serde_json::from_value::<gc_assembly::DisplayState>(v.clone()).ok())
                .find(|d| d.id == want || d.name == want)
        });
        if let (Some(want), None) = (src.display_state.as_deref(), &state) {
            return Err(DrawingError::Provider(format!(
                "no display state `{want}` in this assembly"
            )));
        }
        let mut placed: Vec<Placed> = Vec::new();
        let mut skipped = 0usize;
        self.place_instances(
            &src.tab,
            &gc_assembly::IDENTITY,
            &gc_assembly::IDENTITY,
            "",
            exploded,
            state.as_ref(),
            1.0,
            0,
            &mut placed,
            &mut skipped,
        )?;
        if placed.is_empty() {
            return Err(DrawingError::Provider(if skipped > 0 {
                "none of this assembly's instances could be drawn (other documents or missing parts)".into()
            } else {
                "this assembly has no parts to draw yet".into()
            }));
        }
        let shapes: Vec<Shape> = placed.iter().map(|p| p.shape.clone()).collect();
        let key = format!(
            "{}|{}|{:?}|{:?}",
            self.doc.id, src.tab, exploded, src.display_state
        );
        let ids: Vec<_> = shapes.iter().map(Shape::identity).collect();
        let cached = ASSEMBLY_CACHE.with(|c| {
            c.borrow()
                .iter()
                .find(|(k, parts, _)| {
                    *k == key
                        && parts.len() == ids.len()
                        && parts.iter().zip(&ids).all(|(s, i)| s.identity() == *i)
                })
                .map(|(_, _, s)| s.clone())
        });
        let shape = match cached {
            Some(s) => s,
            None => {
                let s = Shape::compound(&shapes).map_err(perr)?;
                ASSEMBLY_CACHE.with(|c| {
                    let mut c = c.borrow_mut();
                    c.retain(|(k, ..)| *k != key);
                    if c.len() >= 8 {
                        c.remove(0);
                    }
                    c.push((key, shapes, s.clone()));
                });
                s
            }
        };
        let bb = shape
            .bounding_box()
            .map_err(perr)?
            .ok_or_else(|| DrawingError::Provider("empty assembly".into()))?;
        let mut edge_names = Vec::new();
        let mut face_names = Vec::new();
        let mut threads = Vec::new();
        let mut bodies = Vec::new();
        let mut colors = Vec::new();
        let mut opacities = Vec::new();
        let mut explode_trails = Vec::new();
        for p in placed {
            edge_names.extend(p.edges);
            face_names.extend(p.faces);
            threads.extend(p.threads);
            bodies.push((p.path, p.shape));
            colors.push(p.color);
            opacities.push(p.opacity);
            if let Some(tr) = p.trail {
                explode_trails.push(tr);
            }
        }
        Ok(Model {
            shape,
            edge_names,
            bbox: (bb.min, bb.max),
            threads,
            bends: Vec::new(),
            face_names,
            bodies,
            colors,
            opacities,
            datums: Vec::new(),
            planes: Vec::new(),
            explode_trails,
        })
    }

    /// Places the instances of assembly `tab` under `parent` (sub-assemblies
    /// recursively, paths joined by `/`). Explode steps move the top level
    /// only: they are the assembly's own.
    #[allow(clippy::too_many_arguments)]
    fn place_instances(
        &self,
        tab: &str,
        parent: &[f64; 16],
        parent_assembled: &[f64; 16],
        prefix: &str,
        exploded: Option<&str>,
        state: Option<&gc_assembly::DisplayState>,
        parent_opacity: f32,
        depth: usize,
        out: &mut Vec<Placed>,
        skipped: &mut usize,
    ) -> Result<(), DrawingError> {
        if depth > 8 {
            return Err(DrawingError::Provider(
                "sub-assemblies nest too deep (or contain themselves)".into(),
            ));
        }
        let Some(TabKind::Assembly(data)) = self.doc.tabs.get(tab).map(|t| &t.kind) else {
            *skipped += 1;
            return Ok(());
        };
        let empty = std::collections::BTreeMap::new();
        let coll = |n: &str| data.collections.get(n).unwrap_or(&empty);
        let instances: Vec<gc_assembly::Instance> = coll("instances")
            .values()
            .filter_map(|v| serde_json::from_value(v.clone()).ok())
            .collect();
        let mut transforms: std::collections::BTreeMap<String, gc_assembly::Transform> = instances
            .iter()
            .map(|i| (i.id.clone(), i.transform))
            .collect();
        if let (Some(e), 0) = (exploded, depth) {
            // Play order: the step's order key, else its id (as the Assembly tab sorts them).
            let mut steps: Vec<(String, String, gc_assembly::ExplodeStep)> = coll("explode_steps")
                .iter()
                .filter_map(|(id, v)| {
                    let order = v
                        .get("order")
                        .and_then(|o| o.as_str())
                        .unwrap_or(id)
                        .to_string();
                    serde_json::from_value::<gc_assembly::ExplodeStep>(v.clone())
                        .ok()
                        .map(|s| (order, id.clone(), s))
                })
                .collect();
            steps.sort_by(|a, b| a.0.cmp(&b.0));
            let steps: Vec<(String, gc_assembly::ExplodeStep)> =
                steps.into_iter().map(|(_, id, s)| (id, s)).collect();
            let asm = gc_assembly::Assembly {
                instances: instances.clone(),
                explode_steps: steps.iter().map(|(_, s)| s.clone()).collect(),
                ..Default::default()
            };
            transforms = gc_assembly::explode(&asm, &transforms, explode_amount(e, &steps));
        }
        for inst in &instances {
            let path = format!("{prefix}{}", inst.id);
            if inst.suppressed || inst.hidden || state.is_some_and(|s| s.hides(&path)) {
                continue;
            }
            if !inst.source.document.is_empty() && inst.source.document != self.doc.id {
                *skipped += 1;
                continue;
            }
            let m = mat_mul(parent, transforms.get(&inst.id).unwrap_or(&inst.transform));
            let m_asm = mat_mul(parent_assembled, &inst.transform);
            let inst_opacity = inst
                .appearance
                .as_ref()
                .map(|a| a.opacity.clamp(0.0, 1.0) as f32);
            if inst.kind == gc_assembly::InstanceKind::Assembly {
                self.place_instances(
                    &inst.source.tab,
                    &m,
                    &m_asm,
                    &format!("{path}/"),
                    None,
                    state,
                    (parent_opacity * inst_opacity.unwrap_or(1.0)).clamp(0.0, 1.0),
                    depth + 1,
                    out,
                    skipped,
                )?;
                continue;
            }
            let cfg = inst
                .source
                .configuration
                .as_deref()
                .filter(|c| !c.is_empty());
            if self.ensure_regen(&inst.source.tab, cfg).is_err() {
                *skipped += 1;
                continue;
            }
            let regens = self.regens.borrow();
            let rg = &regens[&(inst.source.tab.clone(), cfg.map(str::to_string))];
            let Some(b) = rg
                .bodies
                .iter()
                .filter(|b| !matches!(b.kind, BodyKind::Surface))
                .find(|b| b.id == inst.source.part || b.name == inst.source.part)
            else {
                *skipped += 1;
                continue;
            };
            let props = match self.doc.tabs.get(&inst.source.tab).map(|t| &t.kind) {
                Some(TabKind::PartStudio(ps)) => {
                    ps.collections.get("parts").and_then(|c| c.get(&b.id))
                }
                _ => None,
            };
            let trail = b.shape.bounding_box().ok().flatten().and_then(|bb| {
                let c = [
                    0.5 * (bb.min[0] + bb.max[0]),
                    0.5 * (bb.min[1] + bb.max[1]),
                    0.5 * (bb.min[2] + bb.max[2]),
                ];
                let p0 = mat_point(&m_asm, c);
                let p1 = mat_point(&m, c);
                let d =
                    ((p1[0] - p0[0]).powi(2) + (p1[1] - p0[1]).powi(2) + (p1[2] - p0[2]).powi(2))
                        .sqrt();
                (d > 0.5).then_some([p0, p1])
            });
            let opacity = (parent_opacity
                * inst_opacity.unwrap_or_else(|| crate::shade::part_opacity(props)))
            .clamp(0.0, 1.0);
            out.push(Placed {
                color: crate::shade::part_rgb(props, b.color),
                opacity,
                shape: b.shape.located(&m).map_err(perr)?,
                edges: regen::edge_names(b)
                    .into_iter()
                    .map(|n| format!("{path}/{n}"))
                    .collect(),
                faces: b.faces.iter().map(|n| format!("{path}/{n}")).collect(),
                threads: rg
                    .threads()
                    .iter()
                    .filter(|t| t.body == b.id && !is_modeled_thread(rg, t))
                    .map(|t| thread_moved(t, &m))
                    .collect(),
                path,
                trail,
            });
        }
        Ok(())
    }

    /// A view with broken-out sections: each region is cut into the model
    /// from the viewer's side to its depth, and the floor of the cut, where
    /// it meets material, is hatched. Names survive the cut through its
    /// history, so dimensions on the view stay attached.
    fn broken_out(
        &self,
        m: &Model,
        frame: &ViewFrame,
        origin: V3,
        options: &ProjectOptions,
    ) -> Result<ViewGeometry, DrawingError> {
        let (lo, hi) = m.bbox;
        let corners: Vec<V3> = (0..8)
            .map(|k| {
                [
                    if k & 1 == 0 { lo[0] } else { hi[0] },
                    if k & 2 == 0 { lo[1] } else { hi[1] },
                    if k & 4 == 0 { lo[2] } else { hi[2] },
                ]
            })
            .collect();
        let along = |p: V3| dot(p, frame.dir);
        let front = corners
            .iter()
            .map(|c| along(*c))
            .fold(f64::INFINITY, f64::min);
        let back = corners
            .iter()
            .map(|c| along(*c))
            .fold(f64::NEG_INFINITY, f64::max);
        let margin = 1.0 + 0.01 * (back - front);
        let right = frame.right();
        let toward = mul(frame.dir, -1.0);
        // The plane through the origin at depth `d` along the line of sight.
        let at_depth = |d: f64| add(origin, mul(frame.dir, d - along(origin)));
        let mut tools = Vec::new();
        let mut floors = Vec::new();
        for c in &options.broken_out {
            let depth = match c.to {
                Some(p) => along(p) - front,
                None if c.depth > 0.0 => c.depth,
                None => (back - front) / 2.0,
            };
            if c.region.len() < 3 || depth <= 1e-9 {
                continue;
            }
            let start = front - margin;
            let profile = |from: f64| {
                gc_occt::Profile::new(Frame::with_x(at_depth(from), toward, right))
                    .with_polygon(&c.region)
                    .face()
            };
            let face = profile(start).map_err(perr)?;
            tools.push(
                face.extrude(mul(frame.dir, margin + depth))
                    .map_err(perr)?
                    .shape,
            );
            let through = face
                .extrude(mul(frame.dir, back - start + margin))
                .map_err(perr)?
                .shape;
            floors.push((through, front + depth));
        }
        if tools.is_empty() {
            return self.hlr(
                m,
                &m.shape,
                frame,
                origin,
                &HlrDraw {
                    options,
                    hidden: options.hidden,
                    clip: None,
                },
                None,
            );
        }
        let key = format!(
            "{:?}",
            options
                .broken_out
                .iter()
                .map(|c| (&c.region, c.depth, c.to))
                .collect::<Vec<_>>()
        ) + &format!("{:?}", frame.dir.map(f64::to_bits));
        let mid = m.shape.identity();
        let hit = CUT_CACHE.with(|c| {
            c.borrow()
                .iter()
                .find(|(s, k, _)| s.identity() == mid && *k == key)
                .map(|(_, _, r)| r.clone())
        });
        let (cut, names) = match hit {
            Some(r) => (r.0.clone(), r.1.clone()),
            None => {
                let r = m.shape.cut(&tools).map_err(perr)?;
                let mut edges = vec![String::new(); r.shape.count(gc_occt::TopoKind::Edge)];
                let mut faces = vec![String::new(); r.shape.count(gc_occt::TopoKind::Face)];
                for (i, name) in m.edge_names.iter().enumerate() {
                    if let Some(h) = r.history.edge(0, i as u32) {
                        for &j in &h.modified {
                            if let Some(slot) = edges.get_mut(j as usize) {
                                *slot = name.clone();
                            }
                        }
                    }
                }
                for (i, name) in m.face_names.iter().enumerate() {
                    if let Some(h) = r.history.face(0, i as u32) {
                        for &j in &h.modified {
                            if let Some(slot) = faces.get_mut(j as usize) {
                                *slot = name.clone();
                            }
                        }
                    }
                }
                let entry = std::rc::Rc::new((r.shape, std::rc::Rc::new(Names { edges, faces })));
                CUT_CACHE.with(|c| {
                    let mut c = c.borrow_mut();
                    if c.len() >= 8 {
                        c.remove(0);
                    }
                    c.push((m.shape.clone(), key, entry.clone()));
                });
                (entry.0.clone(), entry.1.clone())
            }
        };
        let mut g = self.hlr(
            m,
            &cut,
            frame,
            origin,
            &HlrDraw {
                options,
                hidden: options.hidden,
                clip: None,
            },
            Some(&names),
        )?;
        // The floor of each cut: the material inside the region's prism,
        // sectioned at the cut depth; one hatch region per body.
        let v_axis = cross(frame.dir, right);
        let size = back - front + (0..3).map(|i| hi[i] - lo[i]).fold(0.0, f64::max);
        for (prism, d) in floors {
            let plane_pt = at_depth(d);
            let plane = Frame::with_x(plane_pt, frame.dir, right);
            let to_view = |p: &[f64; 2]| {
                frame.project(
                    add(plane_pt, add(mul(right, p[0]), mul(v_axis, p[1]))),
                    origin,
                )
            };
            let per_body: Vec<(String, Shape)> = if m.bodies.len() > 1 {
                m.bodies.clone()
            } else {
                vec![(
                    m.bodies.first().map(|b| b.0.clone()).unwrap_or_default(),
                    m.shape.clone(),
                )]
            };
            for (body, solid) in per_body {
                let inside = solid
                    .common(std::slice::from_ref(&prism))
                    .map_err(perr)?
                    .shape;
                if inside.is_null() {
                    continue;
                }
                let (loops, open) =
                    cap_loops(inside.section(&plane).map_err(perr)?, size, &to_view);
                if open > 0 {
                    g.notes.push(format!(
                        "{open} broken-out wire(s) did not close and are not hatched"
                    ));
                }
                if !loops.is_empty() {
                    g.hatch.push(loops);
                    g.hatch_bodies.push(body);
                }
            }
        }
        if m.bodies.len() <= 1 {
            g.hatch_bodies.clear();
        }
        Ok(g)
    }
}

type CutEntry = (Shape, String, std::rc::Rc<(Shape, std::rc::Rc<Names>)>);

thread_local! {
    /// Recent broken-out cuts on this thread, by model and cut: the cut
    /// shape must stay the same shape for HLR_CACHE to answer.
    static CUT_CACHE: RefCell<Vec<CutEntry>> = const { RefCell::new(Vec::new()) };
}

/// A cached projection: the shape (kept so its identity cannot be reused),
/// the view and up directions as bits, and the result.
type HlrEntry = (Shape, [u64; 6], std::rc::Rc<gc_occt::HlrResult>);

thread_local! {
    /// Recent hidden-line projections on this thread. A sheet is drawn again
    /// for every drawing edit, a dimension or a moved view, and one exact
    /// projection of a free-form part takes seconds.
    static HLR_CACHE: std::cell::RefCell<Vec<HlrEntry>> = const { std::cell::RefCell::new(Vec::new()) };
}
const HLR_CACHE_MAX: usize = 32;

/// [`Shape::hlr_project_with`] (exact, 0.002 mm), answered from [`HLR_CACHE`] when this shape was seen this way.
fn hlr_cached(shape: &Shape, dir: V3, up: V3) -> gc_occt::Result<std::rc::Rc<gc_occt::HlrResult>> {
    let key = [dir[0], dir[1], dir[2], up[0], up[1], up[2]].map(f64::to_bits);
    let id = shape.identity();
    if let Some(hit) = HLR_CACHE.with(|c| {
        c.borrow()
            .iter()
            .find(|(s, k, _)| *k == key && s.identity() == id)
            .map(|(_, _, r)| r.clone())
    }) {
        return Ok(hit);
    }
    let r = std::rc::Rc::new(shape.hlr_project_with(dir, up, true, 0.002)?);
    HLR_CACHE.with(|c| {
        let mut c = c.borrow_mut();
        if c.len() >= HLR_CACHE_MAX {
            c.remove(0);
        }
        c.push((shape.clone(), key, r.clone()));
    });
    Ok(r)
}

/// Faces seen in a view: the names of their visible boundary edges, the
/// projected centroid, and the circle of a cylinder seen end-on; model
/// datums again as `datum:<letter>`. Faces with nothing visible are left out.
fn view_faces(
    m: &Model,
    edge_names: &[String],
    face_names: &[String],
    shape: &Shape,
    r: &gc_occt::HlrResult,
    frame: &ViewFrame,
    origin: V3,
) -> Vec<ViewFace> {
    let (Ok(descs), Ok(table)) = (shape.faces(), shape.edge_faces()) else {
        return Vec::new();
    };
    let mut edges: Vec<Vec<String>> = vec![Vec::new(); descs.len()];
    for l in r.visible.all() {
        let Some(e) = l.source_edge else { continue };
        let Some(name) = edge_names.get(e as usize).filter(|n| !n.is_empty()) else {
            continue;
        };
        for &f in table.get(e as usize).into_iter().flatten() {
            if let Some(list) = edges.get_mut(f as usize) {
                if !list.contains(name) {
                    list.push(name.clone());
                }
            }
        }
    }
    let mut out = Vec::new();
    for (i, d) in descs.iter().enumerate() {
        let Some(id) = face_names.get(i).filter(|n| !n.is_empty()) else {
            continue;
        };
        let circle = match (d.surface, d.axis, d.radius) {
            (gc_occt::SurfaceType::Cylinder, Some(ax), Some(rad))
                if dot(ax.dir, frame.dir).abs() > 0.999 =>
            {
                Some((frame.project(ax.origin, origin), rad))
            }
            _ => None,
        };
        let e = std::mem::take(&mut edges[i]);
        if e.is_empty() && circle.is_none() {
            continue;
        }
        out.push(ViewFace {
            id: id.clone(),
            edges: e,
            lines: Vec::new(),
            point: Some(frame.project(d.centroid, origin)),
            circle,
        });
    }
    for (letter, face) in &m.datums {
        if let Some(f) = out.iter().find(|f| &f.id == face).cloned() {
            out.push(ViewFace {
                id: format!("datum:{letter}"),
                ..f
            });
        }
    }
    out
}

/// Swap coarse HLR N-gons of face-on circles for a dense ring so holes look round.
fn densify_circles(g: &mut ViewGeometry) {
    if g.circles.is_empty() {
        return;
    }
    // An arc (a rounded end) keeps its own polyline: a whole ring would close it.
    let whole = gc_drawing::autodim::whole_circles(g);
    // Views without named edges (sections) cannot be judged by edge ids:
    // there, a circle HLR drew only part of is an arc too (the rounded
    // corners of a section through filleted flanks would otherwise come back
    // as whole rings across the cut). One HLR drew nothing of is still a ring.
    let drawn: Vec<&Polyline> = g.visible.iter().chain(&g.outlines).collect();
    let circles: Vec<_> = g
        .circles
        .iter()
        .zip(whole)
        .filter(|(_, w)| *w)
        .filter(|((_, c, r), _)| {
            let on: Vec<&&Polyline> = drawn.iter().filter(|pl| on_circle(pl, *c, *r)).collect();
            if on.is_empty() {
                // Nothing visible lies on it. If HLR drew some of it hidden or
                // smooth, it is an arc behind the part (a slot's rounded cut
                // seen from above), not a hole HLR skipped: a visible ring
                // there would draw a circle the part does not have.
                !g.hidden
                    .iter()
                    .chain(&g.smooth)
                    .any(|pl| on_circle(pl, *c, *r))
            } else {
                sweep_fraction(&on, *c) > 0.9
            }
        })
        .map(|(c, _)| c.clone())
        .collect();
    let rings: Vec<Polyline> = circles
        .iter()
        .filter(|(_, _, r)| *r > 1e-6)
        .map(|(_, c, r)| circle_ring(*c, *r, 72))
        .collect();
    let strip = |lines: &mut Vec<Polyline>| {
        lines.retain(|pl| !circles.iter().any(|(_, c, r)| on_circle(pl, *c, *r)));
    };
    strip(&mut g.visible);
    strip(&mut g.hidden);
    strip(&mut g.smooth);
    strip(&mut g.outlines);
    g.visible.extend(rings);
}

/// Share of the full turn about `c` that the polylines cover (5° bins).
fn sweep_fraction(lines: &[&&Polyline], c: [f64; 2]) -> f64 {
    const BINS: usize = 72;
    use std::f64::consts::{PI, TAU};
    let mut hit = [false; BINS];
    let angle = |p: [f64; 2]| (p[1] - c[1]).atan2(p[0] - c[0]);
    let step = TAU / BINS as f64 / 2.0;
    for pl in lines {
        for w in pl.windows(2) {
            // Walk the angle a piece subtends (a coarse N-gon's chord spans
            // many bins), half a bin at a time.
            let a0 = angle(w[0]);
            let d = (angle(w[1]) - a0 + PI).rem_euclid(TAU) - PI;
            let n = (d.abs() / step).ceil().max(1.0) as usize;
            for k in 0..=n {
                let a = (a0 + d * k as f64 / n as f64).rem_euclid(TAU);
                hit[((a / TAU * BINS as f64) as usize).min(BINS - 1)] = true;
            }
        }
    }
    hit.iter().filter(|h| **h).count() as f64 / BINS as f64
}

fn circle_ring(c: [f64; 2], r: f64, n: usize) -> Polyline {
    (0..=n)
        .map(|i| {
            let t = i as f64 / n as f64 * std::f64::consts::TAU;
            [c[0] + r * t.cos(), c[1] + r * t.sin()]
        })
        .collect()
}

fn on_circle(pl: &Polyline, c: [f64; 2], r: f64) -> bool {
    if pl.len() < 3 || r < 1e-6 {
        return false;
    }
    let tol = 0.4_f64.max(0.08 * r);
    pl.iter()
        .all(|p| ((p[0] - c[0]).hypot(p[1] - c[1]) - r).abs() < tol)
}

impl OcctViews<'_> {
    /// Hole features seen along their axis in each non-section view, grouped
    /// per feature, with the circle edge a callout leader should point at.
    fn view_holes(
        &self,
        sheet: &gc_drawing::Sheet,
        geoms: &HashMap<String, ViewGeometry>,
    ) -> serde_json::Map<String, serde_json::Value> {
        use gc_drawing::ViewKind;
        let mut out = serde_json::Map::new();
        for v in &sheet.views {
            if matches!(v.kind, ViewKind::Section { .. } | ViewKind::Detail { .. }) {
                continue;
            }
            let (Some(g), Some(src)) = (geoms.get(&v.id), source_of(sheet, &v.id)) else {
                continue;
            };
            let Ok(frame) = gc_drawing::view_frame(sheet, &v.id, Some(geoms)) else {
                continue;
            };
            let is_assembly = matches!(
                self.doc.tabs.get(&src.tab).map(|t| &t.kind),
                Some(TabKind::Assembly(_))
            );
            // Before borrowing the regenerations: model() may regenerate.
            let model = (!is_assembly).then(|| self.model(src, None).ok()).flatten();
            let regens = self.regens.borrow();
            let Some(rg) = regens.get(&(src.tab.clone(), src.configuration.clone())) else {
                continue;
            };
            let mut groups: Vec<serde_json::Value> = Vec::new();
            let mut index: HashMap<String, usize> = HashMap::new();
            // A flat pattern is the sheet laid flat: the Hole features' axes are of the folded part.
            let feature_holes: &[regen::HoleInfo] = if src.flat { &[] } else { &rg.holes };
            for h in feature_holes {
                if dot(h.axis, frame.dir).abs() < 0.999 {
                    continue;
                }
                let c = frame.project(h.point, g.origin);
                // The smallest concentric circle is the drill/tap diameter.
                let edge = g
                    .circles
                    .iter()
                    .filter(|(_, cc, _)| (cc[0] - c[0]).hypot(cc[1] - c[1]) < 1e-3)
                    .min_by(|a, b| a.2.total_cmp(&b.2));
                let Some((edge, _, _)) = edge else { continue };
                // R8-A: a hole series' segments are holes of their own parts.
                let key = match &h.body {
                    Some(b) => format!("{}\u{1f}{b}", h.feature),
                    None => h.feature.clone(),
                };
                match index.get(key.as_str()) {
                    Some(&i) => {
                        let n = groups[i]["count"].as_u64().unwrap_or(1);
                        groups[i]["count"] = (n + 1).into();
                        if let Some(cs) = groups[i]["centers"].as_array_mut() {
                            cs.push(serde_json::json!(c));
                        }
                    }
                    None => {
                        index.insert(key, groups.len());
                        groups.push(serde_json::json!({
                            "feature": h.feature, "callout": h.callout, "spec": h.spec, "lines": h.callout_lines, "body": h.body,
                            "count": 1, "edge": edge, "center": c, "centers": [c],
                        }));
                    }
                }
            }
            if let Some(m) = &model {
                let taken: Vec<[f64; 2]> = groups
                    .iter()
                    .flat_map(|gr| gr["centers"].as_array().cloned().unwrap_or_default())
                    .filter_map(|c| Some([c[0].as_f64()?, c[1].as_f64()?]))
                    .collect();
                groups.extend(round_holes(m, &frame, g, &taken));
            }
            if !groups.is_empty() {
                out.insert(v.id.clone(), groups.into());
            }
        }
        out
    }
}

/// A round bore seen end-on: its centre in the view, radius, extent along
/// the view direction and the circle edge a leader points at.
struct RoundBore {
    centre: [f64; 2],
    r: f64,
    range: (f64, f64),
    edge: String,
}

/// Round holes a view looks down that no Hole feature made (a cut, a
/// sheet-metal or flat-pattern hole, an imported part): a cylindrical face
/// along the view, drawn as a whole ring, with empty space just inside its
/// radius and material just outside (a boss is the other way round; the
/// face's orientation flag cannot tell, as a cylinder's own axis may be
/// left-handed). One group per diameter, so a hole table gives each size a letter.
fn round_holes(
    m: &Model,
    frame: &ViewFrame,
    g: &ViewGeometry,
    taken: &[[f64; 2]],
) -> Vec<serde_json::Value> {
    use gc_core::standards::hole::{callout_lines, CalloutStyle, HoleSpec};
    let Ok(faces) = m.shape.faces() else {
        return Vec::new();
    };
    let whole = gc_drawing::autodim::whole_circles(g);
    let span = |lo: V3, hi: V3| {
        let ds: Vec<f64> = (0..8)
            .map(|i| {
                let p = [
                    if i & 1 == 0 { lo[0] } else { hi[0] },
                    if i & 2 == 0 { lo[1] } else { hi[1] },
                    if i & 4 == 0 { lo[2] } else { hi[2] },
                ];
                dot(p, frame.dir)
            })
            .collect();
        let min = ds.iter().copied().fold(f64::INFINITY, f64::min);
        let max = ds.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        (min, max)
    };
    let (part_lo, part_hi) = span(m.bbox.0, m.bbox.1);
    // Any direction across the view direction: a whole ring is a full turn, so every angle is on the face.
    let across = {
        let t = if frame.dir[0].abs() < 0.9 {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let u = cross(frame.dir, t);
        mul(u, 1.0 / dot(u, u).sqrt())
    };
    let mut cands: Vec<(RoundBore, [V3; 2])> = Vec::new();
    for f in faces {
        if f.surface != gc_occt::SurfaceType::Cylinder {
            continue;
        }
        let (Some(ax), Some(r)) = (f.axis, f.radius) else {
            continue;
        };
        if dot(ax.dir, frame.dir).abs() < 0.999 {
            continue;
        }
        let c = frame.project(ax.origin, g.origin);
        if taken
            .iter()
            .any(|t| (t[0] - c[0]).hypot(t[1] - c[1]) < 1e-3)
        {
            continue;
        }
        let ring = g.circles.iter().enumerate().find(|(i, (_, cc, cr))| {
            (cc[0] - c[0]).hypot(cc[1] - c[1]) < 1e-3
                && (cr - r).abs() < 1e-3
                && whole.get(*i).copied().unwrap_or(true)
        });
        let Some((_, (edge, _, _))) = ring else {
            continue;
        };
        let range = span(f.bbox.min, f.bbox.max);
        let mid = add(
            ax.origin,
            mul(
                frame.dir,
                (range.0 + range.1) / 2.0 - dot(ax.origin, frame.dir),
            ),
        );
        let eps = (r * 0.05).min(0.01);
        let bore = RoundBore {
            centre: c,
            r,
            range,
            edge: edge.clone(),
        };
        cands.push((
            bore,
            [
                add(mid, mul(across, r - eps)),
                add(mid, mul(across, r + eps)),
            ],
        ));
    }
    if cands.is_empty() {
        return Vec::new();
    }
    let probes: Vec<V3> = cands.iter().flat_map(|c| c.1).collect();
    let Ok(cls) = m.shape.classify_points(&probes) else {
        return Vec::new();
    };
    // One bore per centre: split halves and coaxial steps merge.
    let mut found: Vec<RoundBore> = Vec::new();
    for (k, (b, _)) in cands.into_iter().enumerate() {
        // Empty just inside the radius, material just outside: a hole, not a boss.
        if !(cls[2 * k] < 0 && cls[2 * k + 1] > 0) {
            continue;
        }
        let near = |e: &&mut RoundBore| {
            (e.centre[0] - b.centre[0]).hypot(e.centre[1] - b.centre[1]) < 1e-3
        };
        match found.iter_mut().find(near) {
            Some(e) if (e.r - b.r).abs() < 1e-6 => {
                e.range = (e.range.0.min(b.range.0), e.range.1.max(b.range.1));
            }
            // The smallest coaxial cylinder is the drill; a larger one is a counterbore.
            Some(e) if b.r < e.r => *e = b,
            Some(_) => {}
            None => found.push(b),
        }
    }
    let mut groups: Vec<serde_json::Value> = Vec::new();
    for RoundBore {
        centre: c,
        r,
        range: (lo, hi),
        edge,
    } in found
    {
        let d = (2.0 * r * 1000.0).round() / 1000.0;
        // Through when the bore runs the part's whole depth along the view; otherwise only the
        // diameter is said (the depth on a stepped part would read as a blind hole).
        let through = lo <= part_lo + 1e-3 && hi >= part_hi - 1e-3;
        let key = format!("round:{d}");
        if let Some(gr) = groups.iter_mut().find(|gr| gr["feature"] == key.as_str()) {
            let n = gr["count"].as_u64().unwrap_or(1) + 1;
            gr["count"] = n.into();
            if let Some(cs) = gr["centers"].as_array_mut() {
                cs.push(serde_json::json!(c));
            }
            continue;
        }
        let spec = HoleSpec {
            kind: "simple".into(),
            fit: "normal".into(),
            diameter: Some(d),
            through,
            ..Default::default()
        };
        let lines = callout_lines(&spec, 1, CalloutStyle::Iso);
        groups.push(serde_json::json!({
            "feature": key, "callout": lines.join(" · "), "spec": spec, "lines": lines,
            "count": 1, "edge": edge, "center": c, "centers": [c], "from_geometry": true,
        }));
    }
    // Counts are per diameter: repeat each group's callout with its count.
    for gr in &mut groups {
        let n = gr["count"].as_u64().unwrap_or(1) as u32;
        if let Ok(spec) = serde_json::from_value::<HoleSpec>(gr["spec"].clone()) {
            let lines = callout_lines(&spec, n, CalloutStyle::Iso);
            gr["callout"] = lines.join(" · ").into();
            gr["lines"] = lines.into();
        }
    }
    groups
}

impl OcctViews<'_> {
    /// R8-A: each non-section view's cosmetic threads (not tapped holes,
    /// whose callout carries the thread) as `{ text, at }`: the note and the
    /// view-local point on the thread's outline its leader points at.
    fn view_thread_notes(
        &self,
        sheet: &gc_drawing::Sheet,
        geoms: &HashMap<String, ViewGeometry>,
    ) -> serde_json::Map<String, serde_json::Value> {
        use gc_drawing::ViewKind;
        let mut out = serde_json::Map::new();
        for v in &sheet.views {
            if matches!(v.kind, ViewKind::Section { .. } | ViewKind::Detail { .. }) {
                continue;
            }
            let (Some(g), Some(src)) = (geoms.get(&v.id), source_of(sheet, &v.id)) else {
                continue;
            };
            let Ok(frame) = gc_drawing::view_frame(sheet, &v.id, Some(geoms)) else {
                continue;
            };
            let regens = self.regens.borrow();
            let Some(rg) = regens.get(&(src.tab.clone(), src.configuration.clone())) else {
                continue;
            };
            let notes: Vec<serde_json::Value> = rg
                .threads()
                .into_iter()
                .filter(|t| !rg.holes.iter().any(|h| h.feature == t.feature))
                .map(|t| {
                    let side = cross(t.axis_dir, frame.dir);
                    let l = dot(side, side).sqrt();
                    let u = if l > 1e-6 { [side[0] / l, side[1] / l, side[2] / l] } else { frame.up };
                    let mid = [0, 1, 2].map(|i| 0.5 * (t.start[i] + t.end[i]) + u[i] * t.face_radius);
                    serde_json::json!({ "text": t.note, "at": frame.project(mid, g.origin), "feature": t.feature })
                })
                .collect();
            if !notes.is_empty() {
                out.insert(v.id.clone(), notes.into());
            }
        }
        out
    }

    /// R7-B: each flat-pattern view's bend table (`{id, direction, angle, radius, allowance, length}` rows).
    fn bend_tables(&self, sheet: &gc_drawing::Sheet) -> serde_json::Map<String, serde_json::Value> {
        let mut out = serde_json::Map::new();
        for v in &sheet.views {
            let gc_drawing::ViewKind::Base { source, .. } = &v.kind else {
                continue;
            };
            if !source.flat {
                continue;
            }
            let regens = self.regens.borrow();
            let Some(rg) = regens.get(&(source.tab.clone(), source.configuration.clone())) else {
                continue;
            };
            let flat = rg
                .bodies
                .iter()
                .filter(|b| {
                    source
                        .part
                        .as_deref()
                        .is_none_or(|p| p.is_empty() || b.id == p || b.name == p)
                })
                .find_map(|b| b.sheet.as_ref().and_then(|s| s.model.flat.as_ref()));
            let Some(flat) = flat else { continue };
            let rows: Vec<serde_json::Value> = flat
                .bends
                .iter()
                .map(|b| serde_json::json!({ "id": b.id, "direction": b.direction, "angle": b.angle, "radius": b.radius, "allowance": b.allowance, "length": b.length }))
                .collect();
            out.insert(v.id.clone(), rows.into());
        }
        out
    }
}

/// The base view's source of view `id` (walking up parents).
fn source_of<'s>(sheet: &'s gc_drawing::Sheet, id: &str) -> Option<&'s SourceRef> {
    let mut cur = id;
    for _ in 0..=sheet.views.len() {
        let v = sheet.view(cur)?;
        match &v.kind {
            gc_drawing::ViewKind::Base { source, .. } => return Some(source),
            _ => cur = v.parent()?,
        }
    }
    None
}

impl ViewProvider for OcctViews<'_> {
    fn project(
        &self,
        source: &SourceRef,
        frame: &ViewFrame,
        options: &ProjectOptions,
    ) -> gc_drawing::Result<ViewGeometry> {
        let m = self.model(source, options.exploded.as_deref())?;
        let centre = mul(add(m.bbox.0, m.bbox.1), 0.5);
        if !options.broken_out.is_empty() {
            return self.broken_out(&m, frame, centre, options);
        }
        let mut g = self.hlr(
            &m,
            &m.shape,
            frame,
            centre,
            &HlrDraw {
                options,
                hidden: options.hidden,
                clip: None,
            },
            None,
        )?;
        if options.shaded {
            // A flat pattern keeps no bodies: its one sheet in the default look.
            let bodies: Vec<crate::shade::ShadeBody<'_>> = if m.bodies.is_empty() {
                vec![crate::shade::ShadeBody {
                    shape: &m.shape,
                    color: crate::shade::DEFAULT_RGB,
                    opacity: 1.0,
                }]
            } else {
                m.bodies
                    .iter()
                    .enumerate()
                    .map(|(i, (_, s))| crate::shade::ShadeBody {
                        shape: s,
                        color: m
                            .colors
                            .get(i)
                            .copied()
                            .unwrap_or(crate::shade::DEFAULT_RGB),
                        opacity: m.opacities.get(i).copied().unwrap_or(1.0),
                    })
                    .collect()
            };
            if bodies.iter().any(|b| b.opacity > 0.0) {
                let size = {
                    let d = [
                        m.bbox.1[0] - m.bbox.0[0],
                        m.bbox.1[1] - m.bbox.0[1],
                        m.bbox.1[2] - m.bbox.0[2],
                    ];
                    dot(d, d).sqrt()
                };
                match crate::shade::render_bodies(
                    &bodies,
                    frame,
                    centre,
                    size,
                    &crate::shade::ShadeOptions::default(),
                ) {
                    Some(img) => g.shade = Some(img),
                    None => g.notes.push(
                        "this view is too large to shade; it is drawn with lines only".into(),
                    ),
                }
            }
        }
        Ok(g)
    }

    fn section(
        &self,
        source: &SourceRef,
        frame: &ViewFrame,
        cut: &SectionCut,
        origin: [f64; 3],
        options: &ProjectOptions,
    ) -> gc_drawing::Result<ViewGeometry> {
        let m = self.model(source, options.exploded.as_deref())?;
        if !cut.pieces.is_empty() {
            return self.section_pieces(&m, frame, cut, origin, options);
        }
        let (lo, hi) = m.bbox;
        let size = (0..3).map(|i| hi[i] - lo[i]).fold(0.0, f64::max);
        let big = 4.0 * size + 10.0;
        let right = frame.right();
        let up = cross(cut.normal, right);
        // Keep the material on the far side of the plane (away from the viewer).
        let corner = add(cut.point, add(mul(right, -big), mul(up, -big)));
        let depth = cut.depth.filter(|d| *d > 0.0).unwrap_or(big);
        let keep = Shape::box_at(
            &Frame::with_x(corner, cut.normal, right),
            [2.0 * big, 2.0 * big, depth],
        )
        .map_err(perr)?;
        let mut section_names: Option<Names> = None;
        let mut shade_parts: Vec<(Shape, [u8; 3], f32)> = Vec::new();
        let kept = if m.bodies.len() > 1 {
            // Intersect each assembly body individually so touching/compound solids
            // do not cause OCCT BRepAlgoAPI_Common to fuse or drop cut faces.
            let mut cut_parts = Vec::with_capacity(m.bodies.len());
            // Names follow the bodies: the model's lists are the bodies' lists
            // end to end, and so are the edges and faces of the compound of
            // their kept halves.
            let mut names = Names {
                edges: Vec::new(),
                faces: Vec::new(),
            };
            let (mut e0, mut f0) = (0usize, 0usize);
            for (idx, (id, solid)) in m.bodies.iter().enumerate() {
                let e1 = e0 + solid.count(gc_occt::TopoKind::Edge);
                let f1 = f0 + solid.count(gc_occt::TopoKind::Face);
                let color = m
                    .colors
                    .get(idx)
                    .copied()
                    .unwrap_or(crate::shade::DEFAULT_RGB);
                let opacity = m.opacities.get(idx).copied().unwrap_or(1.0);
                if cut.leaves_whole(id) {
                    // Drawn whole with its own names: a pin or screw cut
                    // along its length says nothing and hides its shape.
                    names
                        .edges
                        .extend(m.edge_names.get(e0..e1).unwrap_or(&[]).iter().cloned());
                    names
                        .faces
                        .extend(m.face_names.get(f0..f1).unwrap_or(&[]).iter().cloned());
                    shade_parts.push((solid.clone(), color, opacity));
                    cut_parts.push(solid.clone());
                } else if let Ok(r) = solid.common(std::slice::from_ref(&keep)) {
                    if !r.shape.is_null() && r.shape.count(gc_occt::TopoKind::Face) > 0 {
                        let n = cut_names(
                            m.edge_names.get(e0..e1).unwrap_or(&[]),
                            m.face_names.get(f0..f1).unwrap_or(&[]),
                            &r,
                        );
                        names.edges.extend(n.edges);
                        names.faces.extend(n.faces);
                        shade_parts.push((r.shape.clone(), color, opacity));
                        cut_parts.push(r.shape);
                    }
                }
                (e0, f0) = (e1, f1);
            }
            if cut_parts.is_empty() {
                let s = m.shape.common(&[keep]).map_err(perr)?.shape;
                shade_parts.push((s.clone(), crate::shade::DEFAULT_RGB, 1.0));
                s
            } else {
                let kept = Shape::compound(&cut_parts).map_err(perr)?;
                // Only when the lists line up with the compound: a name on the
                // wrong edge is worse than no name.
                if names.edges.len() == kept.count(gc_occt::TopoKind::Edge)
                    && names.faces.len() == kept.count(gc_occt::TopoKind::Face)
                    && e0 == m.edge_names.len()
                    && f0 == m.face_names.len()
                {
                    section_names = Some(names);
                }
                kept
            }
        } else {
            let r = m.shape.common(&[keep]).map_err(perr)?;
            // One body: the kept half keeps the model's names, and the edges the
            // plane makes get names of their own, so a section can be dimensioned.
            section_names = Some(cut_names(&m.edge_names, &m.face_names, &r));
            let color = m
                .colors
                .first()
                .copied()
                .unwrap_or(crate::shade::DEFAULT_RGB);
            let opacity = m.opacities.first().copied().unwrap_or(1.0);
            shade_parts.push((r.shape.clone(), color, opacity));
            r.shape
        };
        // Hidden lines are omitted in sections by convention.
        let mut g = self.hlr(
            &m,
            &kept,
            frame,
            origin,
            &HlrDraw {
                options,
                hidden: false,
                clip: Some(cut),
            },
            section_names.as_ref(),
        )?;
        let plane = Frame::with_x(cut.point, cut.normal, right);
        let v_axis = cross(cut.normal, right);
        let to_view = |p: &[f64; 2]| {
            let world = add(cut.point, add(mul(right, p[0]), mul(v_axis, p[1])));
            frame.project(world, origin)
        };
        // One even-odd region per body (holes inside outer loops come out
        // right; touching bodies get their own hatch). A single body keeps
        // the unlabelled single region older readers expect.
        let per_body: Vec<(String, &Shape)> = if m.bodies.len() > 1 {
            m.bodies.iter().map(|(id, s)| (id.clone(), s)).collect()
        } else {
            vec![(
                m.bodies.first().map(|b| b.0.clone()).unwrap_or_default(),
                &m.shape,
            )]
        };
        let size = (0..3).map(|i| hi[i] - lo[i]).fold(0.0, f64::max);
        let mut cut_loops: Vec<Polyline> = Vec::new();
        for (body, solid) in per_body {
            if m.bodies.len() > 1 && cut.leaves_whole(&body) {
                continue;
            }
            let (loops, open) = cap_loops(solid.section(&plane).map_err(perr)?, size, &to_view);
            if open > 0 {
                g.notes.push(format!(
                    "{open} section wire(s) of {} did not close and are not hatched",
                    if body.is_empty() { "the part" } else { &body }
                ));
            }
            if !loops.is_empty() {
                cut_loops.extend(loops.iter().cloned());
                g.hatch.push(loops);
                g.hatch_bodies.push(body);
            }
        }
        // Guarantee section cut perimeter lines appear as visible outlines even
        // when compound HLR omits shared/coplanar cut edges on assemblies.
        if m.bodies.len() > 1 {
            ensure_section_outlines(&mut g.visible, &cut_loops, (size * 1e-4).max(0.02));
        }
        if m.bodies.len() <= 1 {
            // Older readers see exactly what they did before: no body ids.
            g.hatch_bodies.clear();
        }
        if options.shaded {
            let shade_bodies: Vec<crate::shade::ShadeBody<'_>> = shade_parts
                .iter()
                .map(|(shape, color, opacity)| crate::shade::ShadeBody {
                    shape,
                    color: *color,
                    opacity: *opacity,
                })
                .collect();
            if shade_bodies.iter().any(|b| b.opacity > 0.0) {
                let d = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
                let diag = dot(d, d).sqrt();
                let planes = [(cut.point, cut.normal)];
                let shade_opts = crate::shade::ShadeOptions {
                    section_planes: &planes,
                };
                match crate::shade::render_bodies(&shade_bodies, frame, origin, diag, &shade_opts) {
                    Some(img) => g.shade = Some(img),
                    None => g.notes.push(
                        "this view is too large to shade; it is drawn with lines only".into(),
                    ),
                }
            }
        }
        Ok(g)
    }

    fn plane(&self, source: &SourceRef, name: &str) -> Option<([f64; 3], [f64; 3])> {
        let m = self.model(source, None).ok()?;
        m.planes
            .iter()
            .find(|(n, ..)| n == name || n.strip_prefix("plane:") == Some(name))
            .or_else(|| {
                let bare = name.strip_prefix("plane:").unwrap_or(name);
                m.planes.iter().find(|(n, ..)| n == bare)
            })
            .map(|(_, p, n)| (*p, *n))
    }
}

/// Closed section wires as view polygons; a wire whose ends meet within
/// 1e-6 of the model size is closed. Returns the loops and how many wires
/// stayed open (reported, never filled).
fn cap_loops(
    wires: Vec<gc_occt::SectionWire>,
    size: f64,
    to_view: &dyn Fn(&[f64; 2]) -> [f64; 2],
) -> (Vec<Polyline>, usize) {
    let tol = (size * 1e-6).max(1e-7);
    let mut open = 0;
    let mut loops = Vec::new();
    for w in wires {
        if w.points.len() < 3 {
            continue;
        }
        let (a, b) = (w.points[0], w.points[w.points.len() - 1]);
        let meets = (a[0] - b[0]).hypot(a[1] - b[1]) <= tol;
        if !w.closed && !meets {
            open += 1;
            continue;
        }
        loops.push(w.points.iter().map(to_view).collect());
    }
    (loops, open)
}

/// Add any section cut perimeter segments that HLR omitted from `visible`.
fn ensure_section_outlines(visible: &mut Vec<Polyline>, loops: &[Polyline], tol: f64) {
    let seg_covered = |p: [f64; 2], vis: &[Polyline]| -> bool {
        let tol2 = tol * tol;
        vis.iter().any(|pl| {
            pl.windows(2).any(|w| {
                let (u, v) = (w[0], w[1]);
                let dx = v[0] - u[0];
                let dy = v[1] - u[1];
                let len2 = dx * dx + dy * dy;
                let t = if len2 < 1e-18 {
                    0.0
                } else {
                    (((p[0] - u[0]) * dx + (p[1] - u[1]) * dy) / len2).clamp(0.0, 1.0)
                };
                let qx = u[0] + t * dx - p[0];
                let qy = u[1] + t * dy - p[1];
                qx * qx + qy * qy <= tol2
            })
        })
    };
    let existing_count = visible.len();
    for l in loops {
        if l.len() < 2 {
            continue;
        }
        let mut chain: Option<Polyline> = None;
        for i in 0..l.len() {
            let a = l[i];
            let b = l[(i + 1) % l.len()];
            if (a[0] - b[0]).hypot(a[1] - b[1]) <= 1e-6 {
                continue;
            }
            let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
            if seg_covered(mid, &visible[..existing_count]) {
                if let Some(c) = chain.take() {
                    if c.len() >= 2 {
                        visible.push(c);
                    }
                }
            } else {
                match &mut chain {
                    Some(c) => c.push(b),
                    None => chain = Some(vec![a, b]),
                }
            }
        }
        if let Some(c) = chain.take() {
            if c.len() >= 2 {
                visible.push(c);
            }
        }
    }
}

/// A unit vector perpendicular to `n`.
fn any_perp(n: V3) -> V3 {
    let a = if n[0].abs() < 0.9 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let c = cross(n, a);
    let l = dot(c, c).sqrt();
    mul(c, 1.0 / l)
}

impl OcctViews<'_> {
    /// The model inside a half-space, as a box `big` on a side.
    fn half_box(h: &HalfSpace, big: f64) -> Result<Shape, DrawingError> {
        let x = any_perp(h.normal);
        let y = cross(h.normal, x);
        let corner = add(h.point, add(mul(x, -big), mul(y, -big)));
        Shape::box_at(
            &Frame::with_x(corner, h.normal, x),
            [2.0 * big, 2.0 * big, big],
        )
        .map_err(perr)
    }

    /// Stepped and aligned sections (gc_drawing::cutpath): each piece is the
    /// model inside its bounds and behind its plane, revolved when it is an
    /// aligned arm; their union is drawn without lines at the seams, and each
    /// plane's cut face is hatched within its own bounds.
    fn section_pieces(
        &self,
        m: &Model,
        frame: &ViewFrame,
        cut: &SectionCut,
        origin: V3,
        options: &ProjectOptions,
    ) -> Result<ViewGeometry, DrawingError> {
        let (lo, hi) = m.bbox;
        let size = (0..3).map(|i| hi[i] - lo[i]).fold(0.0, f64::max);
        let big = 4.0 * size + 10.0;
        let mut kept: Vec<Shape> = Vec::new();
        let mut loops: Vec<Polyline> = Vec::new();
        let mut open = 0usize;
        for piece in &cut.pieces {
            let mut slab = m.shape.clone();
            for b in &piece.bounds {
                slab = slab.common(&[Self::half_box(b, big)?]).map_err(perr)?.shape;
            }
            let mut body = slab.clone();
            for h in piece
                .keep(cut.depth)
                .iter()
                .filter(|h| !piece.bounds.contains(h))
            {
                body = body.common(&[Self::half_box(h, big)?]).map_err(perr)?.shape;
            }
            if let Some(r) = piece.revolve {
                body = body.rotated(r.pivot, r.axis, r.angle).map_err(perr)?;
            }
            if !body.is_null() && body.bounding_box().ok().flatten().is_some() {
                kept.push(body);
            }
            let x = any_perp(piece.plane.normal);
            let v_axis = cross(piece.plane.normal, x);
            let plane = Frame::with_x(piece.plane.point, piece.plane.normal, x);
            let (pf, po) = piece.projection(frame, origin);
            for w in slab.section(&plane).map_err(perr)? {
                if !w.closed || w.points.len() < 3 {
                    if w.points.len() >= 3 {
                        open += 1;
                    }
                    continue;
                }
                loops.push(
                    w.points
                        .iter()
                        .map(|p| {
                            let world =
                                add(piece.plane.point, add(mul(x, p[0]), mul(v_axis, p[1])));
                            pf.project(world, po)
                        })
                        .collect(),
                );
            }
        }
        if kept.is_empty() {
            return Err(DrawingError::Provider(
                "the cutting line does not cross the part".into(),
            ));
        }
        let union = if kept.len() == 1 {
            kept[0].clone()
        } else {
            let first = kept[0].clone();
            let fused = first.fuse(&kept[1..]).map_err(perr)?.shape;
            // One face per plane across the seams, so no stray edges remain there.
            fused.unify().unwrap_or(fused)
        };
        let mut g = self.hlr(
            m,
            &union,
            frame,
            origin,
            &HlrDraw {
                options,
                hidden: false,
                clip: Some(cut),
            },
            None,
        )?;
        gc_drawing::cutpath::drop_seam_lines(&mut g, frame, origin, &cut.seams);
        if !loops.is_empty() {
            g.hatch.push(loops);
        }
        if open > 0 {
            g.notes.push(format!(
                "{open} section wire(s) did not close and are not hatched"
            ));
        }
        if options.shaded {
            let color = m
                .colors
                .first()
                .copied()
                .unwrap_or(crate::shade::DEFAULT_RGB);
            let opacity = m.opacities.first().copied().unwrap_or(1.0);
            if opacity > 0.0 {
                let d = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
                let diag = dot(d, d).sqrt();
                let planes: Vec<(V3, V3)> = cut
                    .pieces
                    .iter()
                    .map(|p| match p.revolve {
                        Some(r) => (r.pivot, frame.dir),
                        None => (p.plane.point, p.plane.normal),
                    })
                    .collect();
                let shade_opts = crate::shade::ShadeOptions {
                    section_planes: &planes,
                };
                let body = [crate::shade::ShadeBody {
                    shape: &union,
                    color,
                    opacity,
                }];
                match crate::shade::render_bodies(&body, frame, origin, diag, &shade_opts) {
                    Some(img) => g.shade = Some(img),
                    None => g.notes.push(
                        "this view is too large to shade; it is drawn with lines only".into(),
                    ),
                }
            }
        }
        Ok(g)
    }
}

/// Geometry for every view on `sheet_id` of the drawing tab `tab_id`.
pub fn sheet_geometry(
    doc: &Document,
    drawing: &gc_drawing::Drawing,
    sheet_id: &str,
) -> Result<HashMap<String, ViewGeometry>, String> {
    let sheet = drawing
        .sheets
        .iter()
        .find(|s| s.id == sheet_id)
        .ok_or_else(|| format!("sheet `{sheet_id}` not found"))?;
    let views = OcctViews::new(doc);
    gc_drawing::compute_sheet_geometry(sheet, &views).map_err(|e| e.to_string())
}

/// JSON entry point for the server: `{ "views": { id: ViewGeometry }, "bboxes": [[min, max] | null] }`.
/// `holes` maps view id → hole groups seen end-on in that view
/// (`{feature, callout, spec, count, edge, center}`), for automatic callouts.
/// `section_areas` maps each section view id → material area per body
/// ([`gc_drawing::section::SectionArea`]).
/// `drawing` is a [`gc_drawing::Drawing`]; `sheet_id` selects the sheet whose
/// views are computed (none: only bounding boxes); `sources` are
/// [`SourceRef`]s whose model bounding boxes the caller needs for layout; an
/// assembly source may also carry `"exploded"` (as a view's) for the box of
/// the exploded assembly.
pub fn views_json(
    doc: &Document,
    drawing: &serde_json::Value,
    sheet_id: Option<&str>,
    sources: &[serde_json::Value],
) -> Result<serde_json::Value, String> {
    let provider = OcctViews::new(doc);
    let mut views = serde_json::Map::new();
    let mut holes = serde_json::Map::new();
    let mut bend_tables = serde_json::Map::new();
    let mut thread_notes = serde_json::Map::new();
    let mut section_areas = serde_json::Map::new();
    if let Some(sid) = sheet_id {
        let d: gc_drawing::Drawing =
            serde_json::from_value(drawing.clone()).map_err(|e| format!("invalid drawing: {e}"))?;
        let sheet = d
            .sheets
            .iter()
            .find(|s| s.id == sid)
            .ok_or_else(|| format!("sheet `{sid}` not found"))?;
        let g = gc_drawing::compute_sheet_geometry(sheet, &provider).map_err(|e| e.to_string())?;
        holes = provider.view_holes(sheet, &g);
        thread_notes = provider.view_thread_notes(sheet, &g); // R8-A
        bend_tables = provider.bend_tables(sheet);
        for (k, v) in &g {
            if !v.hatch.is_empty() {
                section_areas.insert(
                    k.clone(),
                    serde_json::json!(gc_drawing::section::section_areas(v)),
                );
            }
        }
        for (k, v) in g {
            views.insert(k, serde_json::to_value(v).map_err(|e| e.to_string())?);
        }
    }
    let bboxes: Vec<serde_json::Value> = sources
        .iter()
        .map(|s| {
            let exploded = s.get("exploded").and_then(|v| v.as_str());
            serde_json::from_value::<SourceRef>(s.clone())
                .ok()
                .and_then(|s| provider.bbox_exploded(&s, exploded).ok())
                .map_or(serde_json::Value::Null, |b| serde_json::json!(b))
        })
        .collect();
    Ok(
        serde_json::json!({ "views": views, "bboxes": bboxes, "holes": holes, "bend_tables": bend_tables, "thread_notes": thread_notes, "section_areas": section_areas }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arc(c: [f64; 2], r: f64, from: f64, to: f64) -> Polyline {
        (0..=8)
            .map(|i| {
                let t = from + (to - from) * i as f64 / 8.0;
                [c[0] + r * t.cos(), c[1] + r * t.sin()]
            })
            .collect()
    }

    #[test]
    fn densify_rounds_holes_and_leaves_arcs_open() {
        use std::f64::consts::{FRAC_PI_2, TAU};
        let hole = arc([10.0, 10.0], 3.0, 0.0, TAU);
        let end = arc([70.0, 30.0], 30.0, -FRAC_PI_2, FRAC_PI_2);
        let mut g = ViewGeometry {
            visible: vec![hole.clone(), end.clone()],
            edges: vec![("hole".into(), hole), ("end".into(), end.clone())],
            circles: vec![
                ("hole".into(), [10.0, 10.0], 3.0),
                ("end".into(), [70.0, 30.0], 30.0),
            ],
            ..ViewGeometry::default()
        };
        densify_circles(&mut g);
        // The hole's 8-gon became a dense ring; the rounded end kept its half arc.
        assert!(g
            .visible
            .iter()
            .any(|pl| pl.len() == 73 && on_circle(pl, [10.0, 10.0], 3.0)));
        assert!(g.visible.contains(&end));
        assert!(!g
            .visible
            .iter()
            .any(|pl| pl.len() == 73 && on_circle(pl, [70.0, 30.0], 30.0)));
    }

    /// Section views carry no edge names: a fillet's quarter arc (the rounded
    /// corner of the cut) must not become a ring across the hatch, while a
    /// hole HLR drew as a coarse polygon, or not at all, still does.
    #[test]
    fn densify_without_edge_names_judges_by_sweep() {
        use std::f64::consts::{FRAC_PI_2, TAU};
        let fillet = arc([10.0, 10.0], 9.0, 0.0, FRAC_PI_2);
        let hole = arc([50.0, 10.0], 3.0, 0.0, TAU);
        let mut g = ViewGeometry {
            visible: vec![fillet.clone(), hole],
            circles: vec![
                ("c1".into(), [10.0, 10.0], 9.0),
                ("c2".into(), [50.0, 10.0], 3.0),
                ("c3".into(), [90.0, 10.0], 2.0),
            ],
            ..ViewGeometry::default()
        };
        densify_circles(&mut g);
        assert!(g.visible.contains(&fillet));
        let ring = |c: [f64; 2], r: f64| {
            g.visible
                .iter()
                .any(|pl| pl.len() == 73 && on_circle(pl, c, r))
        };
        assert!(!ring([10.0, 10.0], 9.0));
        assert!(ring([50.0, 10.0], 3.0));
        assert!(ring([90.0, 10.0], 2.0));
    }

    /// An arc HLR drew hidden only (a slot's rounded cut seen from above) is
    /// not a hole it skipped: it used to come out as a whole visible circle.
    #[test]
    fn densify_leaves_hidden_arcs_alone() {
        use std::f64::consts::FRAC_PI_2;
        let behind = arc([10.0, 10.0], 24.0, 0.0, FRAC_PI_2);
        let mut g = ViewGeometry {
            hidden: vec![behind.clone()],
            circles: vec![("c1".into(), [10.0, 10.0], 24.0)],
            ..ViewGeometry::default()
        };
        densify_circles(&mut g);
        assert!(g.hidden.contains(&behind));
        assert!(g.visible.is_empty(), "no ring added");
    }
}
