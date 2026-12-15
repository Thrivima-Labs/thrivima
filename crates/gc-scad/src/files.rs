//! In-memory files for `import()` and `surface()` (documents carry uploaded
//! files; the browser registers them before evaluation).
//!
//! Supported: STL (ASCII + binary) and OFF meshes for `import()`; whitespace
//! separated height grids (`.dat`) for `surface()`.

use crate::csg::Node;
use crate::prims;
use std::cell::RefCell;
use std::collections::HashMap;

thread_local! {
    static FILES: RefCell<HashMap<String, Vec<u8>>> = RefCell::new(HashMap::new());
}

pub fn register_file(name: &str, bytes: Vec<u8>) {
    FILES.with(|f| f.borrow_mut().insert(name.to_string(), bytes));
}

fn with_file<R>(name: &str, f: impl FnOnce(&[u8]) -> R) -> Option<R> {
    FILES.with(|files| {
        let files = files.borrow();
        // Match by exact path, then by file name.
        let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
        files
            .get(name)
            .or_else(|| {
                files
                    .iter()
                    .find(|(k, _)| k.rsplit(['/', '\\']).next() == Some(base))
                    .map(|(_, v)| v)
            })
            .map(|b| f(b))
    })
}

/// `import("file.stl")` → mesh node.
pub fn import(name: &str) -> Result<Node, String> {
    let lower = name.to_ascii_lowercase();
    with_file(name, |b| {
        if lower.ends_with(".stl") {
            stl(b)
        } else if lower.ends_with(".off") {
            off(b)
        } else {
            Err(format!(
                "import(): unsupported format `{name}` (supported: .stl, .off)"
            ))
        }
    })
    .unwrap_or_else(|| {
        Err(format!(
            "import(): file `{name}` not found — upload it to the document"
        ))
    })
}

/// Merge coincident vertices so meshes from STL become indexed and manifold.
fn indexed(tris: Vec<[[f64; 3]; 3]>) -> Node {
    let mut map: HashMap<[u64; 3], u32> = HashMap::new();
    let mut vertices: Vec<[f64; 3]> = Vec::new();
    let mut triangles = Vec::with_capacity(tris.len());
    let mut id = |p: [f64; 3]| -> u32 {
        let p = [
            if p[0] == 0.0 { 0.0 } else { p[0] },
            if p[1] == 0.0 { 0.0 } else { p[1] },
            if p[2] == 0.0 { 0.0 } else { p[2] },
        ];
        let key = [p[0].to_bits(), p[1].to_bits(), p[2].to_bits()];
        *map.entry(key).or_insert_with(|| {
            vertices.push(p);
            vertices.len() as u32 - 1
        })
    };
    for t in tris {
        let (a, b, c) = (id(t[0]), id(t[1]), id(t[2]));
        if a != b && b != c && a != c {
            triangles.push([a, b, c]);
        }
    }
    Node::Mesh {
        vertices,
        triangles,
        prim: None,
    }
}

fn stl(b: &[u8]) -> Result<Node, String> {
    let ascii = b.starts_with(b"solid")
        && std::str::from_utf8(b)
            .map(|s| s.contains("facet"))
            .unwrap_or(false);
    let mut tris = Vec::new();
    if ascii {
        let s = std::str::from_utf8(b).map_err(|e| e.to_string())?;
        let mut cur: Vec<[f64; 3]> = Vec::new();
        for line in s.lines() {
            let mut it = line.split_whitespace();
            if it.next() == Some("vertex") {
                let v: Vec<f64> = it.filter_map(|x| x.parse().ok()).collect();
                if v.len() == 3 {
                    cur.push([v[0], v[1], v[2]]);
                }
                if cur.len() == 3 {
                    tris.push([cur[0], cur[1], cur[2]]);
                    cur.clear();
                }
            }
        }
    } else {
        if b.len() < 84 {
            return Err("import(): truncated STL".into());
        }
        let n = u32::from_le_bytes([b[80], b[81], b[82], b[83]]) as usize;
        let expected = n.checked_mul(50).and_then(|x| x.checked_add(84));
        if expected.is_none_or(|len| b.len() < len) {
            return Err("import(): truncated binary STL".into());
        }
        let f = |o: usize| f32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]) as f64;
        for t in 0..n {
            let o = 84 + t * 50 + 12;
            let v = |k: usize| [f(o + k * 12), f(o + k * 12 + 4), f(o + k * 12 + 8)];
            tris.push([v(0), v(1), v(2)]);
        }
    }
    if tris.is_empty() {
        return Err("import(): STL contains no triangles".into());
    }
    Ok(indexed(tris))
}

