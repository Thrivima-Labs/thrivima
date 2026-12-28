// Platform solid features:
// - make_height_field_slab: watertight B-Rep solid with bicubic B-spline height-field top,
//   planar bottom at z = 0, and 4 planar side walls bounded by exact top boundary curves.
// - op_full_round_fillet: full-round fillet replacing `middle` face between `side_a` and `side_b`.
// - op_face_fillet: constant-radius rolling-ball fillet between `face_a` and `face_b`,
//   both when sharing an edge and across an intermediate bridge/chamfer/fillet face.
#include "internal.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <limits>
#include <vector>

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepGProp.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRepLib.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepTools.hxx>
#include <BRepTools_History.hxx>
#include <BRep_Tool.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <GProp_GProps.hxx>
#include <GeomAPI_PointsToBSplineSurface.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_Curve.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeFix_Solid.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColStd_Array2OfReal.hxx>
#include <TColgp_Array2OfPnt.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Vertex.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Pln.hxx>

namespace gc_occt {

namespace {

// ---- Shared history helpers (same record format as ops.cpp / direct.cpp)

struct Hist {
  std::function<TopTools_ListOfShape(const TopoDS_Shape &)> modified;
  std::function<TopTools_ListOfShape(const TopoDS_Shape &)> generated;
  std::function<bool(const TopoDS_Shape &)> deleted;
};

template <class A> Hist hist_of(A &algo) {
  A *a = &algo;
  return Hist{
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

void index_into(const TopTools_ListOfShape &l, TopAbs_ShapeEnum t,
                const TopTools_IndexedMapOfShape &m, rust::Vec<uint32_t> &out) {
  for (TopTools_ListIteratorOfListOfShape it(l); it.More(); it.Next()) {
    const TopoDS_Shape &x = it.Value();
    if (x.IsNull() || x.ShapeType() != t) continue;
    int i = m.FindIndex(x);
    if (i > 0) push_unique(out, static_cast<uint32_t>(i - 1));
  }
}

OpOut finish_op(const Hist *h, const std::vector<TopoDS_Shape> &inputs,
                const TopoDS_Shape &result) {
  if (result.IsNull()) raise(kFailed, "operation produced an empty result");
  OpOut o{};
  o.shape = wrap(result);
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
        if (h != nullptr) {
          r.deleted = h->deleted(x);
          index_into(h->modified(x), kinds[kind], rmap, r.modified);
          TopTools_ListOfShape gen = h->generated(x);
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
        o.history.push_back(std::move(r));
      }
    }
  }
  return o;
}

TopoDS_Shape private_copy(const TopoDS_Shape &s) {
  BRepBuilderAPI_Copy c(s, Standard_True, Standard_False);
  if (!c.IsDone()) raise(kFailed, "could not copy the input shape");
  return c.Shape();
}

double shape_volume(const TopoDS_Shape &s) {
  GProp_GProps gp;
  BRepGProp::VolumeProperties(s, gp);
  return gp.Mass();
}

int count_solids(const TopoDS_Shape &s) {
  int n = 0;
  for (TopExp_Explorer ex(s, TopAbs_SOLID); ex.More(); ex.Next()) ++n;
  return n;
}

bool face_plane_outward(const TopoDS_Face &f, gp_Pnt &origin, gp_Dir &normal) {
  BRepAdaptor_Surface bs(f, Standard_False);
  if (bs.GetType() != GeomAbs_Plane) return false;
  gp_Pln pln = bs.Plane();
  origin = pln.Location();
  normal = pln.Axis().Direction();
  if (f.Orientation() == TopAbs_REVERSED) normal.Reverse();
  return true;
}

bool face_center_normal(const TopoDS_Face &f, gp_Pnt &pt, gp_Dir &normal) {
  double u1, u2, v1, v2;
  BRepTools::UVBounds(f, u1, u2, v1, v2);
  double u = 0.5 * (u1 + u2);
  double v = 0.5 * (v1 + v2);
  BRepAdaptor_Surface bs(f, Standard_False);
  BRepLProp_SLProps props(bs, u, v, 1, 1e-9);
  if (!props.IsNormalDefined()) return false;
  pt = props.Value();
  normal = props.Normal();
  if (f.Orientation() == TopAbs_REVERSED) normal.Reverse();
  return true;
}

// Find all non-degenerated edges shared between face `fa` and face `fb`.
std::vector<TopoDS_Edge> shared_edges(const TopTools_IndexedDataMapOfShapeListOfShape &ef,
                                      const TopoDS_Face &fa, const TopoDS_Face &fb) {
  std::vector<TopoDS_Edge> out;
  for (int i = 1; i <= ef.Extent(); ++i) {
    const TopoDS_Edge &e = TopoDS::Edge(ef.FindKey(i));
    if (BRep_Tool::Degenerated(e)) continue;
    bool has_a = false, has_b = false;
    for (TopTools_ListIteratorOfListOfShape it(ef.FindFromIndex(i)); it.More(); it.Next()) {
      if (it.Value().IsSame(fa)) has_a = true;
      if (it.Value().IsSame(fb)) has_b = true;
    }
    if (has_a && has_b) out.push_back(e);
  }
  return out;
}

// Unit tangent at midpoint of an edge.
bool edge_mid_tangent(const TopoDS_Edge &e, gp_Dir &tang) {
  BRepAdaptor_Curve c(e);
  double u = 0.5 * (c.FirstParameter() + c.LastParameter());
  gp_Pnt p;
  gp_Vec d;
  c.D1(u, p, d);
  if (d.Magnitude() < 1e-12) return false;
  tang = gp_Dir(d);
  return true;
}

// Solve 2x2 linear system:
//   a00 * x + a01 * y = b0
//   a10 * x + a11 * y = b1
bool solve_2x2(double a00, double a01, double a10, double a11, double b0, double b1, double &x,
               double &y) {
  double det = a00 * a11 - a01 * a10;
  if (std::fabs(det) < 1e-10) return false;
  x = (b0 * a11 - b1 * a01) / det;
  y = (a00 * b1 - a10 * b0) / det;
  return std::isfinite(x) && std::isfinite(y);
}

// Solve 3x3 linear system A * x = b (row-major 3x3).
bool solve_3x3(const double A[3][3], const double b[3], double x[3]) {
  double m[3][4];
  for (int r = 0; r < 3; ++r) {
    for (int c = 0; c < 3; ++c) m[r][c] = A[r][c];
    m[r][3] = b[r];
  }
  for (int col = 0; col < 3; ++col) {
    int piv = col;
    for (int r = col + 1; r < 3; ++r)
      if (std::fabs(m[r][col]) > std::fabs(m[piv][col])) piv = r;
    if (std::fabs(m[piv][col]) < 1e-10) return false;
    if (piv != col)
      for (int c = col; c < 4; ++c) std::swap(m[col][c], m[piv][c]);
    double diag = m[col][col];
    for (int r = col + 1; r < 3; ++r) {
      double f = m[r][col] / diag;
      for (int c = col; c < 4; ++c) m[r][c] -= f * m[col][c];
    }
  }
  for (int r = 2; r >= 0; --r) {
    double s = m[r][3];
    for (int c = r + 1; c < 3; ++c) s -= m[r][c] * x[c];
    x[r] = s / m[r][r];
    if (!std::isfinite(x[r])) return false;
  }
  return true;
}

// Min and max projection of all vertices of `shape` along unit vector `d`.
void axial_bounds(const TopoDS_Shape &shape, const gp_Vec &d, double &tmin, double &tmax) {
  tmin = std::numeric_limits<double>::infinity();
  tmax = -std::numeric_limits<double>::infinity();
  for (TopExp_Explorer ex(shape, TopAbs_VERTEX); ex.More(); ex.Next()) {
    gp_Pnt p = BRep_Tool::Pnt(TopoDS::Vertex(ex.Current()));
    double t = gp_Vec(p.XYZ()).Dot(d);
    if (t < tmin) tmin = t;
    if (t > tmax) tmax = t;
  }
}

// Distance from a 3D point to a face.
double point_to_face_dist(const gp_Pnt &p, const TopoDS_Face &f) {
  TopoDS_Vertex v = BRepBuilderAPI_MakeVertex(p).Vertex();
  BRepExtrema_DistShapeShape dist(v, f);
  if (!dist.IsDone() || dist.NbSolution() == 0) return std::numeric_limits<double>::infinity();
  return dist.Value();
}

// Build a clamped B-spline surface whose poles are the grid points directly
// (convex hull property guarantees z > 0 everywhere whenever all heights > 0).
Handle(Geom_BSplineSurface) build_clamped_bspline_grid(double width, double depth, uint32_t rows,
                                                       uint32_t cols,
                                                       rust::Slice<const double> heights) {
  const int nu = static_cast<int>(cols);
  const int nv = static_cast<int>(rows);
  const int du = std::min(3, nu - 1);
  const int dv = std::min(3, nv - 1);
  const double dx = width / static_cast<double>(cols - 1);
  const double dy = depth / static_cast<double>(rows - 1);

  TColgp_Array2OfPnt poles(1, nu, 1, nv);
  for (int r = 0; r < nv; ++r) {
    for (int c = 0; c < nu; ++c) {
      poles.SetValue(c + 1, r + 1,
                     gp_Pnt(c * dx, r * dy, heights[static_cast<size_t>(r) * cols + c]));
    }
  }

  auto make_knots = [](int n, int deg, double len, TColStd_Array1OfReal &knots,
                       TColStd_Array1OfInteger &mults) {
    int nk = n - deg + 1;
    knots = TColStd_Array1OfReal(1, nk);
    mults = TColStd_Array1OfInteger(1, nk);
    for (int i = 1; i <= nk; ++i) {
      double t = (nk == 1) ? 0.0 : len * static_cast<double>(i - 1) / static_cast<double>(nk - 1);
      knots.SetValue(i, t);
      mults.SetValue(i, (i == 1 || i == nk) ? (deg + 1) : 1);
    }
  };

  TColStd_Array1OfReal uknots, vknots;
  TColStd_Array1OfInteger umults, vmults;
  make_knots(nu, du, width, uknots, umults);
  make_knots(nv, dv, depth, vknots, vmults);
  return new Geom_BSplineSurface(poles, uknots, vknots, umults, vmults, du, dv);
}

// Run BRepFilletAPI_MakeFillet on `edges` of `s` with `radius`, with ShapeFix
// fallback on a private copy if needed (mirrors ops.cpp op_fillet).
bool run_edge_fillet(const TopoDS_Shape &s, const std::vector<TopoDS_Edge> &edges, double radius,
                     OpOut &out, std::string &err_msg) {
  std::lock_guard<std::mutex> blend(blend_mutex());
  if (edges.empty()) {
    err_msg = "no edges to fillet";
    return false;
  }
  auto emap = map_of(s, TopAbs_EDGE);
  std::vector<uint32_t> eidx;
  eidx.reserve(edges.size());
  for (const auto &e : edges) {
    int k = emap.FindIndex(e);
    if (k > 0) eidx.push_back(static_cast<uint32_t>(k - 1));
  }
  if (eidx.empty()) {
    err_msg = "fillet edges not found on shape";
    return false;
  }

  try {
    BRepFilletAPI_MakeFillet mf(s);
    for (uint32_t idx : eidx) mf.Add(radius, TopoDS::Edge(emap(static_cast<int>(idx) + 1)));
    mf.Build();
    if (mf.IsDone() && BRepCheck_Analyzer(mf.Shape()).IsValid()) {
      auto h = hist_of(mf);
      out = finish_op(&h, {s}, mf.Shape());
      return true;
    }
  } catch (const Standard_Failure &e) {
    err_msg = e.GetMessageString() ? e.GetMessageString() : "OCCT fillet exception";
  }

  // Retry on private copy + ShapeFix if raw fillet was invalid.
  try {
    TopoDS_Shape in = private_copy(s);
    auto cmap = map_of(in, TopAbs_EDGE);
    BRepFilletAPI_MakeFillet again(in);
    for (uint32_t idx : eidx) again.Add(radius, TopoDS::Edge(cmap(static_cast<int>(idx) + 1)));
    again.Build();
    if (!again.IsDone()) {
      err_msg = "fillet failed (radius too large for the adjacent faces?)";
      return false;
    }
    Handle(ShapeFix_Shape) sf = new ShapeFix_Shape(again.Shape());
    Handle(ShapeBuild_ReShape) ctx = new ShapeBuild_ReShape();
    sf->SetContext(ctx);
    sf->Perform();
    TopoDS_Shape fixed = sf->Shape();
    if (fixed.IsNull() || !BRepCheck_Analyzer(fixed).IsValid()) {
      err_msg = "fillet produced an invalid shape";
      return false;
    }
    BRepFilletAPI_MakeFillet *a = &again;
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
    Hist h{
        [a, ctx, through](const TopoDS_Shape &x) {
          TopTools_ListOfShape m = a->Modified(x);
          if (m.IsEmpty() && ctx->Value(x).IsSame(x)) return m;
          if (m.IsEmpty() && !a->IsDeleted(x)) m.Append(x);
          return through(m);
        },
        [a, through](const TopoDS_Shape &x) { return through(a->Generated(x)); },
        [a, ctx](const TopoDS_Shape &x) {
          return static_cast<bool>(a->IsDeleted(x)) || ctx->Value(x).IsNull();
        },
    };
    out = finish_op(&h, {in}, fixed);
    return true;
  } catch (const Standard_Failure &e) {
    err_msg = e.GetMessageString() ? e.GetMessageString() : "OCCT fillet exception";
    return false;
  }
}

// Unify co-cylindrical / coplanar split faces produced by a boolean (e.g. a full-round
// cylinder split along the apex tangent line on `middle`) while composing topology history.
template <class Algo>
OpOut finish_unified(Algo &algo, const TopoDS_Shape &in, const TopoDS_Shape &raw) {
  ShapeUpgrade_UnifySameDomain u(raw, Standard_True, Standard_True, Standard_False);
  u.Build();
  TopoDS_Shape uni = u.Shape();
  Handle(BRepTools_History) uh = u.History();
  if (!uni.IsNull() && !uh.IsNull() && BRepCheck_Analyzer(uni).IsValid() &&
      count_solids(uni) == count_solids(raw)) {
    double v0 = shape_volume(raw);
    double v1 = shape_volume(uni);
    if (v0 > 0.0 && std::fabs(v1 - v0) <= 0.001 * v0) {
      Algo *ap = &algo;
      auto rmap_f = map_of(raw, TopAbs_FACE);
      auto rmap_e = map_of(raw, TopAbs_EDGE);
      auto push_u = [uh](const TopoDS_Shape &m, TopTools_ListOfShape &dst) {
        if (uh->IsRemoved(m)) return;
        const TopTools_ListOfShape &m2 = uh->Modified(m);
        if (!m2.IsEmpty()) {
          for (TopTools_ListIteratorOfListOfShape it(m2); it.More(); it.Next())
            dst.Append(it.Value());
        } else {
          dst.Append(m);
        }
      };
      Hist h{
          [ap, rmap_f, rmap_e, push_u](const TopoDS_Shape &x) {
            TopTools_ListOfShape out;
            if (ap->IsDeleted(x)) return out;
            TopTools_ListOfShape mid = ap->Modified(x);
            if (mid.IsEmpty()) {
              const auto &rm = (x.ShapeType() == TopAbs_FACE) ? rmap_f : rmap_e;
              if (rm.FindIndex(x) > 0) mid.Append(x);
            }
            for (TopTools_ListIteratorOfListOfShape it(mid); it.More(); it.Next())
              push_u(it.Value(), out);
            return out;
          },
          [ap, push_u](const TopoDS_Shape &x) {
            TopTools_ListOfShape out;
            for (TopTools_ListIteratorOfListOfShape it(ap->Generated(x)); it.More(); it.Next())
              push_u(it.Value(), out);
            return out;
          },
          [ap, uh](const TopoDS_Shape &x) {
            return static_cast<bool>(ap->IsDeleted(x)) || static_cast<bool>(uh->IsRemoved(x));
          },
      };
      return finish_op(&h, {in}, uni);
    }
  }
  auto h = hist_of(algo);
  return finish_op(&h, {in}, raw);
}

// Build a 3D point from 2D cross-section coordinates (u_coord, v_coord) at axial position `t`.
gp_Pnt from_uvt(const gp_Vec &u, const gp_Vec &v, const gp_Vec &d, double uc, double vc, double t) {
  gp_Vec p = u * uc + v * vc + d * t;
  return gp_Pnt(p.X(), p.Y(), p.Z());
}

// Build a closed wire from a sequence of 3D straight segments plus a final circular arc
// from the last point through `arc_mid` back to the first point.
TopoDS_Face make_poly_arc_face(const std::vector<gp_Pnt> &pts, const gp_Pnt &arc_mid,
                               const gp_Dir &plane_normal) {
  if (pts.size() < 2) raise(kFailed, "invalid profile for blend tool");
  std::vector<TopoDS_Vertex> verts;
  verts.reserve(pts.size());
  for (const auto &p : pts) verts.push_back(BRepBuilderAPI_MakeVertex(p).Vertex());

  BRepBuilderAPI_MakeWire mw;
  for (size_t i = 0; i + 1 < pts.size(); ++i) {
    BRepBuilderAPI_MakeEdge me(verts[i], verts[i + 1]);
    if (!me.IsDone()) raise(kFailed, "failed to construct blend profile edge");
    mw.Add(me.Edge());
  }
  GC_MakeArcOfCircle arc(pts.back(), arc_mid, pts.front());
  if (!arc.IsDone()) raise(kFailed, "failed to construct blend profile arc");
  BRepBuilderAPI_MakeEdge me_arc(arc.Value(), verts.back(), verts.front());
  if (!me_arc.IsDone()) raise(kFailed, "failed to construct blend profile arc edge");
  mw.Add(me_arc.Edge());
  if (!mw.IsDone()) raise(kFailed, "failed to construct blend profile wire");

  gp_Pln pln(pts.front(), plane_normal);
  BRepBuilderAPI_MakeFace mf(pln, mw.Wire(), Standard_True);
  if (!mf.IsDone()) raise(kFailed, "failed to construct blend profile face");
  return mf.Face();
}

} // namespace

// ------------------------------------------------------------------ height_field_slab

SharedShape make_height_field_slab(double width, double depth, uint32_t rows, uint32_t cols,
                                   rust::Slice<const double> heights) {
  if (!std::isfinite(width) || !(width > 1e-6))
    raise(kInvalid, "height_field_slab width must be > 0");
  if (!std::isfinite(depth) || !(depth > 1e-6))
    raise(kInvalid, "height_field_slab depth must be > 0");
  if (rows < 2 || cols < 2)
    raise(kInvalid, "height_field_slab requires at least a 2x2 height grid");
  const size_t expected = static_cast<size_t>(rows) * static_cast<size_t>(cols);
  if (heights.size() != expected)
    raise(kInvalid, "height_field_slab heights length (" + std::to_string(heights.size()) +
                        ") does not match rows*cols (" + std::to_string(expected) + ")");
  for (size_t i = 0; i < heights.size(); ++i) {
    if (!std::isfinite(heights[i]) || !(heights[i] > 1e-6))
      raise(kInvalid, "height_field_slab heights must all be finite and > 0");
  }

  // 1. Build smooth top B-spline surface over [0, width] x [0, depth].
  // heights[r * cols + c] = z(x_c, y_r) where x_c in [0, width], y_r in [0, depth].
  Handle(Geom_BSplineSurface) top_surf;
  const double dx = width / static_cast<double>(cols - 1);
  const double dy = depth / static_cast<double>(rows - 1);

  if (rows >= 3 && cols >= 3) {
    TColStd_Array2OfReal zpts(1, static_cast<int>(cols), 1, static_cast<int>(rows));
    for (uint32_t r = 0; r < rows; ++r) {
      for (uint32_t c = 0; c < cols; ++c) {
        zpts.SetValue(static_cast<int>(c) + 1, static_cast<int>(r) + 1,
                      heights[static_cast<size_t>(r) * cols + c]);
      }
    }
    try {
      GeomAPI_PointsToBSplineSurface bsp;
      bsp.Interpolate(zpts, 0.0, dx, 0.0, dy);
      if (bsp.IsDone()) {
        Handle(Geom_BSplineSurface) cand = bsp.Surface();
        // Verify that cubic interpolation did not dip to or below z = 0.
        double u1, u2, v1, v2;
        cand->Bounds(u1, u2, v1, v2);
        bool positive = true;
        const int su = std::max(16, static_cast<int>(cols) * 4);
        const int sv = std::max(16, static_cast<int>(rows) * 4);
        for (int iv = 0; iv <= sv && positive; ++iv) {
          double v = v1 + (v2 - v1) * static_cast<double>(iv) / sv;
          for (int iu = 0; iu <= su; ++iu) {
            double u = u1 + (u2 - u1) * static_cast<double>(iu) / su;
            if (cand->Value(u, v).Z() <= 1e-6) {
              positive = false;
              break;
            }
          }
        }
        if (positive) top_surf = cand;
      }
    } catch (const Standard_Failure &) {
      // Fall through to convex-hull clamped B-spline surface.
    }
  }
  if (top_surf.IsNull()) {
    top_surf = build_clamped_bspline_grid(width, depth, rows, cols, heights);
  }

  double u1, u2, v1, v2;
  top_surf->Bounds(u1, u2, v1, v2);

  // 2. Corner vertices (bottom at z = 0, top evaluated on exact surface corners).
  gp_Pnt pb00(0.0, 0.0, 0.0);
  gp_Pnt pb10(width, 0.0, 0.0);
  gp_Pnt pb11(width, depth, 0.0);
  gp_Pnt pb01(0.0, depth, 0.0);

  gp_Pnt pt00 = top_surf->Value(u1, v1);
  gp_Pnt pt10 = top_surf->Value(u2, v1);
  gp_Pnt pt11 = top_surf->Value(u2, v2);
  gp_Pnt pt01 = top_surf->Value(u1, v2);

  TopoDS_Vertex vb00 = BRepBuilderAPI_MakeVertex(pb00).Vertex();
  TopoDS_Vertex vb10 = BRepBuilderAPI_MakeVertex(pb10).Vertex();
  TopoDS_Vertex vb11 = BRepBuilderAPI_MakeVertex(pb11).Vertex();
  TopoDS_Vertex vb01 = BRepBuilderAPI_MakeVertex(pb01).Vertex();

  TopoDS_Vertex vt00 = BRepBuilderAPI_MakeVertex(pt00).Vertex();
  TopoDS_Vertex vt10 = BRepBuilderAPI_MakeVertex(pt10).Vertex();
  TopoDS_Vertex vt11 = BRepBuilderAPI_MakeVertex(pt11).Vertex();
  TopoDS_Vertex vt01 = BRepBuilderAPI_MakeVertex(pt01).Vertex();

  // Bottom edges (CCW viewed from +Z).
  TopoDS_Edge eb_front = BRepBuilderAPI_MakeEdge(vb00, vb10).Edge();
  TopoDS_Edge eb_right = BRepBuilderAPI_MakeEdge(vb10, vb11).Edge();
  TopoDS_Edge eb_back = BRepBuilderAPI_MakeEdge(vb11, vb01).Edge();
  TopoDS_Edge eb_left = BRepBuilderAPI_MakeEdge(vb01, vb00).Edge();

  // Vertical corner edges (bottom -> top).
  TopoDS_Edge ev00 = BRepBuilderAPI_MakeEdge(vb00, vt00).Edge();
  TopoDS_Edge ev10 = BRepBuilderAPI_MakeEdge(vb10, vt10).Edge();
  TopoDS_Edge ev11 = BRepBuilderAPI_MakeEdge(vb11, vt11).Edge();
  TopoDS_Edge ev01 = BRepBuilderAPI_MakeEdge(vb01, vt01).Edge();

  // Exact 4 boundary iso-curves of the top B-spline surface.
  Handle(Geom_Curve) c_front = top_surf->VIso(v1); // u: u1 -> u2 (t00 -> t10)
  Handle(Geom_Curve) c_right = top_surf->UIso(u2); // v: v1 -> v2 (t10 -> t11)
  Handle(Geom_Curve) c_back = top_surf->VIso(v2);  // u: u1 -> u2 (t01 -> t11)
  Handle(Geom_Curve) c_left = top_surf->UIso(u1);  // v: v1 -> v2 (t00 -> t01)

  TopoDS_Edge et_front = BRepBuilderAPI_MakeEdge(c_front, vt00, vt10, u1, u2).Edge();
  TopoDS_Edge et_right = BRepBuilderAPI_MakeEdge(c_right, vt10, vt11, v1, v2).Edge();
  TopoDS_Edge et_back = BRepBuilderAPI_MakeEdge(c_back, vt01, vt11, u1, u2).Edge();
  TopoDS_Edge et_left = BRepBuilderAPI_MakeEdge(c_left, vt00, vt01, v1, v2).Edge();

  // 3. Construct the 6 faces: bottom, top, front, right, back, left.
  // Bottom face: z = 0, outward normal -Z.
  BRepBuilderAPI_MakeWire wb_bot;
  wb_bot.Add(TopoDS::Edge(eb_left.Reversed()));
  wb_bot.Add(TopoDS::Edge(eb_back.Reversed()));
  wb_bot.Add(TopoDS::Edge(eb_right.Reversed()));
  wb_bot.Add(TopoDS::Edge(eb_front.Reversed()));
  gp_Pln pln_bot(gp_Ax3(pb00, gp_Dir(0, 0, -1), gp_Dir(1, 0, 0)));
  TopoDS_Face f_bot = BRepBuilderAPI_MakeFace(pln_bot, wb_bot.Wire(), Standard_True).Face();

  // Top face: B-spline surface bounded on [u1, u2] x [v1, v2].
  TopoDS_Face f_top = BRepBuilderAPI_MakeFace(top_surf, u1, u2, v1, v2, 1e-6).Face();

  // Front face: y = 0, outward normal -Y.
  BRepBuilderAPI_MakeWire w_front;
  w_front.Add(eb_front);
  w_front.Add(ev10);
  w_front.Add(TopoDS::Edge(et_front.Reversed()));
  w_front.Add(TopoDS::Edge(ev00.Reversed()));
  gp_Pln pln_front(gp_Ax3(pb00, gp_Dir(0, -1, 0), gp_Dir(1, 0, 0)));
  TopoDS_Face f_front = BRepBuilderAPI_MakeFace(pln_front, w_front.Wire(), Standard_True).Face();

  // Right face: x = width, outward normal +X.
  BRepBuilderAPI_MakeWire w_right;
  w_right.Add(eb_right);
  w_right.Add(ev11);
  w_right.Add(TopoDS::Edge(et_right.Reversed()));
  w_right.Add(TopoDS::Edge(ev10.Reversed()));
  gp_Pln pln_right(gp_Ax3(pb10, gp_Dir(1, 0, 0), gp_Dir(0, 1, 0)));
  TopoDS_Face f_right = BRepBuilderAPI_MakeFace(pln_right, w_right.Wire(), Standard_True).Face();

  // Back face: y = depth, outward normal +Y.
  BRepBuilderAPI_MakeWire w_back;
  w_back.Add(eb_back);
  w_back.Add(ev01);
  w_back.Add(et_back);
  w_back.Add(TopoDS::Edge(ev11.Reversed()));
  gp_Pln pln_back(gp_Ax3(pb01, gp_Dir(0, 1, 0), gp_Dir(-1, 0, 0)));
  TopoDS_Face f_back = BRepBuilderAPI_MakeFace(pln_back, w_back.Wire(), Standard_True).Face();

  // Left face: x = 0, outward normal -X.
  BRepBuilderAPI_MakeWire w_left;
  w_left.Add(eb_left);
  w_left.Add(ev00);
  w_left.Add(et_left);
  w_left.Add(TopoDS::Edge(ev01.Reversed()));
  gp_Pln pln_left(gp_Ax3(pb00, gp_Dir(-1, 0, 0), gp_Dir(0, -1, 0)));
  TopoDS_Face f_left = BRepBuilderAPI_MakeFace(pln_left, w_left.Wire(), Standard_True).Face();

  // 4. Sew into a closed shell -> solid -> orient & fix.
  BRepBuilderAPI_Sewing sewer(1e-5);
  sewer.Add(f_bot);
  sewer.Add(f_top);
  sewer.Add(f_front);
  sewer.Add(f_right);
  sewer.Add(f_back);
  sewer.Add(f_left);
  sewer.Perform();

  TopoDS_Shape sewn = sewer.SewedShape();
  if (sewn.IsNull() || sewer.NbFreeEdges() > 0)
    raise(kFailed, "height_field_slab failed to sew into a closed shell");

  TopoDS_Shell shell;
  if (sewn.ShapeType() == TopAbs_SHELL) {
    shell = TopoDS::Shell(sewn);
  } else {
    TopExp_Explorer ex(sewn, TopAbs_SHELL);
    if (!ex.More()) raise(kFailed, "height_field_slab sewing produced no shell");
    shell = TopoDS::Shell(ex.Current());
  }

  BRepBuilderAPI_MakeSolid ms(shell);
  if (!ms.IsDone()) raise(kFailed, "height_field_slab failed to construct solid from shell");
  TopoDS_Solid solid = ms.Solid();
  BRepLib::OrientClosedSolid(solid);

  if (shape_volume(solid) < 0.0) solid.Reverse();

  if (!BRepCheck_Analyzer(solid).IsValid()) {
    ShapeFix_Solid sfs(solid);
    sfs.Perform();
    TopoDS_Shape fixed = sfs.Solid();
    if (!fixed.IsNull() && fixed.ShapeType() == TopAbs_SOLID) {
      solid = TopoDS::Solid(fixed);
      BRepLib::OrientClosedSolid(solid);
      if (shape_volume(solid) < 0.0) solid.Reverse();
    }
  }

  if (!(shape_volume(solid) > 0.0) || !BRepCheck_Analyzer(solid).IsValid())
    raise(kFailed, "height_field_slab produced an invalid solid");

  return wrap(solid);
}

// ------------------------------------------------------------------ full_round_fillet

OpOut op_full_round_fillet(const TopoDS_Shape &s, uint32_t side_a, uint32_t middle,
                           uint32_t side_b) {
  require(s, "shape");
  if (side_a == middle || side_b == middle || side_a == side_b)
    raise(kInvalid, "full_round requires three distinct faces (side_a, middle, side_b)");

  auto fmap = map_of(s, TopAbs_FACE);
  TopoDS_Face fa = TopoDS::Face(nth(fmap, side_a, "side_a face"));
  TopoDS_Face fm = TopoDS::Face(nth(fmap, middle, "middle face"));
  TopoDS_Face fb = TopoDS::Face(nth(fmap, side_b, "side_b face"));

  TopTools_IndexedDataMapOfShapeListOfShape ef;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, ef);

