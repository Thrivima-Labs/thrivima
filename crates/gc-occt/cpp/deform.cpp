// Free-form deform (control cage): a face's (u, v) parameterisation and its
// borders, a face refitted through displaced samples with its border pole rows
// held (G0 / G1 / G2 exactly), and a whole-shape warp by a lattice (trivariate
// Bernstein FFD, Sederberg–Parry) or by radial sources.
//
// Both edits go through BRepTools_Modifier: only the geometry changes, the
// topology (and so the face and edge order the Rust side names) is kept, and
// shared edges stay shared, so a closed solid stays closed.
#include "internal.h"

#include <cmath>
#include <unordered_map>
#include <vector>

#include <BOPAlgo_ListOfCheckResult.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Check.hxx>
#include <BRepGProp.hxx>
#include <GProp_GProps.hxx>
#include <BRepBndLib.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRepLib.hxx>
#include <BRepTools.hxx>
#include <BRepTools_Modification.hxx>
#include <BRepTools_Modifier.hxx>
#include <BRep_Tool.hxx>
#include <BSplCLib.hxx>
#include <Bnd_Box.hxx>
#include <Geom2d_Curve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_Curve.hxx>
#include <Geom_Plane.hxx>
#include <GeomProjLib.hxx>
#include <gp_Ax3.hxx>
#include <Geom_Surface.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColgp_Array1OfPnt.hxx>
#include <TColgp_Array2OfPnt.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Iterator.hxx>
#include <TopoDS_Solid.hxx>
#include <math_Gauss.hxx>
#include <math_Matrix.hxx>
#include <math_Vector.hxx>

namespace gc_occt {

namespace {

constexpr double kPi = 3.14159265358979323846;

uint8_t surface_code_of(GeomAbs_SurfaceType t) {
  switch (t) {
  case GeomAbs_Plane: return 0;
  case GeomAbs_Cylinder: return 1;
  case GeomAbs_Cone: return 2;
  case GeomAbs_Sphere: return 3;
  case GeomAbs_Torus: return 4;
  case GeomAbs_BSplineSurface:
  case GeomAbs_BezierSurface: return 5;
  case GeomAbs_SurfaceOfRevolution: return 6;
  case GeomAbs_SurfaceOfExtrusion: return 7;
  case GeomAbs_OffsetSurface: return 8;
  default: return 9;
  }
}

// The modifier keys every sub-shape with its placement accumulated from the
// root (TopoDS_Iterator cumulates locations), and rebuilds with the returned
// geometry pre-divided by it: so geometry here is built in the root's frame,
// and placed sub-shapes (an extrusion's moved profile) need nothing special.
// Only the root's own placement is taken off and put back.
TopoDS_Shape unplaced(const TopoDS_Shape &s) {
  require(s, "shape");
  return s.Located(TopLoc_Location());
}

// ------------------------------------------------------------------ interpolation

// Cubic interpolation at given parameters with not-a-knot ends (n poles for n
// points; degree n - 1 below 4 points), or periodic over uniform samples whose
// last one closes the period (n - 1 poles, uniform knots: a seam with no
// kink). The collocation matrix depends only on the parameters, so it is
// factored once and applied to every row of a grid.
struct Collocation {
  int samples = 0; // data points per row, the closing one included
  int n = 0;       // poles
  int degree = 3;
  bool periodic = false;
  int shift = 0; // periodic: OCCT pole p sits on sample (p - 1 + shift) mod n
  TColStd_Array1OfReal knots;
  TColStd_Array1OfInteger mults;
  std::unique_ptr<math_Gauss> lu;

  Collocation(const std::vector<double> &t, bool want_periodic = false)
      : samples(static_cast<int>(t.size())), n(static_cast<int>(t.size())) {
    if (n < 2) raise(kInvalid, "interpolation needs at least two samples");
    for (int i = 1; i < n; ++i)
      if (!(t[i] > t[i - 1])) raise(kInvalid, "interpolation parameters must increase");
    if (want_periodic && samples >= 9) {
      periodic = true;
      n = samples - 1;
      degree = 3;
      knots.Resize(1, n + 1, Standard_False);
      mults.Resize(1, n + 1, Standard_False);
      for (int k = 0; k <= n; ++k) {
        knots(k + 1) = t[k];
        mults(k + 1) = 1;
      }
      // Uniform cubic B-splines are 1/6, 4/6, 1/6 at their neighbouring knots.
      math_Matrix a(1, n, 1, n, 0.0);
      for (int i = 0; i < n; ++i) {
        a(i + 1, (i + n - 1) % n + 1) += 1.0 / 6;
        a(i + 1, i + 1) += 4.0 / 6;
        a(i + 1, (i + 1) % n + 1) += 1.0 / 6;
      }
      lu = std::make_unique<math_Gauss>(a);
      if (!lu->IsDone()) raise(kFailed, "periodic interpolation matrix is singular");
      // Where OCCT centres its first pole: an impulse tells.
      TColgp_Array1OfPnt imp(1, n);
      for (int k = 1; k <= n; ++k) imp(k) = gp_Pnt(k == 1 ? 1.0 : 0.0, 0, 0);
      Handle(Geom_BSplineCurve) c = new Geom_BSplineCurve(imp, knots, mults, 3, Standard_True);
      for (int k = 0; k < n; ++k)
        if (std::fabs(c->Value(t[k]).X() - 4.0 / 6) < 1e-9) shift = k;
      return;
    }
    degree = std::min(3, n - 1);
    const int inner = n - degree - 1; // interior knots, each simple
    knots.Resize(1, inner + 2, Standard_False);
    mults.Resize(1, inner + 2, Standard_False);
    knots(1) = t.front();
    mults(1) = degree + 1;
    // not-a-knot: no knots at the second and last-but-one samples
    for (int k = 0; k < inner; ++k) {
      knots(k + 2) = t[k + 2];
      mults(k + 2) = 1;
    }
    knots(inner + 2) = t.back();
    mults(inner + 2) = degree + 1;
    const int nflat = n + degree + 1;
    TColStd_Array1OfReal flat(1, nflat);
    BSplCLib::KnotSequence(knots, mults, flat);
    math_Matrix a(1, n, 1, n, 0.0);
    math_Matrix basis(1, 1, 1, degree + 1);
    for (int i = 0; i < n; ++i) {
      int first = 0;
      BSplCLib::EvalBsplineBasis(0, degree + 1, flat, t[i], first, basis);
      for (int k = 1; k <= degree + 1; ++k) {
        int col = first + k - 1;
        if (col >= 1 && col <= n) a(i + 1, col) = basis(1, k);
      }
    }
    lu = std::make_unique<math_Gauss>(a);
    if (!lu->IsDone()) raise(kFailed, "interpolation matrix is singular");
  }

