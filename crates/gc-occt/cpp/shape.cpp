// Shapes, topology enumeration, primitives, planar construction, measurement
// and validity.
#include "internal.h"

#include <Geom_BSplineSurface.hxx>
#include <Precision.hxx>
#include <cmath>
#include <map>
#include <utility>

#include <BOPAlgo_Tools.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_NurbsConvert.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepGProp.hxx>
#include <BRepGProp_Domain.hxx>
#include <BRepGProp_Face.hxx>
#include <BRepGProp_Vinert.hxx>
#include <BRepGProp_VinertGK.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_MakeOffset.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCone.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakeSphere.hxx>
#include <BRepPrimAPI_MakeTorus.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <TopoDS_Compound.hxx>
#include <Bnd_Box.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <GC_MakeArcOfEllipse.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BezierSurface.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColgp_Array1OfPnt.hxx>
#include <gp_Elips.hxx>
#include <GProp_GProps.hxx>
#include <gp_Mat.hxx>
#include <GeomAbs_CurveType.hxx>
#include <GeomAbs_SurfaceType.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <ShapeAnalysis_Surface.hxx>
#include <ShapeFix_Face.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Vertex.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Circ.hxx>
#include <gp_Pln.hxx>

namespace gc_occt {

// ------------------------------------------------------------------ lists

std::unique_ptr<ShapeList> shape_list_new() { return std::make_unique<ShapeList>(); }

void shape_list_push(ShapeList &list, const TopoDS_Shape &s) { list.items.push_back(s); }

// ------------------------------------------------------------------ shapes

SharedShape null_shape() { return std::make_shared<TopoDS_Shape>(); }

bool shape_is_null(const TopoDS_Shape &s) { return s.IsNull(); }

uint8_t shape_type(const TopoDS_Shape &s) {
  return s.IsNull() ? static_cast<uint8_t>(TopAbs_SHAPE) : static_cast<uint8_t>(s.ShapeType());
}

bool shape_is_same(const TopoDS_Shape &a, const TopoDS_Shape &b) { return a.IsSame(b); }

uint32_t shape_count(const TopoDS_Shape &s, uint8_t kind) {
  return static_cast<uint32_t>(map_of(s, kind_enum(kind)).Extent());
}

SharedShape sub_shape(const TopoDS_Shape &s, uint8_t kind, uint32_t index) {
  auto m = map_of(s, kind_enum(kind));
  return wrap(nth(m, index, "sub-shape"));
}

SharedShape make_compound(const ShapeList &list) {
  BRep_Builder b;
  TopoDS_Compound c;
  b.MakeCompound(c);
  for (const auto &s : list.items)
    if (!s.IsNull()) b.Add(c, s);
  return wrap(c);
}

// ------------------------------------------------------------------ descriptors

static uint8_t surface_code(GeomAbs_SurfaceType t) {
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

static uint8_t curve_code(GeomAbs_CurveType t) {
  switch (t) {
  case GeomAbs_Line: return 0;
  case GeomAbs_Circle: return 1;
  case GeomAbs_Ellipse: return 2;
  case GeomAbs_BSplineCurve:
  case GeomAbs_BezierCurve: return 3;
  case GeomAbs_Hyperbola: return 4;
  case GeomAbs_Parabola: return 5;
  default: return 6;
  }
}

static void bbox_of(const TopoDS_Shape &s, P3 &mn, P3 &mx, bool &is_void, bool optimal) {
  Bnd_Box box;
  if (optimal)
    BRepBndLib::AddOptimal(s, box, Standard_False, Standard_False);
  else
    BRepBndLib::Add(s, box);
  is_void = box.IsVoid();
  if (is_void) {
    mn = mx = P3{0, 0, 0};
    return;
  }
  double x0, y0, z0, x1, y1, z1;
  box.Get(x0, y0, z0, x1, y1, z1);
  mn = P3{x0, y0, z0};
  mx = P3{x1, y1, z1};
}

namespace {
FaceInfo face_info(const TopoDS_Face &face) {
  {
    FaceInfo fi{};
    BRepAdaptor_Surface sa(face, Standard_True);
    fi.surface = surface_code(sa.GetType());
    fi.reversed = face.Orientation() == TopAbs_REVERSED;
    GProp_GProps props;
    BRepGProp::SurfaceProperties(face, props);
    fi.area = props.Mass();
    gp_Pnt c = props.CentreOfMass();
    fi.centroid = p3(c);

    // Normal at the surface point closest to the centroid, flipped for
    // reversed faces so it always points out of the material.
    try {
      Handle(Geom_Surface) gs = BRep_Tool::Surface(face);
      ShapeAnalysis_Surface sas(gs);
      gp_Pnt2d uv = sas.ValueOfUV(c, 1e-7);
      BRepLProp_SLProps lp(sa, uv.X(), uv.Y(), 1, 1e-9);
      if (lp.IsNormalDefined()) {
        gp_Dir n = lp.Normal();
        if (fi.reversed) n.Reverse();
        fi.normal = p3(n);
        fi.has_normal = true;
      }
    } catch (const Standard_Failure &) {
      fi.has_normal = false;
    }

    switch (sa.GetType()) {
    case GeomAbs_Cylinder: {
      gp_Cylinder cy = sa.Cylinder();
      fi.has_axis = true;
      fi.axis_origin = p3(cy.Axis().Location());
      fi.axis_dir = p3(cy.Axis().Direction());
      fi.radius = cy.Radius();
      break;
    }
    case GeomAbs_Cone: {
      gp_Cone co = sa.Cone();
      fi.has_axis = true;
      fi.axis_origin = p3(co.Axis().Location());
      fi.axis_dir = p3(co.Axis().Direction());
      fi.radius = co.RefRadius();
      fi.radius2 = co.SemiAngle();
      break;
    }
    case GeomAbs_Sphere: {
      gp_Sphere sp = sa.Sphere();
      fi.has_axis = true;
      fi.axis_origin = p3(sp.Location());
      fi.axis_dir = p3(sp.Position().Direction());
      fi.radius = sp.Radius();
      break;
    }
    case GeomAbs_Torus: {
      gp_Torus to = sa.Torus();
      fi.has_axis = true;
      fi.axis_origin = p3(to.Axis().Location());
      fi.axis_dir = p3(to.Axis().Direction());
      fi.radius = to.MajorRadius();
      fi.radius2 = to.MinorRadius();
      break;
    }
    case GeomAbs_SurfaceOfRevolution: {
      gp_Ax1 ax = sa.AxeOfRevolution();
      fi.has_axis = true;
      fi.axis_origin = p3(ax.Location());
      fi.axis_dir = p3(ax.Direction());
      break;
    }
    default: break;
    }
    bool v = false;
    bbox_of(face, fi.bbox_min, fi.bbox_max, v, true);
    return fi;
  }
}
} // namespace

rust::Vec<FaceInfo> face_infos(const TopoDS_Shape &s) {
  rust::Vec<FaceInfo> out;
  auto faces = map_of(s, TopAbs_FACE);
  for (int i = 1; i <= faces.Extent(); ++i) out.push_back(face_info(TopoDS::Face(faces(i))));
  return out;
}

// face_infos of some faces only (0-based indices; out of range ones are skipped).
rust::Vec<FaceInfo> face_infos_of(const TopoDS_Shape &s, rust::Slice<const uint32_t> indices) {
  rust::Vec<FaceInfo> out;
  auto faces = map_of(s, TopAbs_FACE);
  for (uint32_t i : indices)
    if (static_cast<int>(i) < faces.Extent()) out.push_back(face_info(TopoDS::Face(faces(static_cast<int>(i) + 1))));
  return out;
}

// Each face's identity (shape_identity: 14 numbers), in face index order:
// the same numbers in two shapes are the same face in the same place, facing
// the same way.
rust::Vec<uint64_t> face_identities(const TopoDS_Shape &s) {
  rust::Vec<uint64_t> out;
  auto faces = map_of(s, TopAbs_FACE);
  for (int i = 1; i <= faces.Extent(); ++i)
    for (uint64_t v : shape_identity(faces(i))) out.push_back(v);
  return out;
}

rust::Vec<EdgeInfo> edge_infos(const TopoDS_Shape &s) {
  rust::Vec<EdgeInfo> out;
  auto edges = map_of(s, TopAbs_EDGE);
  for (int i = 1; i <= edges.Extent(); ++i) {
    const TopoDS_Edge e = TopoDS::Edge(edges(i));
    EdgeInfo ei{};
    TopoDS_Vertex v1, v2;
    TopExp::Vertices(e, v1, v2);
    ei.closed = !v1.IsNull() && v1.IsSame(v2);
    if (BRep_Tool::Degenerated(e)) {
      ei.degenerated = true;
      ei.curve = 6;
      if (!v1.IsNull()) ei.start = ei.end = ei.mid = p3(BRep_Tool::Pnt(v1));
      out.push_back(ei);
      continue;
    }
    BRepAdaptor_Curve c(e);
    ei.curve = curve_code(c.GetType());
    double f = c.FirstParameter(), l = c.LastParameter();
    ei.length = GCPnts_AbscissaPoint::Length(c);
    ei.start = p3(c.Value(f));
    ei.end = p3(c.Value(l));
    ei.mid = p3(c.Value(0.5 * (f + l)));
    if (c.GetType() == GeomAbs_Circle) {
      gp_Circ ci = c.Circle();
      ei.has_circle = true;
      ei.center = p3(ci.Location());
      ei.axis = p3(ci.Axis().Direction());
      ei.radius = ci.Radius();
    } else if (c.GetType() == GeomAbs_Line) {
      ei.axis = p3(c.Line().Direction());
    }
    out.push_back(ei);
  }
  return out;
}

rust::Vec<P3> vertex_points(const TopoDS_Shape &s) {
  rust::Vec<P3> out;
  auto vs = map_of(s, TopAbs_VERTEX);
  for (int i = 1; i <= vs.Extent(); ++i) out.push_back(p3(BRep_Tool::Pnt(TopoDS::Vertex(vs(i)))));
  return out;
}

rust::Vec<uint32_t> edge_face_table(const TopoDS_Shape &s) {
  // One ancestor map for all edges: per-edge `adjacent` calls rebuild it
  // every time, which is quadratic on parts with thousands of edges.
  auto edges = map_of(s, TopAbs_EDGE);
  auto faces = map_of(s, TopAbs_FACE);
  TopTools_IndexedDataMapOfShapeListOfShape anc;
  if (!s.IsNull()) TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, anc);
  rust::Vec<uint32_t> out;
  std::vector<int> seen;
  for (int i = 1; i <= edges.Extent(); ++i) {
    seen.clear();
    const TopTools_ListOfShape *l = anc.Seek(edges(i));
    if (l != nullptr)
      for (TopTools_ListIteratorOfListOfShape it(*l); it.More(); it.Next()) {
        int j = faces.FindIndex(it.Value());
        if (j > 0 && std::find(seen.begin(), seen.end(), j) == seen.end()) seen.push_back(j);
      }
    std::sort(seen.begin(), seen.end());
    out.push_back(static_cast<uint32_t>(seen.size()));
    for (int j : seen) out.push_back(static_cast<uint32_t>(j - 1));
  }
  return out;
}

rust::Vec<uint32_t> adjacent(const TopoDS_Shape &s, uint8_t from_kind, uint32_t index,
                             uint8_t to_kind) {
  TopAbs_ShapeEnum from = kind_enum(from_kind), to = kind_enum(to_kind);
  auto from_map = map_of(s, from);
  auto to_map = map_of(s, to);
  const TopoDS_Shape &x = nth(from_map, index, "sub-shape");
  rust::Vec<uint32_t> out;
  std::vector<int> seen;
  auto add = [&](const TopoDS_Shape &y) {
    int j = to_map.FindIndex(y);
    if (j <= 0) return;
    for (int k : seen)
      if (k == j) return;
    seen.push_back(j);
  };
  if (to > from) {
    // Sub-shapes (e.g. edges of a face).
    for (TopExp_Explorer ex(x, to); ex.More(); ex.Next()) add(ex.Current());
  } else if (to < from) {
    // Ancestors (e.g. faces around an edge).
    TopTools_IndexedDataMapOfShapeListOfShape anc;
    TopExp::MapShapesAndAncestors(s, from, to, anc);
    const TopTools_ListOfShape *l = anc.Seek(x);
    if (l != nullptr)
      for (TopTools_ListIteratorOfListOfShape it(*l); it.More(); it.Next()) add(it.Value());
  } else {
    raise(kInvalid, "adjacency needs two different shape kinds");
  }
  std::sort(seen.begin(), seen.end());
  for (int j : seen) out.push_back(static_cast<uint32_t>(j - 1));
  return out;
}

// ------------------------------------------------------------------ primitives

static void positive(double v, const char *what) {
  if (!(v > 1e-9) || !std::isfinite(v)) raise(kInvalid, std::string(what) + " must be > 0");
}

SharedShape make_box(const Ax3 &frame, double dx, double dy, double dz) {
  positive(dx, "box size x");
  positive(dy, "box size y");
  positive(dz, "box size z");
  return wrap(BRepPrimAPI_MakeBox(ax2(frame), dx, dy, dz).Shape());
}

SharedShape make_cylinder(const Ax3 &frame, double r, double h) {
  positive(r, "cylinder radius");
  positive(h, "cylinder height");
  return wrap(BRepPrimAPI_MakeCylinder(ax2(frame), r, h).Shape());
}

SharedShape make_cone(const Ax3 &frame, double r1, double r2, double h) {
  positive(h, "cone height");
  if (r1 < 0 || r2 < 0 || (r1 <= 1e-9 && r2 <= 1e-9))
    raise(kInvalid, "cone radii must be >= 0 and not both zero");
  if (std::fabs(r1 - r2) < 1e-12) return make_cylinder(frame, r1, h);
  return wrap(BRepPrimAPI_MakeCone(ax2(frame), r1, r2, h).Shape());
}

SharedShape make_sphere(const P3 &center, double r) {
  positive(r, "sphere radius");
  return wrap(BRepPrimAPI_MakeSphere(pnt(center), r).Shape());
}

SharedShape make_torus(const Ax3 &frame, double r1, double r2) {
  positive(r1, "torus major radius");
  positive(r2, "torus minor radius");
  return wrap(BRepPrimAPI_MakeTorus(ax2(frame), r1, r2).Shape());
}

SharedShape make_vertex(const P3 &p) { return wrap(BRepBuilderAPI_MakeVertex(pnt(p)).Vertex()); }

// ------------------------------------------------------------------ profiles

namespace {
struct Sketch {
  gp_Ax2 ax;
  gp_Pnt at(double u, double v) const {
    return gp_Pnt(ax.Location().XYZ() + ax.XDirection().XYZ() * u + ax.YDirection().XYZ() * v);
  }
};

TopoDS_Edge checked(BRepBuilderAPI_MakeEdge &&me, const char *what) {
  if (!me.IsDone())
    raise(kInvalid, std::string("could not build ") + what + " edge (error " +
                        std::to_string(static_cast<int>(me.Error())) + ")");
  return me.Edge();
}

// Payload of a segment in make_profile's side array.
struct Data {
  const double *p;
  size_t n;
  double at(size_t i) const {
    if (i >= n) raise(kInvalid, "profile segment data is too short");
    return p[i];
  }
};

Data data_of(const ProfileSeg &s, rust::Slice<const double> data) {
  if (static_cast<size_t>(s.data_start) + s.data_len > data.size())
    raise(kInvalid, "profile segment data out of range");
  return Data{data.data() + s.data_start, s.data_len};
}

// The ellipse of a kind 4/5 segment (data: major x, major y, ratio), with its
// normal along the sketch normal (or against it for a clockwise arc). A ratio
// above 1 makes the "minor" axis the longer one: gp_Elips wants the major
// radius first, so the axes swap.
gp_Elips ellipse_of(const Sketch &sk, const ProfileSeg &s, const Data &d, bool ccw) {
  double mx = d.at(0), my = d.at(1), k = std::fabs(d.at(2));
  double R = std::hypot(mx, my), r = R * k;
  if (!(R > 1e-9) || !(r > 1e-9)) raise(kInvalid, "ellipse radii must be > 0");
  gp_Vec xa = gp_Vec(sk.ax.XDirection()) * (mx / R) + gp_Vec(sk.ax.YDirection()) * (my / R);
  gp_Dir n = ccw ? sk.ax.Direction() : sk.ax.Direction().Reversed();
  if (r > R) {
    // The longer axis is the minor vector: the major turned +90° about the sketch normal.
    xa = gp_Vec(sk.ax.Direction()).Crossed(xa);
    std::swap(R, r);
  }
  return gp_Elips(gp_Ax2(sk.at(s.x0, s.y0), n, gp_Dir(xa)), R, r);
}

// A kind 6 segment's curve and the parameters of its piece, with the curve
// reversed when the piece runs against it, so p1 < p2.
Handle(Geom_BSplineCurve) bspline_of(const Sketch &sk, const Data &d, double &p1, double &p2) {
  const int deg = static_cast<int>(d.at(0));
  const int n = static_cast<int>(d.at(1));
  if (deg < 1 || n < deg + 1) raise(kInvalid, "B-spline needs at least degree + 1 poles");
  const size_t nk = static_cast<size_t>(n + deg + 1);
  TColgp_Array1OfPnt poles(1, n);
  for (int i = 0; i < n; ++i) poles(i + 1) = sk.at(d.at(2 + 2 * i), d.at(3 + 2 * i));
  const size_t k0 = 2 + 2 * static_cast<size_t>(n);
  std::vector<double> uk;
  std::vector<int> mult;
  for (size_t i = 0; i < nk; ++i) {
    double k = d.at(k0 + i);
    if (!uk.empty() && std::fabs(k - uk.back()) < 1e-14) {
      ++mult.back();
    } else {
      if (!uk.empty() && k < uk.back()) raise(kInvalid, "B-spline knots must not decrease");
      uk.push_back(k);
      mult.push_back(1);
    }
  }
  TColStd_Array1OfReal knots(1, static_cast<int>(uk.size()));
  TColStd_Array1OfInteger mults(1, static_cast<int>(uk.size()));
  for (size_t i = 0; i < uk.size(); ++i) {
    knots(static_cast<int>(i) + 1) = uk[i];
    mults(static_cast<int>(i) + 1) = mult[i];
  }
  Handle(Geom_BSplineCurve) c;
  try {
    c = new Geom_BSplineCurve(poles, knots, mults, deg);
  } catch (const Standard_Failure &e) {
    raise(kInvalid, std::string("invalid B-spline: ") + e.GetMessageString());
  }
  p1 = d.at(k0 + nk);
  p2 = d.at(k0 + nk + 1);
  if (p2 < p1) {
    c->Reverse();
    p1 = c->ReversedParameter(p1);
    p2 = c->ReversedParameter(p2);
  }
  return c;
}

TopoDS_Wire build_loop(const Sketch &sk, const std::vector<ProfileSeg> &segs,
                       rust::Slice<const double> data) {
  BRepBuilderAPI_MakeWire mw;
  if (segs.size() == 1 && segs[0].kind == 3) {
    const auto &c = segs[0];
    gp_Ax2 cax(sk.at(c.x0, c.y0), sk.ax.Direction(), sk.ax.XDirection());
    if (!(c.x1 > 1e-9)) raise(kInvalid, "circle radius must be > 0");
    mw.Add(checked(BRepBuilderAPI_MakeEdge(gp_Circ(cax, c.x1)), "circle"));
  } else if (segs.size() == 1 && segs[0].kind == 5) {
    const auto &c = segs[0];
    mw.Add(checked(BRepBuilderAPI_MakeEdge(ellipse_of(sk, c, data_of(c, data), true)), "ellipse"));
  } else {
    const size_t n = segs.size();
    std::vector<TopoDS_Vertex> vs;
    for (const auto &s : segs) {
      if (s.kind == 3 || s.kind == 5)
        raise(kInvalid, "a full circle or ellipse must be the only segment of its loop");
      // Kinds 2, 4 and 6 keep their start in p1 (p0 is a centre or unused).
      bool p1_start = s.kind == 2 || s.kind == 4 || s.kind == 6;
      double u = p1_start ? s.x1 : s.x0, v = p1_start ? s.y1 : s.y0;
      vs.push_back(BRepBuilderAPI_MakeVertex(sk.at(u, v)).Vertex());
    }
    for (size_t i = 0; i < n; ++i) {
      const auto &s = segs[i];
      const TopoDS_Vertex &a = vs[i];
      const TopoDS_Vertex &b = vs[(i + 1) % n];
      switch (s.kind) {
      case 0:
        mw.Add(checked(BRepBuilderAPI_MakeEdge(a, b), "line"));
        break;
      case 1: {
        GC_MakeArcOfCircle arc(sk.at(s.x0, s.y0), sk.at(s.x1, s.y1), sk.at(s.x2, s.y2));
        if (!arc.IsDone()) raise(kInvalid, "three-point arc is degenerate (collinear points?)");
        mw.Add(checked(BRepBuilderAPI_MakeEdge(Handle(Geom_Curve)(arc.Value()), a, b), "arc"));
        break;
      }
      case 2: {
        gp_Pnt c = sk.at(s.x0, s.y0), p1 = sk.at(s.x1, s.y1), p2 = sk.at(s.x2, s.y2);
        double r = c.Distance(p1);
        if (!(r > 1e-9)) raise(kInvalid, "arc radius must be > 0");
        gp_Dir n = s.ccw ? sk.ax.Direction() : sk.ax.Direction().Reversed();
        gp_Circ circ(gp_Ax2(c, n), r);
        GC_MakeArcOfCircle arc(circ, p1, p2, Standard_True);
        if (!arc.IsDone()) raise(kInvalid, "centre arc is degenerate");
        mw.Add(checked(BRepBuilderAPI_MakeEdge(Handle(Geom_Curve)(arc.Value()), a, b), "arc"));
        break;
      }
      case 4: {
        gp_Elips el = ellipse_of(sk, s, data_of(s, data), s.ccw);
        GC_MakeArcOfEllipse arc(el, sk.at(s.x1, s.y1), sk.at(s.x2, s.y2), Standard_True);
        if (!arc.IsDone()) raise(kInvalid, "elliptical arc is degenerate");
        mw.Add(checked(BRepBuilderAPI_MakeEdge(Handle(Geom_Curve)(arc.Value()), a, b), "elliptical arc"));
        break;
      }
      case 6: {
        double p1 = 0, p2 = 0;
        Handle(Geom_BSplineCurve) c = bspline_of(sk, data_of(s, data), p1, p2);
        mw.Add(checked(BRepBuilderAPI_MakeEdge(Handle(Geom_Curve)(c), a, b, p1, p2), "B-spline"));
        break;
      }
      default: raise(kInvalid, "unknown profile segment kind");
      }
    }
  }
  if (!mw.IsDone()) raise(kInvalid, "profile loop is not a connected wire");
  TopoDS_Wire w = mw.Wire();
  if (!BRep_Tool::IsClosed(w)) raise(kInvalid, "profile loop is not closed");
  return w;
}
} // namespace

SharedShape make_profile(const Ax3 &frame, rust::Slice<const ProfileSeg> segs,
                         rust::Slice<const double> data, bool face) {
  Sketch sk{ax2(frame)};
  std::map<uint32_t, std::vector<ProfileSeg>> loops;
  for (const auto &s : segs) loops[s.loop_index].push_back(s);
  if (loops.empty()) raise(kInvalid, "profile has no loops");
  std::vector<TopoDS_Wire> wires;
  for (const auto &kv : loops) wires.push_back(build_loop(sk, kv.second, data));
  if (!face) {
    if (wires.size() == 1) return wrap(wires[0]);
    BRep_Builder b;
    TopoDS_Compound c;
    b.MakeCompound(c);
    for (const auto &w : wires) b.Add(c, w);
    return wrap(c);
  }
  gp_Pln pln{gp_Ax3(sk.ax)};
  BRepBuilderAPI_MakeFace mf(pln, wires[0], Standard_True);
  if (!mf.IsDone()) raise(kInvalid, "could not build a face from the outer loop");
  for (size_t i = 1; i < wires.size(); ++i) mf.Add(wires[i]);
  // Orient the outer loop counter-clockwise and the holes clockwise about the
  // sketch normal, whatever direction the caller drew them in.
  Handle(ShapeFix_Face) fix = new ShapeFix_Face(mf.Face());
  fix->FixOrientation();
  TopoDS_Face f = fix->Face();
  BRepCheck_Analyzer chk(f);
  if (!chk.IsValid()) raise(kInvalid, "profile loops intersect or are badly nested");
  return wrap(f);
}

SharedShape make_polyline(rust::Slice<const double> points, bool closed) {
  if (points.size() % 3 != 0 || points.size() < 6)
    raise(kInvalid, "polyline needs at least two xyz points");
  BRepBuilderAPI_MakePolygon mp;
  for (size_t i = 0; i < points.size(); i += 3)
    mp.Add(gp_Pnt(points[i], points[i + 1], points[i + 2]));
  if (closed) mp.Close();
  if (!mp.IsDone()) raise(kInvalid, "degenerate polyline");
  return wrap(mp.Wire());
}

// Exact polyhedral solid: vertices and edges are shared between faces so the
// shell is closed without sewing. Non-planar polygons are fan-triangulated.
SharedShape make_polyhedron(rust::Slice<const double> points, rust::Slice<const uint32_t> face_sizes,
                            rust::Slice<const uint32_t> face_indices) {
  const size_t nv = points.size() / 3;
  std::vector<gp_Pnt> P(nv);
  for (size_t i = 0; i < nv; ++i) P[i] = gp_Pnt(points[3 * i], points[3 * i + 1], points[3 * i + 2]);
  std::vector<TopoDS_Vertex> V(nv);
  auto vertex = [&](uint32_t i) -> const TopoDS_Vertex & {
    if (i >= nv) raise(kInvalid, "polyhedron face index out of range");
    if (V[i].IsNull()) V[i] = BRepBuilderAPI_MakeVertex(P[i]).Vertex();
    return V[i];
  };
  std::map<std::pair<uint32_t, uint32_t>, TopoDS_Edge> edges;
  BRep_Builder b;
  TopoDS_Shell shell;
  b.MakeShell(shell);
  size_t nfaces = 0;

  auto add_polygon = [&](const std::vector<uint32_t> &idx) {
    // Newell normal (consistent with the winding).
    gp_XYZ n(0, 0, 0);
    for (size_t k = 0; k < idx.size(); ++k) {
      const gp_Pnt &a = P[idx[k]], &c = P[idx[(k + 1) % idx.size()]];
      n += gp_XYZ((a.Y() - c.Y()) * (a.Z() + c.Z()), (a.Z() - c.Z()) * (a.X() + c.X()),
                  (a.X() - c.X()) * (a.Y() + c.Y()));
    }
    if (n.Modulus() < 1e-14) return; // degenerate (zero area)
    TopoDS_Wire w;
    b.MakeWire(w);
    for (size_t k = 0; k < idx.size(); ++k) {
      uint32_t a = idx[k], c = idx[(k + 1) % idx.size()];
      if (a == c) continue;
      auto key = std::make_pair(std::min(a, c), std::max(a, c));
      auto it = edges.find(key);
      if (it == edges.end()) {
        TopoDS_Edge e = checked(BRepBuilderAPI_MakeEdge(vertex(key.first), vertex(key.second)), "polyhedron");
        it = edges.emplace(key, e).first;
      }
      b.Add(w, a == key.first ? it->second : TopoDS::Edge(it->second.Reversed()));
    }
    w.Closed(Standard_True);
    gp_Pln pln(P[idx[0]], gp_Dir(n));
    BRepBuilderAPI_MakeFace mf(pln, w, Standard_True);
    if (!mf.IsDone()) raise(kInvalid, "could not build a polyhedron face");
    b.Add(shell, mf.Face());
    ++nfaces;
  };

  size_t off = 0;
  for (uint32_t sz : face_sizes) {
    if (off + sz > face_indices.size()) raise(kInvalid, "polyhedron face list is truncated");
    std::vector<uint32_t> idx(face_indices.begin() + off, face_indices.begin() + off + sz);
    off += sz;
    if (sz < 3) continue;
    for (uint32_t i : idx)
      if (i >= nv) raise(kInvalid, "polyhedron face index out of range");
    bool planar = true;
    if (sz > 3) {
      gp_Vec u(P[idx[0]], P[idx[1]]), v(P[idx[0]], P[idx[2]]);
      gp_Vec nn = u.Crossed(v);
      double scale = u.Magnitude() + v.Magnitude();
      if (nn.Magnitude() < 1e-12 * scale * scale) planar = false;
      else {
        nn.Normalize();
        for (size_t k = 3; k < idx.size() && planar; ++k)
          if (std::fabs(gp_Vec(P[idx[0]], P[idx[k]]).Dot(nn)) > 1e-9 * (1.0 + scale)) planar = false;
      }
    }
    if (planar) add_polygon(idx);
    else
      for (size_t k = 1; k + 1 < idx.size(); ++k) add_polygon({idx[0], idx[k], idx[k + 1]});
  }
  if (nfaces == 0) raise(kInvalid, "polyhedron has no faces");
  shell.Closed(BRep_Tool::IsClosed(shell));
  if (!shell.Closed()) return wrap(shell);
  TopoDS_Solid solid;
  b.MakeSolid(solid);
  b.Add(solid, shell);
  BRepLib::OrientClosedSolid(solid);
  return wrap(solid);
}

SharedShape faces_from_wires(const TopoDS_Shape &s) {
  require(s, "wires");
  TopoDS_Shape faces;
  if (!BOPAlgo_Tools::WiresToFaces(s, faces)) raise(kFailed, "could not build faces from wires");
  return wrap(faces);
}

SharedShape face_outer_wire(const TopoDS_Shape &s) {
  require(s, "face");
  if (s.ShapeType() != TopAbs_FACE) raise(kInvalid, "outer wire needs a face");
  TopoDS_Wire w = BRepTools::OuterWire(TopoDS::Face(s));
  if (w.IsNull()) raise(kFailed, "face has no outer wire");
  return wrap(w);
}

SharedShape unify_same_domain(const TopoDS_Shape &s) {
  require(s, "shape");
  ShapeUpgrade_UnifySameDomain u(s, Standard_True, Standard_True, Standard_False);
  u.Build();
  return wrap(u.Shape());
}

SharedShape offset_2d(const TopoDS_Shape &s, double distance, uint8_t join) {
  require(s, "shape");
  BRep_Builder b;
  TopoDS_Compound out;
  b.MakeCompound(out);
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More(); ex.Next()) {
    BRepOffsetAPI_MakeOffset mo(TopoDS::Face(ex.Current()), join == 0 ? GeomAbs_Arc : GeomAbs_Intersection);
    mo.Perform(distance);
    if (!mo.IsDone()) raise(kFailed, "2D offset failed");
    TopoDS_Shape faces;
    if (!BOPAlgo_Tools::WiresToFaces(mo.Shape(), faces)) raise(kFailed, "2D offset produced no faces");
    for (TopExp_Explorer fx(faces, TopAbs_FACE); fx.More(); fx.Next()) b.Add(out, fx.Current());
  }
  return wrap(out);
}

