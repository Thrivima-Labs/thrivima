//! Vertex names (`vertex:<name>` refs), by the same rule as the web's
//! `bodyVertices` (apps/web/src/viewport/vertices.ts), so a vertex the user
//! picks in the viewport resolves to the same point here. The web works from
//! the f32 edge polylines of the mesh; here the exact edge ends stand in for
//! the polyline ends, compared after the same f32 cast and 1e-4 mm rounding.

use super::{edge_names, Body};
use std::collections::BTreeSet;
use std::collections::HashMap;

/// Ends closer than this (mm) are the same vertex (the web's `SAME_POINT_MM`).
const SAME_POINT_MM: f64 = 1e-4;

/// A named vertex of a body.
#[derive(Debug, Clone, PartialEq)]
pub struct NamedVertex {
    /// Name without the `vertex:` prefix.
    pub name: String,
    pub point: [f64; 3],
    /// Face names of the edges that end here (sorted).
    pub faces: Vec<String>,
}

/// One edge as the naming rule sees it.
pub(crate) struct EdgeEnds<'a> {
    pub name: &'a str,
    pub start: [f64; 3],
    pub end: [f64; 3],
}

/// JavaScript's `Math.round` (halves go up, not away from zero).
fn js_round(v: f64) -> i64 {
    (v + 0.5).floor() as i64
}

/// Rounded key of a point as the web sees it: f32 coordinates (the mesh
/// polylines are Float32Array) on a 1e-4 mm grid.
fn key(p: [f64; 3]) -> [i64; 3] {
    p.map(|c| js_round(c as f32 as f64 / SAME_POINT_MM))
}

/// Face names of an edge name: "A|B#2" → ["A", "B"] (the web's `facesOfEdgeRef`).
fn faces_of_edge(name: &str) -> Vec<&str> {
    name.split('#')
        .next()
        .unwrap_or("")
        .split('|')
        .filter(|s| !s.is_empty())
        .collect()
}

struct Gathered {
    point: [f64; 3],
    faces: BTreeSet<String>,
    corner: bool,
}

