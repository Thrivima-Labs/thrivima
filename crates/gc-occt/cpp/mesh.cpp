// Tessellation, hidden-line removal and planar sections.
#include "internal.h"

#include <algorithm>
#include <array>
#include <cstring>
#include <limits>
#include <unordered_map>
#include <unordered_set>

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <ShapeCustom.hxx>
#include <deque>
#include <map>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Section.hxx>
#include <BRepBndLib.hxx>
#include <BRep_Builder.hxx>
#include <TopoDS_Compound.hxx>
#include <TopExp_Explorer.hxx>
#include <gp_Torus.hxx>
#include <gp_Sphere.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Cone.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepMesh_TorusRangeSplitter.hxx>
#include <IMeshTools_Parameters.hxx>
#include <BRepTools.hxx>
#include <Geom_Curve.hxx>
#include <Geom_Surface.hxx>
#include <TopoDS_Vertex.hxx>
#include <BRep_CurveRepresentation.hxx>
#include <BRep_ListOfCurveRepresentation.hxx>
#include <BRep_TEdge.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <GCPnts_TangentialDeflection.hxx>
#include <HLRAlgo_Projector.hxx>
#include <HLRBRep_Algo.hxx>
#include <HLRBRep_HLRToShape.hxx>
#include <HLRBRep_PolyAlgo.hxx>
#include <HLRBRep_PolyHLRToShape.hxx>
#include <Poly_Polygon3D.hxx>
#include <Poly_PolygonOnTriangulation.hxx>
#include <Poly_Triangulation.hxx>
#include <ShapeAnalysis_FreeBounds.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_HSequenceOfShape.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Pln.hxx>
#include <gp_Vec2d.hxx>

namespace gc_occt {

// ------------------------------------------------------------------ mesh

namespace {

// Quality pass over one face's triangulation, for display.
//
// BRepMesh places nodes by deflection only: a small hole's boundary gets a
// node every few hundredths of a millimetre while the gently curved interior
// around it gets one every few millimetres, and its Delaunay step joins the
// two with long slivers. Smooth normals interpolated across slivers shade as
// crazing on a surface that is smooth. This pass grades the mesh: it splits
// the terminal edge of each bad triangle's longest-edge path (Rivara's LEPP,
// new nodes evaluated on the surface), flips edges where that lowers the
// worse aspect of the pair, smooths free nodes towards their neighbours'
// centroid and collapses needles. Nodes on the face's edges never move and
// boundary edges are never split, so neighbouring faces still meet exactly
// and the edge polylines still lie on the mesh.
struct Refiner {
  const BRepAdaptor_Surface &surf;
  std::vector<gp_Pnt2d> uv;
  std::vector<gp_Pnt> p;
  std::vector<std::array<int, 3>> t;
  std::vector<char> fixed;
  std::unordered_set<uint64_t> locked; // interior edges that lie on a B-rep edge
  // Nodes on a degenerated edge (a pole): one point in space for a whole
  // segment of the parameter plane. Their coordinate along that segment
  // (unit direction here) means nothing, so a node made from one takes it
  // from its other neighbour instead.
  std::unordered_map<int, gp_Vec2d> singular;
  double sign = 1;
  double defl = 0.1;
  double target = 4;
  double min_len = 0;
  size_t max_tris = 0;
  double uv_eps = 0;

  explicit Refiner(const BRepAdaptor_Surface &s) : surf(s) {}

  static uint64_t key(int a, int b) {
    if (a > b) std::swap(a, b);
    return (static_cast<uint64_t>(a) << 32) | static_cast<uint32_t>(b);
  }
  double len2(int a, int b) const { return p[a].SquareDistance(p[b]); }
  double aspect(int a, int b, int c) const {
    const gp_Vec u(p[a], p[b]), v(p[b], p[c]), w(p[c], p[a]);
    const double lmax2 = std::max({u.SquareMagnitude(), v.SquareMagnitude(), w.SquareMagnitude()});
    const double area2 = u.Crossed(w).Magnitude();
    if (!(area2 > 0)) return std::numeric_limits<double>::infinity();
    return lmax2 / area2 * 0.8660254037844386;
  }
  double aspect(const std::array<int, 3> &x) const { return aspect(x[0], x[1], x[2]); }
  double uv_area(int a, int b, int c) const {
    const double ux = uv[b].X() - uv[a].X(), uy = uv[b].Y() - uv[a].Y();
    const double vx = uv[c].X() - uv[a].X(), vy = uv[c].Y() - uv[a].Y();
    return (ux * vy - uy * vx) * sign;
  }
  bool uv_ok(int a, int b, int c) const { return uv_area(a, b, c) > uv_eps; }
  int add_node(const gp_Pnt2d &q) {
    uv.push_back(q);
    p.push_back(surf.Value(q.X(), q.Y()));
    fixed.push_back(0);
    return static_cast<int>(uv.size()) - 1;
  }
  // Chordal distance of segment a–b from the surface at its middle.
  double chord(int a, int b) const {
    const gp_Pnt2d m((uv[a].X() + uv[b].X()) / 2, (uv[a].Y() + uv[b].Y()) / 2);
    const gp_Pnt s = surf.Value(m.X(), m.Y());
    return s.Distance(gp_Pnt((p[a].XYZ() + p[b].XYZ()) / 2));
  }

  using Adj = std::unordered_map<uint64_t, std::array<int, 2>>;
  void build(Adj &adj) const {
    adj.clear();
    adj.reserve(t.size() * 2);
    for (int i = 0; i < static_cast<int>(t.size()); ++i)
      for (int k = 0; k < 3; ++k) {
        auto it = adj.try_emplace(key(t[i][k], t[i][(k + 1) % 3]), std::array<int, 2>{-1, -1}).first;
        if (it->second[0] == -1) it->second[0] = i;
        else if (it->second[1] == -1) it->second[1] = i;
        else it->second = {-2, -2}; // non-manifold: leave it alone
      }
  }
  // Local index k such that t[i] runs a -> b from position k; -1 if not.
  int dir(int i, int a, int b) const {
    for (int k = 0; k < 3; ++k)
      if (t[i][k] == a && t[i][(k + 1) % 3] == b) return k;
    return -1;
  }
  std::pair<int, int> longest(int i) const {
    int best = 0;
    double l = -1;
    for (int k = 0; k < 3; ++k) {
      const double d = len2(t[i][k], t[i][(k + 1) % 3]);
      if (d > l) l = d, best = k;
    }
    return {t[i][best], t[i][(best + 1) % 3]};
  }
  static int other(const std::array<int, 2> &e, int i) { return e[0] == i ? e[1] : e[0]; }

  // A triangle on a degenerated edge (a sphere's or cone's pole): two of its
  // fixed nodes are one point in space. No split or flip can give it area,
  // and it draws nothing.
  bool pinned(const std::array<int, 3> &x) const {
    double lmax2 = 0;
    for (int k = 0; k < 3; ++k) lmax2 = std::max(lmax2, len2(x[k], x[(k + 1) % 3]));
    for (int k = 0; k < 3; ++k) {
      const int a = x[k], b = x[(k + 1) % 3];
      if (fixed[a] && fixed[b] && len2(a, b) <= lmax2 * 1e-18) return true;
    }
    return false;
  }