  auto edges_a = shared_edges(ef, fm, fa);
  auto edges_b = shared_edges(ef, fm, fb);
  if (edges_a.empty() || edges_b.empty())
    raise(kInvalid,
          "full_round requires middle face to share edges with both side_a and side_b");

  // 1. Exact 3-plane tangency path (handles parallel, symmetric tapered, and asymmetric
  //    angled ribs, both convex caps and concave U-slots).
  gp_Pnt pa, pm, pb;
  gp_Dir na, nm, nb;
  if (face_plane_outward(fa, pa, na) && face_plane_outward(fm, pm, nm) &&
      face_plane_outward(fb, pb, nb)) {
    gp_Vec va(na), vm(nm), vb(nb);
    gp_Vec da = va.Crossed(vm);
    gp_Vec db = vm.Crossed(vb);
    if (da.Magnitude() > 1e-6 && db.Magnitude() > 1e-6) {
      gp_Vec d = da.Normalized();
      // Check all three plane normals are perpendicular to the common axis `d`.
      if (std::fabs(d.Dot(vb)) < 1e-4) {
        gp_Vec v = vm; // unit normal of middle face
        gp_Vec u = d.Crossed(v).Normalized();

        double ca = va.Dot(gp_Vec(pa.XYZ()));
        double cm = vm.Dot(gp_Vec(pm.XYZ()));
        double cb = vb.Dot(gp_Vec(pb.XYZ()));

        // Solve n_i . (u_c * u + v_c * v) + R = c_i
        // R > 0 => convex full round (removes corner material outside cylinder)
        // R < 0 => concave full round (adds filler material inside cylinder)
        double A[3][3] = {
            {va.Dot(u), va.Dot(v), 1.0},
            {vm.Dot(u), vm.Dot(v), 1.0},
            {vb.Dot(u), vb.Dot(v), 1.0},
        };
        double rhs[3] = {ca, cm, cb};
        double sol[3] = {0.0, 0.0, 0.0};
        if (solve_3x3(A, rhs, sol) && std::fabs(sol[2]) > 1e-6) {
          const double uc = sol[0];
          const double vc = sol[1];
          const double R_signed = sol[2];
          const double R = std::fabs(R_signed);
          const bool convex = R_signed > 0.0;

          // Compute axial extent of middle face along `d`, and overall shape bounds.
          double m_tmin, m_tmax, s_tmin, s_tmax;
          axial_bounds(fm, d, m_tmin, m_tmax);
          axial_bounds(s, d, s_tmin, s_tmax);
          const double span = m_tmax - m_tmin;

          if (span > 1e-6) {
            const double tmid = 0.5 * (m_tmin + m_tmax);
            const double sgn = convex ? 1.0 : -1.0;

            // Exact tangent points in the cross-section plane (u, v).
            double tau = uc + sgn * R * va.Dot(u), tav = vc + sgn * R * va.Dot(v);
            double tmu = uc + sgn * R * vm.Dot(u), tmv = vc + sgn * R * vm.Dot(v);
            double tbu = uc + sgn * R * vb.Dot(u), tbv = vc + sgn * R * vb.Dot(v);

            gp_Pnt pt_a_mid = from_uvt(u, v, d, tau, tav, tmid);
            gp_Pnt pt_b_mid = from_uvt(u, v, d, tbu, tbv, tmid);
            double dist_a = point_to_face_dist(pt_a_mid, fa);
            double dist_b = point_to_face_dist(pt_b_mid, fb);

            // Check the tangent lines actually lie on side_a and side_b (not off a too-short wall).
            if (dist_a > 1e-2 || dist_b > 1e-2) {
              raise(kFailed,
                    "full_round radius (" + std::to_string(R) +
                        " mm) does not fit on the side faces (tangent line lies outside side_a or side_b)");
            }

            // Intersections of (side_a, middle) and (middle, side_b) in 2D.
            double au, av, bu, bv;
            bool ok_corners =
                solve_2x2(va.Dot(u), va.Dot(v), vm.Dot(u), vm.Dot(v), ca, cm, au, av) &&
                solve_2x2(vb.Dot(u), vb.Dot(v), vm.Dot(u), vm.Dot(v), cb, cm, bu, bv);

            if (ok_corners) {
              // Extend past ends ONLY when middle reaches the global boundary of the shape
              // along `d` (avoids coplanar cap ambiguity on free ends while never cutting
              // into a perpendicular wall at an attached end).
              const double pad = std::max(0.2 * R, 0.5);
              double t0 = (m_tmin <= s_tmin + 1e-4) ? (m_tmin - pad) : m_tmin;
              double t1 = (m_tmax >= s_tmax - 1e-4) ? (m_tmax + pad) : m_tmax;
              gp_Dir d_dir(d);

              if (convex) {
                const double delta = std::max(0.2 * R, 1.0);
                double p1u = tau + delta * va.Dot(u), p1v = tav + delta * va.Dot(v);
                double p4u = tbu + delta * vb.Dot(u), p4v = tbv + delta * vb.Dot(v);
                double p2u, p2v, p3u, p3v;
                bool ok_off =
                    solve_2x2(va.Dot(u), va.Dot(v), vm.Dot(u), vm.Dot(v), ca + delta, cm + delta,
                              p2u, p2v) &&
                    solve_2x2(vb.Dot(u), vb.Dot(v), vm.Dot(u), vm.Dot(v), cb + delta, cm + delta,
                              p3u, p3v);
                if (ok_off) {
                  std::vector<gp_Pnt> pts = {
                      from_uvt(u, v, d, tau, tav, t0),
                      from_uvt(u, v, d, p1u, p1v, t0),
                      from_uvt(u, v, d, p2u, p2v, t0),
                      from_uvt(u, v, d, p3u, p3v, t0),
                      from_uvt(u, v, d, p4u, p4v, t0),
                      from_uvt(u, v, d, tbu, tbv, t0),
                  };
                  gp_Pnt arc_mid = from_uvt(u, v, d, tmu, tmv, t0);
                  TopoDS_Face prof = make_poly_arc_face(pts, arc_mid, d_dir);
                  BRepPrimAPI_MakePrism prism(prof, d * (t1 - t0));
                  if (prism.IsDone()) {
                    const TopoDS_Shape in = private_copy(s);
                    BRepAlgoAPI_Cut cut(in, prism.Shape());
                    cut.Build();
                    if (cut.IsDone() && !cut.HasErrors() &&
                        BRepCheck_Analyzer(cut.Shape()).IsValid()) {
                      TopoDS_Shape res = cut.Shape();
                      double v0 = shape_volume(in);
                      double v1 = shape_volume(res);
                      if (count_solids(res) == count_solids(in) && v1 > 0.0 && v1 < v0) {
                        return finish_unified(cut, in, res);
                      }
                    }
                  }
                }
              } else {
                // Concave full round: fuse exact corner filler inside the U-slot.
                double t0_in = m_tmin;
                double t1_in = m_tmax;
                std::vector<gp_Pnt> pts = {
                    from_uvt(u, v, d, tau, tav, t0_in),
                    from_uvt(u, v, d, au, av, t0_in),
                    from_uvt(u, v, d, bu, bv, t0_in),
                    from_uvt(u, v, d, tbu, tbv, t0_in),
                };
                gp_Pnt arc_mid = from_uvt(u, v, d, tmu, tmv, t0_in);
                TopoDS_Face prof = make_poly_arc_face(pts, arc_mid, d_dir);
                BRepPrimAPI_MakePrism prism(prof, d * (t1_in - t0_in));
                if (prism.IsDone()) {
                  const TopoDS_Shape in = private_copy(s);
                  BRepAlgoAPI_Fuse fuse(in, prism.Shape());
                  fuse.Build();
                  if (fuse.IsDone() && !fuse.HasErrors() &&
                      BRepCheck_Analyzer(fuse.Shape()).IsValid()) {
                    TopoDS_Shape res = fuse.Shape();
                    double v0 = shape_volume(in);
                    double v1 = shape_volume(res);
                    if (count_solids(res) == count_solids(in) && v1 > v0) {
                      return finish_unified(fuse, in, res);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // 2. General fallback: estimate radius as half the distance between edges_a and edges_b
  //    and try BRepFilletAPI_MakeFillet on both edge sets.
  BRepExtrema_DistShapeShape dist_ab(edges_a.front(), edges_b.front());
  if (!dist_ab.IsDone() || dist_ab.NbSolution() == 0)
    raise(kFailed, "full_round could not measure width across middle face");
  double half_w = 0.5 * dist_ab.Value();
  if (!(half_w > 1e-6)) raise(kFailed, "full_round middle face has zero width");

  std::vector<TopoDS_Edge> all_edges = edges_a;
  all_edges.insert(all_edges.end(), edges_b.begin(), edges_b.end());

  OpOut out{};
  std::string err;
  for (double factor : {1.0, 1.0 - 1e-4, 1.0 - 1e-3}) {
    if (run_edge_fillet(s, all_edges, half_w * factor, out, err)) return out;
  }
  raise(kFailed, "full_round fillet failed: " + err);
}

// ------------------------------------------------------------------ face_fillet

OpOut op_face_fillet(const TopoDS_Shape &s, uint32_t face_a, uint32_t face_b, double radius) {
  require(s, "shape");
  if (face_a == face_b) raise(kInvalid, "face_fillet requires two distinct faces");
  if (!std::isfinite(radius) || !(radius > 1e-9))
    raise(kInvalid, "face_fillet radius must be > 0");

  auto fmap = map_of(s, TopAbs_FACE);
  TopoDS_Face fa = TopoDS::Face(nth(fmap, face_a, "face_a"));
  TopoDS_Face fb = TopoDS::Face(nth(fmap, face_b, "face_b"));

  TopTools_IndexedDataMapOfShapeListOfShape ef;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, ef);

  // 1. Direct case: face_a and face_b already share one or more edges.
  auto direct_edges = shared_edges(ef, fa, fb);
  if (!direct_edges.empty()) {
    OpOut out{};
    std::string err;
    if (!run_edge_fillet(s, direct_edges, radius, out, err))
      raise(kFailed, "face_fillet failed: " + err);
    return out;
  }

  // 2. Non-adjacent case: find intermediate bridge face(s) (chamfer / fillet / strip)
  //    separating face_a and face_b, excluding perpendicular end walls.
  gp_Pnt pa, pb;
  gp_Dir na, nb;
  const bool both_planar = face_plane_outward(fa, pa, na) && face_plane_outward(fb, pb, nb);
  gp_Vec d_virt(0, 0, 0);
  bool has_axis = false;
  if (both_planar) {
    gp_Vec c = gp_Vec(na).Crossed(gp_Vec(nb));
    if (c.Magnitude() > 1e-6) {
      d_virt = c.Normalized();
      has_axis = true;
    }
  }

  gp_Pnt ca_pt, cb_pt;
  gp_Dir ca_n, cb_n;
  const bool have_cn = face_center_normal(fa, ca_pt, ca_n) && face_center_normal(fb, cb_pt, cb_n);

  std::vector<uint32_t> bridge_indices;
  for (int i = 1; i <= fmap.Extent(); ++i) {
    uint32_t idx = static_cast<uint32_t>(i - 1);
    if (idx == face_a || idx == face_b) continue;
    TopoDS_Face fm = TopoDS::Face(fmap(i));
    auto ea = shared_edges(ef, fm, fa);
    auto eb = shared_edges(ef, fm, fb);
    if (ea.empty() || eb.empty()) continue;

    if (has_axis) {
      // Bridge strip edges shared with face_a and face_b must run along the virtual
      // intersection axis `d_virt`, and its plane normal (if planar) must be perpendicular
      // to `d_virt` (rejecting end caps).
      gp_Pnt pm;
      gp_Dir nm;
      if (face_plane_outward(fm, pm, nm)) {
        if (std::fabs(gp_Vec(nm).Dot(d_virt)) > 0.35) continue;
      }
      double align_a = 0.0, align_b = 0.0;
      for (const auto &e : ea) {
        gp_Dir t;
        if (edge_mid_tangent(e, t)) align_a = std::max(align_a, std::fabs(gp_Vec(t).Dot(d_virt)));
      }
      for (const auto &e : eb) {
        gp_Dir t;
        if (edge_mid_tangent(e, t)) align_b = std::max(align_b, std::fabs(gp_Vec(t).Dot(d_virt)));
      }
      if (align_a > 0.7 && align_b > 0.7) bridge_indices.push_back(idx);
    } else if (have_cn) {
      gp_Pnt pm;
      gp_Dir nm;
      if (!face_center_normal(fm, pm, nm)) continue;
      double da = std::fabs(gp_Vec(nm).Dot(gp_Vec(ca_n)));
      double db = std::fabs(gp_Vec(nm).Dot(gp_Vec(cb_n)));
      if (da > 0.15 || db > 0.15) bridge_indices.push_back(idx);
    }
  }

  // 2a. Heal bridge face(s) via BRepAlgoAPI_Defeaturing -> virtual sharp edge -> MakeFillet!
  if (!bridge_indices.empty()) {
    const TopoDS_Shape in = private_copy(s);
    auto cmap = map_of(in, TopAbs_FACE);
    BRepAlgoAPI_Defeaturing defeat;
    defeat.SetShape(in);
    for (uint32_t bi : bridge_indices) defeat.AddFaceToRemove(cmap(static_cast<int>(bi) + 1));
    defeat.SetRunParallel(Standard_False);
    defeat.SetToFillHistory(Standard_True);
    defeat.Build();

    if (defeat.IsDone() && !defeat.HasErrors()) {
      TopoDS_Shape healed = defeat.Shape();
      if (!healed.IsNull() && BRepCheck_Analyzer(healed).IsValid()) {
        auto collect_images = [&](const TopoDS_Shape &orig) -> std::vector<TopoDS_Face> {
          std::vector<TopoDS_Face> imgs;
          const TopTools_ListOfShape &mod = defeat.Modified(orig);
          if (!mod.IsEmpty()) {
            for (TopTools_ListIteratorOfListOfShape it(mod); it.More(); it.Next()) {
              if (it.Value().ShapeType() == TopAbs_FACE)
                imgs.push_back(TopoDS::Face(it.Value()));
            }
          } else if (!defeat.IsDeleted(orig)) {
            auto hmap = map_of(healed, TopAbs_FACE);
            if (hmap.FindIndex(orig) > 0) imgs.push_back(TopoDS::Face(orig));
          }
          return imgs;
        };

        auto imgs_a = collect_images(cmap(static_cast<int>(face_a) + 1));
        auto imgs_b = collect_images(cmap(static_cast<int>(face_b) + 1));

        TopTools_IndexedDataMapOfShapeListOfShape hef;
        TopExp::MapShapesAndAncestors(healed, TopAbs_EDGE, TopAbs_FACE, hef);
        std::vector<TopoDS_Edge> virt_edges;
        for (const auto &ha : imgs_a) {
          for (const auto &hb : imgs_b) {
            auto se = shared_edges(hef, ha, hb);
            for (const auto &e : se) {
              bool dup = false;
              for (const auto &ex : virt_edges)
                if (ex.IsSame(e)) dup = true;
              if (!dup) virt_edges.push_back(e);
            }
          }
        }

        if (!virt_edges.empty()) {
          std::lock_guard<std::mutex> blend(blend_mutex());
          try {
            BRepFilletAPI_MakeFillet mf(healed);
            for (const auto &e : virt_edges) mf.Add(radius, e);
            mf.Build();
            if (mf.IsDone() && BRepCheck_Analyzer(mf.Shape()).IsValid()) {
              TopoDS_Shape final_shape = mf.Shape();
              // Compose history: in -> healed (defeat) -> final_shape (mf).
              BRepAlgoAPI_Defeaturing *dp = &defeat;
              BRepFilletAPI_MakeFillet *mp = &mf;
              auto hmap_f = map_of(healed, TopAbs_FACE);
              auto hmap_e = map_of(healed, TopAbs_EDGE);
              Hist h{
                  [dp, mp, hmap_f, hmap_e](const TopoDS_Shape &x) {
                    TopTools_ListOfShape out_l;
                    if (dp->IsDeleted(x)) return out_l;
                    TopTools_ListOfShape mid = dp->Modified(x);
                    if (mid.IsEmpty()) {
                      const auto &hm = (x.ShapeType() == TopAbs_FACE) ? hmap_f : hmap_e;
                      if (hm.FindIndex(x) > 0) mid.Append(x);
                    }
                    for (TopTools_ListIteratorOfListOfShape it(mid); it.More(); it.Next()) {
                      const TopoDS_Shape &m = it.Value();
                      if (mp->IsDeleted(m)) continue;
                      const TopTools_ListOfShape &m2 = mp->Modified(m);
                      if (!m2.IsEmpty()) {
                        for (TopTools_ListIteratorOfListOfShape it2(m2); it2.More(); it2.Next())
                          out_l.Append(it2.Value());
                      } else {
                        out_l.Append(m);
                      }
                    }
                    return out_l;
                  },
                  [dp, mp](const TopoDS_Shape &x) {
                    TopTools_ListOfShape out_l;
                    for (TopTools_ListIteratorOfListOfShape it(dp->Generated(x)); it.More();
                         it.Next()) {
                      out_l.Append(it.Value());
                    }
                    for (TopTools_ListIteratorOfListOfShape it(mp->Generated(x)); it.More();
                         it.Next()) {
                      out_l.Append(it.Value());
                    }
                    return out_l;
                  },
                  [dp, mp](const TopoDS_Shape &x) {
                    return static_cast<bool>(dp->IsDeleted(x)) ||
                           static_cast<bool>(mp->IsDeleted(x));
                  },
              };
              return finish_op(&h, {in}, final_shape);
            }
          } catch (const Standard_Failure &) {
            // Fall through to analytical rolling-ball construction.
          }
        }
      }
    }
  }

  // 2b. Exact analytical rolling-ball fallback for two non-parallel planar faces:
  //     builds the tangent cylinder of `radius` between `face_a` and `face_b` and cuts
  //     the corner wedge (convex case).
  if (both_planar && has_axis) {
    gp_Vec va(na), vb(nb);
    gp_Vec u = va.Normalized();
    gp_Vec v = d_virt.Crossed(u).Normalized();
    double ca = va.Dot(gp_Vec(pa.XYZ()));
    double cb = vb.Dot(gp_Vec(pb.XYZ()));

    // Virtual intersection point V0 in 2D.
    double v0u, v0v;
    if (solve_2x2(va.Dot(u), va.Dot(v), vb.Dot(u), vb.Dot(v), ca, cb, v0u, v0v)) {
      // Convex rolling ball center C: n_a . C = ca - R, n_b . C = cb - R.
      double cu, cv;
      if (solve_2x2(va.Dot(u), va.Dot(v), vb.Dot(u), vb.Dot(v), ca - radius, cb - radius, cu, cv)) {
        double tau = cu + radius * va.Dot(u), tav = cv + radius * va.Dot(v);
        double tbu = cu + radius * vb.Dot(u), tbv = cv + radius * vb.Dot(v);
        gp_Vec n_mid = (va + vb);
        if (n_mid.Magnitude() > 1e-6) {
          n_mid.Normalize();
          double tmu = cu + radius * n_mid.Dot(u), tmv = cv + radius * n_mid.Dot(v);

          // Axial span: overlap of face_a and face_b along d_virt.
          double a_min, a_max, b_min, b_max, s_min, s_max;
          axial_bounds(fa, d_virt, a_min, a_max);
          axial_bounds(fb, d_virt, b_min, b_max);
          axial_bounds(s, d_virt, s_min, s_max);
          double ov_min = std::max(a_min, b_min);
          double ov_max = std::min(a_max, b_max);

          if (ov_max - ov_min > 1e-6) {
            double pad = std::max(0.2 * radius, 0.5);
            double t0 = (ov_min <= s_min + 1e-4) ? (ov_min - pad) : ov_min;
            double t1 = (ov_max >= s_max - 1e-4) ? (ov_max + pad) : ov_max;

            double delta = std::max(0.2 * radius, 1.0);
            double p1u = tau + delta * va.Dot(u), p1v = tav + delta * va.Dot(v);
            double p3u = tbu + delta * vb.Dot(u), p3v = tbv + delta * vb.Dot(v);
            double p2u, p2v;
            if (solve_2x2(va.Dot(u), va.Dot(v), vb.Dot(u), vb.Dot(v), ca + delta, cb + delta, p2u,
                          p2v)) {
              std::vector<gp_Pnt> pts = {
                  from_uvt(u, v, d_virt, tau, tav, t0),
                  from_uvt(u, v, d_virt, p1u, p1v, t0),
                  from_uvt(u, v, d_virt, p2u, p2v, t0),
                  from_uvt(u, v, d_virt, p3u, p3v, t0),
                  from_uvt(u, v, d_virt, tbu, tbv, t0),
              };
              gp_Pnt arc_mid = from_uvt(u, v, d_virt, tmu, tmv, t0);
              TopoDS_Face prof = make_poly_arc_face(pts, arc_mid, gp_Dir(d_virt));
              BRepPrimAPI_MakePrism prism(prof, d_virt * (t1 - t0));
              if (prism.IsDone()) {
                const TopoDS_Shape in = private_copy(s);
                BRepAlgoAPI_Cut cut(in, prism.Shape());
                cut.Build();
                if (cut.IsDone() && !cut.HasErrors() &&
                    BRepCheck_Analyzer(cut.Shape()).IsValid()) {
                  TopoDS_Shape res = cut.Shape();
                  if (count_solids(res) == count_solids(in) && shape_volume(res) > 0.0) {
                    auto h = hist_of(cut);
                    return finish_op(&h, {in}, res);
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  raise(kFailed, "face_fillet could not roll a fillet of radius " + std::to_string(radius) +
                     " mm between the selected faces");
}

} // namespace gc_occt