  // Poles through the first n of `pts` (a periodic row's closing point is the first again).
  std::vector<gp_XYZ> solve(const std::vector<gp_XYZ> &pts) const {
    std::vector<gp_XYZ> out(n);
    math_Vector b(1, n), x(1, n);
    for (int c = 1; c <= 3; ++c) {
      for (int i = 0; i < n; ++i) b(i + 1) = pts[i].Coord(c);
      lu->Solve(b, x);
      for (int i = 0; i < n; ++i) out[i].SetCoord(c, x(i + 1));
    }
    return out;
  }

  // The OCCT pole index (0-based) of pole i as solved.
  int slot(int i) const { return periodic ? (i - shift + n) % n : i; }
};

std::vector<double> uniform(double a, double b, int n) {
  std::vector<double> t(n);
  for (int i = 0; i < n; ++i) t[i] = a + (b - a) * i / (n - 1);
  t[n - 1] = b;
  return t;
}

// Poles of the tensor-product interpolant of grid `g` (cu.samples × cv.samples,
// index j * cu.samples + i), as cu.n × cv.n (index j * cu.n + i).
std::vector<gp_XYZ> tensor_poles(const Collocation &cu, const Collocation &cv, const std::vector<gp_XYZ> &g) {
  const int su = cu.samples, nu = cu.n, nv = cv.n;
  std::vector<gp_XYZ> rows(static_cast<size_t>(nu) * cv.samples), out(static_cast<size_t>(nu) * nv);
  std::vector<gp_XYZ> line(su);
  for (int j = 0; j < cv.samples; ++j) {
    for (int i = 0; i < su; ++i) line[i] = g[j * su + i];
    auto p = cu.solve(line);
    for (int i = 0; i < nu; ++i) rows[j * nu + i] = p[i];
  }
  std::vector<gp_XYZ> col(cv.samples);
  for (int i = 0; i < nu; ++i) {
    for (int j = 0; j < cv.samples; ++j) col[j] = rows[j * nu + i];
    auto p = cv.solve(col);
    for (int j = 0; j < nv; ++j) out[j * nu + i] = p[j];
  }
  return out;
}

Handle(Geom_BSplineSurface) make_surface(const Collocation &cu, const Collocation &cv, const std::vector<gp_XYZ> &poles) {
  TColgp_Array2OfPnt p(1, cu.n, 1, cv.n);
  for (int j = 0; j < cv.n; ++j)
    for (int i = 0; i < cu.n; ++i) p(cu.slot(i) + 1, cv.slot(j) + 1) = gp_Pnt(poles[j * cu.n + i]);
  return new Geom_BSplineSurface(p, cu.knots, cv.knots, cu.mults, cv.mults, cu.degree, cv.degree, cu.periodic,
                                 cv.periodic);
}

Handle(Geom_BSplineCurve) make_curve(const Collocation &c, const std::vector<gp_XYZ> &poles) {
  TColgp_Array1OfPnt p(1, c.n);
  for (int i = 0; i < c.n; ++i) p(c.slot(i) + 1) = gp_Pnt(poles[i]);
  return new Geom_BSplineCurve(p, c.knots, c.mults, c.degree, c.periodic);
}

// Outward normal of `f` at (u, v); a degenerate point (an apex) takes the
// normal a little way inside the parameter box.
gp_Dir normal_of(const TopoDS_Face &f, const BRepAdaptor_Surface &sa, double u, double v, double um, double vm) {
  for (int k = 0; k < 4; ++k) {
    double du = (um - u) * 1e-4 * std::pow(10.0, k), dv = (vm - v) * 1e-4 * std::pow(10.0, k);
    BRepLProp_SLProps lp(sa, k == 0 ? u : u + du, k == 0 ? v : v + dv, 1, 1e-9);
    if (lp.IsNormalDefined()) {
      gp_Dir n = lp.Normal();
      if (f.Orientation() == TopAbs_REVERSED) n.Reverse();
      return n;
    }
  }
  return gp_Dir(0, 0, 1);
}

// Normal curvature of a surface across direction `along_u` at (u, v).
double cross_curvature(const Handle(Geom_Surface) &s, double u, double v, bool along_u) {
  gp_Pnt p;
  gp_Vec du, dv, duu, dvv, duv;
  s->D2(u, v, p, du, dv, duu, dvv, duv);
  gp_Vec n = du.Crossed(dv);
  if (n.Magnitude() < 1e-12) return 0.0;
  n.Normalize();
  const gp_Vec &d1 = along_u ? du : dv;
  const gp_Vec &d2 = along_u ? duu : dvv;
  double m = d1.SquareMagnitude();
  return m > 1e-18 ? d2.Dot(n) / m : 0.0;
}

gp_Dir raw_normal(const Handle(Geom_Surface) &s, double u, double v) {
  gp_Pnt p;
  gp_Vec du, dv;
  s->D1(u, v, p, du, dv);
  gp_Vec n = du.Crossed(dv);
  if (n.Magnitude() < 1e-12) return gp_Dir(0, 0, 1);
  return gp_Dir(n);
}

// The history of a modifier run (plus the repair after it, when one was needed).
struct ModHist {
  BRepTools_Modifier *m;
  Handle(ShapeBuild_ReShape) ctx;
  TopTools_ListOfShape modified(const TopoDS_Shape &x) const {
    TopTools_ListOfShape l;
    TopoDS_Shape y = m->ModifiedShape(x);
    if (!ctx.IsNull()) y = ctx->Apply(y);
    if (!y.IsNull()) l.Append(y);
    return l;
  }
};

OpOut finish_mod(const ModHist &h, const TopoDS_Shape &input, const TopoDS_Shape &result) {
  if (result.IsNull()) raise(kFailed, "deform produced an empty result");
  OpOut o{};
  o.shape = wrap(result);
  auto rf = map_of(result, TopAbs_FACE);
  auto re = map_of(result, TopAbs_EDGE);
  const TopAbs_ShapeEnum kinds[2] = {TopAbs_FACE, TopAbs_EDGE};
  for (uint8_t kind = 0; kind < 2; ++kind) {
    const auto &rmap = kind == 0 ? rf : re;
    auto imap = map_of(input, kinds[kind]);
    for (int i = 1; i <= imap.Extent(); ++i) {
      HistoryRecord r{};
      r.input = 0;
      r.kind = kind;
      r.index = static_cast<uint32_t>(i - 1);
      const TopTools_ListOfShape mods = h.modified(imap(i));
      for (TopTools_ListIteratorOfListOfShape it(mods); it.More(); it.Next()) {
        int j = rmap.FindIndex(it.Value());
        if (j > 0) r.modified.push_back(static_cast<uint32_t>(j - 1));
      }
      if (r.modified.empty()) {
        int j = rmap.FindIndex(imap(i));
        if (j > 0) {
          r.unchanged = true;
          r.modified.push_back(static_cast<uint32_t>(j - 1));
        } else {
          r.deleted = true;
        }
      }
      o.history.push_back(std::move(r));
    }
  }
  return o;
}

// Run the modifier, repair tolerances, and insist on a valid result.
TopoDS_Shape run_modifier(BRepTools_Modifier &m, const TopoDS_Shape &s, Handle(ShapeBuild_ReShape) &ctx,
                          const char *what) {
  if (!m.IsDone()) raise(kFailed, std::string(what) + ": the shape could not be rebuilt");
  TopoDS_Shape r = m.ModifiedShape(s);
  BRepLib::UpdateTolerances(r, Standard_True);
  if (BRepCheck_Analyzer(r).IsValid()) return r;
  ShapeFix_Shape fix(r);
  ctx = new ShapeBuild_ReShape();
  fix.SetContext(ctx);
  fix.Perform();
  TopoDS_Shape f = fix.Shape();
  if (!BRepCheck_Analyzer(f).IsValid())
    raise(kFailed, std::string(what) + " produced an invalid shape (the moved surface folds over itself or "
                                       "crosses a neighbour); move the points less, or use more grid points");
  return f;
}

TopoDS_Shape oriented(const TopoDS_Shape &r) {
  TopoDS_Shape out = r;
  for (TopExp_Explorer ex(r, TopAbs_SOLID); ex.More(); ex.Next()) {
    TopoDS_Solid so = TopoDS::Solid(ex.Current());
    BRepLib::OrientClosedSolid(so);
  }
  return out;
}

// ------------------------------------------------------------------ face mode

class SwapFace : public BRepTools_Modification {
public:
  SwapFace(const TopoDS_Face &f, const Handle(Geom_Surface) &s, double tol,
           std::unordered_map<const TopoDS_TShape *, Handle(Geom_Curve)> seams)
      : face_(f), surf_(s), tol_(tol), seams_(std::move(seams)) {}

