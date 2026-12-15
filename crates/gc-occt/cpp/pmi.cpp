// R7-F: semantic PMI (3D dimensions, geometric tolerances, datums) in STEP
// AP242 through XDE's GD&T table (XCAFDoc_DimTolTool), and the reverse: the
// PMI a STEP file carries, with where its targets are, so an export can be
// checked by reading it back.
#include "internal.h"

#include <cmath>
#include <map>

#include <BRepGProp.hxx>
#include <BRep_Tool.hxx>
#include <GProp_GProps.hxx>
#include <IFSelect_ReturnStatus.hxx>
#include <Interface_InterfaceModel.hxx>
#include <StepBasic_ConversionBasedUnitAndPlaneAngleUnit.hxx>
#include <StepBasic_MeasureWithUnit.hxx>
#include <XSControl_Reader.hxx>
#include <Interface_Static.hxx>
#include <STEPCAFControl_Controller.hxx>
#include <STEPCAFControl_Reader.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <TCollection_ExtendedString.hxx>
#include <TCollection_HAsciiString.hxx>
#include <TDF_Label.hxx>
#include <TDF_LabelSequence.hxx>
#include <TDataStd_Name.hxx>
#include <TopoDS.hxx>
#include <XCAFDimTolObjects_DatumObject.hxx>
#include <XCAFDimTolObjects_DimensionObject.hxx>
#include <XCAFDimTolObjects_GeomToleranceObject.hxx>
#include <XCAFDoc_Datum.hxx>
#include <XCAFDoc_DimTolTool.hxx>
#include <XCAFDoc_Dimension.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_GeomTolerance.hxx>
#include <XCAFDoc_ShapeTool.hxx>

