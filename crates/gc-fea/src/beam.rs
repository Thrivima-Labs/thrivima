//! 1D 3D-space Euler-Bernoulli 12-DOF frame/beam structural analysis.
//!
//! Each node has 6 DOFs: `[ux, uy, uz, rx, ry, rz]` (mm and rad).
//! Supports arbitrary 3D node/member topologies, standard cross-section
//! presets (`rect`, `tube`, `pipe`, `i_beam`, `custom`), fixed/pinned supports,
//! nodal forces/moments, and uniform distributed member loads.
//!
//! Units: mm, N, MPa (N/mm²), N·mm, rad.

use crate::linalg::{self, cross, dot, norm, sub, unit, Csr, SolveFail, V3};
use crate::FeaError;
use serde::{Deserialize, Serialize};
use std::time::Instant;

/// Cross-section definition for a beam/frame member.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BeamSection {
    /// Solid rectangle: `width_mm` along local Y, `height_mm` along local Z.
    Rect { width_mm: f64, height_mm: f64 },
    /// Rectangular hollow tube (SHS/RHS).
    Tube {
        width_mm: f64,
        height_mm: f64,
        wall_mm: f64,
    },
    /// Circular pipe (or solid rod when `wall_mm >= outer_diameter_mm / 2`).
    Pipe {
        outer_diameter_mm: f64,
        wall_mm: f64,
    },
    /// Wide-flange / I-beam: `height_mm` along local Z, `width_mm` along local Y.
    IBeam {
        height_mm: f64,
        width_mm: f64,
        flange_mm: f64,
        web_mm: f64,
    },
    /// Explicit cross-section properties.
    Custom {
        area_mm2: f64,
        iy_mm4: f64,
        iz_mm4: f64,
        j_mm4: f64,
        cy_mm: f64,
        cz_mm: f64,
    },
}

/// Resolved section geometric constants.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct SectionProps {
    pub area_mm2: f64,
    /// Second moment about local Y (resists bending in local X-Z plane).
    pub iy_mm4: f64,
    /// Second moment about local Z (resists bending in local X-Y plane).
    pub iz_mm4: f64,
    /// Torsional constant J, mm⁴.
    pub j_mm4: f64,
    /// Half-width along local Y (extreme fiber for Mz), mm.
    pub cy_mm: f64,
    /// Half-height along local Z (extreme fiber for My), mm.
    pub cz_mm: f64,
}

