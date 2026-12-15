// CAD import and export through XDE: the product tree (assemblies, parts,
// instance placements), names and colours of STEP and IGES files, healing on
// import, located shapes and the binary BRep cache format.
#include "internal.h"

#include <map>
#include <sstream>
#include <vector>

#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepLib.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <BinTools.hxx>
#include <IFSelect_ReturnStatus.hxx>
#include <IGESCAFControl_Reader.hxx>
#include <IGESControl_Controller.hxx>
#include <IGESControl_Writer.hxx>
#include <IGESData_GlobalSection.hxx>
#include <IGESData_IGESModel.hxx>
#include <Interface_Static.hxx>
#include <Quantity_Color.hxx>
#include <Quantity_ColorRGBA.hxx>
#include <STEPCAFControl_Controller.hxx>
#include <STEPCAFControl_Reader.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <STEPControl_Reader.hxx>
#include <STEPControl_StepModelType.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <ShapeFix_Shape.hxx>
#include <TCollection_AsciiString.hxx>
#include <TCollection_ExtendedString.hxx>
#include <TCollection_HAsciiString.hxx>
#include <TColStd_SequenceOfAsciiString.hxx>
#include <TDF_Label.hxx>
#include <TDF_LabelSequence.hxx>
#include <TDF_Tool.hxx>
#include <TDataStd_Name.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#ifdef __GLIBC__
#include <malloc.h>
#endif
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <XCAFDoc_ColorTool.hxx>
#include <XCAFDoc_ColorType.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <XSControl_WorkSession.hxx>
#include <gp_Trsf.hxx>

namespace gc_occt {

namespace {

std::string to_std(rust::Str s) { return std::string(s.data(), s.size()); }

std::string label_name(const TDF_Label &l) {
  Handle(TDataStd_Name) name;
  if (!l.FindAttribute(TDataStd_Name::GetID(), name)) return {};
  // With no replacement character the conversion encodes UTF-8.
  TCollection_AsciiString utf8(name->Get());
  return utf8.ToCString();
}

std::string label_entry(const TDF_Label &l) {
  TCollection_AsciiString e;
  TDF_Tool::Entry(l, e);
  return e.ToCString();
}

// sRGB + alpha (what the web shows), or empty when the label has none.
rust::Vec<float> rgba_of(const Quantity_ColorRGBA &c) {
  double r, g, b;
  c.GetRGB().Values(r, g, b, Quantity_TOC_sRGB);
  rust::Vec<float> v;
  v.push_back(static_cast<float>(r));
  v.push_back(static_cast<float>(g));
  v.push_back(static_cast<float>(b));
  v.push_back(c.Alpha());
  return v;
}

bool label_color(const Handle(XCAFDoc_ColorTool) & ct, const TDF_Label &l, Quantity_ColorRGBA &c) {
  return ct->GetColor(l, XCAFDoc_ColorSurf, c) || ct->GetColor(l, XCAFDoc_ColorGen, c);
}

rust::Vec<double> matrix_of(const TopLoc_Location &loc) {
  const gp_Trsf t = loc.Transformation();
  rust::Vec<double> m;
  for (int r = 1; r <= 3; ++r)
    for (int c = 1; c <= 4; ++c) m.push_back(t.Value(r, c));
  m.push_back(0);
  m.push_back(0);
  m.push_back(0);
  m.push_back(1);
  return m;
}

gp_Trsf trsf_of(rust::Slice<const double> m) {
  if (m.size() != 16) raise(kInvalid, "a placement needs 16 values (row-major 4x4)");
  for (double x : m)
    if (!std::isfinite(x)) raise(kInvalid, "placement has non-finite values");
  gp_Trsf t;
  // gp_Trsf rejects non-orthogonal parts; STEP placements are rigid.
  t.SetValues(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11]);
  return t;
}

uint32_t count_free(const TopoDS_Shape &s, TopAbs_ShapeEnum what, TopAbs_ShapeEnum avoid) {
  uint32_t n = 0;
  for (TopExp_Explorer ex(s, what, avoid); ex.More(); ex.Next()) ++n;
  return n;
}

// The healed shape plus a map from each original face to its successors.
struct Healed {
  TopoDS_Shape shape;
  Handle(ShapeBuild_ReShape) fix;
  std::unique_ptr<BRepBuilderAPI_Sewing> sewing;

