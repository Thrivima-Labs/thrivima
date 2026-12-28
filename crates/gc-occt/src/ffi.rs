//! Raw cxx bridge to the C++ shim in `cpp/`. Crate-private: the safe API in
//! the other modules is the only public surface.
//!
//! Every fallible C++ entry point returns `Result`; the shim's custom
//! `rust::behavior::trycatch` (in `cpp/gc_occt.h`) turns `Standard_Failure`,
//! `std::exception` and anything else thrown into a `cxx::Exception` whose
//! message is `"<kind>\x1f<text>"` (see `error.rs`).

// cxx expands to `unsafe` FFI glue; the functions declared below are all safe
// to call (they take references/slices and own nothing raw), so `unsafe` stays
// confined to this generated module.
#[allow(unsafe_code)]
#[cxx::bridge(namespace = "gc_occt")]
pub(crate) mod bridge {
    /// 3D point or vector.
    #[derive(Debug, Clone, Copy, Default, PartialEq)]
    struct P3 {
        x: f64,
        y: f64,
        z: f64,
    }

    /// Right-handed frame: origin, main (Z) direction, X direction.
    /// A zero `xdir` means "pick one".
    #[derive(Debug, Clone, Copy)]
    struct Ax3 {
        origin: P3,
        dir: P3,
        xdir: P3,
    }

    /// One segment of a planar profile loop, in sketch (u, v) coordinates.
    /// kind 0 = line (p0 → p1), 1 = arc through (p0, p1 = mid, p2),
    /// 2 = arc centre p0 from p1 to p2 (`ccw`), 3 = full circle centre p0,
    /// radius `p1.x`, 4 = elliptical arc centre p0 from p1 to p2 (`ccw`;
    /// data: major x, major y, ratio), 5 = full ellipse centre p0 (same
    /// data), 6 = B-spline piece from p1 to p2 (data: degree, n, n poles as
    /// x y, n + degree + 1 knots, u0, u1). `data_start`/`data_len` index
    /// make_profile's `data`.
    #[derive(Debug, Clone, Copy)]
    struct ProfileSeg {
        kind: u8,
        loop_index: u32,
        x0: f64,
        y0: f64,
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
        ccw: bool,
        data_start: u32,
        data_len: u32,
    }

    /// History of one face (kind 0) or edge (kind 1) of one input.
    #[derive(Debug, Clone)]
    struct HistoryRecord {
        input: u32,
        kind: u8,
        index: u32,
        deleted: bool,
        unchanged: bool,
        modified: Vec<u32>,
        generated_faces: Vec<u32>,
        generated_edges: Vec<u32>,
    }

    struct OpOut {
        shape: SharedPtr<TopoDS_Shape>,
        history: Vec<HistoryRecord>,
        first: Vec<u32>,
        last: Vec<u32>,
        /// How a failed default run was repaired (`""` when it was not).
        note: String,
    }

    /// What can be found out about a shell before or after it fails (ops.cpp).
    #[derive(Debug, Clone)]
    struct ShellCheck {
        /// OCCT's input pre-check finding (`""`: none).
        input_error: String,
        /// The sub-shape the pre-check objects to: 0 none, 1 face, 2 edge, 3 vertex.
        bad_kind: u8,
        bad_index: u32,
        bad_point: P3,
        /// The kept face that curves tightest towards the wall.
        has_tight: bool,
        tight_face: u32,
        tight_radius: f64,
        tight_at: P3,
        /// Points of kept faces with no normal (apexes, poles).
        singular: Vec<P3>,
        /// The sharpest crease between kept faces that are not tangent (under 45°).
        has_crease: bool,
        crease_edge: u32,
        crease_angle: f64,
    }

    /// Why a fillet failed, as far as OCCT tells (ops.cpp).
    #[derive(Debug, Clone)]
    struct FilletCheck {
        done: bool,
        valid: bool,
        exception: String,
        /// Edges of the contours OCCT could not blend, with each contour's
        /// `ChFiDS_ErrorStatus` alongside.
        faulty_edges: Vec<u32>,
        faulty_status: Vec<u8>,
        faulty_vertices: Vec<P3>,
    }

    #[derive(Debug, Clone)]
    struct FaceInfo {
        surface: u8,
        area: f64,
        centroid: P3,
        normal: P3,
        has_normal: bool,
        axis_origin: P3,
        axis_dir: P3,
        has_axis: bool,
        radius: f64,
        radius2: f64,
        bbox_min: P3,
        bbox_max: P3,
        reversed: bool,
    }

    #[derive(Debug, Clone)]
    struct EdgeInfo {
        curve: u8,
        length: f64,
        start: P3,
        end: P3,
        mid: P3,
        center: P3,
        axis: P3,
        radius: f64,
        has_circle: bool,
        closed: bool,
        degenerated: bool,
    }

    struct MeshOut {
        positions: Vec<f32>,
        normals: Vec<f32>,
        indices: Vec<u32>,
        /// Triples (face index, first index, index count).
        face_ranges: Vec<u32>,
        edge_index: Vec<u32>,
        /// `edge_points[edge_offsets[i]..edge_offsets[i+1]]` (xyz floats).
        edge_offsets: Vec<u32>,
        edge_points: Vec<f32>,
    }