fn off(b: &[u8]) -> Result<Node, String> {
    let s = std::str::from_utf8(b).map_err(|e| e.to_string())?;
    let mut nums = s
        .lines()
        .map(|l| l.split('#').next().unwrap_or(""))
        .flat_map(str::split_whitespace)
        .filter(|t| *t != "OFF");
    let mut next = || nums.next().ok_or("import(): truncated OFF".to_string());
    let nv: usize = next()?.parse().map_err(|_| "bad OFF header")?;
    let nf: usize = next()?.parse().map_err(|_| "bad OFF header")?;
    let _ne = next()?;
    const MAX_PREALLOC: usize = 65_536;
    let mut pts = Vec::with_capacity(nv.min(MAX_PREALLOC));
    for _ in 0..nv {
        let p: [f64; 3] = [
            next()?.parse().unwrap_or(0.0),
            next()?.parse().unwrap_or(0.0),
            next()?.parse().unwrap_or(0.0),
        ];
        pts.push(p);
    }
    let mut faces = Vec::with_capacity(nf.min(MAX_PREALLOC));
    for _ in 0..nf {
        let k: usize = next()?.parse().map_err(|_| "bad OFF face")?;
        let mut f = Vec::with_capacity(k.min(MAX_PREALLOC));
        for _ in 0..k {
            f.push(next()?.parse().map_err(|_| "bad index".to_string())?);
        }
        // OFF faces are counter-clockwise from outside; polyhedron() expects clockwise.
        f.reverse();
        faces.push(f);
    }
    prims::polyhedron(pts, faces)
}

