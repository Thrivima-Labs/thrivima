// R7-A: surface modelling (knit, trim support, offset, fill and boundary
// patches, extend, free edges). Declared in gc_occt.h under the R7-A banner;
// the safe Rust API is src/surfaces.rs.
#include "internal.h"

#include <cmath>
#include <functional>
#include <limits>
#include <numeric>
#include <vector>

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <BRepClass_FaceClassifier.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepFill_Filling.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_MakeOffsetShape.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <ShapeAnalysis_Surface.hxx>
#include <ShapeAnalysis_FreeBounds.hxx>
#include <ShapeFix_Face.hxx>
#include <TopTools_HSequenceOfShape.hxx>
#include <Geom_RectangularTrimmedSurface.hxx>
#include <GeomConvert.hxx>
#include <GeomLib.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_Surface.hxx>
#include <Geom2d_Curve.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <gp_Pnt2d.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>

namespace gc_occt {

namespace {

// Same record layout as ops.cpp's history (kept apart so the R7 surface code
// merges without touching the shared translation unit).
using ListFn = std::function<TopTools_ListOfShape(const TopoDS_Shape &)>;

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

rust::Vec<HistoryRecord> history(const ListFn &modified, const ListFn &generated,
                                 const std::vector<TopoDS_Shape> &inputs, const TopoDS_Shape &result) {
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
        if (modified) index_into(modified(x), kinds[kind], rmap, r.modified);
        if (generated) {
          TopTools_ListOfShape gen = generated(x);
          index_into(gen, TopAbs_FACE, rf, r.generated_faces);
          index_into(gen, TopAbs_EDGE, re, r.generated_edges);
        }
        if (r.modified.empty()) {
          int j = rmap.FindIndex(x);
          if (j > 0) {
            r.unchanged = true;
            r.modified.push_back(static_cast<uint32_t>(j - 1));
          } else {
            r.deleted = r.generated_faces.empty() && r.generated_edges.empty();
          }
        }
        out.push_back(std::move(r));
      }
    }
  }
  return out;
}

OpOut finish_op(const ListFn &modified, const ListFn &generated, const std::vector<TopoDS_Shape> &inputs,
                const TopoDS_Shape &result) {
  if (result.IsNull()) raise(kFailed, "operation produced an empty result");
  OpOut o{};
  o.shape = wrap(result);
  o.history = history(modified, generated, inputs, result);
  return o;
}

TopoDS_Shape deep_copy(const TopoDS_Shape &s) {
  BRepBuilderAPI_Copy c(s, Standard_True, Standard_False);
  if (!c.IsDone()) raise(kFailed, "could not copy the input shape");
  return c.Shape();
}

gp_Pnt edge_mid(const TopoDS_Edge &e) {
  BRepAdaptor_Curve c(e);
  return c.Value(0.5 * (c.FirstParameter() + c.LastParameter()));
}

double point_distance(const TopoDS_Shape &s, const gp_Pnt &p) {
  TopoDS_Vertex v = BRepBuilderAPI_MakeVertex(p).Vertex();
  BRepExtrema_DistShapeShape d(v, s);
  if (!d.IsDone() || d.NbSolution() == 0) return std::numeric_limits<double>::infinity();
  return d.Value();
}

// Unit normal of `face` at (u, v), following the face's orientation.
bool face_normal(const TopoDS_Face &face, double u, double v, gp_Pnt &p, gp_Dir &n) {
  BRepAdaptor_Surface s(face, Standard_False);
  BRepLProp_SLProps props(s, u, v, 1, 1e-9);
  p = props.Value();
  if (!props.IsNormalDefined()) return false;
  n = props.Normal();
  if (face.Orientation() == TopAbs_REVERSED) n.Reverse();
  return true;
}

