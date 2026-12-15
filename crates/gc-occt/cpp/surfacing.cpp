// Surfacing: exact Coons boundary patches, blend and match surfaces built
// from Hermite cross-sections, fairing within a deviation budget, untrim and
// reversing faces. Declared in gc_occt.h under "surfacing"; the safe Rust
// API is src/surfacing.rs.
//
// Blend and match share one construction: the new surface is sampled at N
// stations along the edge, each station gets a cross-section whose first
// control points carry the position, tangent and curvature the neighbour
// demands, and the stations are joined by cubic interpolation along the edge
// (one basis for every row of control points, so the result is one tensor
// B-spline). Continuity is therefore exact at the stations and as good as the
// interpolation between them; callers measure it afterwards on the sewn
// result rather than trusting the construction.
#include "internal.h"

#include <chrono>
#include <cmath>
#include <limits>
#include <vector>

#include <BSplCLib.hxx>
#include <Precision.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepLib.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRepFill_Filling.hxx>
#include <BRepGProp.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS_Iterator.hxx>
#include <BRepTopAdaptor_FClass2d.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <GProp_GProps.hxx>
#include <Geom2d_Curve.hxx>
#include <GeomAPI_PointsToBSplineSurface.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <GeomAdaptor_Curve.hxx>
#include <GeomAdaptor_Surface.hxx>
#include <GeomConvert.hxx>
#include <GeomConvert_ApproxCurve.hxx>
#include <GeomConvert_ApproxSurface.hxx>
#include <GeomLProp_SLProps.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_RectangularTrimmedSurface.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <ShapeFix_Face.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColgp_Array1OfPnt.hxx>
#include <TColgp_Array2OfPnt.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Wire.hxx>
#include <math_Gauss.hxx>
#include <math_Matrix.hxx>
#include <math_Vector.hxx>

namespace gc_occt {

namespace {

// Every surfacing call gives up after this long rather than hang an MCP call.
constexpr double kDeadlineSeconds = 60.0;

struct Deadline {
  std::chrono::steady_clock::time_point start = std::chrono::steady_clock::now();
  void check(const char *what) const {
    const double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
    if (s > kDeadlineSeconds)
      raise(kFailed, std::string(what) + " gave up after 60 s; simplify the input (fewer or shorter edges)");
  }
};

std::string fmt(double x, int digits = 3) {
  char buf[64];
  std::snprintf(buf, sizeof buf, "%.*f", digits, x);
  return buf;
}

std::string at(const gp_Pnt &p) { return "(" + fmt(p.X(), 2) + ", " + fmt(p.Y(), 2) + ", " + fmt(p.Z(), 2) + ")"; }

// ---------------------------------------------------------------- curves

// The edge's 3D curve as a non-rational, clamped B-spline running in the
// edge's own direction. Arcs and conics are rational: they are approximated
// to 1e-7 mm so Coons poles can be combined linearly.
Handle(Geom_BSplineCurve) edge_bspline(const TopoDS_Edge &e) {
  double f, l;
  Handle(Geom_Curve) c = BRep_Tool::Curve(e, f, l);
  if (c.IsNull()) raise(kInvalid, "a boundary edge has no 3D curve");
  Handle(Geom_TrimmedCurve) tc = new Geom_TrimmedCurve(c, f, l);
  Handle(Geom_BSplineCurve) bs = GeomConvert::CurveToBSplineCurve(tc);
  if (bs->IsRational()) {
    GeomConvert_ApproxCurve ap(bs, 1e-7, GeomAbs_C2, 64, 9);
    if (!ap.HasResult()) raise(kFailed, "a boundary curve could not be approximated as a polynomial spline");
    bs = ap.Curve();
  }
  if (e.Orientation() == TopAbs_REVERSED) bs->Reverse();
  return bs;
}

void reparam01(const Handle(Geom_BSplineCurve) &c) {
  TColStd_Array1OfReal k(1, c->NbKnots());
  c->Knots(k);
  BSplCLib::Reparametrize(0.0, 1.0, k);
  c->SetKnots(k);
}

// Same degree and knots for two curves on [0, 1].
void make_compatible(const Handle(Geom_BSplineCurve) &a, const Handle(Geom_BSplineCurve) &b) {
  const int d = std::max(a->Degree(), b->Degree());
  if (a->Degree() < d) a->IncreaseDegree(d);
  if (b->Degree() < d) b->IncreaseDegree(d);
  TColStd_Array1OfReal ka(1, a->NbKnots()), kb(1, b->NbKnots());
  TColStd_Array1OfInteger ma(1, a->NbKnots()), mb(1, b->NbKnots());
  a->Knots(ka);
  a->Multiplicities(ma);
  b->Knots(kb);
  b->Multiplicities(mb);
  a->InsertKnots(kb, mb, 1e-10, Standard_False);
  b->InsertKnots(ka, ma, 1e-10, Standard_False);
  if (a->NbPoles() != b->NbPoles()) raise(kFailed, "opposite boundary curves could not be made compatible");
}

std::vector<double> greville(const Handle(Geom_BSplineCurve) &c) {
  TColStd_Array1OfReal flat(1, c->NbPoles() + c->Degree() + 1);
  c->KnotSequence(flat);
  const int p = c->Degree();
  std::vector<double> out(static_cast<size_t>(c->NbPoles()));
  for (int i = 0; i < c->NbPoles(); ++i) {
    double s = 0;
    for (int k = 1; k <= p; ++k) s += flat(flat.Lower() + i + k);
    out[static_cast<size_t>(i)] = p > 0 ? s / p : 0.0;
  }
  return out;
}

// ---------------------------------------------------------------- cubic interpolation along an edge

// A cubic B-spline basis interpolating at the given increasing parameters in
// [0, 1] (knots by averaging, de Boor): one factored system, solved for every
// row of control points so all rows share the basis.
struct Interp {
  std::vector<double> flat;  // knot sequence
  int n = 0;
  std::unique_ptr<math_Gauss> lu;

  static double basis(const std::vector<double> &t, int i, int p, double u) {
    // Cox–de Boor; the last span is closed at u = 1.
    if (p == 0) {
      const bool last = u >= t.back() && t[static_cast<size_t>(i + 1)] >= t.back() && t[static_cast<size_t>(i)] < t.back();
      return ((t[static_cast<size_t>(i)] <= u && u < t[static_cast<size_t>(i + 1)]) || last) ? 1.0 : 0.0;
    }
    double a = 0, b = 0;
    const double d1 = t[static_cast<size_t>(i + p)] - t[static_cast<size_t>(i)];
    const double d2 = t[static_cast<size_t>(i + p + 1)] - t[static_cast<size_t>(i + 1)];
    if (d1 > 0) a = (u - t[static_cast<size_t>(i)]) / d1 * basis(t, i, p - 1, u);
    if (d2 > 0) b = (t[static_cast<size_t>(i + p + 1)] - u) / d2 * basis(t, i + 1, p - 1, u);
    return a + b;
  }