  static void swap_in(Adj &adj, uint64_t k, int from, int to) {
    auto it = adj.find(k);
    if (it == adj.end()) return;
    if (it->second[0] == from) it->second[0] = to;
    else if (it->second[1] == from) it->second[1] = to;
  }

  // `w`'s parameters as seen from node `from`: a pole node takes `from`'s
  // coordinate along its degenerated edge.
  gp_Pnt2d seen(int w, int from) const {
    auto it = singular.find(w);
    if (it == singular.end() || singular.count(from)) return uv[w];
    const gp_Vec2d &d = it->second;
    const gp_Vec2d off(uv[w], uv[from]);
    const double along = off.Dot(d);
    return gp_Pnt2d(uv[w].X() + d.X() * along, uv[w].Y() + d.Y() * along);
  }

  // Split edge a-b shared by triangles i and j at its parametric middle,
  // keeping `adj` current.
  bool split(int i, int j, int a, int b, Adj &adj) {
    int ki = dir(i, a, b), kj = dir(j, b, a);
    if (ki < 0) std::swap(a, b), ki = dir(i, a, b), kj = dir(j, b, a);
    if (ki < 0 || kj < 0) return false;
    if (singular.count(a) && singular.count(b)) return false;
    const int c = t[i][(ki + 2) % 3], d = t[j][(kj + 2) % 3];
    const gp_Pnt2d ua = seen(a, b), ub = seen(b, a);
    const int m = add_node(gp_Pnt2d((ua.X() + ub.X()) / 2, (ua.Y() + ub.Y()) / 2));
    // Off the segment in the parameter plane (beside a pole) the four must still be oriented.
    if (!uv_ok(a, m, c) || !uv_ok(m, b, c) || !uv_ok(b, m, d) || !uv_ok(m, a, d)) {
      uv.pop_back();
      p.pop_back();
      fixed.pop_back();
      return false;
    }
    const int i2 = static_cast<int>(t.size()), j2 = i2 + 1;
    t[i] = {a, m, c};
    t.push_back({m, b, c});
    t[j] = {b, m, d};
    t.push_back({m, a, d});
    adj.erase(key(a, b));
    adj[key(a, m)] = {i, j2};
    adj[key(m, b)] = {i2, j};
    adj[key(m, c)] = {i, i2};
    adj[key(m, d)] = {j, j2};
    swap_in(adj, key(b, c), i, i2);
    swap_in(adj, key(a, d), j, j2);
    legalize(m, {key(a, c), key(c, b), key(b, d), key(d, a)}, adj);
    return true;
  }

  // Longest-edge propagating path from triangle i; splits its terminal edge.
  bool lepp(int i, Adj &adj) {
    int cur = i;
    for (int step = 0; step < 32; ++step) {
      auto [a, b] = longest(cur);
      if (len2(a, b) <= min_len * min_len) return false;
      auto it = adj.find(key(a, b));
      if (it == adj.end() || it->second[0] < 0 || it->second[1] < 0) return false; // boundary
      if (locked.count(key(a, b))) return false;
      const int nb = other(it->second, cur);
      auto [c, d] = longest(nb);
      if (key(c, d) == key(a, b)) return split(cur, nb, a, b, adj);
      cur = nb;
    }
    return false;
  }

  // Flip the diagonal of the two triangles on edge k when that lowers the
  // worse aspect of the pair (and the new diagonal stays within the chordal
  // tolerance), keeping `adj` current.
  bool try_flip(uint64_t k, Adj &adj) {
    auto it = adj.find(k);
    if (it == adj.end()) return false;
    const int i = it->second[0], j = it->second[1];
    if (i < 0 || j < 0 || locked.count(k)) return false;
    const int a0 = static_cast<int>(k >> 32), b0 = static_cast<int>(k & 0xffffffffu);
    int a = a0, b = b0, ki = dir(i, a, b), kj = dir(j, b, a);
    if (ki < 0) a = b0, b = a0, ki = dir(i, a, b), kj = dir(j, b, a);
    if (ki < 0 || kj < 0) return false;
    const int c = t[i][(ki + 2) % 3], d = t[j][(kj + 2) % 3];
    if (c == d || adj.count(key(c, d))) return false;
    if (!uv_ok(a, d, c) || !uv_ok(d, b, c)) return false;
    const double before = std::max(aspect(t[i]), aspect(t[j]));
    const double after = std::max(aspect(a, d, c), aspect(d, b, c));
    if (!(after < before * 0.95)) return false;
    if (chord(c, d) > defl) return false;
    t[i] = {a, d, c};
    t[j] = {d, b, c};
    adj.erase(it);
    adj[key(c, d)] = {i, j};
    swap_in(adj, key(a, d), j, i);
    swap_in(adj, key(b, c), i, j);
    return true;
  }

  // Lawson-style: after node m was inserted, flip the edges opposite it
  // while that improves the triangles around it.
  void legalize(int m, std::vector<uint64_t> stack, Adj &adj) {
    int guard = 0;
    while (!stack.empty() && guard++ < 256) {
      const uint64_t k = stack.back();
      stack.pop_back();
      auto it = adj.find(k);
      if (it == adj.end()) continue;
      const int i = it->second[0], j = it->second[1];
      if (i < 0 || j < 0) continue;
      // The corner of the far triangle (the one without m) becomes m's new neighbour.
      const int far_tri = std::find(t[i].begin(), t[i].end(), m) != t[i].end() ? j : i;
      int o = -1;
      for (int v : t[far_tri])
        if (v != static_cast<int>(k >> 32) && v != static_cast<int>(k & 0xffffffffu)) o = v;
      if (try_flip(k, adj) && o >= 0) {
        stack.push_back(key(static_cast<int>(k >> 32), o));
        stack.push_back(key(static_cast<int>(k & 0xffffffffu), o));
      }
    }
  }

  int flip_sweep() {
    Adj adj;
    build(adj);
    std::vector<uint64_t> keys;
    keys.reserve(adj.size());
    for (const auto &kv : adj)
      if (kv.second[0] >= 0 && kv.second[1] >= 0) keys.push_back(kv.first);
    int flips = 0;
    for (uint64_t k : keys) flips += try_flip(k, adj);
    return flips;
  }

  // Node -> triangles, compressed.
  void stars(std::vector<int> &off, std::vector<int> &tri) const {
    off.assign(uv.size() + 1, 0);
    for (const auto &x : t)
      for (int v : x) ++off[v + 1];
    for (size_t v = 0; v < uv.size(); ++v) off[v + 1] += off[v];
    tri.assign(off.back(), 0);
    std::vector<int> fill(off.begin(), off.end() - 1);
    for (int i = 0; i < static_cast<int>(t.size()); ++i)
      for (int v : t[i]) tri[fill[v]++] = i;
  }