  // Faces of the healed shape that `face` became (usually exactly one).
  std::vector<TopoDS_Shape> successors(const TopoDS_Shape &face) const {
    TopoDS_Shape f = fix.IsNull() ? face : fix->Value(face);
    std::vector<TopoDS_Shape> out;
    for (TopExp_Explorer ex(f, TopAbs_FACE); ex.More(); ex.Next()) {
      const TopoDS_Shape &g = ex.Current();
      if (sewing && sewing->IsModified(g)) {
        for (TopExp_Explorer e2(sewing->Modified(g), TopAbs_FACE); e2.More(); e2.Next())
          out.push_back(e2.Current());
      } else {
        out.push_back(g);
      }
    }
    return out;
  }
};

// ShapeFix, then sew loose faces and shells and close what closes into
// solids. Imported files often carry small gaps and orientation slips that
// would otherwise break booleans, fillets and mass properties downstream.
Healed heal(const TopoDS_Shape &s) {
  Healed h;
  Handle(ShapeFix_Shape) sf = new ShapeFix_Shape(s);
  sf->Perform();
  h.shape = sf->Shape();
  h.fix = sf->Context();
  if (count_free(h.shape, TopAbs_SHELL, TopAbs_SOLID) == 0 &&
      count_free(h.shape, TopAbs_FACE, TopAbs_SHELL) == 0)
    return h;
  // Loose shells and faces: sew them together and make solids of the closed ones.
  h.sewing = std::make_unique<BRepBuilderAPI_Sewing>(1e-3);
  BRep_Builder b;
  TopoDS_Compound out;
  b.MakeCompound(out);
  int loose = 0;
  for (TopExp_Explorer ex(h.shape, TopAbs_SOLID); ex.More(); ex.Next()) b.Add(out, ex.Current());
  for (TopExp_Explorer ex(h.shape, TopAbs_SHELL, TopAbs_SOLID); ex.More(); ex.Next(), ++loose)
    h.sewing->Add(ex.Current());
  for (TopExp_Explorer ex(h.shape, TopAbs_FACE, TopAbs_SHELL); ex.More(); ex.Next(), ++loose)
    h.sewing->Add(ex.Current());
  for (TopExp_Explorer ex(h.shape, TopAbs_EDGE, TopAbs_FACE); ex.More(); ex.Next())
    b.Add(out, ex.Current());
  h.sewing->Perform();
  TopoDS_Shape sewn = h.sewing->SewedShape();
  if (loose == 0 || sewn.IsNull()) return h;
  for (TopExp_Explorer ex(sewn, TopAbs_SHELL); ex.More(); ex.Next()) {
    TopoDS_Shell shell = TopoDS::Shell(ex.Current());
    if (BRep_Tool::IsClosed(shell)) {
      BRepBuilderAPI_MakeSolid ms(shell);
      if (ms.IsDone()) {
        TopoDS_Solid solid = ms.Solid();
        BRepLib::OrientClosedSolid(solid);
        b.Add(out, solid);
        continue;
      }
    }
    b.Add(out, shell);
  }
  for (TopExp_Explorer ex(sewn, TopAbs_FACE, TopAbs_SHELL); ex.More(); ex.Next())
    b.Add(out, ex.Current());
  h.shape = out;
  return h;
}

struct Walker {
  Handle(XCAFDoc_ShapeTool) st;
  Handle(XCAFDoc_ColorTool) ct;
  bool do_heal;
  XdeOut out;
  std::map<std::string, uint32_t> seen;

