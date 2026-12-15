//! R7-B: the sheet-metal features that fold material: edge flange and hem,
//! sketched bend, jog, and Convert to sheet metal.
//!
//! Every bend is made the same way: the flat strip it replaces (its bend
//! allowance wide) is wrapped onto the bend cylinder (`Shape::sheet_wrap`),
//! and what lies past it is moved by the fold's rigid motion. So a flat
//! pattern of the result gives back exactly the flat the feature folded.

use super::super::{
    add, cross, dot, edge_names, norm, occ, perr, propagate, scale, sub, BodyKind, FlangeInfo,
    Params, Regen, SheetMetal, R,
};
use super::{outside_setback, Check, Model, Rules};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;
use gc_occt::ops::{rotation_matrix, translation_matrix, IDENTITY};
use gc_occt::{BooleanOp, BooleanOptions, Frame, Profile, Shape, SurfaceType, TopoKind};

type V3 = [f64; 3];

const FUZZY: BooleanOptions = BooleanOptions {
    fuzzy: Some(1e-6),
    parallel: true,
};

/// A sheet-local frame: origin on side A, `s` across the bend (towards what
/// moves), `w` along it, `n` side A's outward normal; depth `h ≤ 0` below side A.
#[derive(Debug, Clone, Copy)]
struct Loc {
    o: V3,
    s: V3,
    w: V3,
    n: V3,
}

impl Loc {
    fn new(o: V3, s: V3, n: V3) -> Loc {
        let n = norm(n);
        let s = norm(sub(s, scale(n, dot(s, n))));
        Loc {
            o,
            s,
            w: cross(n, s),
            n,
        }
    }
    fn at(&self, s: f64, w: f64, h: f64) -> V3 {
        add(
            add(add(self.o, scale(self.s, s)), scale(self.w, w)),
            scale(self.n, h),
        )
    }
    fn local(&self, p: V3) -> V3 {
        let d = sub(p, self.o);
        [dot(d, self.s), dot(d, self.w), dot(d, self.n)]
    }
    fn cuboid(&self, s: [f64; 2], w: [f64; 2], h: [f64; 2]) -> R<Shape> {
        occ(Shape::box_at(
            &Frame::with_x(self.at(s[0], w[0], h[0]), self.n, self.s),
            [s[1] - s[0], w[1] - w[0], h[1] - h[0]],
        ))
    }
    fn rect(&self, s: [f64; 2], w: [f64; 2]) -> R<Shape> {
        occ(Profile::new(Frame::with_x(self.o, self.n, self.s))
            .with_rect([s[0], w[0]], [s[1], w[1]])
            .face())
    }
    fn disc(&self, s: f64, w: f64, radius: f64, t: f64) -> R<Shape> {
        let f = Frame::new(self.at(s, w, -t - 1e-3), self.n);
        occ(Shape::cylinder(radius, t + 2e-3, Some(&f)))
    }
}

/// One bend in a sheet-local frame: it starts at `s0` (flat), inner radius `r`.
#[derive(Debug, Clone, Copy)]
struct Bend {
    s0: f64,
    r: f64,
    t: f64,
    rn: f64,
    theta: f64,
    up: bool,
}

impl Bend {
    fn ba(&self) -> f64 {
        self.theta * self.rn
    }
}

fn mat_mul(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut m = [0.0; 16];
    for i in 0..4 {
        for j in 0..4 {
            m[i * 4 + j] = (0..4).map(|k| a[i * 4 + k] * b[k * 4 + j]).sum();
        }
    }
    m
}

fn apply(m: &[f64; 16], p: V3) -> V3 {
    [0, 1, 2].map(|i| m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3])
}

fn apply_dir(m: &[f64; 16], d: V3) -> V3 {
    [0, 1, 2].map(|i| m[i * 4] * d[0] + m[i * 4 + 1] * d[1] + m[i * 4 + 2] * d[2])
}

/// Where flat material past bend `b` goes: back by the allowance, then
/// turned about the bend axis.
fn fold_matrix(loc: &Loc, b: &Bend) -> R<[f64; 16]> {
    let (pt, dir) = if b.up {
        (loc.at(b.s0, 0.0, b.r), scale(loc.w, -1.0))
    } else {
        (loc.at(b.s0, 0.0, -(b.r + b.t)), loc.w)
    };
    let rot = occ(rotation_matrix(pt, dir, b.theta))?;
    Ok(mat_mul(&rot, &translation_matrix(scale(loc.s, -b.ba()))))
}

/// The bend solid of side-A strip `faces`, placed by `place` (flat → folded so far).
fn wrap(loc: &Loc, b: &Bend, faces: &Shape, place: &[f64; 16]) -> R<Shape> {
    let o = loc.at(b.s0, 0.0, 0.0);
    let flat = Frame::with_x(o, loc.n, loc.s);
    let bend = Frame::with_x(
        apply(place, o),
        apply_dir(place, loc.n),
        apply_dir(place, loc.s),
    );
    occ(faces.sheet_wrap(&flat, &bend, b.r, b.t, b.rn, b.up))
}

fn piece_names(fid: &str, tag: &str, shape: &Shape) -> Vec<String> {
    (0..shape.count(TopoKind::Face))
        .map(|i| format!("{fid}.{tag}.{i}"))
        .collect()
}

fn common_volume(a: &Shape, b: &Shape) -> f64 {
    a.boolean(BooleanOp::Common, std::slice::from_ref(b), &FUZZY)
        .ok()
        .and_then(|r| r.shape.volume().ok())
        .unwrap_or(0.0)
}

/// Where a bend starts relative to its line, by Position.
fn line_start(position: &str, r: f64, t: f64, theta: f64, ba: f64) -> R<f64> {
    let half = (theta.min(std::f64::consts::FRAC_PI_2) / 2.0).tan();
    Ok(match position {
        "" | "centerline" => -ba / 2.0,
        "material_inside" => -(r + t) * half,
        "material_outside" => -r * half,
        "bend_outside" => 0.0,
        other => return Err(format!("unknown bend position `{other}`")),
    })
}

/// One edge of an edge flange, resolved.
struct Edge {
    loc: Loc,
    len: f64,
    trim: f64,
    /// Outer face offset from the edge (90° flanges): −trim + r + t.
    dout: f64,
    bend: Bend,
    plate: f64,
    bend_w: [f64; 2],
    plate_w: [f64; 2],
    /// Ends reached as given (no corner changed them): trims may run a hair past.
    free: [bool; 2],
    offsets: [f64; 2],
    ename: String,
    ends: [V3; 2],
    miters: Vec<(V3, V3)>,
}

/// Intersects lines `(P - p1)·n1 = 0` and `(P - p2)·n2 = 0` in the plane spanned by unit
/// vectors `n1` and `n2`, returning the point with zero displacement orthogonal to both.
fn solve_lines_2d(p1: V3, n1: V3, c1: f64, n2: V3, c2: f64) -> Option<V3> {
    let uv = dot(n1, n2);
    let det = 1.0 - uv * uv;
    if det < 1e-6 {
        return None;
    }
    let x1 = (c1 - c2 * uv) / det;
    let x2 = (c2 - c1 * uv) / det;
    Some(add(add(p1, scale(n1, x1)), scale(n2, x2)))
}

fn end_dir(e: &Edge, end: usize) -> V3 {
    if end == 0 {
        scale(e.loc.w, -1.0)
    } else {
        e.loc.w
    }
}

fn set_edge_end(e: &mut Edge, end: usize, bend_d: f64, plate_d: f64) {
    if end == 0 {
        e.bend_w[0] = -bend_d;
        e.plate_w[0] = -plate_d;
    } else {
        e.bend_w[1] = e.len + bend_d;
        e.plate_w[1] = e.len + plate_d;
    }
    e.free[end] = false;
}