  explicit Interp(const std::vector<double> &u) {
    n = static_cast<int>(u.size());
    if (n < 4) raise(kInvalid, "an edge needs at least four stations");
    flat.assign(4, 0.0);
    for (int j = 1; j <= n - 4; ++j) flat.push_back((u[static_cast<size_t>(j)] + u[static_cast<size_t>(j + 1)] + u[static_cast<size_t>(j + 2)]) / 3.0);
    for (int k = 0; k < 4; ++k) flat.push_back(1.0);
    math_Matrix m(1, n, 1, n, 0.0);
    for (int r = 0; r < n; ++r)
      for (int c = 0; c < n; ++c) m(r + 1, c + 1) = basis(flat, c, 3, u[static_cast<size_t>(r)]);
    lu = std::make_unique<math_Gauss>(m);
    if (!lu->IsDone()) raise(kFailed, "the stations along the edge are too close together");
  }

  std::vector<gp_Pnt> solve(const std::vector<gp_Pnt> &q) const {
    std::vector<gp_Pnt> out(static_cast<size_t>(n));
    for (int k = 1; k <= 3; ++k) {
      math_Vector b(1, n), x(1, n);
      for (int i = 0; i < n; ++i) b(i + 1) = q[static_cast<size_t>(i)].Coord(k);
      lu->Solve(b, x);
      for (int i = 0; i < n; ++i) out[static_cast<size_t>(i)].SetCoord(k, x(i + 1));
    }
    return out;
  }

  // Distinct knots and multiplicities for Geom_BSplineSurface.
  void knots(TColStd_Array1OfReal &k, TColStd_Array1OfInteger &m) const {
    std::vector<double> ks;
    std::vector<int> ms;
    for (double t : flat) {
      if (!ks.empty() && std::fabs(t - ks.back()) < 1e-12) ++ms.back();
      else {
        ks.push_back(t);
        ms.push_back(1);
      }
    }
    k.Resize(1, static_cast<int>(ks.size()), Standard_False);
    m.Resize(1, static_cast<int>(ks.size()), Standard_False);
    for (size_t i = 0; i < ks.size(); ++i) {
      k(static_cast<int>(i) + 1) = ks[i];
      m(static_cast<int>(i) + 1) = ms[i];
    }
  }
};

// rows[k][i]: control point k across, at station i along. Every row is
// interpolated along u with one basis; across, the given knots and degree.
Handle(Geom_BSplineSurface) loft_rows(const std::vector<std::vector<gp_Pnt>> &rows, const std::vector<double> &u,
                                      const TColStd_Array1OfReal &vk, const TColStd_Array1OfInteger &vm, int vdeg) {
  Interp in(u);
  const int nv = static_cast<int>(rows.size());
  TColgp_Array2OfPnt poles(1, in.n, 1, nv);
  for (int k = 0; k < nv; ++k) {
    std::vector<gp_Pnt> c = in.solve(rows[static_cast<size_t>(k)]);
    for (int i = 0; i < in.n; ++i) poles(i + 1, k + 1) = c[static_cast<size_t>(i)];
  }
  TColStd_Array1OfReal uk(1, 1);
  TColStd_Array1OfInteger um(1, 1);
  in.knots(uk, um);
  return new Geom_BSplineSurface(poles, uk, vk, um, vm, 3, vdeg);
}

// ---------------------------------------------------------------- an edge seen from one of its faces

// What a surface built against `face` along `edge` must agree with at one
// station: the point, the geometric normal (D1u x D1v of the face's surface,
// not flipped by the face's orientation), the unit direction leaving the
// face across the edge, and the normal curvature in that direction (sign
// relative to the geometric normal).
struct Station {
  gp_Pnt p;
  gp_Dir n;       // geometric normal
  gp_Dir oriented;  // the face's outward normal (orientation applied)
  gp_Dir out;     // leaves the face, in its tangent plane, across the edge
  double k = 0;   // normal curvature along `out`
  bool ok = false;
};

class EdgeSide {
public:
  EdgeSide(const TopoDS_Edge &edge, const TopoDS_Face &face) : face_(face), surf_(face, Standard_False) {
    // The edge as it lies in the face (its orientation there picks the pcurve).
    for (TopExp_Explorer ex(face, TopAbs_EDGE); ex.More(); ex.Next())
      if (ex.Current().IsSame(edge)) {
        edge_ = TopoDS::Edge(ex.Current());
        break;
      }
    if (edge_.IsNull()) raise(kInvalid, "the edge does not bound that face");
    pc_ = BRep_Tool::CurveOnSurface(edge_, face_, f_, l_);
    if (pc_.IsNull()) raise(kInvalid, "the edge has no curve on its face");
    curve_.Initialize(edge_);
    length_ = GCPnts_AbscissaPoint::Length(curve_, f_, l_);
    if (!(length_ > 1e-7)) raise(kInvalid, "the edge has no length");
    // Which side of the pcurve the face lies on: classify a step to the left.
    double u0, u1, v0, v1;
    BRepTools::UVBounds(face_, u0, u1, v0, v1);
    const double step = 1e-4 * std::max(u1 - u0, v1 - v0);
    BRepTopAdaptor_FClass2d cls(face_, 1e-9);
    int votes = 0;
    for (double s : {0.3, 0.5, 0.7}) {
      gp_Pnt2d uv;
      gp_Vec2d d;
      pc_->D1(f_ + (l_ - f_) * s, uv, d);
      if (d.Magnitude() < 1e-14) continue;
      d.Normalize();
      gp_Pnt2d left(uv.X() - d.Y() * step, uv.Y() + d.X() * step);
      gp_Pnt2d right(uv.X() + d.Y() * step, uv.Y() - d.X() * step);
      const bool li = cls.Perform(left) == TopAbs_IN, ri = cls.Perform(right) == TopAbs_IN;
      if (li && !ri) ++votes;
      if (ri && !li) --votes;
    }
    if (votes == 0) raise(kInvalid, "cannot tell which side of the edge its face lies on");
    left_inside_ = votes > 0;
  }

  double length() const { return length_; }
  double first() const { return f_; }
  double last() const { return l_; }
  gp_Pnt value(double t) const { return curve_.Value(t); }

  // The edge parameter `s` (0..1) of the way along by arc length.
  double param_at(double s) const {
    if (s <= 0) return f_;
    if (s >= 1) return l_;
    GCPnts_AbscissaPoint ap(curve_, s * length_, f_);
    return ap.IsDone() ? ap.Parameter() : f_ + (l_ - f_) * s;
  }

