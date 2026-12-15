// R7-B: sheet metal. Unfolds a folded sheet-metal solid into its exact flat
// pattern, and wraps a flat strip onto a bend (the fold used by sketched
// bends, jogs, flanges and Fold).
//
// Unfold walks one side of the sheet ("side A", the side the fixed face is
// on): from the fixed face it crosses only tangent (G1) edges, so thickness
// faces, hole walls and side B are never reached. Every side-A face is
// developed exactly: a plane by a rigid motion, a bend cylinder by mapping
// its (angle, height) parameters to (angle * neutral radius, height). The
// neutral radius is r_inner + K * t, so a bend's flat width is its bend
// allowance and the flat length is the sum of flats plus allowances.
#include "internal.h"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepGProp.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <ElCLib.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <GProp_GProps.hxx>
#include <Geom2dConvert.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <Geom2d_Line.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GeomAPI.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <Geom_Plane.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <ShapeExtend_WireData.hxx>
#include <ShapeFix_Face.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeFix_Wire.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Solid.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Lin.hxx>
#include <gp_Pln.hxx>
#include <gp_Trsf.hxx>

#include <deque>
#include <sstream>

namespace gc_occt {

namespace {

// x = a u + b v + e, y = c u + d v + f.
struct Aff {
  double a = 1, b = 0, c = 0, d = 1, e = 0, f = 0;
  gp_Pnt2d apply(const gp_Pnt2d &p) const {
    return gp_Pnt2d(a * p.X() + b * p.Y() + e, c * p.X() + d * p.Y() + f);
  }
  gp_Vec2d dir(const gp_Vec2d &v) const { return gp_Vec2d(a * v.X() + b * v.Y(), c * v.X() + d * v.Y()); }
  // `o` after this.
  Aff then(const Aff &o) const {
    Aff r;
    r.a = o.a * a + o.b * c;
    r.b = o.a * b + o.b * d;
    r.c = o.c * a + o.d * c;
    r.d = o.c * b + o.d * d;
    r.e = o.a * e + o.b * f + o.e;
    r.f = o.c * e + o.d * f + o.f;
    return r;
  }
  static Aff from3(const gp_Pnt2d &o, const gp_Pnt2d &pu, const gp_Pnt2d &pv) {
    Aff r;
    r.a = pu.X() - o.X();
    r.c = pu.Y() - o.Y();
    r.b = pv.X() - o.X();
    r.d = pv.Y() - o.Y();
    r.e = o.X();
    r.f = o.Y();
    return r;
  }
};

gp_Dir normal_at(const TopoDS_Face &f, double u, double v) {
  BRepAdaptor_Surface s(f, Standard_False);
  gp_Pnt p;
  gp_Vec du, dv;
  s.D1(u, v, p, du, dv);
  gp_Vec n = du.Crossed(dv);
  if (n.Magnitude() < 1e-14) raise(kFailed, "degenerate surface normal");
  if (f.Orientation() == TopAbs_REVERSED) n.Reverse();
  return gp_Dir(n);
}

gp_Pnt2d mid_uv(const TopoDS_Face &f) {
  double u0, u1, v0, v1;
  BRepTools::UVBounds(f, u0, u1, v0, v1);
  return gp_Pnt2d(0.5 * (u0 + u1), 0.5 * (v0 + v1));
}

gp_Pnt2d uv_on(const TopoDS_Edge &e, const TopoDS_Face &f, double t) {
  double a, b;
  Handle(Geom2d_Curve) c = BRep_Tool::CurveOnSurface(e, f, a, b);
  if (c.IsNull()) raise(kFailed, "edge has no curve on its face");
  return c->Value(t);
}

// The pcurve mapped through `m`: lines stay exact lines, everything else
// becomes a B-spline with mapped poles (exact: affine maps commute with
// B-spline evaluation, rational ones included).
Handle(Geom2d_Curve) map_curve(const Handle(Geom2d_Curve) &c, double f, double l, const Aff &m,
                               double &nf, double &nl) {
  Handle(Geom2d_Curve) base = c;
  while (base->IsKind(STANDARD_TYPE(Geom2d_TrimmedCurve)))
    base = Handle(Geom2d_TrimmedCurve)::DownCast(base)->BasisCurve();
  if (base->IsKind(STANDARD_TYPE(Geom2d_Line))) {
    gp_Pnt2d p0 = m.apply(c->Value(f)), p1 = m.apply(c->Value(l));
    double len = p0.Distance(p1);
    if (len < 1e-12) return Handle(Geom2d_Curve)();
    nf = 0;
    nl = len;
    return new Geom2d_Line(p0, gp_Dir2d(gp_Vec2d(p0, p1)));
  }
  Handle(Geom2d_BSplineCurve) bs =
      Geom2dConvert::CurveToBSplineCurve(new Geom2d_TrimmedCurve(c, f, l));
  for (int i = 1; i <= bs->NbPoles(); ++i) bs->SetPole(i, m.apply(bs->Pole(i)));
  nf = bs->FirstParameter();
  nl = bs->LastParameter();
  return bs;
}

// A face on `surf` from the wires of `src` (a face with pcurves on its own
// surface), each pcurve mapped by `m` into `surf`'s parameter space.
TopoDS_Face face_from_mapped(const TopoDS_Face &src, const Aff &m, const Handle(Geom_Surface) &surf,
                             std::vector<std::string> *warnings) {
  TopoDS_Wire outer = BRepTools::OuterWire(src);
  std::vector<TopoDS_Wire> wires;
  bool outer_ok = false;
  TopoDS_Wire outer_new;
  for (TopExp_Explorer wx(src, TopAbs_WIRE); wx.More(); wx.Next()) {
    const TopoDS_Wire &w = TopoDS::Wire(wx.Current());
    std::vector<TopoDS_Edge> built_edges;
    BRepBuilderAPI_MakeWire mw;
    bool fast_ok = true;
    for (BRepTools_WireExplorer we(w, src); we.More(); we.Next()) {
      const TopoDS_Edge &e = we.Current();
      if (BRep_Tool::Degenerated(e)) continue;
      double f, l;
      Handle(Geom2d_Curve) c = BRep_Tool::CurveOnSurface(e, src, f, l);
      if (c.IsNull()) continue;
      double nf = 0, nl = 0;
      Handle(Geom2d_Curve) mc = map_curve(c, f, l, m, nf, nl);
      if (mc.IsNull()) continue;
      TopoDS_Edge ne = BRepBuilderAPI_MakeEdge(mc, surf, nf, nl);
      BRepLib::BuildCurves3d(ne);
      if (e.Orientation() == TopAbs_REVERSED) ne.Reverse();
      built_edges.push_back(ne);
      if (fast_ok) {
        mw.Add(ne);
        if (!mw.IsDone()) fast_ok = false;
      }
    }
    TopoDS_Wire wire_out;
    if (fast_ok && mw.IsDone()) {
      wire_out = mw.Wire();
    } else if (!built_edges.empty()) {
      // Fall back to ShapeFix_Wire when boolean-trimmed pcurves have endpoint drift (> 1e-7 mm).
      Handle(ShapeExtend_WireData) wd = new ShapeExtend_WireData();
      for (const auto &ne : built_edges) wd->Add(ne);
      ShapeFix_Wire sfw;
      sfw.Load(wd);
      sfw.SetSurface(surf);
      sfw.SetPrecision(1e-3);
      sfw.SetMaxTolerance(1e-2);
      sfw.FixReorder();
      sfw.FixConnected(1e-2);
      sfw.FixClosed(1e-2);
      wire_out = sfw.Wire();
      fast_ok = !wire_out.IsNull();
    }
    if (!fast_ok || wire_out.IsNull()) {
      if (warnings) warnings->push_back("a face boundary could not be rebuilt in the flat; it is left out");
      continue;
    }
    if (w.IsSame(outer)) {
      outer_new = wire_out;
      outer_ok = true;
    } else {
      wires.push_back(wire_out);
    }
  }
  if (!outer_ok) raise(kFailed, "a face's outline could not be rebuilt");
  BRepBuilderAPI_MakeFace mf(surf, outer_new, Standard_True);
  for (auto &w : wires) mf.Add(w);
  if (!mf.IsDone()) raise(kFailed, "a face could not be rebuilt");
  ShapeFix_Face fix(mf.Face());
  fix.Perform();
  return fix.Face();
}

double face_area(const TopoDS_Shape &f) {
  GProp_GProps g;
  BRepGProp::SurfaceProperties(f, g);
  return g.Mass();
}

struct Node {
  int idx = -1;
  int parent = -1;
  TopoDS_Edge via;
  bool cyl = false;
  Aff m;         // raw (u, v) of the face → flat 2D
  gp_Trsf T;     // planes: folded → flat (3D)
  double rin = 0, rn = 0;
  bool up = false;
  gp_Ax1 axis;
};

} // namespace

SheetUnfoldOut sheet_unfold(const TopoDS_Shape &s, uint32_t fixed_face, const Ax3 &frame,
                            double thickness, double k_factor) {
  require(s, "shape");
  const double t = thickness;
  if (!(t > 0)) raise(kInvalid, "sheet thickness must be positive");
  if (!(k_factor >= 0 && k_factor <= 1)) raise(kInvalid, "K-factor must be between 0 and 1");
  SheetUnfoldOut out;
  auto fmap = map_of(s, TopAbs_FACE);
  const TopoDS_Face root = TopoDS::Face(nth(fmap, fixed_face, "fixed face"));
  BRepAdaptor_Surface rs(root, Standard_False);
  if (rs.GetType() != GeomAbs_Plane) raise(kInvalid, "the fixed face of a sheet must be flat");
  gp_Pnt2d rm = mid_uv(root);
  const gp_Dir n = normal_at(root, rm.X(), rm.Y());
  const gp_Pln pl = rs.Plane();
  gp_Pnt o = pnt(frame.origin);
  o.Translate(gp_Vec(n) * -gp_Vec(pl.Location(), o).Dot(gp_Vec(n)));
  gp_Vec xv = vec(frame.xdir);
  xv -= gp_Vec(n) * xv.Dot(gp_Vec(n));
  if (xv.Magnitude() < 1e-9) xv = gp_Vec(pl.Position().XDirection());
  const gp_Ax3 fax(o, n, gp_Dir(xv));
  const gp_Dir xd = fax.XDirection(), yd = fax.YDirection();
  auto to2 = [&](const gp_Pnt &p) {
    gp_Vec d(o, p);
    return gp_Pnt2d(d.Dot(gp_Vec(xd)), d.Dot(gp_Vec(yd)));
  };
  auto to3 = [&](const gp_Pnt2d &p) {
    return o.Translated(gp_Vec(xd) * p.X() + gp_Vec(yd) * p.Y());
  };
  out.frame = Ax3{p3(o), p3(n), p3(xd)};

  // Coaxial twins: a bend has its other side at radius ± t.
  std::vector<std::pair<gp_Ax1, double>> cyls;
  for (int i = 1; i <= fmap.Extent(); ++i) {
    BRepAdaptor_Surface a(TopoDS::Face(fmap(i)), Standard_False);
    if (a.GetType() == GeomAbs_Cylinder) cyls.emplace_back(a.Cylinder().Axis(), a.Cylinder().Radius());
  }
  auto has_twin = [&](const gp_Ax1 &ax, double r) {
    for (auto &c : cyls)
      if (c.first.Direction().IsParallel(ax.Direction(), 1e-6) &&
          gp_Lin(ax).Distance(c.first.Location()) < 1e-5 && std::fabs(c.second - r) < 1e-4)
        return true;
    return false;
  };

  TopTools_IndexedDataMapOfShapeListOfShape e2f;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, e2f);
  std::vector<int> state(fmap.Extent(), -1);
  std::vector<Node> nodes;
  {
    Node r;
    r.idx = static_cast<int>(fixed_face);
    r.m = Aff::from3(to2(rs.Value(0, 0)), to2(rs.Value(1, 0)), to2(rs.Value(0, 1)));
    nodes.push_back(r);
    state[fixed_face] = 0;
  }
  std::vector<std::string> warnings;
  std::deque<int> queue{0};
  while (!queue.empty()) {
    const int ni = queue.front();
    queue.pop_front();
    const TopoDS_Face F = TopoDS::Face(fmap(nodes[ni].idx + 1));
    for (TopExp_Explorer ex(F, TopAbs_EDGE); ex.More(); ex.Next()) {
      const TopoDS_Edge E = TopoDS::Edge(ex.Current());
      if (BRep_Tool::Degenerated(E) || !e2f.Contains(E)) continue;
      const TopTools_ListOfShape &adj = e2f.FindFromKey(E);
      if (adj.Extent() != 2) continue;
      for (TopTools_ListOfShape::Iterator it(adj); it.More(); it.Next()) {
        const TopoDS_Face G = TopoDS::Face(it.Value());
        if (G.IsSame(F)) continue;
        const int gi = fmap.FindIndex(G) - 1;
        if (gi < 0 || state[gi] != -1) continue;
        double f, l;
        BRep_Tool::Range(E, f, l);
        const double tm = 0.5 * (f + l);
        gp_Pnt2d uvF = uv_on(E, F, tm), uvG = uv_on(E, G, tm);
        gp_Dir nF = normal_at(F, uvF.X(), uvF.Y()), nG = normal_at(G, uvG.X(), uvG.Y());
        if (nF.Dot(nG) < 0.9999) continue;  // a corner: thickness faces, hole walls, side B
        BRepAdaptor_Surface gs(G, Standard_False);
        const Node &P = nodes[ni];
        gp_Pnt2d p0 = P.m.apply(uv_on(E, F, f)), p1 = P.m.apply(uv_on(E, F, l));
        if (p0.Distance(p1) < 1e-9) continue;
        Node c;
        c.idx = gi;
        c.parent = ni;
        c.via = E;
        if (gs.GetType() == GeomAbs_Plane) {
          BRepAdaptor_Curve ec(E);
          gp_Pnt P0 = ec.Value(f), P1 = ec.Value(l);
          gp_Pnt2d gm = mid_uv(G);
          gp_Dir NG = normal_at(G, gm.X(), gm.Y());
          gp_Vec ev(P0, P1);
          gp_Pnt Q0 = to3(p0), Q1 = to3(p1);
          gp_Ax3 from(P0, NG, gp_Dir(ev));
          gp_Ax3 to(Q0, n, gp_Dir(gp_Vec(Q0, Q1)));
          c.T.SetDisplacement(from, to);
          c.m = Aff::from3(to2(gs.Value(0, 0).Transformed(c.T)), to2(gs.Value(1, 0).Transformed(c.T)),
                           to2(gs.Value(0, 1).Transformed(c.T)));
        } else if (gs.GetType() == GeomAbs_Cylinder) {
          const gp_Cylinder cy = gs.Cylinder();
          const double rho = cy.Radius();
          gp_Pnt2d gm = mid_uv(G);
          gp_Pnt Pm;
          gp_Vec du, dv;
          gs.D1(gm.X(), gm.Y(), Pm, du, dv);
          gp_Dir N = normal_at(G, gm.X(), gm.Y());
          gp_Lin axl(cy.Axis());
          gp_Pnt foot = ElCLib::Value(ElCLib::Parameter(axl, Pm), axl);
          gp_Vec radial(foot, Pm);
          if (radial.Magnitude() < 1e-12) continue;
          c.up = N.Dot(gp_Dir(radial)) < 0;  // side A on the inside of the bend
          c.rin = c.up ? rho : rho - t;
          if (c.rin < -1e-9 || !has_twin(cy.Axis(), c.up ? rho + t : rho - t)) {
            std::ostringstream m;
            m << "a rounded edge (r " << rho << " mm) is not a bend of this sheet; the flat pattern leaves it out";
            warnings.push_back(m.str());
            state[gi] = -2;
            continue;
          }
          c.rin = std::max(c.rin, 0.0);
          c.rn = c.rin + k_factor * t;
          c.cyl = true;
          c.axis = cy.Axis();
          const double sg = du.Crossed(dv).Dot(gp_Vec(N)) > 0 ? 1.0 : -1.0;
          Aff L;
          L.a = sg * c.rn;
          gp_Pnt2d q0 = L.apply(uv_on(E, G, f)), q1 = L.apply(uv_on(E, G, l));
          if (q0.Distance(q1) < 1e-9) continue;
          const double ang = std::atan2(p1.Y() - p0.Y(), p1.X() - p0.X()) -
                             std::atan2(q1.Y() - q0.Y(), q1.X() - q0.X());
          Aff R;
          R.a = std::cos(ang);
          R.b = -std::sin(ang);
          R.c = std::sin(ang);
          R.d = std::cos(ang);
          gp_Pnt2d rq0 = R.apply(q0);
          R.e = p0.X() - rq0.X();
          R.f = p0.Y() - rq0.Y();
          c.m = L.then(R);
        } else {
          warnings.push_back("a curved face continues the sheet but cannot be flattened (only flat faces and "
                             "cylindrical bends unfold); the flat pattern leaves it out");
          state[gi] = -2;
          continue;
        }
        state[gi] = static_cast<int>(nodes.size());
        nodes.push_back(c);
        queue.push_back(static_cast<int>(nodes.size()) - 1);
      }
    }
  }

