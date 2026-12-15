// R7-F: surface analysis. A display-grade tessellation that also carries the
// exact principal curvatures at every node (BRepLProp_SLProps at the node's
// UV), and the continuity of the two faces that meet at an edge, sampled
// along it. Draft, thickness, undercut and deviation are computed in Rust
// from this mesh (src/analysis.rs).
#include "internal.h"
#include <BRepLProp_CLProps.hxx>
#include <BRepTools.hxx>
#include <BRepTopAdaptor_FClass2d.hxx>

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Tool.hxx>
#include <Geom2d_Curve.hxx>
#include <Poly_Triangulation.hxx>
#include <ShapeAnalysis_Surface.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>

namespace gc_occt {

namespace {

// Curvatures measured against the outward normal, signed so that a convex
// region (a boss, an outer fillet) is positive and a concave one (a hole, an
// inner fillet) negative. OCCT's sign follows the parametric normal, which a
// reversed face flips; and it is positive when the surface bends towards the
// normal, which on the outside of a solid is the concave case.
struct Curv {
  bool ok = false;
  double kmin = 0, kmax = 0;
  gp_Dir dmin, dmax;
};

Curv curvatures(BRepLProp_SLProps &pr, bool reversed) {
  Curv c;
  if (!pr.IsCurvatureDefined()) return c;
  double a = pr.MinCurvature(), b = pr.MaxCurvature();
  gp_Dir da, db;
  if (pr.IsUmbilic()) {
    da = db = gp_Dir(1, 0, 0);
  } else {
    pr.CurvatureDirections(db, da);  // (max direction, min direction)
  }
  const double s = reversed ? 1.0 : -1.0;
  a *= s;
  b *= s;
  c.ok = true;
  if (a <= b) {
    c.kmin = a, c.kmax = b, c.dmin = da, c.dmax = db;
  } else {
    c.kmin = b, c.kmax = a, c.dmin = db, c.dmax = da;
  }
  return c;
}

// Normal curvature in the tangent direction `t` (Euler's formula).
double normal_curvature(const Curv &c, const gp_Dir &t) {
  const double ct = t.Dot(c.dmax), st = t.Dot(c.dmin);
  const double n = ct * ct + st * st;
  if (n < 1e-18) return 0.5 * (c.kmin + c.kmax);
  return (c.kmax * ct * ct + c.kmin * st * st) / n;
}

}  // namespace

AnalysisMeshOut analysis_mesh(const TopoDS_Shape &s, double linear, double angular) {
  require(s, "shape");
  if (!(linear > 0) || !(angular > 0)) raise(kInvalid, "mesh deflections must be > 0");
  BRepMesh_IncrementalMesh mesher(s, linear, Standard_False, angular, Standard_True);
  AnalysisMeshOut out{};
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
      const int nn = tri->NbNodes();
      BRepAdaptor_Surface surf(face, Standard_False);
      BRepLProp_SLProps pr(surf, 2, 1e-9);
      std::vector<gp_Vec> acc(nn, gp_Vec(0, 0, 0));
      for (int t = 1; t <= tri->NbTriangles(); ++t) {
        int a, b, c;
        tri->Triangle(t).Get(a, b, c);
        gp_Pnt pa = tri->Node(a).Transformed(tr), pb = tri->Node(b).Transformed(tr),
               pc = tri->Node(c).Transformed(tr);
        gp_Vec n = gp_Vec(pa, pb).Crossed(gp_Vec(pa, pc));
        acc[a - 1] += n;
        acc[b - 1] += n;
        acc[c - 1] += n;
        if (rev) std::swap(b, c);
        out.indices.push_back(base + static_cast<uint32_t>(a - 1));
        out.indices.push_back(base + static_cast<uint32_t>(b - 1));
        out.indices.push_back(base + static_cast<uint32_t>(c - 1));
      }
      for (int i = 1; i <= nn; ++i) {
        gp_Pnt p = tri->Node(i).Transformed(tr);
        out.positions.push_back(static_cast<float>(p.X()));
        out.positions.push_back(static_cast<float>(p.Y()));
        out.positions.push_back(static_cast<float>(p.Z()));
        gp_Vec n = acc[i - 1];
        Curv c;
        if (tri->HasUVNodes()) {
          gp_Pnt2d uv = tri->UVNode(i);
          pr.SetParameters(uv.X(), uv.Y());
          if (pr.IsNormalDefined()) n = gp_Vec(pr.Normal());
          c = curvatures(pr, rev);
        }
        if (n.Magnitude() > 1e-300) n.Normalize();
        if (rev) n.Reverse();
        out.normals.push_back(static_cast<float>(n.X()));
        out.normals.push_back(static_cast<float>(n.Y()));
        out.normals.push_back(static_cast<float>(n.Z()));
        out.kmin.push_back(c.kmin);
        out.kmax.push_back(c.kmax);
        out.curvature_ok.push_back(c.ok ? 1 : 0);
      }
    }
    out.face_ranges.push_back(static_cast<uint32_t>(fi - 1));
    out.face_ranges.push_back(start);
    out.face_ranges.push_back(static_cast<uint32_t>(out.indices.size()) - start);
  }
  return out;
}

