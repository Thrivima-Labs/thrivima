// Feature operations and booleans, each returning the result shape plus the
// face/edge history of every input (the basis of persistent naming).
#include "internal.h"

#include <Standard_Version.hxx>
#include <cmath>
#include <functional>

#include <algorithm>

#include <BRepAdaptor_Curve2d.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Check.hxx>
#include <BOPAlgo_ListOfCheckResult.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRepOffset_Error.hxx>
#include <BRepOffset_MakeOffset.hxx>
#include <BRepTopAdaptor_FClass2d.hxx>
#include <BRep_Tool.hxx>
#include <ChFiDS_ErrorStatus.hxx>
#include <Message_ProgressRange.hxx>
#include <TopExp.hxx>
#include <TopoDS_Vertex.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_GTransform.hxx>
#include <BRepLib.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <TColgp_Array1OfPnt2d.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <gp_Pnt2d.hxx>
#include <BRepOffsetAPI_DraftAngle.hxx>
#include <gp_Pln.hxx>
#include <BRepOffsetAPI_MakePipe.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <GCPnts_UniformAbscissa.hxx>
#include <GeomAPI_Interpolate.hxx>
#include <GeomAPI_ProjectPointOnCurve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <TColgp_HArray1OfPnt.hxx>
#include <TColgp_Array1OfPnt.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepAdaptor_CompCurve.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <TopoDS_Shell.hxx>
#include <gp_Circ.hxx>
#include <BRepTools_History.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <LocOpe_DPrism.hxx>
#include <mutex>
#include <TopExp_Explorer.hxx>
#include <BRepGProp.hxx>
#include <GProp_GProps.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <ShapeExtend_Status.hxx>
#include <ShapeFix_Shape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <gp_GTrsf.hxx>
#include <gp_Trsf.hxx>

#include <sstream>