  // Face colours of a part: from sub-shape labels, mapped onto the healed shape.
  void part_colors(const TDF_Label &l, const TopoDS_Shape &orig, const Healed &h, XdeNodeOut &n) {
    auto faces = map_of(h.shape, TopAbs_FACE);
    std::map<int, rust::Vec<float>> by_face;
    std::map<std::string, int> votes;
    TDF_LabelSequence subs;
    XCAFDoc_ShapeTool::GetSubShapes(l, subs);
    for (int i = 1; i <= subs.Length(); ++i) {
      Quantity_ColorRGBA c;
      if (!label_color(ct, subs(i), c)) continue;
      TopoDS_Shape sub = XCAFDoc_ShapeTool::GetShape(subs(i));
      if (sub.IsNull()) continue;
      // A colour on a solid or shell sub-shape colours the part when the
      // part itself has none (common in exports from Fusion and SolidWorks).
      if (sub.ShapeType() <= TopAbs_SHELL && n.color.empty() && !sub.IsSame(orig))
        n.color = rgba_of(c);
      for (TopExp_Explorer ex(sub, TopAbs_FACE); ex.More(); ex.Next()) {
        if (sub.ShapeType() != TopAbs_FACE && sub.ShapeType() != TopAbs_SHELL) break;
        for (const auto &g : h.successors(ex.Current())) {
          int k = faces.FindIndex(g);
          if (k > 0) by_face[k - 1] = rgba_of(c);
        }
      }
    }
    for (auto &kv : by_face) {
      n.face_colors.push_back(static_cast<uint32_t>(kv.first));
      std::string key;
      for (float x : kv.second) {
        n.face_rgba.push_back(x);
        key += std::to_string(static_cast<int>(x * 255.0f + 0.5f)) + ",";
      }
      ++votes[key];
    }
    // No part colour but most faces share one: that is the part colour.
    if (n.color.empty() && !by_face.empty()) {
      std::string best;
      int bn = 0;
      for (auto &kv : votes)
        if (kv.second > bn) bn = kv.second, best = kv.first;
      if (bn * 2 > faces.Extent())
        for (auto &kv : by_face) {
          std::string key;
          for (float x : kv.second) key += std::to_string(static_cast<int>(x * 255.0f + 0.5f)) + ",";
          if (key == best) {
            n.color = kv.second;
            break;
          }
        }
    }
  }

  uint32_t node(const TDF_Label &l) {
    const std::string entry = label_entry(l);
    auto it = seen.find(entry);
    if (it != seen.end()) return it->second;
    const uint32_t idx = static_cast<uint32_t>(out.nodes.size());
    seen[entry] = idx;
    {
      XdeNodeOut n{};
      n.entry = rust::String(entry);
      n.name = rust::String(label_name(l));
      n.assembly = XCAFDoc_ShapeTool::IsAssembly(l);
      n.shape = null_shape();
      Quantity_ColorRGBA c;
      if (label_color(ct, l, c)) n.color = rgba_of(c);
      out.nodes.push_back(std::move(n));
    }
    if (XCAFDoc_ShapeTool::IsAssembly(l)) {
      TDF_LabelSequence comps;
      XCAFDoc_ShapeTool::GetComponents(l, comps, Standard_False);
      for (int i = 1; i <= comps.Length(); ++i) {
        TDF_Label ref;
        if (!XCAFDoc_ShapeTool::GetReferredShape(comps(i), ref)) continue;
        const uint32_t child = node(ref);
        XdeInstOut inst{};
        inst.parent = idx;
        inst.product = child;
        inst.name = rust::String(label_name(comps(i)));
        inst.matrix = matrix_of(XCAFDoc_ShapeTool::GetLocation(comps(i)));
        Quantity_ColorRGBA c;
        if (label_color(ct, comps(i), c)) inst.color = rgba_of(c);
        out.instances.push_back(std::move(inst));
      }
      return idx;
    }
    TopoDS_Shape s = XCAFDoc_ShapeTool::GetShape(l);
    if (s.IsNull()) return idx;
    // A part's own placement is part of its geometry here; instances carry
    // only the component locations.
    Healed h;
    if (do_heal) {
      try {
        h = heal(s);
      } catch (const Standard_Failure &e) {
        h = Healed{};
        h.shape = s;
        std::string w = "could not heal ";
        w += label_name(l).empty() ? entry : label_name(l);
        out.warnings.push_back(rust::String(w));
      }
    } else {
      h.shape = s;
    }
    XdeNodeOut &n = out.nodes[idx];
    n.shape = wrap(h.shape);
    n.healed = do_heal;
    n.solids = count_free(h.shape, TopAbs_SOLID, TopAbs_SHAPE);
    n.shells = count_free(h.shape, TopAbs_SHELL, TopAbs_SOLID);
    n.faces = count_free(h.shape, TopAbs_FACE, TopAbs_SHELL);
    part_colors(l, s, h, n);
    return idx;
  }
};

double unit_mm(const std::string &name) {
  std::string u;
  for (char c : name) u += static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
  if (u.find("MICRO") != std::string::npos || u == "UM") return 1e-3;
  if (u.find("MILLI") != std::string::npos || u == "MM") return 1.0;
  if (u.find("CENTI") != std::string::npos || u == "CM") return 10.0;
  if (u.find("KILO") != std::string::npos || u == "KM") return 1e6;
  if (u.find("INCH") != std::string::npos || u == "IN") return 25.4;
  if (u.find("FOOT") != std::string::npos || u == "FT") return 304.8;
  if (u.find("METRE") != std::string::npos || u.find("METER") != std::string::npos || u == "M")
    return 1000.0;
  return 0.0;
}

// IGES global-section unit flags (IGES 5.3 table 3).
const char *iges_unit(int flag) {
  switch (flag) {
  case 1: return "INCH";
  case 2: return "MM";
  case 4: return "FOOT";
  case 5: return "MILE";
  case 6: return "METRE";
  case 7: return "KM";
  case 8: return "MIL";
  case 9: return "MICRON";
  case 10: return "CM";
  case 11: return "MICROINCH";
  default: return "";
  }
}

} // namespace