// ------------------------------------------------------------------ measurement

namespace {
// Adaptive integration to a relative error of 1e-9: the fixed-order Gauss
// default is exact for analytic faces but off by up to ~1% on B-splines.
constexpr double kMassEps = 1e-9;

// A periodic B-spline face whose range is shifted across the seam (u from
// 0.97 to 1.97 on a surface knotted 0..1). Gauss–Kronrod split at the knot
// spans never converges on one: NIST CTC 2 (AP203) has two, and 1e-9 never
// finished (an import that held a geometry worker for good; 1e-6 took 5 s),
// apparently because the splits miss the shifted knots and land kinks inside
// the intervals. As a non-periodic NURBS the same face takes 250 ms at 1e-9.
bool off_seam_periodic(const TopoDS_Face &f) {
  BRepAdaptor_Surface a(f, Standard_False);
  if (a.GetType() != GeomAbs_BSplineSurface) return false;
  const Handle(Geom_BSplineSurface) b = a.BSpline();
  if (b.IsNull() || (!b->IsUPeriodic() && !b->IsVPeriodic())) return false;
  double u1, u2, v1, v2;
  BRepTools::UVBounds(f, u1, u2, v1, v2);
  const double e = Precision::PConfusion();
  const auto outside = [e](double lo, double hi, double k0, double k1) {
    return lo < k0 - e || hi > k1 + e;
  };
  return (b->IsUPeriodic() && outside(u1, u2, b->UKnot(1), b->UKnot(b->NbUKnots()))) ||
         (b->IsVPeriodic() && outside(v1, v2, b->VKnot(1), b->VKnot(b->NbVKnots())));
}

// NurbsConvert only converts a face whose surface is not already a B-spline or
// Bezier: for one that is, NewSurface declines, and OCCT 7.9.3's NewCurve2d
// then reads the new face's (null) surface and crashes (8.0 checks it). Such a
// face would come out of the conversion as periodic as it went in, so it is
// integrated as it is. CTC 2's faces are trimmed B-splines, which do convert.
bool convertible(const TopoDS_Face &f) {
  TopLoc_Location l;
  const Handle(Geom_Surface) &s = BRep_Tool::Surface(f, l);
  return !s.IsNull() && !s->IsKind(STANDARD_TYPE(Geom_BSplineSurface)) &&
         !s->IsKind(STANDARD_TYPE(Geom_BezierSurface));
}

// The faces to integrate: the shape itself, or (only when it has such a
// face) a compound of its faces with those few converted. The volume is a
// sum over faces, so the compound gives the solid's.
TopoDS_Shape integrable(const TopoDS_Shape &s) {
  bool any = false;
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More() && !any; ex.Next())
    any = off_seam_periodic(TopoDS::Face(ex.Current()));
  if (!any) return s;
  BRep_Builder bb;
  TopoDS_Compound c;
  bb.MakeCompound(c);
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More(); ex.Next()) {
    const TopoDS_Face &f = TopoDS::Face(ex.Current());
    if (!off_seam_periodic(f)) {
      bb.Add(c, f);
      continue;
    }
    if (!convertible(f)) {
      bb.Add(c, f);
      continue;
    }
    BRepBuilderAPI_NurbsConvert nc(f, Standard_True);
    TopoDS_Shape g = nc.IsDone() ? nc.Shape() : TopoDS_Shape(f);
    g.Orientation(f.Orientation());
    bb.Add(c, g);
  }
  return c;
}