  // Develop every side-A face onto the flat plane.
  Handle(Geom_Plane) gpl = new Geom_Plane(fax);
  BRep_Builder bb;
  TopoDS_Compound faces_flat;
  bb.MakeCompound(faces_flat);
  std::vector<TopoDS_Face> flat;
  double faces_area = 0;
  for (auto &nd : nodes) {
    const TopoDS_Face F = TopoDS::Face(fmap(nd.idx + 1));
    TopoDS_Face ff;
    if (!nd.cyl) {
      ff = TopoDS::Face(BRepBuilderAPI_Transform(F, nd.T, Standard_True).Shape());
    } else {
      ff = face_from_mapped(F, nd.m, gpl, &warnings);
    }
    gp_Pnt2d fm = mid_uv(ff);
    if (normal_at(ff, fm.X(), fm.Y()).Dot(n) < 0) ff.Reverse();
    double a = face_area(ff);
    faces_area += a;
    flat.push_back(ff);
    bb.Add(faces_flat, ff);
    SheetFaceOut fo;
    fo.face = static_cast<uint32_t>(nd.idx);
    fo.parent = nd.parent < 0 ? -1 : nodes[nd.parent].idx;
    fo.bend = nd.cyl;
    if (!nd.cyl) {
      gp_Trsf inv = nd.T.Inverted();
      for (int r = 1; r <= 3; ++r)
        for (int col = 1; col <= 4; ++col) fo.to_folded.push_back(inv.Value(r, col));
    }
    out.faces.push_back(fo);

    if (nd.cyl) {
      double u0, u1, v0, v1;
      BRepTools::UVBounds(F, u0, u1, v0, v1);
      double f, l;
      BRep_Tool::Range(nd.via, f, l);
      const double ue = uv_on(nd.via, F, 0.5 * (f + l)).X();
      const bool from_low = std::fabs(ue - u0) <= std::fabs(ue - u1);
      const double us = from_low ? u0 : u1, uend = from_low ? u1 : u0, sgn = from_low ? 1.0 : -1.0;
      SheetBendOut b;
      b.face = static_cast<uint32_t>(nd.idx);
      b.parent = static_cast<uint32_t>(nodes[nd.parent].idx);
      b.radius = nd.rin;
      b.angle = u1 - u0;
      b.up = nd.up;
      b.neutral = nd.rn;
      b.length = v1 - v0;
      b.area = a;
      b.axis_origin = p3(nd.axis.Location());
      b.axis_dir = p3(nd.axis.Direction());
      for (double u : {us, 0.5 * (u0 + u1), uend})
        for (double v : {v0, v1}) {
          gp_Pnt2d q = nd.m.apply(gp_Pnt2d(u, v));
          b.lines.push_back(q.X());
          b.lines.push_back(q.Y());
        }
      BRepAdaptor_Surface cs(F, Standard_False);
      gp_Pnt S0;
      gp_Vec du, dv;
      cs.D1(us, v0, S0, du, dv);
      gp_Dir s3(du * sgn), n3 = normal_at(F, us, v0);
      gp_Vec2d sf2 = nd.m.dir(gp_Vec2d(sgn, 0));
      gp_Pnt O2 = to3(nd.m.apply(gp_Pnt2d(us, v0)));
      gp_Vec sf = gp_Vec(xd) * sf2.X() + gp_Vec(yd) * sf2.Y();
      sf.Normalize();
      for (const gp_XYZ &x : {S0.XYZ(), s3.XYZ(), n3.XYZ(), O2.XYZ(), sf.XYZ()}) {
        b.fold.push_back(x.X());
        b.fold.push_back(x.Y());
        b.fold.push_back(x.Z());
      }
      out.bends.push_back(b);
    }
  }
  out.faces_flat = wrap(faces_flat);
  out.faces_area = faces_area;

