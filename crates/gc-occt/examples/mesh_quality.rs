//! Display-mesh quality of a STEP file, per face: triangles, sliver share
//! and p95 aspect at given deflections.
//!
//! cargo run -p gc-occt --example mesh_quality -- FILE.step LIN ANG [TOP_N [REFINE_ASPECT [MIN_SIZE [MAX_GROWTH]]]]

use gc_occt::{io, TopoKind};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let path = std::path::Path::new(&a[1]);
    let lin: f64 = a.get(2).map_or(0.2, |s| s.parse().unwrap());
    let ang: f64 = a.get(3).map_or(0.25, |s| s.parse().unwrap());
    let top: usize = a.get(4).map_or(6, |s| s.parse().unwrap());
    let refine: f64 = a.get(5).map_or(0.0, |s| s.parse().unwrap());
    let min_size: f64 = a.get(6).map_or(0.0, |s| s.parse().unwrap());
    let growth: f64 = a.get(7).map_or(8.0, |s| s.parse().unwrap());
    let opts = gc_occt::MeshOptions {
        linear: lin,
        angular: ang,
        refine_aspect: refine,
        min_size,
        max_growth: growth,
    };
    let parts = io::read_step_file(path).expect("read");
    for (pi, p) in parts.iter().enumerate() {
        let s = &p.shape;
        let solids = s.count(TopoKind::Solid);
        for si in 0..solids.max(1) {
            let sol = if solids > 0 {
                s.sub_shape(TopoKind::Solid, si as u32).unwrap()
            } else {
                s.clone()
            };
            let t0 = std::time::Instant::now();
            let m = sol
                .mesh_with(&opts, gc_occt::MeshMode::Fresh)
                .expect("mesh");
            let ms = t0.elapsed().as_millis();
            let all = m.quality(None);
            if let Ok(path) = std::env::var("DUMP") {
                // u32 counts (positions, indices) then f32 positions, f32 normals, u32 indices.
                let mut b: Vec<u8> = Vec::new();
                b.extend((m.positions.len() as u32).to_le_bytes());
                b.extend((m.indices.len() as u32).to_le_bytes());
                for x in m.positions.iter().chain(&m.normals) {
                    b.extend(x.to_le_bytes());
                }
                for x in &m.indices {
                    b.extend(x.to_le_bytes());
                }
                std::fs::write(format!("{path}.{pi}.{si}.bin"), b).unwrap();
            }
            println!(
                "part {pi} {:?} solid {si}: {} faces, {} tris, slivers {:.1}%, p95 {:.1}, max {:.0}, {ms} ms",
                p.name,
                sol.count(TopoKind::Face),
                all.triangles,
                all.sliver_pct,
                all.p95_aspect,
                all.max_aspect
            );
            let faces = sol.faces().unwrap();
            let mut by: Vec<_> = faces.iter().collect();
            by.sort_by(|x, y| y.area.total_cmp(&x.area));
            for f in by.iter().take(top) {
                let q = m.quality(Some(&[f.index]));
                println!(
                    "  face {:>4} {:<12} area {:>9.1} tris {:>6} slivers {:>5.1}% p95 {:>6.1} max {:>8.0}",
                    f.index,
                    format!("{:?}", f.surface),
                    f.area,
                    q.triangles,
                    q.sliver_pct,
                    q.p95_aspect,
                    q.max_aspect
                );
            }
        }
    }
}