  Station at(double t) const {
    Station st;
    gp_Pnt2d uv;
    gp_Vec2d d2;
    pc_->D1(t, uv, d2);
    gp_Pnt p;
    gp_Vec su, sv, suu, svv, suv;
    surf_.D2(uv.X(), uv.Y(), p, su, sv, suu, svv, suv);
    gp_Vec nv = su.Crossed(sv);
    if (nv.Magnitude() < 1e-12) return st;
    st.n = gp_Dir(nv);
    st.oriented = face_.Orientation() == TopAbs_REVERSED ? st.n.Reversed() : st.n;
    st.p = curve_.Value(t);
    gp_Vec tan = su * d2.X() + sv * d2.Y();
    if (tan.Magnitude() < 1e-12) return st;
    // Into the face: the pcurve's left (or right) normal mapped to 3D.
    gp_Vec in = left_inside_ ? (su * -d2.Y() + sv * d2.X()) : (su * d2.Y() + sv * -d2.X());
    const gp_Vec td = gp_Vec(gp_Dir(tan));
    in -= td * in.Dot(td);
    in -= gp_Vec(st.n) * in.Dot(gp_Vec(st.n));
    if (in.Magnitude() < 1e-12) return st;
    st.out = gp_Dir(in.Reversed());
    // Normal curvature along `out` from the fundamental forms.
    const double E = su.Dot(su), F = su.Dot(sv), G = sv.Dot(sv);
    const double L = suu.Dot(gp_Vec(st.n)), M = suv.Dot(gp_Vec(st.n)), N = svv.Dot(gp_Vec(st.n));
    const gp_Vec o(st.out);
    const double r1 = o.Dot(su), r2 = o.Dot(sv), det = E * G - F * F;
    if (std::fabs(det) < 1e-18) return st;
    const double a = (G * r1 - F * r2) / det, b = (E * r2 - F * r1) / det;
    const double I = E * a * a + 2 * F * a * b + G * b * b;
    if (!(I > 1e-18)) return st;
    st.k = (L * a * a + 2 * M * a * b + N * b * b) / I;
    st.ok = true;
    return st;
  }

private:
  TopoDS_Face face_;
  TopoDS_Edge edge_;
  BRepAdaptor_Surface surf_;
  BRepAdaptor_Curve curve_;
  Handle(Geom2d_Curve) pc_;
  double f_ = 0, l_ = 0, length_ = 0;
  bool left_inside_ = true;
};

TopoDS_Face as_face(const TopoDS_Shape &s, const char *what) {
  require(s, what);
  if (s.ShapeType() == TopAbs_FACE) return TopoDS::Face(s);
  TopExp_Explorer ex(s, TopAbs_FACE);
  if (!ex.More()) raise(kInvalid, std::string(what) + " is not a face");
  TopoDS_Face f = TopoDS::Face(ex.Current());
  ex.Next();
  if (ex.More()) raise(kInvalid, std::string(what) + " must be a single face");
  return f;
}

TopoDS_Edge as_edge(const TopoDS_Shape &s, const char *what) {
  require(s, what);
  if (s.ShapeType() != TopAbs_EDGE) raise(kInvalid, std::string(what) + " must be an edge");
  return TopoDS::Edge(s);
}

// A face over the whole surface, its normal turned to agree with `want` at (u, v).
TopoDS_Face face_on(const Handle(Geom_BSplineSurface) &s, double u, double v, const gp_Dir &want) {
  double u0, u1, v0, v1;
  s->Bounds(u0, u1, v0, v1);
  BRepBuilderAPI_MakeFace mf(s, u0, u1, v0, v1, 1e-6);
  if (!mf.IsDone()) raise(kFailed, "the new surface could not be made into a face");
  TopoDS_Face f = mf.Face();
  GeomLProp_SLProps pr(s, u, v, 1, 1e-9);
  if (pr.IsNormalDefined() && gp_Vec(pr.Normal()).Dot(gp_Vec(want)) < 0) f.Reverse();
  return f;
}

// Every edge of the face runs along its parameter box: an untrimmed four-sided face.
bool four_sided(const TopoDS_Face &face) {
  double u0, u1, v0, v1;
  BRepTools::UVBounds(face, u0, u1, v0, v1);
  const double tu = 1e-6 * std::max(1.0, u1 - u0), tv = 1e-6 * std::max(1.0, v1 - v0);
  int wires = 0;
  for (TopExp_Explorer w(face, TopAbs_WIRE); w.More(); w.Next()) ++wires;
  if (wires != 1) return false;
  for (TopExp_Explorer ex(face, TopAbs_EDGE); ex.More(); ex.Next()) {
    const TopoDS_Edge e = TopoDS::Edge(ex.Current());
    if (BRep_Tool::Degenerated(e)) continue;
    double f, l;
    Handle(Geom2d_Curve) pc = BRep_Tool::CurveOnSurface(e, face, f, l);
    if (pc.IsNull()) return false;
    bool side = false;
    const gp_Pnt2d a = pc->Value(f), b = pc->Value(l), m = pc->Value(0.5 * (f + l));
    for (int k = 0; k < 4 && !side; ++k) {
      auto c = [&](const gp_Pnt2d &p) { return k < 2 ? p.X() : p.Y(); };
      const double target = k == 0 ? u0 : k == 1 ? u1 : k == 2 ? v0 : v1;
      const double t = k < 2 ? tu : tv;
      side = std::fabs(c(a) - target) < t && std::fabs(c(b) - target) < t && std::fabs(c(m) - target) < t;
    }
    if (!side) return false;
  }
  return true;
}

// `face`'s trim rebuilt on `ns`, a surface with the same parametrisation:
// every edge from its curve in the parameter plane, so the boundary follows
// the new surface.
TopoDS_Face rebuild_on(const TopoDS_Face &face, const Handle(Geom_Surface) &ns) {
  const TopoDS_Face fwd = TopoDS::Face(face.Oriented(TopAbs_FORWARD));
  const TopoDS_Wire outer = BRepTools::OuterWire(fwd);
  auto wire_on = [&](const TopoDS_Wire &w) {
    BRepBuilderAPI_MakeWire mw;
    for (BRepTools_WireExplorer we(w, fwd); we.More(); we.Next()) {
      const TopoDS_Edge &e = we.Current();
      double f, l;
      Handle(Geom2d_Curve) pc = BRep_Tool::CurveOnSurface(e, fwd, f, l);
      if (pc.IsNull()) raise(kFailed, "an edge of the trimmed face has no curve on it");
      BRepBuilderAPI_MakeEdge me(pc, ns, f, l);
      if (!me.IsDone()) raise(kFailed, "an edge of the trimmed face could not be rebuilt on the faired surface");
      TopoDS_Edge ne = me.Edge();
      BRepLib::BuildCurves3d(ne);
      if (e.Orientation() == TopAbs_REVERSED) ne.Reverse();
      mw.Add(ne);
    }
    if (!mw.IsDone()) raise(kFailed, "the trimmed face's boundary did not close on the faired surface");
    return mw.Wire();
  };
  BRepBuilderAPI_MakeFace mf(ns, wire_on(outer), Standard_True);
  for (TopExp_Explorer ex(fwd, TopAbs_WIRE); ex.More(); ex.Next())
    if (!ex.Current().IsSame(outer)) mf.Add(wire_on(TopoDS::Wire(ex.Current())));
  if (!mf.IsDone()) raise(kFailed, "the faired trimmed face could not be built");
  ShapeFix_Face fix(mf.Face());
  fix.Perform();
  TopoDS_Face out = fix.Face();
  if (face.Orientation() == TopAbs_REVERSED) out.Reverse();
  return out;
}

}  // namespace

// ================================================================ Coons boundary

CoonsOut surf_coons(const ShapeList &curves, double tol) {
  Deadline dl;
  std::vector<TopoDS_Edge> edges;
  for (const auto &c : curves.items) {
    require(c, "boundary curve");
    for (TopExp_Explorer ex(c, TopAbs_EDGE); ex.More(); ex.Next()) edges.push_back(TopoDS::Edge(ex.Current()));
  }
  if (edges.size() < 2 || edges.size() > 4)
    raise(kInvalid, "a boundary patch takes 2 to 4 curves (got " + std::to_string(edges.size()) +
                        "); join curves that run on smoothly, or use Fill for more");
  const double tolerance = tol > 0 ? tol : 0.01;
  std::vector<Handle(Geom_BSplineCurve)> cs;
  for (const auto &e : edges) cs.push_back(edge_bspline(e));

  // Chain the curves end to start, nearest end first; every junction's gap is measured.
  CoonsOut out{};
  out.closed = true;
  std::vector<int> order{0};
  std::vector<bool> used(cs.size(), false);
  used[0] = true;
  auto head = [&](int i) { return cs[static_cast<size_t>(i)]->StartPoint(); };
  auto tail = [&](int i) { return cs[static_cast<size_t>(i)]->EndPoint(); };
  std::vector<std::pair<int, int>> joints;  // (curve ending, curve starting)
  std::vector<double> gaps;
  for (size_t step = 1; step < cs.size(); ++step) {
    const gp_Pnt t = tail(order.back());
    int best = -1;
    bool flip = false;
    double bd = std::numeric_limits<double>::infinity();
    for (int j = 0; j < static_cast<int>(cs.size()); ++j) {
      if (used[static_cast<size_t>(j)]) continue;
      const double a = t.Distance(head(j)), b = t.Distance(tail(j));
      if (a < bd) bd = a, best = j, flip = false;
      if (b < bd) bd = b, best = j, flip = true;
    }
    if (flip) cs[static_cast<size_t>(best)]->Reverse();
    used[static_cast<size_t>(best)] = true;
    joints.emplace_back(order.back(), best);
    gaps.push_back(bd);
    order.push_back(best);
  }
  joints.emplace_back(order.back(), order.front());
  gaps.push_back(tail(order.back()).Distance(head(order.front())));
  for (size_t j = 0; j < gaps.size(); ++j) {
    if (gaps[j] <= out.gap) continue;
    out.gap = gaps[j];
    const gp_Pnt a = tail(joints[j].first), b = head(joints[j].second);
    out.gap_at = p3(gp_Pnt((a.XYZ() + b.XYZ()) * 0.5));
    out.gap_from = static_cast<uint32_t>(joints[j].first);
    out.gap_to = static_cast<uint32_t>(joints[j].second);
  }
  for (int i : order) out.order.push_back(static_cast<uint32_t>(i));
  if (out.gap > tolerance) {
    out.closed = false;
    out.shape = wrap(TopoDS_Shape());
    return out;
  }
  // Close the loop exactly: each junction meets at the midpoint of its two ends.
  for (const auto &j : joints) {
    auto &a = cs[static_cast<size_t>(j.first)];
    auto &b = cs[static_cast<size_t>(j.second)];
    const gp_Pnt m((a->EndPoint().XYZ() + b->StartPoint().XYZ()) * 0.5);
    a->SetPole(a->NbPoles(), m);
    b->SetPole(1, m);
  }
  std::vector<Handle(Geom_BSplineCurve)> loop;
  for (int i : order) {
    loop.push_back(cs[static_cast<size_t>(i)]);
    reparam01(loop.back());
  }
  // Sides: bottom B(u) = c0, right R(v) = c1, top T(u) = c2 reversed, left L(v) = c3 reversed.
  // With three curves the left side collapses to a point; with two, both sides do.
  Handle(Geom_BSplineCurve) B = loop[0], R, T, L;
  const size_t n = loop.size();
  auto reversed = [](const Handle(Geom_BSplineCurve) &c) {
    Handle(Geom_BSplineCurve) r = Handle(Geom_BSplineCurve)::DownCast(c->Copy());
    r->Reverse();
    reparam01(r);
    return r;
  };
  if (n == 2) {
    T = reversed(loop[1]);
  } else {
    R = loop[1];
    T = reversed(loop[2]);
    if (n == 4) L = reversed(loop[3]);
  }
  make_compatible(B, T);
  if (!R.IsNull() && !L.IsNull()) make_compatible(R, L);
  const gp_Pnt P00 = B->StartPoint(), P10 = B->EndPoint(), P01 = T->StartPoint(), P11 = T->EndPoint();
  // A collapsed side: its point repeated over the opposite side's basis (a straight
  // degree-1 side when the opposite side is collapsed too).
  auto side_poles = [](const Handle(Geom_BSplineCurve) &c, const Handle(Geom_BSplineCurve) &other, const gp_Pnt &a,
                       const gp_Pnt &b, Handle(Geom_BSplineCurve) &basis) {
    std::vector<gp_Pnt> p;
    if (!c.IsNull()) {
      basis = c;
      for (int i = 1; i <= c->NbPoles(); ++i) p.push_back(c->Pole(i));
    } else if (!other.IsNull()) {
      basis = other;
      for (int i = 1; i <= other->NbPoles(); ++i) p.push_back(a);
      (void)b;
    }
    return p;
  };
  Handle(Geom_BSplineCurve) vb;
  std::vector<gp_Pnt> Lp, Rp;
  if (R.IsNull() && L.IsNull()) {
    // Only its knots and Greville points are used.
    TColgp_Array1OfPnt lp(1, 2);
    lp(1) = gp_Pnt(0, 0, 0);
    lp(2) = gp_Pnt(1, 0, 0);
    TColStd_Array1OfReal k(1, 2);
    k(1) = 0;
    k(2) = 1;
    TColStd_Array1OfInteger m(1, 2);
    m(1) = m(2) = 2;
    vb = new Geom_BSplineCurve(lp, k, m, 1);
    Lp = {P00, P00};
    Rp = {P10, P10};
  } else {
    Lp = side_poles(L, R, P00, P01, vb);
    Rp = side_poles(R, L, P10, P11, vb);
  }
  const std::vector<double> xi = greville(B), eta = greville(vb);
  const int nu = B->NbPoles(), nv = vb->NbPoles();
  TColgp_Array2OfPnt poles(1, nu, 1, nv);
  for (int i = 0; i < nu; ++i)
    for (int j = 0; j < nv; ++j) {
      const double s = xi[static_cast<size_t>(i)], t = eta[static_cast<size_t>(j)];
      gp_XYZ p = B->Pole(i + 1).XYZ() * (1 - t) + T->Pole(i + 1).XYZ() * t + Lp[static_cast<size_t>(j)].XYZ() * (1 - s) +
                 Rp[static_cast<size_t>(j)].XYZ() * s;
      p -= P00.XYZ() * ((1 - s) * (1 - t)) + P10.XYZ() * (s * (1 - t)) + P01.XYZ() * ((1 - s) * t) + P11.XYZ() * (s * t);
      poles(i + 1, j + 1) = gp_Pnt(p);
    }
  TColStd_Array1OfReal uk(1, B->NbKnots()), vk(1, vb->NbKnots());
  TColStd_Array1OfInteger um(1, B->NbKnots()), vm(1, vb->NbKnots());
  B->Knots(uk);
  B->Multiplicities(um);
  vb->Knots(vk);
  vb->Multiplicities(vm);
  dl.check("the boundary patch");
  Handle(Geom_BSplineSurface) surf = new Geom_BSplineSurface(poles, uk, vk, um, vm, B->Degree(), vb->Degree());
  BRepBuilderAPI_MakeFace mf(surf, 0, 1, 0, 1, 1e-6);
  if (!mf.IsDone()) raise(kFailed, "the boundary patch could not be made into a face");
  TopoDS_Face face = mf.Face();
  GProp_GProps g;
  BRepGProp::SurfaceProperties(face, g);
  out.area = g.Mass();
  out.shape = wrap(face);
  return out;
}

// ================================================================ blend

SharedShape surf_blend(const TopoDS_Shape &edge_a, const TopoDS_Shape &face_a, const TopoDS_Shape &edge_b,
                       const TopoDS_Shape &face_b, uint8_t order, double tension_a, double tension_b,
                       uint32_t stations) {
  Deadline dl;
  const TopoDS_Edge ea = as_edge(edge_a, "first edge"), eb = as_edge(edge_b, "second edge");
  const TopoDS_Face fa = as_face(face_a, "first face"), fb = as_face(face_b, "second face");
  if (ea.IsSame(eb)) raise(kInvalid, "pick two different edges to blend between");
  EdgeSide A(ea, fa), B(eb, fb);
  const int n = static_cast<int>(std::max<uint32_t>(8, std::min<uint32_t>(stations ? stations : 41, 201)));
  // Pair the edges' ends the short way round.
  const gp_Pnt a0 = A.value(A.first()), a1 = A.value(A.last()), b0 = B.value(B.first()), b1 = B.value(B.last());
  const bool swap = a0.Distance(b1) + a1.Distance(b0) < a0.Distance(b0) + a1.Distance(b1);
  const int deg = order >= 2 ? 5 : order == 1 ? 3 : 1;
  std::vector<std::vector<gp_Pnt>> rows(static_cast<size_t>(deg + 1), std::vector<gp_Pnt>(static_cast<size_t>(n)));
  std::vector<double> u(static_cast<size_t>(n));
  for (int i = 0; i < n; ++i) {
    dl.check("the blend");
    const double s = static_cast<double>(i) / (n - 1);
    u[static_cast<size_t>(i)] = s;
    const Station sa = A.at(A.param_at(s));
    const Station sb = B.at(B.param_at(swap ? 1 - s : s));
    if (!sa.ok || !sb.ok)
      raise(kFailed, "a face has no tangent plane at " + at(sa.ok ? sb.p : sa.p) + " (a pole or a degenerate edge)");
    const double gap = sa.p.Distance(sb.p);
    if (gap < 1e-6) raise(kInvalid, "the edges touch at " + at(sa.p) + ": a blend needs a gap between them");
    auto &P = rows;
    const size_t I = static_cast<size_t>(i);
    P[0][I] = sa.p;
    P[static_cast<size_t>(deg)][I] = sb.p;
    if (deg == 1) continue;
    const double ma = tension_a * gap, mb = tension_b * gap;
    // C'(0) = deg (P1 - P0) leaves A along its outward direction; C'(1) = deg (Pn - Pn-1) enters B.
    P[1][I] = sa.p.Translated(gp_Vec(sa.out) * (ma / deg));
    P[static_cast<size_t>(deg - 1)][I] = sb.p.Translated(gp_Vec(sb.out) * (mb / deg));
    if (deg == 5) {
      // C''(0) = 20 (P2 - 2 P1 + P0): its normal part gives the face's normal curvature across the edge.
      const gp_Vec ka = gp_Vec(sa.n) * (sa.k * ma * ma / 20.0), kb = gp_Vec(sb.n) * (sb.k * mb * mb / 20.0);
      P[2][I] = gp_Pnt(P[1][I].XYZ() * 2 - sa.p.XYZ() + ka.XYZ());
      P[3][I] = gp_Pnt(P[4][I].XYZ() * 2 - sb.p.XYZ() + kb.XYZ());
    }
  }
  TColStd_Array1OfReal vk(1, 2);
  vk(1) = 0;
  vk(2) = 1;
  TColStd_Array1OfInteger vm(1, 2);
  vm(1) = vm(2) = deg + 1;
  Handle(Geom_BSplineSurface) s = loft_rows(rows, u, vk, vm, deg);
  const Station mid = A.at(A.param_at(0.5));
  return wrap(face_on(s, 0.5, 0.0, mid.oriented));
}

// ================================================================ match

MatchOut surf_match(const TopoDS_Shape &face_s, const TopoDS_Shape &edge_s, const TopoDS_Shape &target_edge,
                    const TopoDS_Shape &target_face, uint8_t order, uint32_t stations) {
  Deadline dl;
  TopoDS_Face face = as_face(face_s, "surface to move");
  TopoDS_Edge edge = as_edge(edge_s, "edge to move");
  const TopoDS_Edge te = as_edge(target_edge, "target edge");
  const TopoDS_Face tf = as_face(target_face, "target face");
  EdgeSide target(te, tf);
  if (!four_sided(face)) {
    // A flat four-edged face drawn askew to its plane's axes is still a
    // four-sided patch: its Coons patch is the same flat region.
    int edges = 0;
    ShapeList sides;
    for (TopExp_Explorer ex(face, TopAbs_EDGE); ex.More(); ex.Next(), ++edges) sides.items.push_back(ex.Current());
    GeomAdaptor_Surface ga(BRep_Tool::Surface(face));
    if (edges != 4 || ga.GetType() != GeomAbs_Plane)
      raise(kUnsupported, "the surface to move is trimmed (its edges are not its own four sides); match rebuilds the "
                          "whole surface, so untrim it first or match before trimming");
    const gp_Pnt mid = BRepAdaptor_Curve(edge).Value(0.5 * (BRepAdaptor_Curve(edge).FirstParameter() +
                                                             BRepAdaptor_Curve(edge).LastParameter()));
    CoonsOut c = surf_coons(sides, 1e-6);
    if (!c.closed) raise(kFailed, "the flat surface to move could not be rebuilt as a four-sided patch");
    face = TopoDS::Face(*c.shape);
    double best = std::numeric_limits<double>::infinity();
    for (TopExp_Explorer ex(face, TopAbs_EDGE); ex.More(); ex.Next()) {
      const TopoDS_Edge e = TopoDS::Edge(ex.Current());
      if (BRep_Tool::Degenerated(e)) continue;
      BRepAdaptor_Curve ce(e);
      const double d = ce.Value(0.5 * (ce.FirstParameter() + ce.LastParameter())).Distance(mid);
      if (d < best) best = d, edge = e;
    }
  }
  // Which side of the moving face's parameter box the edge runs along.
  double u0, u1, v0, v1;
  BRepTools::UVBounds(face, u0, u1, v0, v1);
  double f, l;
  Handle(Geom2d_Curve) pc = BRep_Tool::CurveOnSurface(edge, face, f, l);
  if (pc.IsNull()) raise(kInvalid, "the edge to move does not bound the surface to move");
  const gp_Pnt2d a = pc->Value(f), b = pc->Value(l), m = pc->Value(0.5 * (f + l));
  const double tu = 1e-6 * std::max(1.0, u1 - u0), tv = 1e-6 * std::max(1.0, v1 - v0);
  auto on = [](double x, double y, double t) { return std::fabs(x - y) < t; };
  int side = -1;  // 0: u0, 1: u1, 2: v0, 3: v1
  if (on(a.X(), u0, tu) && on(b.X(), u0, tu) && on(m.X(), u0, tu)) side = 0;
  else if (on(a.X(), u1, tu) && on(b.X(), u1, tu) && on(m.X(), u1, tu)) side = 1;
  else if (on(a.Y(), v0, tv) && on(b.Y(), v0, tv) && on(m.Y(), v0, tv)) side = 2;
  else if (on(a.Y(), v1, tv) && on(b.Y(), v1, tv) && on(m.Y(), v1, tv)) side = 3;
  if (side < 0)
    raise(kUnsupported, "the edge to move is not one of the surface's own four sides (the surface is trimmed there): "
                        "untrim it, or match an untrimmed four-sided surface");
  Handle(Geom_Surface) gs = BRep_Tool::Surface(face);
  Handle(Geom_Surface) patch = new Geom_RectangularTrimmedSurface(gs, u0, u1, v0, v1);
  Handle(Geom_BSplineSurface) bs = GeomConvert::SurfaceToBSplineSurface(patch);
  if (bs->IsURational() || bs->IsVRational()) {
    GeomConvert_ApproxSurface ap(bs, 1e-6, GeomAbs_C2, GeomAbs_C2, 9, 9, 64, 0);
    if (!ap.HasResult()) raise(kFailed, "the surface to move could not be approximated as a polynomial spline");
    bs = ap.Surface();
  }
  // Put the moving edge at v = 0, parameters on [0, 1] both ways.
  if (side <= 1) bs->ExchangeUV();
  if (side == 1 || side == 3) bs->VReverse();
  {
    TColStd_Array1OfReal k(1, bs->NbUKnots());
    bs->UKnots(k);
    BSplCLib::Reparametrize(0, 1, k);
    bs->SetUKnots(k);
    TColStd_Array1OfReal kv(1, bs->NbVKnots());
    bs->VKnots(kv);
    BSplCLib::Reparametrize(0, 1, kv);
    bs->SetVKnots(kv);
  }
  // Enough rows across that the far side keeps its position and tangent.
  const int need = order >= 2 ? 5 : 3;
  if (bs->VDegree() < need) bs->IncreaseDegree(bs->UDegree(), need);
  while (bs->NbVPoles() < order + 4) {
    TColStd_Array1OfReal kv(1, bs->NbVKnots());
    bs->VKnots(kv);
    bs->InsertVKnot(0.5 * (kv(1) + kv(2)), 1, 1e-10);
  }
  const int nvp = bs->NbVPoles(), p = bs->VDegree();
  TColStd_Array1OfReal vflat(1, nvp + p + 1);
  bs->VKnotSequence(vflat);
  const double t1 = vflat(vflat.Lower() + p + 1), t2 = vflat(vflat.Lower() + p + 2);
  // Each row of poles across is a curve along u (the moving edge's direction).
  const int nup = bs->NbUPoles();
  TColStd_Array1OfReal uk(1, bs->NbUKnots());
  TColStd_Array1OfInteger um(1, bs->NbUKnots());
  bs->UKnots(uk);
  bs->UMultiplicities(um);
  std::vector<Handle(Geom_BSplineCurve)> row_curves;
  for (int k = 1; k <= nvp; ++k) {
    TColgp_Array1OfPnt rp(1, nup);
    for (int i = 1; i <= nup; ++i) rp(i) = bs->Pole(i, k);
    row_curves.push_back(new Geom_BSplineCurve(rp, uk, um, bs->UDegree()));
  }
  const int n = static_cast<int>(std::max<uint32_t>(8, std::min<uint32_t>(stations ? stations : 41, 201)));
  // Arc-length fractions along the moving edge, so the target is met evenly.
  const int fine = 400;
  std::vector<double> cum(static_cast<size_t>(fine + 1), 0.0);
  {
    gp_Pnt prev = bs->Value(0, 0);
    for (int i = 1; i <= fine; ++i) {
      gp_Pnt q = bs->Value(static_cast<double>(i) / fine, 0);
      cum[static_cast<size_t>(i)] = cum[static_cast<size_t>(i - 1)] + q.Distance(prev);
      prev = q;
    }
  }
  const double total = cum.back();
  if (!(total > 1e-7)) raise(kInvalid, "the edge to move has no length");
  auto frac = [&](double uu) {
    const double x = uu * fine;
    const int i = std::min(fine - 1, static_cast<int>(x));
    return (cum[static_cast<size_t>(i)] + (cum[static_cast<size_t>(i + 1)] - cum[static_cast<size_t>(i)]) * (x - i)) / total;
  };
  const gp_Pnt m0 = bs->Value(0, 0), m1 = bs->Value(1, 0);
  const gp_Pnt t0 = target.value(target.first()), t1p = target.value(target.last());
  const bool swap = m0.Distance(t1p) + m1.Distance(t0) < m0.Distance(t0) + m1.Distance(t1p);
  std::vector<std::vector<gp_Pnt>> rows(static_cast<size_t>(nvp), std::vector<gp_Pnt>(static_cast<size_t>(n)));
  std::vector<double> us(static_cast<size_t>(n));
  MatchOut out{};
  gp_Dir seam_normal;
  for (int i = 0; i < n; ++i) {
    dl.check("the match");
    const double uu = static_cast<double>(i) / (n - 1);
    us[static_cast<size_t>(i)] = uu;
    const size_t I = static_cast<size_t>(i);
    for (int k = 0; k < nvp; ++k) rows[static_cast<size_t>(k)][I] = row_curves[static_cast<size_t>(k)]->Value(uu);
    const double s = frac(uu);
    const Station st = target.at(target.param_at(swap ? 1 - s : s));
    if (!st.ok) raise(kFailed, "the target face has no tangent plane at " + at(st.p) + " (a pole or a degenerate edge)");
    if (i == n / 2) seam_normal = st.oriented;
    auto &R = rows;
    const gp_Vec delta(R[0][I], st.p);
    out.moved = std::max(out.moved, delta.Magnitude());
    const gp_Vec d1 = gp_Vec(R[0][I], R[1][I]) * (p / t1);  // C'(0)
    const gp_Vec d2 = (gp_Vec(R[1][I], R[2][I]) * (p / t2) - d1) * ((p - 1) / t1);  // C''(0)
    R[0][I] = st.p;
    if (order == 0) {
      // Position only: the rows next to the edge move with it, so its shape across is kept.
      R[1][I].Translate(delta);
      if (nvp > 5) R[2][I].Translate(delta * 0.5);
      continue;
    }
    const double speed = d1.Magnitude();
    if (!(speed > 1e-9)) raise(kFailed, "the surface to move is degenerate along the edge at " + at(st.p));
    const gp_Vec nd1 = gp_Vec(st.out) * speed;
    R[1][I] = st.p.Translated(nd1 / (p / t1));
    if (order == 1) {
      if (nvp > 4) R[2][I].Translate(delta * 0.5);
      continue;
    }
    // Keep the old second derivative's part in the tangent plane; its normal part gives the target's curvature.
    const gp_Vec nn(st.n);
    gp_Vec c2 = d2 - nn * d2.Dot(nn) + nn * (st.k * speed * speed);
    const gp_Vec q = (c2 * (t1 / (p - 1)) + gp_Vec(R[0][I], R[1][I]) * (p / t1)) * (t2 / p);
    R[2][I] = R[1][I].Translated(q);
  }
  TColStd_Array1OfReal vk(1, bs->NbVKnots());
  TColStd_Array1OfInteger vm(1, bs->NbVKnots());
  bs->VKnots(vk);
  bs->VMultiplicities(vm);
  Handle(Geom_BSplineSurface) s = loft_rows(rows, us, vk, vm, p);
  out.shape = wrap(face_on(s, 0.5, 0.0, seam_normal));
  out.stations = static_cast<uint32_t>(n);
  return out;
}

// ================================================================ fair

FairOut surf_fair(const TopoDS_Shape &face_s, double max_dev, uint8_t keep_rows) {
  Deadline dl;
  const TopoDS_Face face = as_face(face_s, "surface to fair");
  if (!(max_dev > 0)) raise(kInvalid, "the deviation budget must be more than 0 mm");
  double u0, u1, v0, v1;
  BRepTools::UVBounds(face, u0, u1, v0, v1);
  Handle(Geom_Surface) gs = BRep_Tool::Surface(face);
  // A trimmed face keeps its trim: its boundary is rebuilt on the faired
  // surface from the same curves in the parameter plane.
  const bool trimmed = !four_sided(face);
  BRepTopAdaptor_FClass2d inside(face, 1e-9);
  Handle(Geom_Surface) patch = new Geom_RectangularTrimmedSurface(gs, u0, u1, v0, v1);
  Handle(Geom_BSplineSurface) orig = GeomConvert::SurfaceToBSplineSurface(patch);
  if (orig->IsURational() || orig->IsVRational()) {
    GeomConvert_ApproxSurface ap(orig, 1e-6, GeomAbs_C2, GeomAbs_C2, 9, 9, 64, 0);
    if (!ap.HasResult()) raise(kFailed, "the surface could not be approximated as a polynomial spline");
    orig = ap.Surface();
  }
  const int nu = orig->NbUPoles(), nv = orig->NbVPoles();
  const int keep = std::max<int>(1, std::min<int>(keep_rows, 2));
  if (nu < 2 * keep + 1 || nv < 2 * keep + 1)
    raise(kUnsupported, "the surface has too few control points to fair (" + std::to_string(nu) + " x " + std::to_string(nv) +
                            "); it is already as smooth as its definition allows");
  TColgp_Array2OfPnt P0(1, nu, 1, nv);
  orig->Poles(P0);
  // Peak curvature on an inner grid (the border rows stay fixed, so the
  // border does not change).
  auto peak = [&](const Handle(Geom_BSplineSurface) &s) {
    double a0, a1, b0, b1, best = 0;
    s->Bounds(a0, a1, b0, b1);
    const int g = 60;
    for (int i = 0; i <= g; ++i)
      for (int j = 0; j <= g; ++j) {
        const double uu = a0 + (a1 - a0) * (0.01 + 0.98 * i / g), vv = b0 + (b1 - b0) * (0.01 + 0.98 * j / g);
        // Only where the face is (a trimmed face's surface runs on past it).
        if (trimmed && inside.Perform(gp_Pnt2d(uu, vv)) != TopAbs_IN) continue;
        GeomLProp_SLProps pr(s, uu, vv, 2, 1e-9);
        if (!pr.IsCurvatureDefined()) continue;
        best = std::max(best, std::max(std::fabs(pr.MaxCurvature()), std::fabs(pr.MinCurvature())));
      }
    return best;
  };
  FairOut out{};
  out.k_before = peak(orig);
  // Biharmonic (thin-plate) flow on the inner control points: it damps
  // curvature faster than it moves the surface, far more so than a
  // Laplacian (heat) flow, which mostly lowers a bump. The flow stops when
  // the surface would leave the budget: |S'(u,v) - S(u,v)| on a grid at
  // least three samples per span (an upper bound of the distance to the
  // nearest point of the old surface, which is measured and reported).
  TColgp_Array2OfPnt cur = P0, next = P0, L(1, nu, 1, nv), LL(1, nu, 1, nv);
  auto laplace = [&](const TColgp_Array2OfPnt &z, TColgp_Array2OfPnt &out_l) {
    for (int i = 1; i <= nu; ++i)
      for (int j = 1; j <= nv; ++j) {
        if (i == 1 || j == 1 || i == nu || j == nv) {
          out_l(i, j) = gp_Pnt(0, 0, 0);
          continue;
        }
        out_l(i, j) = gp_Pnt(z(i - 1, j).XYZ() + z(i + 1, j).XYZ() + z(i, j - 1).XYZ() + z(i, j + 1).XYZ() - z(i, j).XYZ() * 4);
      }
  };
  Handle(Geom_BSplineSurface) disp = Handle(Geom_BSplineSurface)::DownCast(orig->Copy());
  double ua, ub, va, vb;
  orig->Bounds(ua, ub, va, vb);
  // 160 steps (a multiple of the 40-step check grid) and at least three per span.
  const int gu = std::max(160, 40 * ((3 * nu + 39) / 40)), gv = std::max(160, 40 * ((3 * nv + 39) / 40));
  auto deviation = [&](const TColgp_Array2OfPnt &z) {
    for (int i = 1; i <= nu; ++i)
      for (int j = 1; j <= nv; ++j) disp->SetPole(i, j, gp_Pnt(z(i, j).XYZ() - P0(i, j).XYZ()));
    double d = 0;
    for (int i = 0; i <= gu; ++i)
      for (int j = 0; j <= gv; ++j) d = std::max(d, disp->Value(ua + (ub - ua) * i / gu, va + (vb - va) * j / gv).XYZ().Modulus());
    return d;
  };
  // Poles move only along the surface normal at their Greville point: a
  // tangential slide changes the parametrisation, not the shape, and would
  // eat the budget for nothing.
  auto grev = [](const TColStd_Array1OfReal &flat, int n, int p) {
    std::vector<double> g(static_cast<size_t>(n));
    for (int i = 0; i < n; ++i) {
      double sum = 0;
      for (int k = 1; k <= p; ++k) sum += flat(flat.Lower() + i + k);
      g[static_cast<size_t>(i)] = p > 0 ? sum / p : flat(flat.Lower() + i);
    }
    return g;
  };
  TColStd_Array1OfReal ufl(1, nu + orig->UDegree() + 1), vfl(1, nv + orig->VDegree() + 1);
  orig->UKnotSequence(ufl);
  orig->VKnotSequence(vfl);
  const std::vector<double> gu_ = grev(ufl, nu, orig->UDegree()), gv_ = grev(vfl, nv, orig->VDegree());
  std::vector<gp_Vec> normal(static_cast<size_t>(nu * nv), gp_Vec(0, 0, 0));
  for (int i = 0; i < nu; ++i)
    for (int j = 0; j < nv; ++j) {
      GeomLProp_SLProps pr(orig, gu_[static_cast<size_t>(i)], gv_[static_cast<size_t>(j)], 1, 1e-9);
      if (pr.IsNormalDefined()) normal[static_cast<size_t>(i * nv + j)] = gp_Vec(pr.Normal());
    }
  const double lambda = 0.02;  // stable below 1/32 for the 13-point stencil
  const double budget = max_dev * 0.99;
  TColgp_Array2OfPnt good = P0;
  int it = 0;
  bool done = false;
  for (; it < 20000 && !done; ++it) {
    laplace(cur, L);
    laplace(L, LL);
    double change = 0;
    for (int i = 1 + keep; i <= nu - keep; ++i)
      for (int j = 1 + keep; j <= nv - keep; ++j) {
        const gp_Vec &nn = normal[static_cast<size_t>((i - 1) * nv + (j - 1))];
        const gp_Vec step = gp_Vec(LL(i, j).XYZ()) * -lambda;
        const gp_XYZ np = cur(i, j).XYZ() + (nn * step.Dot(nn)).XYZ();
        change = std::max(change, (np - cur(i, j).XYZ()).Modulus());
        next(i, j) = gp_Pnt(np);
      }
    cur = next;
    const bool still = change < 1e-10;
    if ((it % 16) != 15 && !still) continue;
    dl.check("fairing");
    if (deviation(cur) > budget) {
      // Back off to the point between the last good state and this one that lands on the budget.
      double lo = 0, hi = 1;
      TColgp_Array2OfPnt mix = cur;
      for (int k = 0; k < 24; ++k) {
        const double t = 0.5 * (lo + hi);
        for (int i = 1; i <= nu; ++i)
          for (int j = 1; j <= nv; ++j) mix(i, j) = gp_Pnt(good(i, j).XYZ() * (1 - t) + cur(i, j).XYZ() * t);
        (deviation(mix) > budget ? hi : lo) = t;
      }
      for (int i = 1; i <= nu; ++i)
        for (int j = 1; j <= nv; ++j) cur(i, j) = gp_Pnt(good(i, j).XYZ() * (1 - lo) + cur(i, j).XYZ() * lo);
      done = true;
    } else {
      good = cur;
      done = still;
    }
  }
  out.bound = deviation(cur);
  out.iterations = static_cast<uint32_t>(it);
  Handle(Geom_BSplineSurface) faired = Handle(Geom_BSplineSurface)::DownCast(orig->Copy());
  for (int i = 1; i <= nu; ++i)
    for (int j = 1; j <= nv; ++j) faired->SetPole(i, j, cur(i, j));
  out.k_after = peak(faired);
  // Measured deviation: each sample of the new surface to the nearest point of the old one.
  double a0, a1, b0, b1, sum = 0;
  int count = 0;
  faired->Bounds(a0, a1, b0, b1);
  GeomAPI_ProjectPointOnSurf proj;
  proj.Init(orig, a0, a1, b0, b1, 1e-9);
  const int g = 40;
  for (int i = 0; i <= g; ++i) {
    dl.check("fairing");
    for (int j = 0; j <= g; ++j) {
      const double uu = a0 + (a1 - a0) * i / g, vv = b0 + (b1 - b0) * j / g;
      const gp_Pnt q = faired->Value(uu, vv);
      proj.Perform(q);
      const double d = proj.NbPoints() > 0 ? proj.LowerDistance() : q.Distance(orig->Value(uu, vv));
      out.max_dev = std::max(out.max_dev, d);
      sum += d;
      ++count;
    }
  }
  out.avg_dev = count ? sum / count : 0;
  TopoDS_Face nf;
  if (trimmed) {
    nf = rebuild_on(face, faired);
  } else {
    BRepBuilderAPI_MakeFace mf(faired, a0, a1, b0, b1, 1e-6);
    if (!mf.IsDone()) raise(kFailed, "the faired surface could not be made into a face");
    nf = mf.Face();
    if (face.Orientation() == TopAbs_REVERSED) nf.Reverse();
  }
  out.shape = wrap(nf);
  return out;
}

// ================================================================ untrim, reverse, grid

SharedShape surf_untrim(const TopoDS_Shape &face_s, bool natural) {
  const TopoDS_Face face = as_face(face_s, "face");
  Handle(Geom_Surface) s = BRep_Tool::Surface(face);
  TopoDS_Face out;
  if (natural) {
    double fu0, fu1, fv0, fv1, su0, su1, sv0, sv1;
    BRepTools::UVBounds(face, fu0, fu1, fv0, fv1);
    s->Bounds(su0, su1, sv0, sv1);
    // An unbounded direction (a plane, a cylinder's length) keeps the face's extent.
    auto pick = [](double a, double b) { return Precision::IsInfinite(a) ? b : a; };
    BRepBuilderAPI_MakeFace mf(s, pick(su0, fu0), pick(su1, fu1), pick(sv0, fv0), pick(sv1, fv1), 1e-6);
    if (!mf.IsDone()) raise(kFailed, "the surface's natural bounds could not be made into a face");
    out = mf.Face();
  } else {
    TopoDS_Wire w = BRepTools::OuterWire(face);
    if (w.IsNull()) raise(kFailed, "the face has no outer boundary");
    BRepBuilderAPI_MakeFace mf(s, w, Standard_True);
    if (!mf.IsDone()) raise(kFailed, "the face could not be rebuilt without its holes");
    ShapeFix_Face fix(mf.Face());
    fix.Perform();
    out = fix.Face();
  }
  if (face.Orientation() == TopAbs_REVERSED) out.Reverse();
  return wrap(out);
}

namespace {
// `s` rebuilt with the chosen faces turned over (BRepTools_ReShape keeps a
// replacement's orientation as the original's, so it cannot flip one).
TopoDS_Shape flip_faces(const TopoDS_Shape &s, const TopTools_IndexedMapOfShape &chosen) {
  if (s.ShapeType() == TopAbs_FACE) return chosen.Contains(s) ? s.Reversed() : s;
  TopoDS_Shape out = s.EmptyCopied();
  BRep_Builder b;
  for (TopoDS_Iterator it(s, Standard_False, Standard_False); it.More(); it.Next()) b.Add(out, flip_faces(it.Value(), chosen));
  return out;
}
}  // namespace

SharedShape surf_reverse_faces(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces) {
  require(s, "shape");
  auto fm = map_of(s, TopAbs_FACE);
  TopTools_IndexedMapOfShape chosen;
  for (uint32_t i : faces) chosen.Add(nth(fm, i, "face"));
  return wrap(flip_faces(s, chosen));
}

SharedShape surf_grid(rust::Slice<const P3> points, uint32_t nu, uint32_t nv) {
  if (nu < 2 || nv < 2 || points.size() != static_cast<size_t>(nu) * nv)
    raise(kInvalid, "a grid surface needs nu x nv points (at least 2 x 2)");
  TColgp_Array2OfPnt g(1, static_cast<int>(nu), 1, static_cast<int>(nv));
  for (uint32_t i = 0; i < nu; ++i)
    for (uint32_t j = 0; j < nv; ++j) g(static_cast<int>(i) + 1, static_cast<int>(j) + 1) = pnt(points[i * nv + j]);
  GeomAPI_PointsToBSplineSurface fit(g, 3, 8, GeomAbs_C2, 1e-6);
  if (!fit.IsDone()) raise(kFailed, "no surface fits the grid");
  Handle(Geom_BSplineSurface) s = fit.Surface();
  double a0, a1, b0, b1;
  s->Bounds(a0, a1, b0, b1);
  BRepBuilderAPI_MakeFace mf(s, a0, a1, b0, b1, 1e-6);
  if (!mf.IsDone()) raise(kFailed, "the grid surface could not be made into a face");
  return wrap(mf.Face());
}

}  // namespace gc_occt