  Standard_Boolean NewSurface(const TopoDS_Face &F, Handle(Geom_Surface) &S, TopLoc_Location &L, Standard_Real &Tol,
                              Standard_Boolean &RevWires, Standard_Boolean &RevFace) override {
    if (F.TShape() != face_.TShape()) return Standard_False;
    L = TopLoc_Location();
    S = surf_;
    Tol = std::max(BRep_Tool::Tolerance(F), tol_);
    RevWires = Standard_False;
    RevFace = Standard_False;
    return Standard_True;
  }
  Standard_Boolean NewCurve(const TopoDS_Edge &E, Handle(Geom_Curve) &C, TopLoc_Location &L,
                            Standard_Real &Tol) override {
    auto it = seams_.find(E.TShape().get());
    if (it == seams_.end()) return Standard_False;
    C = it->second;
    L = TopLoc_Location();
    Tol = std::max(BRep_Tool::Tolerance(E), tol_);
    return Standard_True;
  }
  Standard_Boolean NewPoint(const TopoDS_Vertex &, gp_Pnt &, Standard_Real &) override { return Standard_False; }
  Standard_Boolean NewCurve2d(const TopoDS_Edge &E, const TopoDS_Face &F, const TopoDS_Edge &, const TopoDS_Face &,
                              Handle(Geom2d_Curve) &C, Standard_Real &Tol) override {
    if (F.TShape() != face_.TShape()) return Standard_False;
    double f, l;
    // The refit keeps the face's (u, v) parameterisation, so its edges' pcurves stand.
    C = BRep_Tool::CurveOnSurface(E, F, f, l);
    if (C.IsNull()) return Standard_False;
    Tol = std::max(BRep_Tool::Tolerance(E), tol_);
    return Standard_True;
  }
  Standard_Boolean NewParameter(const TopoDS_Vertex &, const TopoDS_Edge &, Standard_Real &,
                                Standard_Real &) override {
    return Standard_False;
  }
  GeomAbs_Shape Continuity(const TopoDS_Edge &E, const TopoDS_Face &F1, const TopoDS_Face &F2, const TopoDS_Edge &,
                           const TopoDS_Face &, const TopoDS_Face &) override {
    if (F1.TShape() == face_.TShape() || F2.TShape() == face_.TShape()) return GeomAbs_C0;
    return BRep_Tool::Continuity(E, F1, F2);
  }

private:
  TopoDS_Face face_;
  Handle(Geom_Surface) surf_;
  double tol_;
  std::unordered_map<const TopoDS_TShape *, Handle(Geom_Curve)> seams_;
};

// Which side of the (u, v) box a pcurve runs along: 0 u0, 1 u1, 2 v0, 3 v1, -1 none.
int side_of(const Handle(Geom2d_Curve) &pc, double f, double l, double u0, double u1, double v0, double v1) {
  const double tu = 1e-6 * std::max(1.0, std::fabs(u1 - u0)), tv = 1e-6 * std::max(1.0, std::fabs(v1 - v0));
  bool on[4] = {true, true, true, true};
  for (int k = 0; k <= 4; ++k) {
    gp_Pnt2d p = pc->Value(f + (l - f) * k / 4.0);
    on[0] = on[0] && std::fabs(p.X() - u0) < tu;
    on[1] = on[1] && std::fabs(p.X() - u1) < tu;
    on[2] = on[2] && std::fabs(p.Y() - v0) < tv;
    on[3] = on[3] && std::fabs(p.Y() - v1) < tv;
  }
  for (int k = 0; k < 4; ++k)
    if (on[k]) return k;
  return -1;
}

// ------------------------------------------------------------------ warp

struct FieldEval {
  uint8_t kind;
  gp_XYZ origin, size;
  int nx, ny, nz;
  std::vector<double> moves;
  uint8_t profile;
  // Pinned regions (boxes around faces that must not move: fixtures, mates,
  // keep-outs). Inside a box the field is exactly zero; outside it rises to
  // full strength over `blend` mm (C1 smoothstep of the distance to the box).
  // A face or edge whose own box lies inside a pin box is left untouched, so
  // its geometry is bit-identical, not refitted to within a tolerance.
  std::vector<Bnd_Box> pins;
  double blend = 0;

  double weight(const gp_XYZ &p) const {
    double w = 1;
    for (const Bnd_Box &b : pins) {
      double x0, y0, z0, x1, y1, z1;
      b.Get(x0, y0, z0, x1, y1, z1);
      double dx = std::max({x0 - p.X(), 0.0, p.X() - x1});
      double dy = std::max({y0 - p.Y(), 0.0, p.Y() - y1});
      double dz = std::max({z0 - p.Z(), 0.0, p.Z() - z1});
      double d = std::sqrt(dx * dx + dy * dy + dz * dz);
      if (d <= 0) return 0;
      if (blend > 0 && d < blend) {
        double r = d / blend;
        w = std::min(w, r * r * (3 - 2 * r));
      }
    }
    return w;
  }