fn slice_miters(
    mut shape: Shape,
    miters: &[(V3, V3)],
    along: V3,
    gap: f64,
    through: f64,
) -> R<Shape> {
    let big = through * 2.0;
    for &(c, u) in miters {
        let off = add(c, scale(u, -gap / 2.0));
        let mut x = cross(u, along);
        if len3(x) < 1e-9 {
            let alt = if u[0].abs() < 0.9 {
                [1.0, 0.0, 0.0]
            } else {
                [0.0, 1.0, 0.0]
            };
            x = cross(u, alt);
        }
        let x = norm(x);
        let corner = add(add(off, scale(x, -big)), scale(cross(u, x), -big));
        let half = occ(Shape::box_at(
            &Frame::with_x(corner, u, x),
            [2.0 * big, 2.0 * big, big],
        ))?;
        shape = occ(shape.boolean(BooleanOp::Cut, std::slice::from_ref(&half), &FUZZY))?.shape;
    }
    Ok(shape)
}

/// Fuses `pieces` into `base`, falling back to sequential piece-by-piece union if a single
/// multi-tool boolean drops base volume on self-colliding corner overlaps.
fn fuse_sheet_pieces(base: &Shape, groups: &[Vec<Shape>]) -> R<Shape> {
    let base_vol = base.volume().unwrap_or(0.0);
    let all: Vec<Shape> = groups.iter().flat_map(|g| g.iter().cloned()).collect();
    let res = occ(base.boolean(BooleanOp::Fuse, &all, &FUZZY))?;
    let vr = res.shape.volume().unwrap_or(0.0);
    if base_vol <= 1e-6 || vr >= 0.5 * base_vol {
        return Ok(res.shape);
    }
    let mut cur = base.clone();
    for g in groups {
        if g.is_empty() {
            continue;
        }
        if let Ok(step) = cur.boolean(BooleanOp::Fuse, g, &FUZZY) {
            if step.shape.volume().unwrap_or(0.0) >= 0.5 * base_vol {
                cur = step.shape;
                continue;
            }
        }
        for s in g {
            let step = occ(cur.boolean(BooleanOp::Fuse, std::slice::from_ref(s), &FUZZY))?;
            if step.shape.volume().unwrap_or(0.0) < 0.5 * base_vol {
                return Err(
                    "the flange/hem boolean union lost base geometry; use open offsets or miter corners"
                        .into(),
                );
            }
            cur = step.shape;
        }
    }
    Ok(cur)
}

fn fuse_with_history(
    base: &Shape,
    base_names: &[String],
    pieces: &[(usize, Shape, Vec<String>)],
    edges_len: usize,
    fid: &str,
) -> R<(Shape, Vec<String>)> {
    let base_vol = base.volume().unwrap_or(0.0);
    let shapes: Vec<Shape> = pieces.iter().map(|x| x.1.clone()).collect();
    let res = occ(base.boolean(BooleanOp::Fuse, &shapes, &FUZZY))?;
    if base_vol <= 1e-6 || res.shape.volume().unwrap_or(0.0) >= 0.5 * base_vol {
        let mut inputs: Vec<&[String]> = vec![base_names];
        for pc in pieces {
            inputs.push(&pc.2);
        }
        return Ok((res.shape.clone(), propagate(&res, &inputs, &[], fid, "gen")));
    }
    // Retry incrementally per edge group so colliding hems/flanges cannot silently discard base.
    let mut groups: Vec<Vec<Shape>> = vec![Vec::new(); edges_len];
    let mut group_names: Vec<Vec<Vec<String>>> = vec![Vec::new(); edges_len];
    for pc in pieces {
        groups[pc.0].push(pc.1.clone());
        group_names[pc.0].push(pc.2.clone());
    }
    let _ = fuse_sheet_pieces(base, &groups)?;
    let mut cur = base.clone();
    let mut cur_names = base_names.to_vec();
    for (ei, g) in groups.iter().enumerate() {
        for (pi, s) in g.iter().enumerate() {
            let step = occ(cur.boolean(BooleanOp::Fuse, std::slice::from_ref(s), &FUZZY))?;
            if step.shape.volume().unwrap_or(0.0) < 0.5 * base_vol {
                return Err(
                    "the flange/hem boolean union lost base geometry; use open offsets or miter corners"
                        .into(),
                );
            }
            let pnames = &group_names[ei][pi];
            cur_names = propagate(&step, &[&cur_names, pnames], &[], fid, "gen");
            cur = step.shape;
        }
    }
    Ok((cur, cur_names))
}