    /// Display tessellation: deflections, then the quality pass.
    #[derive(Debug, Clone, Copy)]
    struct MeshParams {
        linear: f64,
        angular: f64,
        parallel: bool,
        /// Refine each face until no triangle's aspect is above this (0: off).
        refine_aspect: f64,
        /// Smallest edge the refinement splits, and OCCT's MinSize when > 0.
        min_size: f64,
        /// Most triangles the refinement may add to a face, as a multiple of
        /// what it started with.
        max_growth: f64,
    }

    #[derive(Debug, Clone, Copy)]
    struct MassOut {
        volume: f64,
        area: f64,
        center: P3,
        /// Row-major ∫(|r|²E − r rᵀ) dV about `center`, mm⁵; zero without solids.
        inertia: [f64; 9],
    }

    #[derive(Debug, Clone, Copy)]
    struct BBoxOut {
        min: P3,
        max: P3,
        is_void: bool,
    }

    #[derive(Debug, Clone, Copy)]
    struct DistOut {
        distance: f64,
        a: P3,
        b: P3,
    }

    /// kind: 0 sharp, 1 smooth (G1), 2 sewn (G2+), 3 outline, 4 iso.
    /// `source_edge` is -1 when unknown.
    struct HlrLineOut {
        visible: bool,
        kind: u8,
        source_edge: i64,
        points: Vec<f64>,
    }

    struct SectionOut {
        closed: bool,
        length: f64,
        points: Vec<f64>,
    }

    struct NamedShapeOut {
        name: String,
        shape: SharedPtr<TopoDS_Shape>,
    }

    /// One product of an XDE document: an assembly (no shape) or a part.
    struct XdeNodeOut {
        /// XDE label entry, e.g. `0:1:1:3`: stable for the same file.
        entry: String,
        name: String,
        assembly: bool,
        shape: SharedPtr<TopoDS_Shape>,
        /// sRGB + alpha, or empty.
        color: Vec<f32>,
        /// Face indices with their own colour, and 4 floats per face.
        face_colors: Vec<u32>,
        face_rgba: Vec<f32>,
        solids: u32,
        /// Shells outside solids and faces outside shells.
        shells: u32,
        faces: u32,
        healed: bool,
    }

    /// A placed child: `parent` is a node index, or -1 for a root.
    struct XdeInstOut {
        parent: i64,
        product: u32,
        name: String,
        /// Row-major 4x4, child to parent.
        matrix: Vec<f64>,
        color: Vec<f32>,
    }

    struct XdeOut {
        nodes: Vec<XdeNodeOut>,
        instances: Vec<XdeInstOut>,
        /// The file's length unit as written (`MILLIMETRE`, `INCH`, ...);
        /// shapes are already in millimetres.
        unit: String,
        /// Millimetres per file unit (0 when unknown).
        unit_mm: f64,
        warnings: Vec<String>,
    }

    struct XdeWriteNode {
        name: String,
        assembly: bool,
        /// Index into the shape list (parts), -1 for assemblies.
        shape_index: i64,
        color: Vec<f32>,
    }

    struct XdeWriteInst {
        parent: u32,
        product: u32,
        name: String,
        matrix: Vec<f64>,
    }

    /// R7-D: what feature recognition needs beyond `FaceInfo` (direct.cpp).
    #[derive(Debug, Clone, Copy, Default)]
    struct FaceExtra {
        /// Angle swept about the axis (radians), for revolved surfaces.
        sweep: f64,
        /// The material is on the axis side of the face (a hole, a concave fillet).
        concave: bool,
        has_axis: bool,
        /// Extent along the axis, from the axis origin.
        t0: f64,
        t1: f64,
        /// Principal curvatures at the middle of the face, against the outward normal.
        kmin: f64,
        kmax: f64,
        has_curvature: bool,
    }

    // ---- R7-B: sheet metal (cpp/sheet.cpp, src/sheet.rs)
    /// One bend of an unfolded sheet.
    #[derive(Debug, Clone)]
    struct SheetBendOut {
        /// Side-A bend face, and the side-A face the unfold reached it from.
        face: u32,
        parent: u32,
        /// Inner radius; angle in radians; `up` when it bends towards side A.
        radius: f64,
        angle: f64,
        up: bool,
        neutral: f64,
        length: f64,
        /// Area of the bend region in the flat.
        area: f64,
        axis_origin: P3,
        axis_dir: P3,
        /// Flat points (x, y): start boundary a, b; centre line a, b; end boundary a, b.
        lines: Vec<f64>,
        /// Folded side-A origin, s and n, then flat origin and s (3D, 15 values).
        fold: Vec<f64>,
    }

    /// One edge of the flat outline (side A), in flat (x, y).
    #[derive(Debug, Clone)]
    struct SheetEdgeOut {
        /// 0 line (x0 y0 x1 y1), 1 arc (start, mid, end, centre, r), 3 full circle (same), 2 other.
        kind: u8,
        outer: bool,
        loop_index: u32,
        data: Vec<f64>,
        points: Vec<f64>,
    }

    #[derive(Debug, Clone)]
    struct SheetFaceOut {
        face: u32,
        parent: i64,
        bend: bool,
        /// Flats: flat → folded, row-major 3x4.
        to_folded: Vec<f64>,
    }