  bool pinned(const Bnd_Box &b) const {
    if (b.IsVoid()) return false;
    double x0, y0, z0, x1, y1, z1;
    b.Get(x0, y0, z0, x1, y1, z1);
    for (const Bnd_Box &p : pins) {
      double a0, b0, c0, a1, b1, c1;
      p.Get(a0, b0, c0, a1, b1, c1);
      if (x0 >= a0 && y0 >= b0 && z0 >= c0 && x1 <= a1 && y1 <= b1 && z1 <= c1) return true;
    }
    return false;
  }

  static double bern(int n, int i, double t) {
    double c = 1;
    for (int k = 1; k <= i; ++k) c = c * (n - k + 1) / k;
    return c * std::pow(t, i) * std::pow(1 - t, n - i);
  }

  gp_XYZ at(const gp_XYZ &p) const {
    if (pins.empty()) return raw_at(p);
    double w = weight(p);
    return w == 0 ? gp_XYZ(0, 0, 0) : raw_at(p) * w;
  }

  gp_XYZ raw_at(const gp_XYZ &p) const {
    gp_XYZ d(0, 0, 0);
    if (kind == 0) {
      double s[3];
      for (int c = 0; c < 3; ++c) {
        double sz = size.Coord(c + 1);
        double x = sz > 1e-12 ? (p.Coord(c + 1) - origin.Coord(c + 1)) / sz : 0.0;
        s[c] = std::min(1.0, std::max(0.0, x));
      }
      std::vector<double> bx(nx), by(ny), bz(nz);
      for (int i = 0; i < nx; ++i) bx[i] = bern(nx - 1, i, s[0]);
      for (int j = 0; j < ny; ++j) by[j] = bern(ny - 1, j, s[1]);
      for (int k = 0; k < nz; ++k) bz[k] = bern(nz - 1, k, s[2]);
      for (int i = 0; i < nx; ++i)
        for (int j = 0; j < ny; ++j)
          for (int k = 0; k < nz; ++k) {
            size_t q = (static_cast<size_t>(i) * ny + j) * nz + k;
            double w = bx[i] * by[j] * bz[k];
            if (w == 0) continue;
            d += gp_XYZ(moves[q * 3], moves[q * 3 + 1], moves[q * 3 + 2]) * w;
          }
      return d;
    }
    for (size_t q = 0; q + 6 < moves.size(); q += 7) {
      gp_XYZ c(moves[q], moves[q + 1], moves[q + 2]);
      double rad = moves[q + 6];
      if (!(rad > 0)) continue;
      double r = (p - c).Modulus() / rad;
      if (r >= 1) continue;
      double w = profile == 1 ? 1 - r * r * (3 - 2 * r) : 0.5 * (1 + std::cos(kPi * r));
      d += gp_XYZ(moves[q + 3], moves[q + 4], moves[q + 5]) * w;
    }
    return d;
  }

  // Whether a box can be moved at all (radial sources reach only so far).
  bool touches(const Bnd_Box &b) const {
    if (pinned(b)) return false;
    if (kind == 0 || b.IsVoid()) return true;
    double x0, y0, z0, x1, y1, z1;
    b.Get(x0, y0, z0, x1, y1, z1);
    for (size_t q = 0; q + 6 < moves.size(); q += 7) {
      double dx = std::max({x0 - moves[q], 0.0, moves[q] - x1});
      double dy = std::max({y0 - moves[q + 1], 0.0, moves[q + 1] - y1});
      double dz = std::max({z0 - moves[q + 2], 0.0, moves[q + 2] - z1});
      if (std::sqrt(dx * dx + dy * dy + dz * dz) < moves[q + 6]) return true;
    }
    return false;
  }
};

class Warp : public BRepTools_Modification {
public:
  Warp(const FieldEval &f, double target, double tol) : field_(f), target_(target), tol_(tol) {}

  double max_dev = 0;
  uint32_t faces_changed = 0;
  bool refit_ok = true;

