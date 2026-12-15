//! Cut the DualSense v12 openings into the upper shell (as controls2.mjs
//! section A did, with circles, ellipses and slots in place of its splines)
//! and write the result: a deck top face with ~30 holes, the face whose
//! display mesh crazed.
//!
//! cargo run -p gc-occt --example deck_open -- shells_v12.step out.step

use gc_occt::{io, Frame, NamedShape, Profile, Segment, Shape, TopoKind};

fn slot(cx: f64, cy: f64, l: f64, w: f64, vertical: bool) -> Vec<Segment> {
    // A stadium: two half circles joined by lines.
    let r = w / 2.0;
    let h = (l - w) / 2.0;
    let p = |u: f64, v: f64| {
        if vertical {
            [cx + v, cy + u]
        } else {
            [cx + u, cy + v]
        }
    };
    vec![
        Segment::Line {
            from: p(-h, -r),
            to: p(h, -r),
        },
        Segment::ArcCenter {
            center: p(h, 0.0),
            start: p(h, -r),
            end: p(h, r),
            ccw: !vertical,
        },
        Segment::Line {
            from: p(h, r),
            to: p(-h, r),
        },
        Segment::ArcCenter {
            center: p(-h, 0.0),
            start: p(-h, r),
            end: p(-h, -r),
            ccw: !vertical,
        },
    ]
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let parts = io::read_step_file(std::path::Path::new(&a[1])).expect("read");
    let solids: Vec<Shape> = parts
        .iter()
        .flat_map(|p| {
            let n = p.shape.count(TopoKind::Solid);
            (0..n)
                .map(|i| p.shape.sub_shape(TopoKind::Solid, i as u32).unwrap())
                .collect::<Vec<_>>()
        })
        .collect();
    let upper = solids
        .iter()
        .max_by(|x, y| {
            let zx = x.bounding_box().unwrap().unwrap().max[2];
            let zy = y.bounding_box().unwrap().unwrap().max[2];
            zx.total_cmp(&zy)
        })
        .unwrap();
    let frame = Frame {
        origin: [0.0, 0.0, 70.0],
        z: [0.0, 0.0, 1.0],
        x: [1.0, 0.0, 0.0],
    };
    let mut loops: Vec<Vec<Segment>> = vec![
        vec![Segment::Ellipse {
            center: [0.0, 18.0],
            major: [26.0, 0.0],
            ratio: 15.0 / 26.0,
        }],
        vec![Segment::Circle {
            center: [-26.0, -13.5],
            radius: 13.5,
        }],
        vec![Segment::Circle {
            center: [26.0, -13.5],
            radius: 13.5,
        }],
        vec![Segment::Circle {
            center: [0.0, -12.5],
            radius: 5.3,
        }],
        slot(0.0, -24.5, 12.6, 4.6, false),
        slot(-28.2, 19.0, 24.0, 1.8, true),
        slot(28.2, 19.0, 24.0, 1.8, true),
    ];
    for (x, y) in [(50.0, 20.0), (62.0, 8.0), (50.0, -4.0), (38.0, 8.0)] {
        loops.push(vec![Segment::Circle {
            center: [x, y],
            radius: 5.4,
        }]);
    }
    for k in 0..4 {
        let ang = k as f64 * std::f64::consts::FRAC_PI_2;
        let (c, s) = (ang.cos(), ang.sin());
        let key = [
            [2.25, 0.0],
            [5.0, -4.65],
            [13.35, -4.65],
            [13.95, 0.0],
            [13.35, 4.65],
            [5.0, 4.65],
        ];
        let pts: Vec<[f64; 2]> = key
            .iter()
            .map(|&[u, v]| [-50.0 + u * c - v * s, 8.0 + u * s + v * c])
            .collect();
        let segs = (0..pts.len())
            .map(|i| Segment::Line {
                from: pts[i],
                to: pts[(i + 1) % pts.len()],
            })
            .collect();
        loops.push(segs);
    }
    for i in 0..5 {
        for j in 0..3 {
            loops.push(vec![Segment::Circle {
                center: [-4.0 + 2.0 * i as f64, -4.0 + 2.0 * j as f64],
                radius: 0.5,
            }]);
        }
    }
    let tools: Vec<Shape> = loops
        .into_iter()
        .map(|l| {
            Profile::new(frame)
                .with_loop(l)
                .face()
                .unwrap()
                .extrude([0.0, 0.0, -30.0])
                .unwrap()
                .shape
        })
        .collect();
    let cut = upper.cut(&tools).expect("cut").shape;
    println!("deck: {} faces", cut.count(TopoKind::Face));
    io::write_step_file(
        std::path::Path::new(&a[2]),
        &[NamedShape {
            name: Some("deck".into()),
            shape: cut,
        }],
    )
    .unwrap();
}