  // One flat face: sew the developed faces along their shared edges and merge.
  TopoDS_Shape merged;
  {
    BRepBuilderAPI_Sewing sew(1e-5);
    for (auto &f : flat) sew.Add(f);
    sew.Perform();
    ShapeUpgrade_UnifySameDomain u(sew.SewedShape(), Standard_True, Standard_True, Standard_True);
    u.Build();
    merged = u.Shape();
  }
  int nfaces = 0;
  for (TopExp_Explorer ex(merged, TopAbs_FACE); ex.More(); ex.Next()) ++nfaces;
  if (nfaces > 1) {
    // Faces that overlap (or failed to sew) are fused, so the outline is the union.
    TopTools_ListOfShape args, tools;
    bool first = true;
    for (TopExp_Explorer ex(merged, TopAbs_FACE); ex.More(); ex.Next()) {
      if (first) args.Append(ex.Current());
      else tools.Append(ex.Current());
      first = false;
    }
    BRepAlgoAPI_Fuse fu;
    fu.SetArguments(args);
    fu.SetTools(tools);
    fu.SetFuzzyValue(1e-5);
    fu.SetNonDestructive(Standard_True);
    fu.Build();
    if (fu.IsDone()) {
      ShapeUpgrade_UnifySameDomain u(fu.Shape(), Standard_True, Standard_True, Standard_True);
      u.Build();
      merged = u.Shape();
    }
  }
  double area = 0;
  TopoDS_Compound solids;
  bb.MakeCompound(solids);
  uint32_t loop = 0;
  for (TopExp_Explorer ex(merged, TopAbs_FACE); ex.More(); ex.Next()) {
    TopoDS_Face face = TopoDS::Face(ex.Current());
    gp_Pnt2d fm = mid_uv(face);
    if (normal_at(face, fm.X(), fm.Y()).Dot(n) < 0) face.Reverse();
    area += face_area(face);
    BRepPrimAPI_MakePrism pr(face, gp_Vec(n) * -t, Standard_True);
    if (pr.IsDone()) bb.Add(solids, pr.Shape());
    const TopoDS_Wire ow = BRepTools::OuterWire(face);
    for (TopExp_Explorer wx(face, TopAbs_WIRE); wx.More(); wx.Next(), ++loop) {
      const TopoDS_Wire &w = TopoDS::Wire(wx.Current());
      for (BRepTools_WireExplorer we(w, face); we.More(); we.Next()) {
        const TopoDS_Edge &e = we.Current();
        if (BRep_Tool::Degenerated(e)) continue;
        SheetEdgeOut eo;
        eo.outer = w.IsSame(ow);
        eo.loop_index = loop;
        BRepAdaptor_Curve c(e);
        const bool rev = e.Orientation() == TopAbs_REVERSED;
        const double a0 = rev ? c.LastParameter() : c.FirstParameter();
        const double a1 = rev ? c.FirstParameter() : c.LastParameter();
        gp_Pnt2d s0 = to2(c.Value(a0)), s1 = to2(c.Value(a1)), sm = to2(c.Value(0.5 * (a0 + a1)));
        auto push = [&](const gp_Pnt2d &p) {
          eo.points.push_back(p.X());
          eo.points.push_back(p.Y());
        };
        if (c.GetType() == GeomAbs_Line) {
          eo.kind = 0;
          eo.data = {s0.X(), s0.Y(), s1.X(), s1.Y()};
          push(s0);
          push(s1);
        } else {
          if (c.GetType() == GeomAbs_Circle) {
            gp_Pnt2d ctr = to2(c.Circle().Location());
            const bool full = s0.Distance(s1) < 1e-9;
            eo.kind = full ? 3 : 1;
            eo.data = {s0.X(), s0.Y(), sm.X(), sm.Y(), s1.X(), s1.Y(), ctr.X(), ctr.Y(), c.Circle().Radius()};
          } else {
            eo.kind = 2;
          }
          GCPnts_QuasiUniformDeflection q(c, 0.005, std::min(a0, a1), std::max(a0, a1));
          if (q.IsDone() && q.NbPoints() >= 2) {
            const int np = q.NbPoints();
            for (int i = 0; i < np; ++i) push(to2(q.Value(rev ? np - i : i + 1)));
          } else {
            push(s0);
            push(sm);
            push(s1);
          }
        }
        out.edges.push_back(eo);
      }
    }
  }
  out.flat = wrap(solids);
  out.area = area;
  for (auto &w : warnings) out.warnings.push_back(rust::String(w));
  return out;
}

