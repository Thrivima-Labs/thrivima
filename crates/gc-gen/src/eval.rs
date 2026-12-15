//! The narrow structural interface the optimisers are written against.
//!
//! Everything a density-based optimiser needs from FEA is here: a regular
//! voxel grid, fixtures and loads on its nodes, an isotropic material, and a
//! solve that returns compliance, per-element strain energy (for
//! sensitivities) and per-element stress (for the safety factor). The
//! interface deliberately says nothing about how the solve is done, so the
//! internal test solver and gc-fea can both sit behind it.

use serde::{Deserialize, Serialize};

/// A regular grid of cubic elements, `nx * ny * nz`, element edge `h` mm.
/// Element `(i, j, k)` spans `origin + h * [i, i+1] x [j, j+1] x [k, k+1]`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Grid {
    pub nx: usize,
    pub ny: usize,
    pub nz: usize,
    /// Element edge length, mm.
    pub h: f64,
    pub origin: [f64; 3],
}

impl Grid {
    pub fn new(nx: usize, ny: usize, nz: usize, h: f64, origin: [f64; 3]) -> Self {
        Grid {
            nx,
            ny,
            nz,
            h,
            origin,
        }
    }
    pub fn n_elems(&self) -> usize {
        self.nx * self.ny * self.nz
    }
    pub fn n_nodes(&self) -> usize {
        (self.nx + 1) * (self.ny + 1) * (self.nz + 1)
    }
    #[inline]
    pub fn elem(&self, i: usize, j: usize, k: usize) -> usize {
        i + self.nx * (j + self.ny * k)
    }
    #[inline]
    pub fn elem_ijk(&self, e: usize) -> (usize, usize, usize) {
        (
            e % self.nx,
            (e / self.nx) % self.ny,
            e / (self.nx * self.ny),
        )
    }
    #[inline]
    pub fn node(&self, i: usize, j: usize, k: usize) -> usize {
        i + (self.nx + 1) * (j + (self.ny + 1) * k)
    }
    #[inline]
    pub fn node_ijk(&self, n: usize) -> (usize, usize, usize) {
        let a = self.nx + 1;
        let b = self.ny + 1;
        (n % a, (n / a) % b, n / (a * b))
    }
    /// The 8 nodes of an element in the local order used by the element
    /// matrices: bit 0 = +x, bit 1 = +y, bit 2 = +z.
    #[inline]
    pub fn elem_nodes(&self, e: usize) -> [usize; 8] {
        let (i, j, k) = self.elem_ijk(e);
        let mut out = [0; 8];
        for (c, o) in out.iter_mut().enumerate() {
            *o = self.node(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1));
        }
        out
    }
    pub fn elem_centre(&self, e: usize) -> [f64; 3] {
        let (i, j, k) = self.elem_ijk(e);
        [
            self.origin[0] + (i as f64 + 0.5) * self.h,
            self.origin[1] + (j as f64 + 0.5) * self.h,
            self.origin[2] + (k as f64 + 0.5) * self.h,
        ]
    }
    pub fn node_pos(&self, n: usize) -> [f64; 3] {
        let (i, j, k) = self.node_ijk(n);
        [
            self.origin[0] + i as f64 * self.h,
            self.origin[1] + j as f64 * self.h,
            self.origin[2] + k as f64 * self.h,
        ]
    }
    pub fn elem_volume(&self) -> f64 {
        self.h * self.h * self.h
    }
}

/// Isotropic linear-elastic material plus the print-strength numbers the
/// safety factor needs. Units: MPa, g/cm^3.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Material {
    pub name: String,
    /// Young's modulus, MPa.
    pub e_mpa: f64,
    pub nu: f64,
    /// Density, g/cm^3.
    pub density_g_cm3: f64,
    /// Tensile strength in the layer plane (along the extrusion), MPa.
    pub strength_xy_mpa: f64,
    /// Tensile strength across layers (inter-layer bond), MPa.
    pub strength_z_mpa: f64,
    /// Shear strength between layers, MPa (0: `strength_z_mpa / √3`).
    #[serde(default)]
    pub shear_z_mpa: f64,
}

