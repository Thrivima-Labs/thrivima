//! CAD import through XDE: the product tree of a STEP or IGES file (assemblies,
//! parts, placed instances, names and colours), healed part shapes, and the
//! inverse for writing assembly files.
//!
//! Every shape comes out in millimetres whatever unit the file was written in;
//! [`ProductTree::unit`] reports what the file said.

use crate::error::{OcctError, Result};
use crate::ffi;
use crate::shape::{shape_list, Shape};
use std::path::Path;

/// File formats the CAD importer reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CadFormat {
    Step,
    Iges,
    Stl,
}

impl CadFormat {
    fn code(self) -> u8 {
        match self {
            CadFormat::Step => 0,
            CadFormat::Iges => 1,
            CadFormat::Stl => 2,
        }
    }

    /// Guess from the first bytes: STEP files start with `ISO-10303-21`;
    /// IGES has fixed 80-column records whose column 73 is the section letter;
    /// STL is either ASCII (`solid ... facet ... vertex`) or binary (`84 + 50*N`).
    pub fn sniff(data: &[u8]) -> Option<CadFormat> {
        let head = &data[..data.len().min(4096)];
        let text = String::from_utf8_lossy(head);
        if text.trim_start().starts_with("ISO-10303-21") {
            return Some(CadFormat::Step);
        }
        let first = text.lines().next().unwrap_or("");
        if first.len() >= 73 && matches!(first.as_bytes()[72], b'S' | b'G') {
            return Some(CadFormat::Iges);
        }
        if crate::stl::sniff_stl(data) {
            return Some(CadFormat::Stl);
        }
        None
    }

    /// From a file name's extension.
    pub fn from_name(name: &str) -> Option<CadFormat> {
        let ext = name.rsplit('.').next()?.to_ascii_lowercase();
        match ext.as_str() {
            "step" | "stp" | "p21" => Some(CadFormat::Step),
            "iges" | "igs" => Some(CadFormat::Iges),
            "stl" => Some(CadFormat::Stl),
            _ => None,
        }
    }
}

/// sRGB colour with alpha, components in 0..=1.
pub type Rgba = [f32; 4];

/// One product: an assembly (children only) or a part (a shape).
#[derive(Debug, Clone)]
pub struct Product {
    /// XDE label entry (`0:1:1:3`): identical for the same file every time.
    pub id: String,
    pub name: String,
    pub is_assembly: bool,
    /// The part's shape in its own coordinates (None for assemblies).
    pub shape: Option<Shape>,
    pub color: Option<Rgba>,
    /// Faces with their own colour: (face index in `shape`, colour).
    pub face_colors: Vec<(u32, Rgba)>,
    pub solids: u32,
    /// Shells that are not part of a solid.
    pub shells: u32,
    /// Faces that are not part of a shell.
    pub free_faces: u32,
}

/// A product placed in its parent assembly (or at the root).
#[derive(Debug, Clone)]
pub struct Instance {
    /// Index of the parent product in [`ProductTree::products`]; None for roots.
    pub parent: Option<usize>,
    pub product: usize,
    pub name: String,
    /// Row-major 4x4, child coordinates to parent coordinates (mm).
    pub transform: [f64; 16],
    pub color: Option<Rgba>,
}

/// A leaf part placed in world coordinates.
#[derive(Debug, Clone)]
pub struct LeafInstance {
    /// Instance indices from the root down to this leaf.
    pub path: Vec<usize>,
    pub product: usize,
    /// Row-major 4x4, part coordinates to world.
    pub transform: [f64; 16],
    /// The nearest instance colour on the path, if any.
    pub color: Option<Rgba>,
}

/// Everything an import needs from one file.
#[derive(Debug, Clone)]
pub struct ProductTree {
    pub products: Vec<Product>,
    pub instances: Vec<Instance>,
    /// The file's length unit as written (`MILLIMETRE`, `INCH`, ...).
    pub unit: String,
    /// Millimetres per file unit (0 when the unit is unknown).
    pub unit_mm: f64,
    pub healed: bool,
    pub warnings: Vec<String>,
}