XdeOut xde_read(rust::Str path, uint8_t format, bool heal_shapes) {
  std::lock_guard<std::mutex> lock(io_mutex());
  std::string p = to_std(path);
  // Shapes come out in millimetres whatever unit the file uses: OCCT scales
  // to xstep.cascade.unit, which we pin.
  Interface_Static::SetCVal("xstep.cascade.unit", "MM");
  XcafDoc x;
  std::string unit;
  if (format == 1) {
    IGESControl_Controller::Init();
    IGESCAFControl_Reader r;
    r.SetColorMode(Standard_True);
    r.SetNameMode(Standard_True);
    if (r.ReadFile(p.c_str()) != IFSelect_RetDone) raise(kIo, "not a readable IGES file");
    Handle(IGESData_IGESModel) model = Handle(IGESData_IGESModel)::DownCast(r.Model());
    if (!model.IsNull()) {
      const IGESData_GlobalSection &g = model->GlobalSection();
      unit = iges_unit(g.UnitFlag());
      if (unit.empty() && !g.UnitName().IsNull()) unit = g.UnitName()->ToCString();
    }
    if (!r.Transfer(x.doc)) raise(kFailed, "the IGES file could not be translated");
  } else {
    STEPCAFControl_Controller::Init();
    STEPCAFControl_Reader r;
    r.SetNameMode(Standard_True);
    r.SetColorMode(Standard_True);
    if (r.ReadFile(p.c_str()) != IFSelect_RetDone) raise(kIo, "not a readable STEP file");
    TColStd_SequenceOfAsciiString lengths, angles, solid_angles;
    r.ChangeReader().FileUnits(lengths, angles, solid_angles);
    if (lengths.Length() > 0) unit = lengths(1).ToCString();
    if (!r.Transfer(x.doc)) raise(kFailed, "the STEP file could not be translated");
  }
  Walker w;
  w.st = XCAFDoc_DocumentTool::ShapeTool(x.doc->Main());
  w.ct = XCAFDoc_DocumentTool::ColorTool(x.doc->Main());
  w.do_heal = heal_shapes;
  TDF_LabelSequence roots;
  w.st->GetFreeShapes(roots);
  for (int i = 1; i <= roots.Length(); ++i) {
    const uint32_t n = w.node(roots(i));
    XdeInstOut inst{};
    inst.parent = -1;
    inst.product = n;
    inst.name = rust::String(label_name(roots(i)));
    inst.matrix = matrix_of(TopLoc_Location());
    w.out.instances.push_back(std::move(inst));
  }
  w.out.unit = rust::String(unit);
  w.out.unit_mm = unit_mm(unit);
  return std::move(w.out);
}

