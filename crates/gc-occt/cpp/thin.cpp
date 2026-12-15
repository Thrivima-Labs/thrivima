// Thin features: the planar wall a thin extrude, revolve or sweep builds its
// solid from. A closed profile becomes a band along its boundary (and along
// each hole); an open chain of curves becomes a strip with square ends.
#include "internal.h"
#include <BOPAlgo_Tools.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepOffsetAPI_MakeOffset.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <ShapeAnalysis_FreeBounds.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_HSequenceOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Vertex.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Pln.hxx>

namespace gc_occt {
namespace {

constexpr double kTiny = 1e-9;

std::string mm(double v) {
  char b[32];
  std::snprintf(b, sizeof b, "%g", std::round(v * 1000.0) / 1000.0);
  return b;
}

bool has(const TopoDS_Shape &s, TopAbs_ShapeEnum t) { return !s.IsNull() && TopExp_Explorer(s, t).More(); }

// A planar face grown (d > 0) or shrunk (d < 0) by |d|; null when it shrinks
// away. Walls keep sharp corners, as drawn; the round join is the fallback
// for curves whose extensions do not meet.
TopoDS_Shape grown(const TopoDS_Face &f, double d) {
  if (std::abs(d) < kTiny) return f;
  for (GeomAbs_JoinType join : {GeomAbs_Intersection, GeomAbs_Arc}) {
    try {
      BRepOffsetAPI_MakeOffset mo(f, join);
      mo.Perform(d);
      if (!mo.IsDone() || !has(mo.Shape(), TopAbs_EDGE)) continue;
      TopoDS_Shape faces;
      if (BOPAlgo_Tools::WiresToFaces(mo.Shape(), faces) && has(faces, TopAbs_FACE)) return faces;
    } catch (const Standard_Failure &) {
    }
  }
  return TopoDS_Shape();
}

TopoDS_Shape unified(const TopoDS_Shape &s) {
  ShapeUpgrade_UnifySameDomain u(s, Standard_True, Standard_True, Standard_False);
  u.Build();
  return u.Shape();
}

// Side 1 is inside the profile, side 2 outside.
TopoDS_Shape thin_closed(const TopoDS_Face &f, double inside, double outside) {
  TopoDS_Shape outer = grown(f, outside);
  if (outer.IsNull()) raise(kFailed, "the profile could not be offset outward by " + mm(outside) + " mm");
  TopoDS_Shape inner = grown(f, -inside);
  if (inner.IsNull())
    raise(kInvalid, "a " + mm(inside) + " mm wall fills the profile: make the thickness smaller, or turn Thin off");
  BRepAlgoAPI_Cut cut(outer, inner);
  cut.Build();
  if (!cut.IsDone() || !has(cut.Shape(), TopAbs_FACE)) raise(kFailed, "the thin wall could not be cut from the profile");
  return unified(cut.Shape());
}

struct Ends {
  gp_Pnt start, end;
  gp_Vec tangent; // along the wire at its start
};

Ends ends_of(const TopoDS_Wire &w) {
  Ends e;
  bool first = true;
  for (BRepTools_WireExplorer ex(w); ex.More(); ex.Next()) {
    const TopoDS_Edge &edge = ex.Current();
    const bool fwd = ex.Orientation() != TopAbs_REVERSED;
    BRepAdaptor_Curve c(edge);
    const double u0 = fwd ? c.FirstParameter() : c.LastParameter();
    const double u1 = fwd ? c.LastParameter() : c.FirstParameter();
    if (first) {
      gp_Vec d;
      c.D1(u0, e.start, d);
      if (d.Magnitude() < 1e-12) raise(kInvalid, "the open profile starts with a degenerate curve");
      e.tangent = (fwd ? d : -d).Normalized();
      first = false;
    }
    e.end = c.Value(u1);
  }
  if (first) raise(kInvalid, "the open profile has no curves");
  return e;
}

// The open wire `w` offset by `d` to its left (d > 0) or right (d < 0),
// looking down the plane normal; `w` itself when d is 0.
TopoDS_Shape side(const TopoDS_Wire &w, const gp_Pln &pln, const Ends &e, double d) {
  if (std::abs(d) < kTiny) return w;
  const gp_Vec left = gp_Vec(pln.Axis().Direction()).Crossed(e.tangent);
  const TopoDS_Face plane = BRepBuilderAPI_MakeFace(pln).Face();
  // An open wire's offset goes to one side whatever the sign (the kernel
  // takes the distance's size); which side follows the wire's orientation,
  // so the other side is the reversed wire's.
  for (GeomAbs_JoinType join : {GeomAbs_Intersection, GeomAbs_Arc}) {
    for (bool reversed : {false, true}) {
      try {
        BRepOffsetAPI_MakeOffset mo;
        mo.Init(plane, join, Standard_True);
        mo.AddWire(reversed ? TopoDS::Wire(w.Reversed()) : w);
        mo.Perform(std::abs(d));
        if (!mo.IsDone() || !has(mo.Shape(), TopAbs_EDGE)) continue;
        // The result's end nearest the wire's start says which side it is on.
        double best = 1e300;
        gp_Pnt q;
        for (TopExp_Explorer vx(mo.Shape(), TopAbs_VERTEX); vx.More(); vx.Next()) {
          gp_Pnt p = BRep_Tool::Pnt(TopoDS::Vertex(vx.Current()));
          if (p.Distance(e.start) < best) {
            best = p.Distance(e.start);
            q = p;
          }
        }
        const double along = gp_Vec(e.start, q).Dot(left);
        if (std::abs(std::abs(along) - std::abs(d)) > 1e-3 * std::max(1.0, std::abs(d))) continue;
        if ((along > 0) == (d > 0)) return mo.Shape();
      } catch (const Standard_Failure &) {
      }
    }
  }
  raise(kFailed, "the open profile could not be offset by " + mm(std::abs(d)) +
                     " mm: a bend in it may be tighter than the wall is thick");
}

// End points of an offset (a wire or a compound of them): the free vertices
// nearest `a` and `b`.
std::pair<gp_Pnt, gp_Pnt> nearest_ends(const TopoDS_Shape &s, const gp_Pnt &a, const gp_Pnt &b) {
  gp_Pnt pa = a, pb = b;
  double da = 1e300, db = 1e300;
  for (TopExp_Explorer vx(s, TopAbs_VERTEX); vx.More(); vx.Next()) {
    gp_Pnt p = BRep_Tool::Pnt(TopoDS::Vertex(vx.Current()));
    if (p.Distance(a) < da) {
      da = p.Distance(a);
      pa = p;
    }
    if (p.Distance(b) < db) {
      db = p.Distance(b);
      pb = p;
    }
  }
  return {pa, pb};
}

// Side 1 is the left of the wire's direction, side 2 the right.
TopoDS_Shape thin_open(const TopoDS_Wire &w, const gp_Pln &pln, double left, double right) {
  const Ends e = ends_of(w);
  const TopoDS_Shape l = side(w, pln, e, left);
  const TopoDS_Shape r = side(w, pln, e, -right);
  const auto [ls, le] = nearest_ends(l, e.start, e.end);
  const auto [rs, re] = nearest_ends(r, e.start, e.end);
  BRep_Builder b;
  TopoDS_Compound edges;
  b.MakeCompound(edges);
  for (const TopoDS_Shape *x : {&l, &r})
    for (TopExp_Explorer ex(*x, TopAbs_EDGE); ex.More(); ex.Next()) b.Add(edges, ex.Current());
  if (ls.Distance(rs) > 1e-7) b.Add(edges, BRepBuilderAPI_MakeEdge(ls, rs).Edge());
  if (le.Distance(re) > 1e-7) b.Add(edges, BRepBuilderAPI_MakeEdge(le, re).Edge());
  TopoDS_Shape wires, faces;
  if (BOPAlgo_Tools::EdgesToWires(edges, wires) != 0) raise(kFailed, "the thin wall's outline did not close");
  if (!BOPAlgo_Tools::WiresToFaces(wires, faces) || !has(faces, TopAbs_FACE))
    raise(kFailed, "the thin wall's outline did not make a face");
  return unified(faces);
}

} // namespace

SharedShape thin_wall_2d(const TopoDS_Shape &s, const Ax3 &plane, double side1, double side2) {
  require(s, "thin profile");
  if (side1 < 0 || side2 < 0 || side1 + side2 < 1e-6) raise(kInvalid, "a thin wall needs a thickness above 0");
  const gp_Pln pln(gp_Ax3(ax2(plane)));
  BRep_Builder b;
  TopoDS_Compound out;
  b.MakeCompound(out);
  auto add = [&](const TopoDS_Shape &faces) {
    for (TopExp_Explorer fx(faces, TopAbs_FACE); fx.More(); fx.Next()) b.Add(out, fx.Current());
  };
  for (TopExp_Explorer fx(s, TopAbs_FACE); fx.More(); fx.Next())
    add(thin_closed(TopoDS::Face(fx.Current()), side1, side2));
  // Curves not on a face: joined into chains, each closed one a profile, each open one a strip.
  Handle(TopTools_HSequenceOfShape) loose = new TopTools_HSequenceOfShape;
  for (TopExp_Explorer ex(s, TopAbs_EDGE, TopAbs_FACE); ex.More(); ex.Next()) loose->Append(ex.Current());
  if (loose->Length() > 0) {
    Handle(TopTools_HSequenceOfShape) chains;
    ShapeAnalysis_FreeBounds::ConnectEdgesToWires(loose, 1e-6, Standard_False, chains);
    for (int i = 1; i <= chains->Length(); ++i) {
      const TopoDS_Wire w = TopoDS::Wire(chains->Value(i));
      if (BRep_Tool::IsClosed(w)) {
        // Inside = true orients the loop to bound a finite area, however it was drawn.
        BRepBuilderAPI_MakeFace mf(pln, w, Standard_True);
        if (!mf.IsDone()) raise(kFailed, "a closed chain of the profile could not be filled");
        add(thin_closed(mf.Face(), side1, side2));
      } else {
        add(thin_open(w, pln, side1, side2));
      }
    }
  }
  if (!has(out, TopAbs_FACE)) raise(kInvalid, "the thin profile has no faces or curves");
  return wrap(out);
}

} // namespace gc_occt