impl BeamSection {
    pub fn properties(&self) -> Result<SectionProps, FeaError> {
        match *self {
            BeamSection::Rect {
                width_mm: b,
                height_mm: h,
            } => {
                if !(b > 0.0 && h > 0.0 && b.is_finite() && h.is_finite()) {
                    return Err(FeaError::Input(
                        "rect section width_mm and height_mm must be positive".into(),
                    ));
                }
                let area = b * h;
                let iy = b * h.powi(3) / 12.0;
                let iz = h * b.powi(3) / 12.0;
                let (long, short) = if b >= h { (b, h) } else { (h, b) };
                let r = short / long;
                let j = long * short.powi(3) * (1.0 / 3.0 - 0.21 * r * (1.0 - r.powi(4) / 12.0));
                Ok(SectionProps {
                    area_mm2: area,
                    iy_mm4: iy,
                    iz_mm4: iz,
                    j_mm4: j.max(1e-12),
                    cy_mm: b * 0.5,
                    cz_mm: h * 0.5,
                })
            }
            BeamSection::Tube {
                width_mm: b,
                height_mm: h,
                wall_mm: t,
            } => {
                if !(b > 0.0 && h > 0.0 && t > 0.0 && 2.0 * t < b.min(h)) {
                    return Err(FeaError::Input(
                        "tube section requires positive width/height/wall and 2*wall < min(width, height)".into(),
                    ));
                }
                let bi = b - 2.0 * t;
                let hi = h - 2.0 * t;
                let area = b * h - bi * hi;
                let iy = (b * h.powi(3) - bi * hi.powi(3)) / 12.0;
                let iz = (h * b.powi(3) - hi * bi.powi(3)) / 12.0;
                // Bredt's formula for closed thin-walled rectangular tube.
                let am = (b - t) * (h - t);
                let perim = 2.0 * ((b - t) + (h - t));
                let j = 4.0 * am * am * t / perim;
                Ok(SectionProps {
                    area_mm2: area,
                    iy_mm4: iy,
                    iz_mm4: iz,
                    j_mm4: j.max(1e-12),
                    cy_mm: b * 0.5,
                    cz_mm: h * 0.5,
                })
            }
            BeamSection::Pipe {
                outer_diameter_mm: d,
                wall_mm: t,
            } => {
                if !(d > 0.0 && t > 0.0 && d.is_finite() && t.is_finite()) {
                    return Err(FeaError::Input(
                        "pipe section requires positive outer_diameter_mm and wall_mm".into(),
                    ));
                }
                let ro = d * 0.5;
                let ri = (ro - t).max(0.0);
                let pi = std::f64::consts::PI;
                let area = pi * (ro * ro - ri * ri);
                let i_val = 0.25 * pi * (ro.powi(4) - ri.powi(4));
                let j = 2.0 * i_val;
                Ok(SectionProps {
                    area_mm2: area,
                    iy_mm4: i_val,
                    iz_mm4: i_val,
                    j_mm4: j,
                    cy_mm: ro,
                    cz_mm: ro,
                })
            }
            BeamSection::IBeam {
                height_mm: h,
                width_mm: b,
                flange_mm: tf,
                web_mm: tw,
            } => {
                if !(h > 0.0 && b > 0.0 && tf > 0.0 && tw > 0.0 && 2.0 * tf < h && tw < b) {
                    return Err(FeaError::Input(
                        "i_beam requires positive dimensions with 2*flange_mm < height_mm and web_mm < width_mm".into(),
                    ));
                }
                let hw = h - 2.0 * tf;
                let area = 2.0 * b * tf + hw * tw;
                let iy = (b * h.powi(3) - (b - tw) * hw.powi(3)) / 12.0;
                let iz = (2.0 * tf * b.powi(3) + hw * tw.powi(3)) / 12.0;
                let j = (2.0 * b * tf.powi(3) + hw * tw.powi(3)) / 3.0;
                Ok(SectionProps {
                    area_mm2: area,
                    iy_mm4: iy,
                    iz_mm4: iz,
                    j_mm4: j.max(1e-12),
                    cy_mm: b * 0.5,
                    cz_mm: h * 0.5,
                })
            }
            BeamSection::Custom {
                area_mm2,
                iy_mm4,
                iz_mm4,
                j_mm4,
                cy_mm,
                cz_mm,
            } => {
                if !(area_mm2 > 0.0 && iy_mm4 > 0.0 && iz_mm4 > 0.0 && j_mm4 > 0.0) {
                    return Err(FeaError::Input(
                        "custom section area_mm2, iy_mm4, iz_mm4, j_mm4 must be positive".into(),
                    ));
                }
                Ok(SectionProps {
                    area_mm2,
                    iy_mm4,
                    iz_mm4,
                    j_mm4,
                    cy_mm: cy_mm.max(1e-6),
                    cz_mm: cz_mm.max(1e-6),
                })
            }
        }
    }
}

/// One beam member connecting two nodes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeamMember {
    pub label: String,
    pub start_node: usize,
    pub end_node: usize,
    pub section: BeamSection,
    /// Optional reference "up" vector defining local Z plane (default `[0, 0, 1]`).
    #[serde(default)]
    pub up: Option<V3>,
}

/// Nodal support boundary condition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeamSupport {
    pub node: usize,
    /// Fixed translations `[ux, uy, uz]`.
    pub fixed_disp: [bool; 3],
    /// Fixed rotations `[rx, ry, rz]`.
    pub fixed_rot: [bool; 3],
}

impl BeamSupport {
    pub fn fixed(node: usize) -> Self {
        BeamSupport {
            node,
            fixed_disp: [true; 3],
            fixed_rot: [true; 3],
        }
    }
    pub fn pinned(node: usize) -> Self {
        BeamSupport {
            node,
            fixed_disp: [true; 3],
            fixed_rot: [false; 3],
        }
    }
}

