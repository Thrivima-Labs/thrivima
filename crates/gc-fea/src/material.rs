//! The built-in materials and the print (layer) model.
//!
//! Every number carries where it came from. None of the library values was
//! read off a manufacturer's datasheet in this build (web access was not
//! available when the table was written), so each one is `typical`: a
//! representative value for the class, stated with the range it sits in,
//! which a user should replace with their own filament's datasheet value.
//! A value the user sets is `user`; one computed from others is `derived`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    /// Representative of the material class; not a measured or datasheet value.
    Typical,
    /// Set by the user (their datasheet or test).
    User,
    /// Computed from the other values by a stated rule.
    Derived,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Num {
    pub value: f64,
    pub source: Source,
}

const fn typ(value: f64) -> Num {
    Num {
        value,
        source: Source::Typical,
    }
}

/// One library material: isotropic bulk values plus the default layer ratios.
#[derive(Debug, Clone, Serialize)]
pub struct Material {
    pub key: &'static str,
    pub name: &'static str,
    /// Young's modulus in the layer plane (printed) or of the bulk, MPa.
    pub e_mpa: Num,
    pub poisson: Num,
    pub density_g_cm3: Num,
    /// Strength in the layer plane: tensile yield, or tensile strength for
    /// polymers that break before a clear yield, MPa.
    pub yield_mpa: Num,
    /// E across layers ÷ E in the plane.
    pub e_z_ratio: Num,
    /// Strength across layers (the layer bond) ÷ strength in the plane.
    pub yield_z_ratio: Num,
    /// Printed layer by layer (the layer criterion means something).
    pub printed: bool,
    /// The range the typical values were chosen from, and what they assume.
    pub note: &'static str,
}

/// FDM layer ratios used for every filament: a conservative end of the
/// published spread. Across-layer stiffness is usually 80–100 % of in-plane;
/// across-layer strength is commonly 40–80 % of in-plane, worst for poorly
/// fused or fast-printed parts, so 0.5 is used.
const FDM_E_Z: Num = typ(0.8);
const FDM_Y_Z: Num = typ(0.5);

pub const LIBRARY: &[Material] = &[
    Material {
        key: "pla", name: "PLA", printed: true,
        e_mpa: typ(3000.0), poisson: typ(0.35), density_g_cm3: typ(1.24), yield_mpa: typ(50.0),
        e_z_ratio: FDM_E_Z, yield_z_ratio: FDM_Y_Z,
        note: "Printed, 100 % infill, in the layer plane. Class range: E 2.3–3.6 GPa, tensile strength 40–65 MPa. Brittle: the strength used is the tensile strength.",
    },
    Material {
        key: "petg", name: "PETG", printed: true,
        e_mpa: typ(2000.0), poisson: typ(0.38), density_g_cm3: typ(1.27), yield_mpa: typ(45.0),
        e_z_ratio: FDM_E_Z, yield_z_ratio: FDM_Y_Z,
        note: "Printed, 100 % infill, in the layer plane. Class range: E 1.7–2.2 GPa, tensile yield 40–55 MPa.",
    },
    Material {
        key: "abs", name: "ABS", printed: true,
        e_mpa: typ(2000.0), poisson: typ(0.35), density_g_cm3: typ(1.04), yield_mpa: typ(35.0),
        e_z_ratio: FDM_E_Z, yield_z_ratio: FDM_Y_Z,
        note: "Printed, 100 % infill, in the layer plane. Class range: E 1.8–2.4 GPa, tensile yield 30–45 MPa.",
    },
    Material {
        key: "asa", name: "ASA", printed: true,
        e_mpa: typ(2000.0), poisson: typ(0.35), density_g_cm3: typ(1.07), yield_mpa: typ(40.0),
        e_z_ratio: FDM_E_Z, yield_z_ratio: FDM_Y_Z,
        note: "Printed, 100 % infill, in the layer plane. Class range: E 1.8–2.3 GPa, tensile yield 35–50 MPa.",
    },
    Material {
        key: "pa", name: "PA (nylon)", printed: true,
        e_mpa: typ(1500.0), poisson: typ(0.39), density_g_cm3: typ(1.10), yield_mpa: typ(40.0),
        e_z_ratio: FDM_E_Z, yield_z_ratio: FDM_Y_Z,
        note: "Printed PA6/PA12 class, conditioned (it absorbs water; dry parts are stiffer). Class range: E 1.0–2.5 GPa, tensile yield 30–60 MPa.",
    },
    Material {
        key: "resin", name: "Resin (standard photopolymer)", printed: true,
        e_mpa: typ(2500.0), poisson: typ(0.35), density_g_cm3: typ(1.18), yield_mpa: typ(50.0),
        e_z_ratio: typ(1.0), yield_z_ratio: typ(0.9),
        note: "Post-cured standard SLA/MSLA resin. Class range: E 1.6–2.8 GPa, tensile strength 40–65 MPa. Near-isotropic: layers cure into each other, so 0.9 across layers is assumed.",
    },
    Material {
        key: "al6061", name: "Aluminium 6061-T6", printed: false,
        e_mpa: typ(68900.0), poisson: typ(0.33), density_g_cm3: typ(2.70), yield_mpa: typ(276.0),
        e_z_ratio: typ(1.0), yield_z_ratio: typ(1.0),
        note: "Wrought 6061-T6 nominal handbook values (not re-checked against a sheet in this build). Isotropic: the layer criterion reduces to von Mises.",
    },
    Material {
        key: "steel1018", name: "Steel 1018", printed: false,
        e_mpa: typ(205000.0), poisson: typ(0.29), density_g_cm3: typ(7.87), yield_mpa: typ(370.0),
        e_z_ratio: typ(1.0), yield_z_ratio: typ(1.0),
        note: "Cold-drawn 1018 nominal handbook values (hot-rolled yields lower, about 220 MPa; not re-checked against a sheet in this build). Isotropic.",
    },
];

