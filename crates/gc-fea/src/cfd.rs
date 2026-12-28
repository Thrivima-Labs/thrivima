//! 3D D3Q19 Lattice-Boltzmann (LBM) Airflow CFD + Passive-Scalar Thermal Convection.
//!
//! Pure-Rust incompressible airflow solver on a uniform voxel grid (`nx × ny × nz`,
//! capped at 48 cells per axis so simulations finish cleanly in a couple seconds):
//! - D3Q19 BGK collision with Smagorinsky sub-grid scale (SGS) eddy-viscosity
//!   stabilization so high-Reynolds enclosure flows stay stable.
//! - Half-way bounce-back no-slip solid obstacles and duct walls.
//! - Guo-Zheng-Shi non-equilibrium extrapolation at inlet (prescribed velocity)
//!   and outlet (constant ambient pressure / zero-gradient velocity).
//! - Monotone upwind advection + central diffusion passive scalar solver for air
//!   temperature with arbitrary internal volumetric heat sources (W).

use crate::linalg::V3;
use crate::mesh::Domain;
use crate::FeaError;
use serde::{Deserialize, Serialize};
use std::time::Instant;

/// Maximum cells per axis (48³ = 110,592 voxels keeps solves fast and memory bounded).
pub const MAX_AXIS_CELLS: usize = 48;
/// Default maximum cells along the longest bounding-box axis.
pub const DEFAULT_MAX_AXIS: usize = 28;

/// Standard air properties at ~25 °C (SI).
const RHO_AIR: f64 = 1.184; // kg/m³
const NU_AIR: f64 = 1.56e-5; // m²/s
const CP_AIR: f64 = 1005.0; // J/(kg·K)
const K_AIR: f64 = 0.026; // W/(m·K)
const ALPHA_AIR: f64 = K_AIR / (RHO_AIR * CP_AIR); // ~2.185e-5 m²/s

/// D3Q19 discrete velocity vectors `[cx, cy, cz]`.
const CX: [i32; 19] = [0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0];
const CY: [i32; 19] = [0, 0, 0, 1, -1, 0, 0, 1, -1, -1, 1, 0, 0, 0, 0, 1, -1, 1, -1];
const CZ: [i32; 19] = [0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, 1, -1, -1, 1, 1, -1, -1, 1];

/// D3Q19 quadrature weights (sum = 1.0).
const W: [f64; 19] = [
    1.0 / 3.0,
    1.0 / 18.0,
    1.0 / 18.0,
    1.0 / 18.0,
    1.0 / 18.0,
    1.0 / 18.0,
    1.0 / 18.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
];

/// Opposite direction index for bounce-back.
const OPP: [usize; 19] = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17];

/// Which bounding-box face acts as inlet or outlet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BoxFace {
    NegX,
    PosX,
    NegY,
    PosY,
    NegZ,
    PosZ,
}

impl BoxFace {
    pub fn parse(s: &str) -> Result<Self, FeaError> {
        match s.trim().to_ascii_lowercase().as_str() {
            "-x" | "neg_x" | "negx" | "left" => Ok(BoxFace::NegX),
            "+x" | "x" | "pos_x" | "posx" | "right" => Ok(BoxFace::PosX),
            "-y" | "neg_y" | "negy" | "front" => Ok(BoxFace::NegY),
            "+y" | "y" | "pos_y" | "posy" | "back" => Ok(BoxFace::PosY),
            "-z" | "neg_z" | "negz" | "bottom" => Ok(BoxFace::NegZ),
            "+z" | "z" | "pos_z" | "posz" | "top" => Ok(BoxFace::PosZ),
            other => Err(FeaError::Input(format!(
                "unknown CFD face `{other}`: use -x, +x, -y, +y, -z, +z"
            ))),
        }
    }

    pub fn opposite(self) -> Self {
        match self {
            BoxFace::NegX => BoxFace::PosX,
            BoxFace::PosX => BoxFace::NegX,
            BoxFace::NegY => BoxFace::PosY,
            BoxFace::PosY => BoxFace::NegY,
            BoxFace::NegZ => BoxFace::PosZ,
            BoxFace::PosZ => BoxFace::NegZ,
        }
    }

    /// Axis index (0=X, 1=Y, 2=Z) and inward unit sign (+1 for Neg face, -1 for Pos face).
    fn axis_and_inward(self) -> (usize, i32) {
        match self {
            BoxFace::NegX => (0, 1),
            BoxFace::PosX => (0, -1),
            BoxFace::NegY => (1, 1),
            BoxFace::PosY => (1, -1),
            BoxFace::NegZ => (2, 1),
            BoxFace::PosZ => (2, -1),
        }
    }

    /// Inward unit flow direction vector (pointing into the domain from this face).
    fn inward_vec(self) -> V3 {
        let (ax, s) = self.axis_and_inward();
        let mut v = [0.0; 3];
        v[ax] = s as f64;
        v
    }
}