pub const IDENTITY: [f64; 16] = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// `a · b` for row-major 4x4 matrices.
pub fn mat_mul(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut m = [0.0; 16];
    for r in 0..4 {
        for c in 0..4 {
            m[r * 4 + c] = (0..4).map(|k| a[r * 4 + k] * b[k * 4 + c]).sum();
        }
    }
    m
}

fn rgba(v: &[f32]) -> Option<Rgba> {
    (v.len() >= 4).then(|| [v[0], v[1], v[2], v[3]])
}

fn mat16(v: &[f64]) -> [f64; 16] {
    let mut m = IDENTITY;
    if v.len() == 16 {
        m.copy_from_slice(v);
    }
    m
}

impl ProductTree {
    /// Read a STEP, IGES or STL file. `heal` runs ShapeFix and sews loose faces
    /// and shells into solids where they close (for STL: welds vertices and
    /// merges coplanar triangles into planar faces).
    pub fn read_file(path: &Path, format: CadFormat, heal: bool) -> Result<ProductTree> {
        if format == CadFormat::Stl {
            let data = std::fs::read(path)?;
            return crate::stl::read_stl(&data, heal);
        }
        let p = path
            .to_str()
            .ok_or_else(|| OcctError::Io(format!("path is not valid UTF-8: {}", path.display())))?;
        let out = ffi::xde_read(p, format.code(), heal)?;
        let products = out
            .nodes
            .into_iter()
            .map(|n| {
                let shape = (!n.assembly)
                    .then(|| Shape::from_ptr(n.shape))
                    .filter(|s| !s.is_null());
                Product {
                    id: n.entry,
                    name: n.name,
                    is_assembly: n.assembly,
                    shape,
                    color: rgba(&n.color),
                    face_colors: n
                        .face_colors
                        .iter()
                        .enumerate()
                        .filter_map(|(i, &f)| {
                            rgba(n.face_rgba.get(i * 4..i * 4 + 4)?).map(|c| (f, c))
                        })
                        .collect(),
                    solids: n.solids,
                    shells: n.shells,
                    free_faces: n.faces,
                }
            })
            .collect();
        let instances = out
            .instances
            .into_iter()
            .map(|i| Instance {
                parent: usize::try_from(i.parent).ok(),
                product: i.product as usize,
                name: i.name,
                transform: mat16(&i.matrix),
                color: rgba(&i.color),
            })
            .collect();
        Ok(ProductTree {
            products,
            instances,
            unit: out.unit,
            unit_mm: out.unit_mm,
            healed: heal,
            warnings: out.warnings,
        })
    }

    /// Read STEP, IGES or STL bytes.
    pub fn read(data: &[u8], format: CadFormat, heal: bool) -> Result<ProductTree> {
        if format == CadFormat::Stl {
            return crate::stl::read_stl(data, heal);
        }
        let ext = match format {
            CadFormat::Step => "step",
            CadFormat::Iges => "igs",
            CadFormat::Stl => unreachable!(),
        };
        let tmp = crate::io::TempFile::new(ext);
        std::fs::write(tmp.path(), data)?;
        Self::read_file(tmp.path(), format, heal)
    }

    /// Every leaf part placed in world coordinates, depth first in file order.
    /// A product reachable along a cycle (malformed file) is visited once per
    /// path up to a depth of 64.
    pub fn leaves(&self) -> Vec<LeafInstance> {
        let mut children: Vec<Vec<usize>> = vec![Vec::new(); self.products.len()];
        let mut roots = Vec::new();
        for (i, inst) in self.instances.iter().enumerate() {
            match inst.parent {
                Some(p) if p < children.len() => children[p].push(i),
                Some(_) => {}
                None => roots.push(i),
            }
        }
        let mut out = Vec::new();
        // (instance, path, world transform, inherited colour)
        type Frame = (usize, Vec<usize>, [f64; 16], Option<Rgba>);
        let mut stack: Vec<Frame> = roots
            .iter()
            .rev()
            .map(|&i| {
                let inst = &self.instances[i];
                (i, vec![i], inst.transform, inst.color)
            })
            .collect();
        while let Some((i, path, m, color)) = stack.pop() {
            let prod = self.instances[i].product;
            let Some(p) = self.products.get(prod) else {
                continue;
            };
            if !p.is_assembly {
                out.push(LeafInstance {
                    path,
                    product: prod,
                    transform: m,
                    color,
                });
                continue;
            }
            if path.len() > 64 {
                continue;
            }
            for &c in children[prod].iter().rev() {
                let ci = &self.instances[c];
                let mut cp = path.clone();
                cp.push(c);
                stack.push((c, cp, mat_mul(&m, &ci.transform), color.or(ci.color)));
            }
        }
        out
    }