impl Regen {
    /// Edge flange and hem.
    pub(in crate::regen) fn sheet_flange(
        &mut self,
        f: &Feature,
        p: &Params<'_>,
    ) -> R<Option<String>> {
        let fid = f.id.as_str();
        let hem = f.kind == "hem";
        let length = p.length("length").map_err(perr)?;
        if length <= 0.0 {
            return Err("flange length must be positive".into());
        }
        let theta_deg = if hem {
            180.0
        } else {
            p.angle("angle").map_err(perr)?
        };
        if !(theta_deg > 0.0 && theta_deg <= 180.0) {
            return Err(format!(
                "flange angle {theta_deg}° must be more than 0° and at most 180°"
            ));
        }
        let theta = theta_deg.to_radians();
        let refs = p.required_refs("edges").map_err(perr)?.to_vec();
        let mut bi_all = None;
        let mut edges: Vec<Edge> = Vec::new();
        // A face stands for its edges, as in Fillet: a sheet face for its outer edges, a
        // thickness face for its edge on the fixed side.
        let mut targets: Vec<(usize, u32)> = Vec::new();
        for r in &refs {
            match parse_ref(r) {
                Ref::Face(_) => {
                    let (bi, fi) = self
                        .find_face(r)
                        .ok_or_else(|| format!("face `{r}` no longer exists — reselect it"))?;
                    let found = self.flange_edges_of_face(bi, fi)?;
                    if found.is_empty() {
                        return Err(format!(
                            "`{r}` has no outer straight edge of the sheet to flange"
                        ));
                    }
                    for e in found {
                        if !targets.contains(&(bi, e)) {
                            targets.push((bi, e));
                        }
                    }
                }
                _ => {
                    let t = self
                        .find_edge(r)
                        .ok_or_else(|| format!("edge `{r}` no longer exists — reselect it (sheet_metal_info lists the sheet's edges)"))?;
                    if !targets.contains(&t) {
                        targets.push(t);
                    }
                }
            }
        }
        for (bi, ei) in targets {
            if bi_all.is_some_and(|b| b != bi) {
                return Err(
                    "the edges of one flange must be on one part; add a flange per part".into(),
                );
            }
            bi_all = Some(bi);
            let sheet = self.bodies[bi].sheet.clone().ok_or(
                "flanges need a sheet-metal part (Sheet metal base, or Convert to sheet metal)",
            )?;
            if sheet.model.unfolded_by.is_some() {
                return Err("the part is unfolded: add Fold before adding flanges".into());
            }
            let t = sheet.thickness;
            let shape = &self.bodies[bi].shape;
            let eds = occ(shape.edges())?;
            let ed = &eds[ei as usize];
            let e_dir = ed.direction.ok_or("flange edges must be straight")?;
            let fds = occ(shape.faces())?;
            let (m, s, _) = super::edge_faces_of(shape, &fds, &eds, ei, e_dir, t, sheet.frame.n).ok_or(
                "pick an outer edge of the sheet, between a flat face and a thickness face (t wide); sheet_metal_info lists them",
            )?;
            let probe = Loc::new(ed.start, s, m);
            let (o, other) = if dot(e_dir, probe.w) >= 0.0 {
                (ed.start, ed.end)
            } else {
                (ed.end, ed.start)
            };
            let loc = Loc::new(o, s, m);
            let len = ed.length;
            let radius = if hem {
                p.length("gap").map_err(perr)?.max(0.0) / 2.0 + 1e-3
            } else {
                p.length_opt("radius")
                    .map_err(perr)?
                    .unwrap_or(sheet.bend_radius)
            };
            if radius < 0.0 {
                return Err("bend radius cannot be negative".into());
            }
            let rn = radius + sheet.k_factor * t;
            if rn <= 1e-9 {
                return Err("a bend needs a radius or a K-factor above 0".into());
            }
            let half = (theta.min(std::f64::consts::FRAC_PI_2) / 2.0).tan();
            let trim = match p.choice("position") {
                "" | "bend_outside" => 0.0,
                "material_outside" => radius * half,
                "material_inside" => (radius + t) * half,
                other => return Err(format!("unknown flange position `{other}`")),
            };
            let plate = length - outside_setback(radius, t, theta);
            let offsets = if !hem && p.choice("extent") == "offsets" {
                [
                    p.length("start_offset").map_err(perr)?,
                    p.length("end_offset").map_err(perr)?,
                ]
            } else {
                [0.0, 0.0]
            };
            let w = [offsets[0], len - offsets[1]];
            if w[1] - w[0] < 1e-6 {
                return Err(format!(
                    "the offsets ({} and {} mm) leave nothing of the {len:.2} mm edge",
                    offsets[0], offsets[1]
                ));
            }
            let enames = edge_names(&self.bodies[bi]);
            edges.push(Edge {
                loc,
                len,
                trim,
                dout: -trim + radius + t,
                bend: Bend {
                    s0: -trim,
                    r: radius,
                    t,
                    rn,
                    theta,
                    up: !p.bool("flip"),
                },
                plate,
                bend_w: w,
                plate_w: w,
                free: [offsets[0] == 0.0, offsets[1] == 0.0],
                offsets,
                ename: enames.get(ei as usize).cloned().unwrap_or_default(),
                ends: [o, other],
                miters: vec![],
            });
        }
        let bi = bi_all.ok_or("pick at least one edge")?;
        let sheet = self.bodies[bi].sheet.clone().expect("sheet");
        let t = sheet.thickness;
        // Reject selecting both opposite edges of the same t-thick face (which spawns two
        // opposing colliding flanges in one feature).
        for i in 0..edges.len() {
            for j in (i + 1)..edges.len() {
                if dot(edges[i].loc.s, edges[j].loc.s) > 0.9999
                    && dot(edges[i].loc.n, edges[j].loc.n) < -0.9999
                {
                    let d = sub(edges[j].loc.o, edges[i].loc.o);
                    if dot(d, edges[i].loc.s).abs() < 1e-3 * t.max(1.0)
                        && (dot(d, edges[i].loc.n) + t).abs() < 1e-3 * t.max(1.0)
                    {
                        let p0 = dot(sub(edges[j].ends[0], edges[i].ends[0]), edges[i].loc.w);
                        let p1 = dot(sub(edges[j].ends[1], edges[i].ends[0]), edges[i].loc.w);
                        let (lo, hi) = (p0.min(p1), p0.max(p1));
                        if hi.min(edges[i].len) - lo.max(0.0) > 1e-3 {
                            return Err(format!(
                                "edges `{}` and `{}` lie on opposite sides of the same thickness face; select only one side per edge",
                                edges[i].ename, edges[j].ename
                            ));
                        }
                    }
                }
            }
        }
        let rules = sheet.model.rules.clone();
        let mut notes: Vec<String> = Vec::new();
        if edges.iter().any(|e| e.plate < -1e-9) {
            notes.push(format!(
                "a length of {length} mm is less than the bend's outside setback, so only the bend is made"
            ));
        }

        // Corners between flanges or hems of this feature.
        let corner_raw = p.choice("corner");
        let corner = if hem {
            match corner_raw {
                "" | "open" => "open",
                "miter" => "miter",
                other => return Err(format!("unknown hem corner `{other}`")),
            }
        } else if corner_raw.is_empty() {
            "open"
        } else {
            corner_raw
        };
        let gap_param = if hem { "corner_gap" } else { "gap" };
        let gap = if matches!(corner, "closed" | "miter") {
            p.length_opt(gap_param)
                .map_err(perr)?
                .unwrap_or(0.2)
                .max(0.0)
        } else {
            0.0
        };
        if hem {
            if corner == "miter" {
                let hem_reach = 3.0 * t + 2.0 * edges[0].bend.r + gap + 1.0;
                for i in 0..edges.len() {
                    for j in (i + 1)..edges.len() {
                        if dot(edges[i].loc.s, edges[j].loc.s) <= 0.999
                            || dot(edges[i].loc.w, edges[j].loc.w).abs() >= 0.999
                        {
                            continue;
                        }
                        let ni = if edges[i].bend.up {
                            edges[i].loc.n
                        } else {
                            scale(edges[i].loc.n, -1.0)
                        };
                        let nj = if edges[j].bend.up {
                            edges[j].loc.n
                        } else {
                            scale(edges[j].loc.n, -1.0)
                        };
                        let mut matched: Option<(usize, usize, V3)> = None;
                        for ei in 0..2 {
                            for ej in 0..2 {
                                if edges[i].offsets[ei] != 0.0 || edges[j].offsets[ej] != 0.0 {
                                    continue;
                                }
                                let (a, b) = (edges[i].ends[ei], edges[j].ends[ej]);
                                if dot(sub(b, a), edges[i].loc.s).abs() > 1e-3 {
                                    continue;
                                }
                                let Some(vc) = solve_lines_2d(a, ni, 0.0, nj, dot(sub(b, a), nj))
                                else {
                                    continue;
                                };
                                if len3(sub(vc, a)) < hem_reach && len3(sub(vc, b)) < hem_reach {
                                    matched = Some((ei, ej, vc));
                                    break;
                                }
                            }
                            if matched.is_some() {
                                break;
                            }
                        }
                        let Some((ei, ej, vc)) = matched else {
                            continue;
                        };
                        let d_hem = 2.0 * edges[i].bend.r + t;
                        let c_in = solve_lines_2d(vc, ni, d_hem, nj, d_hem).unwrap_or(vc);
                        let wi = end_dir(&edges[i], ei);
                        let wj = end_dir(&edges[j], ej);
                        let (ai, aj) = (edges[i].ends[ei], edges[j].ends[ej]);
                        let ri = dot(sub(vc, ai), wi).max(dot(sub(c_in, ai), wi)) + 0.5;
                        let rj = dot(sub(vc, aj), wj).max(dot(sub(c_in, aj), wj)) + 0.5;
                        set_edge_end(&mut edges[i], ei, ri, ri);
                        set_edge_end(&mut edges[j], ej, rj, rj);
                        let mut u = norm(sub(nj, ni));
                        let mid_i = add(edges[i].loc.o, scale(edges[i].loc.w, edges[i].len * 0.5));
                        if dot(sub(mid_i, vc), u) > 0.0 {
                            u = scale(u, -1.0);
                        }
                        edges[i].miters.push((vc, u));
                        edges[j].miters.push((vc, scale(u, -1.0)));
                    }
                }
            }
        } else {
            let mut corners: Vec<(usize, usize, usize, usize)> = Vec::new();
            for i in 0..edges.len() {
                for j in (i + 1)..edges.len() {
                    if dot(edges[i].loc.n, edges[j].loc.n) <= 0.999 {
                        continue;
                    }
                    for ei in 0..2 {
                        for ej in 0..2 {
                            let (a, b) = (edges[i].ends[ei], edges[j].ends[ej]);
                            if len3(sub(a, b)) < 1e-6
                                && dot(edges[i].loc.w, edges[j].loc.w).abs() < 0.999
                                && edges[i].offsets[ei] == 0.0
                                && edges[j].offsets[ej] == 0.0
                            {
                                corners.push((i, ei, j, ej));
                            }
                        }
                    }
                }
            }
            let right = (theta - std::f64::consts::FRAC_PI_2).abs() < 1e-6;
            if !corners.is_empty() && !right && corner == "closed" {
                notes.push("closed corners need 90° flanges; the corners are left open".into());
            }
            let eff_corner = if right || corner == "miter" {
                corner
            } else {
                "open"
            };
            let sin_th = theta.sin().max(1e-9);
            let mut corner_relief_cuts: Vec<(usize, usize, f64)> = Vec::new();
            for &(i, ei, j, ej) in &corners {
                let (ti, tj, di, dj) = (edges[i].trim, edges[j].trim, edges[i].dout, edges[j].dout);
                let (si, sj) = (edges[i].loc.s, edges[j].loc.s);
                let wi = end_dir(&edges[i], ei);
                let wj = end_dir(&edges[j], ej);
                let v = edges[i].ends[ei];
                let p_trim = solve_lines_2d(v, si, -ti, sj, -tj);
                let bend_di = p_trim.map_or(-tj, |p| dot(sub(p, v), wi));
                let bend_dj = p_trim.map_or(-ti, |p| dot(sub(p, v), wj));
                corner_relief_cuts.push((i, ei, (-bend_di).max(0.0)));
                match eff_corner {
                    "closed" => {
                        let p_out = solve_lines_2d(v, si, di, sj, dj);
                        let p_step = solve_lines_2d(v, si, di - t - gap, sj, dj);
                        let pd_i = p_out.map_or(dj, |p| dot(sub(p, v), wi));
                        let pd_j = p_step.map_or(di - t - gap, |p| dot(sub(p, v), wj));
                        set_edge_end(&mut edges[i], ei, bend_di, pd_i);
                        set_edge_end(&mut edges[j], ej, bend_dj, pd_j);
                    }
                    "miter" => {
                        let fm_i = fold_matrix(&edges[i].loc, &edges[i].bend)?;
                        let fm_j = fold_matrix(&edges[j].loc, &edges[j].bend)?;
                        let up = edges[i].bend.up;
                        let h_out = if up { -t } else { 0.0 };
                        let h_in = if up { 0.0 } else { -t };
                        let s_start = edges[i].bend.s0 + edges[i].bend.ba();
                        let s_tip = s_start + edges[i].plate.max(0.0);
                        let wn_i = norm(apply_dir(
                            &fm_i,
                            if up {
                                scale(edges[i].loc.n, -1.0)
                            } else {
                                edges[i].loc.n
                            },
                        ));
                        let wn_j = norm(apply_dir(
                            &fm_j,
                            if up {
                                scale(edges[j].loc.n, -1.0)
                            } else {
                                edges[j].loc.n
                            },
                        ));
                        let base_n = edges[i].loc.n;
                        let xsect = |ei_k: &Edge, ej_k: &Edge, s: f64, h: f64| -> Option<V3> {
                            let fmi = fold_matrix(&ei_k.loc, &ei_k.bend).ok()?;
                            let fmj = fold_matrix(&ej_k.loc, &ej_k.bend).ok()?;
                            let pi = apply(&fmi, ei_k.loc.at(s, 0.0, h));
                            let pj = apply(&fmj, ej_k.loc.at(s, 0.0, h));
                            let zh = dot(sub(pi, v), base_n);
                            let ci = (dot(sub(pi, v), wn_i) - zh * dot(wn_i, base_n)) / sin_th;
                            let cj = (dot(sub(pj, v), wn_j) - zh * dot(wn_j, base_n)) / sin_th;
                            let p2 = solve_lines_2d(v, si, ci, sj, cj)?;
                            Some(add(p2, scale(base_n, zh)))
                        };
                        let c_out0 = xsect(&edges[i], &edges[j], s_start, h_out);
                        let pts: Vec<V3> = [
                            c_out0,
                            xsect(&edges[i], &edges[j], s_tip, h_out),
                            xsect(&edges[i], &edges[j], s_start, h_in),
                            xsect(&edges[i], &edges[j], s_tip, h_in),
                        ]
                        .into_iter()
                        .flatten()
                        .collect();
                        let c = c_out0.unwrap_or_else(|| add(add(v, scale(si, di)), scale(sj, dj)));
                        let pd_i = pts
                            .iter()
                            .map(|p| dot(sub(*p, v), wi))
                            .fold(f64::MIN, f64::max)
                            .max(bend_di);
                        let pd_j = pts
                            .iter()
                            .map(|p| dot(sub(*p, v), wj))
                            .fold(f64::MIN, f64::max)
                            .max(bend_dj);
                        let pad = if right { 0.0 } else { 0.5 };
                        set_edge_end(&mut edges[i], ei, bend_di, pd_i + pad);
                        set_edge_end(&mut edges[j], ej, bend_dj, pd_j + pad);
                        let mut u = norm(sub(wn_j, wn_i));
                        let mid_i = apply(
                            &fm_i,
                            edges[i].loc.at(
                                s_start + 0.5 * edges[i].plate.max(0.0),
                                0.5 * edges[i].len,
                                h_in,
                            ),
                        );
                        if dot(sub(mid_i, c), u) > 0.0 {
                            u = scale(u, -1.0);
                        }
                        edges[i].miters.push((c, u));
                        edges[j].miters.push((c, scale(u, -1.0)));
                    }
                    _ => {
                        set_edge_end(&mut edges[i], ei, bend_di, bend_di);
                        set_edge_end(&mut edges[j], ej, bend_dj, bend_dj);
                    }
                }
            }

            // Cut the base: trims, bend reliefs, corner reliefs (moved inside flange branch below).
            let _ = corner_relief_cuts;
        }

        // Cut the base: trims, bend reliefs, corner reliefs.
        let eps = 1e-4;
        let through = self.through_length();
        let mut cuts: Vec<Shape> = Vec::new();
        let rw = if rules.relief == "tear" {
            (t / 10.0).min(0.1)
        } else {
            rules.relief_ratio * t
        };
        let rd = if rules.relief == "tear" {
            0.0
        } else {
            rules.relief_ratio * t
        };
        for e in &edges {
            if e.trim > 1e-9 {
                let w0 = if e.free[0] && e.offsets[0] == 0.0 {
                    -eps
                } else {
                    e.bend_w[0]
                };
                let w1 = if e.free[1] && e.offsets[1] == 0.0 {
                    e.len + eps
                } else {
                    e.bend_w[1]
                };
                let cut_box = e.loc.cuboid([-e.trim, 0.01], [w0, w1], [-t - 0.01, 0.01])?;
                let cut_box = if hem && !e.miters.is_empty() {
                    slice_miters(cut_box, &e.miters, e.loc.w, gap, through)?
                } else {
                    cut_box
                };
                cuts.push(cut_box);
            }
            // Bend relief where a bend ends inside sheet material (partial offset flange,
            // internal hole/cutout rim, or concave corner step).
            if rules.relief != "none" && rw > 1e-9 {
                for end in 0..2 {
                    let needs = if !hem && e.offsets[end] > 1e-9 {
                        if e.trim > 1e-9 {
                            true
                        } else {
                            let delta = (0.25 * t).max(0.05);
                            let (pa, pb) = if end == 0 {
                                (e.bend_w[0] - delta, e.bend_w[0] - 1e-3)
                            } else {
                                (e.bend_w[1] + 1e-3, e.bend_w[1] + delta)
                            };
                            let probe = e.loc.cuboid(
                                [-1e-3, e.bend.ba() + 1e-3],
                                [pa, pb],
                                [-t + 1e-3, -1e-3],
                            )?;
                            common_volume(&self.bodies[bi].shape, &probe) > 1e-7
                        }
                    } else if e.free[end] {
                        let delta = (0.25 * t).max(0.05);
                        let (pa, pb) = if end == 0 {
                            (e.bend_w[0] - delta, e.bend_w[0] - 1e-3)
                        } else {
                            (e.bend_w[1] + 1e-3, e.bend_w[1] + delta)
                        };
                        let s_lo = e.bend.s0.min(-1e-3) - 1e-3;
                        let s_hi = (e.bend.s0 + e.bend.ba()).max(1e-3);
                        let probe = e.loc.cuboid([s_lo, s_hi], [pa, pb], [-t + 1e-3, -1e-3])?;
                        common_volume(&self.bodies[bi].shape, &probe) > 1e-7
                    } else {
                        false
                    };
                    if !needs {
                        continue;
                    }
                    let (wa, wb) = if end == 0 {
                        (e.bend_w[0] - rw, e.bend_w[0])
                    } else {
                        (e.bend_w[1], e.bend_w[1] + rw)
                    };
                    let (sa, sb, arc_s) = if e.trim > 1e-9 {
                        let deep = e.trim + rd;
                        (-deep, 0.01, -deep + rw / 2.0)
                    } else {
                        let reach = e.bend.ba() + rd;
                        (-0.01, reach, reach - rw / 2.0)
                    };
                    if rules.relief == "obround" {
                        let (ca, cb) = if e.trim > 1e-9 {
                            (arc_s, sb)
                        } else {
                            (sa, arc_s)
                        };
                        cuts.push(e.loc.cuboid([ca, cb], [wa, wb], [-t - 0.01, 0.01])?);
                        cuts.push(e.loc.disc(arc_s, (wa + wb) / 2.0, rw / 2.0, t)?);
                    } else {
                        cuts.push(e.loc.cuboid([sa, sb], [wa, wb], [-t - 0.01, 0.01])?);
                    }
                }
            }
        }
        let corner_relief = match p.choice("corner_relief") {
            "" | "rules" => rules.corner_relief.as_str(),
            c => c,
        };
        let mut corner_checks: Vec<Check> = Vec::new();
        if !hem {
            for i in 0..edges.len() {
                for j in (i + 1)..edges.len() {
                    if dot(edges[i].loc.n, edges[j].loc.n) <= 0.999 {
                        continue;
                    }
                    for ei in 0..2 {
                        for ej in 0..2 {
                            let (a, b) = (edges[i].ends[ei], edges[j].ends[ej]);
                            if len3(sub(a, b)) >= 1e-6
                                || dot(edges[i].loc.w, edges[j].loc.w).abs() >= 0.999
                                || edges[i].offsets[ei] != 0.0
                                || edges[j].offsets[ej] != 0.0
                            {
                                continue;
                            }
                            let (e, tj) = (&edges[i], edges[j].trim);
                            if e.trim <= 1e-9 || tj <= 1e-9 {
                                continue;
                            }
                            if corner_relief == "none" {
                                let mut c = Check::new(
                                    "relief_missing",
                                    format!(
                                        "The corner where the flanges on `{}` and `{}` meet has no corner relief: the corner of the base ({:.2} × {:.2} mm) is caught between the two bends and tears when folded.",
                                        e.ename, edges[j].ename, e.trim, tj
                                    ),
                                    "Set Corner relief to square, round or tear (on the flange, or in the sheet rules).",
                                );
                                c.feature = Some(fid.to_string());
                                c.at = Some(sheet.frame.to_plane(e.ends[ei]));
                                corner_checks.push(c);
                                continue;
                            }
                            let back = if ei == 0 {
                                e.bend_w[0].max(0.0)
                            } else {
                                (e.len - e.bend_w[1]).max(0.0)
                            };
                            let cs = if corner_relief == "square" {
                                rules.corner_relief_size
                            } else {
                                0.0
                            };
                            let (wa, wb, wc) = if ei == 0 {
                                (-eps - 0.01, back + cs, back)
                            } else {
                                (e.len - back - cs, e.len + 0.01, e.len - back)
                            };
                            cuts.push(e.loc.cuboid(
                                [-e.trim - cs, 0.01],
                                [wa, wb],
                                [-t - 0.01, 0.01],
                            )?);
                            if corner_relief == "round" {
                                let rr = if rules.corner_relief_size > 0.0 {
                                    rules.corner_relief_size
                                } else {
                                    t
                                };
                                cuts.push(e.loc.disc(-e.trim, wc, rr, t)?);
                            }
                        }
                    }
                }
            }
        }
        let body_faces = self.bodies[bi].faces.clone();
        let (base, base_names) = if cuts.is_empty() {
            (self.bodies[bi].shape.clone(), body_faces)
        } else {
            let res = occ(self.bodies[bi].shape.boolean(BooleanOp::Cut, &cuts, &FUZZY))?;
            let n = propagate(&res, &[&body_faces], &[], fid, "relief");
            (res.shape, n)
        };

        // The folded flanges or hems.
        let mut pieces: Vec<(usize, Shape, Vec<String>)> = Vec::new();
        for (k, e) in edges.iter().enumerate() {
            let b = &e.bend;
            let strip = e.loc.rect([b.s0, b.s0 + b.ba()], e.bend_w)?;
            let mut bend = wrap(&e.loc, b, &strip, &IDENTITY)?;
            if hem && !e.miters.is_empty() {
                bend = slice_miters(bend, &e.miters, e.loc.w, gap, through)?;
            }
            let names = piece_names(fid, &format!("bend.{}", e.ename), &bend);
            pieces.push((k, bend, names));
            if e.plate > 1e-6 && e.plate_w[1] - e.plate_w[0] > 1e-6 {
                let s0 = b.s0 + b.ba();
                let flat = e.loc.cuboid([s0, s0 + e.plate], e.plate_w, [-t, 0.0])?;
                let mut plate = occ(flat.transform(&fold_matrix(&e.loc, b)?))?.shape;
                if !e.miters.is_empty() {
                    plate = slice_miters(plate, &e.miters, e.loc.w, gap, through)?;
                }
                let names = piece_names(fid, &format!("flange.{}", e.ename), &plate);
                pieces.push((k, plate, names));
            }
        }
        // Collisions: a new piece inside the part or inside another flange.
        let mut checks: Vec<Check> = corner_checks;
        for a in 0..pieces.len() {
            let v = common_volume(&pieces[a].1, &base);
            if v > 1e-6 {
                checks.push(collision(fid, &edges[pieces[a].0].ename, "the part", v));
            }
            for b in (a + 1)..pieces.len() {
                if pieces[a].0 == pieces[b].0 {
                    continue;
                }
                let v = common_volume(&pieces[a].1, &pieces[b].1);
                if v > 1e-6 {
                    checks.push(collision(
                        fid,
                        &edges[pieces[a].0].ename,
                        "another flange of this feature",
                        v,
                    ));
                }
            }
        }
        let (fused, names) = fuse_with_history(&base, &base_names, &pieces, edges.len(), fid)?;
        let body = &mut self.bodies[bi];
        body.shape = fused;
        body.faces = names;
        if let Some(sm) = body.sheet.as_mut() {
            for e in &edges {
                sm.flanges.push(FlangeInfo {
                    a: sm.frame.to_plane(e.ends[0]),
                    b: sm.frame.to_plane(e.ends[1]),
                    angle_deg: theta_deg,
                    length,
                });
            }
            sm.model.checks.extend(checks.iter().cloned());
        }
        notes.extend(checks.iter().map(|c| c.message.clone()));
        Ok((!notes.is_empty()).then(|| notes.join("; ")))
    }

