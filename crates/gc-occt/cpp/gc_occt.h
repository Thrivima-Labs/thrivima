// C++ shim between OCCT 7.6 and the Rust `gc-occt` crate (cxx bridge in
// src/ffi.rs). Every function here may throw; the custom `trycatch` below
// converts all exceptions into Rust `Err` values so OCCT failures never
// unwind into Rust or abort the process.
#pragma once

#include <cstdint>
#include <exception>
#include <memory>
#include <string>
#include <vector>

#include <Standard_Failure.hxx>
#include <TopoDS_Shape.hxx>

#include "rust/cxx.h"

namespace rust {
namespace behavior {
// Error messages are "<kind>\x1f<text>". Kinds produced by the shim itself
// (via gc_occt::raise) are already encoded in what(); OCCT exceptions get the
// kind "occt" plus the dynamic exception type name.
template <typename Try, typename Fail>
static void trycatch(Try &&func, Fail &&fail) noexcept try {
  func();
} catch (const Standard_Failure &e) {
  std::string m = "occt\x1f";
  m += e.DynamicType()->Name();
  const char *s = e.GetMessageString();
  if (s != nullptr && *s != '\0') {
    m += ": ";
    m += s;
  }
  fail(m.c_str());
} catch (const std::exception &e) {
  fail(e.what());
} catch (...) {
  fail("cxx\x1funknown C++ exception");
}
} // namespace behavior
} // namespace rust