  int smooth() {
    std::vector<int> off, tri;
    stars(off, tri);
    int moved = 0;
    for (int v = 0; v < static_cast<int>(uv.size()); ++v) {
      if (fixed[v] || off[v + 1] == off[v]) continue;
      double su = 0, sv = 0;
      int n = 0;
      double worst = 0;
      for (int k = off[v]; k < off[v + 1]; ++k) {
        const auto &x = t[tri[k]];
        worst = std::max(worst, aspect(x));
        for (int w : x)
          if (w != v) {
            const gp_Pnt2d q = seen(w, v);
            su += q.X(), sv += q.Y(), ++n;
          }
      }
      if (worst < target * 0.75) continue;
      const gp_Pnt2d old_uv = uv[v];
      const gp_Pnt old_p = p[v];
      uv[v] = gp_Pnt2d(su / n, sv / n);
      p[v] = surf.Value(uv[v].X(), uv[v].Y());
      bool ok = true;
      double now = 0;
      for (int k = off[v]; k < off[v + 1] && ok; ++k) {
        const auto &x = t[tri[k]];
        ok = uv_ok(x[0], x[1], x[2]);
        now = std::max(now, aspect(x));
      }
      if (ok && now < worst * 0.98) ++moved;
      else uv[v] = old_uv, p[v] = old_p;
    }
    return moved;
  }

  // Needles: a triangle whose shortest edge is far shorter than the others
  // loses that edge when one end is free (it moves onto the other end).
  int collapse() {
    std::vector<int> off, tri;
    stars(off, tri);
    std::vector<char> dead(t.size(), 0), busy(uv.size(), 0);
    int n = 0;
    for (int i = 0; i < static_cast<int>(t.size()); ++i) {
      if (dead[i]) continue;
      const auto x = t[i];
      if (aspect(x) < target * 2) continue;
      int k = 0;
      double l = std::numeric_limits<double>::infinity(), l2nd = l;
      for (int q = 0; q < 3; ++q) {
        const double d = len2(x[q], x[(q + 1) % 3]);
        if (d < l) l2nd = l, l = d, k = q;
        else if (d < l2nd) l2nd = d;
      }
      if (!(l < 0.04 * l2nd)) continue; // shortest under a fifth of the next
      int a = x[k], b = x[(k + 1) % 3];
      if (fixed[a] && fixed[b]) continue;
      if (fixed[a]) std::swap(a, b); // a moves onto b
      if (busy[a] || busy[b] || locked.count(key(a, b))) continue;
      bool ok = true;
      for (int q = off[a]; q < off[a + 1] && ok; ++q) {
        const int j = tri[q];
        if (dead[j]) continue;
        auto y = t[j];
        if (std::find(y.begin(), y.end(), b) != y.end()) continue; // goes away
        for (int &w : y)
          if (w == a) w = b;
        ok = uv_ok(y[0], y[1], y[2]) && aspect(y) < std::max(aspect(t[j]), target);
      }
      if (!ok) continue;
      for (int q = off[a]; q < off[a + 1]; ++q) {
        const int j = tri[q];
        if (dead[j]) continue;
        auto &y = t[j];
        if (std::find(y.begin(), y.end(), b) != y.end()) {
          dead[j] = 1;
          continue;
        }
        for (int &w : y)
          if (w == a) w = b;
      }
      busy[a] = busy[b] = 1;
      for (int q = off[b]; q < off[b + 1]; ++q)
        for (int w : t[tri[q]]) busy[w] = 1;
      ++n;
    }
    if (n) {
      std::vector<std::array<int, 3>> keep;
      keep.reserve(t.size());
      for (size_t i = 0; i < t.size(); ++i)
        if (!dead[i]) keep.push_back(t[i]);
      t.swap(keep);
    }
    return n;
  }

  void run() {
    if (t.empty()) return;
    // The parameter-plane orientation of this face's triangles.
    double s = 0, amax = 0;
    for (const auto &x : t) {
      sign = 1;
      const double a = uv_area(x[0], x[1], x[2]);
      s += a;
      amax = std::max(amax, std::abs(a));
    }
    sign = s >= 0 ? 1 : -1;
    uv_eps = amax * 1e-12;
    max_tris = std::max<size_t>(max_tris, t.size());
    for (int round = 0; round < 8; ++round) {
      int changed = 0;
      for (int k = 0; k < 4; ++k) {
        const int f = flip_sweep();
        changed += f;
        if (!f) break;
      }
      changed += collapse();
      if (t.size() < max_tris) {
        Adj adj;
        build(adj);
        // New triangles join the queue: one pass grades the face.
        for (size_t i = 0; i < t.size() && t.size() + 2 <= max_tris; ++i) {
          if (pinned(t[i])) continue;
          double q = aspect(t[i]);
          for (int guard = 0; q > target && guard < 16 && t.size() + 2 <= max_tris; ++guard) {
            // The path may split a neighbour's edge first: keep going while this triangle improves.
            if (!lepp(static_cast<int>(i), adj)) break;
            ++changed;
            const double q2 = aspect(t[i]);
            if (!(q2 < q)) break;
            q = q2;
          }
        }
      }
      for (int k = 0; k < 2; ++k) changed += smooth();
      if (!changed) break;
    }
    for (int k = 0; k < 4 && flip_sweep(); ++k) {
    }
    // Triangles without area (on a pole, or left by a collapse) draw nothing.
    std::vector<std::array<int, 3>> keep;
    keep.reserve(t.size());
    for (const auto &x : t) {
      const gp_Vec u(p[x[0]], p[x[1]]), w(p[x[0]], p[x[2]]);
      const double lmax2 = std::max({u.SquareMagnitude(), w.SquareMagnitude(), p[x[1]].SquareDistance(p[x[2]])});
      if (u.Crossed(w).SquareMagnitude() > lmax2 * lmax2 * 1e-24) keep.push_back(x);
    }
    t.swap(keep);
  }
};

} // namespace

// A narrow patch at the axis of a spindle torus (an Onshape → HOOPS Exchange
// STEP export: radii 322 864 mm, patch 0.03 mm) made BRepMesh size its grid
// from the major radius and never finish. Production's OCCT carries the fix
// (deploy/docker/patches/V7_9_3-torus-mesh.patch, which defines the macro
// below). Built against an OCCT without it (CI's 7.6, a developer's or a
// self-hoster's stock build), such specks are left out of the display mesh
// instead: their edges still mesh with their neighbours, and the exact face
// stays in the B-rep for measuring, mating and export.
#ifdef BREPMESH_TORUS_U_FROM_AXIS_DISTANCE
static const TopoDS_Shape &meshable(const TopoDS_Shape &s) { return s; }
#else
static bool runaway_face(const TopoDS_Face &f) {
  try {
    BRepAdaptor_Surface a(f, Standard_False);
    double r = 0;
    switch (a.GetType()) {
      case GeomAbs_Torus: r = std::max(a.Torus().MajorRadius(), a.Torus().MinorRadius()); break;
      case GeomAbs_Sphere: r = a.Sphere().Radius(); break;
      case GeomAbs_Cylinder: r = a.Cylinder().Radius(); break;
      case GeomAbs_Cone: r = a.Cone().RefRadius(); break;
      default: return false;
    }
    if (!(r > 1000.0)) return false;
    Bnd_Box b;
    BRepBndLib::Add(f, b, Standard_False);
    if (b.IsVoid()) return false;
    double x0, y0, z0, x1, y1, z1;
    b.Get(x0, y0, z0, x1, y1, z1);
    const double d = std::sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0) + (z1 - z0) * (z1 - z0));
    // Under a millimetre: a larger near-flat face (a 50 mm patch of a 1 km
    // radius) is visible, and a hole there would show.
    return d < 1.0 && r > 1e4 * std::max(d, 1e-3);
  } catch (const Standard_Failure &) {
    return false;
  }
}

