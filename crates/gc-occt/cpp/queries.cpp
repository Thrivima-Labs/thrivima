// Exact B-Rep geometric queries: batch raycasting, planar cross-section area,
// boundary normals / crease detection, and exact solid interference & clearance.
#include "internal.h"

#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepGProp.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <IntCurvesFace_ShapeIntersector.hxx>
#include <Precision.hxx>
#include <ShapeAnalysis_Surface.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Vertex.hxx>
#include <gp_Lin.hxx>
#include <gp_Pln.hxx>

#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

namespace gc_occt {

namespace {

// Cosine of 0.5 degrees: two unit normals closer than this are treated as the
// same smooth normal (e.g. cylindrical seams or tangent faces).
constexpr double kSmoothNormalCos = 0.9999619230641713;

P3 face_outward_normal(const TopoDS_Face &face, double u, double v, bool &ok) {
  ok = false;
  BRepAdaptor_Surface surf(face, Standard_False);
  BRepLProp_SLProps props(surf, u, v, 1, 1e-9);
  if (!props.IsNormalDefined()) return P3{0.0, 0.0, 0.0};
  gp_Dir n = props.Normal();
  if (face.Orientation() == TopAbs_REVERSED) n.Reverse();
  ok = true;
  return p3(n);
}

} // namespace

// ------------------------------------------------------------------ raycast

rust::Vec<RayHitOut> query_raycast(const TopoDS_Shape &s, rust::Slice<const P3> origins,
                                   rust::Slice<const P3> dirs) {
  require(s, "shape");
  if (origins.size() != dirs.size()) {
    raise(kInvalid, "raycast origins and directions must have the same length");
  }
  rust::Vec<RayHitOut> out;
  if (origins.empty()) return out;

  auto faces = map_of(s, TopAbs_FACE);
  if (faces.Extent() == 0) return out;

  IntCurvesFace_ShapeIntersector isec;
  isec.Load(s, 1e-7);

  for (size_t i = 0; i < origins.size(); ++i) {
    gp_Dir d = dir(dirs[i], "ray direction");
    gp_Lin line(pnt(origins[i]), d);
    isec.Perform(line, -1e-9, Precision::Infinite());
    if (!isec.IsDone() || isec.NbPnt() == 0) continue;

    std::vector<RayHitOut> hits;
    hits.reserve(static_cast<size_t>(isec.NbPnt()));
    for (int k = 1; k <= isec.NbPnt(); ++k) {
      double w = isec.WParameter(k);
      if (!std::isfinite(w) || w < -1e-9) continue;
      if (w < 0.0) w = 0.0;

      const TopoDS_Face &hit_face = isec.Face(k);
      int fi = faces.FindIndex(hit_face);
      if (fi <= 0) continue;
      // Use the face from `faces` so its orientation matches `s`.
      const TopoDS_Face face = TopoDS::Face(faces(fi));

      const double u = isec.UParameter(k);
      const double v = isec.VParameter(k);
      bool n_ok = false;
      P3 nrm = face_outward_normal(face, u, v, n_ok);

      hits.push_back(RayHitOut{
          static_cast<uint32_t>(i),
          p3(isec.Pnt(k)),
          w,
          static_cast<uint32_t>(fi - 1),
          nrm,
          u,
          v,
      });
    }

    std::sort(hits.begin(), hits.end(), [](const RayHitOut &a, const RayHitOut &b) {
      if (a.t != b.t) return a.t < b.t;
      return a.face_index < b.face_index;
    });

    // Deduplicate identical hits on the same face (e.g. grazing seam).
    for (size_t j = 0; j < hits.size(); ++j) {
      if (j > 0 && hits[j].face_index == hits[j - 1].face_index &&
          std::abs(hits[j].t - hits[j - 1].t) < 1e-7) {
        continue;
      }
      out.push_back(hits[j]);
    }
  }
  return out;
}

// ------------------------------------------------------------------ section area

double query_section_area(const TopoDS_Shape &s, const P3 &origin, const P3 &normal) {
  require(s, "shape");
  gp_Dir n = dir(normal, "section plane normal");
  gp_Pnt o = pnt(origin);

  Bnd_Box box;
  BRepBndLib::Add(s, box);
  if (box.IsVoid()) return 0.0;

  double xmin = 0, ymin = 0, zmin = 0, xmax = 0, ymax = 0, zmax = 0;
  box.Get(xmin, ymin, zmin, xmax, ymax, zmax);

  gp_Ax3 ax(o, n);
  gp_Vec vx(ax.XDirection());
  gp_Vec vy(ax.YDirection());
  gp_Vec vn(n);

  double dmin = std::numeric_limits<double>::infinity();
  double dmax = -std::numeric_limits<double>::infinity();
  double umin = std::numeric_limits<double>::infinity();
  double umax = -std::numeric_limits<double>::infinity();
  double vmin = std::numeric_limits<double>::infinity();
  double vmax = -std::numeric_limits<double>::infinity();

  const double xs[2] = {xmin, xmax};
  const double ys[2] = {ymin, ymax};
  const double zs[2] = {zmin, zmax};
  for (int ix = 0; ix < 2; ++ix) {
    for (int iy = 0; iy < 2; ++iy) {
      for (int iz = 0; iz < 2; ++iz) {
        gp_Vec rel(o, gp_Pnt(xs[ix], ys[iy], zs[iz]));
        const double dn = rel.Dot(vn);
        const double du = rel.Dot(vx);
        const double dv = rel.Dot(vy);
        dmin = std::min(dmin, dn);
        dmax = std::max(dmax, dn);
        umin = std::min(umin, du);
        umax = std::max(umax, du);
        vmin = std::min(vmin, dv);
        vmax = std::max(vmax, dv);
      }
    }
  }

  // Fast reject when the cutting plane does not intersect the shape's bounding box.
  if (dmin > 1e-6 || dmax < -1e-6) return 0.0;

  const double diag = std::sqrt(box.SquareExtent());
  const double margin = std::max(1.0, 0.25 * diag);
  BRepBuilderAPI_MakeFace mf(gp_Pln(ax), umin - margin, umax + margin, vmin - margin, vmax + margin);
  if (!mf.IsDone()) raise(kFailed, "could not construct section cutting plane");

  BRepAlgoAPI_Common common(s, mf.Face());
  if (common.HasErrors() || !common.IsDone()) raise(kFailed, "section area intersection failed");
  const TopoDS_Shape res = common.Shape();
  if (res.IsNull() || !TopExp_Explorer(res, TopAbs_FACE).More()) return 0.0;

  GProp_GProps props;
  BRepGProp::SurfaceProperties(res, props, 1e-9);
  const double area = props.Mass();
  return (std::isfinite(area) && area > 0.0) ? area : 0.0;
}

// ------------------------------------------------------------------ boundary normals

rust::Vec<BoundaryNormalOut> query_boundary_normals(const TopoDS_Shape &s,
                                                    rust::Slice<const P3> points, double tol) {
  require(s, "shape");
  if (!(tol > 0.0) || !std::isfinite(tol)) {
    raise(kInvalid, "boundary_normals tolerance must be finite and > 0");
  }

  rust::Vec<BoundaryNormalOut> out;
  if (points.empty()) return out;

  auto faces = map_of(s, TopAbs_FACE);
  const int nfaces = faces.Extent();
  std::vector<Bnd_Box> fboxes(static_cast<size_t>(nfaces));
  for (int fi = 1; fi <= nfaces; ++fi) {
    BRepBndLib::Add(faces(fi), fboxes[static_cast<size_t>(fi - 1)]);
    if (!fboxes[static_cast<size_t>(fi - 1)].IsVoid()) {
      fboxes[static_cast<size_t>(fi - 1)].Enlarge(tol + 1e-6);
    }
  }

  for (size_t i = 0; i < points.size(); ++i) {
    BoundaryNormalOut item{};
    item.on_boundary = false;
    item.is_crease = false;
    item.distance_mm = std::numeric_limits<double>::infinity();

    if (nfaces == 0) {
      out.push_back(std::move(item));
      continue;
    }

    const gp_Pnt q = pnt(points[i]);
    const TopoDS_Vertex vq = BRepBuilderAPI_MakeVertex(q).Vertex();
    BRepExtrema_DistShapeShape dist_all(vq, s);
    if (!dist_all.IsDone() || dist_all.NbSolution() < 1) {
      out.push_back(std::move(item));
      continue;
    }

    const double min_dist = dist_all.Value();
    item.distance_mm = min_dist;
    if (min_dist > tol) {
      out.push_back(std::move(item));
      continue;
    }

    item.on_boundary = true;
    std::vector<gp_Dir> unique_normals;

    for (int fi = 1; fi <= nfaces; ++fi) {
      const Bnd_Box &fb = fboxes[static_cast<size_t>(fi - 1)];
      if (fb.IsVoid() || fb.IsOut(q)) continue;

      const TopoDS_Face face = TopoDS::Face(faces(fi));
      BRepExtrema_DistShapeShape df(vq, face);
      if (!df.IsDone() || df.NbSolution() < 1 || df.Value() > tol) continue;

      item.face_indices.push_back(static_cast<uint32_t>(fi - 1));

      double u = 0.0, v = 0.0;
      if (df.SupportTypeShape2(1) == BRepExtrema_IsInFace) {
        df.ParOnFaceS2(1, u, v);
      } else {
        Handle(Geom_Surface) gs = BRep_Tool::Surface(face);
        if (!gs.IsNull()) {
          ShapeAnalysis_Surface sas(gs);
          gp_Pnt2d uv = sas.ValueOfUV(df.PointOnShape2(1), 1e-7);
          u = uv.X();
          v = uv.Y();
        }
      }

      bool n_ok = false;
      P3 nrm = face_outward_normal(face, u, v, n_ok);
      if (!n_ok) continue;
      gp_Dir nd(nrm.x, nrm.y, nrm.z);

      bool dup = false;
      for (const auto &prev : unique_normals) {
        if (prev.Dot(nd) >= kSmoothNormalCos) {
          dup = true;
          break;
        }
      }
      if (!dup) {
        unique_normals.push_back(nd);
        item.normals.push_back(nrm);
      }
    }

    item.is_crease = item.normals.size() > 1;
    out.push_back(std::move(item));
  }

  return out;
}

// ------------------------------------------------------------------ exact interference

ExactInterferenceOut query_exact_interference(const TopoDS_Shape &a, const TopoDS_Shape &b) {
  require(a, "first shape");
  require(b, "second shape");

  Bnd_Box ba, bb;
  BRepBndLib::Add(a, ba);
  BRepBndLib::Add(b, bb);
  if (ba.IsVoid() || bb.IsVoid()) {
    raise(kInvalid, "exact_interference requires non-empty shapes");
  }

  BRepExtrema_DistShapeShape dist(a, b);
  if (!dist.IsDone() || dist.NbSolution() < 1) {
    raise(kFailed, "exact_interference distance computation failed");
  }
  const double gap = dist.Value();

  Bnd_Box ba_pad = ba;
  ba_pad.Enlarge(1e-5);
  double overlap_vol = 0.0;
  if (!ba_pad.IsOut(bb)) {
    BRepAlgoAPI_Common common(a, b);
    if (common.IsDone() && !common.HasErrors()) {
      const TopoDS_Shape res = common.Shape();
      if (!res.IsNull() && TopExp_Explorer(res, TopAbs_SOLID).More()) {
        GProp_GProps vol;
        BRepGProp::VolumeProperties(res, vol, 1e-9);
        if (std::isfinite(vol.Mass()) && vol.Mass() > 0.0) {
          overlap_vol = vol.Mass();
        }
      }
    }
  }

  constexpr double kVolTol = 1e-6; // mm^3
  constexpr double kGapTol = 1e-5; // mm

  if (overlap_vol > kVolTol) {
    return ExactInterferenceOut{2, overlap_vol, 0.0};
  }
  if (gap <= kGapTol) {
    return ExactInterferenceOut{1, 0.0, 0.0};
  }
  return ExactInterferenceOut{0, 0.0, gap};
}

} // namespace gc_occt