  Standard_Boolean NewSurface(const TopoDS_Face &F, Handle(Geom_Surface) &S, TopLoc_Location &L, Standard_Real &Tol,
                              Standard_Boolean &RevWires, Standard_Boolean &RevFace) override {
    Bnd_Box box;
    BRepBndLib::Add(F, box, Standard_False);
    if (!field_.touches(box)) return Standard_False;
    TopLoc_Location loc;
    Handle(Geom_Surface) raw = BRep_Tool::Surface(F, loc);
    if (raw.IsNull()) return Standard_False;
    const gp_Trsf tw = loc.Transformation(), tr = tw.Inverted();
    double u0, u1, v0, v1;
    BRepTools::UVBounds(F, u0, u1, v0, v1);
    auto moved = [&](double u, double v) {
      gp_XYZ w = raw->Value(u, v).Transformed(tw).XYZ();
      gp_Pnt q(w + field_.at(w));
      return q.Transformed(tr).XYZ();
    };
    // A plane the field leaves flat stays an exact plane (shell and offset
    // treat analytic planes far better than a refitted patch).
    if (Handle(Geom_Plane) pl = Handle(Geom_Plane)::DownCast(raw); !pl.IsNull()) {
      const double um = 0.5 * (u0 + u1), vm = 0.5 * (v0 + v1);
      gp_Vec du(moved(u0, vm), moved(u1, vm)), dv(moved(um, v0), moved(um, v1));
      gp_Vec nv = du.Crossed(dv);
      if (nv.Magnitude() > 1e-12) {
        gp_Dir n(nv);
        if (n.Dot(pl->Position().Direction()) < 0) n.Reverse();
        gp_Pnt c(moved(um, vm));
        double off = 0, size = du.Magnitude() + dv.Magnitude();
        for (int j = 0; j <= 8; ++j)
          for (int i = 0; i <= 8; ++i)
            off = std::max(off, std::fabs(gp_Vec(c, gp_Pnt(moved(u0 + (u1 - u0) * i / 8, v0 + (v1 - v0) * j / 8))).Dot(n)));
        if (off <= 1e-9 * std::max(1.0, size)) {
          gp_Dir x = du.Magnitude() > 1e-12 && !gp_Dir(du).IsParallel(n, 1e-9) ? gp_Dir(du) : pl->Position().XDirection();
          gp_Vec xv(x);
          xv -= gp_Vec(n) * xv.Dot(gp_Vec(n));
          Handle(Geom_Plane) np = new Geom_Plane(gp_Ax3(c, n, gp_Dir(xv)));
          planes_[F.TShape().get()] = {np, loc};
          ++faces_changed;
          S = np;
          L = loc;
          Tol = BRep_Tool::Tolerance(F);
          RevWires = Standard_False;
          RevFace = Standard_False;
          return Standard_True;
        }
      }
    }
    // Refine u and v on their own: a cylinder wall needs many samples round
    // and few along, and every pole costs the operations after this one.
    const bool closed_u = raw->IsUPeriodic() && std::fabs((u1 - u0) - raw->UPeriod()) < 1e-9;
    const bool closed_v = raw->IsVPeriodic() && std::fabs((v1 - v0) - raw->VPeriod()) < 1e-9;
    Handle(Geom_BSplineSurface) best;
    double err = 0;
    int nu = 9, nv = 9;
    for (int round = 0; round < 12; ++round) {
      auto tu = uniform(u0, u1, nu), tv = uniform(v0, v1, nv);
      std::vector<gp_XYZ> g(static_cast<size_t>(nu) * nv);
      for (int j = 0; j < nv; ++j)
        for (int i = 0; i < nu; ++i) g[j * nu + i] = moved(tu[i], tv[j]);
      Collocation cu(tu, closed_u), cv(tv, closed_v);
      best = make_surface(cu, cv, tensor_poles(cu, cv, g));
      double eu = 0, ev = 0, ec = 0;
      for (int j = 0; j < 2 * nv - 1; ++j)
        for (int i = 0; i < 2 * nu - 1; ++i) {
          if (i % 2 == 0 && j % 2 == 0) continue;
          double u = u0 + (u1 - u0) * i / (2.0 * nu - 2), v = v0 + (v1 - v0) * j / (2.0 * nv - 2);
          double e = (best->Value(u, v).XYZ() - moved(u, v)).Modulus();
          (j % 2 == 0 ? eu : i % 2 == 0 ? ev : ec) = std::max(j % 2 == 0 ? eu : i % 2 == 0 ? ev : ec, e);
        }
      err = std::max({eu, ev, ec});
      if (err <= target_) break;
      bool grow_u = (eu > target_ || (ec > target_ && ev <= target_)) && nu < 129;
      bool grow_v = (ev > target_ || (ec > target_ && eu <= target_)) && nv < 129;
      if (!grow_u && !grow_v) {
        grow_u = nu < 129;
        grow_v = nv < 129;
      }
      if (!grow_u && !grow_v) break;
      if (grow_u) nu = 2 * nu - 1;
      if (grow_v) nv = 2 * nv - 1;
    }
    if (err > tol_) refit_ok = false;
    max_dev = std::max(max_dev, err);
    surfs_[F.TShape().get()] = best;
    ++faces_changed;
    S = best;
    L = loc;
    Tol = std::max(BRep_Tool::Tolerance(F), err);
    RevWires = Standard_False;
    RevFace = Standard_False;
    return Standard_True;
  }

  Standard_Boolean NewCurve(const TopoDS_Edge &E, Handle(Geom_Curve) &C, TopLoc_Location &L,
                            Standard_Real &Tol) override {
    if (BRep_Tool::Degenerated(E)) return Standard_False;
    Bnd_Box box;
    BRepBndLib::Add(E, box, Standard_False);
    if (!field_.touches(box)) return Standard_False;
    TopLoc_Location loc;
    double f, l;
    Handle(Geom_Curve) raw = BRep_Tool::Curve(E, loc, f, l);
    if (raw.IsNull()) return Standard_False;
    const gp_Trsf tw = loc.Transformation(), tr = tw.Inverted();
    auto moved = [&](double t) {
      gp_XYZ w = raw->Value(t).Transformed(tw).XYZ();
      gp_Pnt q(w + field_.at(w));
      return q.Transformed(tr).XYZ();
    };
    Handle(Geom_BSplineCurve) best;
    double err = 0;
    // A closed edge (a circle) is refitted periodic, so its ends meet without a kink.
    const bool closed = raw->IsPeriodic() && std::fabs((l - f) - raw->Period()) < 1e-9;
    for (int n : {9, 17, 33, 65, 129}) {
      auto t = uniform(f, l, n);
      std::vector<gp_XYZ> g(n);
      for (int i = 0; i < n; ++i) g[i] = moved(t[i]);
      Collocation c(t, closed);
      best = make_curve(c, c.solve(g));
      err = 0;
      for (int i = 0; i + 1 < n; ++i) {
        double m = 0.5 * (t[i] + t[i + 1]);
        err = std::max(err, (best->Value(m).XYZ() - moved(m)).Modulus());
      }
      if (err <= target_) break;
    }
    if (err > tol_) refit_ok = false;
    max_dev = std::max(max_dev, err);
    C = best;
    L = loc;
    curves_[E.TShape().get()] = best;
    Tol = std::max(BRep_Tool::Tolerance(E), err);
    return Standard_True;
  }

  Standard_Boolean NewPoint(const TopoDS_Vertex &V, gp_Pnt &P, Standard_Real &Tol) override {
    gp_Pnt p = BRep_Tool::Pnt(V);
    gp_XYZ d = field_.at(p.XYZ());
    if (d.Modulus() == 0) return Standard_False;
    P = gp_Pnt(p.XYZ() + d);
    Tol = BRep_Tool::Tolerance(V);
    return Standard_True;
  }