/// Internal volumetric heat source inside the airflow domain (e.g. PCB / CPU / motor).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CfdHeatSource {
    pub label: String,
    /// Center position in world coordinates, mm.
    pub center_mm: V3,
    /// Spherical radius over which heat is deposited into fluid cells, mm.
    pub radius_mm: f64,
    /// Total thermal power dissipated into air, W.
    pub power_w: f64,
}

/// Configuration for a 3D airflow CFD run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CfdConfig {
    pub inlet_face: BoxFace,
    pub outlet_face: BoxFace,
    /// Prescribed uniform inlet air velocity, m/s (positive into the domain).
    pub inlet_velocity_m_s: f64,
    /// Inlet air temperature, °C.
    #[serde(default = "default_ambient")]
    pub inlet_temp_c: f64,
    /// Optional internal heat sources dissipating into the air.
    #[serde(default)]
    pub heat_sources: Vec<CfdHeatSource>,
    /// Target maximum grid cells along the longest axis (clamped 8..=48, default 28).
    #[serde(default = "default_resolution")]
    pub resolution: usize,
    /// Maximum LBM time steps (default 400).
    #[serde(default = "default_steps")]
    pub max_steps: usize,
    /// Optional padding around the solid bounding box (mm) for external flow;
    /// 0.0 runs inside the solid's own bounding box (e.g. enclosure cavity / heatsink channel).
    #[serde(default)]
    pub padding_mm: f64,
}

fn default_ambient() -> f64 {
    25.0
}
fn default_resolution() -> usize {
    DEFAULT_MAX_AXIS
}
fn default_steps() -> usize {
    400
}

/// Mid-plane summary of velocity and temperature across the flow cross-section.
#[derive(Debug, Clone, Serialize)]
pub struct CfdSliceSummary {
    pub plane: String,
    pub centerline_velocity_m_s: f64,
    pub mean_velocity_m_s: f64,
    pub max_velocity_m_s: f64,
    pub mean_temp_c: f64,
    pub max_temp_c: f64,
}

/// 3D Airflow CFD result.
#[derive(Debug, Clone, Serialize)]
pub struct CfdResult {
    pub grid: [usize; 3],
    pub voxel_size_mm: f64,
    pub domain_min_mm: V3,
    pub domain_max_mm: V3,
    pub fluid_cells: usize,
    pub solid_cells: usize,
    pub steps: usize,
    pub converged: bool,
    pub max_velocity_m_s: f64,
    pub mean_velocity_m_s: f64,
    pub pressure_drop_pa: f64,
    pub inlet_flow_l_min: f64,
    pub outlet_flow_l_min: f64,
    pub flow_rate_cfm: f64,
    pub mass_conservation_err_pct: f64,
    pub inlet_temp_c: f64,
    pub outlet_mean_temp_c: f64,
    pub peak_air_temp_c: f64,
    pub peak_temp_at_mm: V3,
    pub total_heat_power_w: f64,
    pub thermal_resistance_c_per_w: Option<f64>,
    /// Fraction of fluid cells with speed < 10 % of inlet velocity (dead zones).
    pub stagnation_fraction: f64,
    pub mid_slice: CfdSliceSummary,
    pub ms: f64,
    /// Per-voxel velocity magnitude (m/s), flattened `x + nx*(y + ny*z)`.
    #[serde(skip_serializing)]
    pub velocity_mag_m_s: Vec<f64>,
    /// Per-voxel air temperature (°C).
    #[serde(skip_serializing)]
    pub temp_c: Vec<f64>,
}

#[inline]
fn feq(rho: f64, ux: f64, uy: f64, uz: f64, q: usize) -> f64 {
    let cu = CX[q] as f64 * ux + CY[q] as f64 * uy + CZ[q] as f64 * uz;
    let u2 = ux * ux + uy * uy + uz * uz;
    W[q] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * u2)
}

#[inline]
fn idx3(x: usize, y: usize, z: usize, nx: usize, ny: usize) -> usize {
    (z * ny + y) * nx + x
}