    struct SheetUnfoldOut {
        flat: SharedPtr<TopoDS_Shape>,
        /// Every developed side-A face, in `faces` order.
        faces_flat: SharedPtr<TopoDS_Shape>,
        /// Flat frame: origin on the fixed face, side-A normal, X.
        frame: Ax3,
        bends: Vec<SheetBendOut>,
        edges: Vec<SheetEdgeOut>,
        faces: Vec<SheetFaceOut>,
        warnings: Vec<String>,
        faces_area: f64,
        area: f64,
    }

    unsafe extern "C++" {
        include!("gc-occt/cpp/gc_occt.h");

        #[namespace = ""]
        type TopoDS_Shape;
        type ShapeList;

        fn shape_list_new() -> UniquePtr<ShapeList>;
        fn shape_list_push(list: Pin<&mut ShapeList>, s: &TopoDS_Shape);

        // ---- shapes & topology
        fn null_shape() -> SharedPtr<TopoDS_Shape>;
        fn shape_is_null(s: &TopoDS_Shape) -> bool;
        fn shape_type(s: &TopoDS_Shape) -> u8;
        fn shape_is_same(a: &TopoDS_Shape, b: &TopoDS_Shape) -> bool;
        fn shape_count(s: &TopoDS_Shape, kind: u8) -> u32;
        fn sub_shape(s: &TopoDS_Shape, kind: u8, index: u32) -> Result<SharedPtr<TopoDS_Shape>>;
        fn make_compound(list: &ShapeList) -> Result<SharedPtr<TopoDS_Shape>>;
        fn face_infos(s: &TopoDS_Shape) -> Result<Vec<FaceInfo>>;
        fn face_infos_of(s: &TopoDS_Shape, indices: &[u32]) -> Result<Vec<FaceInfo>>;
        fn face_identities(s: &TopoDS_Shape) -> Result<Vec<u64>>;
        fn faces_mass(s: &TopoDS_Shape, indices: &[u32], at: &P3) -> Result<MassOut>;
        fn edge_infos(s: &TopoDS_Shape) -> Result<Vec<EdgeInfo>>;
        fn vertex_points(s: &TopoDS_Shape) -> Result<Vec<P3>>;
        fn adjacent(s: &TopoDS_Shape, from_kind: u8, index: u32, to_kind: u8) -> Result<Vec<u32>>;
        fn edge_face_table(s: &TopoDS_Shape) -> Result<Vec<u32>>;

        // ---- primitives & construction
        fn make_box(frame: &Ax3, dx: f64, dy: f64, dz: f64) -> Result<SharedPtr<TopoDS_Shape>>;
        fn make_cylinder(frame: &Ax3, r: f64, h: f64) -> Result<SharedPtr<TopoDS_Shape>>;
        fn make_cone(frame: &Ax3, r1: f64, r2: f64, h: f64) -> Result<SharedPtr<TopoDS_Shape>>;
        fn make_sphere(center: &P3, r: f64) -> Result<SharedPtr<TopoDS_Shape>>;
        fn make_torus(frame: &Ax3, r1: f64, r2: f64) -> Result<SharedPtr<TopoDS_Shape>>;
        fn make_vertex(p: &P3) -> Result<SharedPtr<TopoDS_Shape>>;
        fn make_profile(
            frame: &Ax3,
            segs: &[ProfileSeg],
            data: &[f64],
            face: bool,
        ) -> Result<SharedPtr<TopoDS_Shape>>;
        fn make_polyline(points: &[f64], closed: bool) -> Result<SharedPtr<TopoDS_Shape>>;
        fn make_polyhedron(
            points: &[f64],
            face_sizes: &[u32],
            face_indices: &[u32],
        ) -> Result<SharedPtr<TopoDS_Shape>>;
        fn faces_from_wires(s: &TopoDS_Shape) -> Result<SharedPtr<TopoDS_Shape>>;
        fn face_outer_wire(s: &TopoDS_Shape) -> Result<SharedPtr<TopoDS_Shape>>;
        fn unify_same_domain(s: &TopoDS_Shape) -> Result<SharedPtr<TopoDS_Shape>>;
        fn offset_2d(s: &TopoDS_Shape, distance: f64, join: u8) -> Result<SharedPtr<TopoDS_Shape>>;
        /// Edges from a flat description (curves.cpp): `kinds[i]` uses
        /// `data[offsets[i]..offsets[i + 1]]`; `wire` chains them into one path.
        fn make_curve3d(
            kinds: &[u8],
            offsets: &[u32],
            data: &[f64],
            wire: bool,
        ) -> Result<SharedPtr<TopoDS_Shape>>;
        fn chain_edges(list: &ShapeList) -> Result<SharedPtr<TopoDS_Shape>>;
        fn sample_edges(s: &TopoDS_Shape, deflection: f64) -> Result<Vec<f64>>;

        // ---- features (all return the shape plus topology history)
        fn op_extrude(s: &TopoDS_Shape, v: &P3, symmetric: bool) -> Result<OpOut>;
        fn op_extrude_draft(s: &TopoDS_Shape, height: f64, angle: f64) -> Result<OpOut>;
        fn op_revolve(s: &TopoDS_Shape, origin: &P3, dir: &P3, angle: f64) -> Result<OpOut>;
        fn op_sweep(profile: &TopoDS_Shape, path: &TopoDS_Shape, mode: u8) -> Result<OpOut>;
        fn op_loft(sections: &ShapeList, solid: bool, ruled: bool) -> Result<OpOut>;
        /// A loft whose sections ride along `path` (BRepOffsetAPI_MakePipeShell): a sweep
        /// whose section changes from one profile to the next.
        fn op_loft_path(sections: &ShapeList, path: &TopoDS_Shape, solid: bool) -> Result<OpOut>;
        /// `joints`: per inner section 0 (G0), 1 (G1) or 2 (G2); `smooth`:
        /// refit closed sections whose one kink is a spline's closure.
        fn op_loft_cont(
            sections: &ShapeList,
            solid: bool,
            joints: &[u8],
            smooth: bool,
        ) -> Result<OpOut>;
        fn op_fillet(s: &TopoDS_Shape, edges: &[u32], radius: f64) -> Result<OpOut>;
        fn op_chamfer(s: &TopoDS_Shape, edges: &[u32], distance: f64) -> Result<OpOut>;
        /// Mode 1: two distances (`v2` the second); 2: distance and angle (`v2`
        /// radians). `faces[i]`: the face `edges[i]` measures `d1` on (-1: default).
        fn op_chamfer_two(
            s: &TopoDS_Shape,
            edges: &[u32],
            faces: &[i32],
            mode: u8,
            d1: f64,
            v2: f64,
            flip: bool,
        ) -> Result<OpOut>;
        /// `law`: (position 0..1 along each contour, radius) pairs.
        fn op_fillet_law(s: &TopoDS_Shape, edges: &[u32], law: &[f64]) -> Result<OpOut>;
        fn fillet_law_ends(s: &TopoDS_Shape, edges: &[u32]) -> Result<Vec<P3>>;
        fn op_draft(
            s: &TopoDS_Shape,
            faces: &[u32],
            origin: &P3,
            normal: &P3,
            angle: f64,
        ) -> Result<OpOut>;
        fn op_shell(s: &TopoDS_Shape, faces: &[u32], thickness: f64, tol: f64) -> Result<OpOut>;
        fn shell_check(s: &TopoDS_Shape, faces: &[u32], thickness: f64) -> Result<ShellCheck>;
        fn fillet_check(s: &TopoDS_Shape, edges: &[u32], radius: f64) -> Result<FilletCheck>;
        fn op_thicken(s: &TopoDS_Shape, thickness: f64) -> Result<OpOut>;
        fn op_transform(s: &TopoDS_Shape, m: &[f64]) -> Result<OpOut>;
        fn op_mirror(s: &TopoDS_Shape, origin: &P3, normal: &P3) -> Result<OpOut>;
        fn op_unify(s: &TopoDS_Shape) -> Result<OpOut>;
        fn op_pipe(path: &TopoDS_Shape, r_outer: f64, r_inner: f64) -> Result<OpOut>;
        fn op_boolean(
            op: u8,
            s: &TopoDS_Shape,
            tools: &ShapeList,
            fuzzy: f64,
            parallel: bool,
        ) -> Result<OpOut>;

        // ---- tessellation & measurement
        fn mesh(s: &TopoDS_Shape, linear: f64, angular: f64, parallel: bool) -> Result<MeshOut>;
        fn mesh_fresh(
            s: &TopoDS_Shape,
            linear: f64,
            angular: f64,
            parallel: bool,
        ) -> Result<MeshOut>;
        fn mesh_keep(
            s: &TopoDS_Shape,
            linear: f64,
            angular: f64,
            parallel: bool,
        ) -> Result<MeshOut>;
        /// `mode`: 0 the shape as is, 1 fresh (as `mesh_fresh`), 2 keep (as `mesh_keep`).
        fn mesh_display(s: &TopoDS_Shape, p: &MeshParams, mode: u8) -> Result<MeshOut>;
        fn shape_identity(s: &TopoDS_Shape) -> Vec<u64>;
        fn shape_state_hash(s: &TopoDS_Shape) -> Result<u64>;
        fn mass_props(s: &TopoDS_Shape) -> Result<MassOut>;
        fn mass_props_tol(s: &TopoDS_Shape, volume_eps: f64) -> Result<MassOut>;
        fn volume_only(s: &TopoDS_Shape) -> Result<f64>;
        fn bounding_box(s: &TopoDS_Shape, optimal: bool) -> Result<BBoxOut>;
        fn distance(a: &TopoDS_Shape, b: &TopoDS_Shape) -> Result<DistOut>;

        // ---- validity
        fn check_valid(s: &TopoDS_Shape) -> Result<bool>;
        fn shape_health(s: &TopoDS_Shape) -> Result<ShapeHealthOut>;
        fn fix_shape(s: &TopoDS_Shape, tol: f64) -> Result<SharedPtr<TopoDS_Shape>>;
        fn sew(list: &ShapeList, tol: f64) -> Result<SharedPtr<TopoDS_Shape>>;
        fn solid_from_shell(s: &TopoDS_Shape) -> Result<SharedPtr<TopoDS_Shape>>;

        // ---- drawings
        fn hlr_project(
            s: &TopoDS_Shape,
            dir: &P3,
            xdir: &P3,
            exact: bool,
            deflection: f64,
        ) -> Result<Vec<HlrLineOut>>;
        fn section(s: &TopoDS_Shape, plane: &Ax3, deflection: f64) -> Result<Vec<SectionOut>>;
        fn section_faces(s: &TopoDS_Shape, plane: &Ax3) -> Result<SharedPtr<TopoDS_Shape>>;

        // ---- I/O (paths are UTF-8 file names; the Rust side handles temp files)
        fn step_write(list: &ShapeList, names: &[String], path: &str) -> Result<()>;
        fn step_read(path: &str) -> Result<Vec<NamedShapeOut>>;
        fn iges_write(list: &ShapeList, path: &str) -> Result<()>;
        fn iges_read(path: &str) -> Result<SharedPtr<TopoDS_Shape>>;
        fn brep_write(s: &TopoDS_Shape) -> Result<Vec<u8>>;
        fn brep_read(data: &[u8]) -> Result<SharedPtr<TopoDS_Shape>>;
        fn xde_read(path: &str, format: u8, heal: bool) -> Result<XdeOut>;
        fn xde_write(
            list: &ShapeList,
            nodes: &[XdeWriteNode],
            insts: &[XdeWriteInst],
            format: u8,
            unit: &str,
            path: &str,
        ) -> Result<()>;
        fn shape_located(s: &TopoDS_Shape, m: &[f64]) -> Result<SharedPtr<TopoDS_Shape>>;
        fn brep_write_bin(s: &TopoDS_Shape) -> Result<Vec<u8>>;
        fn brep_read_bin(data: &[u8]) -> Result<SharedPtr<TopoDS_Shape>>;

        // ---- R7-B: sheet metal
        fn sheet_unfold(
            s: &TopoDS_Shape,
            fixed_face: u32,
            frame: &Ax3,
            thickness: f64,
            k_factor: f64,
        ) -> Result<SheetUnfoldOut>;
        fn sheet_wrap(
            faces: &TopoDS_Shape,
            flat: &Ax3,
            bend: &Ax3,
            r_inner: f64,
            thickness: f64,
            r_neutral: f64,
            up: bool,
        ) -> Result<SharedPtr<TopoDS_Shape>>;
        fn release_free_memory() -> bool;

        // ---- R7-E: form features (form.cpp): regions wrapped onto a face, axis-square sweeps.
        fn form_wrap_faces(
            target: &TopoDS_Shape,
            flat: &TopoDS_Shape,
            sketch_normal: &P3,
        ) -> Result<SharedPtr<TopoDS_Shape>>;
        fn form_sweep_binormal(
            profile: &TopoDS_Shape,
            path: &TopoDS_Shape,
            binormal: &P3,
        ) -> Result<SharedPtr<TopoDS_Shape>>;
        // ---- R7-D: direct editing and dome (cpp/direct.cpp, src/direct.rs)
        fn op_defeature(s: &TopoDS_Shape, faces: &[u32]) -> Result<OpOut>;
        fn op_remove_faces(s: &TopoDS_Shape, faces: &[u32], cap: bool) -> Result<OpOut>;
        fn op_offset_faces(s: &TopoDS_Shape, faces: &[u32], offsets: &[f64]) -> Result<OpOut>;
        fn op_offset_solid(s: &TopoDS_Shape, distance: f64, arc_join: bool) -> Result<OpOut>;
        fn op_tilt_face(s: &TopoDS_Shape, face: u32, origin: &P3, normal: &P3) -> Result<OpOut>;
        fn op_replace_face(
            s: &TopoDS_Shape,
            face: u32,
            target: &TopoDS_Shape,
            reach: f64,
        ) -> Result<OpOut>;
        fn make_dome(
            s: &TopoDS_Shape,
            face: u32,
            height: f64,
            elliptical: bool,
            continuous: bool,
            reverse: bool,
        ) -> Result<SharedPtr<TopoDS_Shape>>;
        fn face_extras(s: &TopoDS_Shape) -> Result<Vec<FaceExtra>>;
        fn edge_dihedrals(s: &TopoDS_Shape) -> Result<Vec<f64>>;
    }