// Edges of `s` with exactly one face, that are neither seams nor degenerate:
// the open boundary of a surface.
std::vector<int> free_edge_ids(const TopoDS_Shape &s, const TopTools_IndexedMapOfShape &edges) {
  TopTools_IndexedDataMapOfShapeListOfShape anc;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, anc);
  std::vector<int> out;
  for (int i = 1; i <= edges.Extent(); ++i) {
    const TopoDS_Edge &e = TopoDS::Edge(edges(i));
    if (BRep_Tool::Degenerated(e)) continue;
    const TopTools_ListOfShape *l = anc.Seek(e);
    if (l == nullptr) continue;
    TopTools_IndexedMapOfShape faces;
    for (TopTools_ListIteratorOfListOfShape it(*l); it.More(); it.Next()) faces.Add(it.Value());
    if (faces.Extent() != 1) continue;
    if (BRep_Tool::IsClosed(e, TopoDS::Face(faces(1)))) continue;
    out.push_back(i - 1);
  }
  return out;
}

GeomAbs_Shape order_of(uint8_t o) {
  switch (o) {
  case 1: return GeomAbs_G1;
  case 2: return GeomAbs_G2;
  default: return GeomAbs_C0;
  }
}

} // namespace

// ------------------------------------------------------------------ free edges

rust::Vec<uint32_t> surf_free_edges(const TopoDS_Shape &s) {
  rust::Vec<uint32_t> out;
  if (s.IsNull()) return out;
  auto edges = map_of(s, TopAbs_EDGE);
  for (int i : free_edge_ids(s, edges)) out.push_back(static_cast<uint32_t>(i));
  return out;
}

// ------------------------------------------------------------------ knit

SurfSewOut surf_sew(const ShapeList &list, double tol, bool solid) {
  if (list.items.empty()) raise(kInvalid, "knit needs at least one surface");
  BRepBuilderAPI_Sewing sw(tol > 0 ? tol : 1e-6);
  std::vector<TopoDS_Shape> inputs;
  for (const auto &orig : list.items) {
    require(orig, "surface");
    // Sewing updates the tolerances of what it is given: a copy (same order).
    const TopoDS_Shape s = deep_copy(orig);
    inputs.push_back(s);
    sw.Add(s);
  }
  sw.Perform();
  TopoDS_Shape r = sw.SewedShape();
  if (r.IsNull()) raise(kFailed, "knitting produced nothing");
  BRepBuilderAPI_Sewing *w = &sw;
  ListFn modified = [w](const TopoDS_Shape &x) {
    TopTools_ListOfShape l;
    if (w->IsModifiedSubShape(x)) l.Append(w->ModifiedSubShape(x));
    return l;
  };
  SurfSewOut out{};
  auto edges = map_of(r, TopAbs_EDGE);
  std::vector<int> free = free_edge_ids(r, edges);
  int shells = 0;
  for (TopExp_Explorer ex(r, TopAbs_SHELL); ex.More(); ex.Next()) ++shells;
  out.shells = static_cast<uint32_t>(shells);
  out.closed = free.empty() && shells > 0;
  TopoDS_Shape result = r;
  if (solid && out.closed) {
    BRepBuilderAPI_MakeSolid ms;
    for (TopExp_Explorer ex(r, TopAbs_SHELL); ex.More(); ex.Next()) ms.Add(TopoDS::Shell(ex.Current()));
    if (ms.IsDone()) {
      TopoDS_Solid so = ms.Solid();
      BRepLib::OrientClosedSolid(so);
      BRepCheck_Analyzer chk(so);
      if (chk.IsValid()) {
        result = so;
        out.solid = true;
      }
    }
  }
  out.op = finish_op(modified, nullptr, inputs, result);
  // Indices into the result's edge map (unchanged by MakeSolid: same edges).
  auto redges = map_of(result, TopAbs_EDGE);
  for (int i : free) {
    int j = redges.FindIndex(edges(i + 1));
    if (j > 0) out.free_edges.push_back(static_cast<uint32_t>(j - 1));
  }
  return out;
}

