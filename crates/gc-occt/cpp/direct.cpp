// R7-D: direct editing (delete, offset, tilt and replace faces), Dome, and
// the per-face and per-edge measures that feature recognition reads.
//
// Every operation returns the result plus the face/edge history of its input
// (the same record format as ops.cpp), so persistent face names survive a
// direct edit the way they survive a fillet.
#include "internal.h"

#include <cmath>
#include <functional>
#include <sstream>

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepFill_Filling.hxx>
#include <BRepGProp.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_DraftAngle.hxx>
#include <BRepOffset_MakeOffset.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <GC_MakeArcOfEllipse.hxx>
#include <GProp_GProps.hxx>
#include <Geom2d_Curve.hxx>
#include <Geom_Surface.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <ShapeAnalysis_FreeBounds.hxx>
#include <ShapeFix_Shape.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <gp_Elips.hxx>
#include <gp_Pln.hxx>

namespace gc_occt {

namespace {

// The history plumbing of ops.cpp, which keeps its own copy private.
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

void index_into(const TopTools_ListOfShape &l, TopAbs_ShapeEnum t, const TopTools_IndexedMapOfShape &m,
                rust::Vec<uint32_t> &out) {
  for (TopTools_ListIteratorOfListOfShape it(l); it.More(); it.Next()) {
    const TopoDS_Shape &x = it.Value();
    if (x.IsNull() || x.ShapeType() != t) continue;
    int i = m.FindIndex(x);
    if (i > 0) push_unique(out, static_cast<uint32_t>(i - 1));
  }
}

OpOut finish(const Hist *h, const std::vector<TopoDS_Shape> &inputs, const TopoDS_Shape &result) {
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

// Offset-type algorithms enlarge their input's tolerances in place; inputs are
// shared handles on the Rust side, so they work on a copy (same topology order).
TopoDS_Shape copy_of(const TopoDS_Shape &s) {
  BRepBuilderAPI_Copy c(s, Standard_True, Standard_False);
  if (!c.IsDone()) raise(kFailed, "could not copy the input shape");
  return c.Shape();
}

void must_be_valid(const TopoDS_Shape &s, const char *what) {
  BRepCheck_Analyzer a(s);
  if (!a.IsValid()) raise(kFailed, std::string(what) + " produced an invalid shape");
}

// The one solid inside a compound (boolean results come wrapped), so the
// offset algorithms see a solid; face and edge order is unchanged.
TopoDS_Shape lone_solid(const TopoDS_Shape &s) {
  if (s.ShapeType() != TopAbs_COMPOUND) return s;
  TopExp_Explorer ex(s, TopAbs_SOLID);
  if (!ex.More()) return s;
  TopoDS_Shape first = ex.Current();
  ex.Next();
  return ex.More() ? s : first;
}

TopoDS_Shape oriented_solid(const TopoDS_Shape &r) {
  if (r.IsNull() || r.ShapeType() != TopAbs_SOLID) return r;
  TopoDS_Solid so = TopoDS::Solid(r);
  BRepLib::OrientClosedSolid(so);
  return so;
}

// Outward normal of a face at (u, v).
bool normal_at(const TopoDS_Face &f, const BRepAdaptor_Surface &sa, double u, double v, gp_Pnt &p, gp_Dir &n) {
  BRepLProp_SLProps lp(sa, u, v, 1, 1e-9);
  if (!lp.IsNormalDefined()) return false;
  p = lp.Value();
  n = lp.Normal();
  if (f.Orientation() == TopAbs_REVERSED) n.Reverse();
  return true;
}

std::string join(const std::vector<uint32_t> &v) {
  std::string s;
  for (size_t i = 0; i < v.size(); ++i) s += (i ? "," : "") + std::to_string(v[i]);
  return s;
}

gp_Pln plane_of(const TopoDS_Face &f, const char *what) {
  BRepAdaptor_Surface sa(f, Standard_True);
  if (sa.GetType() != GeomAbs_Plane) raise(kInvalid, std::string(what) + " must be planar");
  gp_Pln pl = sa.Plane();
  if (f.Orientation() == TopAbs_REVERSED) {
    gp_Ax3 ax = pl.Position();
    ax.ZReverse();
    pl.SetPosition(ax);
  }
  return pl;
}

} // namespace

// ------------------------------------------------------------------ delete face

// Remove faces and let the neighbours grow to close the gap (OCCT's
// defeaturing). Faces whose neighbours cannot close it are named in the error
// as "blocked:<indices>" so the caller can point at them.
OpOut op_defeature(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces) {
  require(s, "shape");
  if (faces.empty()) raise(kInvalid, "pick at least one face to delete");
  const TopoDS_Shape in = copy_of(s);
  auto fmap = map_of(in, TopAbs_FACE);
  BRepAlgoAPI_Defeaturing df;
  df.SetShape(in);
  for (uint32_t f : faces) df.AddFaceToRemove(nth(fmap, f, "face"));
  df.SetRunParallel(Standard_False);
  df.SetToFillHistory(Standard_True);
  df.Build();
  if (df.HasErrors()) {
    std::ostringstream os;
    df.DumpErrors(os);
    raise(kFailed, "the faces could not be removed: " + os.str());
  }
  const TopoDS_Shape &r = df.Shape();
  auto rmap = map_of(r, TopAbs_FACE);
  std::vector<uint32_t> blocked;
  for (uint32_t f : faces)
    if (rmap.FindIndex(fmap(static_cast<int>(f) + 1)) > 0) blocked.push_back(f);
  if (!blocked.empty())
    raise(kFailed, "the neighbouring faces cannot be extended to close the gap; blocked:" + join(blocked));
  must_be_valid(r, "delete face");
  Hist h = hist_of(df);
  return finish(&h, {in}, r);
}

// Remove faces without healing: the opening is capped with a patch (planar
// where the boundary is flat, a smooth fill otherwise) and closed into a
// solid, or left open as a surface body.
OpOut op_remove_faces(const TopoDS_Shape &orig, rust::Slice<const uint32_t> faces, bool cap) {
  require(orig, "shape");
  if (faces.empty()) raise(kInvalid, "pick at least one face to delete");
  // Sewing updates the tolerances and pcurves of the faces it is given:
  // those of a copy (same face order), never of the kept input.
  const TopoDS_Shape s = copy_of(orig);
  auto fmap = map_of(s, TopAbs_FACE);
  std::vector<bool> gone(static_cast<size_t>(fmap.Extent()), false);
  for (uint32_t f : faces) {
    nth(fmap, f, "face");
    gone[f] = true;
  }
  BRepBuilderAPI_Sewing sew(1e-6);
  for (int i = 1; i <= fmap.Extent(); ++i)
    if (!gone[static_cast<size_t>(i - 1)]) sew.Add(fmap(i));
  if (cap) {
    // The free boundary of what stays is the outline of the opening.
    BRep_Builder bb;
    TopoDS_Compound rest;
    bb.MakeCompound(rest);
    for (int i = 1; i <= fmap.Extent(); ++i)
      if (!gone[static_cast<size_t>(i - 1)]) bb.Add(rest, fmap(i));
    ShapeAnalysis_FreeBounds fb(rest, 1e-6, Standard_False, Standard_False);
    TopoDS_Compound wires = fb.GetClosedWires();
    int n = 0;
    for (TopExp_Explorer ex(wires, TopAbs_WIRE); ex.More(); ex.Next(), ++n) {
      TopoDS_Wire w = TopoDS::Wire(ex.Current());
      BRepBuilderAPI_MakeFace planar(w, Standard_True);
      if (planar.IsDone()) {
        sew.Add(planar.Face());
        continue;
      }
      BRepFill_Filling fill;
      for (TopExp_Explorer ee(w, TopAbs_EDGE); ee.More(); ee.Next()) fill.Add(TopoDS::Edge(ee.Current()), GeomAbs_C0);
      fill.Build();
      if (!fill.IsDone()) raise(kFailed, "the opening could not be capped with a smooth patch");
      sew.Add(fill.Face());
    }
    if (n == 0) raise(kFailed, "the deleted faces leave no closed opening to cap");
  }
  sew.Perform();
  TopoDS_Shape sewn = sew.SewedShape();
  if (sewn.IsNull()) raise(kFailed, "the remaining faces could not be joined");
  TopoDS_Shape result = sewn;
  if (cap) {
    TopExp_Explorer sh(sewn, TopAbs_SHELL);
    if (!sh.More()) raise(kFailed, "capping did not close the part");
    BRepBuilderAPI_MakeSolid ms(TopoDS::Shell(sh.Current()));
    if (!ms.IsDone()) raise(kFailed, "capping did not close the part into a solid");
    result = oriented_solid(ms.Solid());
    must_be_valid(result, "cap");
  }
  Hist h{
      [&sew](const TopoDS_Shape &x) {
        TopTools_ListOfShape l;
        if (sew.IsModified(x)) l.Append(sew.Modified(x));
        return l;
      },
      [](const TopoDS_Shape &) { return TopTools_ListOfShape(); },
      [&gone, &fmap](const TopoDS_Shape &x) {
        int i = fmap.FindIndex(x);
        return i > 0 && gone[static_cast<size_t>(i - 1)];
      },
  };
  return finish(&h, {s}, result);
}

// ------------------------------------------------------------------ offset / tilt

// Move faces along their own normals by per-face distances (positive adds
// material); the neighbours extend or trim to meet them. Concentric round
// faces stay concentric, since a cylinder offsets to a cylinder.
OpOut op_offset_faces(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces, rust::Slice<const double> offsets) {
  require(s, "shape");
  if (faces.empty()) raise(kInvalid, "pick at least one face to offset");
  if (offsets.size() != faces.size()) raise(kInvalid, "one offset per face");
  const TopoDS_Shape in = copy_of(lone_solid(s));
  auto fmap = map_of(in, TopAbs_FACE);
  BRepOffset_MakeOffset mo;
  mo.Initialize(in, 0.0, 1e-6, BRepOffset_Skin, Standard_False, Standard_False, GeomAbs_Intersection,
                Standard_False);
  for (size_t i = 0; i < faces.size(); ++i) {
    if (!std::isfinite(offsets[i])) raise(kInvalid, "offset must be a finite distance");
    mo.SetOffsetOnFace(TopoDS::Face(nth(fmap, faces[i], "face")), offsets[i]);
  }
  mo.MakeOffsetShape();
  if (!mo.IsDone())
    raise(kFailed, "the faces could not be offset (error " + std::to_string(static_cast<int>(mo.Error())) +
                       "): a neighbour cannot extend or trim that far");
  TopoDS_Shape r = lone_solid(mo.Shape());
  if (r.ShapeType() == TopAbs_SHELL) {
    // A solid in comes out as its skin: close it again.
    BRepBuilderAPI_MakeSolid ms(TopoDS::Shell(r));
    if (!ms.IsDone()) raise(kFailed, "the offset faces do not close into a solid");
    r = ms.Solid();
  }
  must_be_valid(r, "offset face");
  // The offset reports each face's image as "generated" (its Modified list
  // holds a copy that is not in the result): for naming it is the same face.
  BRepOffset_MakeOffset *a = &mo;
  Hist h{
      [a](const TopoDS_Shape &x) {
        TopTools_ListOfShape l = a->Modified(x);
        for (TopTools_ListIteratorOfListOfShape it(a->Generated(x)); it.More(); it.Next()) l.Append(it.Value());
        return l;
      },
      [](const TopoDS_Shape &) { return TopTools_ListOfShape(); },
      [a](const TopoDS_Shape &x) { return static_cast<bool>(a->IsDeleted(x)); },
  };
  return finish(&h, {in}, oriented_solid(r));
}

// Offset an entire solid uniformly along all face normals (positive grows,
// negative shrinks), with either rolling-ball (arc) or mitered (intersection) joins.
OpOut op_offset_solid(const TopoDS_Shape &s, double distance, bool arc_join) {
  require(s, "shape");
  if (!std::isfinite(distance)) raise(kInvalid, "offset distance must be finite");
  if (std::abs(distance) < 1e-9) raise(kInvalid, "offset distance must be non-zero");
  const TopoDS_Shape in = copy_of(lone_solid(s));
  BRepOffset_MakeOffset mo;
  mo.Initialize(in, distance, 1e-4, BRepOffset_Skin, Standard_False, Standard_False,
                arc_join ? GeomAbs_Arc : GeomAbs_Intersection, Standard_False);
  mo.MakeOffsetShape();
  if (!mo.IsDone())
    raise(kFailed, "the solid could not be offset (error " + std::to_string(static_cast<int>(mo.Error())) +
                       "): try a smaller distance or switch join type");
  TopoDS_Shape r = lone_solid(mo.Shape());
  if (r.ShapeType() == TopAbs_SHELL) {
    BRepBuilderAPI_MakeSolid ms(TopoDS::Shell(r));
    if (!ms.IsDone()) raise(kFailed, "the offset faces do not close into a solid");
    r = ms.Solid();
  }
  must_be_valid(r, "offset solid");
  BRepOffset_MakeOffset *a = &mo;
  Hist h{
      [a](const TopoDS_Shape &x) {
        TopTools_ListOfShape l = a->Modified(x);
        for (TopTools_ListIteratorOfListOfShape it(a->Generated(x)); it.More(); it.Next()) l.Append(it.Value());
        return l;
      },
      [](const TopoDS_Shape &) { return TopTools_ListOfShape(); },
      [a](const TopoDS_Shape &x) { return static_cast<bool>(a->IsDeleted(x)); },
  };
  return finish(&h, {in}, oriented_solid(r));
}

// Turn one planar face about the line where its plane meets the target plane,
// so it lies in that plane; the neighbours extend or trim (OCCT draft).
OpOut op_tilt_face(const TopoDS_Shape &s, uint32_t face, const P3 &origin, const P3 &normal) {
  require(s, "shape");
  const TopoDS_Shape in = copy_of(lone_solid(s));
  auto fmap = map_of(in, TopAbs_FACE);
  TopoDS_Face f = TopoDS::Face(nth(fmap, face, "face"));
  gp_Pln src = plane_of(f, "the face to replace");
  gp_Dir n0 = src.Axis().Direction();
  gp_Dir n1 = dir(normal, "target normal");
  if (n1.Dot(n0) < 0) n1.Reverse();
  gp_Vec axis = gp_Vec(n0).Crossed(gp_Vec(n1));
  if (axis.Magnitude() < 1e-9) raise(kInvalid, "the target plane is parallel to the face: offset it instead");
  gp_Dir ld(axis);
  // A point on both planes: from the face's plane origin, step within the
  // face's plane towards the target plane.
  gp_Pnt o0 = src.Location();
  gp_Dir inplane = gp_Dir(gp_Vec(ld).Crossed(gp_Vec(n0)));
  double denom = gp_Vec(inplane).Dot(gp_Vec(n1));
  double t = gp_Vec(o0, pnt(origin)).Dot(gp_Vec(n1)) / denom;
  gp_Pnt on_line = o0.Translated(gp_Vec(inplane) * t);
  double angle = n0.Angle(n1);
  gp_Pln neutral(on_line, inplane);
  // The draft angle is signed by OCCT's convention; take the sign that
  // leaves the face lying in the target plane.
  for (int sign : {1, -1}) {
    BRepOffsetAPI_DraftAngle da(in);
    da.Add(f, inplane, sign * angle, neutral);
    if (!da.AddDone()) continue;
    da.Build();
    if (!da.IsDone()) continue;
    // A draft reports its images through ModifiedShape, not Modified.
    TopoDS_Shape moved = da.ModifiedShape(f);
    if (moved.IsNull() || moved.ShapeType() != TopAbs_FACE) continue;
    BRepAdaptor_Surface sa(TopoDS::Face(moved), Standard_True);
    if (sa.GetType() != GeomAbs_Plane) continue;
    if (std::fabs(std::fabs(sa.Plane().Axis().Direction().Dot(n1)) - 1.0) > 1e-7) continue;
    must_be_valid(da.Shape(), "replace face");
    BRepOffsetAPI_DraftAngle *a = &da;
    Hist h{
        [a](const TopoDS_Shape &x) {
          TopTools_ListOfShape l;
          try {
            TopoDS_Shape m = a->ModifiedShape(x);
            if (!m.IsNull()) l.Append(m);
          } catch (const Standard_Failure &) {
          }
          return l;
        },
        [](const TopoDS_Shape &) { return TopTools_ListOfShape(); },
        [](const TopoDS_Shape &) { return false; },
    };
    return finish(&h, {in}, da.Shape());
  }
  raise(kFailed, "the face could not be turned into the target plane: a neighbour cannot extend or trim that far");
}

// Replace a planar face by any target face's surface: within the face's
// footprint, material grows out to the target and anything beyond it is cut
// (neighbours extend along the face normal, exact for square-sided parts).
// Input 0 = the body, 1 = the target face (its faces are generated).
OpOut op_replace_face(const TopoDS_Shape &s, uint32_t face, const TopoDS_Shape &target, double reach) {
  require(s, "shape");
  require(target, "target face");
  auto fmap = map_of(s, TopAbs_FACE);
  TopoDS_Face f = TopoDS::Face(nth(fmap, face, "face"));
  gp_Pln src = plane_of(f, "the face to replace");
  gp_Vec n(src.Axis().Direction());
  TopExp_Explorer tf(target, TopAbs_FACE);
  if (!tf.More()) raise(kInvalid, "the target has no face");
  TopoDS_Face tface = TopoDS::Face(tf.Current());
  // The target surface, grown well past the column so it splits it whole.
  BRepAdaptor_Surface ta(tface, Standard_True);
  double u0, u1, v0, v1;
  BRepTools::UVBounds(tface, u0, u1, v0, v1);
  double du = u1 - u0, dv = v1 - v0;
  double gu = ta.IsUPeriodic() ? 0.0 : std::max(du * 4.0, reach), gv = ta.IsVPeriodic() ? 0.0 : std::max(dv * 4.0, reach);
  if (ta.GetType() == GeomAbs_Plane) gu = gv = reach * 4.0;
  if (ta.GetType() == GeomAbs_Cylinder || ta.GetType() == GeomAbs_Cone) gu = 0.0;
  Handle(Geom_Surface) gs = BRep_Tool::Surface(tface);
  double eu0 = u0 - gu, eu1 = u1 + gu, ev0 = v0 - gv, ev1 = v1 + gv;
  if (ta.IsUPeriodic() || ta.GetType() == GeomAbs_Cylinder || ta.GetType() == GeomAbs_Cone) {
    eu0 = u0;
    eu1 = u1;
  }
  BRepBuilderAPI_MakeFace big(gs, eu0, eu1, ev0, ev1, 1e-7);
  if (!big.IsDone()) raise(kFailed, "the target surface could not be extended");
  gp_Trsf down;
  down.SetTranslation(n * -reach);
  TopoDS_Shape base = BRepBuilderAPI_Transform(f, down, Standard_True).Shape();
  TopoDS_Shape column = BRepPrimAPI_MakePrism(base, n * (2.0 * reach)).Shape();
  TopoDS_Shape out = BRepPrimAPI_MakePrism(f, n * reach).Shape();
  BRepAlgoAPI_Splitter sp;
  TopTools_ListOfShape args, tools;
  args.Append(column);
  tools.Append(big.Face());
  sp.SetArguments(args);
  sp.SetTools(tools);
  sp.Build();
  if (sp.HasErrors()) raise(kFailed, "the target surface does not cut across the face");
  // Pieces in order along the normal: the lowest is below the target, then
  // they alternate (a surface that crosses the column once gives two).
  std::vector<std::pair<double, TopoDS_Shape>> pieces;
  for (TopExp_Explorer ex(sp.Shape(), TopAbs_SOLID); ex.More(); ex.Next()) {
    GProp_GProps g;
    BRepGProp::VolumeProperties(ex.Current(), g);
    pieces.emplace_back(gp_Vec(src.Location(), g.CentreOfMass()).Dot(n), ex.Current());
  }
  if (pieces.size() < 2) raise(kFailed, "the target surface does not cross the face's footprint");
  std::sort(pieces.begin(), pieces.end(), [](const auto &a, const auto &b) { return a.first < b.first; });
  TopTools_ListOfShape below, beyond;
  for (size_t i = 0; i < pieces.size(); ++i) (i % 2 == 0 ? below : beyond).Append(pieces[i].second);
  // Grow: the outward column up to the target.
  TopoDS_Shape grow;
  {
    BRepAlgoAPI_Common c;
    TopTools_ListOfShape a;
    a.Append(out);
    c.SetArguments(a);
    c.SetTools(below);
    c.Build();
    if (!c.HasErrors()) grow = c.Shape();
  }
  TopTools_ListOfShape growL;
  for (TopExp_Explorer ex(grow, TopAbs_SOLID); ex.More(); ex.Next()) growL.Append(ex.Current());
  TopoDS_Shape cur = s;
  std::vector<TopoDS_Shape> inputs{s, tface};
  if (!growL.IsEmpty()) {
    BRepAlgoAPI_Fuse fu;
    TopTools_ListOfShape a;
    a.Append(cur);
    fu.SetArguments(a);
    fu.SetTools(growL);
    fu.SetNonDestructive(Standard_True);
    fu.Build();
    if (fu.HasErrors()) raise(kFailed, "growing the face to the target failed");
    cur = fu.Shape();
  }
  BRepAlgoAPI_Cut cu;
  TopTools_ListOfShape a;
  a.Append(cur);
  cu.SetArguments(a);
  cu.SetTools(beyond);
  cu.SetNonDestructive(Standard_True);
  cu.Build();
  if (cu.HasErrors()) raise(kFailed, "trimming the face to the target failed");
  TopoDS_Shape r = cu.Shape();
  TopExp_Explorer so(r, TopAbs_SOLID);
  if (!so.More()) raise(kFailed, "replacing the face removed the whole part");
  TopoDS_Shape first = so.Current();
  so.Next();
  if (!so.More()) r = first;
  must_be_valid(r, "replace face");
  // Names follow the faces by geometry (the Rust side); only unchanged faces
  // are reported here.
  return finish(nullptr, inputs, r);
}

// ------------------------------------------------------------------ dome

// The dome solid on a planar face: a spherical cap (or half-ellipsoid when
// `elliptical`) on a circular face, a smooth fill through the apex on any
// other outline (tangent to the side faces when `continuous`). `reverse`
// builds it into the part. Input 0 = the body.
SharedShape make_dome(const TopoDS_Shape &orig, uint32_t face, double height, bool elliptical, bool continuous,
                      bool reverse) {
  require(orig, "shape");
  // The face is sewn and fixed below: work on a copy (same face order).
  const TopoDS_Shape s = copy_of(orig);
  if (!(height > 1e-9)) raise(kInvalid, "the dome height must be > 0");
  auto fmap = map_of(s, TopAbs_FACE);
  TopoDS_Face f = TopoDS::Face(nth(fmap, face, "face"));
  gp_Pln pl = plane_of(f, "the dome face");
  gp_Dir n = pl.Axis().Direction();
  if (reverse) n.Reverse();
  TopoDS_Wire outer = BRepTools::OuterWire(f);
  int nwires = 0;
  for (TopExp_Explorer ex(f, TopAbs_WIRE); ex.More(); ex.Next()) ++nwires;
  if (nwires > 1) raise(kInvalid, "the dome face has holes; dome a face with one outline");
  // A single full circle: exact surfaces of revolution.
  int nedges = 0;
  TopoDS_Edge only;
  for (TopExp_Explorer ex(outer, TopAbs_EDGE); ex.More(); ex.Next(), ++nedges) only = TopoDS::Edge(ex.Current());
  if (nedges == 1) {
    BRepAdaptor_Curve c(only);
    if (c.GetType() == GeomAbs_Circle && BRep_Tool::IsClosed(only)) {
      gp_Circ ci = c.Circle();
      gp_Pnt C = ci.Location();
      double a = ci.Radius();
      gp_Dir u = ci.XAxis().Direction();
      gp_Pnt rim = C.Translated(gp_Vec(u) * a);
      gp_Pnt apex = C.Translated(gp_Vec(n) * height);
      Handle(Geom_TrimmedCurve) arc;
      if (elliptical || continuous) {
        // Quarter ellipse from the rim to the apex, centred on the face.
        gp_Dir yv = n;
        bool radial_major = a >= height;
        gp_Ax2 ax(C, gp_Dir(gp_Vec(u).Crossed(gp_Vec(yv))), radial_major ? u : yv);
        gp_Elips el(ax, radial_major ? a : height, radial_major ? height : a);
        arc = GC_MakeArcOfEllipse(el, rim, apex, Standard_True).Value();
        gp_Pnt mid = arc->Value(0.5 * (arc->FirstParameter() + arc->LastParameter()));
        if (gp_Vec(C, mid).Dot(gp_Vec(n)) < 0 || gp_Vec(C, mid).Dot(gp_Vec(u)) < 0)
          arc = GC_MakeArcOfEllipse(el, rim, apex, Standard_False).Value();
      } else {
        double R = (a * a + height * height) / (2.0 * height);
        gp_Pnt centre = C.Translated(gp_Vec(n) * (height - R));
        // A point halfway along the arc, for the three-point arc.
        gp_Vec d1(centre, rim), d2(centre, apex);
        gp_Vec bis = d1.Normalized() + d2.Normalized();
        gp_Pnt mid = centre.Translated(bis.Normalized() * R);
        arc = GC_MakeArcOfCircle(rim, mid, apex).Value();
      }
      TopoDS_Edge e1 = BRepBuilderAPI_MakeEdge(C, rim).Edge();
      TopoDS_Edge e2 = BRepBuilderAPI_MakeEdge(arc).Edge();
      TopoDS_Edge e3 = BRepBuilderAPI_MakeEdge(apex, C).Edge();
      BRepBuilderAPI_MakeWire w(e1, e2, e3);
      if (!w.IsDone()) raise(kFailed, "the dome profile could not be built");
      BRepBuilderAPI_MakeFace prof(w.Wire(), Standard_True);
      if (!prof.IsDone()) raise(kFailed, "the dome profile could not be built");
      BRepPrimAPI_MakeRevol rev(prof.Face(), gp_Ax1(C, n), 2.0 * M_PI);
      rev.Build();
      if (!rev.IsDone()) raise(kFailed, "the dome could not be revolved");
      return wrap(oriented_solid(rev.Shape()));
    }
  }
  // Any other outline: a fill through the apex above the face's centre.
  GProp_GProps g;
  BRepGProp::SurfaceProperties(f, g);
  gp_Pnt apex = g.CentreOfMass().Translated(gp_Vec(n) * height);
  TopTools_IndexedDataMapOfShapeListOfShape ef;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, ef);
  BRepFill_Filling fill;
  for (TopExp_Explorer ex(outer, TopAbs_EDGE); ex.More(); ex.Next()) {
    TopoDS_Edge e = TopoDS::Edge(ex.Current());
    TopoDS_Face side;
    if (continuous && ef.Contains(e)) {
      for (TopTools_ListIteratorOfListOfShape it(ef.FindFromKey(e)); it.More(); it.Next())
        if (!it.Value().IsSame(f)) side = TopoDS::Face(it.Value());
    }
    if (!side.IsNull() && !reverse)
      fill.Add(e, side, GeomAbs_G1);
    else
      fill.Add(e, GeomAbs_C0);
  }
  fill.Add(apex);
  fill.Build();
  if (!fill.IsDone()) raise(kFailed, "the dome surface could not be filled across this outline");
  BRepBuilderAPI_Sewing sew(1e-4);
  sew.Add(fill.Face());
  sew.Add(f);
  sew.Perform();
  TopExp_Explorer sh(sew.SewedShape(), TopAbs_SHELL);
  if (!sh.More()) raise(kFailed, "the dome surface does not close against the face");
  BRepBuilderAPI_MakeSolid ms(TopoDS::Shell(sh.Current()));
  if (!ms.IsDone()) raise(kFailed, "the dome could not be closed into a solid");
  TopoDS_Shape dome = oriented_solid(ms.Solid());
  ShapeFix_Shape fix(dome);
  fix.Perform();
  return wrap(fix.Shape());
}

// ------------------------------------------------------------------ measures

// Per face: angular sweep about the axis (revolved surfaces), which side of
// the axis the material is on, the extent along the axis, and the principal
// curvatures at the middle of the face.
rust::Vec<FaceExtra> face_extras(const TopoDS_Shape &s) {
  rust::Vec<FaceExtra> out;
  auto faces = map_of(s, TopAbs_FACE);
  for (int i = 1; i <= faces.Extent(); ++i) {
    const TopoDS_Face f = TopoDS::Face(faces(i));
    FaceExtra x{};
    try {
      BRepAdaptor_Surface sa(f, Standard_True);
      double u0, u1, v0, v1;
      BRepTools::UVBounds(f, u0, u1, v0, v1);
      double um = 0.5 * (u0 + u1), vm = 0.5 * (v0 + v1);
      gp_Pnt p;
      gp_Dir nrm;
      bool has_n = normal_at(f, sa, um, vm, p, nrm);
      BRepLProp_SLProps lp(sa, um, vm, 2, 1e-9);
      if (lp.IsCurvatureDefined()) {
        double sign = f.Orientation() == TopAbs_REVERSED ? -1.0 : 1.0;
        x.kmin = lp.MinCurvature() * sign;
        x.kmax = lp.MaxCurvature() * sign;
        x.has_curvature = true;
      }
      gp_Ax1 axis;
      bool revolved = true;
      switch (sa.GetType()) {
      case GeomAbs_Cylinder: axis = sa.Cylinder().Axis(); break;
      case GeomAbs_Cone: axis = sa.Cone().Axis(); break;
      case GeomAbs_Sphere: axis = sa.Sphere().Position().Axis(); break;
      case GeomAbs_Torus: axis = sa.Torus().Axis(); break;
      case GeomAbs_SurfaceOfRevolution: axis = sa.AxeOfRevolution(); break;
      default: revolved = false;
      }
      if (revolved) {
        x.has_axis = true;
        x.sweep = std::min(u1 - u0, 2.0 * M_PI);
        gp_Vec d(axis.Direction());
        gp_Pnt o = axis.Location();
        if (has_n) {
          gp_Vec rel(o, p);
          gp_Vec radial = rel - d * rel.Dot(d);
          if (sa.GetType() == GeomAbs_Torus && radial.Magnitude() > 1e-12) {
            // From the centre of the tube, not the axis.
            gp_Pnt c = o.Translated(radial.Normalized() * sa.Torus().MajorRadius());
            radial = gp_Vec(c, p);
          } else if (sa.GetType() == GeomAbs_Sphere) {
            radial = gp_Vec(sa.Sphere().Location(), p);
          }
          x.concave = radial.Magnitude() > 1e-12 && gp_Vec(nrm).Dot(radial) < 0;
        }
        double t0 = 1e300, t1 = -1e300;
        for (int k = 0; k <= 4; ++k) {
          double u = u0 + (u1 - u0) * k / 4.0;
          for (double v : {v0, v1}) {
            gp_Pnt q = sa.Value(u, v);
            double t = gp_Vec(o, q).Dot(d);
            t0 = std::min(t0, t);
            t1 = std::max(t1, t);
          }
        }
        x.t0 = t0;
        x.t1 = t1;
      } else if (has_n && x.has_curvature) {
        double k = std::fabs(x.kmax) >= std::fabs(x.kmin) ? x.kmax : x.kmin;
        // Curvature is measured against the outward normal: positive bends
        // towards it, which is a hollow seen from outside.
        x.concave = k > 1e-12;
      }
    } catch (const Standard_Failure &) {
    }
    out.push_back(x);
  }
  return out;
}

// Per edge: the angle between the outward normals of its two faces in
// degrees, positive where the edge is convex (an outside corner), negative
// where concave, near zero where the faces are tangent. NaN when the edge
// does not join two different faces.
rust::Vec<double> edge_dihedrals(const TopoDS_Shape &s) {
  rust::Vec<double> out;
  auto edges = map_of(s, TopAbs_EDGE);
  TopTools_IndexedDataMapOfShapeListOfShape ef;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, ef);
  for (int i = 1; i <= edges.Extent(); ++i) {
    double result = std::nan("");
    try {
      const TopoDS_Edge e = TopoDS::Edge(edges(i));
      if (BRep_Tool::Degenerated(e) || !ef.Contains(e)) {
        out.push_back(result);
        continue;
      }
      std::vector<TopoDS_Face> fs;
      for (TopTools_ListIteratorOfListOfShape it(ef.FindFromKey(e)); it.More(); it.Next()) {
        bool dup = false;
        for (const auto &g : fs) dup = dup || g.IsSame(it.Value());
        if (!dup) fs.push_back(TopoDS::Face(it.Value()));
      }
      if (fs.size() == 2) {
        BRepAdaptor_Curve c(e);
        double t = 0.5 * (c.FirstParameter() + c.LastParameter());
        gp_Pnt p;
        gp_Vec tan;
        c.D1(t, p, tan);
        gp_Dir n[2];
        bool ok = tan.Magnitude() > 1e-12;
        for (int k = 0; k < 2 && ok; ++k) {
          double f0, f1;
          Handle(Geom2d_Curve) pc = BRep_Tool::CurveOnSurface(e, fs[k], f0, f1);
          if (pc.IsNull()) {
            ok = false;
            break;
          }
          gp_Pnt2d uv = pc->Value(t);
          BRepAdaptor_Surface sa(fs[k], Standard_False);
          gp_Pnt q;
          ok = normal_at(fs[k], sa, uv.X(), uv.Y(), q, n[k]);
        }
        if (ok) {
          // The edge's direction as the first face walks it.
          TopAbs_Orientation o = TopAbs_FORWARD;
          for (TopExp_Explorer ex(fs[0], TopAbs_EDGE); ex.More(); ex.Next())
            if (ex.Current().IsSame(e)) {
              o = ex.Current().Orientation();
              break;
            }
          // The explorer composes the face's orientation in, so a reversed
          // face already walks its edges backwards.
          if (o == TopAbs_REVERSED) tan.Reverse();
          double ang = n[0].Angle(n[1]) * 180.0 / M_PI;
          double side = gp_Vec(n[0]).Crossed(gp_Vec(n[1])).Dot(tan);
          result = side >= 0 ? ang : -ang;
        }
      }
    } catch (const Standard_Failure &) {
    }
    out.push_back(result);
  }
  return out;
}

} // namespace gc_occt