    // ---- R7-A: surfaces (cpp/surfaces.cpp, safe API in src/surfaces.rs)

    /// Knit result: the sewn shape (input i = the i-th list item), the free
    /// edges left (indices into the result), and whether it closed.
    struct SurfSewOut {
        op: OpOut,
        free_edges: Vec<u32>,
        shells: u32,
        closed: bool,
        solid: bool,
    }

    /// Nearest point on a surface and the face-oriented normal there.
    #[derive(Debug, Clone, Copy)]
    struct NearestOut {
        point: P3,
        normal: P3,
        distance: f64,
        ok: bool,
    }

    /// Largest curvature (1/mm) whose centre lies in front of / behind the
    /// face normals: an offset that way fails beyond 1/k.
    #[derive(Debug, Clone, Copy)]
    struct CurvOut {
        k_front: f64,
        k_back: f64,
    }

    /// A fill patch and its deviations from the constraints (G0 in mm, G1
    /// in radians, G2 in 1/mm).
    struct FillOut {
        shape: SharedPtr<TopoDS_Shape>,
        g0: f64,
        g1: f64,
        g2: f64,
    }

    unsafe extern "C++" {
        fn surf_free_edges(s: &TopoDS_Shape) -> Result<Vec<u32>>;
        fn surf_sew(list: &ShapeList, tol: f64, solid: bool) -> Result<SurfSewOut>;
        fn surf_regions(s: &TopoDS_Shape, tool: &TopoDS_Shape, tol: f64) -> Result<Vec<u32>>;
        fn surf_nearest(s: &TopoDS_Shape, p: &P3) -> Result<NearestOut>;
        fn surf_inner_point(face: &TopoDS_Shape) -> Result<NearestOut>;
        fn surf_classify(solid: &TopoDS_Shape, p: &P3) -> Result<i8>;
        fn surf_classify_many(solid: &TopoDS_Shape, points: &[P3]) -> Result<Vec<i8>>;
        fn surf_reversed(s: &TopoDS_Shape) -> Result<SharedPtr<TopoDS_Shape>>;
        fn surf_offset(s: &TopoDS_Shape, distance: f64) -> Result<OpOut>;
        fn surf_curvature(s: &TopoDS_Shape) -> Result<CurvOut>;
        fn surf_fill(
            edges: &ShapeList,
            supports: &ShapeList,
            orders: &[u8],
            interior: &ShapeList,
            points: &[P3],
        ) -> Result<FillOut>;
        fn surf_extend(
            face: &TopoDS_Shape,
            edge: &TopoDS_Shape,
            length: f64,
            continuity: u8,
        ) -> Result<SharedPtr<TopoDS_Shape>>;
    }

