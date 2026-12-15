// Modeled threads (R8-B): a thread's groove (shaft) or the material a tap
// removes (hole) as one solid swept along a helical spine.
//
// The section is a flat polygon in a plane through the axis. Sweeping it with
// a constant binormal (the axis) moves it by a screw motion, so the solid is
// exactly helicoidal where the spine is a helix, and Pappus gives its volume.
// The spine is passed as samples so the caller can shape it freely: a cone
// for tapered pipe threads, and a smooth radial ramp where the thread runs
// out, so the groove rises out of the material instead of stopping at a
// knife edge.
#include "internal.h"

#include <cmath>

#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <Geom_Curve.hxx>
#include <Geom_Surface.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Vertex.hxx>
#include <cstring>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <GeomAPI_Interpolate.hxx>
#include <Geom_BSplineCurve.hxx>
#include <TColgp_HArray1OfPnt.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Wire.hxx>

namespace gc_occt {

SharedShape thread_sweep(rust::Slice<const double> section, rust::Slice<const double> spine, const P3 &axis,
                         double tolerance, uint32_t pieces) {
  if (section.size() < 9 || section.size() % 3 != 0) raise(kInvalid, "a thread section needs at least 3 points");
  if (spine.size() < 12 || spine.size() % 3 != 0) raise(kInvalid, "a thread spine needs at least 4 points");
  const gp_Dir z = dir(axis, "thread axis");

  const int n = static_cast<int>(spine.size() / 3);
  Handle(TColgp_HArray1OfPnt) pts = new TColgp_HArray1OfPnt(1, n);
  for (int i = 0; i < n; ++i) pts->SetValue(i + 1, gp_Pnt(spine[3 * i], spine[3 * i + 1], spine[3 * i + 2]));
  GeomAPI_Interpolate interp(pts, Standard_False, 1e-9);
  interp.Perform();
  if (!interp.IsDone()) raise(kFailed, "could not build the thread's helix");
  // One edge per part of a turn, all on the same curve so the joints are
  // smooth: the sweep then makes one face per part, and no face wraps the
  // axis (the boolean against a cylinder needs that).
  Handle(Geom_BSplineCurve) curve = interp.Curve();
  const int edges = std::max(1, static_cast<int>(pieces));
  BRepBuilderAPI_MakeWire mw;
  const double f = curve->FirstParameter(), l = curve->LastParameter();
  for (int i = 0; i < edges; ++i) {
    const double a = f + (l - f) * i / edges, b = f + (l - f) * (i + 1) / edges;
    BRepBuilderAPI_MakeEdge me(curve, a, b);
    if (!me.IsDone()) raise(kFailed, "could not build the thread's helix edge");
    mw.Add(me.Edge());
    if (!mw.IsDone()) raise(kFailed, "the thread's helix does not join");
  }
  TopoDS_Wire path = mw.Wire();

  BRepBuilderAPI_MakePolygon poly;
  for (size_t i = 0; i + 2 < section.size(); i += 3) poly.Add(gp_Pnt(section[i], section[i + 1], section[i + 2]));
  poly.Close();
  if (!poly.IsDone()) raise(kInvalid, "the thread section is degenerate");
  TopoDS_Wire sec = poly.Wire();

  BRepOffsetAPI_MakePipeShell ps(path);
  ps.SetMode(z);
  ps.SetTolerance(tolerance, tolerance, 1e-4);
  // Long threads are many turns of one spine: give the approximation room.
  const int segments = std::max(30, n / 4);
  ps.SetMaxSegments(segments);
  ps.SetMaxDegree(8);
  ps.Add(sec, Standard_False, Standard_False);
  ps.Build();
  if (!ps.IsDone())
    raise(kFailed, "the thread sweep failed: the thread may be too deep for its pitch or diameter");
  if (!ps.MakeSolid()) raise(kFailed, "the thread sweep is not closed");
  TopoDS_Shape s = ps.Shape();
  if (s.ShapeType() == TopAbs_SOLID) {
    TopoDS_Solid so = TopoDS::Solid(s);
    BRepLib::OrientClosedSolid(so);
    s = so;
  }
  return wrap(s);
}

namespace {
struct Fnv {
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
  void pnt(const gp_Pnt &p) {
    num(p.X());
    num(p.Y());
    num(p.Z());
  }
  void text(const char *t) { bytes(t, std::strlen(t)); }
};
} // namespace

// Hash of the exact topology and geometry (vertices, curve and surface
// types, parameter ranges, a point on every edge and face), not of the mesh:
// equal for two regenerations that built the same body, so a modeled
// thread's boolean can be reused when nothing it depends on changed.
uint64_t thread_fingerprint(const TopoDS_Shape &s) {
  require(s, "shape");
  Fnv h;
  TopTools_IndexedMapOfShape vs = map_of(s, TopAbs_VERTEX), es = map_of(s, TopAbs_EDGE), fs = map_of(s, TopAbs_FACE);
  h.num(vs.Extent());
  h.num(es.Extent());
  h.num(fs.Extent());
  for (int i = 1; i <= vs.Extent(); ++i) h.pnt(BRep_Tool::Pnt(TopoDS::Vertex(vs(i))));
  for (int i = 1; i <= es.Extent(); ++i) {
    const TopoDS_Edge &e = TopoDS::Edge(es(i));
    h.num(vs.FindIndex(TopExp::FirstVertex(e)));
    h.num(vs.FindIndex(TopExp::LastVertex(e)));
    double f = 0, l = 0;
    Handle(Geom_Curve) c = BRep_Tool::Curve(e, f, l);
    if (c.IsNull()) continue;
    h.text(c->DynamicType()->Name());
    h.num(f);
    h.num(l);
    h.pnt(c->Value(0.5 * (f + l)));
  }
  for (int i = 1; i <= fs.Extent(); ++i) {
    const TopoDS_Face &f = TopoDS::Face(fs(i));
    h.num(static_cast<int>(f.Orientation()));
    Handle(Geom_Surface) g = BRep_Tool::Surface(f);
    if (g.IsNull()) continue;
    h.text(g->DynamicType()->Name());
    double u0, u1, v0, v1;
    BRepTools::UVBounds(f, u0, u1, v0, v1);
    h.num(u0);
    h.num(u1);
    h.num(v0);
    h.num(v1);
    h.pnt(g->Value(0.5 * (u0 + u1), 0.5 * (v0 + v1)));
  }
  return h.h;
}

} // namespace gc_occt
