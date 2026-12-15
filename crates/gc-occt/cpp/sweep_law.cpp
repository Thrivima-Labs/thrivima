// Sweeps whose section turns (twist) or grows (scale) along the path
// (BRepOffsetAPI_MakePipeShell). The twist rides on an auxiliary spine: a
// curve beside the path that turns about it by the twist angle in step with
// the distance along it, on top of a frame that does not turn by itself
// (rotation-minimising, or Frenet for helices). The scale is a linear law
// from 1 at the start to the end factor.
#include "internal.h"
#include <BRepAdaptor_CompCurve.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <GeomAPI_Interpolate.hxx>
#include <Law_Linear.hxx>
#include <ShapeFix_Face.hxx>
#include <TColgp_HArray1OfPnt.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Wire.hxx>
#include <memory>
#include <vector>

namespace gc_occt {
namespace {

TopoDS_Shape copy_of(const TopoDS_Shape &s) {
  BRepBuilderAPI_Copy c(s, Standard_True, Standard_False);
  if (!c.IsDone()) raise(kFailed, "could not copy the input shape");
  return c.Shape();
}

TopoDS_Wire spine_of(const TopoDS_Shape &s) {
  if (s.ShapeType() == TopAbs_WIRE) return TopoDS::Wire(s);
  if (s.ShapeType() == TopAbs_EDGE) return BRepBuilderAPI_MakeWire(TopoDS::Edge(s)).Wire();
  raise(kInvalid, "the sweep path must be a wire or an edge");
}

// A unit vector square to `t`.
gp_Vec square_to(const gp_Vec &t) {
  gp_Vec a = std::abs(t.Z()) < 0.9 ? gp_Vec(0, 0, 1) : gp_Vec(1, 0, 0);
  gp_Vec n = a - t * a.Dot(t);
  return n.Normalized();
}

// The auxiliary spine for a twist of `twist` radians over the whole path.
TopoDS_Wire twist_spine(const TopoDS_Wire &spine, bool frenet, double twist) {
  BRepAdaptor_CompCurve c(spine);
  const double u0 = c.FirstParameter(), u1 = c.LastParameter();
  const double length = GCPnts_AbscissaPoint::Length(c, u0, u1);
  if (!(length > 1e-9)) raise(kInvalid, "the sweep path has no length");
  int edges = 0;
  for (TopExp_Explorer ex(spine, TopAbs_EDGE); ex.More(); ex.Next()) ++edges;
  const int n = std::min(4000, std::max(64 * edges, 100 + static_cast<int>(64.0 * std::abs(twist) / M_PI)));
  // Samples at equal distances along the path.
  std::vector<gp_Pnt> p(n + 1);
  std::vector<gp_Vec> t(n + 1), nrm(n + 1);
  for (int i = 0; i <= n; ++i) {
    const double s = length * i / n;
    double u = i == 0 ? u0 : i == n ? u1 : GCPnts_AbscissaPoint(c, s, u0).Parameter();
    gp_Vec d1, d2;
    c.D2(u, p[i], d1, d2);
    if (d1.Magnitude() < 1e-12) raise(kInvalid, "the sweep path has a degenerate point");
    t[i] = d1.Normalized();
    gp_Vec k = d2 - t[i] * d2.Dot(t[i]);
    nrm[i] = frenet && k.Magnitude() > 1e-9 ? k.Normalized() : gp_Vec();
  }
  // Rotation-minimising frame by double reflection: no turn of its own, so the twist is all there is.
  if (!frenet || nrm[0].Magnitude() < 0.5) {
    nrm[0] = square_to(t[0]);
    for (int i = 0; i < n; ++i) {
      gp_Vec v1(p[i], p[i + 1]);
      const double c1 = v1.Dot(v1);
      if (c1 < 1e-24) {
        nrm[i + 1] = nrm[i];
        continue;
      }
      gp_Vec rl = nrm[i] - v1 * (2.0 / c1 * v1.Dot(nrm[i]));
      gp_Vec tl = t[i] - v1 * (2.0 / c1 * v1.Dot(t[i]));
      gp_Vec v2 = t[i + 1] - tl;
      const double c2 = v2.Dot(v2);
      gp_Vec r = c2 < 1e-24 ? rl : rl - v2 * (2.0 / c2 * v2.Dot(rl));
      r -= t[i + 1] * r.Dot(t[i + 1]);
      nrm[i + 1] = r.Normalized();
    }
  } else {
    for (int i = 1; i <= n; ++i)
      if (nrm[i].Magnitude() < 0.5) nrm[i] = nrm[i - 1];
  }
  // The aux spine stays close to the path, so a plane square to the path meets it once.
  const double radius = std::min(1.0, 0.05 * length);
  Handle(TColgp_HArray1OfPnt) pts = new TColgp_HArray1OfPnt(1, n + 1);
  for (int i = 0; i <= n; ++i) {
    const double a = twist * i / n;
    gp_Vec b = t[i].Crossed(nrm[i]);
    gp_Vec off = (nrm[i] * std::cos(a) + b * std::sin(a)) * radius;
    pts->SetValue(i + 1, p[i].Translated(off));
  }
  GeomAPI_Interpolate interp(pts, Standard_False, 1e-9);
  interp.Perform();
  if (!interp.IsDone()) raise(kFailed, "the twist could not be laid along the path");
  return BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(interp.Curve()).Edge()).Wire();
}

struct Pipe {
  std::unique_ptr<BRepOffsetAPI_MakePipeShell> ps;
  TopoDS_Wire section;
};

std::unique_ptr<BRepOffsetAPI_MakePipeShell> pipe(const TopoDS_Wire &spine, const TopoDS_Wire &aux, bool frenet,
                                                  const Handle(Law_Linear) & law, const TopoDS_Wire &section) {
  auto ps = std::make_unique<BRepOffsetAPI_MakePipeShell>(spine);
  if (!aux.IsNull()) ps->SetMode(aux, Standard_False, BRepFill_NoContact);
  else ps->SetMode(frenet ? Standard_True : Standard_False);
  ps->SetTransitionMode(BRepBuilderAPI_RoundCorner);
  if (law.IsNull()) ps->Add(section, Standard_False, Standard_False);
  else ps->SetLaw(section, law, Standard_False, Standard_False);
  if (!ps->IsReady()) raise(kInvalid, "the profile could not be placed on the sweep path");
  ps->Build();
  if (!ps->IsDone())
    raise(kFailed, "the twisted or scaled sweep failed: a smaller twist or scale, or a smoother path, may build");
  return ps;
}

// The faces of `result` that cap the end `end` (a face, or the section wire
// there): the end's faces, or the faces bounded by its edges alone.
std::vector<TopoDS_Shape> caps(const TopoDS_Shape &result, const TopoDS_Shape &end) {
  std::vector<TopoDS_Shape> out;
  if (end.IsNull()) return out;
  if (TopExp_Explorer(end, TopAbs_FACE).More()) {
    for (TopExp_Explorer fx(end, TopAbs_FACE); fx.More(); fx.Next()) out.push_back(fx.Current());
    return out;
  }
  auto edges = map_of(end, TopAbs_EDGE);
  for (TopExp_Explorer fx(result, TopAbs_FACE); fx.More(); fx.Next()) {
    bool all = true;
    for (TopExp_Explorer ex(fx.Current(), TopAbs_EDGE); ex.More() && all; ex.Next())
      all = edges.Contains(ex.Current());
    if (all) out.push_back(fx.Current());
  }
  return out;
}

TopoDS_Shape map_face(BRepBuilderAPI_Sewing &sew, const TopoDS_Shape &f) {
  return sew.IsModified(f) ? sew.Modified(f) : f;
}

} // namespace