  Standard_Boolean NewCurve2d(const TopoDS_Edge &E, const TopoDS_Face &F, const TopoDS_Edge &, const TopoDS_Face &,
                              Handle(Geom2d_Curve) &C, Standard_Real &Tol) override {
    double f, l;
    auto pit = planes_.find(F.TShape().get());
    if (pit != planes_.end()) {
      // A new plane has its own (u, v): the edge's (new) curve projected onto it.
      TopLoc_Location el;
      double a, b;
      Handle(Geom_Curve) c3 = BRep_Tool::Curve(E, el, a, b);
      auto cit = curves_.find(E.TShape().get());
      if (cit != curves_.end()) c3 = cit->second;
      if (c3.IsNull()) return Standard_False;
      gp_Trsf to_face = pit->second.loc.Transformation().Inverted() * el.Transformation();
      Handle(Geom_Curve) cf = Handle(Geom_Curve)::DownCast(c3->Transformed(to_face));
      C = GeomProjLib::Curve2d(cf, a, b, pit->second.plane);
      if (C.IsNull()) raise(kFailed, "an edge could not be put on its moved flat face");
      Tol = BRep_Tool::Tolerance(E) + 2 * max_dev;
      return Standard_True;
    }
    if (surfs_.find(F.TShape().get()) == surfs_.end()) return Standard_False;
    // Each face is refitted over its own (u, v) box, so the pcurves stand.
    C = BRep_Tool::CurveOnSurface(E, F, f, l);
    if (C.IsNull()) return Standard_False;
    Tol = BRep_Tool::Tolerance(E) + 2 * max_dev;
    return Standard_True;
  }
  Standard_Boolean NewParameter(const TopoDS_Vertex &, const TopoDS_Edge &, Standard_Real &,
                                Standard_Real &) override {
    return Standard_False;
  }
  GeomAbs_Shape Continuity(const TopoDS_Edge &E, const TopoDS_Face &F1, const TopoDS_Face &F2, const TopoDS_Edge &,
                           const TopoDS_Face &, const TopoDS_Face &) override {
    return BRep_Tool::Continuity(E, F1, F2);
  }

private:
  FieldEval field_;
  double target_, tol_;
  std::unordered_map<const TopoDS_TShape *, Handle(Geom_BSplineSurface)> surfs_;
  struct NewPlane {
    Handle(Geom_Plane) plane;
    TopLoc_Location loc;
  };
  std::unordered_map<const TopoDS_TShape *, NewPlane> planes_;
  // New edge curves, in their edge's own frame.
  std::unordered_map<const TopoDS_TShape *, Handle(Geom_Curve)> curves_;
};

} // namespace

// ------------------------------------------------------------------ face_uv

FaceUvOut deform_face_uv(const TopoDS_Shape &orig, uint32_t face, uint32_t ns, uint32_t nt) {
  const TopoDS_Shape s = unplaced(orig);
  if (ns < 2 || nt < 2 || ns > 257 || nt > 257) raise(kInvalid, "sample counts must be 2..257");
  auto faces = map_of(s, TopAbs_FACE);
  const TopoDS_Face f = TopoDS::Face(nth(faces, face, "face"));
  FaceUvOut o{};
  double u0, u1, v0, v1;
  BRepTools::UVBounds(f, u0, u1, v0, v1);
  o.u0 = u0;
  o.u1 = u1;
  o.v0 = v0;
  o.v1 = v1;
  o.ns = ns;
  o.nt = nt;
  BRepAdaptor_Surface sa(f, Standard_False);
  o.surface = surface_code_of(sa.GetType());
  o.rectangular = true;
  for (int k = 0; k < 4; ++k) {
    o.side_neighbor.push_back(-1);
    o.side_crease_deg.push_back(-1.0);
    o.side_neighbor_surface.push_back(255);
  }
  int wires = 0;
  for (TopExp_Explorer w(f, TopAbs_WIRE); w.More(); w.Next()) ++wires;
  if (wires > 1) {
    o.rectangular = false;
    o.reason = "it has " + std::to_string(wires - 1) + " inner loop(s) (a hole or a boss outline)";
  }
  TopTools_IndexedDataMapOfShapeListOfShape anc;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, anc);
  std::vector<double> best_len(4, 0.0);
  for (TopExp_Explorer ex(f, TopAbs_EDGE); ex.More(); ex.Next()) {
    const TopoDS_Edge e = TopoDS::Edge(ex.Current());
    if (BRep_Tool::Degenerated(e)) continue;
    double a, b;
    Handle(Geom2d_Curve) pc = BRep_Tool::CurveOnSurface(e, f, a, b);
    if (pc.IsNull()) continue;
    int side = side_of(pc, a, b, u0, u1, v0, v1);
    if (side < 0) {
      if (o.rectangular) {
        o.rectangular = false;
        o.reason = "its outline does not follow the four sides of its surface patch (a trimmed or cut outline)";
      }
      continue;
    }
    if (BRep_Tool::IsClosed(e, f)) {
      if (side <= 1) o.closed_u = true;
      else o.closed_v = true;
      continue;
    }
    // The neighbour across this edge and the angle between the two faces.
    const TopTools_ListOfShape *l = anc.Seek(e);
    if (l == nullptr) continue;
    TopoDS_Face other;
    for (TopTools_ListIteratorOfListOfShape it(*l); it.More(); it.Next())
      if (!it.Value().IsSame(f)) other = TopoDS::Face(it.Value());
    if (other.IsNull()) continue;
    double len = 0;
    double crease = 0;
    double c0, c1;
    Handle(Geom2d_Curve) pc2 = BRep_Tool::CurveOnSurface(e, other, c0, c1);
    BRepAdaptor_Surface so(other, Standard_False);
    gp_Pnt prev;
    for (int k = 0; k <= 8; ++k) {
      double t = a + (b - a) * k / 8.0;
      gp_Pnt2d uv = pc->Value(t);
      gp_Pnt p = sa.Value(uv.X(), uv.Y());
      if (k > 0) len += p.Distance(prev);
      prev = p;
      if (pc2.IsNull() || k == 0 || k == 8) continue;
      gp_Pnt2d uv2 = pc2->Value(c0 + (c1 - c0) * k / 8.0);
      gp_Dir n1 = normal_of(f, sa, uv.X(), uv.Y(), 0.5 * (u0 + u1), 0.5 * (v0 + v1));
      double ou0, ou1, ov0, ov1;
      BRepTools::UVBounds(other, ou0, ou1, ov0, ov1);
      gp_Dir n2 = normal_of(other, so, uv2.X(), uv2.Y(), 0.5 * (ou0 + ou1), 0.5 * (ov0 + ov1));
      crease = std::max(crease, n1.Angle(n2) * 180.0 / kPi);
    }
    o.side_crease_deg[side] = std::max(o.side_crease_deg[side], crease);
    if (len > best_len[side]) {
      best_len[side] = len;
      o.side_neighbor[side] = faces.FindIndex(other) - 1;
      o.side_neighbor_surface[side] = surface_code_of(so.GetType());
    }
  }
  auto tu = uniform(u0, u1, static_cast<int>(ns)), tv = uniform(v0, v1, static_cast<int>(nt));
  const double um = 0.5 * (u0 + u1), vm = 0.5 * (v0 + v1);
  for (uint32_t j = 0; j < nt; ++j)
    for (uint32_t i = 0; i < ns; ++i) {
      gp_Pnt p = sa.Value(tu[i], tv[j]);
      gp_Dir n = normal_of(f, sa, tu[i], tv[j], um, vm);
      o.points.push_back(p.X());
      o.points.push_back(p.Y());
      o.points.push_back(p.Z());
      o.normals.push_back(n.X());
      o.normals.push_back(n.Y());
      o.normals.push_back(n.Z());
    }
  // The world placement of the root, so callers in world space line up.
  if (!orig.Location().IsIdentity()) {
    gp_Trsf t = orig.Location().Transformation();
    for (size_t k = 0; k + 2 < o.points.size(); k += 3) {
      gp_Pnt p(o.points[k], o.points[k + 1], o.points[k + 2]);
      p.Transform(t);
      gp_Dir n(o.normals[k], o.normals[k + 1], o.normals[k + 2]);
      n.Transform(t);
      o.points[k] = p.X();
      o.points[k + 1] = p.Y();
      o.points[k + 2] = p.Z();
      o.normals[k] = n.X();
      o.normals[k + 1] = n.Y();
      o.normals[k + 2] = n.Z();
    }
  }
  return o;
}