pub fn find(key: &str) -> Option<&'static Material> {
    let k = key.trim().to_ascii_lowercase().replace([' ', '-', '_'], "");
    LIBRARY.iter().find(|m| {
        m.key == k
            || m.name.to_ascii_lowercase().replace([' ', '-', '_'], "") == k
            || match m.key {
                "pa" => k == "nylon" || k == "pa6" || k == "pa12" || k == "pa(nylon)",
                "al6061" => {
                    k.starts_with("aluminium6061")
                        || k.starts_with("aluminum6061")
                        || k == "6061"
                        || k == "6061t6"
                }
                "steel1018" => k == "1018" || k == "aisi1018",
                _ => false,
            }
    })
}

/// What the user may override (each `None` keeps the library value).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Overrides {
    pub e_mpa: Option<f64>,
    pub poisson: Option<f64>,
    pub density_g_cm3: Option<f64>,
    pub yield_mpa: Option<f64>,
    /// Modulus across layers, MPa (else e_mpa × the library ratio).
    pub e_z_mpa: Option<f64>,
    /// Strength across layers (the layer bond), MPa (else yield × the ratio).
    pub yield_z_mpa: Option<f64>,
}

/// The constants a study runs with, each with its source.
#[derive(Debug, Clone, Serialize)]
pub struct Resolved {
    pub key: String,
    pub name: String,
    pub printed: bool,
    pub e_xy_mpa: Num,
    pub e_z_mpa: Num,
    pub poisson_xy: Num,
    /// Contraction across layers under in-plane load (taken equal to ν).
    pub poisson_xz: Num,
    /// Shear modulus between layers, MPa (Saint-Venant: 1/G = 1/E_xy + 1/E_z + 2ν_xz/E_xy).
    pub g_xz_mpa: Num,
    pub density_g_cm3: Num,
    pub yield_xy_mpa: Num,
    pub yield_z_mpa: Num,
    /// Shear strength of the layer bond, MPa (yield_z / √3, the von Mises relation).
    pub shear_z_mpa: Num,
    pub note: String,
}

fn pick(lib: Num, user: Option<f64>) -> Num {
    match user {
        Some(v) => Num {
            value: v,
            source: Source::User,
        },
        None => lib,
    }
}

pub fn resolve(key: &str, o: &Overrides) -> Result<Resolved, String> {
    let m = find(key).ok_or_else(|| {
        format!(
            "no material `{key}`; the library has: {}",
            LIBRARY
                .iter()
                .map(|m| format!("{} ({})", m.name, m.key))
                .collect::<Vec<_>>()
                .join(", ")
        )
    })?;
    let e = pick(m.e_mpa, o.e_mpa);
    let nu = pick(m.poisson, o.poisson);
    let rho = pick(m.density_g_cm3, o.density_g_cm3);
    let y = pick(m.yield_mpa, o.yield_mpa);
    let ratio_src = |n: Num, base: Num| {
        if n.source == Source::Typical && base.source == Source::Typical {
            Source::Typical
        } else {
            Source::Derived
        }
    };
    let ez = match o.e_z_mpa {
        Some(v) => Num {
            value: v,
            source: Source::User,
        },
        None => Num {
            value: e.value * m.e_z_ratio.value,
            source: ratio_src(m.e_z_ratio, e),
        },
    };
    let yz = match o.yield_z_mpa {
        Some(v) => Num {
            value: v,
            source: Source::User,
        },
        None => Num {
            value: y.value * m.yield_z_ratio.value,
            source: ratio_src(m.yield_z_ratio, y),
        },
    };
    for (name, v, lo, hi) in [
        ("e_mpa", e.value, 1.0, 1e7),
        ("e_z_mpa", ez.value, 1.0, 1e7),
        ("density_g_cm3", rho.value, 0.0, 30.0),
        ("yield_mpa", y.value, 1e-3, 1e5),
        ("yield_z_mpa", yz.value, 1e-3, 1e5),
    ] {
        if !(v.is_finite() && v >= lo && v <= hi) {
            return Err(format!("{name} = {v} is outside {lo}…{hi}"));
        }
    }
    if !(nu.value > -0.99 && nu.value < 0.499) {
        return Err(format!(
            "poisson = {} must be between -0.99 and 0.499",
            nu.value
        ));
    }
    let nxz = Num {
        value: nu.value,
        source: Source::Derived,
    };
    let g = 1.0 / (1.0 / e.value + 1.0 / ez.value + 2.0 * nxz.value / e.value);
    Ok(Resolved {
        key: m.key.into(),
        name: m.name.into(),
        printed: m.printed,
        e_xy_mpa: e,
        e_z_mpa: ez,
        poisson_xy: nu,
        poisson_xz: nxz,
        g_xz_mpa: Num {
            value: g,
            source: Source::Derived,
        },
        density_g_cm3: rho,
        yield_xy_mpa: y,
        yield_z_mpa: yz,
        shear_z_mpa: Num {
            value: yz.value / 3f64.sqrt(),
            source: Source::Derived,
        },
        note: m.note.into(),
    })
}