/// Voxelize a `Domain` into a uniform cubic CFD grid (solid voxels = inside domain).
pub fn voxelize_domain(
    domain: &dyn Domain,
    resolution: usize,
    padding_mm: f64,
) -> Result<(V3, [usize; 3], f64, Vec<bool>), FeaError> {
    let (lo_raw, hi_raw) = domain.bounds();
    let pad = padding_mm.max(0.0);
    let lo = [lo_raw[0] - pad, lo_raw[1] - pad, lo_raw[2] - pad];
    let hi = [hi_raw[0] + pad, hi_raw[1] + pad, hi_raw[2] + pad];
    let span = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    let max_span = span[0].max(span[1]).max(span[2]);
    if !(max_span.is_finite() && max_span > 1e-6) {
        return Err(FeaError::Input("CFD domain has degenerate bounds".into()));
    }
    let res = resolution.clamp(8, MAX_AXIS_CELLS);
    let dx = max_span / res as f64;
    let n = [0, 1, 2].map(|a| ((span[a] / dx).ceil() as usize).clamp(4, MAX_AXIS_CELLS));
    let total = n[0] * n[1] * n[2];
    let mut pts = Vec::with_capacity(total);
    for z in 0..n[2] {
        for y in 0..n[1] {
            for x in 0..n[0] {
                pts.push([
                    lo[0] + (x as f64 + 0.5) * dx,
                    lo[1] + (y as f64 + 0.5) * dx,
                    lo[2] + (z as f64 + 0.5) * dx,
                ]);
            }
        }
    }
    let solid = domain.classify(&pts)?;
    Ok((lo, n, dx, solid))
}