// The shape BRepMesh is given: `s`, or (only when it has a runaway face) a
// compound of its other faces. They share their TShapes with `s`, so the
// triangulations land on `s`'s faces as before.
static TopoDS_Shape meshable(const TopoDS_Shape &s) {
  bool any = false;
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More() && !any; ex.Next()) any = runaway_face(TopoDS::Face(ex.Current()));
  if (!any) return s;
  BRep_Builder bb;
  TopoDS_Compound c;
  bb.MakeCompound(c);
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More(); ex.Next())
    if (!runaway_face(TopoDS::Face(ex.Current()))) bb.Add(c, ex.Current());
  return c;
}
#endif

static MeshOut mesh_impl(const TopoDS_Shape &s, const MeshParams &mp) {
  require(s, "shape");
  const double linear = mp.linear, angular = mp.angular;
  if (!(linear > 0) || !(angular > 0)) raise(kInvalid, "mesh deflections must be > 0");
  IMeshTools_Parameters prm;
  prm.Deflection = linear;
  prm.Angle = angular;
  prm.InParallel = mp.parallel;
  prm.Relative = Standard_False;
  if (mp.min_size > 0) prm.MinSize = mp.min_size;
  BRepMesh_IncrementalMesh mesher(meshable(s), prm);
  MeshOut out{};

  auto faces = map_of(s, TopAbs_FACE);
  for (int fi = 1; fi <= faces.Extent(); ++fi) {
    const TopoDS_Face face = TopoDS::Face(faces(fi));
    const uint32_t start = static_cast<uint32_t>(out.indices.size());
    TopLoc_Location loc;
    Handle(Poly_Triangulation) tri = BRep_Tool::Triangulation(face, loc);
    if (!tri.IsNull() && tri->NbTriangles() > 0) {
      const bool rev = face.Orientation() == TopAbs_REVERSED;
      const gp_Trsf tr = loc.Transformation();
      const uint32_t base = static_cast<uint32_t>(out.positions.size() / 3);
      // Exact surface normals; the adaptor already includes the face location.
      BRepAdaptor_Surface surf(face, Standard_False);
      Refiner r(surf);
      const int n0 = tri->NbNodes();
      r.p.reserve(n0);
      for (int i = 1; i <= n0; ++i) r.p.push_back(tri->Node(i).Transformed(tr));
      r.fixed.assign(n0, 0);
      r.t.reserve(tri->NbTriangles());
      for (int k = 1; k <= tri->NbTriangles(); ++k) {
        int a, b, c;
        tri->Triangle(k).Get(a, b, c);
        r.t.push_back({a - 1, b - 1, c - 1});
      }
      const bool uvs = tri->HasUVNodes();
      if (uvs) {
        r.uv.reserve(n0);
        for (int i = 1; i <= n0; ++i) r.uv.push_back(tri->UVNode(i));
      }
      // Planes, cylinders and cones shade the same however thin their
      // triangles are (the normal does not change along a ruling), and
      // BRepMesh gives them long strips by design: refining those only
      // costs triangles.
      const GeomAbs_SurfaceType st = surf.GetType();
      const bool ruled = st == GeomAbs_Plane || st == GeomAbs_Cylinder || st == GeomAbs_Cone;
      if (uvs && mp.refine_aspect > 0 && !ruled) {
        // Nodes on the face's edges are shared with the neighbours: fixed.
        for (TopExp_Explorer ex(face, TopAbs_EDGE); ex.More(); ex.Next()) {
          Handle(Poly_PolygonOnTriangulation) poly =
              BRep_Tool::PolygonOnTriangulation(TopoDS::Edge(ex.Current()), tri, loc);
          if (poly.IsNull()) continue;
          for (int k = 1; k <= poly->NbNodes(); ++k) {
            r.fixed[poly->Node(k) - 1] = 1;
            if (k > 1) r.locked.insert(Refiner::key(poly->Node(k - 1) - 1, poly->Node(k) - 1));
          }
        }
        // Edges of one triangle are on the boundary even without a polygon.
        Refiner::Adj adj;
        r.build(adj);
        for (const auto &kv : adj)
          if (kv.second[1] < 0) {
            const int a = static_cast<int>(kv.first >> 32), b = static_cast<int>(kv.first & 0xffffffffu);
            r.fixed[a] = r.fixed[b] = 1;
            // A boundary edge of no length is on a pole.
            const gp_Vec2d d(r.uv[a], r.uv[b]);
            if (r.p[a].SquareDistance(r.p[b]) < 1e-14 && d.Magnitude() > 1e-12) {
              r.singular[a] = r.singular[b] = d.Normalized();
            }
          }
        r.defl = linear;
        r.target = mp.refine_aspect;
        r.min_len = mp.min_size > 0 ? mp.min_size : linear * 0.1;
        r.max_tris = static_cast<size_t>(static_cast<double>(r.t.size()) * std::max(1.0, mp.max_growth));
        r.run();
      }
      const int nn = static_cast<int>(r.p.size());
      std::vector<gp_Vec> normals(nn, gp_Vec(0, 0, 0));
      std::vector<bool> have(nn, false);
      if (uvs) {
        BRepLProp_SLProps props(surf, 1, 1e-9);
        for (int i = 0; i < nn; ++i) {
          props.SetParameters(r.uv[i].X(), r.uv[i].Y());
          if (props.IsNormalDefined()) {
            normals[i] = gp_Vec(props.Normal());
            have[i] = true;
          }
        }
      }
      for (int i = 0; i < nn; ++i) {
        out.positions.push_back(static_cast<float>(r.p[i].X()));
        out.positions.push_back(static_cast<float>(r.p[i].Y()));
        out.positions.push_back(static_cast<float>(r.p[i].Z()));
      }
      // Fallback normals (singular points such as cone apexes): average of the
      // adjacent triangle normals in surface orientation.
      std::vector<gp_Vec> acc(nn, gp_Vec(0, 0, 0));
      for (const auto &x : r.t) {
        int a = x[0], b = x[1], c = x[2];
        gp_Vec n = gp_Vec(r.p[a], r.p[b]).Crossed(gp_Vec(r.p[a], r.p[c]));
        acc[a] += n;
        acc[b] += n;
        acc[c] += n;
        if (rev) std::swap(b, c);
        out.indices.push_back(base + static_cast<uint32_t>(a));
        out.indices.push_back(base + static_cast<uint32_t>(b));
        out.indices.push_back(base + static_cast<uint32_t>(c));
      }
      for (int i = 0; i < nn; ++i) {
        gp_Vec n = have[i] ? normals[i] : acc[i];
        if (n.Magnitude() > 1e-300) n.Normalize();
        if (rev) n.Reverse();
        out.normals.push_back(static_cast<float>(n.X()));
        out.normals.push_back(static_cast<float>(n.Y()));
        out.normals.push_back(static_cast<float>(n.Z()));
      }
    }
    out.face_ranges.push_back(static_cast<uint32_t>(fi - 1));
    out.face_ranges.push_back(start);
    out.face_ranges.push_back(static_cast<uint32_t>(out.indices.size()) - start);
  }

  // Edge polylines: prefer the polygon on the adjacent face's triangulation so
  // lines sit exactly on the rendered mesh.
  auto edges = map_of(s, TopAbs_EDGE);
  TopTools_IndexedDataMapOfShapeListOfShape anc;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, anc);
  out.edge_offsets.push_back(0);
  for (int ei = 1; ei <= edges.Extent(); ++ei) {
    const TopoDS_Edge edge = TopoDS::Edge(edges(ei));
    if (BRep_Tool::Degenerated(edge)) continue;
    std::vector<gp_Pnt> pts;
    if (const TopTools_ListOfShape *fl = anc.Seek(edge)) {
      for (TopTools_ListIteratorOfListOfShape it(*fl); it.More() && pts.empty(); it.Next()) {
        TopLoc_Location loc;
        Handle(Poly_Triangulation) tri = BRep_Tool::Triangulation(TopoDS::Face(it.Value()), loc);
        if (tri.IsNull()) continue;
        Handle(Poly_PolygonOnTriangulation) poly = BRep_Tool::PolygonOnTriangulation(edge, tri, loc);
        if (poly.IsNull()) continue;
        const gp_Trsf tr = loc.Transformation();
        for (int k = 1; k <= poly->NbNodes(); ++k) pts.push_back(tri->Node(poly->Node(k)).Transformed(tr));
      }
    }
    if (pts.empty()) {
      TopLoc_Location loc;
      Handle(Poly_Polygon3D) p3d = BRep_Tool::Polygon3D(edge, loc);
      if (!p3d.IsNull()) {
        const gp_Trsf tr = loc.Transformation();
        for (int k = 1; k <= p3d->NbNodes(); ++k) pts.push_back(p3d->Nodes()(k).Transformed(tr));
      }
    }
    if (pts.empty()) {
      BRepAdaptor_Curve c(edge);
      GCPnts_TangentialDeflection td(c, angular, linear);
      for (int k = 1; k <= td.NbPoints(); ++k) pts.push_back(td.Value(k));
    }
    if (pts.size() < 2) continue;
    out.edge_index.push_back(static_cast<uint32_t>(ei - 1));
    for (const auto &p : pts) {
      out.edge_points.push_back(static_cast<float>(p.X()));
      out.edge_points.push_back(static_cast<float>(p.Y()));
      out.edge_points.push_back(static_cast<float>(p.Z()));
    }
    out.edge_offsets.push_back(static_cast<uint32_t>(out.edge_points.size()));
  }
  return out;
}