// The volume integrals of a shape with solids, by the one rule both
// mass_props and volume_only use, so the two give the same volume bit for bit.
void solid_volume_props(const TopoDS_Shape &s, GProp_GProps &vol, double eps = kMassEps) {
  // Faces on swept or free-form surfaces (a prism over an ellipse or a
  // spline) integrate badly with the adaptive Gauss rule (~0.2 % off on
  // B-splines); Gauss–Kronrod split at the knot spans gets them to 1e-12.
  // Elementary surfaces keep the rule they have always used.
  bool freeform = false;
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More() && !freeform; ex.Next()) {
    switch (BRepAdaptor_Surface(TopoDS::Face(ex.Current()), Standard_False).GetType()) {
    case GeomAbs_Plane:
    case GeomAbs_Cylinder:
    case GeomAbs_Cone:
    case GeomAbs_Sphere:
    case GeomAbs_Torus: break;
    default: freeform = true;
    }
  }
  if (freeform)
    BRepGProp::VolumePropertiesGK(integrable(s), vol, eps, Standard_False, Standard_True);
  else
    BRepGProp::VolumeProperties(s, vol, kMassEps); // analytic faces are cheap at full precision
}
} // namespace

// Volume alone: booleans check every result's volume (conservation, "removed
// no material"), and on a part of B-spline faces the surface integral that
// mass_props also runs cost more than the volume itself (perf/hole-patterns).
double volume_only(const TopoDS_Shape &s) {
  require(s, "shape");
  if (!TopExp_Explorer(s, TopAbs_SOLID).More()) return 0.0;
  GProp_GProps vol;
  solid_volume_props(s, vol);
  return vol.Mass();
}