/// Run the 3D D3Q19 LBM + passive-scalar thermal solver on an explicit voxel mask.
pub fn solve_cfd_grid(
    origin_mm: V3,
    grid: [usize; 3],
    voxel_size_mm: f64,
    solid: &[bool],
    cfg: &CfdConfig,
) -> Result<CfdResult, FeaError> {
    let t0 = Instant::now();
    let [nx, ny, nz] = grid;
    let ncell = nx * ny * nz;
    if solid.len() != ncell {
        return Err(FeaError::Input(
            "CFD solid mask length must equal nx * ny * nz".into(),
        ));
    }
    if nx < 4 || ny < 4 || nz < 4 || nx > MAX_AXIS_CELLS || ny > MAX_AXIS_CELLS || nz > MAX_AXIS_CELLS
    {
        return Err(FeaError::Input(format!(
            "CFD grid dimensions must be in 4..={MAX_AXIS_CELLS}, got {grid:?}"
        )));
    }
    if !(cfg.inlet_velocity_m_s.is_finite() && cfg.inlet_velocity_m_s > 0.0) {
        return Err(FeaError::Input(
            "inlet_velocity_m_s must be positive".into(),
        ));
    }
    if !(voxel_size_mm.is_finite() && voxel_size_mm > 0.0) {
        return Err(FeaError::Input("voxel_size_mm must be positive".into()));
    }
    if cfg.inlet_face == cfg.outlet_face {
        return Err(FeaError::Input(
            "inlet_face and outlet_face must be different faces".into(),
        ));
    }

    let solid_cells = solid.iter().filter(|&&s| s).count();
    let fluid_cells = ncell - solid_cells;
    if fluid_cells == 0 {
        return Err(FeaError::Input(
            "CFD domain has zero fluid cells (the solid fills the entire bounding box): add padding_mm or hollow out the enclosure".into(),
        ));
    }

    // Physical <-> lattice scaling.
    let dx_m = voxel_size_mm * 1e-3;
    let u_lb = 0.04; // Low Mach (~0.069) for crisp incompressibility and rock-solid stability.
    let c_u = cfg.inlet_velocity_m_s / u_lb; // m/s per lattice velocity unit
    let dt_s = dx_m / c_u; // s per lattice step
    let c_nu = dx_m * c_u; // m²/s per lattice viscosity unit
    let nu_lb = NU_AIR / c_nu;
    let tau_0 = (3.0 * nu_lb + 0.5).max(0.56);
    let cs_smag = 0.16; // Smagorinsky sub-grid constant

    let in_vec = cfg.inlet_face.inward_vec();
    let u_in_lb = [in_vec[0] * u_lb, in_vec[1] * u_lb, in_vec[2] * u_lb];

    // Tag inlet and outlet fluid cells + their interior neighbor indices.
    let mut inlet_cells: Vec<(usize, usize)> = Vec::new();
    let mut outlet_cells: Vec<(usize, usize)> = Vec::new();
    let face_cells = |face: BoxFace| -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        for z in 0..nz {
            for y in 0..ny {
                for x in 0..nx {
                    let on_face = match face {
                        BoxFace::NegX => x == 0,
                        BoxFace::PosX => x == nx - 1,
                        BoxFace::NegY => y == 0,
                        BoxFace::PosY => y == ny - 1,
                        BoxFace::NegZ => z == 0,
                        BoxFace::PosZ => z == nz - 1,
                    };
                    if !on_face {
                        continue;
                    }
                    let id = idx3(x, y, z, nx, ny);
                    if solid[id] {
                        continue;
                    }
                    let (ax, s) = face.axis_and_inward();
                    let mut nb = [x as i32, y as i32, z as i32];
                    nb[ax] += s;
                    let nb_id = idx3(nb[0] as usize, nb[1] as usize, nb[2] as usize, nx, ny);
                    if !solid[nb_id] {
                        out.push((id, nb_id));
                    }
                }
            }
        }
        out
    };
    inlet_cells.extend(face_cells(cfg.inlet_face));
    outlet_cells.extend(face_cells(cfg.outlet_face));
    if inlet_cells.is_empty() {
        return Err(FeaError::Input(
            "inlet face is completely blocked by solid geometry".into(),
        ));
    }
    if outlet_cells.is_empty() {
        return Err(FeaError::Input(
            "outlet face is completely blocked by solid geometry".into(),
        ));
    }

    // Initialize fluid cells at uniform equilibrium inlet velocity to avoid
    // exciting an artificial quarter-wave acoustic shock down the duct.
    let mut f = vec![0.0f64; ncell * 19];
    let mut f_post = vec![0.0f64; ncell * 19];
    let mut rho = vec![1.0f64; ncell];
    let mut ux = vec![0.0f64; ncell];
    let mut uy = vec![0.0f64; ncell];
    let mut uz = vec![0.0f64; ncell];
    let mut nu_sgs_field = vec![0.0f64; ncell];

    for i in 0..ncell {
        if solid[i] {
            continue;
        }
        ux[i] = u_in_lb[0];
        uy[i] = u_in_lb[1];
        uz[i] = u_in_lb[2];
        for q in 0..19 {
            f[i * 19 + q] = feq(1.0, u_in_lb[0], u_in_lb[1], u_in_lb[2], q);
        }
    }

    let max_steps = cfg.max_steps.clamp(40, 1500);
    let mut converged = false;
    let mut steps_done = 0usize;
    let mut prev_mean_u = 0.0f64;

    // Main LBM time-stepping loop.
    for step in 1..=max_steps {
        steps_done = step;

        // 1. Macroscopic moments + Smagorinsky BGK collision on fluid cells.
        for i in 0..ncell {
            if solid[i] {
                continue;
            }
            let base = i * 19;
            let mut r = 0.0;
            let mut vx = 0.0;
            let mut vy = 0.0;
            let mut vz = 0.0;
            for q in 0..19 {
                let fq = f[base + q];
                r += fq;
                vx += CX[q] as f64 * fq;
                vy += CY[q] as f64 * fq;
                vz += CZ[q] as f64 * fq;
            }
            if r <= 0.1 || !r.is_finite() {
                r = 1.0;
            }
            let inv_r = 1.0 / r;
            vx = (vx * inv_r).clamp(-0.25, 0.25);
            vy = (vy * inv_r).clamp(-0.25, 0.25);
            vz = (vz * inv_r).clamp(-0.25, 0.25);
            rho[i] = r;
            ux[i] = vx;
            uy[i] = vy;
            uz[i] = vz;

            // Compute equilibrium and non-equilibrium momentum flux tensor for Smagorinsky SGS.
            let mut feq_arr = [0.0f64; 19];
            let mut pxx = 0.0;
            let mut pyy = 0.0;
            let mut pzz = 0.0;
            let mut pxy = 0.0;
            let mut pxz = 0.0;
            let mut pyz = 0.0;
            for q in 0..19 {
                let eq_q = feq(r, vx, vy, vz, q);
                feq_arr[q] = eq_q;
                let neq = f[base + q] - eq_q;
                let cx = CX[q] as f64;
                let cy = CY[q] as f64;
                let cz = CZ[q] as f64;
                pxx += cx * cx * neq;
                pyy += cy * cy * neq;
                pzz += cz * cz * neq;
                pxy += cx * cy * neq;
                pxz += cx * cz * neq;
                pyz += cy * cz * neq;
            }
            let q_norm =
                (pxx * pxx + pyy * pyy + pzz * pzz + 2.0 * (pxy * pxy + pxz * pxz + pyz * pyz))
                    .sqrt();
            let sgs_term = 18.0 * std::f64::consts::SQRT_2 * cs_smag * cs_smag * q_norm * inv_r;
            let tau_eff = (0.5 * (tau_0 + (tau_0 * tau_0 + sgs_term).sqrt())).max(0.52);
            let omega = 1.0 / tau_eff;
            nu_sgs_field[i] = ((tau_eff - 0.5) / 3.0).max(nu_lb);

            for q in 0..19 {
                f_post[base + q] = f[base + q] - omega * (f[base + q] - feq_arr[q]);
            }
        }

        // 2. Pull-scheme streaming with half-way bounce-back on solid voxels and domain side walls.
        for z in 0..nz {
            for y in 0..ny {
                for x in 0..nx {
                    let i = idx3(x, y, z, nx, ny);
                    if solid[i] {
                        continue;
                    }
                    let dst = i * 19;
                    for q in 0..19 {
                        let sx = x as i32 - CX[q];
                        let sy = y as i32 - CY[q];
                        let sz = z as i32 - CZ[q];
                        if sx >= 0
                            && sx < nx as i32
                            && sy >= 0
                            && sy < ny as i32
                            && sz >= 0
                            && sz < nz as i32
                        {
                            let s_id = idx3(sx as usize, sy as usize, sz as usize, nx, ny);
                            if !solid[s_id] {
                                f[dst + q] = f_post[s_id * 19 + q];
                                continue;
                            }
                        }
                        // Half-way bounce-back from wall.
                        f[dst + q] = f_post[dst + OPP[q]];
                    }
                }
            }
        }

        // Helper: compute exact post-streaming moments (rho, ux, uy, uz) of a cell from current `f`.
        let cell_moments = |f_arr: &[f64], cell_id: usize| -> (f64, f64, f64, f64) {
            let base = cell_id * 19;
            let mut r = 0.0;
            let mut vx = 0.0;
            let mut vy = 0.0;
            let mut vz = 0.0;
            for q in 0..19 {
                let fq = f_arr[base + q];
                r += fq;
                vx += CX[q] as f64 * fq;
                vy += CY[q] as f64 * fq;
                vz += CZ[q] as f64 * fq;
            }
            if r <= 0.1 || !r.is_finite() {
                return (1.0, 0.0, 0.0, 0.0);
            }
            let inv_r = 1.0 / r;
            (
                r,
                (vx * inv_r).clamp(-0.25, 0.25),
                (vy * inv_r).clamp(-0.25, 0.25),
                (vz * inv_r).clamp(-0.25, 0.25),
            )
        };

        // 3. Inlet BC: prescribed velocity via Guo-Zheng-Shi non-equilibrium extrapolation
        // using current post-streaming neighbor moments so Σ f_neq = 0 and Σ c f_neq = 0 exactly.
        let uix = u_in_lb[0];
        let uiy = u_in_lb[1];
        let uiz = u_in_lb[2];
        for &(id, nb) in &inlet_cells {
            let (rn, unx, uny, unz) = cell_moments(&f, nb);
            let dst = id * 19;
            let src = nb * 19;
            for q in 0..19 {
                let neq = f[src + q] - feq(rn, unx, uny, unz, q);
                f[dst + q] = feq(rn, uix, uiy, uiz, q) + neq;
            }
        }

        // 4. Outlet BC: constant ambient pressure (rho = 1.0), extrapolated velocity from current neighbor.
        for &(id, nb) in &outlet_cells {
            let (rn, unx, uny, unz) = cell_moments(&f, nb);
            let dst = id * 19;
            let src = nb * 19;
            for q in 0..19 {
                let neq = f[src + q] - feq(rn, unx, uny, unz, q);
                f[dst + q] = feq(1.0, unx, uny, unz, q) + neq;
            }
        }

        // 5. Convergence check every 40 steps after ramp-up.
        if step >= 80 && step % 40 == 0 {
            let mut sum_u = 0.0;
            for (i, &is_solid) in solid.iter().enumerate() {
                if !is_solid {
                    let (_, vx, vy, vz) = cell_moments(&f, i);
                    sum_u += (vx * vx + vy * vy + vz * vz).sqrt();
                }
            }
            let mean_u = sum_u / fluid_cells as f64;
            if prev_mean_u > 1e-12 && (mean_u - prev_mean_u).abs() / prev_mean_u < 1e-3 {
                converged = true;
                break;
            }
            prev_mean_u = mean_u;
        }
    }

    // Final macroscopic velocity & density recovery directly from converged `f`.
    for i in 0..ncell {
        if solid[i] {
            continue;
        }
        let base = i * 19;
        let mut r = 0.0;
        let mut vx = 0.0;
        let mut vy = 0.0;
        let mut vz = 0.0;
        for q in 0..19 {
            let fq = f[base + q];
            r += fq;
            vx += CX[q] as f64 * fq;
            vy += CY[q] as f64 * fq;
            vz += CZ[q] as f64 * fq;
        }
        if r <= 0.1 || !r.is_finite() {
            r = 1.0;
        }
        let inv_r = 1.0 / r;
        rho[i] = r;
        ux[i] = (vx * inv_r).clamp(-0.25, 0.25);
        uy[i] = (vy * inv_r).clamp(-0.25, 0.25);
        uz[i] = (vz * inv_r).clamp(-0.25, 0.25);
    }

    let mut vel_mag = vec![0.0f64; ncell];
    let mut max_v = 0.0f64;
    let mut sum_v = 0.0f64;
    let mut stag_count = 0usize;
    let stag_thresh = 0.1 * cfg.inlet_velocity_m_s;
    for i in 0..ncell {
        if solid[i] {
            continue;
        }
        let v = (ux[i] * ux[i] + uy[i] * uy[i] + uz[i] * uz[i]).sqrt() * c_u;
        vel_mag[i] = v;
        max_v = max_v.max(v);
        sum_v += v;
        if v < stag_thresh {
            stag_count += 1;
        }
    }
    let mean_v = sum_v / fluid_cells as f64;
    let stagnation_fraction = stag_count as f64 / fluid_cells as f64;

    // Pressure drop & flow rates at inlet and outlet.
    let (in_ax, in_sign) = cfg.inlet_face.axis_and_inward();
    let (out_ax, out_sign) = cfg.outlet_face.axis_and_inward();
    // Outward normal of outlet is -inward.
    let out_flow_sign = -(out_sign as f64);
    let in_flow_sign = in_sign as f64;

    let mut rho_in_sum = 0.0;
    let mut q_in_m3_s = 0.0;
    for &(id, _) in &inlet_cells {
        rho_in_sum += rho[id];
        let u_comp = match in_ax {
            0 => ux[id],
            1 => uy[id],
            _ => uz[id],
        };
        q_in_m3_s += (u_comp * in_flow_sign * c_u) * dx_m * dx_m;
    }
    let rho_in_mean = rho_in_sum / inlet_cells.len() as f64;

    let mut rho_out_sum = 0.0;
    let mut q_out_m3_s = 0.0;
    for &(id, _) in &outlet_cells {
        rho_out_sum += rho[id];
        let u_comp = match out_ax {
            0 => ux[id],
            1 => uy[id],
            _ => uz[id],
        };
        q_out_m3_s += (u_comp * out_flow_sign * c_u) * dx_m * dx_m;
    }
    let rho_out_mean = rho_out_sum / outlet_cells.len() as f64;

    // Pressure drop ΔP = (ρ_in - ρ_out) * c_s² * ρ_air * C_u² (Pa).
    let pressure_drop_pa = ((rho_in_mean - rho_out_mean) / 3.0) * RHO_AIR * c_u * c_u;
    let inlet_flow_l_min = q_in_m3_s * 60_000.0;
    let outlet_flow_l_min = q_out_m3_s * 60_000.0;
    let flow_rate_cfm = q_in_m3_s * 2118.88;
    let mass_conservation_err_pct = if q_in_m3_s.abs() > 1e-12 {
        ((q_in_m3_s - q_out_m3_s).abs() / q_in_m3_s.abs()) * 100.0
    } else {
        0.0
    };

    // 6. Passive-scalar thermal advection-diffusion solver on the converged velocity field.
    let mut temp = vec![cfg.inlet_temp_c; ncell];
    let mut heat_rate_per_step = vec![0.0f64; ncell]; // °C per lattice step
    let mut total_heat_power_w = 0.0f64;
    let voxel_heat_cap = RHO_AIR * CP_AIR * dx_m * dx_m * dx_m; // J/K per voxel

    for hs in &cfg.heat_sources {
        if !(hs.power_w.is_finite() && hs.power_w > 0.0) {
            continue;
        }
        total_heat_power_w += hs.power_w;
        let r2 = hs.radius_mm.max(voxel_size_mm).powi(2);
        let mut cells_hit = Vec::new();
        let mut best_cell = None;
        let mut best_d2 = f64::INFINITY;
        for z in 0..nz {
            for y in 0..ny {
                for x in 0..nx {
                    let id = idx3(x, y, z, nx, ny);
                    if solid[id] {
                        continue;
                    }
                    let px = origin_mm[0] + (x as f64 + 0.5) * voxel_size_mm;
                    let py = origin_mm[1] + (y as f64 + 0.5) * voxel_size_mm;
                    let pz = origin_mm[2] + (z as f64 + 0.5) * voxel_size_mm;
                    let d2 = (px - hs.center_mm[0]).powi(2)
                        + (py - hs.center_mm[1]).powi(2)
                        + (pz - hs.center_mm[2]).powi(2);
                    if d2 <= r2 {
                        cells_hit.push(id);
                    }
                    if d2 < best_d2 {
                        best_d2 = d2;
                        best_cell = Some(id);
                    }
                }
            }
        }
        if cells_hit.is_empty() {
            if let Some(c) = best_cell {
                cells_hit.push(c);
            }
        }
        if !cells_hit.is_empty() {
            let p_cell = hs.power_w / cells_hit.len() as f64;
            let dt_step = (p_cell / voxel_heat_cap) * dt_s;
            for id in cells_hit {
                heat_rate_per_step[id] += dt_step;
            }
        }
    }

    if total_heat_power_w > 0.0 {
        // Explicit monotone upwind advection + central diffusion (adiabatic walls).
        let alpha_mol_lb = ALPHA_AIR / c_nu;
        let mut temp_next = temp.clone();
        let mut is_inlet = vec![false; ncell];
        for &(id, _) in &inlet_cells {
            is_inlet[id] = true;
        }
        // Run enough advection transit steps for thermal plume to flush through the domain.
        let transit_steps = (((nx.max(ny).max(nz) as f64) / u_lb) * 2.5) as usize;
        let t_steps = transit_steps.clamp(200, 1000);
        for _ in 0..t_steps {
            for z in 0..nz {
                for y in 0..ny {
                    for x in 0..nx {
                        let i = idx3(x, y, z, nx, ny);
                        if solid[i] || is_inlet[i] {
                            temp_next[i] = cfg.inlet_temp_c;
                            continue;
                        }
                        let ti = temp[i];
                        // Effective lattice thermal diffusivity (molecular + turbulent Pr_t = 0.85),
                        // clamped so CFL + diffusion stability holds strictly.
                        let alpha = (alpha_mol_lb + nu_sgs_field[i] / 0.85).min(0.08);
                        let vx = ux[i];
                        let vy = uy[i];
                        let vz = uz[i];

                        // Helper to fetch neighbor T (adiabatic wall -> same T as self).
                        let nb_t = |nx_i: i32, ny_i: i32, nz_i: i32| -> f64 {
                            if nx_i < 0
                                || nx_i >= nx as i32
                                || ny_i < 0
                                || ny_i >= ny as i32
                                || nz_i < 0
                                || nz_i >= nz as i32
                            {
                                return ti;
                            }
                            let nid = idx3(nx_i as usize, ny_i as usize, nz_i as usize, nx, ny);
                            if solid[nid] {
                                ti
                            } else {
                                temp[nid]
                            }
                        };

                        let tx_m = nb_t(x as i32 - 1, y as i32, z as i32);
                        let tx_p = nb_t(x as i32 + 1, y as i32, z as i32);
                        let ty_m = nb_t(x as i32, y as i32 - 1, z as i32);
                        let ty_p = nb_t(x as i32, y as i32 + 1, z as i32);
                        let tz_m = nb_t(x as i32, y as i32, z as i32 - 1);
                        let tz_p = nb_t(x as i32, y as i32, z as i32 + 1);

                        // First-order upwind advection (strictly TVD / oscillation-free).
                        let adv_x = if vx >= 0.0 {
                            vx * (ti - tx_m)
                        } else {
                            vx * (tx_p - ti)
                        };
                        let adv_y = if vy >= 0.0 {
                            vy * (ti - ty_m)
                        } else {
                            vy * (ty_p - ti)
                        };
                        let adv_z = if vz >= 0.0 {
                            vz * (ti - tz_m)
                        } else {
                            vz * (tz_p - ti)
                        };
                        let lap = (tx_m + tx_p + ty_m + ty_p + tz_m + tz_p) - 6.0 * ti;
                        temp_next[i] = ti - (adv_x + adv_y + adv_z) + alpha * lap + heat_rate_per_step[i];
                    }
                }
            }
            for &(id, nb) in &outlet_cells {
                temp_next[id] = temp_next[nb];
            }
            std::mem::swap(&mut temp, &mut temp_next);
        }
    }

    let mut peak_temp = cfg.inlet_temp_c;
    let mut peak_temp_at = origin_mm;
    for z in 0..nz {
        for y in 0..ny {
            for x in 0..nx {
                let i = idx3(x, y, z, nx, ny);
                if solid[i] {
                    continue;
                }
                if temp[i] > peak_temp {
                    peak_temp = temp[i];
                    peak_temp_at = [
                        origin_mm[0] + (x as f64 + 0.5) * voxel_size_mm,
                        origin_mm[1] + (y as f64 + 0.5) * voxel_size_mm,
                        origin_mm[2] + (z as f64 + 0.5) * voxel_size_mm,
                    ];
                }
            }
        }
    }

    let outlet_mean_temp_c = if !outlet_cells.is_empty() {
        outlet_cells.iter().map(|&(id, _)| temp[id]).sum::<f64>() / outlet_cells.len() as f64
    } else {
        cfg.inlet_temp_c
    };

    let thermal_resistance_c_per_w = if total_heat_power_w > 1e-12 {
        Some((peak_temp - cfg.inlet_temp_c).max(0.0) / total_heat_power_w)
    } else {
        None
    };

    // Mid-plane slice perpendicular to inlet axis.
    let mid_idx = match in_ax {
        0 => nx / 2,
        1 => ny / 2,
        _ => nz / 2,
    };
    let mut sl_count = 0usize;
    let mut sl_v_sum = 0.0;
    let mut sl_v_max = 0.0f64;
    let mut sl_t_sum = 0.0;
    let mut sl_t_max = cfg.inlet_temp_c;
    for z in 0..nz {
        for y in 0..ny {
            for x in 0..nx {
                let on_mid = match in_ax {
                    0 => x == mid_idx,
                    1 => y == mid_idx,
                    _ => z == mid_idx,
                };
                if !on_mid {
                    continue;
                }
                let i = idx3(x, y, z, nx, ny);
                if solid[i] {
                    continue;
                }
                sl_count += 1;
                sl_v_sum += vel_mag[i];
                sl_v_max = sl_v_max.max(vel_mag[i]);
                sl_t_sum += temp[i];
                sl_t_max = sl_t_max.max(temp[i]);
            }
        }
    }
    let center_id = idx3(nx / 2, ny / 2, nz / 2, nx, ny);
    let mid_slice = CfdSliceSummary {
        plane: match in_ax {
            0 => format!("X = {:.1} mm", origin_mm[0] + (mid_idx as f64 + 0.5) * voxel_size_mm),
            1 => format!("Y = {:.1} mm", origin_mm[1] + (mid_idx as f64 + 0.5) * voxel_size_mm),
            _ => format!("Z = {:.1} mm", origin_mm[2] + (mid_idx as f64 + 0.5) * voxel_size_mm),
        },
        centerline_velocity_m_s: if solid[center_id] { 0.0 } else { vel_mag[center_id] },
        mean_velocity_m_s: if sl_count > 0 { sl_v_sum / sl_count as f64 } else { 0.0 },
        max_velocity_m_s: sl_v_max,
        mean_temp_c: if sl_count > 0 {
            sl_t_sum / sl_count as f64
        } else {
            cfg.inlet_temp_c
        },
        max_temp_c: sl_t_max,
    };

    Ok(CfdResult {
        grid,
        voxel_size_mm,
        domain_min_mm: origin_mm,
        domain_max_mm: [
            origin_mm[0] + nx as f64 * voxel_size_mm,
            origin_mm[1] + ny as f64 * voxel_size_mm,
            origin_mm[2] + nz as f64 * voxel_size_mm,
        ],
        fluid_cells,
        solid_cells,
        steps: steps_done,
        converged,
        max_velocity_m_s: max_v,
        mean_velocity_m_s: mean_v,
        pressure_drop_pa,
        inlet_flow_l_min,
        outlet_flow_l_min,
        flow_rate_cfm,
        mass_conservation_err_pct,
        inlet_temp_c: cfg.inlet_temp_c,
        outlet_mean_temp_c,
        peak_air_temp_c: peak_temp,
        peak_temp_at_mm: peak_temp_at,
        total_heat_power_w,
        thermal_resistance_c_per_w,
        stagnation_fraction,
        mid_slice,
        ms: t0.elapsed().as_secs_f64() * 1e3,
        velocity_mag_m_s: vel_mag,
        temp_c: temp,
    })
}