// ------------------------------------------------------------------ deform one face

DeformFaceOut deform_face(const TopoDS_Shape &orig, uint32_t face, uint32_t ns, uint32_t nt,
                          rust::Slice<const double> targets, rust::Slice<const uint8_t> orders, uint32_t cns,
                          uint32_t cnt) {
  const TopoDS_Shape s = unplaced(orig);
  if (ns < 2 || nt < 2 || ns > 257 || nt > 257) raise(kInvalid, "sample counts must be 2..257");
  if (targets.size() != static_cast<size_t>(ns) * nt * 3)
    raise(kInvalid, "targets must hold ns * nt points (" + std::to_string(ns * nt * 3) + " numbers)");
  if (orders.size() != 4) raise(kInvalid, "orders must give the four sides (u0, u1, v0, v1)");
  auto faces = map_of(s, TopAbs_FACE);
  const TopoDS_Face f = TopoDS::Face(nth(faces, face, "face"));
  double u0, u1, v0, v1;
  BRepTools::UVBounds(f, u0, u1, v0, v1);
  TopLoc_Location lw;
  Handle(Geom_Surface) raw = BRep_Tool::Surface(f, lw);
  if (raw.IsNull()) raise(kInvalid, "the face has no surface");
  // World = root placement * face placement; the new surface is built in the root's frame.
  const gp_Trsf root = orig.Location().Transformation();
  const gp_Trsf face_t = lw.Transformation();
  const gp_Trsf to_root = root.Inverted();
  auto tu = uniform(u0, u1, static_cast<int>(ns)), tv = uniform(v0, v1, static_cast<int>(nt));
  std::vector<gp_XYZ> sg(static_cast<size_t>(ns) * nt), tg(static_cast<size_t>(ns) * nt);
  for (uint32_t j = 0; j < nt; ++j)
    for (uint32_t i = 0; i < ns; ++i) {
      size_t q = j * ns + i;
      sg[q] = raw->Value(tu[i], tv[j]).Transformed(face_t).XYZ();
      gp_Pnt t(targets[q * 3], targets[q * 3 + 1], targets[q * 3 + 2]);
      tg[q] = t.Transformed(to_root).XYZ();
    }
  Collocation cu(tu, orders[0] == 255 && orders[1] == 255), cv(tv, orders[2] == 255 && orders[3] == 255);
  auto ps = tensor_poles(cu, cv, sg);
  auto pt = tensor_poles(cu, cv, tg);
  // Hold the pole rows that fix position (G0), tangent (G1) and curvature (G2)
  // at each side: the face then meets its old border exactly that well.
  const int nu = cu.n, nv = cv.n;
  std::vector<gp_XYZ> poles(pt.size());
  for (int j = 0; j < nv; ++j)
    for (int i = 0; i < nu; ++i) {
      size_t q = j * nu + i;
      bool hold = (orders[0] != 255 && i <= orders[0]) || (orders[1] != 255 && nu - 1 - i <= orders[1]) ||
                  (orders[2] != 255 && j <= orders[2]) || (orders[3] != 255 && nv - 1 - j <= orders[3]);
      poles[q] = hold ? ps[q] : pt[q];
    }
  Handle(Geom_BSplineSurface) ns_surf = make_surface(cu, cv, poles);
  Handle(Geom_BSplineSurface) old_fit = make_surface(cu, cv, ps);

  // How far the face's own edges are from the new surface (their tolerance).
  double edge_gap = 0;
  std::unordered_map<const TopoDS_TShape *, Handle(Geom_Curve)> seams;
  for (TopExp_Explorer ex(f, TopAbs_EDGE); ex.More(); ex.Next()) {
    const TopoDS_Edge e = TopoDS::Edge(ex.Current());
    if (BRep_Tool::Degenerated(e)) continue;
    double a, b;
    Handle(Geom2d_Curve) pc = BRep_Tool::CurveOnSurface(e, f, a, b);
    if (pc.IsNull()) continue;
    if (BRep_Tool::IsClosed(e, f)) {
      // A seam runs inside the moved surface: its 3D curve is rebuilt on it.
      if (seams.count(e.TShape().get())) continue;
      auto t = uniform(a, b, 33);
      std::vector<gp_XYZ> g(33);
      for (int k = 0; k < 33; ++k) {
        gp_Pnt2d uv = pc->Value(t[k]);
        g[k] = ns_surf->Value(uv.X(), uv.Y()).XYZ();
      }
      Collocation c(t);
      seams[e.TShape().get()] = make_curve(c, c.solve(g));
      continue;
    }
    TopLoc_Location el;
    double c0, c1;
    Handle(Geom_Curve) c3 = BRep_Tool::Curve(e, el, c0, c1);
    if (c3.IsNull()) continue;
    for (int k = 0; k <= 32; ++k) {
      double t = a + (b - a) * k / 32.0;
      gp_Pnt2d uv = pc->Value(t);
      gp_Pnt p3d = c3->Value(t).Transformed(el.Transformation());
      edge_gap = std::max(edge_gap, p3d.Distance(ns_surf->Value(uv.X(), uv.Y())));
    }
  }
  const double tol = std::max(1e-7, edge_gap * 1.5);
  Handle(SwapFace) mod = new SwapFace(f, ns_surf, tol, seams);
  BRepTools_Modifier m(s, mod);
  Handle(ShapeBuild_ReShape) ctx;
  TopoDS_Shape r = oriented(run_modifier(m, s, ctx, "deform"));
  DeformFaceOut out{};
  out.op = finish_mod(ModHist{&m, ctx}, s, r);
  out.op.shape = wrap(r.Located(orig.Location()));
  out.edge_gap = edge_gap;

  // The new surface on the check grid, in world space.
  if (cns >= 2 && cnt >= 2) {
    auto cu2 = uniform(u0, u1, static_cast<int>(cns)), cv2 = uniform(v0, v1, static_cast<int>(cnt));
    for (uint32_t j = 0; j < cnt; ++j)
      for (uint32_t i = 0; i < cns; ++i) {
        gp_Pnt p = ns_surf->Value(cu2[i], cv2[j]).Transformed(root);
        out.check.push_back(p.X());
        out.check.push_back(p.Y());
        out.check.push_back(p.Z());
      }
  }
  // Per side: the largest angle between the new and the old surface normal,
  // and the largest change of curvature across the side.
  for (int side = 0; side < 4; ++side) {
    if (orders[side] == 255) {
      out.side_gap_deg.push_back(-1.0);
      out.side_curv_gap.push_back(-1.0);
      continue;
    }
    double gap = 0, kgap = 0;
    for (int k = 1; k < 32; ++k) {
      double a = k / 32.0;
      double u = side == 0 ? u0 : side == 1 ? u1 : u0 + (u1 - u0) * a;
      double v = side == 2 ? v0 : side == 3 ? v1 : v0 + (v1 - v0) * a;
      gp_Dir na = raw_normal(ns_surf, u, v), nb = raw_normal(raw, u, v);
      gp_Dir nf = raw_normal(old_fit, u, v);
      // Against the surface the face really had; the interpolation of it is exact on planes.
      gap = std::max(gap, std::min(na.Angle(nb), na.Angle(nf)) * 180.0 / kPi);
      bool along_u = side <= 1;
      kgap = std::max(kgap, std::fabs(cross_curvature(ns_surf, u, v, along_u) - cross_curvature(raw, u, v, along_u)));
    }
    out.side_gap_deg.push_back(gap);
    out.side_curv_gap.push_back(kgap);
  }
  return out;
}