namespace gc_occt {

namespace {

// Uniform view over the history queries of the different OCCT algorithms.
struct HistorySource {
  std::function<TopTools_ListOfShape(const TopoDS_Shape &)> modified;
  std::function<TopTools_ListOfShape(const TopoDS_Shape &)> generated;
  std::function<bool(const TopoDS_Shape &)> deleted;
};

HistorySource from_make_shape(BRepBuilderAPI_MakeShape &algo) {
  BRepBuilderAPI_MakeShape *a = &algo;
  return HistorySource{
      [a](const TopoDS_Shape &s) { return a->Modified(s); },
      [a](const TopoDS_Shape &s) { return a->Generated(s); },
      [a](const TopoDS_Shape &s) { return static_cast<bool>(a->IsDeleted(s)); },
  };
}

void push_unique(rust::Vec<uint32_t> &v, uint32_t x) {
  for (uint32_t y : v)
    if (y == x) return;
  v.push_back(x);
}

void index_into(const TopTools_ListOfShape &l, TopAbs_ShapeEnum t, const TopTools_IndexedMapOfShape &m,
                rust::Vec<uint32_t> &out) {
  for (TopTools_ListIteratorOfListOfShape it(l); it.More(); it.Next()) {
    const TopoDS_Shape &x = it.Value();
    if (x.IsNull() || x.ShapeType() != t) continue;
    int i = m.FindIndex(x);
    if (i > 0) push_unique(out, static_cast<uint32_t>(i - 1));
  }
}

// For every face and edge of every input, map it into the result's
// face/edge index space. An element missing from the algorithm's
// Modified/IsDeleted answers but present (IsSame) in the result is reported
// as `unchanged` with itself as the single image.
rust::Vec<HistoryRecord> history(const HistorySource *src, const std::vector<TopoDS_Shape> &inputs,
                                 const TopoDS_Shape &result) {
  rust::Vec<HistoryRecord> out;
  auto rf = map_of(result, TopAbs_FACE);
  auto re = map_of(result, TopAbs_EDGE);
  const TopAbs_ShapeEnum kinds[2] = {TopAbs_FACE, TopAbs_EDGE};
  for (size_t k = 0; k < inputs.size(); ++k) {
    for (uint8_t kind = 0; kind < 2; ++kind) {
      const auto &rmap = kind == 0 ? rf : re;
      auto imap = map_of(inputs[k], kinds[kind]);
      for (int i = 1; i <= imap.Extent(); ++i) {
        const TopoDS_Shape &x = imap(i);
        HistoryRecord r{};
        r.input = static_cast<uint32_t>(k);
        r.kind = kind;
        r.index = static_cast<uint32_t>(i - 1);
        if (src != nullptr) {
          r.deleted = src->deleted(x);
          index_into(src->modified(x), kinds[kind], rmap, r.modified);
          TopTools_ListOfShape gen = src->generated(x);
          index_into(gen, TopAbs_FACE, rf, r.generated_faces);
          index_into(gen, TopAbs_EDGE, re, r.generated_edges);
        }
        if (r.modified.empty()) {
          int j = rmap.FindIndex(x);
          if (j > 0) {
            r.unchanged = true;
            r.deleted = false;
            r.modified.push_back(static_cast<uint32_t>(j - 1));
          }
        }
        out.push_back(std::move(r));
      }
    }
  }
  return out;
}

rust::Vec<uint32_t> face_indices(const TopoDS_Shape &part, const TopoDS_Shape &result) {
  rust::Vec<uint32_t> out;
  if (part.IsNull()) return out;
  auto rf = map_of(result, TopAbs_FACE);
  for (TopExp_Explorer ex(part, TopAbs_FACE); ex.More(); ex.Next()) {
    int i = rf.FindIndex(ex.Current());
    if (i > 0) push_unique(out, static_cast<uint32_t>(i - 1));
  }
  return out;
}

OpOut finish(const HistorySource *src, const std::vector<TopoDS_Shape> &inputs, const TopoDS_Shape &result) {
  if (result.IsNull()) raise(kFailed, "operation produced an empty result");
  OpOut o{};
  o.shape = wrap(result);
  o.history = history(src, inputs, result);
  return o;
}

void check_done(BRepBuilderAPI_MakeShape &algo, const char *what) {
  if (!algo.IsDone()) raise(kFailed, std::string(what) + " failed");
}

// An OCCT exception as text: its class and message.
std::string failure_text(const Standard_Failure &e) {
  std::string m = e.DynamicType()->Name();
  const char *s = e.GetMessageString();
  if (s != nullptr && *s != '\0') m += std::string(" (") + s + ")";
  return m;
}

void check_result_valid(const TopoDS_Shape &s, const char *what) {
  BRepCheck_Analyzer a(s);
  if (!a.IsValid()) raise(kFailed, std::string(what) + " produced an invalid shape");
}

TopoDS_Wire as_wire(const TopoDS_Shape &s, const char *what) {
  require(s, what);
  switch (s.ShapeType()) {
  case TopAbs_WIRE: return TopoDS::Wire(s);
  case TopAbs_EDGE: return BRepBuilderAPI_MakeWire(TopoDS::Edge(s)).Wire();
  case TopAbs_FACE: return BRepTools::OuterWire(TopoDS::Face(s));
  default: raise(kInvalid, std::string(what) + " must be a wire, edge or face");
  }
}

// OCCT's offset-based algorithms (thick solids, drafts) enlarge tolerances
// of their *input* in place. Inputs are shared immutable handles on the Rust
// side, so those algorithms run on a deep copy. Copying keeps the topology
// structure, so stable indices (and therefore history records) are identical.
TopoDS_Shape private_copy(const TopoDS_Shape &s) {
  BRepBuilderAPI_Copy c(s, Standard_True, Standard_False);
  if (!c.IsDone()) raise(kFailed, "could not copy the input shape");
  return c.Shape();
}

TopoDS_Shape outward(const TopoDS_Shape &r) {
  if (r.IsNull() || r.ShapeType() != TopAbs_SOLID) return r;
  TopoDS_Solid so = TopoDS::Solid(r);
  BRepLib::OrientClosedSolid(so);
  return so;
}

} // namespace

// ------------------------------------------------------------------ sweeps

OpOut op_extrude(const TopoDS_Shape &s, const P3 &v, bool symmetric) {
  require(s, "profile");
  gp_Vec dv = vec(v);
  if (dv.Magnitude() < 1e-12) raise(kInvalid, "extrude vector must be non-zero");
  // Sweeps share the profile's edges with the result and attach new pcurves
  // to them, so they get a private copy too. Moving by a location keeps the
  // topology (and indices) intact.
  TopoDS_Shape base = private_copy(s);
  if (symmetric) {
    gp_Trsf t;
    t.SetTranslation(dv * -0.5);
    base = base.Moved(TopLoc_Location(t));
  }
  BRepPrimAPI_MakePrism mp(base, dv, Standard_False, Standard_True);
  check_done(mp, "extrude");
  auto src = from_make_shape(mp);
  OpOut o = finish(&src, {base}, mp.Shape());
  o.first = face_indices(mp.FirstShape(), mp.Shape());
  o.last = face_indices(mp.LastShape(), mp.Shape());
  return o;
}

OpOut op_extrude_draft(const TopoDS_Shape &s, double height, double angle) {
  require(s, "profile");
  if (s.ShapeType() != TopAbs_FACE) raise(kInvalid, "draft extrude needs a single face");
  if (!(std::fabs(height) > 1e-9)) raise(kInvalid, "draft extrude height must be non-zero");
  if (!(std::fabs(angle) < M_PI / 2)) raise(kInvalid, "draft angle must be within (-90°, 90°)");
  // LocOpe_DPrism measures the height along the drafted faces; callers give
  // the distance along the face normal.
  const TopoDS_Shape in = private_copy(s);
  LocOpe_DPrism dp(TopoDS::Face(in), height / std::cos(angle), angle);
  if (!dp.IsDone()) raise(kFailed, "draft extrude failed");
  LocOpe_DPrism *p = &dp;
  HistorySource src{
      [](const TopoDS_Shape &) { return TopTools_ListOfShape(); },
      [p](const TopoDS_Shape &x) { return p->Shapes(x); },
      [](const TopoDS_Shape &) { return false; },
  };
  OpOut o = finish(&src, {in}, dp.Shape());
  check_result_valid(dp.Shape(), "draft extrude");
  o.first = face_indices(dp.FirstShape(), dp.Shape());
  o.last = face_indices(dp.LastShape(), dp.Shape());
  return o;
}

OpOut op_revolve(const TopoDS_Shape &s, const P3 &origin, const P3 &d, double angle) {
  require(s, "profile");
  gp_Ax1 ax(pnt(origin), dir(d, "revolve axis"));
  if (!(std::fabs(angle) > 1e-12)) raise(kInvalid, "revolve angle must be non-zero");
  if (angle < 0) {
    ax.Reverse();
    angle = -angle;
  }
  const TopoDS_Shape in = private_copy(s);
  std::unique_ptr<BRepPrimAPI_MakeRevol> mr;
  if (angle >= 2 * M_PI - 1e-12)
    mr = std::make_unique<BRepPrimAPI_MakeRevol>(in, ax, Standard_False);
  else
    mr = std::make_unique<BRepPrimAPI_MakeRevol>(in, ax, angle, Standard_False);
  check_done(*mr, "revolve");
  auto src = from_make_shape(*mr);
  OpOut o = finish(&src, {in}, mr->Shape());
  o.first = face_indices(mr->FirstShape(), mr->Shape());
  o.last = face_indices(mr->LastShape(), mr->Shape());
  return o;
}

OpOut op_sweep(const TopoDS_Shape &profile, const TopoDS_Shape &path, uint8_t mode) {
  require(profile, "profile");
  require(path, "sweep path");
  const TopoDS_Shape prof = private_copy(profile);
  TopoDS_Wire spine = as_wire(private_copy(path), "sweep path");
  GeomFill_Trihedron tri = GeomFill_IsCorrectedFrenet;
  switch (mode) {
  case 0: tri = GeomFill_IsCorrectedFrenet; break;
  case 1: tri = GeomFill_IsFrenet; break;
  case 2: tri = GeomFill_IsFixed; break;
  case 3: tri = GeomFill_IsDiscreteTrihedron; break;
  default: raise(kInvalid, "unknown sweep mode");
  }
  BRepOffsetAPI_MakePipe mp(spine, prof, tri, Standard_False);
  mp.Build();
  check_done(mp, "sweep");
  auto src = from_make_shape(mp);
  OpOut o = finish(&src, {prof, spine}, mp.Shape());
  o.first = face_indices(mp.FirstShape(), mp.Shape());
  o.last = face_indices(mp.LastShape(), mp.Shape());
  return o;
}

OpOut op_loft(const ShapeList &sections, bool solid, bool ruled) {
  if (sections.items.size() < 2) raise(kInvalid, "loft needs at least two sections");
  BRepOffsetAPI_ThruSections ts(solid, ruled, 1e-6);
  std::vector<TopoDS_Shape> inputs;
  for (const auto &orig : sections.items) {
    require(orig, "loft section");
    const TopoDS_Shape s = private_copy(orig);
    if (s.ShapeType() == TopAbs_VERTEX) {
      ts.AddVertex(TopoDS::Vertex(s));
      inputs.push_back(s);
    } else {
      TopoDS_Wire w = as_wire(s, "loft section");
      ts.AddWire(w);
      inputs.push_back(w);
    }
  }
  ts.Build();
  check_done(ts, "loft");
  auto src = from_make_shape(ts);
  OpOut o = finish(&src, inputs, ts.Shape());
  o.first = face_indices(ts.FirstShape(), ts.Shape());
  o.last = face_indices(ts.LastShape(), ts.Shape());
  return o;
}

// Several sections along one spine: each section is placed at the point of the spine
// nearest to it (BRepFill_SectionPlacement) and the skin blends from one to the next.
OpOut op_loft_path(const ShapeList &sections, const TopoDS_Shape &path, bool solid) {
  if (sections.items.size() < 2) raise(kInvalid, "a loft along a path needs at least two sections");
  require(path, "loft path");
  TopoDS_Wire spine = as_wire(private_copy(path), "loft path");
  BRepOffsetAPI_MakePipeShell ps(spine);
  ps.SetMode(Standard_False); // corrected Frenet
  ps.SetTransitionMode(BRepBuilderAPI_RoundCorner);
  std::vector<TopoDS_Shape> inputs;
  for (const auto &orig : sections.items) {
    require(orig, "loft section");
    TopoDS_Wire w = as_wire(private_copy(orig), "loft section");
    ps.Add(w, Standard_False, Standard_False);
    inputs.push_back(w);
  }
  inputs.push_back(spine);
  if (!ps.IsReady()) raise(kInvalid, "the loft sections could not be placed on the path");
  ps.Build();
  if (!ps.IsDone())
    raise(kFailed, "the loft could not follow the path: put each profile across the path, in order along it");
  if (solid && !ps.MakeSolid()) raise(kFailed, "the loft along the path could not be closed into a solid");
  auto src = from_make_shape(ps);
  TopoDS_Shape result = outward(ps.Shape());
  OpOut o = finish(&src, inputs, result);
  o.first = face_indices(ps.FirstShape(), result);
  o.last = face_indices(ps.LastShape(), result);
  check_result_valid(result, "loft along a path");
  return o;
}

namespace {

// Tangent directions at either end of a wire edge, oriented along the wire.
gp_Vec edge_tangent(const TopoDS_Edge &e, bool at_end) {
  BRepAdaptor_Curve c(e);
  const bool fwd = e.Orientation() != TopAbs_REVERSED;
  const double u = (at_end == fwd) ? c.LastParameter() : c.FirstParameter();
  gp_Pnt p;
  gp_Vec d;
  c.D1(u, p, d);
  return fwd ? d : -d;
}

// A closed section that is smooth everywhere but where a closed sketch
// spline starts and ends (an interpolating spline is clamped, so its two
// ends seldom share a tangent) becomes one periodic curve through points
// spaced along it, the few around that kink left out so the new curve
// closes smoothly there. Sections with corners elsewhere keep their
// corners (they are meant), and are returned as they are. `dev` gets the
// largest distance from the old section to the new one.
TopoDS_Wire smooth_closure(const TopoDS_Wire &w, double &dev) {
  dev = 0;
  if (!BRep_Tool::IsClosed(w)) return w;
  std::vector<TopoDS_Edge> edges;
  for (BRepTools_WireExplorer ex(w); ex.More(); ex.Next()) edges.push_back(ex.Current());
  if (edges.empty()) return w;
  int kinks = 0, kink_at = -1;
  for (size_t i = 0; i < edges.size(); ++i) {
    const gp_Vec a = edge_tangent(edges[i], true), b = edge_tangent(edges[(i + 1) % edges.size()], false);
    const double ang = a.Magnitude() < 1e-12 || b.Magnitude() < 1e-12 ? M_PI : a.Angle(b);
    if (ang > 0.5 * M_PI / 180) ++kinks, kink_at = static_cast<int>(i);
  }
  if (kinks > 1) return w;
  BRepAdaptor_CompCurve cc(w);
  const double len = GCPnts_AbscissaPoint::Length(cc);
  if (!(len > 1e-9)) return w;
  // Points every len/N along the wire, from its kink (where a sketch spline
  // closes; the same place on every section of a loft, so the seams line
  // up), else from where the wire starts.
  double t0 = cc.FirstParameter();
  if (kink_at >= 0 && kink_at + 1 < static_cast<int>(edges.size())) {
    for (int i = 0; i <= kink_at; ++i) {
      BRepAdaptor_Curve c(edges[i]);
      t0 += c.LastParameter() - c.FirstParameter();
    }
  }
  const double s0 = GCPnts_AbscissaPoint::Length(cc, cc.FirstParameter(), t0);
  const int N = 240;
  std::vector<gp_Pnt> pts;
  for (int i = 0; i < N; ++i) {
    const double s = std::fmod(s0 + len * i / N, len);
    GCPnts_AbscissaPoint ap(cc, s, cc.FirstParameter());
    if (!ap.IsDone()) return w;
    pts.push_back(cc.Value(ap.Parameter()));
  }
  // A periodic uniform cubic with M poles fitted to them by least squares,
  // its poles' second differences penalised (weight lam): a cubic cannot
  // follow the kink, so the fit rounds it, and the penalty spreads the
  // rounding until the curve moves `tol` at most.
  const int M = std::clamp(static_cast<int>(len / 3.0), 24, 72);
  auto basis = [](double t, double b[4]) {
    const double s = 1 - t;
    b[0] = s * s * s / 6;
    b[1] = (3 * t * t * t - 6 * t * t + 4) / 6;
    b[2] = (-3 * t * t * t + 3 * t * t + 3 * t + 1) / 6;
    b[3] = t * t * t / 6;
  };
  auto fit = [&](double lam, std::vector<gp_XYZ> &Q) -> bool {
    std::vector<double> A(static_cast<size_t>(M) * M, 0.0);
    std::vector<gp_XYZ> rhs(M, gp_XYZ(0, 0, 0));
    for (int i = 0; i < N; ++i) {
      const double x = static_cast<double>(i) * M / N;
      const int k = static_cast<int>(std::floor(x));
      double b[4];
      basis(x - k, b);
      for (int r = 0; r < 4; ++r) {
        const int jr = ((k + r - 1) % M + M) % M;
        rhs[jr] += pts[i].XYZ() * b[r];
        for (int c = 0; c < 4; ++c) A[jr * M + ((k + c - 1) % M + M) % M] += b[r] * b[c];
      }
    }
    // Second differences: [1 -2 1] around the ring; DᵀD is [1 -4 6 -4 1].
    const double w5[5] = {1, -4, 6, -4, 1};
    for (int j = 0; j < M; ++j)
      for (int d = -2; d <= 2; ++d) A[j * M + ((j + d) % M + M) % M] += lam * w5[d + 2];
    // Gaussian elimination (M is small).
    Q = rhs;
    for (int c = 0; c < M; ++c) {
      int piv = c;
      for (int r = c + 1; r < M; ++r)
        if (std::fabs(A[r * M + c]) > std::fabs(A[piv * M + c])) piv = r;
      if (std::fabs(A[piv * M + c]) < 1e-14) return false;
      if (piv != c) {
        for (int k = 0; k < M; ++k) std::swap(A[c * M + k], A[piv * M + k]);
        std::swap(Q[c], Q[piv]);
      }
      for (int r = c + 1; r < M; ++r) {
        const double f = A[r * M + c] / A[c * M + c];
        if (f == 0) continue;
        for (int k = c; k < M; ++k) A[r * M + k] -= f * A[c * M + k];
        Q[r] -= Q[c] * f;
      }
    }
    for (int c = M - 1; c >= 0; --c) {
      gp_XYZ v = Q[c];
      for (int k = c + 1; k < M; ++k) v -= Q[k] * A[c * M + k];
      Q[c] = v / A[c * M + c];
    }
    return true;
  };
  auto deviation = [&](const std::vector<gp_XYZ> &Q) {
    double d = 0;
    for (int i = 0; i < N; ++i) {
      const double x = static_cast<double>(i) * M / N;
      const int k = static_cast<int>(std::floor(x));
      double b[4];
      basis(x - k, b);
      gp_XYZ p(0, 0, 0);
      for (int r = 0; r < 4; ++r) p += Q[((k + r - 1) % M + M) % M] * b[r];
      d = std::max(d, p.Modulus() >= 0 ? (p - pts[i].XYZ()).Modulus() : 0);
    }
    return d;
  };
  // Curvature of a closed polyline at sample i (circle through it and its
  // neighbours two apart).
  auto kat = [&](const std::vector<gp_XYZ> &P, int i) {
    const int n = static_cast<int>(P.size());
    const gp_XYZ a = P[(i - 2 + n) % n], b = P[i], c = P[(i + 2) % n];
    const double ab = (b - a).Modulus(), bc = (c - b).Modulus(), ca = (a - c).Modulus();
    const double area2 = (b - a).Crossed(c - a).Modulus();
    return ab * bc * ca > 1e-30 ? 2 * area2 / (ab * bc * ca) : 0.0;
  };
  auto eval = [&](const std::vector<gp_XYZ> &Q) {
    std::vector<gp_XYZ> P(N);
    for (int i = 0; i < N; ++i) {
      const double x = static_cast<double>(i) * M / N;
      const int k = static_cast<int>(std::floor(x));
      double b[4];
      basis(x - k, b);
      gp_XYZ p(0, 0, 0);
      for (int r = 0; r < 4; ++r) p += Q[((k + r - 1) % M + M) % M] * b[r];
      P[i] = p;
    }
    return P;
  };
  // The section's own tightest bend away from the kink (samples 0 and N-1
  // sit either side of it): the rounding should be no tighter.
  std::vector<gp_XYZ> orig(N);
  for (int i = 0; i < N; ++i) orig[i] = pts[i].XYZ();
  const int zone = N / 12;
  double k_rest = 0;
  for (int i = zone; i < N - zone; ++i) k_rest = std::max(k_rest, kat(orig, i));
  auto k_zone = [&](const std::vector<gp_XYZ> &Q) {
    const auto P = eval(Q);
    double k = 0;
    for (int i = -zone; i < zone; ++i) k = std::max(k, kat(P, (i + N) % N));
    return k;
  };
  const double dev_max = 0.01 * len;
  std::vector<gp_XYZ> best, Q;
  if (!fit(1e-9, best)) return w;
  // The weakest penalty whose rounding is no tighter than the rest of the
  // section, and the strongest that keeps within dev_max if that is not enough.
  double lo = -9, hi = 4;
  bool met = false;
  for (int it = 0; it < 26; ++it) {
    const double mid = (lo + hi) / 2;
    if (!fit(std::pow(10.0, mid), Q)) {
      hi = mid;
      continue;
    }
    if (deviation(Q) > dev_max) {
      hi = mid;
    } else if (k_zone(Q) <= 1.02 * k_rest) {
      best = Q;
      met = true;
      hi = mid;
    } else {
      if (!met) best = Q;
      lo = mid;
    }
  }
  TColgp_Array1OfPnt poles(1, M);
  for (int j = 0; j < M; ++j) poles.SetValue(j + 1, gp_Pnt(best[j]));
  TColStd_Array1OfReal knots(1, M + 1);
  TColStd_Array1OfInteger mults(1, M + 1);
  for (int j = 0; j <= M; ++j) knots.SetValue(j + 1, j), mults.SetValue(j + 1, 1);
  Handle(Geom_BSplineCurve) curve = new Geom_BSplineCurve(poles, knots, mults, 3, Standard_True);
  // A plain closed curve (smooth where it closes) lofts as one face with one seam.
  curve->SetNotPeriodic();
  BRepBuilderAPI_MakeEdge me(curve);
  if (!me.IsDone()) return w;
  BRepBuilderAPI_MakeWire mw(me.Edge());
  if (!mw.IsDone()) return w;
  for (int i = 0; i < 200; ++i) {
    GeomAPI_ProjectPointOnCurve pr(cc.Value(cc.FirstParameter() + (cc.LastParameter() - cc.FirstParameter()) * i / 200), curve);
    if (pr.NbPoints() > 0) dev = std::max(dev, pr.LowerDistance());
  }
  return mw.Wire();
}

} // namespace

// A loft whose joints at the inner sections are each G0, G1 or G2
// (`joints`, one per inner section: 0, 1, 2). Sections between G0 joints
// are lofted together, as one surface with the continuity the joints ask
// (C2, or C1 where any asks only G1), and the pieces are joined at the G0
// sections, where they may crease. With smoothing, closed sections whose
// one kink is a sketch spline's closure are refitted (smooth_closure).
// `note` says what was refitted and by how much.
OpOut op_loft_cont(const ShapeList &sections, bool solid, rust::Slice<const uint8_t> joints, bool smooth) {
  const size_t n = sections.items.size();
  if (n < 2) raise(kInvalid, "loft needs at least two sections");
  if (joints.size() + 2 != n) raise(kInvalid, "loft needs one continuity per inner section");
  std::vector<TopoDS_Shape> secs, inputs;
  int refit = 0;
  double worst = 0;
  for (const auto &orig : sections.items) {
    require(orig, "loft section");
    const TopoDS_Shape s = private_copy(orig);
    if (s.ShapeType() == TopAbs_VERTEX) {
      secs.push_back(s);
      inputs.push_back(s);
      continue;
    }
    TopoDS_Wire w = as_wire(s, "loft section");
    inputs.push_back(w);
    if (smooth) {
      double dev = 0;
      TopoDS_Wire w2 = smooth_closure(w, dev);
      if (!w2.IsSame(w)) {
        ++refit;
        worst = std::max(worst, dev);
      }
      w = w2;
    }
    secs.push_back(w);
  }
  // Groups of sections between G0 joints.
  std::vector<std::pair<size_t, size_t>> groups;
  size_t from = 0;
  for (size_t j = 0; j < joints.size(); ++j)
    if (joints[j] == 0) groups.push_back({from, j + 1}), from = j + 1;
  groups.push_back({from, n - 1});
  std::vector<TopoDS_Shape> pieces;
  std::unique_ptr<BRepOffsetAPI_ThruSections> last;
  rust::Vec<uint32_t> first_faces, last_faces;
  TopoDS_Shape first_cap, last_cap;
  for (size_t g = 0; g < groups.size(); ++g) {
    auto [a, b] = groups[g];
    bool c1 = false;
    for (size_t k = a + 1; k < b; ++k) c1 = c1 || joints[k - 1] == 1;
    auto ts = std::make_unique<BRepOffsetAPI_ThruSections>(solid, Standard_False, 1e-6);
    ts->SetContinuity(c1 ? GeomAbs_C1 : GeomAbs_C2);
    // Single-edge closed sections, all starting where they close: lofted as
    // they are. OCCT's compatibility pass would cut each at a new origin and
    // leave a kinked seam between the halves.
    bool single = true;
    for (size_t k = a; k <= b; ++k) {
      int ne = 0;
      for (TopExp_Explorer ex(secs[k], TopAbs_EDGE); ex.More(); ex.Next()) ++ne;
      single = single && secs[k].ShapeType() == TopAbs_WIRE && ne == 1 && BRep_Tool::IsClosed(secs[k]);
    }
    if (single) ts->CheckCompatibility(Standard_False);
    for (size_t k = a; k <= b; ++k) {
      if (secs[k].ShapeType() == TopAbs_VERTEX) ts->AddVertex(TopoDS::Vertex(secs[k]));
      else ts->AddWire(TopoDS::Wire(secs[k]));
    }
    ts->Build();
    check_done(*ts, "loft");
    pieces.push_back(ts->Shape());
    if (g == 0) first_cap = ts->FirstShape();
    if (g + 1 == groups.size()) last_cap = ts->LastShape();
    last = std::move(ts);
  }
  TopoDS_Shape result;
  if (pieces.size() == 1) {
    result = pieces[0];
    auto src = from_make_shape(*last);
    std::vector<TopoDS_Shape> used(secs.begin(), secs.end());
    OpOut o = finish(&src, used, result);
    o.first = face_indices(first_cap, result);
    o.last = face_indices(last_cap, result);
    if (refit) o.note = std::to_string(refit) + " closed section" + (refit > 1 ? "s" : "") +
                        " refitted to close smoothly (largest change " + std::to_string(worst) + " mm)";
    return o;
  }
  if (solid) {
    BRepAlgoAPI_Fuse fu;
    TopTools_ListOfShape args, tools;
    args.Append(pieces[0]);
    for (size_t i = 1; i < pieces.size(); ++i) tools.Append(pieces[i]);
    fu.SetArguments(args);
    fu.SetTools(tools);
    fu.Build();
    if (!fu.IsDone()) raise(kFailed, "loft: the pieces between G0 sections could not be joined");
    ShapeUpgrade_UnifySameDomain un(fu.Shape(), Standard_False, Standard_True, Standard_False);
    un.Build();
    result = un.Shape();
  } else {
    BRepBuilderAPI_Sewing sw(1e-6);
    for (const auto &p : pieces) sw.Add(p);
    sw.Perform();
    result = sw.SewedShape();
  }
  OpOut o = finish(nullptr, {}, result);
  o.first = face_indices(first_cap, result);
  o.last = face_indices(last_cap, result);
  if (refit) o.note = std::to_string(refit) + " closed section" + (refit > 1 ? "s" : "") +
                      " refitted to close smoothly (largest change " + std::to_string(worst) + " mm)";
  return o;
}

// ------------------------------------------------------------------ local ops

// Volume of a shape (0 when it has none to measure).
static double volume_of(const TopoDS_Shape &s) {
  GProp_GProps g;
  BRepGProp::VolumeProperties(s, g);
  return std::fabs(g.Mass());
}

// A fillet or chamfer whose blend meets a periodic face's seam (a rod through a
// wall: the cylinder's seam crosses the junction circle) can come back with
// gaps BRepCheck rejects although the geometry is right. ShapeFix closes them.
// The repair is kept only when it is valid, still one solid, and keeps the
// volume (within 1 %), so a "fix" that drops faces never passes; the history
// is carried through ShapeFix's record of what it replaced, so names survive.
// Returns false (and leaves `out` alone) when there is nothing better.
static bool repaired(BRepBuilderAPI_MakeShape &algo, const TopoDS_Shape &input, OpOut &out) {
  const TopoDS_Shape raw = algo.Shape();
  Handle(ShapeFix_Shape) sf = new ShapeFix_Shape(raw);
  Handle(ShapeBuild_ReShape) ctx = new ShapeBuild_ReShape();
  sf->SetContext(ctx);
  sf->Perform();
  const TopoDS_Shape fixed = sf->Shape();
  if (fixed.IsNull() || !BRepCheck_Analyzer(fixed).IsValid()) return false;
  int solids = 0;
  for (TopExp_Explorer ex(fixed, TopAbs_SOLID); ex.More(); ex.Next()) ++solids;
  int before = 0;
  for (TopExp_Explorer ex(raw, TopAbs_SOLID); ex.More(); ex.Next()) ++before;
  if (solids != before || solids == 0) return false;
  const double v0 = volume_of(raw), v1 = volume_of(fixed);
  if (!(v0 > 0) || std::fabs(v1 - v0) > 0.01 * v0) return false;
  BRepBuilderAPI_MakeShape *a = &algo;
  // A shape after the fillet, as it is after the repair: itself, its pieces, or nothing.
  auto through = [ctx](const TopTools_ListOfShape &l) {
    TopTools_ListOfShape o;
    for (TopTools_ListIteratorOfListOfShape it(l); it.More(); it.Next()) {
      const TopoDS_Shape &y = it.Value();
      const TopoDS_Shape v = ctx->Value(y);
      if (v.IsNull()) continue;
      if (v.IsSame(y)) {
        o.Append(y);
        continue;
      }
      for (TopExp_Explorer ex(v, y.ShapeType()); ex.More(); ex.Next()) o.Append(ex.Current());
    }
    return o;
  };
  HistorySource src{
      [a, ctx, through](const TopoDS_Shape &x) {
        TopTools_ListOfShape m = a->Modified(x);
        // Untouched by the fillet and by the repair: history() finds it as itself (unchanged).
        if (m.IsEmpty() && ctx->Value(x).IsSame(x)) return m;
        if (m.IsEmpty() && !a->IsDeleted(x)) m.Append(x);
        return through(m);
      },
      [a, through](const TopoDS_Shape &x) { return through(a->Generated(x)); },
      [a, ctx](const TopoDS_Shape &x) { return static_cast<bool>(a->IsDeleted(x)) || ctx->Value(x).IsNull(); },
  };
  out = finish(&src, {input}, fixed);
  return true;
}

// OCCT's fillet and chamfer builder (ChFi3d) is not reentrant: two worker
// threads blending different shapes at once read each other's curve caches
// and the process dies in BSplCLib_Cache::D0 or Geom_BSplineCurve::IsRational
// (seen in production while an assembly loaded several filleted parts). One
// blend at a time, process-wide; every other operation still runs in parallel.
static std::mutex &blend_mutex() {
  static std::mutex m;
  return m;
}

OpOut op_fillet(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges, double radius) {
  std::lock_guard<std::mutex> blend(blend_mutex());
  require(s, "shape");
  if (!(radius > 1e-9)) raise(kInvalid, "fillet radius must be > 0");
  if (edges.empty()) raise(kInvalid, "fillet needs at least one edge");
  auto emap = map_of(s, TopAbs_EDGE);
  BRepFilletAPI_MakeFillet mf(s);
  for (uint32_t e : edges) mf.Add(radius, TopoDS::Edge(nth(emap, e, "edge")));
  mf.Build();
  if (!mf.IsDone()) raise(kFailed, "fillet failed (radius too large for the adjacent faces?)");
  if (!BRepCheck_Analyzer(mf.Shape()).IsValid()) {
    // ShapeFix updates the sub-shapes the result shares with its input:
    // build again on a copy (same edge order) and repair that.
    const TopoDS_Shape in = private_copy(s);
    auto cmap = map_of(in, TopAbs_EDGE);
    BRepFilletAPI_MakeFillet again(in);
    for (uint32_t e : edges) again.Add(radius, TopoDS::Edge(nth(cmap, e, "edge")));
    again.Build();
    OpOut fixed{};
    if (again.IsDone() && repaired(again, in, fixed)) return fixed;
    raise(kFailed, "fillet produced an invalid shape");
  }
  auto src = from_make_shape(mf);
  return finish(&src, {s}, mf.Shape());
}

// Why a fillet failed, as far as OCCT knows: the contours (tangent chains of
// edges) it could not blend and their status, the vertices where blends could
// not be joined, or the exception it raised. Never throws for a failed blend.
FilletCheck fillet_check(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges, double radius) {
  std::lock_guard<std::mutex> blend(blend_mutex());
  require(s, "shape");
  if (!(radius > 1e-9)) raise(kInvalid, "fillet radius must be > 0");
  auto emap = map_of(s, TopAbs_EDGE);
  FilletCheck out{};
  BRepFilletAPI_MakeFillet mf(s);
  for (uint32_t e : edges) mf.Add(radius, TopoDS::Edge(nth(emap, e, "edge")));
  try {
    mf.Build();
    out.done = mf.IsDone();
  } catch (const Standard_Failure &e) {
    out.exception = failure_text(e);
  }
  try {
    // NbContours stops at the first stripe without a spine, so every index up to it is safe.
    const int nc = mf.NbContours();
    for (int i = 1; i <= mf.NbFaultyContours(); ++i) {
      const int ic = mf.FaultyContour(i);
      // OCCT answers 0 for a faulty stripe that never made it into the contour list, and
      // StripeStatus, NbEdges and Edge then dereference a null stripe: SIGSEGV, not an
      // exception (production incident 2026-12-01). Such a contour's edges are found one by one.
      if (ic < 1 || ic > nc) continue;
      const uint8_t st = static_cast<uint8_t>(mf.StripeStatus(ic));
      for (int j = 1; j <= mf.NbEdges(ic); ++j) {
        const int k = emap.FindIndex(mf.Edge(ic, j));
        if (k > 0) {
          out.faulty_edges.push_back(static_cast<uint32_t>(k - 1));
          out.faulty_status.push_back(st);
        }
      }
    }
    for (int i = 1; i <= mf.NbFaultyVertices(); ++i) out.faulty_vertices.push_back(p3(BRep_Tool::Pnt(mf.FaultyVertex(i))));
  } catch (const Standard_Failure &) {
    // A failure deep in the blend leaves the contour data unusable: the edges are then found one by one.
  }
  if (out.done) out.valid = BRepCheck_Analyzer(mf.Shape()).IsValid();
  return out;
}

OpOut op_chamfer(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges, double distance) {
  std::lock_guard<std::mutex> blend(blend_mutex());
  require(s, "shape");
  if (!(distance > 1e-9)) raise(kInvalid, "chamfer distance must be > 0");
  if (edges.empty()) raise(kInvalid, "chamfer needs at least one edge");
  auto emap = map_of(s, TopAbs_EDGE);
  BRepFilletAPI_MakeChamfer mc(s);
  for (uint32_t e : edges) mc.Add(distance, TopoDS::Edge(nth(emap, e, "edge")));
  mc.Build();
  if (!mc.IsDone()) raise(kFailed, "chamfer failed (distance too large?)");
  if (!BRepCheck_Analyzer(mc.Shape()).IsValid()) {
    // As for fillets: repair a rebuild on a copy, never the input's sub-shapes.
    const TopoDS_Shape in = private_copy(s);
    auto cmap = map_of(in, TopAbs_EDGE);
    BRepFilletAPI_MakeChamfer again(in);
    for (uint32_t e : edges) again.Add(distance, TopoDS::Edge(nth(cmap, e, "edge")));
    again.Build();
    OpOut fixed{};
    if (again.IsDone() && repaired(again, in, fixed)) return fixed;
    raise(kFailed, "chamfer produced an invalid shape");
  }
  auto src = from_make_shape(mc);
  return finish(&src, {s}, mc.Shape());
}

// The face a two-sided blend measures its first size on: `hint` (a face
// index) when it is beside the edge, else the edge's lower-indexed face, so
// the choice is the same on every rebuild of the same body. `flip` takes
// the other one.
static TopoDS_Face first_side(const TopTools_IndexedDataMapOfShapeListOfShape &ef,
                              const TopTools_IndexedMapOfShape &fmap, const TopoDS_Edge &e,
                              int32_t hint, bool flip, uint32_t index) {
  std::vector<int> sides;
  if (ef.Contains(e))
    for (TopTools_ListIteratorOfListOfShape it(ef.FindFromKey(e)); it.More(); it.Next()) {
      const int k = fmap.FindIndex(it.Value());
      if (k > 0 && std::find(sides.begin(), sides.end(), k) == sides.end()) sides.push_back(k);
    }
  if (sides.size() != 2)
    raise(kInvalid, "edge " + std::to_string(index) + " is not between two faces (" +
                        std::to_string(sides.size()) + " beside it)");
  std::sort(sides.begin(), sides.end());
  size_t pick = (hint >= 0 && sides[1] == hint + 1) ? 1 : 0;
  if (flip) pick = 1 - pick;
  return TopoDS::Face(fmap(sides[pick]));
}

// Chamfer with two distances (mode 1: `v2` is the second distance) or a
// distance and an angle (mode 2: `v2` in radians). `faces[i]` names the
// first side of `edges[i]` (-1: the default).
OpOut op_chamfer_two(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges,
                     rust::Slice<const int32_t> faces, uint8_t mode, double d1, double v2, bool flip) {
  std::lock_guard<std::mutex> blend(blend_mutex());
  require(s, "shape");
  if (mode != 1 && mode != 2) raise(kInvalid, "unknown chamfer mode");
  if (!(d1 > 1e-9)) raise(kInvalid, "chamfer distance must be > 0");
  if (mode == 1 && !(v2 > 1e-9)) raise(kInvalid, "chamfer second distance must be > 0");
  if (mode == 2 && !(v2 > 1e-4 && v2 < M_PI / 2 - 1e-4))
    raise(kInvalid, "chamfer angle must be between 0 and 90 degrees");
  if (edges.empty()) raise(kInvalid, "chamfer needs at least one edge");
  if (faces.size() != edges.size()) raise(kInvalid, "one first-side face per edge");
  auto add = [&](const TopoDS_Shape &in, BRepFilletAPI_MakeChamfer &mc) {
    auto emap = map_of(in, TopAbs_EDGE);
    auto fmap = map_of(in, TopAbs_FACE);
    TopTools_IndexedDataMapOfShapeListOfShape ef;
    TopExp::MapShapesAndAncestors(in, TopAbs_EDGE, TopAbs_FACE, ef);
    for (size_t i = 0; i < edges.size(); ++i) {
      const TopoDS_Edge e = TopoDS::Edge(nth(emap, edges[i], "edge"));
      const TopoDS_Face f = first_side(ef, fmap, e, faces[i], flip, edges[i]);
      if (mode == 1) mc.Add(d1, v2, e, f);
      else mc.AddDA(d1, v2, e, f);
    }
  };
  BRepFilletAPI_MakeChamfer mc(s);
  add(s, mc);
  mc.Build();
  if (!mc.IsDone()) raise(kFailed, "chamfer failed (distance too large?)");
  if (!BRepCheck_Analyzer(mc.Shape()).IsValid()) {
    const TopoDS_Shape in = private_copy(s);
    BRepFilletAPI_MakeChamfer again(in);
    add(in, again);
    again.Build();
    OpOut fixed{};
    if (again.IsDone() && repaired(again, in, fixed)) return fixed;
    raise(kFailed, "chamfer produced an invalid shape");
  }
  auto src = from_make_shape(mc);
  return finish(&src, {s}, mc.Shape());
}

// A fillet whose radius changes along each contour (a chain of tangent
// edges): `law` is (relative position 0..1, radius) pairs, interpolated
// smoothly between them. A contour runs from OCCT's first vertex of it,
// which fillet_law_ends reports.
OpOut op_fillet_law(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges, rust::Slice<const double> law) {
  std::lock_guard<std::mutex> blend(blend_mutex());
  require(s, "shape");
  if (edges.empty()) raise(kInvalid, "fillet needs at least one edge");
  const size_t n = law.size() / 2;
  if (n < 2 || law.size() % 2 != 0) raise(kInvalid, "a variable fillet needs at least two radii");
  TColgp_Array1OfPnt2d ur(1, static_cast<int>(n));
  for (size_t i = 0; i < n; ++i) {
    const double t = law[2 * i], r = law[2 * i + 1];
    if (!(r > 1e-9)) raise(kInvalid, "fillet radius must be > 0");
    if (!(t >= 0.0 && t <= 1.0) || (i > 0 && !(t > law[2 * i - 2])))
      raise(kInvalid, "variable fillet positions must rise from 0 to 1");
    ur.SetValue(static_cast<int>(i) + 1, gp_Pnt2d(t, r));
  }
  if (law[0] != 0.0 || law[2 * n - 2] != 1.0)
    raise(kInvalid, "variable fillet positions must start at 0 and end at 1");
  auto add = [&](const TopoDS_Shape &in, BRepFilletAPI_MakeFillet &mf) {
    auto emap = map_of(in, TopAbs_EDGE);
    for (uint32_t e : edges) {
      const TopoDS_Edge ed = TopoDS::Edge(nth(emap, e, "edge"));
      // An edge already in a contour (tangent to one added before) follows that contour's law.
      if (mf.Contour(ed) == 0) mf.Add(ur, ed);
    }
  };
  BRepFilletAPI_MakeFillet mf(s);
  add(s, mf);
  mf.Build();
  if (!mf.IsDone()) raise(kFailed, "fillet failed (radius too large for the adjacent faces?)");
  if (!BRepCheck_Analyzer(mf.Shape()).IsValid()) {
    const TopoDS_Shape in = private_copy(s);
    BRepFilletAPI_MakeFillet again(in);
    add(in, again);
    again.Build();
    OpOut fixed{};
    if (again.IsDone() && repaired(again, in, fixed)) return fixed;
    raise(kFailed, "fillet produced an invalid shape");
  }
  auto src = from_make_shape(mf);
  return finish(&src, {s}, mf.Shape());
}

// Where each contour of a variable fillet on `edges` starts (position 0) and
// ends (position 1), two points per contour in the order they are made.
rust::Vec<P3> fillet_law_ends(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges) {
  std::lock_guard<std::mutex> blend(blend_mutex());
  require(s, "shape");
  auto emap = map_of(s, TopAbs_EDGE);
  BRepFilletAPI_MakeFillet mf(s);
  for (uint32_t e : edges) {
    const TopoDS_Edge ed = TopoDS::Edge(nth(emap, e, "edge"));
    if (mf.Contour(ed) == 0) mf.Add(1.0, ed);
  }
  rust::Vec<P3> out;
  for (int ic = 1; ic <= mf.NbContours(); ++ic) {
    out.push_back(p3(BRep_Tool::Pnt(mf.FirstVertex(ic))));
    out.push_back(p3(BRep_Tool::Pnt(mf.LastVertex(ic))));
  }
  return out;
}

// ------------------------------------------------------------------ draft

// Tilt `faces` by `angle` (radians) about where they cross the neutral plane
// (`origin`, `normal`); the pull direction is the plane's normal.
OpOut op_draft(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces, const P3 &origin, const P3 &normal, double angle) {
  require(s, "shape");
  if (faces.empty()) raise(kInvalid, "draft needs at least one face");
  if (!(std::abs(angle) > 1e-9) || !(std::abs(angle) < M_PI / 2)) raise(kInvalid, "draft angle must be between 0 and 90 degrees");
  auto fmap = map_of(s, TopAbs_FACE);
  const gp_Dir d = dir(normal, "draft direction");
  const gp_Pln neutral(pnt(origin), d);
  BRepOffsetAPI_DraftAngle da(s);
  for (uint32_t f : faces) {
    da.Add(TopoDS::Face(nth(fmap, f, "face")), d, angle, neutral);
    if (!da.AddDone()) raise(kFailed, "draft cannot tilt face #" + std::to_string(f) + " about the neutral plane");
  }
  da.Build();
  if (!da.IsDone()) raise(kFailed, "draft failed (the angle is too large for the neighbouring faces?)");
  if (!BRepCheck_Analyzer(da.Shape()).IsValid()) raise(kFailed, "draft produced an invalid shape");
  auto src = from_make_shape(da);
  return finish(&src, {s}, da.Shape());
}

// ------------------------------------------------------------------ shell

namespace {

const char *offset_error_text(BRepOffset_Error e) {
  switch (e) {
  case BRepOffset_NoError: return "no error code";
  case BRepOffset_UnknownError: return "an unknown error";
  case BRepOffset_BadNormalsOnGeometry: return "a face whose normal is undefined somewhere (a singular point)";
  case BRepOffset_C0Geometry: return "a face with a crease inside it (only C0 continuous)";
  case BRepOffset_NullOffset: return "a zero offset";
  case BRepOffset_NotConnectedShell: return "a shell that is not connected";
  case BRepOffset_CannotTrimEdges: return "edges it could not trim (the offset faces do not meet cleanly)";
  case BRepOffset_CannotFuseVertices: return "vertices it could not fuse";
  case BRepOffset_CannotExtentEdge: return "edges it could not extend";
  case BRepOffset_UserBreak: return "a user break";
#if OCC_VERSION_HEX >= 0x070900
  case BRepOffset_MixedConnectivity: return "faces joined in more than one way (some edges shared by more than two faces)";
#endif
  }
  return "an unknown error";
}

int count_solids(const TopoDS_Shape &s) {
  int n = 0;
  for (TopExp_Explorer ex(s, TopAbs_SOLID); ex.More(); ex.Next()) ++n;
  return n;
}

// Curvature on the side a wall of `thickness` grows into, per unit length:
// > 1/|thickness| there means the offset surface folds over itself.
// Convex curvature for an inward wall (thickness > 0), concave for an outward one.
struct Tight {
  bool found = false;
  int face = 0;  // 1-based in the face map
  double k = 0;  // the largest folding curvature seen
  gp_Pnt at;
};

// Folding curvature at (u, v); false where the surface has no curvature there.
bool folding(BRepLProp_SLProps &pr, bool reversed, double thickness, double u, double v, double &k) {
  pr.SetParameters(u, v);
  if (!pr.IsCurvatureDefined()) return false;
  // Positive is convex against the outward normal (as in analysis.cpp): OCCT's
  // sign follows the parametric normal and is positive bending towards it.
  const double s = reversed ? 1.0 : -1.0;
  const double a = pr.MinCurvature() * s, b = pr.MaxCurvature() * s;
  k = thickness > 0 ? std::max(a, b) : -std::min(a, b);
  return true;
}

// Samples every kept face on a grid inside its boundary, then refines round
// the tightest sample: a fillet or a spline corner a few mm wide falls
// between coarse samples. Points where the normal is undefined (an apex) are
// collected as singular.
Tight tightest(const TopTools_IndexedMapOfShape &fmap, const std::vector<bool> &kept, double thickness,
               std::vector<gp_Pnt> &singular) {
  Tight best;
  constexpr int kGrid = 24;
  for (int fi = 1; fi <= fmap.Extent(); ++fi) {
    if (!kept[fi - 1]) continue;
    const TopoDS_Face face = TopoDS::Face(fmap(fi));
    const bool rev = face.Orientation() == TopAbs_REVERSED;
    double u0, u1, v0, v1;
    try {
      BRepTools::UVBounds(face, u0, u1, v0, v1);
    } catch (const Standard_Failure &) {
      continue;
    }
    BRepAdaptor_Surface surf(face, Standard_True);
    if (surf.GetType() == GeomAbs_Plane) continue;
    BRepLProp_SLProps pr(surf, 2, 1e-9);
    BRepTopAdaptor_FClass2d cls(face, 1e-7);
    const double du = (u1 - u0) / kGrid, dv = (v1 - v0) / kGrid;
    bool have = false;
    double bk = 0, bu = 0, bv = 0;
    for (int i = 0; i < kGrid; ++i)
      for (int j = 0; j < kGrid; ++j) {
        const double u = u0 + (i + 0.5) * du, v = v0 + (j + 0.5) * dv;
        if (cls.Perform(gp_Pnt2d(u, v)) != TopAbs_IN) continue;
        double k;
        pr.SetParameters(u, v);
        if (!pr.IsNormalDefined()) {
          singular.push_back(pr.Value());
          continue;
        }
        if (!folding(pr, rev, thickness, u, v, k)) continue;
        if (!have || k > bk) have = true, bk = k, bu = u, bv = v;
      }
    if (!have) continue;
    double hu = du, hv = dv;
    for (int pass = 0; pass < 4; ++pass) {
      const double cu = bu, cv = bv;
      for (int i = -2; i <= 2; ++i)
        for (int j = -2; j <= 2; ++j) {
          const double u = std::clamp(cu + i * hu / 2, u0, u1), v = std::clamp(cv + j * hv / 2, v0, v1);
          if (cls.Perform(gp_Pnt2d(u, v)) == TopAbs_OUT) continue;
          double k;
          if (folding(pr, rev, thickness, u, v, k) && k > bk) bk = k, bu = u, bv = v;
        }
      hu /= 2.5, hv /= 2.5;
    }
    if (!best.found || bk > best.k) {
      best.found = true, best.face = fi, best.k = bk;
      pr.SetParameters(bu, bv);
      best.at = pr.Value();
    }
  }
  return best;
}

// The offset of a face that curves tighter than the wall is thick folds over
// itself, and face-by-face thickening ignores where walls meet: either may
// still give a solid BRepCheck accepts. With `strict` the result is kept only
// if no face runs through another.
bool sound(const TopoDS_Shape &r, const TopoDS_Shape &in, double thickness, bool strict, std::string &why) {
  if (r.IsNull()) return why = "an empty result", false;
  if (!BRepCheck_Analyzer(r).IsValid()) return why = "an invalid solid", false;
  const int n = count_solids(in);
  if (count_solids(r) != n) return why = "a result with " + std::to_string(count_solids(r)) + " solids", false;
  const double v = volume_of(r), v0 = volume_of(in);
  if (!(v > 0)) return why = "a result with no volume", false;
  if (thickness > 0 && v >= v0) return why = "a wall with more volume than the part", false;
  if (strict) {
    // Only crossings that involve a face mean the wall folds or runs through
    // itself. Coincident vertices or edges that are not shared (the face-by-face
    // thickening leaves some along seams) are a topological blemish, not wrong geometry.
    BRepAlgoAPI_Check chk(r, Standard_False, Standard_True);
    if (!chk.IsValid())
      for (BOPAlgo_ListIteratorOfListOfCheckResult it(chk.Result()); it.More(); it.Next()) {
        const BOPAlgo_CheckResult &cr = it.Value();
        if (cr.GetCheckStatus() != BOPAlgo_SelfIntersect) continue;
        bool face = false;
        for (TopTools_ListIteratorOfListOfShape j(cr.GetFaultyShapes1()); j.More() && !face; j.Next())
          face = j.Value().ShapeType() == TopAbs_FACE;
        for (TopTools_ListIteratorOfListOfShape j(cr.GetFaultyShapes2()); j.More() && !face; j.Next())
          face = j.Value().ShapeType() == TopAbs_FACE;
        if (face) return why = "a wall that intersects itself", false;
      }
  }
  return true;
}

// How the two faces at an edge meet: the largest angle between their outward
// normals at a few points along it (0 = tangent, 90° = a right-angle edge).
// A seam where a closed face meets itself counts, with the face on both sides.
struct Joint {
  int edge;    // 1-based in the edge map
  int f1, f2;  // 1-based in the face map
  double angle;
};

gp_Dir outward_normal(const TopoDS_Face &f, const TopoDS_Edge &e, double s, bool &ok) {
  ok = false;
  try {
    BRepAdaptor_Curve2d c(e, f);
    const gp_Pnt2d uv = c.Value(c.FirstParameter() + s * (c.LastParameter() - c.FirstParameter()));
    BRepAdaptor_Surface surf(f, Standard_False);
    BRepLProp_SLProps pr(surf, uv.X(), uv.Y(), 1, 1e-9);
    if (!pr.IsNormalDefined()) return gp_Dir(0, 0, 1);
    ok = true;
    gp_Dir n = pr.Normal();
    return f.Orientation() == TopAbs_REVERSED ? n.Reversed() : n;
  } catch (const Standard_Failure &) {
    return gp_Dir(0, 0, 1);
  }
}

std::vector<Joint> joints(const TopoDS_Shape &in, const TopTools_IndexedMapOfShape &fmap) {
  auto emap = map_of(in, TopAbs_EDGE);
  std::vector<std::vector<std::pair<int, TopoDS_Edge>>> at(emap.Extent());
  for (int fi = 1; fi <= fmap.Extent(); ++fi)
    for (TopExp_Explorer ex(fmap(fi), TopAbs_EDGE); ex.More(); ex.Next()) {
      const TopoDS_Edge e = TopoDS::Edge(ex.Current());
      if (BRep_Tool::Degenerated(e)) continue;
      const int k = emap.FindIndex(e);
      if (k > 0) at[k - 1].emplace_back(fi, e);
    }
  std::vector<Joint> out;
  for (int k = 0; k < emap.Extent(); ++k) {
    if (at[k].size() != 2) continue;
    const auto &[f1, e1] = at[k][0];
    const auto &[f2, e2] = at[k][1];
    double worst = 0;
    bool any = false;
    for (double s : {0.15, 0.5, 0.85}) {
      bool ok1, ok2;
      const gp_Dir n1 = outward_normal(TopoDS::Face(fmap(f1)), e1, s, ok1);
      const gp_Dir n2 = outward_normal(TopoDS::Face(fmap(f2)), e2, s, ok2);
      if (!ok1 || !ok2) continue;
      any = true;
      worst = std::max(worst, n1.Angle(n2));
    }
    if (any) out.push_back(Joint{k + 1, f1, f2, worst});
  }
  return out;
}

constexpr double kTangent = 0.5 * M_PI / 180;
// Below this, two faces meeting at an edge without being tangent form a crease
// (a closed spline section that is not smooth where it closes makes one).
constexpr double kCrease = 45 * M_PI / 180;

// Thickening face by face offsets each face on its own and walls off its free
// edges along the face normal. That is the shell only where the kept faces
// meet tangentially (else their offsets gap or overlap) and the opening is
// square to them (else the rim is tilted); empty when it is, else why not.
std::string per_face_unsuitable(const std::vector<Joint> &js, const std::vector<bool> &kept) {
  for (const Joint &j : js) {
    const bool k1 = kept[j.f1 - 1], k2 = kept[j.f2 - 1];
    if (k1 && k2 && j.angle > kTangent) return "not valid here: kept faces meet at an edge that is not tangent";
    if (k1 != k2 && std::fabs(j.angle - M_PI / 2) > kTangent) return "not valid here: the opening is not square to the wall";
  }
  return "";
}

// History through ShapeFix's replacements of the input, then the offset.
HistorySource through_fix(BRepBuilderAPI_MakeShape &algo, Handle(ShapeBuild_ReShape) ctx) {
  BRepBuilderAPI_MakeShape *a = &algo;
  auto images = [ctx](const TopoDS_Shape &x) {
    TopTools_ListOfShape o;
    const TopoDS_Shape v = ctx->Value(x);
    if (v.IsNull()) return o;
    if (v.IsSame(x)) {
      o.Append(x);
      return o;
    }
    for (TopExp_Explorer ex(v, x.ShapeType()); ex.More(); ex.Next()) o.Append(ex.Current());
    return o;
  };
  return HistorySource{
      [a, ctx, images](const TopoDS_Shape &x) {
        TopTools_ListOfShape out;
        const TopTools_ListOfShape ys = images(x);
        // Untouched by both: history() finds it as itself (unchanged).
        if (ys.Extent() == 1 && ys.First().IsSame(x) && a->Modified(x).IsEmpty()) return out;
        for (TopTools_ListIteratorOfListOfShape it(ys); it.More(); it.Next()) {
          TopTools_ListOfShape m = a->Modified(it.Value());
          if (m.IsEmpty() && !a->IsDeleted(it.Value())) out.Append(it.Value());
          else out.Append(m);
        }
        return out;
      },
      [a, images](const TopoDS_Shape &x) {
        TopTools_ListOfShape out;
        TopTools_ListOfShape ys = images(x);
        for (TopTools_ListIteratorOfListOfShape it(ys); it.More(); it.Next()) {
          TopTools_ListOfShape g = a->Generated(it.Value());
          out.Append(g);
        }
        return out;
      },
      [a, images](const TopoDS_Shape &x) {
        TopTools_ListOfShape ys = images(x);
        if (ys.IsEmpty()) return true;
        for (TopTools_ListIteratorOfListOfShape it(ys); it.More(); it.Next())
          if (!a->IsDeleted(it.Value())) return false;
        return true;
      },
  };
}

// Whether every edge where a removed face meets a kept one is tangent, and
// there is at least one: an opening along a full round (a vase's rim, a
// flat top on rounded edges). OCCT's join offset cannot wall off such an
// opening: the wall there would run along the removed face's own offset.
bool tangent_opening(const std::vector<Joint> &js, const std::vector<bool> &kept) {
  bool any = false;
  for (const Joint &j : js) {
    if (kept[j.f1 - 1] == kept[j.f2 - 1]) continue;
    if (j.angle > kTangent) return false;
    any = true;
  }
  return any;
}

// History of cutting the input by its inner offset (`inner`, the offset
// algorithm made it from the input) and the removed faces' `slabs`: a face
// keeps its outer self through the cut, and its offset (and each slab wall
// thickened from one of its edges) counts as generated from it.
HistorySource cut_by_offset(BRepBuilderAPI_MakeShape &cut, BRepBuilderAPI_MakeShape &inner,
                            std::vector<std::unique_ptr<BRepBuilderAPI_MakeShape>> &slabs) {
  BRepBuilderAPI_MakeShape *c = &cut, *o = &inner;
  auto *sl = &slabs;
  auto guard = [](auto f) {
    try {
      return f();
    } catch (const Standard_Failure &) {
      return decltype(f())();
    }
  };
  // `xs` through the cut: their modified shapes, else themselves unless deleted.
  auto through = [c, guard](const TopTools_ListOfShape &xs) {
    TopTools_ListOfShape out;
    for (TopTools_ListIteratorOfListOfShape it(xs); it.More(); it.Next()) {
      TopTools_ListOfShape m = guard([&] { return c->Modified(it.Value()); });
      if (m.IsEmpty() && !guard([&] { return static_cast<bool>(c->IsDeleted(it.Value())); })) m.Append(it.Value());
      out.Append(m);
    }
    return out;
  };
  return HistorySource{
      [c, guard](const TopoDS_Shape &x) { return guard([&] { return c->Modified(x); }); },
      [c, o, sl, through, guard](const TopoDS_Shape &x) {
        TopTools_ListOfShape out = guard([&] { return c->Generated(x); });
        TopTools_ListOfShape off = guard([&] { return o->Modified(x); });
        TopTools_ListOfShape gen = guard([&] { return o->Generated(x); });
        off.Append(gen);
        TopTools_ListOfShape img = through(off);
        out.Append(img);
        for (auto &s : *sl) {
          TopTools_ListOfShape g = through(guard([&] { return s->Generated(x); }));
          out.Append(g);
        }
        return out;
      },
      [c, guard](const TopoDS_Shape &x) { return guard([&] { return static_cast<bool>(c->IsDeleted(x)); }); },
  };
}

int count_shells(const TopoDS_Shape &s) {
  int n = 0;
  for (TopExp_Explorer ex(s, TopAbs_SHELL); ex.More(); ex.Next()) ++n;
  return n;
}

}  // namespace

// The join offset is tried as OCCT's default first, then with the standard
// repairs, cheapest and likeliest first: (R7-A) thickening the open skin face
// by face, OCCT's complete intersection mode, and ShapeFix + SameParameter on
// the input. Each result must pass sound(): a repair either gives the right
// body or does not count. Join results (OCCT's own intersection handling) are
// checked for self-intersection where some face curves tighter than the wall;
// face-by-face results, which handle no intersections at all, always are.
// When everything fails, the error says what each try ran into.
OpOut op_shell(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces, double thickness, double tol) {
  require(s, "shape");
  if (!(std::fabs(thickness) > 1e-9)) raise(kInvalid, "shell thickness must be non-zero");
  const TopoDS_Shape in = private_copy(s);
  auto fmap = map_of(in, TopAbs_FACE);
  TopTools_ListOfShape remove;
  std::vector<bool> kept(fmap.Extent(), true);
  for (uint32_t f : faces) {
    remove.Append(nth(fmap, f, "face"));
    kept[f] = false;
  }
  if (tol <= 0) tol = 1e-6;
  // Lazily: whether some kept face curves tighter than the wall is thick (or has an apex).
  int folds = -1;
  auto folds_over = [&] {
    if (folds < 0) {
      std::vector<gp_Pnt> singular;
      Tight t = tightest(fmap, kept, thickness, singular);
      folds = (t.found && t.k * std::fabs(thickness) > 1.0 - 1e-6) || !singular.empty() ? 1 : 0;
    }
    return folds == 1;
  };

  // One join offset of `base`; on success the algorithm is left in `mk`.
  auto join = [&](const TopoDS_Shape &base, const TopTools_ListOfShape &closing, bool complete,
                  std::unique_ptr<BRepOffsetAPI_MakeThickSolid> &mk, std::string &why) {
    mk = std::make_unique<BRepOffsetAPI_MakeThickSolid>();
    try {
      // Positive thickness keeps the outer skin and grows the wall inwards.
      mk->MakeThickSolidByJoin(base, closing, -thickness, tol, BRepOffset_Skin, complete, Standard_False,
                               GeomAbs_Intersection, complete);
      mk->Build();
    } catch (const Standard_Failure &e) {
      why = "OCCT raised " + failure_text(e) + " without a location";
      return false;
    }
    if (!mk->IsDone()) {
      BRepOffset_Error err = BRepOffset_UnknownError;
      try {
        err = mk->MakeOffset().Error();
      } catch (const Standard_Failure &) {
      }
      why = std::string("the offset stopped on ") + offset_error_text(err);
      return false;
    }
    if (!sound(mk->Shape(), in, thickness, folds_over(), why)) {
      why = "OCCT returned " + why;
      return false;
    }
    return true;
  };

  std::unique_ptr<BRepOffsetAPI_MakeThickSolid> mk;
  std::string first;
  if (join(in, remove, false, mk, first)) {
    auto src = from_make_shape(*mk);
    return finish(&src, {in}, mk->Shape());
  }
  std::vector<std::pair<std::string, std::string>> tried;
  auto note = [&](OpOut o, const std::string &how) {
    o.note = "the default offset failed (" + first + "); rebuilt with " + how;
    return o;
  };
  std::string why;

  if (!remove.IsEmpty() && thickness > 0) {
    // R7-A: the join offset fails erratically where a freeform face (a lofted or
    // filled surface model) meets analytic walls. Then the skin without the
    // removed faces is thickened inwards face by face, which closes the wall
    // along the opening the same way, where that gives the right wall.
    why = per_face_unsuitable(joints(in, fmap), kept);
  }
  if (!remove.IsEmpty() && thickness > 0 && !why.empty()) {
    tried.emplace_back("thickening face by face", why);
  } else if (!remove.IsEmpty() && thickness > 0) {
    BRep_Builder bb;
    TopoDS_Shell open;
    bb.MakeShell(open);
    for (int i = 1; i <= fmap.Extent(); ++i)
      if (kept[i - 1]) bb.Add(open, fmap(i));
    BRepOffsetAPI_MakeThickSolid simple;
    try {
      simple.MakeThickSolidBySimple(open, -thickness);
      simple.Build();
      if (!simple.IsDone()) why = "it did not finish";
    } catch (const Standard_Failure &e) {
      why = "OCCT raised " + failure_text(e);
    }
    if (why.empty()) {
      const TopoDS_Shape r = outward(simple.Shape());
      if (sound(r, in, thickness, true, why)) {
        // The removed faces were never the algorithm's input: it knows nothing of them.
        BRepOffsetAPI_MakeThickSolid *a = &simple;
        auto guard = [](auto f) {
          try {
            return f();
          } catch (const Standard_Failure &) {
            return decltype(f())();
          }
        };
        HistorySource src{
            [a, guard](const TopoDS_Shape &x) { return guard([&] { return a->Modified(x); }); },
            [a, guard](const TopoDS_Shape &x) { return guard([&] { return a->Generated(x); }); },
            [a, guard](const TopoDS_Shape &x) { return guard([&] { return static_cast<bool>(a->IsDeleted(x)); }); },
        };
        return note(finish(&src, {in}, r), "the open skin thickened face by face");
      }
      why = "it gave " + why;
    }
    tried.emplace_back("thickening face by face", why);
  }

  why.clear();
  if (join(in, remove, true, mk, why)) {
    auto src = from_make_shape(*mk);
    return note(finish(&src, {in}, mk->Shape()), "OCCT's complete intersection mode");
  }
  tried.emplace_back("complete intersection mode", why);

  {
    // Tolerances and pcurves out of step (a split or a loft can leave them so)
    // make the offset's edge intersections fail; ShapeFix + SameParameter
    // bring them back in line on a copy of their own. Pointless when both
    // would leave the input as it is.
    const TopoDS_Shape copy = private_copy(s);
    bool stale = false;
    for (TopExp_Explorer ex(copy, TopAbs_EDGE); ex.More() && !stale; ex.Next()) {
      const TopoDS_Edge &e = TopoDS::Edge(ex.Current());
      stale = !BRep_Tool::SameParameter(e) || !BRep_Tool::SameRange(e);
    }
    Handle(ShapeFix_Shape) sf = new ShapeFix_Shape(copy);
    Handle(ShapeBuild_ReShape) ctx = new ShapeBuild_ReShape();
    sf->SetContext(ctx);
    why.clear();
    try {
      sf->Perform();
      if (stale) BRepLib::SameParameter(sf->Shape(), 1e-5, Standard_True);
    } catch (const Standard_Failure &e) {
      why = "it raised " + failure_text(e);
    }
    const TopoDS_Shape fixed = sf->Shape();
    if (why.empty() && (fixed.IsNull() || (!stale && !sf->Status(ShapeExtend_DONE)))) why = "nothing to fix";
    if (why.empty()) {
      auto cmap = map_of(copy, TopAbs_FACE);
      TopTools_ListOfShape closing;
      for (uint32_t f : faces) {
        const TopoDS_Shape v = ctx->Value(cmap(static_cast<int>(f) + 1));
        for (TopExp_Explorer ex(v, TopAbs_FACE); ex.More(); ex.Next()) closing.Append(ex.Current());
      }
      if (join(fixed, closing, false, mk, why)) {
        auto src = through_fix(*mk, ctx);
        return note(finish(&src, {copy}, mk->Shape()), "ShapeFix + SameParameter on the input");
      }
    }
    tried.emplace_back("ShapeFix + SameParameter on the input", why);
  }

  if (!remove.IsEmpty() && thickness > 0 && tangent_opening(joints(in, fmap), kept)) {
    // Last, so every shell the tries above made stays as it was. The opening runs along
    // tangent edges (a vase's rim round into its flat top). The part's inner offset (the
    // whole part shrunk by the wall) and each removed face's slab (the face thickened
    // inwards by the wall) are cut out of it. Along a tangent edge the kept wall's offset
    // starts at the slab's corner and turns away from it, so the slab opens the cavity and
    // takes none of the wall.
    why.clear();
    std::unique_ptr<BRepOffsetAPI_MakeThickSolid> inner;
    std::vector<std::unique_ptr<BRepBuilderAPI_MakeShape>> slabs;
    std::unique_ptr<BRepAlgoAPI_Cut> cut;
    TopTools_ListOfShape none;
    // With no faces to remove, the join offset is the part shrunk by the wall.
    if (join(in, none, false, inner, why)) {
      try {
        TopTools_ListOfShape tools;
        tools.Append(inner->Shape());
        for (TopTools_ListIteratorOfListOfShape it(remove); it.More() && why.empty(); it.Next()) {
          const TopoDS_Face face = TopoDS::Face(it.Value());
          std::unique_ptr<BRepBuilderAPI_MakeShape> s;
          BRepAdaptor_Surface surf(face, Standard_False);
          if (surf.GetType() == GeomAbs_Plane) {
            // A prism: its walls are planes and cylinders, as the wall it opens is.
            gp_Dir n = surf.Plane().Axis().Direction();
            if (face.Orientation() == TopAbs_REVERSED) n.Reverse();
            s = std::make_unique<BRepPrimAPI_MakePrism>(face, gp_Vec(n) * -thickness, Standard_False, Standard_True);
          } else {
            auto t = std::make_unique<BRepOffsetAPI_MakeThickSolid>();
            t->MakeThickSolidBySimple(face, -thickness);
            s = std::move(t);
          }
          s->Build();
          if (!s->IsDone()) why = "a removed face could not be thickened";
          else tools.Append(s->Shape());
          slabs.push_back(std::move(s));
        }
        if (why.empty()) {
          TopTools_ListOfShape args;
          args.Append(in);
          cut = std::make_unique<BRepAlgoAPI_Cut>();
          cut->SetArguments(args);
          cut->SetTools(tools);
          cut->Build();
          if (!cut->IsDone() || cut->HasErrors()) why = "the cut failed";
        }
      } catch (const Standard_Failure &e) {
        why = "OCCT raised " + failure_text(e);
      }
      if (why.empty()) {
        const TopoDS_Shape r = cut->Shape();
        if (!sound(r, in, thickness, folds_over(), why)) why = "it gave " + why;
        else if (count_shells(r) != count_shells(in)) why = "it gave a closed cavity";
        else {
          auto src = cut_by_offset(*cut, *inner, slabs);
          return note(finish(&src, {in}, r), "the inner offset and the opening cut out of the part");
        }
      }
    }
    tried.emplace_back("cutting out the inner offset and the opening", why);
  }

  std::string msg = first;
  msg += ". Also tried";
  for (size_t i = 0; i < tried.size(); ++i) {
    msg += i == 0 ? " " : (i + 1 == tried.size() ? " and " : ", ");
    msg += tried[i].first + " (" + (tried[i].second == first ? "the same" : tried[i].second) + ")";
  }
  raise(kFailed, "shell failed: " + msg);
}

ShellCheck shell_check(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces, double thickness) {
  require(s, "shape");
  if (!(std::fabs(thickness) > 1e-9)) raise(kInvalid, "shell thickness must be non-zero");
  const TopoDS_Shape in = private_copy(s);
  auto fmap = map_of(in, TopAbs_FACE);
  std::vector<bool> kept(fmap.Extent(), true);
  for (uint32_t f : faces) {
    nth(fmap, f, "face");
    kept[f] = false;
  }
  ShellCheck out{};
  // OCCT's own pre-check names the sub-shape it objects to, when it finds one.
  try {
    BRepOffset_MakeOffset mo;
    mo.Initialize(in, -thickness, 1e-6, BRepOffset_Skin, Standard_False, Standard_False, GeomAbs_Intersection);
    for (uint32_t f : faces) mo.AddFace(TopoDS::Face(fmap(static_cast<int>(f) + 1)));
    if (!mo.CheckInputData(Message_ProgressRange())) {
      out.input_error = offset_error_text(mo.Error());
      const TopoDS_Shape &bad = mo.GetBadShape();
      if (!bad.IsNull()) {
        const TopAbs_ShapeEnum kinds[3] = {TopAbs_FACE, TopAbs_EDGE, TopAbs_VERTEX};
        for (uint8_t k = 0; k < 3 && out.bad_kind == 0; ++k) {
          if (bad.ShapeType() != kinds[k]) continue;
          const int i = map_of(in, kinds[k]).FindIndex(bad);
          if (i > 0) out.bad_kind = k + 1, out.bad_index = static_cast<uint32_t>(i - 1);
          if (k == 2) out.bad_point = p3(BRep_Tool::Pnt(TopoDS::Vertex(bad)));
        }
      }
    }
  } catch (const Standard_Failure &e) {
    out.input_error = "OCCT raised " + failure_text(e) + " while checking the input";
  }
  std::vector<gp_Pnt> singular;
  // Apexes: degenerate edges of kept faces (a loft to a point, a sphere's pole).
  for (int fi = 1; fi <= fmap.Extent(); ++fi) {
    if (!kept[fi - 1]) continue;
    for (TopExp_Explorer ex(fmap(fi), TopAbs_EDGE); ex.More(); ex.Next())
      if (BRep_Tool::Degenerated(TopoDS::Edge(ex.Current()))) {
        TopoDS_Vertex a, b;
        TopExp::Vertices(TopoDS::Edge(ex.Current()), a, b);
        if (!a.IsNull()) singular.push_back(BRep_Tool::Pnt(a));
      }
  }
  // The shallowest crease between kept faces: OCCT's join intersects the two
  // offsets there at a grazing angle, its classic failure.
  for (const Joint &j : joints(in, fmap)) {
    if (!kept[j.f1 - 1] || !kept[j.f2 - 1] || j.angle <= kTangent || j.angle >= kCrease) continue;
    if (!out.has_crease || j.angle > out.crease_angle) {
      out.has_crease = true;
      out.crease_edge = static_cast<uint32_t>(j.edge - 1);
      out.crease_angle = j.angle;
    }
  }
  Tight t = tightest(fmap, kept, thickness, singular);
  if (t.found && t.k > 1e-12) {
    out.has_tight = true;
    out.tight_face = static_cast<uint32_t>(t.face - 1);
    out.tight_radius = 1.0 / t.k;
    out.tight_at = p3(t.at);
  }
  for (const gp_Pnt &p : singular) {
    bool dup = false;
    for (const P3 &q : out.singular)
      dup = dup || p.Distance(gp_Pnt(q.x, q.y, q.z)) < 1e-6;
    if (!dup) out.singular.push_back(p3(p));
  }
  return out;
}

OpOut op_thicken(const TopoDS_Shape &s, double thickness) {
  require(s, "shape");
  if (!(std::fabs(thickness) > 1e-9)) raise(kInvalid, "thicken thickness must be non-zero");
  const TopoDS_Shape in = private_copy(s);
  BRepOffsetAPI_MakeThickSolid mk;
  mk.MakeThickSolidBySimple(in, thickness);
  mk.Build();
  check_done(mk, "thicken");
  auto src = from_make_shape(mk);
  return finish(&src, {in}, outward(mk.Shape()));
}

// ------------------------------------------------------------------ transforms

OpOut op_transform(const TopoDS_Shape &s, rust::Slice<const double> m) {
  require(s, "shape");
  if (m.size() != 16) raise(kInvalid, "transform needs 16 values (row-major 4x4)");
  for (double x : m)
    if (!std::isfinite(x)) raise(kInvalid, "transform has non-finite values");
  if (std::fabs(m[12]) > 1e-12 || std::fabs(m[13]) > 1e-12 || std::fabs(m[14]) > 1e-12 ||
      std::fabs(m[15] - 1.0) > 1e-12)
    raise(kUnsupported, "projective transforms are not supported (last row must be 0 0 0 1)");
  // Similarity (rotation/reflection × uniform scale)? Then gp_Trsf keeps
  // analytic surfaces analytic; otherwise fall back to gp_GTrsf, which turns
  // them into B-splines.
  double g[3][3];
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 3; ++j) {
      g[i][j] = 0;
      for (int k = 0; k < 3; ++k) g[i][j] += m[k * 4 + i] * m[k * 4 + j];
    }
  double s2 = (g[0][0] + g[1][1] + g[2][2]) / 3.0;
  if (!(s2 > 1e-24)) raise(kInvalid, "transform is singular");
  bool similarity = true;
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 3; ++j)
      if (std::fabs(g[i][j] - (i == j ? s2 : 0.0)) > 1e-9 * s2) similarity = false;

  if (similarity) {
    gp_Trsf t;
    t.SetValues(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11]);
    BRepBuilderAPI_Transform tr(s, t, Standard_True);
    check_done(tr, "transform");
    auto src = from_make_shape(tr);
    return finish(&src, {s}, tr.Shape());
  }
  gp_GTrsf gt;
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 4; ++j) gt.SetValue(i + 1, j + 1, m[i * 4 + j]);
  BRepBuilderAPI_GTransform tr(s, gt, Standard_True);
  check_done(tr, "transform");
  auto src = from_make_shape(tr);
  return finish(&src, {s}, tr.Shape());
}