/// Run 3D LBM airflow CFD around/inside a `Domain` solid obstacle.
pub fn run_cfd(domain: &dyn Domain, cfg: &CfdConfig) -> Result<CfdResult, FeaError> {
    let (origin, grid, dx, solid) = voxelize_domain(domain, cfg.resolution, cfg.padding_mm)?;
    solve_cfd_grid(origin, grid, dx, &solid, cfg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn laminar_duct_develops_parabolic_profile_pressure_drop_and_heating() {
        // 24 × 10 × 10 voxel rectangular air duct, 2 mm voxels -> 48 × 20 × 20 mm.
        let grid = [24, 10, 10];
        let solid = vec![false; 24 * 10 * 10];
        let cfg = CfdConfig {
            inlet_face: BoxFace::NegX,
            outlet_face: BoxFace::PosX,
            inlet_velocity_m_s: 1.5,
            inlet_temp_c: 25.0,
            heat_sources: vec![CfdHeatSource {
                label: "CPU".into(),
                center_mm: [24.0, 10.0, 10.0],
                radius_mm: 4.0,
                power_w: 10.0,
            }],
            resolution: 24,
            max_steps: 260,
            padding_mm: 0.0,
        };

        let res = solve_cfd_grid([0.0, 0.0, 0.0], grid, 2.0, &solid, &cfg).unwrap();

        // 1. Parabolic duct flow: centerline velocity significantly exceeds mean velocity.
        assert!(
            res.mid_slice.centerline_velocity_m_s > 1.25 * res.mid_slice.mean_velocity_m_s,
            "centerline={} vs mean={}",
            res.mid_slice.centerline_velocity_m_s,
            res.mid_slice.mean_velocity_m_s
        );
        // 2. Positive pressure drop from inlet to outlet.
        assert!(
            res.pressure_drop_pa > 0.0,
            "expected positive pressure drop, got {} Pa",
            res.pressure_drop_pa
        );
        // 3. Mass conservation: inlet flow ≈ outlet flow within 5%.
        assert!(
            res.mass_conservation_err_pct < 5.0,
            "mass conservation err = {:.2}% (in={} L/min, out={} L/min)",
            res.mass_conservation_err_pct,
            res.inlet_flow_l_min,
            res.outlet_flow_l_min
        );
        // 4. Thermal convection: heat source raises outlet air and peak air above inlet temp.
        assert!(
            res.outlet_mean_temp_c > res.inlet_temp_c + 1.0,
            "outlet temp {} did not rise above inlet {}",
            res.outlet_mean_temp_c,
            res.inlet_temp_c
        );
        assert!(res.peak_air_temp_c > res.outlet_mean_temp_c);
        assert!(res.thermal_resistance_c_per_w.unwrap() > 0.0);
    }
}