MassOut mass_props(const TopoDS_Shape &s) { return mass_props_tol(s, kMassEps); }

// mass_props with the free-form volume integrals' relative tolerance given
// (parts of analytic faces only are always integrated at kMassEps). On a part
// of many free-form knot spans (a shelled G2 loft through twelve sections)
// 1e-9 took 134 s and 1e-6 13 s, for volumes 7e-9 apart: regeneration output
// weighs parts at 1e-6, measuring tools at 1e-9. The area is cheap either way.
MassOut mass_props_tol(const TopoDS_Shape &s, double volume_eps) {
  require(s, "shape");
  MassOut out{};
  constexpr double eps = kMassEps;
  GProp_GProps surf;
  BRepGProp::SurfaceProperties(s, surf, eps);
  out.area = surf.Mass();
  bool has_solid = TopExp_Explorer(s, TopAbs_SOLID).More();
  if (has_solid) {
    GProp_GProps vol;
    solid_volume_props(s, vol, volume_eps > 0 ? volume_eps : kMassEps);
    out.volume = vol.Mass();
    out.center = p3(vol.CentreOfMass());
    // GProp gives the tensor about the centre of mass with axes parallel to
    // the world's, products already negated (Ixy = −∫xy dV), density 1.
    const gp_Mat m = vol.MatrixOfInertia();
    for (int i = 0; i < 3; i++)
      for (int j = 0; j < 3; j++) out.inertia[i * 3 + j] = m(i + 1, j + 1);
  } else if (out.area > 0) {
    out.center = p3(surf.CentreOfMass());
  } else {
    GProp_GProps lin;
    BRepGProp::LinearProperties(s, lin);
    out.center = p3(lin.CentreOfMass());
  }
  return out;
}