void xde_write(const ShapeList &list, rust::Slice<const XdeWriteNode> nodes,
               rust::Slice<const XdeWriteInst> insts, uint8_t format, rust::Str unit,
               rust::Str path) {
  std::lock_guard<std::mutex> lock(io_mutex());
  if (nodes.empty()) raise(kInvalid, "nothing to export");
  XcafDoc x;
  Handle(XCAFDoc_ShapeTool) st = XCAFDoc_DocumentTool::ShapeTool(x.doc->Main());
  Handle(XCAFDoc_ColorTool) ct = XCAFDoc_DocumentTool::ColorTool(x.doc->Main());
  std::vector<TDF_Label> labels;
  // A part shape that carries a location (an imported body is a located copy
  // of its file's part) would be stored as a nameless reference to the
  // unlocated shape. Placed parts go in unlocated instead, and their
  // location moves into every placement of them.
  std::vector<TopLoc_Location> own(nodes.size());
  std::vector<bool> placed(nodes.size(), false);
  for (const auto &i : insts)
    if (i.product < placed.size()) placed[i.product] = true;
  for (size_t k = 0; k < nodes.size(); ++k) {
    const auto &n = nodes[k];
    TDF_Label l;
    if (n.assembly) {
      l = st->NewShape();
    } else {
      if (n.shape_index < 0 || static_cast<size_t>(n.shape_index) >= list.items.size())
        raise(kInvalid, "part without a shape");
      const TopoDS_Shape &s = list.items[n.shape_index];
      require(s, "exported shape");
      if (placed[k] && !s.Location().IsIdentity()) {
        own[k] = s.Location();
        l = st->AddShape(s.Located(TopLoc_Location()), Standard_False);
      } else {
        l = st->AddShape(s, Standard_False);
      }
    }
    std::string name(n.name.data(), n.name.size());
    if (!name.empty()) TDataStd_Name::Set(l, TCollection_ExtendedString(name.c_str(), Standard_True));
    if (n.color.size() >= 3) {
      Quantity_Color c(n.color[0], n.color[1], n.color[2], Quantity_TOC_sRGB);
      ct->SetColor(l, c, XCAFDoc_ColorSurf);
    }
    labels.push_back(l);
  }
  for (const auto &i : insts) {
    if (i.parent >= labels.size() || i.product >= labels.size())
      raise(kInvalid, "instance refers to a missing product");
    TDF_Label c = st->AddComponent(labels[i.parent], labels[i.product], TopLoc_Location(trsf_of(rust::Slice<const double>(i.matrix.data(), i.matrix.size()))) * own[i.product]);
    std::string name(i.name.data(), i.name.size());
    if (!c.IsNull() && !name.empty())
      TDataStd_Name::Set(c, TCollection_ExtendedString(name.c_str(), Standard_True));
  }
  st->UpdateAssemblies();
  std::string p = to_std(path);
  std::string u = to_std(unit);
  if (u.empty()) u = "MM";
  if (format == 1) {
    // IGES has no product structure worth keeping: write the placed shapes.
    IGESControl_Controller::Init();
    IGESControl_Writer w(u.c_str(), 1);
    TDF_LabelSequence roots;
    st->GetFreeShapes(roots);
    for (int i = 1; i <= roots.Length(); ++i)
      if (!w.AddShape(XCAFDoc_ShapeTool::GetShape(roots(i)))) raise(kFailed, "IGES transfer failed");
    w.ComputeModel();
    if (!w.Write(p.c_str())) raise(kIo, "could not write IGES file " + p);
  } else {
    STEPCAFControl_Controller::Init();
    Interface_Static::SetCVal("write.step.schema", "AP214IS");
    Interface_Static::SetCVal("write.step.unit", u.c_str());
    STEPCAFControl_Writer w;
    w.SetNameMode(Standard_True);
    w.SetColorMode(Standard_True);
    const bool ok = w.Transfer(x.doc, STEPControl_AsIs) && w.Write(p.c_str()) == IFSelect_RetDone;
    Interface_Static::SetCVal("write.step.unit", "MM");
    if (!ok) raise(kIo, "could not write STEP file " + p);
  }
}

// Freed blocks stay in each thread's malloc arena; after a large
// regeneration on a pool thread they would keep the process at its peak.
bool release_free_memory() {
#ifdef __GLIBC__
  return malloc_trim(0) != 0;
#else
  return false;
#endif
}

SharedShape shape_located(const TopoDS_Shape &s, rust::Slice<const double> m) {
  require(s, "shape");
  // Moved() shares the underlying geometry and triangulation, so placing a
  // hundred instances of one part costs a hundred locations, not copies.
  return wrap(s.Moved(TopLoc_Location(trsf_of(m))));
}

rust::Vec<uint8_t> brep_write_bin(const TopoDS_Shape &s) {
  require(s, "shape");
  std::ostringstream os(std::ios::out | std::ios::binary);
  BinTools::Write(s, os, Standard_True, Standard_True, BinTools_FormatVersion_CURRENT,
                  Message_ProgressRange());
  if (!os) raise(kIo, "binary BRep serialization failed");
  const std::string data = os.str();
  rust::Vec<uint8_t> out;
  out.reserve(data.size());
  for (char c : data) out.push_back(static_cast<uint8_t>(c));
  return out;
}

SharedShape brep_read_bin(rust::Slice<const uint8_t> data) {
  std::string buf(reinterpret_cast<const char *>(data.data()), data.size());
  std::istringstream is(buf, std::ios::in | std::ios::binary);
  TopoDS_Shape s;
  BinTools::Read(s, is, Message_ProgressRange());
  if (s.IsNull()) raise(kIo, "invalid binary BRep data");
  return wrap(s);
}

} // namespace gc_occt