ContinuityOut edge_continuity(const TopoDS_Shape &s, uint32_t edge_index, uint32_t samples) {
  require(s, "shape");
  auto edges = map_of(s, TopAbs_EDGE);
  const TopoDS_Edge edge = TopoDS::Edge(nth(edges, edge_index, "edge"));
  ContinuityOut out{};
  out.face_a = -1;
  out.face_b = -1;
  out.seam = false;
  if (BRep_Tool::Degenerated(edge)) raise(kInvalid, "the edge is degenerated (a pole) and has no length");
  auto faces = map_of(s, TopAbs_FACE);
  TopTools_IndexedDataMapOfShapeListOfShape anc;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, anc);
  std::vector<TopoDS_Face> fs;
  if (const TopTools_ListOfShape *fl = anc.Seek(edge)) {
    for (TopTools_ListIteratorOfListOfShape it(*fl); it.More(); it.Next()) {
      const TopoDS_Face f = TopoDS::Face(it.Value());
      bool dup = false;
      for (const auto &g : fs) dup = dup || g.IsSame(f);
      if (!dup) fs.push_back(f);
    }
  }
  if (fs.empty()) raise(kInvalid, "the edge bounds no face");
  out.face_a = faces.FindIndex(fs[0]) - 1;
  if (fs.size() < 2) {
    out.seam = BRep_Tool::IsClosed(edge, fs[0]);
    if (!out.seam) return out;  // a free (boundary) edge of a sheet: nothing to compare
    out.face_b = out.face_a;
    fs.push_back(fs[0]);
  } else {
    out.face_b = faces.FindIndex(fs[1]) - 1;
  }
  BRepAdaptor_Curve curve(edge);
  const double t0 = curve.FirstParameter(), t1 = curve.LastParameter();
  const uint32_t n = std::max<uint32_t>(2, std::min<uint32_t>(samples, 400));
  // On a seam the face has two pcurves: the edge oriented each way picks one.
  TopoDS_Edge sides[2] = {edge, edge};
  if (out.seam) {
    sides[0] = TopoDS::Edge(edge.Oriented(TopAbs_FORWARD));
    sides[1] = TopoDS::Edge(edge.Oriented(TopAbs_REVERSED));
  }
  for (uint32_t i = 0; i < n; ++i) {
    // Inside the edge: at its ends a third face takes part.
    const double t = t0 + (t1 - t0) * (i + 0.5) / n;
    gp_Pnt p;
    gp_Vec tv;
    curve.D1(t, p, tv);
    if (tv.Magnitude() < 1e-12) continue;
    const gp_Dir tan(tv);
    gp_Pnt pt[2];
    gp_Dir nr[2];
    double kn[2] = {0, 0};
    bool good = true;
    for (int k = 0; k < 2 && good; ++k) {
      const TopoDS_Face &f = fs[k];
      double pf, pl;
      Handle(Geom2d_Curve) pc = BRep_Tool::CurveOnSurface(sides[k], f, pf, pl);
      BRepAdaptor_Surface sa(f, Standard_True);
      gp_Pnt2d uv;
      if (!pc.IsNull()) {
        uv = pc->Value(t);
      } else {
        Handle(ShapeAnalysis_Surface) an = new ShapeAnalysis_Surface(BRep_Tool::Surface(f));
        uv = an->ValueOfUV(p, 1e-7);
      }
      BRepLProp_SLProps pr(sa, uv.X(), uv.Y(), 2, 1e-9);
      if (!pr.IsNormalDefined()) {
        good = false;
        break;
      }
      const bool rev = f.Orientation() == TopAbs_REVERSED;
      pt[k] = pr.Value();
      nr[k] = rev ? pr.Normal().Reversed() : pr.Normal();
      const Curv c = curvatures(pr, rev);
      if (c.ok) {
        gp_Vec across = gp_Vec(nr[k]).Crossed(gp_Vec(tan));
        if (across.Magnitude() > 1e-12) kn[k] = normal_curvature(c, gp_Dir(across));
      }
    }
    if (!good) continue;
    double ang = nr[0].Angle(nr[1]) * 180.0 / M_PI;
    out.samples.push_back(p.X());
    out.samples.push_back(p.Y());
    out.samples.push_back(p.Z());
    out.samples.push_back(pt[0].Distance(pt[1]));
    out.samples.push_back(ang);
    out.samples.push_back(kn[0]);
    out.samples.push_back(kn[1]);
  }
  return out;
}

// ------------------------------------------------------------------ combs