OpOut op_sweep_law(const TopoDS_Shape &profile, const TopoDS_Shape &path, bool frenet, double twist, double scale) {
  require(profile, "profile");
  require(path, "sweep path");
  if (!(scale > 1e-6)) raise(kInvalid, "the end scale must be more than 0");
  const TopoDS_Shape prof = copy_of(profile);
  if (prof.ShapeType() != TopAbs_FACE) raise(kInvalid, "a twisted or scaled sweep needs a face as its profile");
  const TopoDS_Face face = TopoDS::Face(prof);
  const TopoDS_Wire spine = spine_of(copy_of(path));
  const TopoDS_Wire aux = std::abs(twist) > 1e-12 ? twist_spine(spine, frenet, twist) : TopoDS_Wire();
  Handle(Law_Linear) law;
  if (std::abs(scale - 1.0) > 1e-12) {
    BRepAdaptor_CompCurve c(spine);
    law = new Law_Linear();
    law->Set(c.FirstParameter(), 1.0, c.LastParameter(), scale);
  }
  const TopoDS_Wire outer = BRepTools::OuterWire(face);
  std::vector<TopoDS_Wire> sections{outer};
  for (TopExp_Explorer ex(face, TopAbs_WIRE); ex.More(); ex.Next())
    if (!ex.Current().IsSame(outer)) sections.push_back(TopoDS::Wire(ex.Current()));
  std::vector<std::unique_ptr<BRepOffsetAPI_MakePipeShell>> pipes;
  for (const auto &w : sections) pipes.push_back(pipe(spine, aux, frenet, law, w));

  // One wire: the pipe closes itself. With holes, the side walls of every
  // loop and two capping faces with holes are sewn into one solid.
  TopoDS_Shape result;
  std::vector<TopoDS_Shape> firsts, lasts;
  std::unique_ptr<BRepBuilderAPI_Sewing> sew;
  if (pipes.size() == 1) {
    if (!pipes[0]->MakeSolid()) raise(kFailed, "the sweep could not be closed into a solid");
    result = pipes[0]->Shape();
    firsts = caps(result, pipes[0]->FirstShape());
    lasts = caps(result, pipes[0]->LastShape());
  } else {
    auto cap = [&](bool last) {
      const TopoDS_Shape w0 = last ? pipes[0]->LastShape() : pipes[0]->FirstShape();
      BRepBuilderAPI_MakeFace mf(TopoDS::Wire(w0), Standard_True);
      if (!mf.IsDone()) raise(kFailed, "the sweep's end could not be capped");
      for (size_t i = 1; i < pipes.size(); ++i)
        mf.Add(TopoDS::Wire(last ? pipes[i]->LastShape() : pipes[i]->FirstShape()));
      ShapeFix_Face fix(mf.Face());
      fix.FixOrientation();
      fix.Perform();
      return fix.Face();
    };
    const TopoDS_Face c0 = cap(false), c1 = cap(true);
    sew = std::make_unique<BRepBuilderAPI_Sewing>(1e-6);
    for (const auto &ps : pipes)
      for (TopExp_Explorer fx(ps->Shape(), TopAbs_FACE); fx.More(); fx.Next()) sew->Add(fx.Current());
    sew->Add(c0);
    sew->Add(c1);
    sew->Perform();
    TopoDS_Shape shell;
    for (TopExp_Explorer sx(sew->SewedShape(), TopAbs_SHELL); sx.More(); sx.Next()) {
      if (!shell.IsNull()) raise(kFailed, "the sweep's walls did not join into one closed solid");
      shell = sx.Current();
    }
    if (shell.IsNull()) raise(kFailed, "the sweep's walls did not join");
    BRepBuilderAPI_MakeSolid ms(TopoDS::Shell(shell));
    if (!ms.IsDone()) raise(kFailed, "the sweep could not be closed into a solid");
    result = ms.Solid();
    firsts.push_back(map_face(*sew, c0));
    lasts.push_back(map_face(*sew, c1));
  }
  if (result.ShapeType() == TopAbs_SOLID) {
    TopoDS_Solid so = TopoDS::Solid(result);
    BRepLib::OrientClosedSolid(so);
    result = so;
  }
  if (!BRepCheck_Analyzer(result).IsValid()) raise(kFailed, "the twisted or scaled sweep is not a valid solid");

  // History: each profile edge generated the side face(s) its pipe made from it.
  OpOut o{};
  o.shape = wrap(result);
  auto rf = map_of(result, TopAbs_FACE);
  auto re = map_of(result, TopAbs_EDGE);
  auto index = [&](const TopoDS_Shape &x, const TopTools_IndexedMapOfShape &m, rust::Vec<uint32_t> &out) {
    for (TopExp_Explorer ex(x, x.ShapeType() == TopAbs_EDGE ? TopAbs_EDGE : TopAbs_FACE); ex.More(); ex.Next()) {
      const int i = m.FindIndex(ex.Current());
      if (i <= 0) continue;
      const uint32_t v = static_cast<uint32_t>(i - 1);
      if (std::find(out.begin(), out.end(), v) == out.end()) out.push_back(v);
    }
  };
  const std::vector<TopoDS_Shape> inputs{prof, spine};
  const TopAbs_ShapeEnum kinds[2] = {TopAbs_FACE, TopAbs_EDGE};
  for (size_t k = 0; k < inputs.size(); ++k) {
    for (uint8_t kind = 0; kind < 2; ++kind) {
      auto imap = map_of(inputs[k], kinds[kind]);
      for (int i = 1; i <= imap.Extent(); ++i) {
        HistoryRecord r{};
        r.input = static_cast<uint32_t>(k);
        r.kind = kind;
        r.index = static_cast<uint32_t>(i - 1);
        r.deleted = true;
        if (k == 0 && kind == 1) {
          for (const auto &ps : pipes) {
            TopTools_ListOfShape gen;
            try {
              gen = ps->Generated(imap(i));
            } catch (const Standard_Failure &) {
            }
            for (TopTools_ListIteratorOfListOfShape it(gen); it.More(); it.Next()) {
              const TopoDS_Shape g = sew ? map_face(*sew, it.Value()) : it.Value();
              if (g.ShapeType() == TopAbs_FACE) index(g, rf, r.generated_faces);
              else if (g.ShapeType() == TopAbs_EDGE) index(g, re, r.generated_edges);
            }
          }
          r.deleted = r.generated_faces.empty();
        }
        o.history.push_back(std::move(r));
      }
    }
  }
  for (const auto &f : firsts) index(f, rf, o.first);
  for (const auto &f : lasts) index(f, rf, o.last);
  return o;
}

} // namespace gc_occt