static MeshParams plain_params(double linear, double angular, bool parallel) {
  MeshParams p{};
  p.linear = linear;
  p.angular = angular;
  p.parallel = parallel;
  p.refine_aspect = 0;
  p.min_size = 0;
  p.max_growth = 1;
  return p;
}

MeshOut mesh(const TopoDS_Shape &s, double linear, double angular, bool parallel) {
  return mesh_impl(s, plain_params(linear, angular, parallel));
}

// A display mesh that does not depend on what was meshed before and leaves
// no triangulation behind: the shape's topology is copied (geometry shared),
// the copy's inherited triangulation is dropped and the copy is meshed. The
// copy keeps the sub-shape order, so face and edge indices are the shape's.
// Regenerated shapes are kept between requests (gc-features' regen cache);
// a triangulation left on them would change later bounding boxes and meshes.
static MeshOut mesh_fresh_p(const TopoDS_Shape &s, const MeshParams &p) {
  require(s, "shape");
  BRepBuilderAPI_Copy c(s, Standard_False, Standard_False);
  if (!c.IsDone()) raise(kFailed, "could not copy the shape to mesh it");
  TopoDS_Shape copy = c.Shape();
  BRepTools::Clean(copy, Standard_True);
  return mesh_impl(copy, p);
}

MeshOut mesh_fresh(const TopoDS_Shape &s, double linear, double angular, bool parallel) {
  return mesh_fresh_p(s, plain_params(linear, angular, parallel));
}

// A display mesh that keeps the triangulations the shape already carries
// (an imported part's, made once with the import at the same deflections)
// and meshes only the faces without one, such as those a fillet made. Like
// mesh_fresh, it meshes a copy (geometry and triangulations shared), so the
// shape itself is left as it was. The quality pass works on the output, so
// kept triangulations are graded too without being changed.
static MeshOut mesh_keep_p(const TopoDS_Shape &s, const MeshParams &p) {
  require(s, "shape");
  BRepBuilderAPI_Copy c(s, Standard_False, Standard_True);
  if (!c.IsDone()) raise(kFailed, "could not copy the shape to mesh it");
  return mesh_impl(c.Shape(), p);
}

MeshOut mesh_keep(const TopoDS_Shape &s, double linear, double angular, bool parallel) {
  return mesh_keep_p(s, plain_params(linear, angular, parallel));
}

MeshOut mesh_display(const TopoDS_Shape &s, const MeshParams &p, uint8_t mode) {
  switch (mode) {
  case 0: return mesh_impl(s, p);
  case 1: return mesh_fresh_p(s, p);
  case 2: return mesh_keep_p(s, p);
  default: raise(kInvalid, "unknown mesh mode");
  }
  return MeshOut{};
}

// Identity of a shape handle: its TShape's address, orientation and the
// location's matrix. Equal identities are the same B-rep in the same place,
// as long as the caller keeps a handle alive so the address is not reused.
rust::Vec<uint64_t> shape_identity(const TopoDS_Shape &s) {
  rust::Vec<uint64_t> out;
  out.push_back(static_cast<uint64_t>(reinterpret_cast<uintptr_t>(s.TShape().get())));
  out.push_back(static_cast<uint64_t>(s.Orientation()));
  const gp_Trsf t = s.Location().Transformation();
  for (int r = 1; r <= 3; ++r)
    for (int col = 1; col <= 4; ++col) {
      double v = t.Value(r, col);
      uint64_t b;
      std::memcpy(&b, &v, sizeof b);
      out.push_back(b);
    }
  return out;
}