namespace gc_occt {

namespace {

// Our tolerance codes follow gc-drawing's GdtSymbol order.
const XCAFDimTolObjects_GeomToleranceType kTolTypes[] = {
    XCAFDimTolObjects_GeomToleranceType_Straightness,
    XCAFDimTolObjects_GeomToleranceType_Flatness,
    XCAFDimTolObjects_GeomToleranceType_CircularityOrRoundness,
    XCAFDimTolObjects_GeomToleranceType_Cylindricity,
    XCAFDimTolObjects_GeomToleranceType_ProfileOfLine,
    XCAFDimTolObjects_GeomToleranceType_ProfileOfSurface,
    XCAFDimTolObjects_GeomToleranceType_Angularity,
    XCAFDimTolObjects_GeomToleranceType_Perpendicularity,
    XCAFDimTolObjects_GeomToleranceType_Parallelism,
    XCAFDimTolObjects_GeomToleranceType_Position,
    XCAFDimTolObjects_GeomToleranceType_Concentricity,
    XCAFDimTolObjects_GeomToleranceType_Symmetry,
    XCAFDimTolObjects_GeomToleranceType_CircularRunout,
    XCAFDimTolObjects_GeomToleranceType_TotalRunout,
};

const char *tol_name(XCAFDimTolObjects_GeomToleranceType t) {
  switch (t) {
    case XCAFDimTolObjects_GeomToleranceType_Straightness: return "straightness";
    case XCAFDimTolObjects_GeomToleranceType_Flatness: return "flatness";
    case XCAFDimTolObjects_GeomToleranceType_CircularityOrRoundness: return "circularity";
    case XCAFDimTolObjects_GeomToleranceType_Cylindricity: return "cylindricity";
    case XCAFDimTolObjects_GeomToleranceType_ProfileOfLine: return "profile_line";
    case XCAFDimTolObjects_GeomToleranceType_ProfileOfSurface: return "profile_surface";
    case XCAFDimTolObjects_GeomToleranceType_Angularity: return "angularity";
    case XCAFDimTolObjects_GeomToleranceType_Perpendicularity: return "perpendicularity";
    case XCAFDimTolObjects_GeomToleranceType_Parallelism: return "parallelism";
    case XCAFDimTolObjects_GeomToleranceType_Position: return "position";
    case XCAFDimTolObjects_GeomToleranceType_Concentricity: return "concentricity";
    case XCAFDimTolObjects_GeomToleranceType_Coaxiality: return "coaxiality";
    case XCAFDimTolObjects_GeomToleranceType_Symmetry: return "symmetry";
    case XCAFDimTolObjects_GeomToleranceType_CircularRunout: return "circular_runout";
    case XCAFDimTolObjects_GeomToleranceType_TotalRunout: return "total_runout";
    default: return "none";
  }
}

// Dimension codes: 0 linear distance, 1 diameter, 2 radius, 3 angle, 4 length of an edge.
bool is_angular(XCAFDimTolObjects_DimensionType t) {
  return t == XCAFDimTolObjects_DimensionType_Location_Angular ||
         t == XCAFDimTolObjects_DimensionType_Size_Angular;
}

constexpr double kRadPerDeg = M_PI / 180.0;

// How many degrees one unit of an angular tolerance in this file is. OCCT's
// reader hands an angular dimension's value back in degrees whatever the
// file's unit, but its ± deviations as they are written: in degrees in files
// with a conversion-based DEGREE unit (NIST's, most CAD systems'), in radians
// in files that only declare SI radians (OCCT's own writer).
double angle_tol_degrees_per_unit(const STEPCAFControl_Reader &r) {
  Handle(Interface_InterfaceModel) m = r.Reader().Model();
  if (m.IsNull()) return 1.0 / kRadPerDeg;
  for (int i = 1; i <= m->NbEntities(); ++i) {
    Handle(StepBasic_ConversionBasedUnitAndPlaneAngleUnit) u =
        Handle(StepBasic_ConversionBasedUnitAndPlaneAngleUnit)::DownCast(m->Value(i));
    if (u.IsNull() || u->ConversionFactor().IsNull()) continue;
    const double rad = u->ConversionFactor()->ValueComponent();
    // Files write π/180 to 15 digits: a degree is exactly one degree.
    if (rad > 0) return std::fabs(rad / kRadPerDeg - 1.0) < 1e-9 ? 1.0 : rad / kRadPerDeg;
  }
  return 1.0 / kRadPerDeg;
}

XCAFDimTolObjects_DimensionType dim_type(uint8_t code, bool two_targets) {
  switch (code) {
    case 0: return two_targets ? XCAFDimTolObjects_DimensionType_Location_LinearDistance
                               : XCAFDimTolObjects_DimensionType_Size_Thickness;
    case 1: return XCAFDimTolObjects_DimensionType_Size_Diameter;
    case 2: return XCAFDimTolObjects_DimensionType_Size_Radius;
    case 3: return two_targets ? XCAFDimTolObjects_DimensionType_Location_Angular
                               : XCAFDimTolObjects_DimensionType_Size_Angular;
    case 4: return XCAFDimTolObjects_DimensionType_Size_CurveLength;
    default: raise(kInvalid, "unknown dimension type code " + std::to_string(code));
  }
}

const char *dim_name(XCAFDimTolObjects_DimensionType t) {
  switch (t) {
    case XCAFDimTolObjects_DimensionType_Location_LinearDistance:
    case XCAFDimTolObjects_DimensionType_Location_LinearDistance_FromCenterToOuter:
    case XCAFDimTolObjects_DimensionType_Location_LinearDistance_FromCenterToInner:
    case XCAFDimTolObjects_DimensionType_Location_LinearDistance_FromOuterToCenter:
    case XCAFDimTolObjects_DimensionType_Location_LinearDistance_FromOuterToOuter:
    case XCAFDimTolObjects_DimensionType_Location_LinearDistance_FromOuterToInner:
    case XCAFDimTolObjects_DimensionType_Location_LinearDistance_FromInnerToCenter:
    case XCAFDimTolObjects_DimensionType_Location_LinearDistance_FromInnerToOuter:
    case XCAFDimTolObjects_DimensionType_Location_LinearDistance_FromInnerToInner:
    case XCAFDimTolObjects_DimensionType_Size_Thickness: return "linear";
    case XCAFDimTolObjects_DimensionType_Size_Diameter:
    case XCAFDimTolObjects_DimensionType_Size_SphericalDiameter: return "diameter";
    case XCAFDimTolObjects_DimensionType_Size_Radius:
    case XCAFDimTolObjects_DimensionType_Size_SphericalRadius: return "radius";
    case XCAFDimTolObjects_DimensionType_Location_Angular:
    case XCAFDimTolObjects_DimensionType_Size_Angular: return "angle";
    case XCAFDimTolObjects_DimensionType_Size_CurveLength: return "length";
    default: return "other";
  }
}


std::string str_of(const Handle(TCollection_HAsciiString) &h) {
  return h.IsNull() ? std::string() : std::string(h->ToCString());
}

// Centre of a face (area) or an edge (length), for matching read-back targets.
gp_Pnt centre_of(const TopoDS_Shape &s) {
  GProp_GProps g;
  if (s.ShapeType() == TopAbs_FACE) {
    BRepGProp::SurfaceProperties(s, g);
  } else if (s.ShapeType() == TopAbs_EDGE) {
    BRepGProp::LinearProperties(s, g);
  } else if (s.ShapeType() == TopAbs_VERTEX) {
    return BRep_Tool::Pnt(TopoDS::Vertex(s));
  } else {
    BRepGProp::VolumeProperties(s, g);
  }
  return g.Mass() > 0 ? g.CentreOfMass() : gp_Pnt();
}

}  // namespace

rust::Vec<rust::String> pmi_step_write(const ShapeList &list, rust::Slice<const rust::String> names,
                                       rust::Slice<const PmiWriteItem> items, rust::Str path) {
  std::lock_guard<std::mutex> lock(io_mutex());
  if (list.items.empty()) raise(kInvalid, "nothing to export");
  rust::Vec<rust::String> warnings;
  XcafDoc x;
  Handle(XCAFDoc_ShapeTool) st = XCAFDoc_DocumentTool::ShapeTool(x.doc->Main());
  Handle(XCAFDoc_DimTolTool) dt = XCAFDoc_DocumentTool::DimTolTool(x.doc->Main());
  std::vector<TDF_Label> parts;
  std::vector<TopTools_IndexedMapOfShape> fmaps, emaps;
  for (size_t i = 0; i < list.items.size(); ++i) {
    const TopoDS_Shape &s = list.items[i];
    require(s, "exported shape");
    TDF_Label l = st->AddShape(s, Standard_False);
    if (i < names.size() && !names[i].empty())
      TDataStd_Name::Set(l, TCollection_ExtendedString(std::string(names[i]).c_str(), Standard_True));
    parts.push_back(l);
    fmaps.push_back(map_of(s, TopAbs_FACE));
    emaps.push_back(map_of(s, TopAbs_EDGE));
  }
  auto targets = [&](const PmiWriteItem &it, const rust::Vec<uint32_t> &faces,
                     const rust::Vec<uint32_t> &edges) {
    TDF_LabelSequence seq;
    if (it.body >= parts.size()) raise(kInvalid, "PMI refers to a missing part");
    for (uint32_t f : faces) {
      TDF_Label l;
      const TopoDS_Shape &sub = nth(fmaps[it.body], f, "face");
      if (!st->FindSubShape(parts[it.body], sub, l)) st->AddSubShape(parts[it.body], sub, l);
      if (!l.IsNull()) seq.Append(l);
    }
    for (uint32_t e : edges) {
      TDF_Label l;
      const TopoDS_Shape &sub = nth(emaps[it.body], e, "edge");
      if (!st->FindSubShape(parts[it.body], sub, l)) st->AddSubShape(parts[it.body], sub, l);
      if (!l.IsNull()) seq.Append(l);
    }
    return seq;
  };
  // Datum features by letter: their targets, so every frame that names a
  // letter points at the same faces.
  std::map<std::string, TDF_LabelSequence> datum_targets;
  std::map<std::string, bool> datum_used;
  for (const auto &it : items)
    if (it.kind == 2) {
      std::string letter(it.name);
      if (letter.empty()) raise(kInvalid, "a datum needs a letter");
      datum_targets[letter] = targets(it, it.faces, it.edges);
      datum_used[letter] = false;
    }
  for (const auto &it : items) {
    const std::string label(it.name);
    if (it.kind == 0) {
      TDF_LabelSequence first = targets(it, it.faces, it.edges);
      TDF_LabelSequence second = targets(it, it.faces2, it.edges2);
      if (first.IsEmpty()) {
        warnings.push_back("dimension " + label + " has no target and was skipped");
        continue;
      }
      Handle(XCAFDimTolObjects_DimensionObject) obj = new XCAFDimTolObjects_DimensionObject();
      const XCAFDimTolObjects_DimensionType type = dim_type(it.subtype, !second.IsEmpty());
      obj->SetType(type);
      // Angles come in degrees, but OCCT writes them as they are against the
      // one plane-angle unit it declares, SI radians: 60 went out as 60 rad.
      const double scale = is_angular(type) ? kRadPerDeg : 1.0;
      obj->SetValue(it.value * scale);
      if (it.has_tol) {
        obj->SetUpperTolValue(it.upper * scale);
        // XDE holds the lower deviation as a magnitude; the writer negates
        // it into STEP's signed lower bound.
        obj->SetLowerTolValue(-it.lower * scale);
      }
      if (it.has_text) obj->SetPointTextAttach(pnt(it.text));
      if (!label.empty()) obj->SetSemanticName(new TCollection_HAsciiString(label.c_str()));
      // R8-A: OCCT 7.6 writes no XDE notes; a dimension's description is
      // what carries a hole callout or thread note through STEP.
      if (!label.empty())
        obj->AddDescription(new TCollection_HAsciiString(label.c_str()), new TCollection_HAsciiString("note"));
      TDF_Label dl = dt->AddDimension();
      if (second.IsEmpty()) {
        TDF_LabelSequence none;
        dt->SetDimension(first, none, dl);
      } else {
        dt->SetDimension(first, second, dl);
      }
      XCAFDoc_Dimension::Set(dl)->SetObject(obj);
    } else if (it.kind == 1) {
      TDF_LabelSequence first = targets(it, it.faces, it.edges);
      if (first.IsEmpty()) {
        warnings.push_back("tolerance " + label + " has no target and was skipped");
        continue;
      }
      if (it.subtype >= sizeof(kTolTypes) / sizeof(kTolTypes[0]))
        raise(kInvalid, "unknown tolerance type code " + std::to_string(it.subtype));
      Handle(XCAFDimTolObjects_GeomToleranceObject) obj = new XCAFDimTolObjects_GeomToleranceObject();
      obj->SetType(kTolTypes[it.subtype]);
      obj->SetValue(it.value);
      if (it.zone_diameter) obj->SetTypeOfValue(XCAFDimTolObjects_GeomToleranceTypeValue_Diameter);
      if (it.material == 1) obj->SetMaterialRequirementModifier(XCAFDimTolObjects_GeomToleranceMatReqModif_M);
      if (it.material == 2) obj->SetMaterialRequirementModifier(XCAFDimTolObjects_GeomToleranceMatReqModif_L);
      if (!label.empty()) obj->SetSemanticName(new TCollection_HAsciiString(label.c_str()));
      TDF_Label gl = dt->AddGeomTolerance();
      dt->SetGeomTolerance(first, gl);
      XCAFDoc_GeomTolerance::Set(gl)->SetObject(obj);
      int position = 0;
      for (const auto &d : it.datums) {
        const std::string letter(d);
        ++position;
        auto found = datum_targets.find(letter);
        if (found == datum_targets.end()) {
          warnings.push_back("tolerance " + label + " names datum " + letter +
                             ", which no datum feature defines; the reference was left out");
          continue;
        }
        datum_used[letter] = true;
        // One datum label per frame position (primary, secondary, tertiary).
        Handle(XCAFDimTolObjects_DatumObject) dobj = new XCAFDimTolObjects_DatumObject();
        dobj->SetName(new TCollection_HAsciiString(letter.c_str()));
        dobj->SetPosition(position);
        TDF_Label dl = dt->AddDatum();
        dt->SetDatum(found->second, dl);
        XCAFDoc_Datum::Set(dl)->SetObject(dobj);
        dt->SetDatumToGeomTol(dl, gl);
      }
    }
  }
  // Datum features no frame refers to still go out, on their own.
  for (const auto &kv : datum_used) {
    if (kv.second) continue;
    Handle(XCAFDimTolObjects_DatumObject) dobj = new XCAFDimTolObjects_DatumObject();
    dobj->SetName(new TCollection_HAsciiString(kv.first.c_str()));
    TDF_Label dl = dt->AddDatum();
    dt->SetDatum(datum_targets[kv.first], dl);
    XCAFDoc_Datum::Set(dl)->SetObject(dobj);
  }
  const std::string p(path.data(), path.size());
  STEPCAFControl_Controller::Init();
  Interface_Static::SetCVal("write.step.schema", "AP242DIS");
  Interface_Static::SetCVal("write.step.unit", "MM");
  STEPCAFControl_Writer w;
  w.SetNameMode(Standard_True);
  w.SetColorMode(Standard_True);
  w.SetDimTolMode(Standard_True);
  const bool ok = w.Transfer(x.doc, STEPControl_AsIs) && w.Write(p.c_str()) == IFSelect_RetDone;
  Interface_Static::SetCVal("write.step.schema", "AP214IS");
  if (!ok) raise(kIo, "could not write STEP file " + p);
  return warnings;
}

rust::Vec<PmiReadItem> pmi_step_read(rust::Str path) {
  std::lock_guard<std::mutex> lock(io_mutex());
  const std::string p(path.data(), path.size());
  XcafDoc x;
  STEPCAFControl_Controller::Init();
  Interface_Static::SetCVal("xstep.cascade.unit", "MM");
  STEPCAFControl_Reader r;
  r.SetNameMode(Standard_True);
  r.SetGDTMode(Standard_True);
  if (r.ReadFile(p.c_str()) != IFSelect_RetDone) raise(kIo, "not a readable STEP file");
  if (!r.Transfer(x.doc)) raise(kFailed, "the STEP file could not be translated");
  Handle(XCAFDoc_DimTolTool) dt = XCAFDoc_DocumentTool::DimTolTool(x.doc->Main());
  Handle(XCAFDoc_ShapeTool) st = XCAFDoc_DocumentTool::ShapeTool(x.doc->Main());
  const double angle_tol_deg = angle_tol_degrees_per_unit(r);
  rust::Vec<PmiReadItem> out;
  auto fill_targets = [&](const TDF_Label &l, PmiReadItem &it) {
    TDF_LabelSequence a, b;
    dt->GetRefShapeLabel(l, a, b);
    for (int i = 1; i <= a.Length(); ++i) {
      const TopoDS_Shape s = XCAFDoc_ShapeTool::GetShape(a(i));
      if (s.IsNull()) continue;
      gp_Pnt c = centre_of(s);
      it.first.push_back(c.X());
      it.first.push_back(c.Y());
      it.first.push_back(c.Z());
      it.first_kinds.push_back(static_cast<uint8_t>(s.ShapeType()));
    }
    for (int i = 1; i <= b.Length(); ++i) {
      const TopoDS_Shape s = XCAFDoc_ShapeTool::GetShape(b(i));
      if (s.IsNull()) continue;
      gp_Pnt c = centre_of(s);
      it.second.push_back(c.X());
      it.second.push_back(c.Y());
      it.second.push_back(c.Z());
      it.second_kinds.push_back(static_cast<uint8_t>(s.ShapeType()));
    }
  };
  auto blank = [](uint8_t kind) {
    PmiReadItem it{};
    it.kind = kind;
    it.value = 0;
    it.upper = 0;
    it.lower = 0;
    it.has_tol = false;
    it.zone_diameter = false;
    it.material = 0;
    return it;
  };
  TDF_LabelSequence dims;
  dt->GetDimensionLabels(dims);
  for (int i = 1; i <= dims.Length(); ++i) {
    Handle(XCAFDoc_Dimension) a;
    if (!dims(i).FindAttribute(XCAFDoc_Dimension::GetID(), a)) continue;
    Handle(XCAFDimTolObjects_DimensionObject) o = a->GetObject();
    if (o.IsNull()) continue;
    PmiReadItem it = blank(0);
    it.type_name = dim_name(o->GetType());
    it.value = o->GetValue();
    if (o->IsDimWithPlusMinusTolerance()) {
      it.has_tol = true;
      it.upper = o->GetUpperTolValue();
      it.lower = -o->GetLowerTolValue();  // a magnitude in XDE (see pmi_step_write)
      if (is_angular(o->GetType())) {
        it.upper *= angle_tol_deg;
        it.lower *= angle_tol_deg;
      }
    }
    it.name = str_of(o->GetSemanticName());
    // R8-A: a description (the note) names the item better than its type.
    if (o->HasDescriptions()) it.name = str_of(o->GetDescription(0));
    fill_targets(dims(i), it);
    out.push_back(std::move(it));
  }
  TDF_LabelSequence tols;
  dt->GetGeomToleranceLabels(tols);
  for (int i = 1; i <= tols.Length(); ++i) {
    Handle(XCAFDoc_GeomTolerance) a;
    if (!tols(i).FindAttribute(XCAFDoc_GeomTolerance::GetID(), a)) continue;
    Handle(XCAFDimTolObjects_GeomToleranceObject) o = a->GetObject();
    if (o.IsNull()) continue;
    PmiReadItem it = blank(1);
    it.type_name = tol_name(o->GetType());
    it.value = o->GetValue();
    it.zone_diameter = o->GetTypeOfValue() == XCAFDimTolObjects_GeomToleranceTypeValue_Diameter;
    const auto m = o->GetMaterialRequirementModifier();
    it.material = m == XCAFDimTolObjects_GeomToleranceMatReqModif_M ? 1
                  : m == XCAFDimTolObjects_GeomToleranceMatReqModif_L ? 2 : 0;
    it.name = str_of(o->GetSemanticName());
    TDF_LabelSequence ds;
    dt->GetDatumWithObjectOfTolerLabels(tols(i), ds);
    std::vector<std::pair<int, std::string>> letters;
    for (int k = 1; k <= ds.Length(); ++k) {
      Handle(XCAFDoc_Datum) da;
      if (!ds(k).FindAttribute(XCAFDoc_Datum::GetID(), da)) continue;
      Handle(XCAFDimTolObjects_DatumObject) d = da->GetObject();
      if (d.IsNull()) continue;
      letters.emplace_back(d->GetPosition(), str_of(d->GetName()));
    }
    std::stable_sort(letters.begin(), letters.end(),
                     [](const auto &x, const auto &y) { return x.first < y.first; });
    for (const auto &lv : letters) it.datums.push_back(lv.second);
    fill_targets(tols(i), it);
    out.push_back(std::move(it));
  }
  TDF_LabelSequence datums;
  dt->GetDatumLabels(datums);
  for (int i = 1; i <= datums.Length(); ++i) {
    Handle(XCAFDoc_Datum) a;
    if (!datums(i).FindAttribute(XCAFDoc_Datum::GetID(), a)) continue;
    PmiReadItem it = blank(2);
    it.type_name = "datum";
    Handle(XCAFDimTolObjects_DatumObject) o = a->GetObject();
    it.name = o.IsNull() ? str_of(a->GetName()) : str_of(o->GetName());
    fill_targets(datums(i), it);
    out.push_back(std::move(it));
  }
  (void)st;
  return out;
}

}  // namespace gc_occt