// What some faces of a solid add to its mass properties: each face's share
// of the boundary integrals that give a solid's volume, centre and inertia,
// all taken from the one point `at`, with the face oriented as in `s`.
// Shares about the same point of faces that close a solid add up to the
// solid's properties (as mass_props computes them), which lets a solid that
// changed in a few faces be measured from its earlier properties: minus the
// faces gone, plus the faces new. (BRepGProp::VolumeProperties of a set of
// faces cannot do this: it integrates from a point of its own, near the
// faces' vertices, so shares of two sets would not add up.)
// `center` and `inertia` are the share's (about its own centre, in world
// coordinates), so shares combine by the parallel-axis rule; a share's
// volume may be negative and means nothing alone.
MassOut faces_mass(const TopoDS_Shape &s, rust::Slice<const uint32_t> indices, const P3 &at) {
  require(s, "shape");
  constexpr double eps = 1e-9;
  auto faces = map_of(s, TopAbs_FACE);
  const gp_Pnt P = pnt(at);
  GProp_GProps vol(P);
  BRep_Builder bb;
  TopoDS_Compound c;
  bb.MakeCompound(c);
  int n = 0;
  for (uint32_t i : indices) {
    if (static_cast<int>(i) >= faces.Extent()) continue;
    const TopoDS_Face face = TopoDS::Face(faces(static_cast<int>(i) + 1));
    bb.Add(c, face);
    ++n;
    if (face.Orientation() != TopAbs_FORWARD && face.Orientation() != TopAbs_REVERSED) continue;
    if (BRep_Tool::Surface(face).IsNull()) continue;
    // The rule mass_props uses: Gauss–Kronrod split at the knot spans on
    // free-form faces, the adaptive Gauss rule on elementary ones.
    bool freeform = true;
    switch (BRepAdaptor_Surface(face, Standard_False).GetType()) {
    case GeomAbs_Plane:
    case GeomAbs_Cylinder:
    case GeomAbs_Cone:
    case GeomAbs_Sphere:
    case GeomAbs_Torus: freeform = false; break;
    default: break;
    }
    if (freeform) {
      BRepGProp_Face gf(face, Standard_True);
      BRepGProp_VinertGK g;
      g.SetLocation(P);
      if (gf.NaturalRestriction()) {
        g.Perform(gf, eps);
      } else {
        BRepGProp_Domain dom(face);
        g.Perform(gf, dom, eps);
      }
      vol.Add(g);
    } else {
      BRepGProp_Face gf(face);
      BRepGProp_Vinert g;
      g.SetLocation(P);
      if (gf.NaturalRestriction()) {
        g.Perform(gf, eps);
      } else {
        BRepGProp_Domain dom(face);
        g.Perform(gf, dom, eps);
      }
      vol.Add(g);
    }
  }
  MassOut out{};
  if (n == 0) return out;
  GProp_GProps surf;
  BRepGProp::SurfaceProperties(c, surf, eps);
  out.area = surf.Mass();
  out.volume = vol.Mass();
  if (out.volume != 0) {
    out.center = p3(vol.CentreOfMass());
    const gp_Mat m = vol.MatrixOfInertia();
    for (int i = 0; i < 3; i++)
      for (int j = 0; j < 3; j++) out.inertia[i * 3 + j] = m(i + 1, j + 1);
  }
  return out;
}