    // ---- surfacing (cpp/surfacing.cpp, safe API in src/surfacing.rs)

    /// A Coons patch on 2–4 curves, or (closed false, null shape) the
    /// largest gap where the curves fail to meet: between the end of curve
    /// `gap_from` and the start of `gap_to` (indices in the order given).
    struct CoonsOut {
        shape: SharedPtr<TopoDS_Shape>,
        closed: bool,
        gap: f64,
        gap_at: P3,
        gap_from: u32,
        gap_to: u32,
        order: Vec<u32>,
        area: f64,
    }

    /// A matched surface, how far its edge moved (mm) and the stations used.
    struct MatchOut {
        shape: SharedPtr<TopoDS_Shape>,
        moved: f64,
        stations: u32,
    }

    /// A faired surface: measured deviation from the input (mm), the
    /// same-parameter bound it was held to, peak curvature before and after (1/mm).
    struct FairOut {
        shape: SharedPtr<TopoDS_Shape>,
        max_dev: f64,
        avg_dev: f64,
        bound: f64,
        k_before: f64,
        k_after: f64,
        iterations: u32,
    }

    unsafe extern "C++" {
        fn surf_coons(curves: &ShapeList, tol: f64) -> Result<CoonsOut>;
        #[allow(clippy::too_many_arguments)]
        fn surf_blend(
            edge_a: &TopoDS_Shape,
            face_a: &TopoDS_Shape,
            edge_b: &TopoDS_Shape,
            face_b: &TopoDS_Shape,
            order: u8,
            tension_a: f64,
            tension_b: f64,
            stations: u32,
        ) -> Result<SharedPtr<TopoDS_Shape>>;
        fn surf_match(
            face: &TopoDS_Shape,
            edge: &TopoDS_Shape,
            target_edge: &TopoDS_Shape,
            target_face: &TopoDS_Shape,
            order: u8,
            stations: u32,
        ) -> Result<MatchOut>;
        fn surf_fair(face: &TopoDS_Shape, max_dev: f64, keep_rows: u8) -> Result<FairOut>;
        fn surf_untrim(face: &TopoDS_Shape, natural: bool) -> Result<SharedPtr<TopoDS_Shape>>;
        fn surf_reverse_faces(s: &TopoDS_Shape, faces: &[u32]) -> Result<SharedPtr<TopoDS_Shape>>;
        fn surf_grid(points: &[P3], nu: u32, nv: u32) -> Result<SharedPtr<TopoDS_Shape>>;
    }

