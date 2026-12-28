// Helpers shared by the shim's translation units (not part of the bridge).
#pragma once

#include "gc-occt/cpp/gc_occt.h"
#include "gc-occt/src/ffi.rs.h"

#include <algorithm>
#include <cmath>
#include <mutex>
#include <stdexcept>
#include <string>

#include <TDocStd_Document.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <XCAFApp_Application.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <gp_Ax2.hxx>
#include <gp_Ax3.hxx>
#include <gp_Dir.hxx>
#include <gp_Pnt.hxx>
#include <gp_Vec.hxx>

#ifdef _MSC_VER
#undef near
#undef far
#endif

namespace gc_occt {

// Error kinds understood by the Rust side (src/error.rs).
constexpr const char *kFailed = "failed";
constexpr const char *kInvalid = "invalid";
constexpr const char *kUnsupported = "unsupported";
constexpr const char *kIo = "io";

[[noreturn]] inline void raise(const char *kind, const std::string &msg) {
  throw std::runtime_error(std::string(kind) + "\x1f" + msg);
}

// The data-exchange layer keeps global state (Interface_Static parameters,
// the XCAF application, controller registration): every STEP/IGES call holds
// this lock.
inline std::mutex &io_mutex() {
  static std::mutex m;
  return m;
}

// OCCT's fillet and chamfer builder (ChFi3d) is not reentrant across threads.
// Shared between ops.cpp and platform_features.cpp.
inline std::mutex &blend_mutex() {
  static std::mutex m;
  return m;
}

// Creates an XCAF document and closes it when done.
struct XcafDoc {
  Handle(XCAFApp_Application) app = XCAFApp_Application::GetApplication();
  Handle(TDocStd_Document) doc;
  XcafDoc() { app->NewDocument("MDTV-XCAF", doc); }
  ~XcafDoc() {
    try {
      if (!doc.IsNull() && app->CanClose(doc) == CDM_CCS_OK) app->Close(doc);
    } catch (...) {
    }
  }
  XcafDoc(const XcafDoc &) = delete;
  XcafDoc &operator=(const XcafDoc &) = delete;
};

inline SharedShape wrap(const TopoDS_Shape &s) { return std::make_shared<TopoDS_Shape>(s); }

inline gp_Pnt pnt(const P3 &p) { return gp_Pnt(p.x, p.y, p.z); }
inline gp_Vec vec(const P3 &p) { return gp_Vec(p.x, p.y, p.z); }
inline P3 p3(const gp_XYZ &p) { return P3{p.X(), p.Y(), p.Z()}; }
inline P3 p3(const gp_Pnt &p) { return p3(p.XYZ()); }
inline P3 p3(const gp_Dir &d) { return p3(d.XYZ()); }

inline gp_Dir dir(const P3 &p, const char *what) {
  double n = std::sqrt(p.x * p.x + p.y * p.y + p.z * p.z);
  if (!(n > 1e-12)) raise(kInvalid, std::string(what) + " must be a non-zero vector");
  return gp_Dir(p.x / n, p.y / n, p.z / n);
}

// Frame from (origin, dir, xdir); xdir is projected to be orthogonal to dir and
// replaced by an arbitrary perpendicular when it is zero or parallel.
inline gp_Ax2 ax2(const Ax3 &f) {
  gp_Dir n = dir(f.dir, "frame direction");
  gp_Vec x = vec(f.xdir);
  gp_Vec nv(n);
  x -= nv * x.Dot(nv);
  if (x.Magnitude() < 1e-9) return gp_Ax2(pnt(f.origin), n);
  return gp_Ax2(pnt(f.origin), n, gp_Dir(x));
}

inline TopAbs_ShapeEnum kind_enum(uint8_t k) {
  if (k > TopAbs_SHAPE) raise(kInvalid, "bad shape kind");
  return static_cast<TopAbs_ShapeEnum>(k);
}

inline TopTools_IndexedMapOfShape map_of(const TopoDS_Shape &s, TopAbs_ShapeEnum t) {
  TopTools_IndexedMapOfShape m;
  if (!s.IsNull()) TopExp::MapShapes(s, t, m);
  return m;
}

inline const TopoDS_Shape &nth(const TopTools_IndexedMapOfShape &m, uint32_t index,
                               const char *what) {
  if (index >= static_cast<uint32_t>(m.Extent()))
    raise(kInvalid, std::string(what) + " index " + std::to_string(index) + " out of range (" +
                        std::to_string(m.Extent()) + ")");
  return m(static_cast<int>(index) + 1);
}

inline void require(const TopoDS_Shape &s, const char *what) {
  if (s.IsNull()) raise(kInvalid, std::string(what) + " is a null shape");
}

} // namespace gc_occt