    /// The edges a face stands for in a flange (see `sheet_flange`).
    fn flange_edges_of_face(&self, bi: usize, fi: u32) -> R<Vec<u32>> {
        let b = &self.bodies[bi];
        let sm = b.sheet.as_ref().ok_or(
            "flanges need a sheet-metal part (Sheet metal base, or Convert to sheet metal)",
        )?;
        let shape = &b.shape;
        let fds = occ(shape.faces())?;
        let eds = occ(shape.edges())?;
        let mut out = Vec::new();
        for ei in occ(shape.edges_of_face(fi))? {
            let ed = &eds[ei as usize];
            let Some(dir) = ed.direction else { continue };
            let Some((n, _, sheet_face)) =
                super::edge_faces_of(shape, &fds, &eds, ei, dir, sm.thickness, sm.frame.n)
            else {
                continue;
            };
            if sheet_face == fi {
                // A sheet face: its outer boundary only, not the rims of its holes.
                let outer = occ(occ(shape.face(fi))?.outer_wire().and_then(|w| w.edges()))?;
                if outer.iter().any(|o| len3(sub(o.mid, ed.mid)) < 1e-6) {
                    out.push(ei);
                }
            } else if dot(n, sm.frame.n) > 0.0 || out.is_empty() {
                // A thickness face: the edge on the fixed side.
                out.retain(|_| false);
                out.push(ei);
            }
        }
        Ok(out)
    }