/// Concentrated force/moment at a node (global coordinates).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeamNodalLoad {
    pub node: usize,
    /// Global force `[Fx, Fy, Fz]`, N.
    #[serde(default)]
    pub force_n: V3,
    /// Global moment `[Mx, My, Mz]`, N·mm.
    #[serde(default)]
    pub moment_n_mm: V3,
}

/// Uniform distributed load along a member (global coordinates).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeamDistributedLoad {
    pub member: usize,
    /// Global force per unit length `[qx, qy, qz]`, N/mm.
    pub load_n_per_mm: V3,
}

/// Full 3D frame/beam structural model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeamModel {
    /// Node coordinates `[x, y, z]`, mm.
    pub nodes: Vec<V3>,
    pub members: Vec<BeamMember>,
    pub supports: Vec<BeamSupport>,
    #[serde(default)]
    pub nodal_loads: Vec<BeamNodalLoad>,
    #[serde(default)]
    pub distributed_loads: Vec<BeamDistributedLoad>,
    /// Young's modulus, MPa.
    pub e_mpa: f64,
    /// Poisson's ratio (for shear modulus `G = E / (2*(1+nu))`).
    pub poisson: f64,
    /// Yield strength for safety factor & utilization, MPa.
    pub yield_mpa: f64,
}

/// Per-member recovered end forces, stresses, and utilization.
#[derive(Debug, Clone, Serialize)]
pub struct MemberResult {
    pub member: usize,
    pub label: String,
    pub length_mm: f64,
    /// Local end forces at start node `[Fx, Fy, Fz]` (N) and `[Mx, My, Mz]` (N·mm).
    pub start_force_n: V3,
    pub start_moment_n_mm: V3,
    /// Local end forces at end node `[Fx, Fy, Fz]` (N) and `[Mx, My, Mz]` (N·mm).
    pub end_force_n: V3,
    pub end_moment_n_mm: V3,
    pub max_axial_stress_mpa: f64,
    pub max_bending_stress_mpa: f64,
    pub max_shear_stress_mpa: f64,
    pub max_von_mises_mpa: f64,
    pub utilization: f64,
    pub safety_factor: f64,
}

/// Global 3D beam/frame analysis output.
#[derive(Debug, Clone, Serialize)]
pub struct BeamResult {
    pub max_displacement_mm: f64,
    pub max_displacement_node: usize,
    pub max_axial_stress_mpa: f64,
    pub max_bending_stress_mpa: f64,
    pub max_von_mises_mpa: f64,
    pub min_safety_factor: f64,
    pub max_utilization: f64,
    pub critical_member: usize,
    pub nodes: usize,
    pub members_count: usize,
    pub free_dofs: usize,
    /// Per-node displacements `[ux, uy, uz]` (mm) and rotations `[rx, ry, rz]` (rad).
    pub nodal_disp: Vec<[f64; 6]>,
    pub member_results: Vec<MemberResult>,
    pub ms: f64,
}

/// Build orthonormal local basis `[ex, ey, ez]` (rows of rotation matrix R: global -> local).
fn member_frame(p_i: V3, p_j: V3, up_hint: Option<V3>) -> Result<([V3; 3], f64), FeaError> {
    let d = sub(p_j, p_i);
    let len = norm(d);
    if !(len.is_finite() && len > 1e-9) {
        return Err(FeaError::Input(
            "beam member has zero length (coincident start and end nodes)".into(),
        ));
    }
    let ex = [d[0] / len, d[1] / len, d[2] / len];
    let v_ref = up_hint.and_then(unit).unwrap_or([0.0, 0.0, 1.0]);
    let v_ref = if dot(ex, v_ref).abs() > 0.99 {
        if ex[1].abs() < 0.99 {
            [0.0, 1.0, 0.0]
        } else {
            [1.0, 0.0, 0.0]
        }
    } else {
        v_ref
    };
    let ey = unit(cross(v_ref, ex)).ok_or_else(|| FeaError::Input("degenerate beam frame".into()))?;
    let ez = cross(ex, ey);
    Ok(([ex, ey, ez], len))
}