OpOut op_mirror(const TopoDS_Shape &s, const P3 &origin, const P3 &normal) {
  require(s, "shape");
  gp_Trsf t;
  t.SetMirror(gp_Ax2(pnt(origin), dir(normal, "mirror normal")));
  BRepBuilderAPI_Transform tr(s, t, Standard_True);
  check_done(tr, "mirror");
  auto src = from_make_shape(tr);
  return finish(&src, {s}, tr.Shape());
}

// ------------------------------------------------------------------ booleans

OpOut op_boolean(uint8_t op, const TopoDS_Shape &s, const ShapeList &tools, double fuzzy, bool parallel) {
  require(s, "boolean argument");
  TopTools_ListOfShape args, tl;
  args.Append(s);
  std::vector<TopoDS_Shape> inputs{s};
  for (const auto &t : tools.items) {
    require(t, "boolean tool");
    tl.Append(t);
    inputs.push_back(t);
  }
  if (tl.IsEmpty()) raise(kInvalid, "boolean needs at least one tool");

  std::unique_ptr<BRepAlgoAPI_BuilderAlgo> algo;
  switch (op) {
  case 0: {
    auto b = std::make_unique<BRepAlgoAPI_Fuse>();
    b->SetTools(tl);
    algo = std::move(b);
    break;
  }
  case 1: {
    auto b = std::make_unique<BRepAlgoAPI_Cut>();
    b->SetTools(tl);
    algo = std::move(b);
    break;
  }
  case 2: {
    auto b = std::make_unique<BRepAlgoAPI_Common>();
    b->SetTools(tl);
    algo = std::move(b);
    break;
  }
  case 3: {
    auto b = std::make_unique<BRepAlgoAPI_Splitter>();
    b->SetTools(tl);
    algo = std::move(b);
    break;
  }
  default: raise(kInvalid, "unknown boolean operation");
  }
  algo->SetArguments(args);
  algo->SetRunParallel(parallel);
  // Inputs are shared, immutable handles on the Rust side: never let the
  // boolean bump their tolerances in place.
  algo->SetNonDestructive(Standard_True);
  if (fuzzy > 0) algo->SetFuzzyValue(fuzzy);
  algo->Build();
  if (algo->HasErrors()) {
    std::ostringstream os;
    algo->DumpErrors(os);
    raise(kFailed, "boolean failed: " + os.str());
  }
  check_done(*algo, "boolean");
  auto src = from_make_shape(*algo);
  return finish(&src, inputs, algo->Shape());
}