    /// The sheet, side-A frame and line of a sketched bend or jog.
    fn bend_line(&self, p: &Params<'_>) -> R<(usize, Loc, SheetMetal)> {
        let r = p.required_refs("line").map_err(perr)?[0].clone();
        let (a, d) = match parse_ref(&r) {
            Ref::SketchLine { sketch, entity } => {
                let sk = self
                    .sketches
                    .get(sketch)
                    .ok_or("the bend line's sketch is missing (suppressed?)")?;
                sk.line_axis(entity)
                    .ok_or("the bend line must be a sketch line")?
            }
            Ref::Edge(_) => {
                let (o, d) = self.axis(&r)?;
                (o, d)
            }
            _ => return Err("the bend line must be a sketch line drawn on the sheet".into()),
        };
        let dir = norm(d);
        for (bi, b) in self.bodies.iter().enumerate() {
            let Some(sm) = &b.sheet else { continue };
            if sm.model.unfolded_by.is_some() {
                continue;
            }
            for fd in b.face_descriptors() {
                let (SurfaceType::Plane, Some(n)) = (fd.surface, fd.normal) else {
                    continue;
                };
                if dot(n, dir).abs() > 1e-6 || dot(sub(a, fd.centroid), n).abs() > 1e-5 {
                    continue;
                }
                let s = cross(dir, n);
                return Ok((bi, Loc::new(a, s, n), sm.clone()));
            }
        }
        Err("draw the bend line in a sketch on a flat face of a sheet-metal part (no sheet face lies in the line's plane)".into())
    }