// ------------------------------------------------------------------ trim support

rust::Vec<uint32_t> surf_regions(const TopoDS_Shape &s, const TopoDS_Shape &tool, double tol) {
  require(s, "surface");
  auto faces = map_of(s, TopAbs_FACE);
  std::vector<int> parent(static_cast<size_t>(faces.Extent()));
  std::iota(parent.begin(), parent.end(), 0);
  std::function<int(int)> find = [&](int x) { return parent[x] == x ? x : parent[x] = find(parent[x]); };
  TopTools_IndexedDataMapOfShapeListOfShape anc;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, anc);
  for (int i = 1; i <= anc.Extent(); ++i) {
    const TopoDS_Edge &e = TopoDS::Edge(anc.FindKey(i));
    std::vector<int> fs;
    for (TopTools_ListIteratorOfListOfShape it(anc(i)); it.More(); it.Next()) {
      int f = faces.FindIndex(it.Value()) - 1;
      if (f >= 0 && std::find(fs.begin(), fs.end(), f) == fs.end()) fs.push_back(f);
    }
    if (fs.size() < 2 || BRep_Tool::Degenerated(e)) continue;
    // An edge on the tool is a cut: the faces either side are separate pieces.
    if (!tool.IsNull() && point_distance(tool, edge_mid(e)) < tol) continue;
    for (size_t k = 1; k < fs.size(); ++k) parent[find(fs[k])] = find(fs[0]);
  }
  rust::Vec<uint32_t> out;
  std::vector<int> ids(parent.size(), -1);
  int next = 0;
  for (size_t f = 0; f < parent.size(); ++f) {
    int r = find(static_cast<int>(f));
    if (ids[r] < 0) ids[r] = next++;
    out.push_back(static_cast<uint32_t>(ids[r]));
  }
  return out;
}

NearestOut surf_nearest(const TopoDS_Shape &s, const P3 &p) {
  require(s, "surface");
  NearestOut out{};
  const gp_Pnt q = pnt(p);
  TopoDS_Vertex vq = BRepBuilderAPI_MakeVertex(q).Vertex();
  double best = std::numeric_limits<double>::infinity();
  TopoDS_Face face;
  gp_Pnt at;
  double u = 0, v = 0;
  bool inFace = false;
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More(); ex.Next()) {
    BRepExtrema_DistShapeShape d(vq, ex.Current());
    if (!d.IsDone() || d.NbSolution() == 0 || !(d.Value() < best)) continue;
    best = d.Value();
    face = TopoDS::Face(ex.Current());
    at = d.PointOnShape2(1);
    inFace = d.SupportTypeShape2(1) == BRepExtrema_IsInFace;
    if (inFace) d.ParOnFaceS2(1, u, v);
  }
  if (face.IsNull()) return out;
  if (!inFace) {
    // On the face's boundary: the parameters of that point on the surface.
    ShapeAnalysis_Surface sas(BRep_Tool::Surface(face));
    gp_Pnt2d uv = sas.ValueOfUV(at, 1e-7);
    u = uv.X();
    v = uv.Y();
  }
  gp_Pnt on;
  gp_Dir n;
  if (!face_normal(face, u, v, on, n)) return out;
  out.point = p3(at);
  out.normal = p3(n);
  out.distance = best;
  out.ok = true;
  return out;
}