// Merge same-domain faces and edges (coplanar faces left by a multi-region
// extrude), with history so face names carry over (R6, F15).
OpOut op_unify(const TopoDS_Shape &s) {
  require(s, "shape");
  ShapeUpgrade_UnifySameDomain u(s, Standard_True, Standard_True, Standard_False);
  u.Build();
  Handle(BRepTools_History) h = u.History();
  HistorySource src{
      [h](const TopoDS_Shape &x) { return h.IsNull() ? TopTools_ListOfShape() : h->Modified(x); },
      [h](const TopoDS_Shape &x) { return h.IsNull() ? TopTools_ListOfShape() : h->Generated(x); },
      [h](const TopoDS_Shape &x) { return !h.IsNull() && h->IsRemoved(x); },
  };
  return finish(&src, {s}, u.Shape());
}

// A round rod or tube along a path: the circle (annulus) is built normal to
// the path where it starts, then swept (R6 Pipe).
OpOut op_pipe(const TopoDS_Shape &path, double r_outer, double r_inner) {
  require(path, "pipe path");
  if (r_outer <= 1e-9) raise(kInvalid, "the pipe diameter must be positive");
  if (r_inner >= r_outer) raise(kInvalid, "the wall is thicker than the radius");
  TopoDS_Wire spine = as_wire(private_copy(path), "pipe path");
  BRepAdaptor_CompCurve c(spine);
  gp_Pnt p0;
  gp_Vec t0;
  c.D1(c.FirstParameter(), p0, t0);
  if (t0.Magnitude() < 1e-12) raise(kInvalid, "the path has no direction where it starts");
  gp_Ax2 ax(p0, gp_Dir(t0));
  TopoDS_Wire outer = BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(gp_Circ(ax, r_outer)).Edge()).Wire();
  BRepBuilderAPI_MakeFace mf(outer, Standard_True);
  if (r_inner > 1e-9) {
    TopoDS_Wire inner = BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(gp_Circ(ax, r_inner)).Edge()).Wire();
    inner.Reverse();
    mf.Add(inner);
  }
  if (!mf.IsDone()) raise(kFailed, "could not make the pipe's section");
  TopoDS_Face prof = mf.Face();
  // A pipe shell with right-angle transitions keeps sharp corners of the
  // path whole (MakePipe stops at the first tangent break).
  auto shell = [&](double r) {
    TopoDS_Wire w = BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(gp_Circ(ax, r)).Edge()).Wire();
    BRepOffsetAPI_MakePipeShell ps(spine);
    ps.SetMode(Standard_False);
    ps.SetTransitionMode(BRepBuilderAPI_RightCorner);
    ps.Add(w);
    ps.Build();
    if (!ps.IsDone()) raise(kFailed, "the pipe could not follow the path");
    if (!ps.MakeSolid()) raise(kFailed, "the pipe could not be closed into a solid");
    return ps.Shape();
  };
  TopoDS_Shape result = shell(r_outer);
  if (r_inner > 1e-9) {
    BRepAlgoAPI_Cut cut(result, shell(r_inner));
    cut.Build();
    if (!cut.IsDone()) raise(kFailed, "the pipe's bore could not be cut");
    result = cut.Shape();
  }
  OpOut o = finish(nullptr, {prof, spine}, outward(result));
  return o;
}

} // namespace gc_occt