SharedShape sheet_wrap(const TopoDS_Shape &faces, const Ax3 &flat, const Ax3 &bend, double r_inner,
                       double thickness, double r_neutral, bool up) {
  require(faces, "strip");
  if (!(thickness > 0) || !(r_neutral > 0) || r_inner < 0) raise(kInvalid, "bend sizes must be positive");
  const double t = thickness;
  const gp_Ax3 fl(pnt(flat.origin), dir(flat.dir, "flat normal"), dir(flat.xdir, "flat direction"));
  const gp_Dir n3 = dir(bend.dir, "bend normal");
  gp_Vec s3v = vec(bend.xdir);
  s3v -= gp_Vec(n3) * s3v.Dot(gp_Vec(n3));
  const gp_Dir s3(s3v);
  const gp_Dir w3 = n3.Crossed(s3);
  const gp_Pnt O3 = pnt(bend.origin);
  // Side A's cylinder: (u, v) = (s / r_n, ±w); see the module comment in src/sheet.rs.
  const double rhoA = up ? r_inner : r_inner + t;
  const gp_Pnt C = O3.Translated(gp_Vec(n3) * (up ? r_inner : -(r_inner + t)));
  const gp_Ax3 cax = up ? gp_Ax3(C, w3.Reversed(), n3.Reversed()) : gp_Ax3(C, w3, n3);
  if (rhoA <= 1e-9) raise(kInvalid, "a bend needs a radius on side A");
  Handle(Geom_CylindricalSurface) cyl = new Geom_CylindricalSurface(cax, rhoA);
  Aff m;
  m.a = 1.0 / r_neutral;
  m.d = up ? -1.0 : 1.0;
  BRep_Builder bb;
  TopoDS_Compound res;
  bb.MakeCompound(res);
  int count = 0;
  for (TopExp_Explorer ex(faces, TopAbs_FACE); ex.More(); ex.Next()) {
    const TopoDS_Face src = TopoDS::Face(ex.Current());
    // Re-express the face on the strip frame's plane so its pcurves are (s, w).
    TopoDS_Wire outer = BRepTools::OuterWire(src);
    std::vector<TopoDS_Wire> inner;
    TopoDS_Wire outer_new;
    bool ok = false;
    for (TopExp_Explorer wx(src, TopAbs_WIRE); wx.More(); wx.Next()) {
      const TopoDS_Wire &w = TopoDS::Wire(wx.Current());
      BRepBuilderAPI_MakeWire mw;
      for (BRepTools_WireExplorer we(w, src); we.More(); we.Next()) {
        const TopoDS_Edge &e = we.Current();
        if (BRep_Tool::Degenerated(e)) continue;
        double f, l;
        Handle(Geom_Curve) c3 = BRep_Tool::Curve(e, f, l);
        if (c3.IsNull()) continue;
        Handle(Geom2d_Curve) c2 = GeomAPI::To2d(new Geom_TrimmedCurve(c3, f, l), gp_Pln(fl));
        double nf = 0, nl = 0;
        Handle(Geom2d_Curve) mc = map_curve(c2, c2->FirstParameter(), c2->LastParameter(), m, nf, nl);
        if (mc.IsNull()) continue;
        TopoDS_Edge ne = BRepBuilderAPI_MakeEdge(mc, cyl, nf, nl);
        BRepLib::BuildCurves3d(ne);
        if (e.Orientation() == TopAbs_REVERSED) ne.Reverse();
        mw.Add(ne);
        if (!mw.IsDone()) break;
      }
      if (!mw.IsDone()) raise(kFailed, "a strip boundary could not be wrapped onto the bend");
      if (w.IsSame(outer)) {
        outer_new = mw.Wire();
        ok = true;
      } else {
        inner.push_back(mw.Wire());
      }
    }
    if (!ok) continue;
    BRepBuilderAPI_MakeFace mf(cyl, outer_new, Standard_True);
    for (auto &w : inner) mf.Add(w);
    if (!mf.IsDone()) raise(kFailed, "the bend face could not be built");
    ShapeFix_Face fix(mf.Face());
    fix.Perform();
    TopoDS_Face face = fix.Face();
    // Thicken towards side B: away from the axis for an up bend, towards it for a down bend.
    gp_Pnt2d fm = mid_uv(face);
    BRepAdaptor_Surface fs(face, Standard_False);
    gp_Pnt P = fs.Value(fm.X(), fm.Y());
    gp_Lin axl(cax.Axis());
    gp_Pnt foot = ElCLib::Value(ElCLib::Parameter(axl, P), axl);
    gp_Vec outward(foot, P);
    gp_Dir N = normal_at(face, fm.X(), fm.Y());
    const double towards_b = (N.Dot(gp_Dir(outward)) > 0) == up ? t : -t;
    BRepOffsetAPI_MakeThickSolid mk;
    mk.MakeThickSolidBySimple(face, towards_b);
    mk.Build();
    if (!mk.IsDone()) raise(kFailed, "the bend could not be thickened");
    TopoDS_Shape solid = mk.Shape();
    for (TopExp_Explorer sx(solid, TopAbs_SOLID); sx.More(); sx.Next()) {
      TopoDS_Solid so = TopoDS::Solid(sx.Current());
      BRepLib::OrientClosedSolid(so);
      bb.Add(res, so);
    }
    ++count;
  }
  if (count == 0) raise(kInvalid, "nothing to wrap: the strip has no face on the sheet's side");
  return wrap(res);
}

} // namespace gc_occt