    // ---------------------------------------------------------------- R7-F: analysis and PMI

    /// A display mesh (as `MeshOut`, without edges) with the exact principal
    /// curvatures at every node: 1/mm, convex positive.
    struct AnalysisMeshOut {
        positions: Vec<f32>,
        normals: Vec<f32>,
        indices: Vec<u32>,
        /// Triples (face index, first index, index count).
        face_ranges: Vec<u32>,
        kmin: Vec<f64>,
        kmax: Vec<f64>,
        /// 0 where the curvature is undefined (a cone apex).
        curvature_ok: Vec<u8>,
    }

    /// The faces on either side of an edge, sampled inside it: 7 numbers per
    /// sample (x, y, z, gap mm, normal angle deg, normal curvature across the
    /// edge on face a and on face b, 1/mm convex positive).
    /// Curvature combs: polyline `i` is `points[offsets[i]..offsets[i+1]]`
    /// (xyz), with a unit tooth direction and a curvature (1/mm) per point.
    struct CombOut {
        offsets: Vec<u32>,
        points: Vec<f64>,
        dirs: Vec<f64>,
        k: Vec<f64>,
    }

    struct ContinuityOut {
        face_a: i64,
        /// -1 for a free edge of a sheet.
        face_b: i64,
        /// The edge is a seam of one closed face.
        seam: bool,
        samples: Vec<f64>,
    }