impl Material {
    /// The material gc-fea's library holds under this name (the same numbers
    /// `POST …/fea` uses, so a study and an analysis agree), else one of
    /// gc-gen's own presets for what that library lacks (PA-CF).
    pub fn preset(name: &str) -> Option<Material> {
        let key = match name.trim().to_ascii_lowercase().as_str() {
            "aluminium" | "aluminum" => "al6061".to_string(),
            k => k.to_string(),
        };
        if let Some(m) = gc_fea::material::find(&key) {
            let r =
                gc_fea::material::resolve(m.key, &gc_fea::material::Overrides::default()).ok()?;
            return Some(Material::from_fea(&r, m.density_g_cm3.value));
        }
        let m = |n: &str, e, nu, d, sxy, sz: f64| Material {
            name: n.to_string(),
            e_mpa: e,
            nu,
            density_g_cm3: d,
            strength_xy_mpa: sxy,
            strength_z_mpa: sz,
            shear_z_mpa: sz / 3f64.sqrt(),
        };
        Some(match key.as_str() {
            "pa-cf" | "pacf" | "nylon-cf" => m("PA-CF", 6000.0, 0.35, 1.15, 90.0, 40.0),
            _ => return None,
        })
    }

    /// From a gc-fea material (in-plane stiffness; the layer strengths).
    pub fn from_fea(r: &gc_fea::material::Resolved, density_g_cm3: f64) -> Material {
        Material {
            name: r.name.clone(),
            e_mpa: r.e_xy_mpa.value,
            nu: r.poisson_xy.value,
            density_g_cm3,
            strength_xy_mpa: r.yield_xy_mpa.value,
            strength_z_mpa: r.yield_z_mpa.value,
            shear_z_mpa: r.shear_z_mpa.value,
        }
    }

    /// The strengths gc-fea's print criterion takes.
    pub fn strengths(&self) -> gc_fea::print::Strengths {
        gc_fea::print::Strengths {
            y_xy: self.strength_xy_mpa,
            y_z: self.strength_z_mpa,
            s_z: if self.shear_z_mpa > 0.0 {
                self.shear_z_mpa
            } else {
                self.strength_z_mpa / 3f64.sqrt()
            },
        }
    }
}

/// Boundary conditions on grid nodes, plus how density maps to stiffness.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bcs {
    pub grid: Grid,
    pub material: Material,
    /// Constrained degrees of freedom: `3 * node + axis`, value 0.
    pub fixed_dofs: Vec<usize>,
    /// Nodal forces, N: `(node, [fx, fy, fz])`.
    pub loads: Vec<(usize, [f64; 3])>,
    /// SIMP exponent: `E(rho) = E0 * (emin + rho^p * (1 - emin))`.
    pub penal: f64,
    /// Void stiffness as a fraction of E0 (keeps the system non-singular).
    pub emin: f64,
    /// Elements at or below this density whose nodes touch no element above
    /// it are dropped from the system (pure void regions), which keeps
    /// Jacobi-PCG well conditioned on 0/1 designs. 0 disables.
    pub void_cut: f64,
    /// Requested relative residual `|f - K u| / |f|` (iterative solvers).
    pub tol: f64,
    /// Optional initial displacement guess (an optimiser passes its previous
    /// solution). An explicit input, so solves stay reproducible.
    #[serde(skip)]
    pub warm_start: Option<std::sync::Arc<Vec<f64>>>,
}

impl Bcs {
    pub fn new(grid: Grid, material: Material) -> Self {
        Bcs {
            grid,
            material,
            fixed_dofs: Vec::new(),
            loads: Vec::new(),
            penal: 3.0,
            emin: 1e-4,
            void_cut: 0.0,
            tol: 1e-6,
            warm_start: None,
        }
    }
    /// Fix all three dofs of a node.
    pub fn fix_node(&mut self, n: usize) {
        self.fixed_dofs.extend([3 * n, 3 * n + 1, 3 * n + 2]);
    }
    pub fn total_load(&self) -> [f64; 3] {
        let mut t = [0.0; 3];
        for (_, f) in &self.loads {
            for a in 0..3 {
                t[a] += f[a];
            }
        }
        t
    }
}