/// `surface(file, center, invert)`: a height-map solid from a `.dat` grid.
pub fn surface(name: &str, center: bool, invert: bool) -> Result<Node, String> {
    with_file(name, |b| {
        let s = std::str::from_utf8(b).map_err(|e| e.to_string())?;
        let rows: Vec<Vec<f64>> = s
            .lines()
            .map(|l| l.split('#').next().unwrap_or(""))
            .filter(|l| !l.trim().is_empty())
            .map(|l| {
                l.split_whitespace()
                    .filter_map(|x| x.parse().ok())
                    .collect()
            })
            .collect();
        let ny = rows.len();
        let nx = rows.iter().map(Vec::len).min().unwrap_or(0);
        if nx < 2 || ny < 2 {
            return Err("surface(): need at least a 2×2 grid".to_string());
        }
        // OpenSCAD: row 0 is the top (largest y); heights relative to min - 1.
        let h = |x: usize, y: usize| {
            let v = rows[ny - 1 - y][x];
            if invert {
                -v
            } else {
                v
            }
        };
        let zmin = (0..ny)
            .flat_map(|y| (0..nx).map(move |x| (x, y)))
            .map(|(x, y)| h(x, y))
            .fold(f64::INFINITY, f64::min)
            - 1.0;
        let (ox, oy) = if center {
            (-(nx as f64 - 1.0) / 2.0, -(ny as f64 - 1.0) / 2.0)
        } else {
            (0.0, 0.0)
        };
        let mut tris = Vec::new();
        let top = |x: usize, y: usize| [ox + x as f64, oy + y as f64, h(x, y)];
        let bot = |x: usize, y: usize| [ox + x as f64, oy + y as f64, zmin];
        for y in 0..ny - 1 {
            for x in 0..nx - 1 {
                tris.push([top(x, y), top(x + 1, y), top(x + 1, y + 1)]);
                tris.push([top(x, y), top(x + 1, y + 1), top(x, y + 1)]);
                tris.push([bot(x, y), bot(x + 1, y + 1), bot(x + 1, y)]);
                tris.push([bot(x, y), bot(x, y + 1), bot(x + 1, y + 1)]);
            }
        }
        // Side walls.
        for x in 0..nx - 1 {
            tris.push([bot(x, 0), bot(x + 1, 0), top(x + 1, 0)]);
            tris.push([bot(x, 0), top(x + 1, 0), top(x, 0)]);
            let yl = ny - 1;
            tris.push([bot(x, yl), top(x + 1, yl), bot(x + 1, yl)]);
            tris.push([bot(x, yl), top(x, yl), top(x + 1, yl)]);
        }
        for y in 0..ny - 1 {
            tris.push([bot(0, y), top(0, y + 1), bot(0, y + 1)]);
            tris.push([bot(0, y), top(0, y), top(0, y + 1)]);
            let xl = nx - 1;
            tris.push([bot(xl, y), bot(xl, y + 1), top(xl, y + 1)]);
            tris.push([bot(xl, y), top(xl, y + 1), top(xl, y)]);
        }
        Ok(indexed(tris))
    })
    .unwrap_or_else(|| {
        Err(format!(
            "surface(): file `{name}` not found — upload it to the document"
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn volume(n: &Node) -> f64 {
        let Node::Mesh {
            vertices: v,
            triangles,
            ..
        } = n
        else {
            panic!("{n:?}")
        };
        triangles
            .iter()
            .map(|t| {
                let (a, b, c) = (v[t[0] as usize], v[t[1] as usize], v[t[2] as usize]);
                (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                    + a[2] * (b[0] * c[1] - b[1] * c[0]))
                    / 6.0
            })
            .sum()
    }

    #[test]
    fn stl_off_surface() {
        // Binary STL of a tetrahedron (outward CCW).
        let tris: [[[f32; 3]; 3]; 4] = [
            [[0., 0., 0.], [0., 1., 0.], [1., 0., 0.]],
            [[0., 0., 0.], [1., 0., 0.], [0., 0., 1.]],
            [[0., 0., 0.], [0., 0., 1.], [0., 1., 0.]],
            [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]],
        ];
        let mut b = vec![0u8; 80];
        b.extend(4u32.to_le_bytes());
        for t in tris {
            b.extend([0u8; 12]);
            for v in t {
                for c in v {
                    b.extend(c.to_le_bytes());
                }
            }
            b.extend([0u8; 2]);
        }
        register_file("tet.stl", b);
        let n = import("parts/tet.stl").unwrap();
        assert!((volume(&n) - 1.0 / 6.0).abs() < 1e-6);

        register_file("cube.off", b"OFF\n8 6 0\n0 0 0\n1 0 0\n1 1 0\n0 1 0\n0 0 1\n1 0 1\n1 1 1\n0 1 1\n4 0 3 2 1\n4 4 5 6 7\n4 0 1 5 4\n4 1 2 6 5\n4 2 3 7 6\n4 3 0 4 7\n".to_vec());
        assert!((volume(&import("cube.off").unwrap()) - 1.0).abs() < 1e-9);

        register_file("h.dat", b"1 1 1\n1 1 1\n".to_vec());
        // 3×2 grid of height 1 → 2×1 footprint, height (1 - (1-1)) = 1.
        assert!((volume(&surface("h.dat", false, false).unwrap()) - 2.0).abs() < 1e-9);
        assert!(import("missing.stl").is_err());
    }

    #[test]
    fn binary_stl_overflow_count_errors_cleanly() {
        // Huge triangle count that overflows `84 + n * 50` on 32-bit targets.
        for count in [u32::MAX, 0x1000_0000, 85_899_346] {
            let mut b = vec![0u8; 80];
            b.extend(count.to_le_bytes());
            let err = stl(&b).unwrap_err();
            assert!(err.contains("truncated binary STL"), "{err}");
        }
    }

    #[test]
    fn off_huge_header_counts_fail_without_oom() {
        let err_v = off(b"OFF\n999999999999 0 0\n").unwrap_err();
        assert!(err_v.contains("truncated OFF"), "{err_v}");

        let err_f = off(b"OFF\n0 999999999999 0\n").unwrap_err();
        assert!(err_f.contains("truncated OFF"), "{err_f}");

        let err_k = off(b"OFF\n1 1 0\n0 0 0\n999999999999\n").unwrap_err();
        assert!(err_k.contains("truncated OFF"), "{err_k}");
    }

    #[test]
    fn indexed_welds_negative_and_positive_zero_vertices() {
        let tris = vec![
            [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
            [[-0.0, -0.0, -0.0], [0.0, 1.0, -0.0], [0.0, 0.0, 1.0]],
        ];
        let Node::Mesh {
            vertices,
            triangles,
            ..
        } = indexed(tris)
        else {
            panic!("expected mesh")
        };
        assert_eq!(
            vertices.len(),
            4,
            "(-0.0, -0.0, -0.0) must weld with (0.0, 0.0, 0.0): {vertices:?}"
        );
        assert_eq!(triangles.len(), 2);
        // Shared vertices (0,0,0) and (0,1,0) must have identical indices.
        assert_eq!(triangles[0][0], triangles[1][0]);
        assert_eq!(triangles[0][2], triangles[1][1]);
    }
}