BBoxOut bounding_box(const TopoDS_Shape &s, bool optimal) {
  BBoxOut out{};
  if (s.IsNull()) {
    out.is_void = true;
    return out;
  }
  bbox_of(s, out.min, out.max, out.is_void, optimal);
  return out;
}

DistOut distance(const TopoDS_Shape &a, const TopoDS_Shape &b) {
  require(a, "first shape");
  require(b, "second shape");
  BRepExtrema_DistShapeShape d(a, b);
  if (!d.IsDone() || d.NbSolution() < 1) raise(kFailed, "distance computation failed");
  return DistOut{d.Value(), p3(d.PointOnShape1(1)), p3(d.PointOnShape2(1))};
}

// ------------------------------------------------------------------ validity

bool check_valid(const TopoDS_Shape &s) {
  if (s.IsNull()) return false;
  BRepCheck_Analyzer a(s);
  return a.IsValid();
}

// ShapeFix and sewing update tolerances and pcurves of the sub-shapes they
// are given; inputs are shared, kept handles, so they get a copy.
static TopoDS_Shape input_copy(const TopoDS_Shape &s) {
  BRepBuilderAPI_Copy c(s, Standard_True, Standard_False);
  if (!c.IsDone()) raise(kFailed, "could not copy the input shape");
  return c.Shape();
}