NearestOut surf_inner_point(const TopoDS_Shape &faceShape) {
  require(faceShape, "face");
  if (faceShape.ShapeType() != TopAbs_FACE) raise(kInvalid, "inner point needs a face");
  const TopoDS_Face face = TopoDS::Face(faceShape);
  NearestOut out{};
  double u0, u1, v0, v1;
  BRepTools::UVBounds(face, u0, u1, v0, v1);
  BRepClass_FaceClassifier cls;
  const double tol = 1e-7;
  // The sample inside the face farthest from its boundary: a point that
  // clearly belongs to this face (a centroid can sit on a hole or an edge).
  double best = -1;
  const int n = 12;
  for (int i = 1; i < n; ++i)
    for (int j = 1; j < n; ++j) {
      gp_Pnt2d uv(u0 + (u1 - u0) * i / n, v0 + (v1 - v0) * j / n);
      cls.Perform(face, uv, tol);
      if (cls.State() != TopAbs_IN) continue;
      gp_Pnt at;
      gp_Dir nn;
      if (!face_normal(face, uv.X(), uv.Y(), at, nn)) continue;
      double d = std::numeric_limits<double>::infinity();
      for (TopExp_Explorer ex(face, TopAbs_EDGE); ex.More(); ex.Next()) d = std::min(d, point_distance(ex.Current(), at));
      if (d > best) {
        best = d;
        out.point = p3(at);
        out.normal = p3(nn);
        out.distance = d;
        out.ok = true;
      }
    }
  return out;
}

namespace {
int8_t state_sign(TopAbs_State s) {
  switch (s) {
  case TopAbs_IN: return 1;
  case TopAbs_OUT: return -1;
  default: return 0;
  }
}
} // namespace

int8_t surf_classify(const TopoDS_Shape &solid, const P3 &p) {
  require(solid, "solid");
  BRepClass3d_SolidClassifier sc(solid, pnt(p), 1e-7);
  return state_sign(sc.State());
}

// Many points against one solid: the classifier's set-up (face boxes and
// intersectors for every face) is most of a single classification on a part
// with hundreds of B-spline faces, so it is built once. Each Perform is
// independent of the ones before, so the answers are surf_classify's.
rust::Vec<int8_t> surf_classify_many(const TopoDS_Shape &solid, rust::Slice<const P3> points) {
  require(solid, "solid");
  rust::Vec<int8_t> out;
  out.reserve(points.size());
  BRepClass3d_SolidClassifier sc;
  sc.Load(solid);
  for (const P3 &p : points) {
    sc.Perform(pnt(p), 1e-7);
    out.push_back(state_sign(sc.State()));
  }
  return out;
}

SharedShape surf_reversed(const TopoDS_Shape &s) {
  require(s, "shape");
  return wrap(s.Reversed());
}

// ------------------------------------------------------------------ offset

OpOut surf_offset(const TopoDS_Shape &s, double distance) {
  require(s, "surface");
  const TopoDS_Shape in = deep_copy(s);
  if (std::fabs(distance) < 1e-9) {
    // A zero offset is a copy of the surface, not an error, so a driven
    // distance can pass through zero.
    BRepBuilderAPI_Copy c(in, Standard_True, Standard_False);
    BRepBuilderAPI_Copy *cp = &c;
    ListFn modified = [cp](const TopoDS_Shape &x) { return cp->Modified(x); };
    return finish_op(modified, nullptr, {in}, c.Shape());
  }
  auto mk = std::make_unique<BRepOffsetAPI_MakeOffsetShape>();
  mk->PerformByJoin(in, distance, 1e-6, BRepOffset_Skin, Standard_False, Standard_False, GeomAbs_Arc);
  if (!mk->IsDone() || mk->Shape().IsNull()) {
    // Faces that meet smoothly offset more robustly one by one, then restitched.
    mk = std::make_unique<BRepOffsetAPI_MakeOffsetShape>();
    mk->PerformBySimple(in, distance);
    if (!mk->IsDone() || mk->Shape().IsNull()) raise(kFailed, "the offset surface could not be built");
  }
  BRepOffsetAPI_MakeOffsetShape *m = mk.get();
  ListFn modified = [m](const TopoDS_Shape &x) { return m->Modified(x); };
  ListFn generated = [m](const TopoDS_Shape &x) { return m->Generated(x); };
  return finish_op(modified, generated, {in}, mk->Shape());
}

