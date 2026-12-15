// STEP / IGES / native BRep exchange.
#include "internal.h"

#include <mutex>
#include <sstream>

#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <IFSelect_ReturnStatus.hxx>
#include <IGESControl_Controller.hxx>
#include <IGESControl_Reader.hxx>
#include <IGESControl_Writer.hxx>
#include <Interface_Static.hxx>
#include <STEPCAFControl_Controller.hxx>
#include <STEPCAFControl_Reader.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <STEPControl_StepModelType.hxx>
#include <TCollection_AsciiString.hxx>
#include <TCollection_ExtendedString.hxx>
#include <TDF_Label.hxx>
#include <TDF_LabelSequence.hxx>
#include <TDataStd_Name.hxx>
#include <TDocStd_Document.hxx>
#include <TopoDS_Compound.hxx>
#include <XCAFApp_Application.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>

namespace gc_occt {

namespace {
std::string to_std(rust::Str s) { return std::string(s.data(), s.size()); }

} // namespace

void step_write(const ShapeList &list, rust::Slice<const rust::String> names, rust::Str path) {
  std::lock_guard<std::mutex> lock(io_mutex());
  if (list.items.empty()) raise(kInvalid, "nothing to export");
  STEPCAFControl_Controller::Init();
  XcafDoc x;
  Handle(XCAFDoc_ShapeTool) st = XCAFDoc_DocumentTool::ShapeTool(x.doc->Main());
  for (size_t i = 0; i < list.items.size(); ++i) {
    require(list.items[i], "exported shape");
    TDF_Label l = st->AddShape(list.items[i], Standard_False);
    if (i < names.size() && !names[i].empty()) {
      std::string n(names[i].data(), names[i].size());
      TDataStd_Name::Set(l, TCollection_ExtendedString(n.c_str(), Standard_True));
    }
  }
  Interface_Static::SetCVal("write.step.schema", "AP214IS");
  Interface_Static::SetCVal("write.step.unit", "MM");
  STEPCAFControl_Writer w;
  w.SetNameMode(Standard_True);
  w.SetColorMode(Standard_True);
  if (!w.Transfer(x.doc, STEPControl_AsIs)) raise(kFailed, "STEP transfer failed");
  std::string p = to_std(path);
  if (w.Write(p.c_str()) != IFSelect_RetDone) raise(kIo, "could not write STEP file " + p);
}

rust::Vec<NamedShapeOut> step_read(rust::Str path) {
  std::lock_guard<std::mutex> lock(io_mutex());
  STEPCAFControl_Controller::Init();
  std::string p = to_std(path);
  STEPCAFControl_Reader r;
  r.SetNameMode(Standard_True);
  if (r.ReadFile(p.c_str()) != IFSelect_RetDone) raise(kIo, "could not read STEP file " + p);
  XcafDoc x;
  if (!r.Transfer(x.doc)) raise(kFailed, "STEP transfer failed");
  Handle(XCAFDoc_ShapeTool) st = XCAFDoc_DocumentTool::ShapeTool(x.doc->Main());
  TDF_LabelSequence labels;
  st->GetFreeShapes(labels);
  rust::Vec<NamedShapeOut> out;
  for (int i = 1; i <= labels.Length(); ++i) {
    TopoDS_Shape s = XCAFDoc_ShapeTool::GetShape(labels(i));
    if (s.IsNull()) continue;
    NamedShapeOut ns{};
    Handle(TDataStd_Name) name;
    if (labels(i).FindAttribute(TDataStd_Name::GetID(), name)) {
      // With no replacement character the conversion encodes UTF-8.
      TCollection_AsciiString utf8(name->Get());
      ns.name = rust::String(utf8.ToCString());
    }
    ns.shape = wrap(s);
    out.push_back(std::move(ns));
  }
  if (out.empty()) raise(kFailed, "STEP file contains no shapes");
  return out;
}

void iges_write(const ShapeList &list, rust::Str path) {
  std::lock_guard<std::mutex> lock(io_mutex());
  if (list.items.empty()) raise(kInvalid, "nothing to export");
  IGESControl_Controller::Init();
  IGESControl_Writer w("MM", 1); // 1 = B-rep mode (faces/shells), not trimmed surfaces
  for (const auto &s : list.items) {
    require(s, "exported shape");
    if (!w.AddShape(s)) raise(kFailed, "IGES transfer failed");
  }
  w.ComputeModel();
  std::string p = to_std(path);
  if (!w.Write(p.c_str())) raise(kIo, "could not write IGES file " + p);
}

SharedShape iges_read(rust::Str path) {
  std::lock_guard<std::mutex> lock(io_mutex());
  IGESControl_Controller::Init();
  std::string p = to_std(path);
  IGESControl_Reader r;
  if (r.ReadFile(p.c_str()) != IFSelect_RetDone) raise(kIo, "could not read IGES file " + p);
  r.TransferRoots();
  TopoDS_Shape s = r.OneShape();
  if (s.IsNull()) raise(kFailed, "IGES file contains no shapes");
  return wrap(s);
}

rust::Vec<uint8_t> brep_write(const TopoDS_Shape &s) {
  require(s, "shape");
  std::ostringstream os;
  BRepTools::Write(s, os);
  if (!os) raise(kIo, "BRep serialization failed");
  const std::string data = os.str();
  rust::Vec<uint8_t> out;
  out.reserve(data.size());
  for (char c : data) out.push_back(static_cast<uint8_t>(c));
  return out;
}

SharedShape brep_read(rust::Slice<const uint8_t> data) {
  std::string buf(reinterpret_cast<const char *>(data.data()), data.size());
  std::istringstream is(buf);
  BRep_Builder b;
  TopoDS_Shape s;
  BRepTools::Read(s, is, b);
  if (s.IsNull()) raise(kIo, "invalid BRep data");
  return wrap(s);
}

} // namespace gc_occt