    /// Orient `loc.s` towards the side that moves (the smaller, unless flipped).
    fn moving_side(&self, bi: usize, loc: Loc, flip: bool) -> R<Loc> {
        let big = self.through_length() * 2.0;
        let shape = &self.bodies[bi].shape;
        let plus = common_volume(shape, &loc.cuboid([0.0, big], [-big, big], [-big, big])?);
        let minus = common_volume(shape, &loc.cuboid([-big, 0.0], [-big, big], [-big, big])?);
        if plus < 1e-9 || minus < 1e-9 {
            return Err("the bend line does not cross the sheet: draw it across the face".into());
        }
        let towards_plus = (plus <= minus) != flip;
        Ok(if towards_plus {
            loc
        } else {
            Loc::new(loc.o, scale(loc.s, -1.0), loc.n)
        })
    }

    /// Fold the body along parallel bends (flat → folded); the first piece stays.
    fn fold_lines(&mut self, fid: &str, bi: usize, loc: &Loc, bends: &[Bend]) -> R<()> {
        let big = self.through_length() * 2.0;
        let shape = self.bodies[bi].shape.clone();
        let faces = self.bodies[bi].faces.clone();
        let t = bends[0].t;
        let cut = |s: [f64; 2]| -> R<Option<(Shape, Vec<String>)>> {
            let slab = loc.cuboid(s, [-big, big], [-big, big])?;
            let res = occ(shape.boolean(BooleanOp::Common, std::slice::from_ref(&slab), &FUZZY))?;
            if res.shape.count(TopoKind::Face) == 0 || res.shape.volume().unwrap_or(0.0) <= 1e-9 {
                return Ok(None);
            }
            let n = propagate(&res, &[&faces, &[]], &[], fid, "cut");
            Ok(Some((res.shape, n)))
        };
        let mut parts: Vec<(Shape, Vec<String>)> = Vec::new();
        let mut place = IDENTITY;
        let mut from = -big;
        for (k, b) in bends.iter().enumerate() {
            if b.s0 < from - 1e-9 {
                return Err("the bends overlap: make the jog offset larger".into());
            }
            if let Some((s, n)) = cut([from, b.s0])? {
                parts.push(moved(fid, &s, &n, &place, k > 0)?);
            }
            let strip = cut([b.s0, b.s0 + b.ba()])?
                .ok_or("the bend line does not cross the sheet")?
                .0;
            for v in occ(strip.vertices())? {
                let h = loc.local(v)[2];
                if h > 1e-5 || h < -t - 1e-5 {
                    return Err("the bend crosses a flange or wall of the part: a sketched bend must cross one flat of the sheet only".into());
                }
            }
            let top: Vec<Shape> = occ(strip.faces())?
                .iter()
                .filter(|d| {
                    d.normal.is_some_and(|m| dot(m, loc.n) > 0.9999)
                        && loc.local(d.centroid)[2].abs() < 1e-6
                })
                .filter_map(|d| strip.face(d.index).ok())
                .collect();
            if top.is_empty() {
                return Err("the bend strip has no face on the sketch side of the sheet".into());
            }
            let bend = wrap(loc, b, &occ(Shape::compound(&top))?, &place)?;
            let n = piece_names(fid, &format!("bend{k}"), &bend);
            parts.push((bend, n));
            place = mat_mul(&place, &fold_matrix(loc, b)?);
            from = b.s0 + b.ba();
        }
        if let Some((s, n)) = cut([from, big])? {
            parts.push(moved(fid, &s, &n, &place, true)?);
        }
        let first = parts.remove(0);
        let tools: Vec<Shape> = parts.iter().map(|x| x.0.clone()).collect();
        let res = occ(first.0.boolean(BooleanOp::Fuse, &tools, &FUZZY))?;
        let mut inputs: Vec<&[String]> = vec![&first.1];
        for pc in &parts {
            inputs.push(&pc.1);
        }
        let names = propagate(&res, &inputs, &[], fid, "gen");
        self.bodies[bi].shape = res.shape;
        self.bodies[bi].faces = names;
        Ok(())
    }