namespace gc_occt {

struct P3;
struct Ax3;
struct ProfileSeg;
struct HistoryRecord;
struct OpOut;
struct ShellCheck;
struct FilletCheck;
struct FaceInfo;
struct EdgeInfo;
struct MeshOut;
struct MeshParams;
struct MassOut;
struct BBoxOut;
struct DistOut;
struct HlrLineOut;
struct SectionOut;
struct NamedShapeOut;
struct XdeOut;
struct XdeWriteNode;
struct XdeWriteInst;
struct FaceExtra; // R7-D
// R7-A: surfaces
struct SurfSewOut;
struct NearestOut;
struct CurvOut;
struct FillOut;
// surfacing (surfacing.cpp)
struct CoonsOut;
struct MatchOut;
struct FairOut;
struct SheetUnfoldOut;
// R7-F: analysis and PMI
struct AnalysisMeshOut;
struct ContinuityOut;
struct CombOut;
struct PmiWriteItem;
struct PmiReadItem;
// free-form deform (deform.cpp)
struct FaceUvOut;
struct DeformFaceOut;
struct WarpField;
struct WarpOut;
struct SolidCheckOut;
struct HealthIssueOut;
struct ShapeHealthOut;
// exact B-Rep queries (queries.cpp)
struct RayHitOut;
struct BoundaryNormalOut;
struct ExactInterferenceOut;

using SharedShape = std::shared_ptr<TopoDS_Shape>;

// Ordered list of shapes passed from Rust (tools, sections, export lists).
struct ShapeList {
  std::vector<TopoDS_Shape> items;
};

std::unique_ptr<ShapeList> shape_list_new();
void shape_list_push(ShapeList &list, const TopoDS_Shape &s);

// shapes & topology
SharedShape null_shape();
bool shape_is_null(const TopoDS_Shape &s);
uint8_t shape_type(const TopoDS_Shape &s);
bool shape_is_same(const TopoDS_Shape &a, const TopoDS_Shape &b);
uint32_t shape_count(const TopoDS_Shape &s, uint8_t kind);
SharedShape sub_shape(const TopoDS_Shape &s, uint8_t kind, uint32_t index);
SharedShape make_compound(const ShapeList &list);
rust::Vec<FaceInfo> face_infos(const TopoDS_Shape &s);
rust::Vec<FaceInfo> face_infos_of(const TopoDS_Shape &s, rust::Slice<const uint32_t> indices);
rust::Vec<uint64_t> face_identities(const TopoDS_Shape &s);
MassOut faces_mass(const TopoDS_Shape &s, rust::Slice<const uint32_t> indices, const P3 &at);
rust::Vec<EdgeInfo> edge_infos(const TopoDS_Shape &s);
rust::Vec<P3> vertex_points(const TopoDS_Shape &s);
rust::Vec<uint32_t> adjacent(const TopoDS_Shape &s, uint8_t from_kind, uint32_t index,
                             uint8_t to_kind);
rust::Vec<uint32_t> edge_face_table(const TopoDS_Shape &s);

// primitives & construction
SharedShape make_box(const Ax3 &frame, double dx, double dy, double dz);
SharedShape make_cylinder(const Ax3 &frame, double r, double h);
SharedShape make_cone(const Ax3 &frame, double r1, double r2, double h);
SharedShape make_sphere(const P3 &center, double r);
SharedShape make_torus(const Ax3 &frame, double r1, double r2);
SharedShape make_vertex(const P3 &p);
SharedShape make_profile(const Ax3 &frame, rust::Slice<const ProfileSeg> segs,
                         rust::Slice<const double> data, bool face);
SharedShape make_polyline(rust::Slice<const double> points, bool closed);
SharedShape make_polyhedron(rust::Slice<const double> points, rust::Slice<const uint32_t> face_sizes,
                            rust::Slice<const uint32_t> face_indices);
SharedShape faces_from_wires(const TopoDS_Shape &s);
SharedShape face_outer_wire(const TopoDS_Shape &s);
SharedShape unify_same_domain(const TopoDS_Shape &s);
SharedShape offset_2d(const TopoDS_Shape &s, double distance, uint8_t join);
// 3D curves (curves.cpp)
SharedShape make_curve3d(rust::Slice<const uint8_t> kinds, rust::Slice<const uint32_t> offsets,
                         rust::Slice<const double> data, bool wire);
SharedShape chain_edges(const ShapeList &list);
rust::Vec<double> sample_edges(const TopoDS_Shape &s, double deflection);

// features
OpOut op_extrude(const TopoDS_Shape &s, const P3 &v, bool symmetric);
OpOut op_extrude_draft(const TopoDS_Shape &s, double height, double angle);
OpOut op_revolve(const TopoDS_Shape &s, const P3 &origin, const P3 &dir, double angle);
OpOut op_sweep(const TopoDS_Shape &profile, const TopoDS_Shape &path, uint8_t mode);
OpOut op_loft(const ShapeList &sections, bool solid, bool ruled);
OpOut op_loft_path(const ShapeList &sections, const TopoDS_Shape &path, bool solid);
OpOut op_loft_cont(const ShapeList &sections, bool solid, rust::Slice<const uint8_t> joints, bool smooth);
OpOut op_fillet(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges, double radius);
OpOut op_chamfer(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges, double distance);
OpOut op_chamfer_two(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges,
                     rust::Slice<const int32_t> faces, uint8_t mode, double d1, double v2, bool flip);
OpOut op_fillet_law(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges, rust::Slice<const double> law);
rust::Vec<P3> fillet_law_ends(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges);
OpOut op_draft(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces, const P3 &origin, const P3 &normal, double angle);
OpOut op_shell(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces, double thickness,
               double tol);
ShellCheck shell_check(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces, double thickness);
FilletCheck fillet_check(const TopoDS_Shape &s, rust::Slice<const uint32_t> edges, double radius);
OpOut op_thicken(const TopoDS_Shape &s, double thickness);
OpOut op_transform(const TopoDS_Shape &s, rust::Slice<const double> m);
OpOut op_mirror(const TopoDS_Shape &s, const P3 &origin, const P3 &normal);
OpOut op_unify(const TopoDS_Shape &s);
OpOut op_pipe(const TopoDS_Shape &path, double r_outer, double r_inner);
OpOut op_boolean(uint8_t op, const TopoDS_Shape &s, const ShapeList &tools, double fuzzy,
                 bool parallel);

// tessellation & measurement
MeshOut mesh(const TopoDS_Shape &s, double linear, double angular, bool parallel);
MeshOut mesh_fresh(const TopoDS_Shape &s, double linear, double angular, bool parallel);
MeshOut mesh_keep(const TopoDS_Shape &s, double linear, double angular, bool parallel);
MeshOut mesh_display(const TopoDS_Shape &s, const MeshParams &p, uint8_t mode);
rust::Vec<uint64_t> shape_identity(const TopoDS_Shape &s);
uint64_t shape_state_hash(const TopoDS_Shape &s);
MassOut mass_props(const TopoDS_Shape &s);
MassOut mass_props_tol(const TopoDS_Shape &s, double volume_eps);
double volume_only(const TopoDS_Shape &s);
BBoxOut bounding_box(const TopoDS_Shape &s, bool optimal);
DistOut distance(const TopoDS_Shape &a, const TopoDS_Shape &b);

// validity
bool check_valid(const TopoDS_Shape &s);
ShapeHealthOut shape_health(const TopoDS_Shape &s);
SharedShape fix_shape(const TopoDS_Shape &s, double tol);
SharedShape sew(const ShapeList &list, double tol);
SharedShape solid_from_shell(const TopoDS_Shape &s);

// drawings
rust::Vec<HlrLineOut> hlr_project(const TopoDS_Shape &s, const P3 &dir, const P3 &xdir, bool exact,
                                  double deflection);
rust::Vec<SectionOut> section(const TopoDS_Shape &s, const Ax3 &plane, double deflection);
SharedShape section_faces(const TopoDS_Shape &s, const Ax3 &plane);

// I/O
void step_write(const ShapeList &list, rust::Slice<const rust::String> names, rust::Str path);
rust::Vec<NamedShapeOut> step_read(rust::Str path);
void iges_write(const ShapeList &list, rust::Str path);
SharedShape iges_read(rust::Str path);
rust::Vec<uint8_t> brep_write(const TopoDS_Shape &s);
SharedShape brep_read(rust::Slice<const uint8_t> data);

// XDE import/export (xde.cpp)
XdeOut xde_read(rust::Str path, uint8_t format, bool heal);
void xde_write(const ShapeList &list, rust::Slice<const XdeWriteNode> nodes,
               rust::Slice<const XdeWriteInst> insts, uint8_t format, rust::Str unit,
               rust::Str path);
SharedShape shape_located(const TopoDS_Shape &s, rust::Slice<const double> m);
rust::Vec<uint8_t> brep_write_bin(const TopoDS_Shape &s);
bool release_free_memory();
SharedShape brep_read_bin(rust::Slice<const uint8_t> data);

// ---- R7-D: direct editing and dome (direct.cpp)
OpOut op_defeature(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces);
OpOut op_remove_faces(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces, bool cap);
OpOut op_offset_faces(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces, rust::Slice<const double> offsets);
OpOut op_offset_solid(const TopoDS_Shape &s, double distance, bool arc_join);
OpOut op_tilt_face(const TopoDS_Shape &s, uint32_t face, const P3 &origin, const P3 &normal);
OpOut op_replace_face(const TopoDS_Shape &s, uint32_t face, const TopoDS_Shape &target, double reach);
SharedShape make_dome(const TopoDS_Shape &s, uint32_t face, double height, bool elliptical, bool continuous,
                      bool reverse);
rust::Vec<FaceExtra> face_extras(const TopoDS_Shape &s);
rust::Vec<double> edge_dihedrals(const TopoDS_Shape &s);
// ---- R7-A: surfaces (surfaces.cpp)
rust::Vec<uint32_t> surf_free_edges(const TopoDS_Shape &s);
SurfSewOut surf_sew(const ShapeList &list, double tol, bool solid);
rust::Vec<uint32_t> surf_regions(const TopoDS_Shape &s, const TopoDS_Shape &tool, double tol);
NearestOut surf_nearest(const TopoDS_Shape &s, const P3 &p);
NearestOut surf_inner_point(const TopoDS_Shape &face);
int8_t surf_classify(const TopoDS_Shape &solid, const P3 &p);
rust::Vec<int8_t> surf_classify_many(const TopoDS_Shape &solid, rust::Slice<const P3> points);
SharedShape surf_reversed(const TopoDS_Shape &s);
OpOut surf_offset(const TopoDS_Shape &s, double distance);
CurvOut surf_curvature(const TopoDS_Shape &s);
FillOut surf_fill(const ShapeList &edges, const ShapeList &supports, rust::Slice<const uint8_t> orders,
                  const ShapeList &interior, rust::Slice<const P3> points);
SharedShape surf_extend(const TopoDS_Shape &face, const TopoDS_Shape &edge, double length,
                        uint8_t continuity);
// surfacing (surfacing.cpp)
CoonsOut surf_coons(const ShapeList &curves, double tol);
SharedShape surf_blend(const TopoDS_Shape &edge_a, const TopoDS_Shape &face_a, const TopoDS_Shape &edge_b,
                       const TopoDS_Shape &face_b, uint8_t order, double tension_a, double tension_b,
                       uint32_t stations);
MatchOut surf_match(const TopoDS_Shape &face, const TopoDS_Shape &edge, const TopoDS_Shape &target_edge,
                    const TopoDS_Shape &target_face, uint8_t order, uint32_t stations);
FairOut surf_fair(const TopoDS_Shape &face, double max_dev, uint8_t keep_rows);
SharedShape surf_untrim(const TopoDS_Shape &face, bool natural);
SharedShape surf_reverse_faces(const TopoDS_Shape &s, rust::Slice<const uint32_t> faces);
SharedShape surf_grid(rust::Slice<const P3> points, uint32_t nu, uint32_t nv);
// R7-B: sheet metal (sheet.cpp)
SheetUnfoldOut sheet_unfold(const TopoDS_Shape &s, uint32_t fixed_face, const Ax3 &frame,
                            double thickness, double k_factor);
SharedShape sheet_wrap(const TopoDS_Shape &faces, const Ax3 &flat, const Ax3 &bend, double r_inner,
                       double thickness, double r_neutral, bool up);
// ---- R7-E: form features (form.cpp)
SharedShape form_wrap_faces(const TopoDS_Shape &target, const TopoDS_Shape &flat, const P3 &sketch_normal);
SharedShape form_sweep_binormal(const TopoDS_Shape &profile, const TopoDS_Shape &path, const P3 &binormal);
// ---- R7-F: surface analysis (analysis.cpp) and semantic PMI in STEP AP242 (pmi.cpp)
AnalysisMeshOut analysis_mesh(const TopoDS_Shape &s, double linear, double angular);
ContinuityOut edge_continuity(const TopoDS_Shape &s, uint32_t edge_index, uint32_t samples);
CombOut curvature_comb(const TopoDS_Shape &s, uint8_t kind, uint32_t index, uint32_t curves,
                       uint32_t samples);
rust::Vec<rust::String> pmi_step_write(const ShapeList &list, rust::Slice<const rust::String> names,
                                       rust::Slice<const PmiWriteItem> items, rust::Str path);
rust::Vec<PmiReadItem> pmi_step_read(rust::Str path);
// ---- R8-B: modeled threads (threads.cpp)
SharedShape thread_sweep(rust::Slice<const double> section, rust::Slice<const double> spine, const P3 &axis,
                         double tolerance, uint32_t pieces);
uint64_t thread_fingerprint(const TopoDS_Shape &s);
// ---- free-form deform: control cage on a face, lattice / radial warp (deform.cpp)
FaceUvOut deform_face_uv(const TopoDS_Shape &s, uint32_t face, uint32_t ns, uint32_t nt);
DeformFaceOut deform_face(const TopoDS_Shape &s, uint32_t face, uint32_t ns, uint32_t nt,
                          rust::Slice<const double> targets, rust::Slice<const uint8_t> orders, uint32_t cns,
                          uint32_t cnt);
WarpOut deform_warp(const TopoDS_Shape &s, const WarpField &field, double tolerance);
SolidCheckOut deform_solid_check(const TopoDS_Shape &s, bool self_intersection);
// ---- thin features (thin.cpp)
SharedShape thin_wall_2d(const TopoDS_Shape &s, const Ax3 &plane, double side1, double side2);
OpOut op_sweep_law(const TopoDS_Shape &profile, const TopoDS_Shape &path, bool frenet, double twist, double scale);
// ---- exact B-Rep queries (queries.cpp)
rust::Vec<RayHitOut> query_raycast(const TopoDS_Shape &s, rust::Slice<const P3> origins,
                                   rust::Slice<const P3> dirs);
double query_section_area(const TopoDS_Shape &s, const P3 &origin, const P3 &normal);
rust::Vec<BoundaryNormalOut> query_boundary_normals(const TopoDS_Shape &s,
                                                    rust::Slice<const P3> points, double tol);
ExactInterferenceOut query_exact_interference(const TopoDS_Shape &a, const TopoDS_Shape &b);
// ---- platform solid features (platform_features.cpp)
SharedShape make_height_field_slab(double width, double depth, uint32_t rows, uint32_t cols,
                                   rust::Slice<const double> heights);
OpOut op_full_round_fillet(const TopoDS_Shape &s, uint32_t side_a, uint32_t middle, uint32_t side_b);
OpOut op_face_fillet(const TopoDS_Shape &s, uint32_t face_a, uint32_t face_b, double radius);

} // namespace gc_occt