// A curvature comb, as a designer reads one: teeth along a curve whose
// length is the curvature, joined at their tips. It must flow without a step
// across a curvature-continuous seam and steps where the curvature jumps
// (G1). An edge's comb is its curve's curvature (teeth away from the centre
// of curvature). A face's is the normal curvature along its iso-curves, in
// both directions, cut where they leave the trimmed face; its teeth stand on
// the outward normal, outward where the face is convex. Combs of two faces
// that meet at a seam meet there too.
CombOut curvature_comb(const TopoDS_Shape &s, uint8_t kind, uint32_t index, uint32_t curves,
                       uint32_t samples) {
  require(s, "shape");
  const int n = static_cast<int>(std::clamp<uint32_t>(samples, 3, 2000));
  std::vector<double> P, D, K;
  std::vector<uint32_t> O{0};
  auto close = [&]() {
    const uint32_t end = static_cast<uint32_t>(K.size());
    if (end - O.back() >= 2) {
      O.push_back(end);
      return;
    }
    // A run of one point is no polyline: drop it.
    K.resize(O.back());
    P.resize(O.back() * 3);
    D.resize(O.back() * 3);
  };
  auto push = [&](const gp_Pnt &p, const gp_Dir &d, double k) {
    P.insert(P.end(), {p.X(), p.Y(), p.Z()});
    D.insert(D.end(), {d.X(), d.Y(), d.Z()});
    K.push_back(k);
  };
  auto finish = [&]() {
    CombOut out{};
    for (uint32_t o : O) out.offsets.push_back(o);
    for (double v : P) out.points.push_back(v);
    for (double v : D) out.dirs.push_back(v);
    for (double v : K) out.k.push_back(v);
    return out;
  };
  if (kind == 0) {
    auto edges = map_of(s, TopAbs_EDGE);
    if (index >= static_cast<uint32_t>(edges.Extent())) raise(kInvalid, "no such edge");
    const TopoDS_Edge e = TopoDS::Edge(edges(static_cast<int>(index) + 1));
    if (BRep_Tool::Degenerated(e)) raise(kInvalid, "a degenerated edge has no curve");
    BRepAdaptor_Curve c(e);
    BRepLProp_CLProps props(c, 2, 1e-9);
    const double u0 = c.FirstParameter(), u1 = c.LastParameter();
    gp_Dir last(0, 0, 1);
    for (int i = 0; i < n; ++i) {
      const double u = u0 + (u1 - u0) * i / (n - 1);
      props.SetParameter(u);
      double k = 0;
      if (props.IsTangentDefined()) {
        k = props.Curvature();
        if (k > 1e-12) {
          gp_Dir nrm;
          props.Normal(nrm);
          last = nrm.Reversed();
        }
      }
      push(props.Value(), last, k);
    }
    close();
    return finish();
  }
  auto faces = map_of(s, TopAbs_FACE);
  if (index >= static_cast<uint32_t>(faces.Extent())) raise(kInvalid, "no such face");
  const TopoDS_Face f = TopoDS::Face(faces(static_cast<int>(index) + 1));
  BRepAdaptor_Surface surf(f, Standard_True);
  BRepTopAdaptor_FClass2d cls(f, 1e-7);
  const bool rev = f.Orientation() == TopAbs_REVERSED;
  double u0, u1, v0, v1;
  BRepTools::UVBounds(f, u0, u1, v0, v1);
  const int m = static_cast<int>(std::clamp<uint32_t>(curves, 1, 50));
  BRepLProp_SLProps props(surf, 2, 1e-9);
  for (int dirn = 0; dirn < 2; ++dirn)
    for (int j = 1; j <= m; ++j) {
      // dirn 0: along v at fixed u; 1: along u at fixed v.
      const double at = dirn == 0 ? u0 + (u1 - u0) * j / (m + 1) : v0 + (v1 - v0) * j / (m + 1);
      for (int i = 0; i < n; ++i) {
        const double t = dirn == 0 ? v0 + (v1 - v0) * i / (n - 1) : u0 + (u1 - u0) * i / (n - 1);
        const double u = dirn == 0 ? at : t, v = dirn == 0 ? t : at;
        const TopAbs_State st = cls.Perform(gp_Pnt2d(u, v));
        props.SetParameters(u, v);
        if ((st != TopAbs_IN && st != TopAbs_ON) || !props.IsNormalDefined()) {
          close();
          continue;
        }
        gp_Dir nrm = props.Normal();
        if (rev) nrm.Reverse();
        const gp_Vec d1 = dirn == 0 ? props.D1V() : props.D1U();
        const gp_Vec d2 = dirn == 0 ? props.D2V() : props.D2U();
        const double l2 = d1.SquareMagnitude();
        if (!(l2 > 1e-24)) {
          close();
          continue;
        }
        // Normal curvature along the iso-curve, convex positive.
        const double k = -gp_Vec(nrm).Dot(d2) / l2;
        push(props.Value(), nrm, k);
      }
      close();
    }
  return finish();
}

}  // namespace gc_occt