// ------------------------------------------------------------------ warp a shape

WarpOut deform_warp(const TopoDS_Shape &orig, const WarpField &field, double tolerance) {
  const TopoDS_Shape s = unplaced(orig);
  if (!(tolerance > 0)) raise(kInvalid, "refit tolerance must be > 0");
  FieldEval fe{};
  fe.kind = field.kind;
  fe.origin = gp_XYZ(field.origin.x, field.origin.y, field.origin.z);
  fe.size = gp_XYZ(field.size.x, field.size.y, field.size.z);
  fe.nx = static_cast<int>(field.nx);
  fe.ny = static_cast<int>(field.ny);
  fe.nz = static_cast<int>(field.nz);
  fe.profile = field.profile;
  fe.moves.assign(field.moves.begin(), field.moves.end());
  if (!field.pins.empty()) {
    if (!(field.pin_blend >= 0)) raise(kInvalid, "pin blend must be >= 0");
    auto faces = map_of(s, TopAbs_FACE);
    for (uint32_t f : field.pins) {
      Bnd_Box b;
      BRepBndLib::Add(nth(faces, f, "pinned face"), b, Standard_False);
      // A little beyond the face's own box, so its edges' boxes (computed
      // with their own tolerances) fall inside too.
      b.Enlarge(field.pin_margin);
      fe.pins.push_back(b);
    }
    fe.blend = field.pin_blend;
  }
  if (fe.kind == 0) {
    if (fe.nx < 2 || fe.ny < 2 || fe.nz < 2 || fe.nx > 8 || fe.ny > 8 || fe.nz > 8)
      raise(kInvalid, "lattice must be 2..8 points per side");
    if (fe.moves.size() != static_cast<size_t>(fe.nx) * fe.ny * fe.nz * 3)
      raise(kInvalid, "lattice moves must hold nx * ny * nz vectors");
  } else if (fe.kind == 1) {
    if (fe.moves.size() % 7 != 0) raise(kInvalid, "radial sources are 7 numbers each");
  } else {
    raise(kInvalid, "unknown field kind");
  }
  // The root placement: the field is given in world space.
  if (!orig.Location().IsIdentity()) raise(kUnsupported, "a placed part cannot be warped; add a Transform first");
  // Aim well inside the tolerance asked: faces and edges are refitted apart,
  // and the operations after this one (shell, offset, fillet) need them to
  // agree far closer than a user-facing 0.05 mm.
  Handle(Warp) mod = new Warp(fe, std::min(tolerance * 0.25, 1e-4), tolerance);
  BRepTools_Modifier m(s, mod);
  Handle(ShapeBuild_ReShape) ctx;
  TopoDS_Shape r = oriented(run_modifier(m, s, ctx, "deform"));
  WarpOut out{};
  out.op = finish_mod(ModHist{&m, ctx}, s, r);
  out.max_dev = mod->max_dev;
  out.faces_changed = mod->faces_changed;
  out.refit_ok = mod->refit_ok;
  return out;
}

// ------------------------------------------------------------------ solid check

SolidCheckOut deform_solid_check(const TopoDS_Shape &orig, bool self_intersection) {
  SolidCheckOut o{};
  if (orig.IsNull()) return o;
  BRepCheck_Analyzer a(orig);
  o.valid = a.IsValid();
  o.solids = static_cast<uint32_t>(map_of(orig, TopAbs_SOLID).Extent());
  o.shells = static_cast<uint32_t>(map_of(orig, TopAbs_SHELL).Extent());
  TopTools_IndexedDataMapOfShapeListOfShape anc;
  TopExp::MapShapesAndAncestors(orig, TopAbs_EDGE, TopAbs_FACE, anc);
  for (int i = 1; i <= anc.Extent(); ++i) {
    const TopoDS_Edge &e = TopoDS::Edge(anc.FindKey(i));
    if (BRep_Tool::Degenerated(e)) continue;
    // A seam lists its one face twice; a free edge lists one face once.
    if (anc.FindFromIndex(i).Extent() < 2) ++o.free_edges;
  }
  GProp_GProps vp;
  BRepGProp::VolumeProperties(orig, vp);
  o.volume = vp.Mass();
  GProp_GProps sp;
  BRepGProp::SurfaceProperties(orig, sp);
  const double total = sp.Mass();
  for (TopExp_Explorer f(orig, TopAbs_FACE); f.More(); f.Next()) {
    GProp_GProps fp;
    BRepGProp::SurfaceProperties(f.Current(), fp);
    if (fp.Mass() < 1e-6 * total) ++o.collapsed_faces;
  }
  if (self_intersection) {
    // Self-interference only (no small-edge test): a deformation that folds
    // the part makes faces cross, which BRepCheck does not look for.
    // Parallel: the face-pair intersections of refitted B-spline faces
    // cost tens of seconds on one thread.
    BRepAlgoAPI_Check chk;
    chk.SetData(orig, Standard_False, Standard_True);
    chk.SetRunParallel(Standard_True);
    chk.Perform();
    if (!chk.IsValid())
      for (BOPAlgo_ListIteratorOfListOfCheckResult it(chk.Result()); it.More(); it.Next())
        if (it.Value().GetCheckStatus() == BOPAlgo_SelfIntersect) ++o.self_intersections;
  }
  return o;
}

} // namespace gc_occt