CurvOut surf_curvature(const TopoDS_Shape &s) {
  require(s, "surface");
  CurvOut out{};
  const int n = 12;
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More(); ex.Next()) {
    const TopoDS_Face &f = TopoDS::Face(ex.Current());
    double u0, u1, v0, v1;
    BRepTools::UVBounds(f, u0, u1, v0, v1);
    BRepAdaptor_Surface a(f, Standard_False);
    const double sign = f.Orientation() == TopAbs_REVERSED ? -1.0 : 1.0;
    for (int i = 0; i <= n; ++i)
      for (int j = 0; j <= n; ++j) {
        // Inset from the boundary: some surfaces are singular at their poles.
        double u = u0 + (u1 - u0) * (0.02 + 0.96 * i / n);
        double v = v0 + (v1 - v0) * (0.02 + 0.96 * j / n);
        BRepLProp_SLProps pr(a, u, v, 2, 1e-9);
        if (!pr.IsCurvatureDefined()) continue;
        // OCCT's curvature is positive when the centre lies on the side of
        // D1u x D1v; the face's orientation decides which side is "front".
        for (double k : {pr.MaxCurvature(), pr.MinCurvature()}) {
          double kk = k * sign;
          if (kk > out.k_front) out.k_front = kk;
          if (-kk > out.k_back) out.k_back = -kk;
        }
      }
  }
  return out;
}

// ------------------------------------------------------------------ fill / boundary

FillOut surf_fill(const ShapeList &edges, const ShapeList &supports, rust::Slice<const uint8_t> orders,
                  const ShapeList &interior, rust::Slice<const P3> points) {
  if (edges.items.empty()) raise(kInvalid, "a fill needs a closed loop of boundary edges");
  bool contact = interior.items.empty() && points.empty();
  for (size_t i = 0; i < edges.items.size(); ++i)
    if (i < orders.size() && orders[i] > 0) contact = false;
  if (contact) {
    // A flat loop in contact only: an exact planar face (SolidWorks' Planar
    // surface) rather than an approximating plate.
    Handle(TopTools_HSequenceOfShape) seq = new TopTools_HSequenceOfShape();
    for (const auto &e : edges.items)
      if (!e.IsNull() && e.ShapeType() == TopAbs_EDGE) seq->Append(e);
    Handle(TopTools_HSequenceOfShape) wires;
    ShapeAnalysis_FreeBounds::ConnectEdgesToWires(seq, 1e-6, Standard_False, wires);
    if (!wires.IsNull() && wires->Length() == 1) {
      BRepBuilderAPI_MakeFace mf(TopoDS::Wire(wires->Value(1)), Standard_True);
      if (mf.IsDone()) {
        FillOut out{};
        ShapeFix_Face fix(mf.Face());
        fix.Perform();
        out.shape = wrap(fix.Face());
        return out;
      }
    }
  }
  BRepFill_Filling fill(3, 15, 2, Standard_False, 1e-5, 1e-4, 1e-2, 1e-1, 8, 9);
  for (size_t i = 0; i < edges.items.size(); ++i) {
    const TopoDS_Shape &e = edges.items[i];
    require(e, "boundary edge");
    if (e.ShapeType() != TopAbs_EDGE) raise(kInvalid, "boundary items must be edges");
    uint8_t o = i < orders.size() ? orders[i] : 0;
    const TopoDS_Shape *sup = i < supports.items.size() ? &supports.items[i] : nullptr;
    if (o > 0 && sup != nullptr && !sup->IsNull() && sup->ShapeType() == TopAbs_FACE)
      fill.Add(TopoDS::Edge(e), TopoDS::Face(*sup), order_of(o), Standard_True);
    else
      fill.Add(TopoDS::Edge(e), GeomAbs_C0, Standard_True);
  }
  for (const auto &c : interior.items) {
    require(c, "guide curve");
    for (TopExp_Explorer ex(c, TopAbs_EDGE); ex.More(); ex.Next())
      fill.Add(TopoDS::Edge(ex.Current()), GeomAbs_C0, Standard_False);
  }
  for (const P3 &p : points) fill.Add(pnt(p));
  fill.Build();
  if (!fill.IsDone()) raise(kFailed, "the patch could not be built: the boundary must be one closed loop");
  FillOut out{};
  TopoDS_Face face = fill.Face();
  if (face.IsNull()) raise(kFailed, "the patch could not be built");
  out.shape = wrap(face);
  out.g0 = fill.G0Error();
  out.g1 = fill.G1Error();
  out.g2 = fill.G2Error();
  return out;
}