SharedShape fix_shape(const TopoDS_Shape &s0, double tol) {
  require(s0, "shape");
  const TopoDS_Shape s = input_copy(s0);
  Handle(ShapeFix_Shape) sf = new ShapeFix_Shape(s);
  if (tol > 0) sf->SetPrecision(tol);
  sf->Perform();
  return wrap(sf->Shape());
}

SharedShape sew(const ShapeList &list, double tol) {
  BRepBuilderAPI_Sewing sw(tol > 0 ? tol : 1e-6);
  for (const auto &s : list.items)
    if (!s.IsNull()) sw.Add(input_copy(s));
  sw.Perform();
  TopoDS_Shape r = sw.SewedShape();
  if (r.IsNull()) raise(kFailed, "sewing produced nothing");
  return wrap(r);
}

SharedShape solid_from_shell(const TopoDS_Shape &s) {
  require(s, "shell");
  BRepBuilderAPI_MakeSolid ms;
  int n = 0;
  for (TopExp_Explorer ex(s, TopAbs_SHELL); ex.More(); ex.Next(), ++n) ms.Add(TopoDS::Shell(ex.Current()));
  if (n == 0) raise(kInvalid, "no shell to close into a solid");
  if (!ms.IsDone()) raise(kFailed, "could not make a solid from the shell");
  TopoDS_Solid solid = ms.Solid();
  BRepLib::OrientClosedSolid(solid);
  return wrap(solid);
}

} // namespace gc_occt