/// How the part sits on the printer, and how it is filled.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PrintSettings {
    /// The part-frame direction that points up on the printer (the layer
    /// normal): "+z" (default), "-z", "+x", "-x", "+y", "-y", or [x, y, z].
    #[serde(default = "default_up")]
    pub up: serde_json::Value,
    /// Rotation of the part about `up` on the bed, degrees. Layers are
    /// transversely isotropic here, so this moves nothing but the report.
    #[serde(default)]
    pub rotate_deg: f64,
    /// Perimeter walls (with top/bottom skins taken as the same thickness).
    /// With `infill`, the rule of mixtures below is applied.
    #[serde(default)]
    pub walls: Option<u32>,
    /// Extrusion line width, mm (default 0.4).
    #[serde(default)]
    pub line_width: Option<f64>,
    /// Infill fraction 0…1 (default: not modelled, i.e. solid).
    #[serde(default)]
    pub infill: Option<f64>,
}

fn default_up() -> serde_json::Value {
    serde_json::json!("+z")
}

impl Default for PrintSettings {
    fn default() -> Self {
        PrintSettings {
            up: default_up(),
            rotate_deg: 0.0,
            walls: None,
            line_width: None,
            infill: None,
        }
    }
}

/// Parse an up direction: "+z", "-x", "x", or [x, y, z].
pub fn parse_up(v: &serde_json::Value) -> Result<[f64; 3], String> {
    match v {
        serde_json::Value::String(s) => {
            let s = s.trim().to_ascii_lowercase();
            let (sign, ax) = match s.strip_prefix('-') {
                Some(r) => (-1.0, r.to_string()),
                None => (1.0, s.trim_start_matches('+').to_string()),
            };
            let ax = ax.trim_start_matches("axis:");
            match ax {
                "x" => Ok([sign, 0.0, 0.0]),
                "y" => Ok([0.0, sign, 0.0]),
                "z" => Ok([0.0, 0.0, sign]),
                _ => Err(format!("up `{s}`: use +x, -x, +y, -y, +z, -z or [x, y, z]")),
            }
        }
        serde_json::Value::Array(a) => {
            let xs: Vec<f64> = a.iter().filter_map(|x| x.as_f64()).collect();
            if xs.len() != 3 {
                return Err("up: give three numbers [x, y, z]".into());
            }
            crate::linalg::unit([xs[0], xs[1], xs[2]])
                .ok_or_else(|| "up: the vector is zero".into())
        }
        serde_json::Value::Null => Ok([0.0, 0.0, 1.0]),
        other => Err(format!("up: expected \"+z\" or [x, y, z], got {other}")),
    }
}

/// The infill model, when asked for.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct Infill {
    pub walls: u32,
    pub line_width: f64,
    /// walls × line width, mm: material this close to the surface is solid.
    pub wall_thickness: f64,
    pub infill: f64,
}

impl PrintSettings {
    pub fn infill_model(&self) -> Result<Option<Infill>, String> {
        let Some(phi) = self.infill else {
            return Ok(None);
        };
        if !(0.05..=1.0).contains(&phi) {
            return Err(format!(
                "infill {phi} must be a fraction between 0.05 and 1 (0.2 for 20 %)"
            ));
        }
        let walls = self.walls.unwrap_or(2);
        let lw = self.line_width.unwrap_or(0.4);
        if !(0.05..=3.0).contains(&lw) {
            return Err(format!("line_width {lw} mm must be between 0.05 and 3"));
        }
        Ok(Some(Infill {
            walls,
            line_width: lw,
            wall_thickness: walls as f64 * lw,
            infill: phi,
        }))
    }
}

/// Solid fraction of an element whose centroid lies `depth` mm under the
/// surface, for elements of edge `h` (Voigt rule of mixtures: the share of
/// the element inside the wall band is solid, the rest is infill).
pub fn solid_fraction(m: &Infill, depth: f64, h: f64) -> f64 {
    let wall = ((m.wall_thickness - (depth - h / 2.0)) / h).clamp(0.0, 1.0);
    wall + (1.0 - wall) * m.infill
}
