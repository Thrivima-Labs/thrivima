//! Regions of solved sketches must not carry zero-length pieces: OCCT cannot build a profile
//! edge from them, so the extrude fails although the sketch solved and showed its region.

use gc_sketch::regions::regions;
use gc_sketch::{solve, Sketch, SolveOptions};

/// A section traced from the SO-101 base motor holder, as stored by create_sketch (points as
/// the MCP solve left them). Re-solved at regen, the line q0_0_1 starts a few 1e-9 mm from the
/// arc's end, almost tangent to it, so the arc is split there and the sliver between the split
/// and the arc's end used to come through as a 5e-9 mm arc piece of the region.
const SECTION: &str = r#"{"entities": [{"center": "q0_0_0_center", "end": "q0_0_0_end", "id": "q0_0_0", "start": "q0_0_0_start", "type": "arc"}, {"id": "q0_0_1", "p1": "q0_0_1_start", "p2": "q0_0_1_end", "type": "line"}, {"id": "q0_0_2", "p1": "q0_0_2_start", "p2": "q0_0_2_end", "type": "line"}, {"id": "q0_0_3", "p1": "q0_0_3_start", "p2": "q0_0_3_end", "type": "line"}, {"id": "q0_0_4", "p1": "q0_0_4_start", "p2": "q0_0_4_end", "type": "line"}], "points": [{"id": "q0_0_0_center", "x": -26.871399470886793, "y": -24.24162302322091}, {"id": "q0_0_0_start", "x": -25.86710107564737, "y": -23.953177632883428}, {"id": "q0_0_0_end", "x": -26.849842843905943, "y": -23.19694540709772}, {"id": "q0_0_1_start", "x": -26.84984284387787, "y": -23.196945407158864}, {"id": "q0_0_1_end", "x": -31.826, "y": -23.2}, {"id": "q0_0_2_start", "x": -31.826, "y": -23.2}, {"id": "q0_0_2_end", "x": -31.826, "y": -18.3}, {"id": "q0_0_3_start", "x": -31.826, "y": -18.3}, {"id": "q0_0_3_end", "x": -25.85, "y": -18.3}, {"id": "q0_0_4_start", "x": -25.85, "y": -18.3}, {"id": "q0_0_4_end", "x": -25.86710107564969, "y": -23.953177632900186}], "constraints": [{"circle": "q0_0_0", "name": "q0_0_0.radius", "r": 1.0449, "type": "radius"}, {"a": "q0_0_0_end", "b": "q0_0_1_start", "type": "coincident"}, {"a": "q0_0_1_end", "b": "q0_0_2_start", "type": "coincident"}, {"a": "q0_0_2_end", "b": "q0_0_3_start", "type": "coincident"}, {"a": "q0_0_3_end", "b": "q0_0_4_start", "type": "coincident"}, {"a": "q0_0_4_end", "b": "q0_0_0_start", "type": "coincident"}]}"#;

#[test]
fn arc_split_at_its_own_end_leaves_no_sliver() {
    let sketch: Sketch = serde_json::from_str(SECTION).unwrap();
    let solved = solve(&sketch, SolveOptions::default()).unwrap().sketch;
    let rs = regions(&solved, &[]);
    let big: Vec<_> = rs.iter().filter(|r| r.area > 1.0).collect();
    assert_eq!(big.len(), 1, "{rs:#?}");
    assert!((big[0].area - 29.49).abs() < 0.2, "{}", big[0].area);
    for r in &rs {
        for seg in r
            .outer
            .segs
            .iter()
            .chain(r.holes.iter().flat_map(|h| h.segs.iter()))
        {
            let (a, b) = (seg.start(), seg.end());
            assert!(
                (a[0] - b[0]).hypot(a[1] - b[1]) > 1e-7,
                "sliver segment {seg:?}"
            );
        }
    }
}