namespace {
struct StateHash {
  uint64_t h = 1469598103934665603ULL;
  void bytes(const void *p, size_t n) {
    const unsigned char *c = static_cast<const unsigned char *>(p);
    for (size_t i = 0; i < n; ++i) {
      h ^= c[i];
      h *= 1099511628211ULL;
    }
  }
  void num(double v) { bytes(&v, sizeof v); }
  void num(int v) { bytes(&v, sizeof v); }
  void ptr(const void *p) {
    uintptr_t v = reinterpret_cast<uintptr_t>(p);
    bytes(&v, sizeof v);
  }
  void pnt(const gp_Pnt &p) {
    num(p.X());
    num(p.Y());
    num(p.Z());
  }
};
} // namespace

// Everything an algorithm could change in place on a shape's sub-shapes:
// tolerances, flags, geometry handles, curve representations (pcurves) and
// triangulations. Tests compare it before and after a regeneration to prove
// that a kept shape was not modified.
uint64_t shape_state_hash(const TopoDS_Shape &s) {
  require(s, "shape");
  StateHash h;
  auto vs = map_of(s, TopAbs_VERTEX), es = map_of(s, TopAbs_EDGE), fs = map_of(s, TopAbs_FACE);
  h.num(vs.Extent());
  h.num(es.Extent());
  h.num(fs.Extent());
  for (int i = 1; i <= vs.Extent(); ++i) {
    const TopoDS_Vertex &v = TopoDS::Vertex(vs(i));
    h.pnt(BRep_Tool::Pnt(v));
    h.num(BRep_Tool::Tolerance(v));
  }
  for (int i = 1; i <= es.Extent(); ++i) {
    const TopoDS_Edge &e = TopoDS::Edge(es(i));
    h.num(BRep_Tool::Tolerance(e));
    h.num(static_cast<int>(BRep_Tool::SameParameter(e)));
    h.num(static_cast<int>(BRep_Tool::SameRange(e)));
    h.num(static_cast<int>(BRep_Tool::Degenerated(e)));
    const Handle(BRep_TEdge) te = Handle(BRep_TEdge)::DownCast(e.TShape());
    if (te.IsNull()) continue;
    int n = 0;
    for (BRep_ListIteratorOfListOfCurveRepresentation it(te->Curves()); it.More(); it.Next()) {
      const Handle(BRep_CurveRepresentation) &r = it.Value();
      ++n;
      h.ptr(r.get());
    }
    h.num(n);
    double f = 0, l = 0;
    TopLoc_Location cl;
    Handle(Geom_Curve) c = BRep_Tool::Curve(e, cl, f, l); // the stored curve, not a moved copy
    h.ptr(c.get());
    h.num(f);
    h.num(l);
  }
  for (int i = 1; i <= fs.Extent(); ++i) {
    const TopoDS_Face &f = TopoDS::Face(fs(i));
    h.num(BRep_Tool::Tolerance(f));
    TopLoc_Location loc;
    h.ptr(BRep_Tool::Surface(f, loc).get());
    h.ptr(BRep_Tool::Triangulation(f, loc).get());
    h.num(static_cast<int>(BRep_Tool::NaturalRestriction(f)));
  }
  return h.h;
}

// ------------------------------------------------------------------ HLR

namespace {

std::vector<gp_Pnt> discretize(const TopoDS_Edge &e, double deflection) {
  std::vector<gp_Pnt> pts;
  if (BRep_Tool::Degenerated(e)) return pts;
  BRepAdaptor_Curve c(e);
  if (c.GetType() == GeomAbs_Line) {
    pts.push_back(c.Value(c.FirstParameter()));
    pts.push_back(c.Value(c.LastParameter()));
  } else {
    GCPnts_QuasiUniformDeflection qd(c, deflection);
    if (qd.IsDone())
      for (int k = 1; k <= qd.NbPoints(); ++k) pts.push_back(qd.Value(k));
  }
  if (e.Orientation() == TopAbs_REVERSED) std::reverse(pts.begin(), pts.end());
  return pts;
}

double seg_dist2(double px, double py, double ax, double ay, double bx, double by) {
  double dx = bx - ax, dy = by - ay;
  double l2 = dx * dx + dy * dy;
  double t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0.0;
  t = std::max(0.0, std::min(1.0, t));
  double qx = ax + t * dx - px, qy = ay + t * dy - py;
  return qx * qx + qy * qy;
}

double poly_dist2(double px, double py, const std::vector<double> &poly) {
  double best = std::numeric_limits<double>::infinity();
  for (size_t i = 0; i + 3 < poly.size(); i += 2)
    best = std::min(best, seg_dist2(px, py, poly[i], poly[i + 1], poly[i + 2], poly[i + 3]));
  if (poly.size() == 2) best = (px - poly[0]) * (px - poly[0]) + (py - poly[1]) * (py - poly[1]);
  return best;
}

// Point at fraction `f` of the polyline's length.
void point_at(const std::vector<double> &p, double f, double &x, double &y) {
  double total = 0;
  for (size_t i = 0; i + 3 < p.size(); i += 2) total += std::hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
  double target = total * f, run = 0;
  for (size_t i = 0; i + 3 < p.size(); i += 2) {
    double l = std::hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
    if (run + l >= target && l > 0) {
      double t = (target - run) / l;
      x = p[i] + t * (p[i + 2] - p[i]);
      y = p[i + 1] + t * (p[i + 3] - p[i + 1]);
      return;
    }
    run += l;
  }
  x = p[0];
  y = p[1];
}

} // namespace

// Free-form faces (B-spline, Bezier, offset): their silhouettes come from the
// mesh-based algorithm, because HLRBRep_Algo's exact outlines of a closed,
// periodic loft came back missing or hidden.
static bool has_freeform(const TopoDS_Shape &s) {
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More(); ex.Next()) {
    switch (BRepAdaptor_Surface(TopoDS::Face(ex.Current()), Standard_False).GetType()) {
    case GeomAbs_BSplineSurface:
    case GeomAbs_BezierSurface:
    case GeomAbs_OffsetSurface:
    case GeomAbs_OtherSurface:
      return true;
    default:
      break;
    }
  }
  return false;
}