    /// One semantic PMI item to write. `kind`: 0 dimension, 1 geometric
    /// tolerance, 2 datum. Dimension `subtype`: 0 linear, 1 diameter,
    /// 2 radius, 3 angle, 4 edge length; tolerance `subtype`: gc-drawing's
    /// GdtSymbol order. Targets are face and edge indices of part `body`.
    struct PmiWriteItem {
        kind: u8,
        body: u32,
        faces: Vec<u32>,
        edges: Vec<u32>,
        faces2: Vec<u32>,
        edges2: Vec<u32>,
        subtype: u8,
        value: f64,
        upper: f64,
        lower: f64,
        has_tol: bool,
        zone_diameter: bool,
        /// 0 none, 1 MMC, 2 LMC.
        material: u8,
        datums: Vec<String>,
        /// Datum letter, or the item's label.
        name: String,
        text: P3,
        has_text: bool,
    }

    /// One PMI item read from a STEP file, with the centres of its targets.
    struct PmiReadItem {
        kind: u8,
        type_name: String,
        value: f64,
        upper: f64,
        lower: f64,
        has_tol: bool,
        zone_diameter: bool,
        material: u8,
        name: String,
        datums: Vec<String>,
        first: Vec<f64>,
        first_kinds: Vec<u8>,
        second: Vec<f64>,
        second_kinds: Vec<u8>,
    }

    unsafe extern "C++" {
        include!("gc-occt/cpp/gc_occt.h");

        fn analysis_mesh(s: &TopoDS_Shape, linear: f64, angular: f64) -> Result<AnalysisMeshOut>;
        fn edge_continuity(
            s: &TopoDS_Shape,
            edge_index: u32,
            samples: u32,
        ) -> Result<ContinuityOut>;
        /// `kind` 0: edge `index`'s curve; 1: face `index`'s iso-curves
        /// (`curves` each way), normal curvature along them.
        fn curvature_comb(
            s: &TopoDS_Shape,
            kind: u8,
            index: u32,
            curves: u32,
            samples: u32,
        ) -> Result<CombOut>;
        fn pmi_step_write(
            list: &ShapeList,
            names: &[String],
            items: &[PmiWriteItem],
            path: &str,
        ) -> Result<Vec<String>>;
        fn pmi_step_read(path: &str) -> Result<Vec<PmiReadItem>>;
    }

    // ---- R8-B: modeled threads (threads.cpp)
    unsafe extern "C++" {
        include!("gc-occt/cpp/gc_occt.h");

        fn thread_sweep(
            section: &[f64],
            spine: &[f64],
            axis: &P3,
            tolerance: f64,
            pieces: u32,
        ) -> Result<SharedPtr<TopoDS_Shape>>;
        fn thread_fingerprint(s: &TopoDS_Shape) -> Result<u64>;
    }

    // ---- free-form deform: control cage and lattice warp (deform.cpp, src/deform.rs)

    /// A face's (u, v) box sampled on an `ns` × `nt` grid (index j * ns + i,
    /// i along u), with what borders each side: 0 = u0, 1 = u1, 2 = v0, 3 = v1.
    struct FaceUvOut {
        u0: f64,
        u1: f64,
        v0: f64,
        v1: f64,
        closed_u: bool,
        closed_v: bool,
        /// The outline is the four sides of the patch (no holes, no trimmed outline).
        rectangular: bool,
        reason: String,
        surface: u8,
        ns: u32,
        nt: u32,
        points: Vec<f64>,
        normals: Vec<f64>,
        /// Face index across each side (-1: none, or a seam).
        side_neighbor: Vec<i64>,
        /// Largest angle between the two faces' normals along each side, degrees (-1: none).
        side_crease_deg: Vec<f64>,
        side_neighbor_surface: Vec<u8>,
    }

    struct DeformFaceOut {
        op: OpOut,
        /// The new surface on the check grid (world space).
        check: Vec<f64>,
        /// Per side: largest angle between the new and old normals, degrees (-1: closed side).
        side_gap_deg: Vec<f64>,
        /// Per side: largest change of the curvature across it, 1/mm.
        side_curv_gap: Vec<f64>,
        edge_gap: f64,
    }

    /// kind 0: lattice over the box `origin` + `size`, `nx` × `ny` × `nz`
    /// displacement vectors (index (i * ny + j) * nz + k). kind 1: radial
    /// sources, 7 numbers each (centre, displacement, radius); `profile` 0
    /// cosine, 1 cubic.
    struct WarpField {
        kind: u8,
        origin: P3,
        size: P3,
        nx: u32,
        ny: u32,
        nz: u32,
        moves: Vec<f64>,
        profile: u8,
        /// Faces (indices) the field must leave exactly where they are.
        pins: Vec<u32>,
        /// Distance over which the field rises from 0 at a pin box to full, mm.
        pin_blend: f64,
        /// How far a pin box extends beyond its face's own box, mm.
        pin_margin: f64,
    }

    struct WarpOut {
        op: OpOut,
        max_dev: f64,
        faces_changed: u32,
        refit_ok: bool,
    }