/// Local 12×12 Euler-Bernoulli 3D beam stiffness matrix.
/// DOF order: `[ux_i, uy_i, uz_i, rx_i, ry_i, rz_i, ux_j, uy_j, uz_j, rx_j, ry_j, rz_j]`.
fn local_stiffness(e: f64, g: f64, l: f64, s: SectionProps) -> [[f64; 12]; 12] {
    let mut k = [[0.0; 12]; 12];
    let ea_l = e * s.area_mm2 / l;
    let gj_l = g * s.j_mm4 / l;

    let l2 = l * l;
    let l3 = l2 * l;

    // Axial (0, 6)
    k[0][0] = ea_l;
    k[0][6] = -ea_l;
    k[6][0] = -ea_l;
    k[6][6] = ea_l;

    // Torsion (3, 9)
    k[3][3] = gj_l;
    k[3][9] = -gj_l;
    k[9][3] = -gj_l;
    k[9][9] = gj_l;

    // Bending in local X-Y plane (uy = 1, 7; rz = 5, 11) -> uses Iz (dv/dx = +rz)
    let eiz = e * s.iz_mm4;
    let a1 = 12.0 * eiz / l3;
    let a2 = 6.0 * eiz / l2;
    let a3 = 4.0 * eiz / l;
    let a4 = 2.0 * eiz / l;
    k[1][1] = a1;
    k[1][5] = a2;
    k[1][7] = -a1;
    k[1][11] = a2;
    k[5][1] = a2;
    k[5][5] = a3;
    k[5][7] = -a2;
    k[5][11] = a4;
    k[7][1] = -a1;
    k[7][5] = -a2;
    k[7][7] = a1;
    k[7][11] = -a2;
    k[11][1] = a2;
    k[11][5] = a4;
    k[11][7] = -a2;
    k[11][11] = a3;

    // Bending in local X-Z plane (uz = 2, 8; ry = 4, 10) -> uses Iy (dw/dx = -ry)
    let eiy = e * s.iy_mm4;
    let b1 = 12.0 * eiy / l3;
    let b2 = 6.0 * eiy / l2;
    let b3 = 4.0 * eiy / l;
    let b4 = 2.0 * eiy / l;
    k[2][2] = b1;
    k[2][4] = -b2;
    k[2][8] = -b1;
    k[2][10] = -b2;
    k[4][2] = -b2;
    k[4][4] = b3;
    k[4][8] = b2;
    k[4][10] = b4;
    k[8][2] = -b1;
    k[8][4] = b2;
    k[8][8] = b1;
    k[8][10] = b2;
    k[10][2] = -b2;
    k[10][4] = b4;
    k[10][8] = b2;
    k[10][10] = b3;

    k
}

/// Rotate local 12×12 stiffness matrix to global coordinates: `K_g = T^T K_l T`.
fn rotate_stiffness(kl: &[[f64; 12]; 12], r: &[V3; 3]) -> [[f64; 12]; 12] {
    // T is 4 diagonal copies of R (3×3).
    // First compute tmp = K_l * T, then K_g = T^T * tmp.
    let mut tmp = [[0.0; 12]; 12];
    for i in 0..12 {
        for blk in 0..4 {
            let b0 = blk * 3;
            for c in 0..3 {
                let mut s = 0.0;
                for m in 0..3 {
                    s += kl[i][b0 + m] * r[m][c];
                }
                tmp[i][b0 + c] = s;
            }
        }
    }
    let mut kg = [[0.0; 12]; 12];
    for blk in 0..4 {
        let b0 = blk * 3;
        for row_g in 0..3 {
            for j in 0..12 {
                let mut s = 0.0;
                for m in 0..3 {
                    s += r[m][row_g] * tmp[b0 + m][j];
                }
                kg[b0 + row_g][j] = s;
            }
        }
    }
    kg
}

fn mat3_mul_v3(r: &[V3; 3], v: V3) -> V3 {
    [dot(r[0], v), dot(r[1], v), dot(r[2], v)]
}

fn mat3_t_mul_v3(r: &[V3; 3], v: V3) -> V3 {
    [
        r[0][0] * v[0] + r[1][0] * v[1] + r[2][0] * v[2],
        r[0][1] * v[0] + r[1][1] * v[1] + r[2][1] * v[2],
        r[0][2] * v[0] + r[1][2] * v[1] + r[2][2] * v[2],
    ]
}