// Joins polylines that meet end to end (within tol) into longer ones: the
// mesh-based algorithm returns a silhouette as one segment per triangle edge,
// which would draw a hidden outline's dashes restarting every half millimetre.
static std::vector<std::vector<double>> chain_polylines(std::vector<std::vector<double>> in, double tol) {
  std::vector<std::vector<double>> out;
  const size_t n = in.size();
  if (n == 0) return out;
  auto key = [tol](double x, double y) {
    return std::make_pair(static_cast<long long>(std::llround(x / tol)), static_cast<long long>(std::llround(y / tol)));
  };
  std::map<std::pair<long long, long long>, std::vector<size_t>> ends;
  for (size_t i = 0; i < n; ++i) {
    const auto &p = in[i];
    ends[key(p[0], p[1])].push_back(i);
    ends[key(p[p.size() - 2], p[p.size() - 1])].push_back(i);
  }
  std::vector<bool> used(n, false);
  // An unused polyline with an end at (x, y): its index and whether that end is its start.
  auto take = [&](double x, double y, size_t &idx, bool &at_start) -> bool {
    const auto k = key(x, y);
    for (long long dx = -1; dx <= 1; ++dx)
      for (long long dy = -1; dy <= 1; ++dy) {
        auto it = ends.find({k.first + dx, k.second + dy});
        if (it == ends.end()) continue;
        for (size_t j : it->second) {
          if (used[j]) continue;
          const auto &q = in[j];
          if (std::hypot(q[0] - x, q[1] - y) <= tol) { idx = j; at_start = true; return true; }
          if (std::hypot(q[q.size() - 2] - x, q[q.size() - 1] - y) <= tol) { idx = j; at_start = false; return true; }
        }
      }
    return false;
  };
  for (size_t i = 0; i < n; ++i) {
    if (used[i]) continue;
    used[i] = true;
    std::deque<double> line(in[i].begin(), in[i].end());
    size_t j;
    bool at_start;
    // Grow at the end, then at the start.
    while (take(line[line.size() - 2], line[line.size() - 1], j, at_start)) {
      used[j] = true;
      const auto &q = in[j];
      if (at_start) for (size_t k = 2; k < q.size(); ++k) line.push_back(q[k]);
      else for (size_t k = q.size() - 2; k >= 2; k -= 2) { line.push_back(q[k - 2]); line.push_back(q[k - 1]); }
    }
    while (take(line[0], line[1], j, at_start)) {
      used[j] = true;
      const auto &q = in[j];
      if (!at_start) for (size_t k = q.size() - 2; k >= 2; k -= 2) { line.push_front(q[k - 1]); line.push_front(q[k - 2]); }
      else for (size_t k = 2; k < q.size(); k += 2) { line.push_front(q[k + 1]); line.push_front(q[k]); }
    }
    out.emplace_back(line.begin(), line.end());
  }
  return out;
}

// HLRBRep_Algo misjudges visibility around offset surfaces: on a shelled loft
// (whose inner wall is an offset of the loft's B-spline) every silhouette of
// the part came out hidden, even with nothing in front of it. The exact
// algorithm is given a copy whose offset surfaces are B-spline
// approximations; planes, cylinders and the rest stay analytic, so circles
// and centre marks are unchanged. Source edges are still matched against the
// original shape's projected edges, so edge names do not move.
static TopoDS_Shape hlr_input(const TopoDS_Shape &s) {
  bool offset = false;
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More() && !offset; ex.Next())
    offset = BRepAdaptor_Surface(TopoDS::Face(ex.Current()), Standard_False).GetType() == GeomAbs_OffsetSurface;
  if (!offset) return s;
  try {
    TopoDS_Shape c = ShapeCustom::ConvertToBSpline(s, Standard_False, Standard_False, Standard_True, Standard_False);
    return c.IsNull() ? s : c;
  } catch (const Standard_Failure &) {
    return s;
  }
}

// HLRBRep_Algo::Update finds silhouettes with Contap, whose sampling keeps
// the surface's parameter range in file-level globals (Contap_HContTool.cxx:
// NbSamplePoints writes them, SamplePoint reads them back). Two threads
// projecting curved faces at once start each other's contour searches on the
// wrong surface, and a drawing view comes out with lines that are not there
// (tests/concurrency.rs). Hide() and the rest stay parallel.
static std::mutex &outline_mutex() {
  static std::mutex m;
  return m;
}

