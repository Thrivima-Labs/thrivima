// Exact 3D curves for 3D sketches, helices, spirals and sweep paths.
//
// One entry point builds a chain of edges from a flat description, so the
// Rust side adds curve kinds without another bridge function per kind.
#include "internal.h"

#include <cmath>
#include <vector>

#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepLib.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_TangentialDeflection.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <BRep_Builder.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <GCE2d_MakeLine.hxx>
#include <Geom2d_Line.hxx>
#include <GeomAPI_Interpolate.hxx>
#include <GeomAPI_PointsToBSpline.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_Circle.hxx>
#include <Geom_ConicalSurface.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <ShapeAnalysis_FreeBounds.hxx>
#include <TColgp_HArray1OfPnt.hxx>
#include <TopTools_HSequenceOfShape.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Circ.hxx>
#include <gp_Lin2d.hxx>
#include <gp_Pnt2d.hxx>

namespace gc_occt {

namespace {

gp_Pnt pnt(const double *d) { return gp_Pnt(d[0], d[1], d[2]); }

gp_Dir dir(const double *d, const char *what) {
  gp_Vec v(d[0], d[1], d[2]);
  if (v.Magnitude() < 1e-12) raise(kInvalid, std::string(what) + " has no direction");
  return gp_Dir(v);
}

TopoDS_Edge edge_or_raise(BRepBuilderAPI_MakeEdge &me, const char *what) {
  if (!me.IsDone()) raise(kInvalid, std::string("could not build the ") + what);
  return me.Edge();
}

// A helix or conical spiral-helix as an exact curve on a cylinder (cone):
// a straight 2D line in the surface's (u, v) space.
TopoDS_Edge helix_edge(const double *d) {
  const gp_Pnt o = pnt(d);
  const gp_Dir z = dir(d + 3, "helix axis");
  gp_Vec xv(d[6], d[7], d[8]);
  const double radius = d[9], pitch = d[10], turns = d[11];
  const bool left = d[12] > 0.5;
  const double taper = d[13]; // half-angle in radians; 0 = cylinder
  if (radius <= 1e-9) raise(kInvalid, "the helix radius must be positive");
  if (std::fabs(pitch) <= 1e-9) raise(kInvalid, "the helix pitch must not be zero");
  if (turns <= 1e-9) raise(kInvalid, "the helix needs at least part of a turn");
  // Keep the start direction perpendicular to the axis.
  xv = xv - gp_Vec(z) * xv.Dot(gp_Vec(z));
  if (xv.Magnitude() < 1e-9) {
    gp_Ax2 a(o, z);
    xv = gp_Vec(a.XDirection());
  }
  gp_Ax3 ax(o, z, gp_Dir(xv));
  const double sign = left ? -1.0 : 1.0;
  if (std::fabs(taper) < 1e-9) {
    Handle(Geom_CylindricalSurface) cyl = new Geom_CylindricalSurface(ax, radius);
    // u = angle, v = height: the line climbs `pitch` per 2π.
    gp_Lin2d line(gp_Pnt2d(0, 0), gp_Dir2d(sign * 2.0 * M_PI, pitch));
    Handle(Geom2d_Line) l2 = new Geom2d_Line(line);
    const double len = std::hypot(2.0 * M_PI, pitch) * turns;
    BRepBuilderAPI_MakeEdge me(l2, cyl, 0.0, len);
    TopoDS_Edge e = edge_or_raise(me, "helix");
    BRepLib::BuildCurves3d(e, 1e-7, GeomAbs_C1, 14, 200);
    return e;
  }
  // Conical: on a cone v runs along the generatrix, so the climb per turn
  // along the axis is pitch and along the generatrix pitch / cos(taper).
  Handle(Geom_ConicalSurface) cone = new Geom_ConicalSurface(ax, taper, radius);
  const double dv = pitch / std::cos(taper);
  gp_Lin2d line(gp_Pnt2d(0, 0), gp_Dir2d(sign * 2.0 * M_PI, dv));
  Handle(Geom2d_Line) l2 = new Geom2d_Line(line);
  const double len = std::hypot(2.0 * M_PI, dv) * turns;
  BRepBuilderAPI_MakeEdge me(l2, cone, 0.0, len);
  TopoDS_Edge e = edge_or_raise(me, "conical helix");
  BRepLib::BuildCurves3d(e, 1e-7, GeomAbs_C1, 14, 200);
  return e;
}

TopoDS_Edge build_edge(uint8_t kind, const double *d, size_t n) {
  switch (kind) {
  case 0: { // line: p0 p1
    if (n < 6) raise(kInvalid, "a line needs two points");
    if (pnt(d).Distance(pnt(d + 3)) < 1e-9) raise(kInvalid, "a line's ends coincide");
    BRepBuilderAPI_MakeEdge me(pnt(d), pnt(d + 3));
    return edge_or_raise(me, "line");
  }
  case 1: { // arc through three points: start, middle, end
    if (n < 9) raise(kInvalid, "an arc needs three points");
    GC_MakeArcOfCircle mk(pnt(d), pnt(d + 3), pnt(d + 6));
    if (!mk.IsDone()) raise(kInvalid, "the arc's three points are in a line");
    BRepBuilderAPI_MakeEdge me(mk.Value());
    return edge_or_raise(me, "arc");
  }
  case 2:   // spline through points (open)
  case 3: { // spline through points (closed, periodic)
    const size_t np = n / 3;
    if (np < 2) raise(kInvalid, "a spline needs at least two points");
    Handle(TColgp_HArray1OfPnt) pts = new TColgp_HArray1OfPnt(1, static_cast<int>(np));
    for (size_t i = 0; i < np; ++i) pts->SetValue(static_cast<int>(i + 1), pnt(d + 3 * i));
    GeomAPI_Interpolate in(pts, kind == 3, 1e-7);
    in.Perform();
    if (!in.IsDone()) raise(kInvalid, "the spline's points could not be interpolated (two coincide?)");
    BRepBuilderAPI_MakeEdge me(in.Curve());
    return edge_or_raise(me, "spline");
  }
  case 4: { // full circle: centre, normal, radius
    if (n < 7) raise(kInvalid, "a circle needs a centre, a normal and a radius");
    if (d[6] <= 1e-9) raise(kInvalid, "the circle radius must be positive");
    gp_Circ c(gp_Ax2(pnt(d), dir(d + 3, "circle normal")), d[6]);
    BRepBuilderAPI_MakeEdge me(c);
    return edge_or_raise(me, "circle");
  }
  case 5: { // helix: origin, axis, x direction, radius, pitch, turns, left, taper
    if (n < 14) raise(kInvalid, "a helix needs 14 numbers");
    return helix_edge(d);
  }
  default:
    raise(kInvalid, "unknown curve kind");
  }
}

} // namespace

SharedShape make_curve3d(rust::Slice<const uint8_t> kinds, rust::Slice<const uint32_t> offsets,
                         rust::Slice<const double> data, bool wire) {
  if (kinds.empty()) raise(kInvalid, "no curves to build");
  if (offsets.size() != kinds.size() + 1) raise(kInvalid, "curve offsets do not match the kinds");
  std::vector<TopoDS_Edge> edges;
  for (size_t i = 0; i < kinds.size(); ++i) {
    const uint32_t a = offsets[i], b = offsets[i + 1];
    if (b < a || b > data.size()) raise(kInvalid, "curve data out of range");
    edges.push_back(build_edge(kinds[i], data.data() + a, b - a));
  }
  if (!wire) {
    TopoDS_Compound c;
    BRep_Builder bb;
    bb.MakeCompound(c);
    for (auto &e : edges) bb.Add(c, e);
    return wrap(c);
  }
  // Order-independent chaining: ShapeAnalysis connects edges whose ends meet
  // within a tolerance, whatever order or direction they were given in.
  Handle(TopTools_HSequenceOfShape) in = new TopTools_HSequenceOfShape;
  for (auto &e : edges) in->Append(e);
  Handle(TopTools_HSequenceOfShape) out;
  ShapeAnalysis_FreeBounds::ConnectEdgesToWires(in, 1e-4, Standard_False, out);
  if (out.IsNull() || out->Length() == 0) raise(kInvalid, "the curves do not form a path");
  if (out->Length() > 1)
    raise(kInvalid, "the curves do not join end to end into one path (" +
                        std::to_string(out->Length()) + " separate pieces)");
  return wrap(TopoDS::Wire(out->Value(1)));
}

SharedShape chain_edges(const ShapeList &list) {
  Handle(TopTools_HSequenceOfShape) in = new TopTools_HSequenceOfShape;
  for (const auto &x : list.items) {
    require(x, "path piece");
    for (TopExp_Explorer ex(x, TopAbs_EDGE); ex.More(); ex.Next()) in->Append(ex.Current());
  }
  if (in->Length() == 0) raise(kInvalid, "no curves to join");
  Handle(TopTools_HSequenceOfShape) out;
  ShapeAnalysis_FreeBounds::ConnectEdgesToWires(in, 1e-4, Standard_False, out);
  if (out.IsNull() || out->Length() == 0) raise(kInvalid, "the curves do not form a path");
  if (out->Length() > 1)
    raise(kInvalid, "the curves do not join end to end into one path (" +
                        std::to_string(out->Length()) + " separate pieces)");
  return wrap(TopoDS::Wire(out->Value(1)));
}

rust::Vec<double> sample_edges(const TopoDS_Shape &s, double deflection) {
  require(s, "curves");
  rust::Vec<double> out;
  TopTools_IndexedMapOfShape edges;
  TopExp::MapShapes(s, TopAbs_EDGE, edges);
  for (int i = 1; i <= edges.Extent(); ++i) {
    const TopoDS_Edge &e = TopoDS::Edge(edges(i));
    if (BRep_Tool::Degenerated(e)) {
      out.push_back(0);
      continue;
    }
    BRepAdaptor_Curve c(e);
    GCPnts_TangentialDeflection d(c, 0.2, deflection, 2);
    const int n = d.NbPoints();
    out.push_back(n);
    for (int k = 1; k <= n; ++k) {
      gp_Pnt p = d.Value(k);
      out.push_back(p.X());
      out.push_back(p.Y());
      out.push_back(p.Z());
    }
  }
  return out;
}

} // namespace gc_occt
