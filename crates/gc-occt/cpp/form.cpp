// Form features (R7-E): sketch regions wrapped onto cylinders, cones and
// planes (Wrap, Emboss, Deboss, Scribe), and sweeps that keep their section
// square to an axis (Coil).
#include "internal.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <memory>
#include <vector>

#include <BRepAdaptor_Surface.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepGProp_Face.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GeomAPI_IntCS.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <Geom2dAPI_PointsToBSpline.hxx>
#include <Geom2dConvert.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <Geom2d_Line.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GeomAdaptor_Surface.hxx>
#include <Geom_Line.hxx>
#include <Geom_Surface.hxx>
#include <IntCurvesFace_Intersector.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColgp_Array1OfPnt2d.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Cone.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Lin.hxx>
#include <gp_Pln.hxx>

namespace gc_occt {

namespace {

double shift_into(double t, double t0, double t1, bool periodic, double period) {
  if (!periodic || !(period > 0.0)) return t;
  const double mid = 0.5 * (t0 + t1);
  return t + std::round((mid - t) / period) * period;
}

// Sketch-plane point (as 3D) → target surface (u, v). Planes and cylinders
// are affine in the sketch coordinates, so pcurves map exactly; cones use
// polar development; any other curved surface projects along the sketch normal.
struct WrapMap {
  int kind = 0; // 0 plane, 1 cylinder, 2 cone, 3 general curved surface
  gp_Pnt o;
  gp_Dir xd, yd, a, r0;
  gp_Dir tu;
  double radius = 0, theta0 = 0, sin_a = 0, cos_a = 1;
  gp_Pnt apex;

  // General curved surface projection (kind == 3).
  Handle(Geom_Surface) surf;
  gp_Dir n;
  std::shared_ptr<IntCurvesFace_Intersector> intersector;
  gp_Pnt face_center;
  double face_diag = 100.0;
  double u0 = 0, u1 = 0, v0 = 0, v1 = 0;
  bool u_periodic = false, v_periodic = false;
  double u_period = 0, v_period = 0;

  gp_Pnt2d map(const gp_Pnt &x) const {
    gp_Vec d(o, x);
    switch (kind) {
    case 0: return gp_Pnt2d(d.Dot(gp_Vec(xd)), d.Dot(gp_Vec(yd)));
    case 1: return gp_Pnt2d(theta0 + d.Dot(gp_Vec(tu)) / radius, d.Dot(gp_Vec(a)));
    default: {
      gp_Vec e(apex, x);
      double h = e.Dot(gp_Vec(a));
      double rho_ = h / cos_a;
      double s = e.Dot(gp_Vec(tu));
      double rho = (rho_ < 0 ? -1.0 : 1.0) * std::hypot(rho_, s);
      double psi = std::atan2(s, std::fabs(rho_));
      double sign = rho * sin_a > 0 ? 1.0 : -1.0;
      return gp_Pnt2d(theta0 + sign * psi / std::fabs(sin_a), rho - radius / sin_a);
    }
    }
  }

  gp_Pnt2d unwrap(const gp_Pnt2d &p, const gp_Pnt2d &ref) const {
    double u = p.X(), v = p.Y();
    if (u_periodic && u_period > 0.0) u += std::round((ref.X() - u) / u_period) * u_period;
    if (v_periodic && v_period > 0.0) v += std::round((ref.Y() - v) / v_period) * v_period;
    return gp_Pnt2d(u, v);
  }

  gp_Pnt2d shift_domain(const gp_Pnt2d &p) const {
    return gp_Pnt2d(shift_into(p.X(), u0, u1, u_periodic, u_period),
                    shift_into(p.Y(), v0, v1, v_periodic, v_period));
  }