    /// A solid's validity, measured (deform.cpp `deform_solid_check`).
    struct SolidCheckOut {
        /// BRepCheck_Analyzer found no fault.
        valid: bool,
        solids: u32,
        shells: u32,
        /// Edges used by one face only (an open shell).
        free_edges: u32,
        /// Face pairs that cross each other (BRepAlgoAPI_Check, self-interference).
        self_intersections: u32,
        /// Faces whose area is under 1e-6 of the part's (collapsed).
        collapsed_faces: u32,
        volume: f64,
    }

    /// One BRepCheck_Analyzer finding (check.cpp).
    #[derive(Debug, Clone)]
    struct HealthIssueOut {
        kind: String,
        /// 0-based index in the shape's entity map, or -1 if not applicable.
        index: i64,
        status: String,
    }

    /// Comprehensive B-Rep health and Betti topology report (check.cpp).
    #[derive(Debug, Clone)]
    struct ShapeHealthOut {
        valid: bool,
        is_watertight: bool,
        inverted_volume: bool,
        beta0: u32,
        beta1: u32,
        beta2: u32,
        solids: u32,
        shells: u32,
        faces: u32,
        edges: u32,
        vertices: u32,
        open_edges: u32,
        non_manifold_edges: u32,
        max_vertex_tol_mm: f64,
        max_edge_tol_mm: f64,
        volume_mm3: f64,
        area_mm2: f64,
        issues: Vec<HealthIssueOut>,
        total_issues: u32,
    }

    unsafe extern "C++" {
        include!("gc-occt/cpp/gc_occt.h");

        fn deform_face_uv(s: &TopoDS_Shape, face: u32, ns: u32, nt: u32) -> Result<FaceUvOut>;
        #[allow(clippy::too_many_arguments)]
        fn deform_face(
            s: &TopoDS_Shape,
            face: u32,
            ns: u32,
            nt: u32,
            targets: &[f64],
            orders: &[u8],
            cns: u32,
            cnt: u32,
        ) -> Result<DeformFaceOut>;
        fn deform_warp(s: &TopoDS_Shape, field: &WarpField, tolerance: f64) -> Result<WarpOut>;
        fn deform_solid_check(s: &TopoDS_Shape, self_intersection: bool) -> Result<SolidCheckOut>;
    }

    // Thin features (thin.cpp).
    unsafe extern "C++" {
        include!("gc-occt/cpp/gc_occt.h");

        fn thin_wall_2d(
            s: &TopoDS_Shape,
            plane: &Ax3,
            side1: f64,
            side2: f64,
        ) -> Result<SharedPtr<TopoDS_Shape>>;
        /// A sweep (sweep_law.cpp) turning by `twist` radians and scaling
        /// linearly to `scale` along the path; `frenet` for helices.
        fn op_sweep_law(
            profile: &TopoDS_Shape,
            path: &TopoDS_Shape,
            frenet: bool,
            twist: f64,
            scale: f64,
        ) -> Result<OpOut>;
    }

    // ---- exact B-Rep queries (queries.cpp, src/queries.rs)
    #[derive(Debug, Clone, Copy)]
    struct RayHitOut {
        ray_index: u32,
        point: P3,
        t: f64,
        face_index: u32,
        normal: P3,
        u: f64,
        v: f64,
    }

    #[derive(Debug, Clone)]
    struct BoundaryNormalOut {
        on_boundary: bool,
        is_crease: bool,
        distance_mm: f64,
        normals: Vec<P3>,
        face_indices: Vec<u32>,
    }

    #[derive(Debug, Clone, Copy)]
    struct ExactInterferenceOut {
        /// 0 = separate, 1 = touching, 2 = overlapping.
        status: u8,
        overlap_volume_mm3: f64,
        clearance_gap_mm: f64,
    }

    unsafe extern "C++" {
        include!("gc-occt/cpp/gc_occt.h");

        fn query_raycast(
            s: &TopoDS_Shape,
            origins: &[P3],
            dirs: &[P3],
        ) -> Result<Vec<RayHitOut>>;
        fn query_section_area(s: &TopoDS_Shape, origin: &P3, normal: &P3) -> Result<f64>;
        fn query_boundary_normals(
            s: &TopoDS_Shape,
            points: &[P3],
            tol: f64,
        ) -> Result<Vec<BoundaryNormalOut>>;
        fn query_exact_interference(
            a: &TopoDS_Shape,
            b: &TopoDS_Shape,
        ) -> Result<ExactInterferenceOut>;
    }

    // ---- platform solid features (platform_features.cpp, src/platform_features.rs)
    unsafe extern "C++" {
        include!("gc-occt/cpp/gc_occt.h");

        fn make_height_field_slab(
            width: f64,
            depth: f64,
            rows: u32,
            cols: u32,
            heights: &[f64],
        ) -> Result<SharedPtr<TopoDS_Shape>>;
        fn op_full_round_fillet(
            s: &TopoDS_Shape,
            side_a: u32,
            middle: u32,
            side_b: u32,
        ) -> Result<OpOut>;
        fn op_face_fillet(
            s: &TopoDS_Shape,
            face_a: u32,
            face_b: u32,
            radius: f64,
        ) -> Result<OpOut>;
    }
}

pub(crate) use bridge::*;