    pub(super) fn sketched_bend(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let (bi, loc, sm) = self.bend_line(p)?;
        let loc = self.moving_side(bi, loc, p.bool("flip_side"))?;
        let theta = p.angle("angle").map_err(perr)?.to_radians();
        if !(theta > 0.0 && theta <= std::f64::consts::PI) {
            return Err("the bend angle must be more than 0° and at most 180°".into());
        }
        let t = sm.thickness;
        let r = p
            .length_opt("radius")
            .map_err(perr)?
            .unwrap_or(sm.bend_radius);
        let rn = r + sm.k_factor * t;
        let ba = theta * rn;
        let s0 = line_start(p.choice("position"), r, t, theta, ba)?;
        let bend = Bend {
            s0,
            r,
            t,
            rn,
            theta,
            up: !p.bool("flip"),
        };
        self.fold_lines(&f.id, bi, &loc, &[bend])?;
        Ok(None)
    }

    pub(super) fn jog(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let (bi, loc, sm) = self.bend_line(p)?;
        let loc = self.moving_side(bi, loc, p.bool("flip_side"))?;
        let theta = p.angle("angle").map_err(perr)?.to_radians();
        if !(theta > 1e-6 && theta < std::f64::consts::PI - 1e-6) {
            return Err("the jog angle must be between 0° and 180°".into());
        }
        let t = sm.thickness;
        let r = p
            .length_opt("radius")
            .map_err(perr)?
            .unwrap_or(sm.bend_radius);
        let rn = r + sm.k_factor * t;
        let ba = theta * rn;
        let s0 = line_start(p.choice("position"), r, t, theta, ba)?;
        let up = !p.bool("flip");
        let offset = p.length("offset").map_err(perr)?;
        let h_same = match p.choice("offset_type") {
            "" | "outside" => offset - t,
            "inside" => offset + t,
            "same_side" => offset,
            other => return Err(format!("unknown offset type `{other}`")),
        };
        let b1 = Bend {
            s0,
            r,
            t,
            rn,
            theta,
            up,
        };
        // The rise of side A past both bends is linear in the flat between them.
        let rise = |m: f64| -> R<f64> {
            let b2 = Bend {
                s0: s0 + ba + m,
                up: !up,
                ..b1
            };
            let place = mat_mul(&fold_matrix(&loc, &b1)?, &fold_matrix(&loc, &b2)?);
            let q = apply(&place, loc.at(b2.s0 + ba + 1.0, 0.0, 0.0));
            Ok(dot(sub(q, loc.o), loc.n).abs())
        };
        let (h0, h1) = (rise(0.0)?, rise(1.0)?);
        let m = (h_same - h0) / (h1 - h0);
        if m < -1e-9 {
            return Err(format!(
                "an offset of {offset} mm is too small for two {:.0}° bends of radius {r} mm in {t} mm sheet; the smallest is {:.3} mm (measured {})",
                theta.to_degrees(),
                match p.choice("offset_type") {
                    "inside" => h0 - t,
                    "same_side" => h0,
                    _ => h0 + t,
                },
                match p.choice("offset_type") {
                    "" => "outside",
                    x => x,
                }
            ));
        }
        let b2 = Bend {
            s0: s0 + ba + m.max(0.0),
            up: !up,
            ..b1
        };
        self.fold_lines(&f.id, bi, &loc, &[b1, b2])?;
        Ok(None)
    }