/// Solve a 3D Euler-Bernoulli beam/frame model.
pub fn solve_beam(model: &BeamModel) -> Result<BeamResult, FeaError> {
    let t0 = Instant::now();
    let nn = model.nodes.len();
    if nn < 2 || model.members.is_empty() {
        return Err(FeaError::Input(
            "beam model requires at least 2 nodes and 1 member".into(),
        ));
    }
    if !(model.e_mpa > 0.0 && model.e_mpa.is_finite()) {
        return Err(FeaError::Material("e_mpa must be positive".into()));
    }
    if !(model.poisson > -0.99 && model.poisson < 0.499) {
        return Err(FeaError::Material(
            "poisson must be in (-0.99, 0.499)".into(),
        ));
    }
    if !(model.yield_mpa > 0.0 && model.yield_mpa.is_finite()) {
        return Err(FeaError::Material("yield_mpa must be positive".into()));
    }
    if model.supports.is_empty() {
        return Err(FeaError::NoFixture);
    }

    let ndof = nn * 6;
    let mut fixed = vec![false; ndof];
    for sup in &model.supports {
        if sup.node >= nn {
            return Err(FeaError::Input(format!(
                "support node {} out of range (0..{})",
                sup.node, nn
            )));
        }
        for d in 0..3 {
            if sup.fixed_disp[d] {
                fixed[sup.node * 6 + d] = true;
            }
            if sup.fixed_rot[d] {
                fixed[sup.node * 6 + 3 + d] = true;
            }
        }
    }

    let mut eq = vec![u32::MAX; ndof];
    let mut nfree = 0u32;
    for (i, e) in eq.iter_mut().enumerate() {
        if !fixed[i] {
            *e = nfree;
            nfree += 1;
        }
    }
    let nfree = nfree as usize;
    if nfree == 0 {
        return Err(FeaError::Input("all beam DOFs are fixed".into()));
    }

    let g_mpa = model.e_mpa / (2.0 * (1.0 + model.poisson));

    // Precompute member frames, lengths, sections, local stiffnesses.
    struct ElemData {
        r: [V3; 3],
        len: f64,
        sec: SectionProps,
        kl: [[f64; 12]; 12],
        feq_local: [f64; 12],
    }
    let mut elems = Vec::with_capacity(model.members.len());
    for (idx, m) in model.members.iter().enumerate() {
        if m.start_node >= nn || m.end_node >= nn || m.start_node == m.end_node {
            return Err(FeaError::Input(format!(
                "member {idx} (`{}`): invalid node indices ({}, {})",
                m.label, m.start_node, m.end_node
            )));
        }
        let sec = m.section.properties()?;
        let (r, len) = member_frame(model.nodes[m.start_node], model.nodes[m.end_node], m.up)?;
        let kl = local_stiffness(model.e_mpa, g_mpa, len, sec);
        elems.push(ElemData {
            r,
            len,
            sec,
            kl,
            feq_local: [0.0; 12],
        });
    }

    // Build CSR pattern over free DOFs.
    let mut adj: Vec<Vec<u32>> = vec![Vec::new(); nn];
    for m in &model.members {
        adj[m.start_node].push(m.start_node as u32);
        adj[m.start_node].push(m.end_node as u32);
        adj[m.end_node].push(m.start_node as u32);
        adj[m.end_node].push(m.end_node as u32);
    }
    for a in adj.iter_mut() {
        a.sort_unstable();
        a.dedup();
    }
    let mut rows: Vec<Vec<u32>> = Vec::with_capacity(nfree);
    for node in 0..nn {
        for d in 0..6 {
            if eq[node * 6 + d] == u32::MAX {
                continue;
            }
            let mut r = Vec::with_capacity(adj[node].len() * 6);
            for &j in &adj[node] {
                for e in 0..6 {
                    let q = eq[j as usize * 6 + e];
                    if q != u32::MAX {
                        r.push(q);
                    }
                }
            }
            rows.push(r);
        }
    }

    let mut k_mat = Csr::from_pattern(rows);
    for (m, ed) in model.members.iter().zip(&elems) {
        let kg = rotate_stiffness(&ed.kl, &ed.r);
        let nodes = [m.start_node, m.end_node];
        for a in 0..2 {
            for da in 0..6 {
                let row = eq[nodes[a] * 6 + da];
                if row == u32::MAX {
                    continue;
                }
                for b in 0..2 {
                    for db in 0..6 {
                        let col = eq[nodes[b] * 6 + db];
                        if col == u32::MAX {
                            continue;
                        }
                        let p = k_mat
                            .pos(row as usize, col)
                            .expect("CSR holds member coupling");
                        k_mat.vals[p] += kg[a * 6 + da][b * 6 + db];
                    }
                }
            }
        }
    }

    // Assemble load vector.
    let mut f_global = vec![0.0; ndof];
    for nl in &model.nodal_loads {
        if nl.node >= nn {
            return Err(FeaError::Input(format!(
                "nodal load node {} out of range",
                nl.node
            )));
        }
        for d in 0..3 {
            f_global[nl.node * 6 + d] += nl.force_n[d];
            f_global[nl.node * 6 + 3 + d] += nl.moment_n_mm[d];
        }
    }
    for dl in &model.distributed_loads {
        if dl.member >= model.members.len() {
            return Err(FeaError::Input(format!(
                "distributed load member {} out of range",
                dl.member
            )));
        }
        let m = &model.members[dl.member];
        let ed = &mut elems[dl.member];
        let q_loc = mat3_mul_v3(&ed.r, dl.load_n_per_mm);
        let l = ed.len;
        let l2 = l * l;
        // Consistent equivalent nodal loads in local coordinates.
        let fl = [
            q_loc[0] * l * 0.5,
            q_loc[1] * l * 0.5,
            q_loc[2] * l * 0.5,
            0.0,
            -q_loc[2] * l2 / 12.0,
            q_loc[1] * l2 / 12.0,
            q_loc[0] * l * 0.5,
            q_loc[1] * l * 0.5,
            q_loc[2] * l * 0.5,
            0.0,
            q_loc[2] * l2 / 12.0,
            -q_loc[1] * l2 / 12.0,
        ];
        for (feq, &fv) in ed.feq_local.iter_mut().zip(&fl) {
            *feq += fv;
        }
        let f_i = mat3_t_mul_v3(&ed.r, [fl[0], fl[1], fl[2]]);
        let m_i = mat3_t_mul_v3(&ed.r, [fl[3], fl[4], fl[5]]);
        let f_j = mat3_t_mul_v3(&ed.r, [fl[6], fl[7], fl[8]]);
        let m_j = mat3_t_mul_v3(&ed.r, [fl[9], fl[10], fl[11]]);
        for d in 0..3 {
            f_global[m.start_node * 6 + d] += f_i[d];
            f_global[m.start_node * 6 + 3 + d] += m_i[d];
            f_global[m.end_node * 6 + d] += f_j[d];
            f_global[m.end_node * 6 + 3 + d] += m_j[d];
        }
    }

    if f_global.iter().all(|&x| x == 0.0) {
        return Err(FeaError::NoLoad);
    }

    let rhs: Vec<f64> = (0..ndof)
        .filter(|&i| eq[i] != u32::MAX)
        .map(|i| f_global[i])
        .collect();

    let kadj: Vec<Vec<u32>> = (0..k_mat.n)
        .map(|i| k_mat.cols[k_mat.row_ptr[i]..k_mat.row_ptr[i + 1]].to_vec())
        .collect();
    let perm = linalg::rcm(&kadj);
    let (x, _) = linalg::skyline_cholesky(&k_mat, &rhs, &perm).map_err(|e| match e {
        SolveFail::NotPositiveDefinite => FeaError::Floating {
            motions: vec!["move or rotate as a mechanism (insufficient supports)".into()],
        },
        SolveFail::NotConverged {
            iterations,
            residual,
            timed_out,
        } => FeaError::NotConverged {
            iterations,
            residual,
            timed_out,
        },
    })?;

    let mut nodal_disp = vec![[0.0; 6]; nn];
    for i in 0..ndof {
        if eq[i] != u32::MAX {
            nodal_disp[i / 6][i % 6] = x[eq[i] as usize];
        }
    }

    let mut max_disp = 0.0f64;
    let mut max_disp_node = 0usize;
    for (i, u) in nodal_disp.iter().enumerate() {
        let d = norm([u[0], u[1], u[2]]);
        if d > max_disp {
            max_disp = d;
            max_disp_node = i;
        }
    }

    // Recover per-member local end forces and stresses.
    let mut member_results = Vec::with_capacity(model.members.len());
    let mut max_ax_all = 0.0f64;
    let mut max_b_all = 0.0f64;
    let mut max_vm_all = 0.0f64;
    let mut min_sf_all = 100.0f64;
    let mut crit_member = 0usize;

    for (idx, (m, ed)) in model.members.iter().zip(&elems).enumerate() {
        let ui = nodal_disp[m.start_node];
        let uj = nodal_disp[m.end_node];
        let u_loc_i_d = mat3_mul_v3(&ed.r, [ui[0], ui[1], ui[2]]);
        let u_loc_i_r = mat3_mul_v3(&ed.r, [ui[3], ui[4], ui[5]]);
        let u_loc_j_d = mat3_mul_v3(&ed.r, [uj[0], uj[1], uj[2]]);
        let u_loc_j_r = mat3_mul_v3(&ed.r, [uj[3], uj[4], uj[5]]);
        let u_loc = [
            u_loc_i_d[0],
            u_loc_i_d[1],
            u_loc_i_d[2],
            u_loc_i_r[0],
            u_loc_i_r[1],
            u_loc_i_r[2],
            u_loc_j_d[0],
            u_loc_j_d[1],
            u_loc_j_d[2],
            u_loc_j_r[0],
            u_loc_j_r[1],
            u_loc_j_r[2],
        ];
        let mut f_loc = [0.0; 12];
        for (i, fl_i) in f_loc.iter_mut().enumerate() {
            let s: f64 = ed.kl[i].iter().zip(&u_loc).map(|(k, u)| k * u).sum();
            *fl_i = s - ed.feq_local[i];
        }

        let sec = ed.sec;
        let ax_i = f_loc[0].abs() / sec.area_mm2;
        let ax_j = f_loc[6].abs() / sec.area_mm2;
        let max_ax = ax_i.max(ax_j);

        let bend_i = f_loc[4].abs() * sec.cz_mm / sec.iy_mm4
            + f_loc[5].abs() * sec.cy_mm / sec.iz_mm4;
        let bend_j = f_loc[10].abs() * sec.cz_mm / sec.iy_mm4
            + f_loc[11].abs() * sec.cy_mm / sec.iz_mm4;
        let max_b = bend_i.max(bend_j);

        let c_max = sec.cy_mm.max(sec.cz_mm);
        let tau_torsion = f_loc[3].abs().max(f_loc[9].abs()) * c_max / sec.j_mm4;
        let shear_v = (f_loc[1].hypot(f_loc[2])).max(f_loc[7].hypot(f_loc[8]));
        let tau_shear = 1.5 * shear_v / sec.area_mm2;
        let max_tau = tau_torsion + tau_shear;

        let vm_i = ((ax_i + bend_i).powi(2) + 3.0 * max_tau * max_tau).sqrt();
        let vm_j = ((ax_j + bend_j).powi(2) + 3.0 * max_tau * max_tau).sqrt();
        let max_vm = vm_i.max(vm_j);
        let util = max_vm / model.yield_mpa;
        let sf = if max_vm > 1e-12 {
            (model.yield_mpa / max_vm).min(100.0)
        } else {
            100.0
        };

        max_ax_all = max_ax_all.max(max_ax);
        max_b_all = max_b_all.max(max_b);
        if max_vm > max_vm_all {
            max_vm_all = max_vm;
            crit_member = idx;
        }
        min_sf_all = min_sf_all.min(sf);

        member_results.push(MemberResult {
            member: idx,
            label: m.label.clone(),
            length_mm: ed.len,
            start_force_n: [f_loc[0], f_loc[1], f_loc[2]],
            start_moment_n_mm: [f_loc[3], f_loc[4], f_loc[5]],
            end_force_n: [f_loc[6], f_loc[7], f_loc[8]],
            end_moment_n_mm: [f_loc[9], f_loc[10], f_loc[11]],
            max_axial_stress_mpa: max_ax,
            max_bending_stress_mpa: max_b,
            max_shear_stress_mpa: max_tau,
            max_von_mises_mpa: max_vm,
            utilization: util,
            safety_factor: sf,
        });
    }

    Ok(BeamResult {
        max_displacement_mm: max_disp,
        max_displacement_node: max_disp_node,
        max_axial_stress_mpa: max_ax_all,
        max_bending_stress_mpa: max_b_all,
        max_von_mises_mpa: max_vm_all,
        min_safety_factor: min_sf_all,
        max_utilization: max_vm_all / model.yield_mpa,
        critical_member: crit_member,
        nodes: nn,
        members_count: model.members.len(),
        free_dofs: nfree,
        nodal_disp,
        member_results,
        ms: t0.elapsed().as_secs_f64() * 1e3,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cantilever_tip_load_exact_deflection_and_stress() {
        let len = 500.0; // mm
        let b = 20.0; // mm
        let h = 40.0; // mm
        let e = 205_000.0; // MPa
        let p = 1000.0; // N downward (-Z)

        let model = BeamModel {
            nodes: vec![[0.0, 0.0, 0.0], [len, 0.0, 0.0]],
            members: vec![BeamMember {
                label: "Cantilever".into(),
                start_node: 0,
                end_node: 1,
                section: BeamSection::Rect {
                    width_mm: b,
                    height_mm: h,
                },
                up: Some([0.0, 0.0, 1.0]),
            }],
            supports: vec![BeamSupport::fixed(0)],
            nodal_loads: vec![BeamNodalLoad {
                node: 1,
                force_n: [0.0, 0.0, -p],
                moment_n_mm: [0.0; 3],
            }],
            distributed_loads: vec![],
            e_mpa: e,
            poisson: 0.29,
            yield_mpa: 370.0,
        };

        let res = solve_beam(&model).unwrap();
        let iy = b * h.powi(3) / 12.0;
        let expected_defl = p * len.powi(3) / (3.0 * e * iy);
        let expected_stress = p * len * (h * 0.5) / iy;

        let defl_err = (res.max_displacement_mm - expected_defl).abs() / expected_defl;
        let stress_err = (res.max_bending_stress_mpa - expected_stress).abs() / expected_stress;

        assert!(
            defl_err < 1e-4,
            "tip defl got {} expected {} (err {})",
            res.max_displacement_mm,
            expected_defl,
            defl_err
        );
        assert!(
            stress_err < 1e-4,
            "bending stress got {} expected {} (err {})",
            res.max_bending_stress_mpa,
            expected_stress,
            stress_err
        );
        // Tip moves in -Z.
        assert!(res.nodal_disp[1][2] < 0.0);
    }

    #[test]
    fn cantilever_distributed_load_exact_deflection() {
        let len = 400.0;
        let q = 2.5; // N/mm downward (-Z)
        let e = 68_900.0;
        let d = 30.0;
        let t = 3.0;
        let sec = BeamSection::Pipe {
            outer_diameter_mm: d,
            wall_mm: t,
        };
        let props = sec.properties().unwrap();

        let model = BeamModel {
            nodes: vec![[0.0, 0.0, 0.0], [len * 0.5, 0.0, 0.0], [len, 0.0, 0.0]],
            members: vec![
                BeamMember {
                    label: "Seg 1".into(),
                    start_node: 0,
                    end_node: 1,
                    section: sec.clone(),
                    up: None,
                },
                BeamMember {
                    label: "Seg 2".into(),
                    start_node: 1,
                    end_node: 2,
                    section: sec,
                    up: None,
                },
            ],
            supports: vec![BeamSupport::fixed(0)],
            nodal_loads: vec![],
            distributed_loads: vec![
                BeamDistributedLoad {
                    member: 0,
                    load_n_per_mm: [0.0, 0.0, -q],
                },
                BeamDistributedLoad {
                    member: 1,
                    load_n_per_mm: [0.0, 0.0, -q],
                },
            ],
            e_mpa: e,
            poisson: 0.33,
            yield_mpa: 276.0,
        };
        let res = solve_beam(&model).unwrap();
        let expected_defl = q * len.powi(4) / (8.0 * e * props.iy_mm4);
        assert!(
            (res.max_displacement_mm - expected_defl).abs() / expected_defl < 1e-4,
            "got {} expected {}",
            res.max_displacement_mm,
            expected_defl
        );
    }
}