/// What a solve returns.
#[derive(Debug, Clone, Default)]
pub struct Field {
    /// `F . u`, N mm.
    pub compliance: f64,
    /// Nodal displacements, mm, `3 * n_nodes`.
    pub u: Vec<f64>,
    /// Per element `u_e^T K0_e u_e` at unit density (N mm): `dc/drho_e`
    /// is `-p rho^(p-1) (1 - emin) * energy_e`.
    pub energy: Vec<f64>,
    /// Per element Cauchy stress at the centroid, MPa, Voigt order
    /// `[sxx, syy, szz, syz, sxz, sxy]`, at the element's interpolated
    /// stiffness.
    pub stress: Vec<[f64; 6]>,
    /// Solver iterations and the relative residual reached.
    pub iterations: usize,
    pub residual: f64,
}

impl Field {
    pub fn von_mises(&self, e: usize) -> f64 {
        von_mises(&self.stress[e])
    }
}

pub fn von_mises(s: &[f64; 6]) -> f64 {
    let [xx, yy, zz, yz, xz, xy] = *s;
    (0.5 * ((xx - yy).powi(2) + (yy - zz).powi(2) + (zz - xx).powi(2))
        + 3.0 * (yz * yz + xz * xz + xy * xy))
        .sqrt()
}

/// What material the solve sees in each element.
#[derive(Debug, Clone, Copy)]
pub enum Density<'a> {
    /// Per-element density on the grid (the topology path): stiffness
    /// `E0 (emin + rho^p (1 - emin))`, so sensitivities make sense.
    Field(&'a [f32]),
    /// Every element of the grid is solid material at unit density: the
    /// part as meshed, nothing interpolated. The shape path uses this (its
    /// variable is the geometry, not a density), and so does a baseline of
    /// the undeformed design space.
    Solid,
}

impl<'a> Density<'a> {
    /// Density of element `e` (1 for `Solid`).
    #[inline]
    pub fn at(&self, e: usize) -> f32 {
        match self {
            Density::Field(d) => d[e],
            Density::Solid => 1.0,
        }
    }
    /// The field as a slice when there is one (`Solid` → all ones, made here).
    pub fn to_vec(&self, n: usize) -> Vec<f32> {
        match self {
            Density::Field(d) => d.to_vec(),
            Density::Solid => vec![1.0; n],
        }
    }
}

impl<'a> From<&'a [f32]> for Density<'a> {
    fn from(d: &'a [f32]) -> Self {
        Density::Field(d)
    }
}

impl<'a> From<&'a Vec<f32>> for Density<'a> {
    fn from(d: &'a Vec<f32>) -> Self {
        Density::Field(d)
    }
}

/// The structural solve the optimisers call. Implementations must be
/// deterministic: the same inputs give bit-identical outputs.
pub trait Eval: Sync {
    fn solve(&self, density: Density<'_>, bcs: &Bcs) -> Field;
    /// Human-readable name for traces ("gc-gen test solver", "gc-fea").
    fn name(&self) -> &'static str;
}

/// Counts solves so every algorithm can report what it cost.
pub struct Counted<'a> {
    pub inner: &'a dyn Eval,
    pub calls: std::sync::atomic::AtomicUsize,
}

impl<'a> Counted<'a> {
    pub fn new(inner: &'a dyn Eval) -> Self {
        Counted {
            inner,
            calls: std::sync::atomic::AtomicUsize::new(0),
        }
    }
    pub fn count(&self) -> usize {
        self.calls.load(std::sync::atomic::Ordering::Relaxed)
    }
}

impl Eval for Counted<'_> {
    fn solve(&self, density: Density<'_>, bcs: &Bcs) -> Field {
        self.calls
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.inner.solve(density, bcs)
    }
    fn name(&self) -> &'static str {
        self.inner.name()
    }
}