    /// Totals over the parts (each product counted once).
    pub fn totals(&self) -> (u32, u32, u32) {
        self.products
            .iter()
            .filter(|p| !p.is_assembly)
            .fold((0, 0, 0), |a, p| {
                (a.0 + p.solids, a.1 + p.shells, a.2 + p.free_faces)
            })
    }
}

/// A product for [`write`]: an assembly or a part with a shape.
#[derive(Debug, Clone)]
pub struct WriteProduct {
    pub name: String,
    pub shape: Option<Shape>,
    pub color: Option<Rgba>,
}

/// A placement for [`write`]: `product` inside `parent` (indices into the
/// product list). Products that are never a child are the roots.
#[derive(Debug, Clone)]
pub struct WriteInstance {
    pub parent: usize,
    pub product: usize,
    pub name: String,
    pub transform: [f64; 16],
}

/// Write a product structure to a STEP (AP214) or IGES file in `unit`
/// (`MM`, `M`, `IN`, ...). Products without a shape are assemblies.
pub fn write(
    path: &Path,
    products: &[WriteProduct],
    instances: &[WriteInstance],
    format: CadFormat,
    unit: &str,
) -> Result<()> {
    if format == CadFormat::Stl {
        return Err(OcctError::Unsupported(
            "XDE write supports STEP and IGES only".into(),
        ));
    }
    let shapes: Vec<Shape> = products.iter().filter_map(|p| p.shape.clone()).collect();
    let mut k = 0i64;
    let nodes: Vec<ffi::XdeWriteNode> = products
        .iter()
        .map(|p| ffi::XdeWriteNode {
            name: p.name.clone(),
            assembly: p.shape.is_none(),
            shape_index: if p.shape.is_some() {
                k += 1;
                k - 1
            } else {
                -1
            },
            color: p.color.map(|c| c.to_vec()).unwrap_or_default(),
        })
        .collect();
    let insts: Vec<ffi::XdeWriteInst> = instances
        .iter()
        .map(|i| ffi::XdeWriteInst {
            parent: i.parent as u32,
            product: i.product as u32,
            name: i.name.clone(),
            matrix: i.transform.to_vec(),
        })
        .collect();
    let p = path
        .to_str()
        .ok_or_else(|| OcctError::Io(format!("path is not valid UTF-8: {}", path.display())))?;
    ffi::xde_write(&shape_list(&shapes), &nodes, &insts, format.code(), unit, p)?;
    Ok(())
}

impl Shape {
    /// This shape placed by a rigid row-major 4x4 transform. The result shares
    /// geometry (and any mesh) with `self`; only its location differs.
    pub fn located(&self, m: &[f64; 16]) -> Result<Shape> {
        Shape::wrap(ffi::shape_located(self.raw(), m))
    }

    /// Compact binary BRep (OCCT `BinTools`), with triangulation: the
    /// import cache format. Topology order survives the round trip.
    pub fn to_brep_bin(&self) -> Result<Vec<u8>> {
        Ok(ffi::brep_write_bin(self.raw())?)
    }

    /// Inverse of [`Shape::to_brep_bin`].
    pub fn from_brep_bin(data: &[u8]) -> Result<Shape> {
        Shape::wrap(ffi::brep_read_bin(data))
    }
}