// ------------------------------------------------------------------ extend

SharedShape surf_extend(const TopoDS_Shape &faceShape, const TopoDS_Shape &edgeShape, double length,
                        uint8_t continuity) {
  require(faceShape, "face");
  require(edgeShape, "edge");
  if (faceShape.ShapeType() != TopAbs_FACE || edgeShape.ShapeType() != TopAbs_EDGE)
    raise(kInvalid, "extend takes a face and one of its edges");
  if (!(length > 1e-9)) raise(kInvalid, "extend distance must be > 0");
  const TopoDS_Face face = TopoDS::Face(faceShape);
  const TopoDS_Edge edge = TopoDS::Edge(edgeShape);
  double u0, u1, v0, v1;
  BRepTools::UVBounds(face, u0, u1, v0, v1);
  double f, l;
  Handle(Geom2d_Curve) pc = BRep_Tool::CurveOnSurface(edge, face, f, l);
  if (pc.IsNull()) raise(kInvalid, "the edge does not bound that face");
  gp_Pnt2d a = pc->Value(f), b = pc->Value(l), m = pc->Value(0.5 * (f + l));
  const double tu = 1e-6 * std::max(1.0, std::fabs(u1 - u0)), tv = 1e-6 * std::max(1.0, std::fabs(v1 - v0));
  auto on = [](double x, double y, double t) { return std::fabs(x - y) < t; };
  bool inU, after;
  if (on(a.X(), u0, tu) && on(b.X(), u0, tu) && on(m.X(), u0, tu)) { inU = true; after = false; }
  else if (on(a.X(), u1, tu) && on(b.X(), u1, tu) && on(m.X(), u1, tu)) { inU = true; after = true; }
  else if (on(a.Y(), v0, tv) && on(b.Y(), v0, tv) && on(m.Y(), v0, tv)) { inU = false; after = false; }
  else if (on(a.Y(), v1, tv) && on(b.Y(), v1, tv) && on(m.Y(), v1, tv)) { inU = false; after = true; }
  else
    raise(kUnsupported, "extend works on an edge that runs along the surface's own boundary (a four-sided face); "
                        "extend before trimming, or rebuild the surface larger");
  Handle(Geom_Surface) surf = BRep_Tool::Surface(face);
  // Restrict to the face's own patch (planes are infinite) so the extension starts at its edge.
  Handle(Geom_Surface) patch = new Geom_RectangularTrimmedSurface(surf, u0, u1, v0, v1);
  Handle(Geom_BSplineSurface) bs = GeomConvert::SurfaceToBSplineSurface(patch);
  Handle(Geom_BoundedSurface) bounded = bs;
  int cont = continuity >= 2 ? 2 : 1;
  GeomLib::ExtendSurfByLength(bounded, length, cont, inU, after);
  double nu0, nu1, nv0, nv1;
  bounded->Bounds(nu0, nu1, nv0, nv1);
  BRepBuilderAPI_MakeFace mf(bounded, nu0, nu1, nv0, nv1, 1e-7);
  if (!mf.IsDone()) raise(kFailed, "the extended face could not be built");
  TopoDS_Face out = mf.Face();
  if (face.Orientation() == TopAbs_REVERSED) out.Reverse();
  return wrap(out);
}

} // namespace gc_occt