/// The naming rule on plain edge ends. Order of the result: by name, then
/// position (the web's order).
pub(crate) fn name_vertices(edges: &[EdgeEnds<'_>]) -> Vec<NamedVertex> {
    let mut at: HashMap<[i64; 3], Gathered> = HashMap::new();
    let mut visit = |p: [f64; 3], faces: &[&str], corner: bool| {
        let g = at.entry(key(p)).or_insert_with(|| Gathered {
            point: p,
            faces: BTreeSet::new(),
            corner: false,
        });
        g.faces.extend(faces.iter().map(|f| f.to_string()));
        g.corner |= corner;
    };
    for e in edges {
        let faces = faces_of_edge(e.name);
        if faces.is_empty() {
            continue;
        }
        // The web's test on its f32 polyline ends.
        let closed = (0..3)
            .all(|i| ((e.start[i] as f32 as f64) - (e.end[i] as f32 as f64)).abs() < SAME_POINT_MM);
        // A seam (one face on both sides) or a closed edge ends where the
        // kernel cut it, not at a corner the user would pick.
        let corner = !closed && faces.len() >= 2;
        visit(e.start, &faces, corner);
        if !closed {
            visit(e.end, &faces, corner);
        }
    }
    let mut named: Vec<(String, Gathered)> = at
        .into_values()
        .filter(|g| g.corner)
        .map(|g| (g.faces.iter().cloned().collect::<Vec<_>>().join("|"), g))
        .collect();
    named.sort_by(|(na, a), (nb, b)| na.cmp(nb).then_with(|| key(a.point).cmp(&key(b.point))));
    let mut seen: HashMap<String, usize> = HashMap::new();
    named
        .into_iter()
        .map(|(name, g)| {
            let nth = seen.entry(name.clone()).or_insert(0);
            *nth += 1;
            NamedVertex {
                name: if *nth > 1 {
                    format!("{name}#{nth}")
                } else {
                    name
                },
                point: g.point,
                faces: g.faces.into_iter().collect(),
            }
        })
        .collect()
}

/// The vertices of a body, named as the web names them.
pub fn vertex_names(body: &Body) -> Vec<NamedVertex> {
    let names = edge_names(body);
    let descs = body.shape.edges().unwrap_or_default();
    let ends: Vec<EdgeEnds<'_>> = descs
        .iter()
        .filter(|d| !d.degenerated)
        .filter_map(|d| {
            Some(EdgeEnds {
                name: names.get(d.index as usize)?.as_str(),
                start: d.start,
                end: d.end,
            })
        })
        .collect();
    name_vertices(&ends)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(name: &str, a: [f64; 3], b: [f64; 3]) -> EdgeEnds<'_> {
        EdgeEnds {
            name,
            start: a,
            end: b,
        }
    }

    /// The web's fixture (vertices.test.ts): the top of a 10 × 10 plate at z = 2.
    fn plate_top() -> Vec<EdgeEnds<'static>> {
        vec![
            e("s1|top", [0.0, 0.0, 2.0], [10.0, 0.0, 2.0]),
            e("s2|top", [10.0, 0.0, 2.0], [10.0, 10.0, 2.0]),
            e("s3|top", [10.0, 10.0, 2.0], [0.0, 10.0, 2.0]),
            e("s4|top", [0.0, 10.0, 2.0], [0.0, 0.0, 2.0]),
            e("s1|s2", [10.0, 0.0, 2.0], [10.0, 0.0, 0.0]),
            e("s4|s1", [0.0, 0.0, 2.0], [0.0, 0.0, 0.0]),
        ]
    }

    fn at(v: &[NamedVertex], p: [f64; 3]) -> Option<&str> {
        v.iter().find(|x| x.point == p).map(|x| x.name.as_str())
    }

    #[test]
    fn corner_names_every_face_sorted() {
        let v = name_vertices(&plate_top());
        assert_eq!(at(&v, [10.0, 0.0, 2.0]), Some("s1|s2|top"));
        assert_eq!(at(&v, [0.0, 0.0, 2.0]), Some("s1|s4|top"));
        assert_eq!(at(&v, [10.0, 10.0, 2.0]), Some("s2|s3|top"));
    }

    #[test]
    fn each_corner_once() {
        let v = name_vertices(&plate_top());
        assert_eq!(v.len(), 6);
        let names: BTreeSet<&str> = v.iter().map(|x| x.name.as_str()).collect();
        assert_eq!(names.len(), 6);
    }

    #[test]
    fn full_circle_and_seam_have_no_vertex() {
        assert!(name_vertices(&[e("hole|top", [3.0, 0.0, 2.0], [3.0, 0.0, 2.0])]).is_empty());
        assert!(name_vertices(&[e("wall", [3.0, 0.0, 0.0], [3.0, 0.0, 2.0])]).is_empty());
    }

    #[test]
    fn same_faces_numbered_by_position() {
        let v = name_vertices(&[
            e("a|b", [5.0, 0.0, 0.0], [6.0, 0.0, 0.0]),
            e("a|b#2", [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]),
        ]);
        let names: Vec<&str> = v.iter().map(|x| x.name.as_str()).collect();
        assert_eq!(names, ["a|b", "a|b#2", "a|b#3", "a|b#4"]);
        let xs: Vec<f64> = v.iter().map(|x| x.point[0]).collect();
        assert_eq!(xs, [1.0, 2.0, 5.0, 6.0]);
    }

    #[test]
    fn order_of_edges_does_not_matter() {
        let a = name_vertices(&plate_top());
        let mut rev = plate_top();
        rev.reverse();
        assert_eq!(name_vertices(&rev), a);
    }

    #[test]
    fn unnamed_edges_are_skipped() {
        assert!(name_vertices(&[e("", [0.0; 3], [1.0, 0.0, 0.0])]).is_empty());
    }

    #[test]
    fn rounding_matches_javascript() {
        assert_eq!(js_round(-2.5), -2);
        assert_eq!(js_round(2.5), 3);
        assert_eq!(
            faces_of_edge("ex.side.c1|ex.end#2"),
            ["ex.side.c1", "ex.end"]
        );
    }
}
