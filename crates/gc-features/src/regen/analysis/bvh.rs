//! A bounding-volume hierarchy over a triangle mesh: first hit along a ray
//! (thickness, undercut) and the nearest point (deviation).

type V = [f64; 3];

fn sub(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn add_s(a: V, b: V, s: f64) -> V {
    [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
}

#[derive(Clone, Copy)]
struct Aabb {
    min: V,
    max: V,
}

impl Aabb {
    fn empty() -> Self {
        Aabb {
            min: [f64::INFINITY; 3],
            max: [f64::NEG_INFINITY; 3],
        }
    }
    fn grow(&mut self, p: V) {
        for (i, x) in p.iter().enumerate() {
            self.min[i] = self.min[i].min(*x);
            self.max[i] = self.max[i].max(*x);
        }
    }
    fn join(&mut self, o: &Aabb) {
        self.grow(o.min);
        self.grow(o.max);
    }
    /// Entry distance of the ray (or None when it misses within `tmax`).
    fn hit(&self, o: V, inv: V, tmax: f64) -> Option<f64> {
        let (mut t0, mut t1) = (0.0f64, tmax);
        for i in 0..3 {
            let mut a = (self.min[i] - o[i]) * inv[i];
            let mut b = (self.max[i] - o[i]) * inv[i];
            if a > b {
                std::mem::swap(&mut a, &mut b);
            }
            // NaN (0 * inf) means the ray lies in the slab's plane: keep it.
            if a.is_nan() || b.is_nan() {
                if o[i] < self.min[i] || o[i] > self.max[i] {
                    return None;
                }
                continue;
            }
            t0 = t0.max(a);
            t1 = t1.min(b);
            if t0 > t1 {
                return None;
            }
        }
        Some(t0)
    }
    fn dist2(&self, p: V) -> f64 {
        (0..3)
            .map(|i| {
                let d = (self.min[i] - p[i]).max(0.0).max(p[i] - self.max[i]);
                d * d
            })
            .sum()
    }
}

enum Node {
    Leaf { bb: Aabb, tris: Vec<u32> },
    Inner { bb: Aabb, kids: Box<(Node, Node)> },
}

impl Node {
    fn bb(&self) -> &Aabb {
        match self {
            Node::Leaf { bb, .. } | Node::Inner { bb, .. } => bb,
        }
    }
}

pub struct Bvh {
    tris: Vec<[V; 3]>,
    root: Node,
}

impl Bvh {
    pub fn new(tris: Vec<[V; 3]>) -> Self {
        let ids: Vec<u32> = (0..tris.len() as u32).collect();
        let cents: Vec<V> = tris
            .iter()
            .map(|t| {
                [
                    (t[0][0] + t[1][0] + t[2][0]) / 3.0,
                    (t[0][1] + t[1][1] + t[2][1]) / 3.0,
                    (t[0][2] + t[1][2] + t[2][2]) / 3.0,
                ]
            })
            .collect();
        let root = build(&tris, &cents, ids);
        Bvh { tris, root }
    }

    /// From a mesh's flat positions and triangle indices.
    pub fn from_mesh(positions: &[f32], indices: &[u32]) -> Self {
        let p = |i: u32| {
            let k = i as usize * 3;
            [
                positions[k] as f64,
                positions[k + 1] as f64,
                positions[k + 2] as f64,
            ]
        };
        Self::new(
            indices
                .as_chunks::<3>()
                .0
                .iter()
                .map(|t| [p(t[0]), p(t[1]), p(t[2])])
                .collect(),
        )
    }

    pub fn triangle(&self, i: u32) -> [V; 3] {
        self.tris[i as usize]
    }

    /// The nearest hit along `d` (unit) from `o` beyond `tmin`: (t, triangle).
    /// Triangles the ray only grazes (in their plane) do not count.
    pub fn ray(&self, o: V, d: V, tmin: f64) -> Option<(f64, u32)> {
        let inv = [1.0 / d[0], 1.0 / d[1], 1.0 / d[2]];
        let mut best: Option<(f64, u32)> = None;
        let mut stack: Vec<&Node> = vec![&self.root];
        while let Some(n) = stack.pop() {
            let tmax = best.map(|b| b.0).unwrap_or(f64::INFINITY);
            if n.bb().hit(o, inv, tmax).is_none() {
                continue;
            }
            match n {
                Node::Leaf { tris, .. } => {
                    for &t in tris {
                        if let Some(h) = tri_ray(&self.tris[t as usize], o, d) {
                            if h > tmin && h < best.map(|b| b.0).unwrap_or(f64::INFINITY) {
                                best = Some((h, t));
                            }
                        }
                    }
                }
                Node::Inner { kids, .. } => {
                    stack.push(&kids.0);
                    stack.push(&kids.1);
                }
            }
        }
        best
    }

    /// The nearest point of the mesh to `p`: (distance, point, triangle).
    pub fn nearest(&self, p: V) -> Option<(f64, V, u32)> {
        let mut best: Option<(f64, V, u32)> = None;
        let mut stack: Vec<&Node> = vec![&self.root];
        while let Some(n) = stack.pop() {
            let lim = best.map(|b| b.0 * b.0).unwrap_or(f64::INFINITY);
            if n.bb().dist2(p) > lim {
                continue;
            }
            match n {
                Node::Leaf { tris, .. } => {
                    for &t in tris {
                        let q = closest_on_tri(&self.tris[t as usize], p);
                        let d = sub(q, p);
                        let d = dot(d, d).sqrt();
                        if best.is_none_or(|b| d < b.0) {
                            best = Some((d, q, t));
                        }
                    }
                }
                Node::Inner { kids, .. } => {
                    // Nearer child last, so it is searched first.
                    let (a, b) = (&kids.0, &kids.1);
                    if a.bb().dist2(p) < b.bb().dist2(p) {
                        stack.push(b);
                        stack.push(a);
                    } else {
                        stack.push(a);
                        stack.push(b);
                    }
                }
            }
        }
        best
    }
}

fn build(tris: &[[V; 3]], cents: &[V], ids: Vec<u32>) -> Node {
    let mut bb = Aabb::empty();
    for &i in &ids {
        for p in &tris[i as usize] {
            bb.grow(*p);
        }
    }
    if ids.len() <= 4 {
        return Node::Leaf { bb, tris: ids };
    }
    let mut cb = Aabb::empty();
    for &i in &ids {
        cb.grow(cents[i as usize]);
    }
    let ext = sub(cb.max, cb.min);
    let axis = if ext[0] >= ext[1] && ext[0] >= ext[2] {
        0
    } else if ext[1] >= ext[2] {
        1
    } else {
        2
    };
    if ext[axis] <= 0.0 {
        return Node::Leaf { bb, tris: ids };
    }
    let mut ids = ids;
    let mid = ids.len() / 2;
    ids.select_nth_unstable_by(mid, |a, b| {
        cents[*a as usize][axis].total_cmp(&cents[*b as usize][axis])
    });
    let right = ids.split_off(mid);
    let l = build(tris, cents, ids);
    let r = build(tris, cents, right);
    let mut bb2 = *l.bb();
    bb2.join(r.bb());
    Node::Inner {
        bb: bb2,
        kids: Box::new((l, r)),
    }
}

/// Möller–Trumbore; None when parallel to (or in the plane of) the triangle.
fn tri_ray(t: &[V; 3], o: V, d: V) -> Option<f64> {
    let e1 = sub(t[1], t[0]);
    let e2 = sub(t[2], t[0]);
    let p = cross(d, e2);
    let det = dot(e1, p);
    let scale = dot(e1, e1).sqrt() * dot(e2, e2).sqrt();
    if det.abs() <= 1e-9 * scale {
        return None;
    }
    let inv = 1.0 / det;
    let s = sub(o, t[0]);
    let u = dot(s, p) * inv;
    if !(-1e-9..=1.0 + 1e-9).contains(&u) {
        return None;
    }
    let q = cross(s, e1);
    let v = dot(d, q) * inv;
    if v < -1e-9 || u + v > 1.0 + 1e-9 {
        return None;
    }
    Some(dot(e2, q) * inv)
}

/// Closest point of a triangle to `p` (Ericson, Real-Time Collision Detection 5.1.5).
fn closest_on_tri(t: &[V; 3], p: V) -> V {
    let (a, b, c) = (t[0], t[1], t[2]);
    let ab = sub(b, a);
    let ac = sub(c, a);
    let ap = sub(p, a);
    let d1 = dot(ab, ap);
    let d2 = dot(ac, ap);
    if d1 <= 0.0 && d2 <= 0.0 {
        return a;
    }
    let bp = sub(p, b);
    let d3 = dot(ab, bp);
    let d4 = dot(ac, bp);
    if d3 >= 0.0 && d4 <= d3 {
        return b;
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        return add_s(a, ab, d1 / (d1 - d3));
    }
    let cp = sub(p, c);
    let d5 = dot(ab, cp);
    let d6 = dot(ac, cp);
    if d6 >= 0.0 && d5 <= d6 {
        return c;
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        return add_s(a, ac, d2 / (d2 - d6));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
        return add_s(b, sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6)));
    }
    let denom = 1.0 / (va + vb + vc);
    let v = vb * denom;
    let w = vc * denom;
    add_s(add_s(a, ab, v), ac, w)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cube() -> Bvh {
        // Unit cube as 12 triangles.
        let v = |x: f64, y: f64, z: f64| [x, y, z];
        let q = |a: V, b: V, c: V, d: V| [[a, b, c], [a, c, d]];
        let mut t = Vec::new();
        t.extend(q(
            v(0., 0., 0.),
            v(1., 0., 0.),
            v(1., 1., 0.),
            v(0., 1., 0.),
        ));
        t.extend(q(
            v(0., 0., 1.),
            v(1., 0., 1.),
            v(1., 1., 1.),
            v(0., 1., 1.),
        ));
        t.extend(q(
            v(0., 0., 0.),
            v(1., 0., 0.),
            v(1., 0., 1.),
            v(0., 0., 1.),
        ));
        t.extend(q(
            v(0., 1., 0.),
            v(1., 1., 0.),
            v(1., 1., 1.),
            v(0., 1., 1.),
        ));
        t.extend(q(
            v(0., 0., 0.),
            v(0., 1., 0.),
            v(0., 1., 1.),
            v(0., 0., 1.),
        ));
        t.extend(q(
            v(1., 0., 0.),
            v(1., 1., 0.),
            v(1., 1., 1.),
            v(1., 0., 1.),
        ));
        Bvh::new(t)
    }

    #[test]
    fn ray_and_nearest() {
        let b = cube();
        let (t, _) = b.ray([0.5, 0.5, 1.0], [0.0, 0.0, -1.0], 1e-6).unwrap();
        assert!((t - 1.0).abs() < 1e-12);
        assert!(b.ray([0.5, 0.5, 2.0], [0.0, 0.0, 1.0], 1e-6).is_none());
        let (d, q, _) = b.nearest([0.5, 0.5, 3.0]).unwrap();
        assert!((d - 2.0).abs() < 1e-12 && (q[2] - 1.0).abs() < 1e-12);
        let (d, _, _) = b.nearest([2.0, 2.0, 0.5]).unwrap();
        assert!((d - 2f64.sqrt()).abs() < 1e-12);
    }
}