rust::Vec<HlrLineOut> hlr_project(const TopoDS_Shape &s, const P3 &d, const P3 &xd, bool exact,
                                  double deflection) {
  require(s, "shape");
  gp_Dir vdir = dir(d, "view direction");
  gp_Dir xdir = dir(xd, "view x direction");
  gp_Ax2 ax(gp::Origin(), vdir, xdir);
  HLRAlgo_Projector projector(ax);
  if (!(deflection > 0)) {
    Bnd_Box box;
    BRepBndLib::Add(s, box);
    deflection = box.IsVoid() ? 1e-3 : 1e-3 * std::sqrt(box.SquareExtent());
  }

  // [visible sharp, smooth, sewn, outline, hidden sharp, smooth, sewn, outline]
  TopoDS_Shape parts[8];
  // Outlines from the mesh-based algorithm arrive one segment per triangle edge.
  bool chain_outlines = !exact;
  if (exact) {
    Handle(HLRBRep_Algo) algo = new HLRBRep_Algo();
    algo->Add(hlr_input(s));
    algo->Projector(projector);
    {
      std::lock_guard<std::mutex> lock(outline_mutex());
      algo->Update();
    }
    algo->Hide();
    HLRBRep_HLRToShape ts(algo);
    parts[0] = ts.VCompound();
    parts[1] = ts.Rg1LineVCompound();
    parts[2] = ts.RgNLineVCompound();
    parts[3] = ts.OutLineVCompound();
    parts[4] = ts.HCompound();
    parts[5] = ts.Rg1LineHCompound();
    parts[6] = ts.RgNLineHCompound();
    parts[7] = ts.OutLineHCompound();
    if (has_freeform(s)) {
      BRepMesh_IncrementalMesh mesher(s, deflection, Standard_False, 0.2, Standard_True);
      Handle(HLRBRep_PolyAlgo) poly = new HLRBRep_PolyAlgo(s);
      poly->Projector(projector);
      poly->Update();
      HLRBRep_PolyHLRToShape pts;
      pts.Update(poly);
      parts[3] = pts.OutLineVCompound();
      parts[7] = pts.OutLineHCompound();
      chain_outlines = true;
    }
  } else {
    BRepMesh_IncrementalMesh mesher(s, deflection, Standard_False, 0.2, Standard_True);
    Handle(HLRBRep_PolyAlgo) algo = new HLRBRep_PolyAlgo(s);
    algo->Projector(projector);
    algo->Update();
    HLRBRep_PolyHLRToShape ts;
    ts.Update(algo);
    parts[0] = ts.VCompound();
    parts[1] = ts.Rg1LineVCompound();
    parts[2] = ts.RgNLineVCompound();
    parts[3] = ts.OutLineVCompound();
    parts[4] = ts.HCompound();
    parts[5] = ts.Rg1LineHCompound();
    parts[6] = ts.RgNLineHCompound();
    parts[7] = ts.OutLineHCompound();
  }

  // Projected source edges, for mapping output lines back to edge indices.
  auto edges = map_of(s, TopAbs_EDGE);
  std::vector<std::vector<double>> src(edges.Extent());
  std::vector<double> depth(edges.Extent(), 0.0); // mean distance towards the viewer
  const gp_XYZ X = ax.XDirection().XYZ(), Y = ax.YDirection().XYZ(), Z = ax.Direction().XYZ();
  for (int i = 1; i <= edges.Extent(); ++i) {
    auto pts = discretize(TopoDS::Edge(edges(i)), deflection);
    for (const auto &p : pts) {
      src[i - 1].push_back(p.XYZ().Dot(X));
      src[i - 1].push_back(p.XYZ().Dot(Y));
      depth[i - 1] += p.XYZ().Dot(Z) / static_cast<double>(pts.size());
    }
  }
  Bnd_Box box;
  BRepBndLib::Add(s, box);
  const double size = box.IsVoid() ? 1.0 : std::sqrt(box.SquareExtent());
  const double match_tol = std::max(1e-6 * size, 2.0 * deflection);
  const double min_len = 1e-7 * size;

  rust::Vec<HlrLineOut> out;
  std::vector<std::vector<double>> pending[2]; // outline segments to chain: visible, hidden
  for (int part = 0; part < 8; ++part) {
    if (parts[part].IsNull()) continue;
    const uint8_t kind = static_cast<uint8_t>(part % 4);
    const bool visible = part < 4;
    for (TopExp_Explorer ex(parts[part], TopAbs_EDGE); ex.More(); ex.Next()) {
      std::vector<double> pts;
      for (const auto &p : discretize(TopoDS::Edge(ex.Current()), deflection)) {
        pts.push_back(p.X());
        pts.push_back(p.Y());
      }
      if (pts.size() < 4) continue;
      double len = 0;
      for (size_t i = 0; i + 3 < pts.size(); i += 2) len += std::hypot(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1]);
      if (len < min_len) continue;
      if (chain_outlines && kind == 3) {
        pending[visible ? 0 : 1].push_back(std::move(pts));
        continue;
      }

      HlrLineOut line{};
      line.visible = visible;
      line.kind = kind;
      line.source_edge = -1;
      if (kind != 3) {
        // Silhouettes have no source edge. For the rest, candidates are the
        // source edges whose projection passes through two interior sample
        // points; when several project onto the same line (a box's top and
        // bottom edges seen from above) a visible line takes the one nearest
        // the viewer and a hidden line the farthest.
        double ax1, ay1, ax2, ay2;
        point_at(pts, 0.3, ax1, ay1);
        point_at(pts, 0.7, ax2, ay2);
        const double tol2 = match_tol * match_tol;
        for (size_t e = 0; e < src.size(); ++e) {
          if (src[e].empty()) continue;
          if (poly_dist2(ax1, ay1, src[e]) > tol2 || poly_dist2(ax2, ay2, src[e]) > tol2) continue;
          if (line.source_edge < 0) {
            line.source_edge = static_cast<int64_t>(e);
            continue;
          }
          const double cur = depth[static_cast<size_t>(line.source_edge)];
          if (visible ? depth[e] > cur : depth[e] < cur) line.source_edge = static_cast<int64_t>(e);
        }
      }
      for (double v : pts) line.points.push_back(v);
      out.push_back(std::move(line));
    }
  }
  for (int v = 0; v < 2; ++v) {
    for (auto &pts : chain_polylines(std::move(pending[v]), match_tol)) {
      HlrLineOut line{};
      line.visible = v == 0;
      line.kind = 3;
      line.source_edge = -1;
      for (double x : pts) line.points.push_back(x);
      out.push_back(std::move(line));
    }
  }
  return out;
}

// ------------------------------------------------------------------ sections

rust::Vec<SectionOut> section(const TopoDS_Shape &s, const Ax3 &plane, double deflection) {
  require(s, "shape");
  gp_Ax2 ax = ax2(plane);
  gp_Pln pln{gp_Ax3(ax)};
  BRepAlgoAPI_Section sec(s, pln, Standard_False);
  sec.Approximation(Standard_True);
  sec.Build();
  if (!sec.IsDone() || sec.HasErrors()) raise(kFailed, "section failed");
  TopoDS_Shape r = sec.Shape();

  Handle(TopTools_HSequenceOfShape) edges = new TopTools_HSequenceOfShape();
  for (TopExp_Explorer ex(r, TopAbs_EDGE); ex.More(); ex.Next()) edges->Append(ex.Current());
  rust::Vec<SectionOut> out;
  if (edges->IsEmpty()) return out;
  Handle(TopTools_HSequenceOfShape) wires = new TopTools_HSequenceOfShape();
  ShapeAnalysis_FreeBounds::ConnectEdgesToWires(edges, 1e-6, Standard_False, wires);

  Bnd_Box box;
  BRepBndLib::Add(r, box);
  const double size = box.IsVoid() ? 1.0 : std::sqrt(box.SquareExtent());
  if (!(deflection > 0)) deflection = 1e-3 * size;
  const gp_XYZ O = ax.Location().XYZ(), X = ax.XDirection().XYZ(), Y = ax.YDirection().XYZ();

  for (int w = 1; w <= wires->Length(); ++w) {
    const TopoDS_Wire wire = TopoDS::Wire(wires->Value(w));
    SectionOut so{};
    std::vector<gp_Pnt> pts;
    for (BRepTools_WireExplorer we(wire); we.More(); we.Next()) {
      const TopoDS_Edge &e = we.Current();
      if (BRep_Tool::Degenerated(e)) continue;
      BRepAdaptor_Curve c(e);
      so.length += GCPnts_AbscissaPoint::Length(c);
      auto ep = discretize(e, deflection);
      for (size_t k = 0; k < ep.size(); ++k)
        if (k > 0 || pts.empty() || pts.back().Distance(ep[k]) > 1e-9 * size) pts.push_back(ep[k]);
    }
    if (pts.size() < 2) continue;
    so.closed = BRep_Tool::IsClosed(wire) || pts.front().Distance(pts.back()) < 1e-6 * size;
    for (const auto &p : pts) {
      gp_XYZ d = p.XYZ() - O;
      so.points.push_back(d.Dot(X));
      so.points.push_back(d.Dot(Y));
    }
    out.push_back(std::move(so));
  }
  return out;
}

SharedShape section_faces(const TopoDS_Shape &s, const Ax3 &plane) {
  require(s, "shape");
  Bnd_Box box;
  BRepBndLib::Add(s, box);
  if (box.IsVoid()) raise(kInvalid, "cannot section an empty shape");
  const double size = std::sqrt(box.SquareExtent());
  gp_Ax2 ax = ax2(plane);
  // A planar face that covers the whole shape; intersecting it with the solid
  // leaves exactly the material cross-section.
  const double big = 2.0 * size + gp_Vec(ax.Location().XYZ()).Magnitude();
  BRepBuilderAPI_MakeFace mf(gp_Pln(gp_Ax3(ax)), -big, big, -big, big);
  if (!mf.IsDone()) raise(kFailed, "could not build the cutting plane");
  BRepAlgoAPI_Common common(s, mf.Face());
  if (common.HasErrors() || !common.IsDone()) raise(kFailed, "section faces failed");
  return wrap(common.Shape());
}

} // namespace gc_occt