    pub(super) fn convert_sheet_metal(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let r0 = Self::first_ref(p, "fixed_face")?;
        let (bi, f0) = self
            .find_face(r0)
            .ok_or_else(|| format!("face `{r0}` no longer exists — reselect it"))?;
        if self.bodies[bi].sheet.is_some() {
            return Err("this part is already sheet metal".into());
        }
        let shape = self.bodies[bi].shape.clone();
        let fds = occ(shape.faces())?;
        let d0 = &fds[f0 as usize];
        let (SurfaceType::Plane, Some(n0)) = (d0.surface, d0.normal) else {
            return Err("the fixed face must be flat".into());
        };
        let overlap = |a: &gc_occt::FaceDescriptor, b: &gc_occt::FaceDescriptor, pad: f64| {
            (0..3).all(|k| {
                a.bbox.min[k] <= b.bbox.max[k] + pad && b.bbox.min[k] <= a.bbox.max[k] + pad
            })
        };
        let t = match p.length_opt("thickness").map_err(perr)? {
            Some(t) => t,
            None => fds
                .iter()
                .filter(|d| {
                    d.surface == SurfaceType::Plane
                        && d.normal.is_some_and(|m| dot(m, n0) < -0.9999)
                })
                .map(|d| dot(sub(d0.centroid, d.centroid), n0))
                .filter(|&x| x > 1e-6)
                .fold(f64::MAX, f64::min),
        };
        if !(t > 0.0 && t < f64::MAX) {
            return Err(
                "no face behind the fixed face to measure the thickness from; type the thickness"
                    .into(),
            );
        }
        let r = p.length("bend_radius").map_err(perr)?;
        if r <= 0.0 {
            return Err("the bend radius must be more than 0 to unfold".into());
        }
        let k = p.scalar("k_factor").map_err(perr)?;
        if !(0.0..=1.0).contains(&k) {
            return Err(format!("K-factor {k} must be between 0 and 1"));
        }
        let gap = p.length("gap").map_err(perr)?.max(0.0);
        let twin = |i: usize| -> Option<usize> {
            let a = &fds[i];
            let na = a.normal?;
            (a.surface == SurfaceType::Plane).then_some(())?;
            fds.iter().position(|b| {
                b.surface == SurfaceType::Plane
                    && b.normal.is_some_and(|nb| dot(nb, na) < -0.9999)
                    && (dot(sub(a.centroid, b.centroid), na) - t).abs() < 1e-5
                    && overlap(a, b, t + 1e-3)
            })
        };
        let ef = occ(shape.edge_faces())?;
        let eds = occ(shape.edges())?;
        // Side A: the fixed face and the walls it reaches across edges.
        let mut side_a = vec![f0 as usize];
        let mut k_ = 0;
        while k_ < side_a.len() {
            let fi = side_a[k_];
            k_ += 1;
            for e in occ(shape.edges_of_face(fi as u32))? {
                for &g in &ef[e as usize] {
                    let g = g as usize;
                    if !side_a.contains(&g) && twin(g).is_some() {
                        side_a.push(g);
                    }
                }
            }
        }
        let a_edge = |a: usize, b: usize| -> Option<usize> {
            ef.iter().position(|fs| {
                fs.len() == 2 && fs.contains(&(a as u32)) && fs.contains(&(b as u32))
            })
        };
        let twin_of_a: Vec<(usize, usize)> = side_a
            .iter()
            .filter_map(|&a| twin(a).map(|b| (a, b)))
            .collect();
        let side_of = |b: usize| twin_of_a.iter().find(|x| x.1 == b).map(|x| x.0);
        let mut user_rips: Vec<usize> = Vec::new();
        for rr in p.refs("rips") {
            let (rb, re) = self
                .find_edge(rr)
                .ok_or_else(|| format!("rip edge `{rr}` no longer exists — reselect it"))?;
            if rb != bi {
                return Err("rip edges must be on the part being converted".into());
            }
            let fs = &ef[re as usize];
            if fs.len() != 2 {
                return Err(format!("rip edge `{rr}` is not between two faces"));
            }
            let (x, y) = (fs[0] as usize, fs[1] as usize);
            let e = if side_a.contains(&x) && side_a.contains(&y) {
                Some(re as usize)
            } else {
                match (side_of(x), side_of(y)) {
                    (Some(a), Some(b)) => a_edge(a, b),
                    _ => None,
                }
            };
            user_rips.push(
                e.ok_or_else(|| format!("rip edge `{rr}` is not between two walls of the sheet"))?,
            );
        }
        // Bends: a spanning tree of the walls from the fixed face; other wall joints are ripped.
        let sharp = |e: usize| -> Option<(usize, usize)> {
            let fs = &ef[e];
            if fs.len() != 2 || eds[e].direction.is_none() {
                return None;
            }
            let (x, y) = (fs[0] as usize, fs[1] as usize);
            let (nx, ny) = (fds[x].normal?, fds[y].normal?);
            (side_a.contains(&x) && side_a.contains(&y) && dot(nx, ny) < 0.9999).then_some((x, y))
        };
        let mut reached = vec![f0 as usize];
        let mut bends: Vec<usize> = Vec::new();
        let mut q = 0;
        while q < reached.len() {
            let fi = reached[q];
            q += 1;
            for e in occ(shape.edges_of_face(fi as u32))? {
                let e = e as usize;
                if user_rips.contains(&e) {
                    continue;
                }
                if let Some((x, y)) = sharp(e) {
                    let g = if x == fi { y } else { x };
                    if !reached.contains(&g) {
                        reached.push(g);
                        bends.push(e);
                    }
                }
            }
        }
        let rips: Vec<usize> = (0..eds.len())
            .filter(|e| sharp(*e).is_some() && !bends.contains(e))
            .collect();
        if bends.is_empty() {
            return Err(
                "no sharp edge between walls to bend: pick a face of a shelled or thin solid"
                    .into(),
            );
        }
        // Rip each joint open (a parallelogram prism along it), with a corner relief where it meets a bend.
        let big_d = t + 1e-3;
        let prism = |e: usize, d0: f64, d1: f64, along: [f64; 2]| -> R<Shape> {
            let (x, y) = sharp(e).expect("sharp edge");
            let (u, v) = (
                scale(fds[x].normal.expect("n"), -1.0),
                scale(fds[y].normal.expect("n"), -1.0),
            );
            let ed = &eds[e];
            let dir = norm(sub(ed.end, ed.start));
            let uv = dot(u, v);
            let det = 1.0 - uv * uv;
            let corner = |a: f64, b: f64| {
                let x1 = (a - b * uv) / det;
                let x2 = (b - a * uv) / det;
                add(scale(u, x1), scale(v, x2))
            };
            let fr = Frame::with_x(add(ed.start, scale(dir, along[0])), dir, u);
            let yv = cross(dir, u);
            let pts: Vec<[f64; 2]> = [(d0, d0), (d1, d0), (d1, d1), (d0, d1)]
                .iter()
                .map(|&(a, b)| {
                    let c = corner(a, b);
                    [dot(c, u), dot(c, yv)]
                })
                .collect();
            let face = occ(Profile::new(fr).with_polygon(&pts).face())?;
            Ok(occ(face.extrude(scale(dir, along[1] - along[0])))?.shape)
        };
        let mut cuts: Vec<Shape> = Vec::new();
        for &e in &rips {
            let ed = &eds[e];
            cuts.push(prism(e, -gap, big_d, [-big_d, ed.length + big_d])?);
            for (end, v) in [(0usize, ed.start), (1, ed.end)] {
                let meets_bend = bends.iter().any(|&b| {
                    let be = &eds[b];
                    len3(sub(be.start, v)) < 1e-6 || len3(sub(be.end, v)) < 1e-6
                });
                if meets_bend {
                    let along = if end == 0 {
                        [-big_d, r + 1e-3]
                    } else {
                        [ed.length - r - 1e-3, ed.length + big_d]
                    };
                    cuts.push(prism(e, -(r + gap), big_d, along)?);
                }
            }
        }
        let mut names = self.bodies[bi].faces.clone();
        let mut cur = shape.clone();
        if !cuts.is_empty() {
            let res = occ(cur.boolean(BooleanOp::Cut, &cuts, &FUZZY))?;
            names = propagate(&res, &[&names], &[], fid, "rip");
            cur = res.shape;
        }
        // Each bend: the concave edge gets r, the convex one r + t (coaxial cylinders).
        let mut concave: Vec<(V3, V3)> = Vec::new();
        let mut convex: Vec<(V3, V3)> = Vec::new();
        for &e in &bends {
            let (x, y) = sharp(e).expect("sharp");
            let ed = &eds[e];
            let line = (ed.start, norm(sub(ed.end, ed.start)));
            let is_convex = dot(sub(fds[y].centroid, ed.mid), fds[x].normal.expect("n")) < 0.0;
            let (bx, by) = (twin(x).expect("twin"), twin(y).expect("twin"));
            let be = a_edge(bx, by)
                .ok_or("a bend edge has no matching edge on the other side of the sheet")?;
            let bed = &eds[be];
            let bline = (bed.start, norm(sub(bed.end, bed.start)));
            if is_convex {
                convex.push(line);
                concave.push(bline);
            } else {
                concave.push(line);
                convex.push(bline);
            }
        }
        for (lines, radius, what) in [(&concave, r, "inside"), (&convex, r + t, "outside")] {
            let eds2 = occ(cur.edges())?;
            let idx: Vec<u32> = eds2
                .iter()
                .filter(|d| {
                    d.direction.is_some()
                        && lines.iter().any(|(o, dir)| {
                            let on = |pt: V3| {
                                let v = sub(pt, *o);
                                len3(sub(v, scale(*dir, dot(v, *dir)))) < 1e-6
                            };
                            on(d.start) && on(d.end)
                        })
                })
                .map(|d| d.index)
                .collect();
            if idx.is_empty() {
                continue;
            }
            let res = cur.fillet(&idx, radius).map_err(|e| {
                format!("the {what} bend radius ({radius} mm) does not fit: {e}; try a smaller bend radius")
            })?;
            let edge_names_now = {
                let tmp = super::super::Body {
                    id: String::new(),
                    name: String::new(),
                    shape: cur.clone(),
                    faces: names.clone(),
                    kind: BodyKind::Solid,
                    sheet: None,
                    color: None,
                    pre: None,
                };
                edge_names(&tmp)
            };
            names = propagate(&res, &[&names], &[edge_names_now], fid, "bend");
            cur = res.shape;
        }
        let fixed_name = self.bodies[bi].faces[f0 as usize].clone();
        let frame = super::super::Frame::from_normal(d0.centroid, n0);
        let body = &mut self.bodies[bi];
        body.shape = cur;
        body.faces = names;
        body.kind = BodyKind::Sheet;
        body.sheet = Some(SheetMetal {
            thickness: t,
            bend_radius: r,
            k_factor: k,
            frame,
            outline: vec![],
            flanges: vec![],
            model: Model {
                base_feature: fid.to_string(),
                rules: Rules {
                    thickness: t,
                    bend_radius: r,
                    k_factor: k,
                    min_flange: 2.5 * t + r,
                    source: "converted".into(),
                    ..Rules::default()
                },
                fixed_face: fixed_name,
                ..Model::default()
            },
        });
        Ok(None)
    }
}

/// A flat piece placed by `place`. Pieces that move get their own names, so
/// the part that stays keeps the names later features (and the fixed face) use.
fn moved(
    fid: &str,
    s: &Shape,
    names: &[String],
    place: &[f64; 16],
    rename: bool,
) -> R<(Shape, Vec<String>)> {
    let res = occ(s.transform(place))?;
    let n = propagate(&res, &[names], &[], fid, "moved");
    let n = if rename {
        n.into_iter().map(|x| format!("{fid}.moved.{x}")).collect()
    } else {
        n
    };
    Ok((res.shape, n))
}

fn len3(v: V3) -> f64 {
    dot(v, v).sqrt()
}

fn collision(fid: &str, edge: &str, what: &str, v: f64) -> Check {
    let mut c = Check::new(
        "collision",
        format!("The flange on edge `{edge}` collides with {what} ({v:.2} mm³ overlap)."),
        "Shorten it, use open corners or offsets, or change its angle.",
    );
    c.feature = Some(fid.to_string());
    c.value = Some(v);
    c
}