  gp_Pnt2d map_general(const gp_Pnt &x, const gp_Pnt2d *prev_uv) const {
    const double span = x.Distance(face_center) + face_diag * 2.0 + 1000.0;
    // 1. Ray intersection with the trimmed target face (preferring front-most along +n).
    if (intersector) {
      try {
        intersector->Perform(gp_Lin(x, n), -span, span);
        if (intersector->IsDone() && intersector->NbPnt() > 0) {
          int best = -1;
          double best_w = -std::numeric_limits<double>::infinity();
          for (int i = 1; i <= intersector->NbPnt(); ++i) {
            const double w = intersector->WParameter(i);
            if (w > best_w) {
              best_w = w;
              best = i;
            }
          }
          if (best >= 1) {
            return gp_Pnt2d(intersector->UParameter(best), intersector->VParameter(best));
          }
        }
      } catch (const Standard_Failure &) {
      }
    }
    // 2. Ray intersection with the underlying untrimmed surface (handles seam grazes
    //    or sketch points extending slightly past face trim).
    try {
      Handle(Geom_Line) line = new Geom_Line(x, n);
      GeomAPI_IntCS ics(line, surf);
      if (ics.IsDone() && ics.NbPoints() > 0) {
        bool found_in_uv = false;
        double best_w = -std::numeric_limits<double>::infinity();
        gp_Pnt2d best_uv;
        const double u_pad = std::fabs(u1 - u0) * 0.05 + 1e-4;
        const double v_pad = std::fabs(v1 - v0) * 0.05 + 1e-4;
        for (int i = 1; i <= ics.NbPoints(); ++i) {
          double u = 0, v = 0, w = 0;
          ics.Parameters(i, u, v, w);
          const double uc = shift_into(u, u0, u1, u_periodic, u_period);
          const double vc = shift_into(v, v0, v1, v_periodic, v_period);
          const bool in_uv = uc >= u0 - u_pad && uc <= u1 + u_pad && vc >= v0 - v_pad && vc <= v1 + v_pad;
          if (in_uv && !found_in_uv) {
            found_in_uv = true;
            best_w = w;
            best_uv = gp_Pnt2d(uc, vc);
          } else if (in_uv == found_in_uv && w > best_w) {
            best_w = w;
            best_uv = gp_Pnt2d(uc, vc);
          }
        }
        if (std::isfinite(best_w)) return best_uv;
      }
    } catch (const Standard_Failure &) {
    }
    // 3. Nearest-point fallback on the surface (seeded at previous depth along +n
    //    so boundary grazes stay on the front sheet).
    gp_Pnt seed = x;
    if (prev_uv != nullptr) {
      const gp_Pnt p_prev = surf->Value(prev_uv->X(), prev_uv->Y());
      const double w_prev = gp_Vec(x, p_prev).Dot(gp_Vec(n));
      seed = x.Translated(gp_Vec(n) * w_prev);
    }
    try {
      double su0 = 0, su1 = 0, sv0 = 0, sv1 = 0;
      surf->Bounds(su0, su1, sv0, sv1);
      const double bu0 = std::max(u0, su0), bu1 = std::min(u1, su1);
      const double bv0 = std::max(v0, sv0), bv1 = std::min(v1, sv1);
      if (bu1 > bu0 && bv1 > bv0) {
        GeomAPI_ProjectPointOnSurf pr(seed, surf, bu0, bu1, bv0, bv1);
        if (pr.NbPoints() > 0) {
          double u = 0, v = 0;
          pr.LowerDistanceParameters(u, v);
          return gp_Pnt2d(u, v);
        }
      }
    } catch (const Standard_Failure &) {
    }
    try {
      GeomAPI_ProjectPointOnSurf pr(seed, surf);
      if (pr.NbPoints() > 0) {
        double u = 0, v = 0;
        pr.LowerDistanceParameters(u, v);
        return gp_Pnt2d(u, v);
      }
    } catch (const Standard_Failure &) {
    }
    raise(kFailed, "could not project the sketch onto the target face");
  }
};

WrapMap wrap_map(const TopoDS_Face &tf, const Handle(Geom_Surface) & surf, const gp_Dir &n) {
  GeomAdaptor_Surface ad(surf);
  WrapMap m;
  switch (ad.GetType()) {
  case GeomAbs_Plane: {
    gp_Pln pl = ad.Plane();
    m.kind = 0;
    m.o = pl.Location();
    m.xd = pl.Position().XDirection();
    m.yd = pl.Position().YDirection();
    return m;
  }
  case GeomAbs_Cylinder:
  case GeomAbs_Cone: {
    gp_Ax3 pos = ad.GetType() == GeomAbs_Cylinder ? ad.Cylinder().Position() : ad.Cone().Position();
    m.o = pos.Location();
    m.xd = pos.XDirection();
    m.yd = pos.YDirection();
    m.a = pos.Direction();
    gp_Vec nv(n), av(m.a);
    gp_Vec r = nv - av * nv.Dot(av);
    if (r.Magnitude() < 1e-6)
      raise(kInvalid, "the sketch plane is square to the face's axis: sketch on a plane parallel to the axis "
                      "(for a vertical cylinder, the Front or Right plane)");
    m.r0 = gp_Dir(r);
    m.theta0 = std::atan2(gp_Vec(m.r0).Dot(gp_Vec(m.yd)), gp_Vec(m.r0).Dot(gp_Vec(m.xd)));
    m.tu = gp_Dir(gp_Vec(m.xd) * -std::sin(m.theta0) + gp_Vec(m.yd) * std::cos(m.theta0));
    if (ad.GetType() == GeomAbs_Cylinder) {
      m.kind = 1;
      m.radius = ad.Cylinder().Radius();
    } else {
      gp_Cone c = ad.Cone();
      m.kind = 2;
      m.radius = c.RefRadius();
      m.sin_a = std::sin(c.SemiAngle());
      m.cos_a = std::cos(c.SemiAngle());
      m.apex = c.Apex();
    }
    return m;
  }
  default: {
    m.kind = 3;
    m.surf = surf;
    m.n = n;
    BRepTools::UVBounds(tf, m.u0, m.u1, m.v0, m.v1);
    m.u_periodic = surf->IsUPeriodic() == Standard_True;
    m.v_periodic = surf->IsVPeriodic() == Standard_True;
    if (m.u_periodic) m.u_period = surf->UPeriod();
    if (m.v_periodic) m.v_period = surf->VPeriod();
    Bnd_Box bb;
    BRepBndLib::Add(tf, bb);
    if (!bb.IsVoid()) {
      double xmin, ymin, zmin, xmax, ymax, zmax;
      bb.Get(xmin, ymin, zmin, xmax, ymax, zmax);
      m.face_center = gp_Pnt(0.5 * (xmin + xmax), 0.5 * (ymin + ymax), 0.5 * (zmin + zmax));
      m.face_diag = gp_Pnt(xmin, ymin, zmin).Distance(gp_Pnt(xmax, ymax, zmax));
    }
    try {
      m.intersector = std::make_shared<IntCurvesFace_Intersector>(tf, 1e-6, Standard_True, Standard_True);
    } catch (const Standard_Failure &) {
    }
    return m;
  }
  }
}

Handle(Geom2d_BSplineCurve) make_poly_2d(const std::vector<gp_Pnt2d> &pts) {
  const int k = static_cast<int>(pts.size());
  TColgp_Array1OfPnt2d poles(1, k);
  TColStd_Array1OfReal knots(1, k);
  TColStd_Array1OfInteger mults(1, k);
  double s = 0.0;
  for (int i = 0; i < k; ++i) {
    poles.SetValue(i + 1, pts[i]);
    if (i > 0) s += std::max(pts[i].Distance(pts[i - 1]), 1e-9);
    knots.SetValue(i + 1, s);
    mults.SetValue(i + 1, (i == 0 || i == k - 1) ? 2 : 1);
  }
  return new Geom2d_BSplineCurve(poles, knots, mults, 1);
}

Handle(Geom2d_BSplineCurve) fit_pcurve_2d(const std::vector<gp_Pnt2d> &raw) {
  std::vector<gp_Pnt2d> pts;
  pts.reserve(raw.size());
  pts.push_back(raw.front());
  for (size_t i = 1; i + 1 < raw.size(); ++i) {
    if (raw[i].Distance(pts.back()) > 1e-9 && raw[i].Distance(raw.back()) > 1e-9) {
      pts.push_back(raw[i]);
    }
  }
  if (raw.back().Distance(pts.back()) > 1e-12) {
    pts.push_back(raw.back());
  }
  if (pts.size() < 2) raise(kFailed, "a wrapped edge collapsed to a point on the target face");

  const gp_Pnt2d &p0 = pts.front();
  const gp_Pnt2d &p1 = pts.back();
  const double chord = p0.Distance(p1);
  bool straight = false;
  if (chord > 1e-9) {
    const double dx = (p1.X() - p0.X()) / chord;
    const double dy = (p1.Y() - p0.Y()) / chord;
    double max_dev = 0.0;
    bool monotonic = true;
    double prev_proj = 0.0;
    for (size_t i = 1; i + 1 < pts.size(); ++i) {
      const double vx = pts[i].X() - p0.X();
      const double vy = pts[i].Y() - p0.Y();
      const double proj = vx * dx + vy * dy;
      const double perp = std::fabs(vx * dy - vy * dx);
      if (perp > max_dev) max_dev = perp;
      if (proj < prev_proj - 1e-9 || proj > chord + 1e-9) monotonic = false;
      prev_proj = proj;
    }
    straight = monotonic && max_dev < 1e-7;
  }
  if (straight) return make_poly_2d({p0, p1});

  if (pts.size() >= 4) {
    try {
      TColgp_Array1OfPnt2d arr(1, static_cast<int>(pts.size()));
      for (size_t i = 0; i < pts.size(); ++i) arr.SetValue(static_cast<int>(i) + 1, pts[i]);
      Geom2dAPI_PointsToBSpline fit(arr, 3, 8, GeomAbs_C2, 1e-6);
      if (fit.IsDone()) {
        Handle(Geom2d_BSplineCurve) b = Handle(Geom2d_BSplineCurve)::DownCast(fit.Curve()->Copy());
        b->SetPole(1, pts.front());
        b->SetPole(b->NbPoles(), pts.back());
        return b;
      }
    } catch (const Standard_Failure &) {
    }
  }
  return make_poly_2d(pts);
}

bool is_linear_2d(const Handle(Geom2d_Curve) & c) {
  if (c->IsKind(STANDARD_TYPE(Geom2d_Line))) return true;
  if (Handle(Geom2d_TrimmedCurve) tc = Handle(Geom2d_TrimmedCurve)::DownCast(c)) {
    return tc->BasisCurve()->IsKind(STANDARD_TYPE(Geom2d_Line));
  }
  return false;
}

// The flat edge's 2D curve (in its plane's coordinates) carried onto the target surface.
Handle(Geom2d_Curve) mapped_pcurve(const TopoDS_Edge &e, const TopoDS_Face &flat, const WrapMap &m, double &f,
                                   double &l) {
  Handle(Geom2d_Curve) c = BRep_Tool::CurveOnSurface(e, flat, f, l);
  if (c.IsNull()) raise(kFailed, "a region edge has no curve on its sketch plane");
  Handle(Geom_Surface) ps = BRep_Tool::Surface(flat);
  auto to3d = [&](const gp_Pnt2d &p) { return ps->Value(p.X(), p.Y()); };
  if (m.kind < 2) {
    // Affine: transform the B-spline poles (exact, rational ones included).
    Handle(Geom2d_BSplineCurve) b =
        Geom2dConvert::CurveToBSplineCurve(new Geom2d_TrimmedCurve(c, f, l), Convert_QuasiAngular);
    b = Handle(Geom2d_BSplineCurve)::DownCast(b->Copy());
    for (int i = 1; i <= b->NbPoles(); ++i) b->SetPole(i, m.map(to3d(b->Pole(i))));
    f = b->FirstParameter();
    l = b->LastParameter();
    return b;
  }
  // Cone: sample the developed curve and refit.
  const int n = 48;
  TColgp_Array1OfPnt2d pts(1, n + 1);
  for (int i = 0; i <= n; ++i) pts.SetValue(i + 1, m.map(to3d(c->Value(f + (l - f) * i / n))));
  Geom2dAPI_PointsToBSpline fit(pts, 3, 8, GeomAbs_C2, 1e-7);
  if (!fit.IsDone()) raise(kFailed, "could not wrap a curve onto the cone");
  Handle(Geom2d_BSplineCurve) b = fit.Curve();
  f = b->FirstParameter();
  l = b->LastParameter();
  return b;
}

// The wire carried onto the surface, turned so that it runs counter-clockwise in
// the surface's (u, v) when `outer`, clockwise when a hole: the orientation a
// forward face needs (ShapeFix cannot tell on a periodic surface).
TopoDS_Wire wrap_wire(const TopoDS_Wire &w, const TopoDS_Face &flat, const Handle(Geom_Surface) & surf,
                      const WrapMap &m, bool outer, const gp_Pnt2d *anchor_in = nullptr,
                      gp_Pnt2d *center_out = nullptr) {
  BRepBuilderAPI_MakeWire mw;
  double area2 = 0;
  bool have = false;
  gp_Pnt2d prev;

  if (m.kind == 3) {
    Handle(Geom_Surface) ps = BRep_Tool::Surface(flat);
    auto to3d = [&](const gp_Pnt2d &p) { return ps->Value(p.X(), p.Y()); };

    std::vector<std::pair<TopoDS_Edge, TopAbs_Orientation>> edges;
    for (BRepTools_WireExplorer ex(w, flat); ex.More(); ex.Next()) {
      edges.emplace_back(ex.Current(), ex.Orientation());
    }
    if (edges.empty()) raise(kFailed, "the sketch wire has no edges");

    bool have_cur = anchor_in != nullptr;
    gp_Pnt2d cur_uv = anchor_in != nullptr ? *anchor_in : gp_Pnt2d(0.0, 0.0);
    bool have_start = false;
    gp_Pnt first_3d, prev_3d;
    gp_Pnt2d first_uv;
    double sum_u = 0.0, sum_v = 0.0;
    int sum_n = 0;

    for (size_t ei = 0; ei < edges.size(); ++ei) {
      const TopoDS_Edge &e = edges[ei].first;
      const bool rev = edges[ei].second == TopAbs_REVERSED;
      double f = 0, l = 0;
      Handle(Geom2d_Curve) c = BRep_Tool::CurveOnSurface(e, flat, f, l);
      if (c.IsNull()) raise(kFailed, "a region edge has no curve on its sketch plane");

      int ns = 48;
      if (is_linear_2d(c)) {
        const double len3d = to3d(c->Value(f)).Distance(to3d(c->Value(l)));
        ns = std::clamp(static_cast<int>(std::ceil(len3d / 2.0)), 8, 48);
      }
      std::vector<gp_Pnt2d> pts(static_cast<size_t>(ns) + 1);
      for (int i = 0; i <= ns; ++i) {
        const double t = rev ? l + (f - l) * i / ns : f + (l - f) * i / ns;
        const gp_Pnt p3d = to3d(c->Value(t));
        gp_Pnt2d uv;
        if (i == 0 && ei > 0 && p3d.Distance(prev_3d) < 1e-6) {
          uv = cur_uv;
        } else {
          uv = m.map_general(p3d, have_cur ? &cur_uv : nullptr);
          uv = have_cur ? m.unwrap(uv, cur_uv) : m.shift_domain(uv);
          if (i == ns && ei + 1 == edges.size() && have_start && p3d.Distance(first_3d) < 1e-6 &&
              uv.Distance(first_uv) < 1e-3) {
            uv = first_uv;
          }
        }
        cur_uv = uv;
        have_cur = true;
        if (i == 0 && ei == 0) {
          first_3d = p3d;
          first_uv = uv;
          have_start = true;
        }
        if (i == ns) prev_3d = p3d;
        pts[static_cast<size_t>(rev ? (ns - i) : i)] = uv;
        sum_u += uv.X();
        sum_v += uv.Y();
        ++sum_n;
      }
      Handle(Geom2d_BSplineCurve) bc = fit_pcurve_2d(pts);
      const double bf = bc->FirstParameter();
      const double bl = bc->LastParameter();
      BRepBuilderAPI_MakeEdge me(bc, surf, bf, bl);
      if (!me.IsDone()) raise(kFailed, "could not build a wrapped edge");
      TopoDS_Edge ne = me.Edge();
      for (int k = 0; k <= 16; ++k) {
        const double t = rev ? bl + (bf - bl) * k / 16 : bf + (bl - bf) * k / 16;
        const gp_Pnt2d q = bc->Value(t);
        if (have) area2 += prev.X() * q.Y() - q.X() * prev.Y();
        prev = q;
        have = true;
      }
      if (rev) ne.Reverse();
      mw.Add(ne);
      if (!mw.IsDone()) raise(kFailed, "the wrapped edges do not join: is the region valid?");
    }
    if (std::fabs(area2) < 1e-12) raise(kFailed, "the wrapped region collapsed on the target face");
    if (center_out != nullptr && sum_n > 0) {
      *center_out = gp_Pnt2d(sum_u / sum_n, sum_v / sum_n);
    }
    TopoDS_Wire out = mw.Wire();
    BRepLib::BuildCurves3d(out);
    if ((area2 > 0) != outer) out.Reverse();
    return out;
  }

  for (BRepTools_WireExplorer ex(w, flat); ex.More(); ex.Next()) {
    const TopoDS_Edge &e = ex.Current();
    double f = 0, l = 0;
    Handle(Geom2d_Curve) c = mapped_pcurve(e, flat, m, f, l);
    BRepBuilderAPI_MakeEdge me(c, surf, f, l);
    if (!me.IsDone()) raise(kFailed, "could not build a wrapped edge");
    TopoDS_Edge ne = me.Edge();
    const bool rev = ex.Orientation() == TopAbs_REVERSED;
    for (int k = 0; k <= 16; ++k) {
      double t = rev ? l + (f - l) * k / 16 : f + (l - f) * k / 16;
      gp_Pnt2d q = c->Value(t);
      if (have) area2 += prev.X() * q.Y() - q.X() * prev.Y();
      prev = q;
      have = true;
    }
    if (rev) ne.Reverse();
    mw.Add(ne);
    if (!mw.IsDone()) raise(kFailed, "the wrapped edges do not join: is the region valid?");
  }
  TopoDS_Wire out = mw.Wire();
  BRepLib::BuildCurves3d(out);
  if ((area2 > 0) != outer) out.Reverse();
  return out;
}

gp_Dir face_normal_at(const TopoDS_Face &f, const gp_Pnt &near_pt) {
  Handle(Geom_Surface) s = BRep_Tool::Surface(f);
  GeomAPI_ProjectPointOnSurf pr(near_pt, s);
  double u = 0, v = 0;
  if (pr.NbPoints() > 0) pr.LowerDistanceParameters(u, v);
  BRepGProp_Face gf(f);
  gp_Pnt p;
  gp_Vec nv;
  gf.Normal(u, v, p, nv);
  if (nv.Magnitude() < 1e-12) raise(kFailed, "the face has no normal here");
  return gp_Dir(nv);
}

} // namespace

SharedShape form_wrap_faces(const TopoDS_Shape &target, const TopoDS_Shape &flat, const P3 &sketch_normal) {
  require(target, "target face");
  require(flat, "regions");
  if (target.ShapeType() != TopAbs_FACE) raise(kInvalid, "wrap needs one target face");
  const TopoDS_Face tf = TopoDS::Face(target);
  Handle(Geom_Surface) surf = BRep_Tool::Surface(tf);
  WrapMap m = wrap_map(tf, surf, dir(sketch_normal, "sketch normal"));
  BRep_Builder b;
  TopoDS_Compound out;
  b.MakeCompound(out);
  int count = 0;
  for (TopExp_Explorer ex(flat, TopAbs_FACE); ex.More(); ex.Next()) {
    TopoDS_Face ff = TopoDS::Face(ex.Current());
    ff.Orientation(TopAbs_FORWARD);
    TopoDS_Wire outer = BRepTools::OuterWire(ff);
    gp_Pnt2d outer_center(0.0, 0.0);
    BRepBuilderAPI_MakeFace mf(surf, wrap_wire(outer, ff, surf, m, true, nullptr, &outer_center), Standard_True);
    if (!mf.IsDone()) raise(kFailed, "could not build the wrapped region");
    for (TopExp_Explorer wx(ff, TopAbs_WIRE); wx.More(); wx.Next()) {
      const TopoDS_Wire &w = TopoDS::Wire(wx.Current());
      if (w.IsSame(outer)) continue;
      mf.Add(wrap_wire(w, ff, surf, m, false, m.kind == 3 ? &outer_center : nullptr, nullptr));
    }
    TopoDS_Face nf = mf.Face();
    BRepLib::BuildCurves3d(nf);
    // Same side as the target's outward normal, so a positive thickness is an emboss.
    BRepGProp_Face gf(nf);
    double u0, u1, v0, v1;
    gf.Bounds(u0, u1, v0, v1);
    const double um = 0.5 * (u0 + u1), vm = 0.5 * (v0 + v1);
    gp_Pnt p;
    gp_Vec nn;
    gf.Normal(um, vm, p, nn);
    if (nn.Magnitude() > 1e-12) {
      gp_Dir target_n;
      if (m.kind == 3) {
        const gp_Pnt2d uv_t = m.shift_domain(gp_Pnt2d(um, vm));
        BRepGProp_Face gtf(tf);
        gp_Pnt pt;
        gp_Vec nv;
        gtf.Normal(uv_t.X(), uv_t.Y(), pt, nv);
        target_n = nv.Magnitude() > 1e-12 ? gp_Dir(nv) : face_normal_at(tf, p);
      } else {
        target_n = face_normal_at(tf, p);
      }
      if (gp_Dir(nn).Dot(target_n) < 0) nf.Reverse();
    }
    if (!BRepCheck_Analyzer(nf).IsValid()) raise(kFailed, "the wrapped region is not a valid face");
    b.Add(out, nf);
    ++count;
  }
  if (count == 0) raise(kInvalid, "nothing to wrap: no regions");
  return wrap(out);
}

SharedShape form_sweep_binormal(const TopoDS_Shape &profile, const TopoDS_Shape &path, const P3 &binormal) {
  require(profile, "section");
  require(path, "path");
  TopoDS_Wire spine;
  if (path.ShapeType() == TopAbs_WIRE) spine = TopoDS::Wire(path);
  else if (path.ShapeType() == TopAbs_EDGE) spine = BRepBuilderAPI_MakeWire(TopoDS::Edge(path)).Wire();
  else raise(kInvalid, "the coil path must be a wire or an edge");
  TopoDS_Wire section;
  if (profile.ShapeType() == TopAbs_WIRE) section = TopoDS::Wire(profile);
  else if (profile.ShapeType() == TopAbs_FACE) section = BRepTools::OuterWire(TopoDS::Face(profile));
  else raise(kInvalid, "the coil section must be a face or wire");
  BRepOffsetAPI_MakePipeShell ps(spine);
  ps.SetMode(dir(binormal, "coil axis"));
  ps.Add(section, Standard_False, Standard_False);
  ps.Build();
  if (!ps.IsDone()) raise(kFailed, "the coil sweep failed: the section may be too big for the pitch or diameter");
  if (!ps.MakeSolid()) raise(kFailed, "the coil sweep is not closed");
  TopoDS_Shape s = ps.Shape();
  if (s.ShapeType() == TopAbs_SOLID) {
    TopoDS_Solid so = TopoDS::Solid(s);
    BRepLib::OrientClosedSolid(so);
    s = so;
  }
  return wrap(s);
}

} // namespace gc_occt
