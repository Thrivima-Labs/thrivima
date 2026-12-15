# gc-occt

This crate gives exact B-rep geometry to the GraphiCAD server. It is a safe Rust API over OpenCASCADE (OCCT 7.9.3 in the server image; 7.6 still builds), made with `cxx`, and the C++ shim lives in `cpp/`.

**Server-only.** OCCT is LGPL and is linked dynamically. Never make `gc-wasm` depend on this crate. On wasm32 it compiles to an empty library.

**Build requirements.** OCCT development headers and shared libraries. Production runs OCCT 7.9.3, built from source (`deploy/docker/occt.Dockerfile`; copy its `/opt/occt` out, or build OCCT with the same CMake options):

```sh
OCCT_INCLUDE_DIR=/opt/occt/include/opencascade OCCT_LIB_DIR=/opt/occt/lib LD_LIBRARY_PATH=/opt/occt/lib cargo test -p gc-occt
```

Distribution packages (OCCT 7.6) still build and are what CI uses; geometry can differ slightly from production's:

```sh
sudo apt install libocct-foundation-dev libocct-modeling-algorithms-dev \
  libocct-modeling-data-dev libocct-data-exchange-dev
```

The defaults are `/usr/include/opencascade` and the system library path. Override them with `OCCT_INCLUDE_DIR` and `OCCT_LIB_DIR`. `build.rs` reads the version from `Standard_Version.hxx` and links the data-exchange toolkits that version has (7.8 merged the STEP and IGES ones into `TKDESTEP` and `TKDEIGES`).

## API

- Vectors are `[f64; 3]` (`Vec3`).
- Angles are in radians, except in the `scad` module, which follows OpenSCAD and uses degrees.
- Every fallible call returns `Result<_, OcctError>`. OCCT exceptions are caught and never crash the process.

### Core types

| Item | Notes |
|---|---|
| `Shape` | Clonable `shared_ptr<TopoDS_Shape>`. Shapes are immutable, and the type is `!Send`. Methods: `null()`, `is_null()`, `shape_type() -> ShapeType`, `is_same(&Shape)`, `compound(&[Shape])`. |
| `Frame { origin, z, x }` | Coordinate frame. Constructors: `Frame::world()`, `Frame::new(origin, z)`, `Frame::with_x(origin, z, x)`. |
| `OcctError` | Variants: `Occt { kind, message }`, `Failed`, `InvalidInput`, `Unsupported`, `Io`, `Cxx`. |

### Primitives and profiles

| Signature | Notes |
|---|---|
| `Shape::cuboid(origin, size)` | Axis-aligned box from its min corner. |
| `Shape::box_at(&Frame, size)` | Box in a frame. |
| `Shape::cylinder(r, h, Option<&Frame>)` | |
| `Shape::cone(r1, r2, h, Option<&Frame>)` | |
| `Shape::sphere(center, r)` | |
| `Shape::torus(R, r, Option<&Frame>)` | |
| `Shape::point(p)` | |
| `Shape::polyline(&[Vec3], closed)` | Wire. |
| `Shape::polyhedron(&[Vec3], &[Vec<u32>])` | Polyhedral solid with shared edges, so no sewing is needed. |
| `Shape::faces_from_wires(&Shape)` | |
| `shape.outer_wire()` | |
| `Profile::new(frame).with_loop(Vec<Segment>)` | Also `.with_polygon(&[[u, v]])`, `.with_rect(min, max)` and `.with_circle(c, r)`. Finish with `.face()` or `.wires()`. The first loop is the outer one and the others are holes. Loop direction does not matter. |
| `Segment` | `Line { from, to }`, `Arc3 { start, mid, end }`, `ArcCenter { center, start, end, ccw }`, `Circle { center, radius }` |

### Features

Every feature returns `OpResult { shape, history, first_faces, last_faces, repair }`. `repair` says how a failed default run was repaired (only `shell` so far).

| Signature | Notes |
|---|---|
| `extrude(v)` | Blind extrusion along `v`. |
| `extrude_symmetric(v)` | Extrudes half of `v` each way. |
| `extrude_draft(height, angle)` | Extrusion with draft. |
| `revolve(origin, dir, angle)` | |
| `sweep(&path, SweepMode)` | Modes: `CorrectedFrenet`, `Frenet`, `Fixed`, `Discrete`. |
| `Shape::loft(&[sections], solid, ruled)` | Sections can be wires, faces, edges, or vertices at either end. |
| `fillet(&[edge], r)` | On failure, `fillet_diagnosis(&[edge], r, find_max)` names the edges OCCT could not blend and why (faulty contours, or edges tried one by one) and bisects for the largest radius that works. |
| `chamfer(&[edge], d)` | |
| `shell(&[face], thickness)` | Positive thickness grows the wall inwards. When OCCT's join offset fails, tries face-by-face thickening (only where the kept faces are tangent and the opening square to them), complete intersection mode, then ShapeFix + SameParameter; a repaired result must be one valid solid with less volume than the part (inward) whose faces do not run through each other. `shell_diagnosis(&[face], t, find_max)` finds OCCT's pre-check finding, the face curving tighter than the wall, apexes, the sharpest crease between kept faces and the largest thickness that works. |
| `thicken(t)` | |
| `transform(&[f64; 16])` | Row-major matrix. Uses `gp_Trsf` for similarities, otherwise `gp_GTrsf`. |
| `mirror(origin, normal)` | |

Helpers that return a plain `Shape`:

- `translated(v)`
- `rotated(origin, dir, angle)`
- `linear_pattern(step, count, fuse)`
- `circular_pattern(origin, dir, count, total_angle, fuse)`
- `unify()`
- `offset_2d(d, round)`
- free functions `ops::rotation_matrix` and `ops::translation_matrix`

### Booleans

| Signature | Notes |
|---|---|
| `boolean(BooleanOp, &[tools], &BooleanOptions { fuzzy, parallel })` | Ops: `Fuse`, `Cut`, `Common`, `Split`. |
| `fuse(&[tools])`, `cut(..)`, `common(..)`, `split(..)` | Shorthands. |

### History

- `history.inputs[k].faces[i]` / `.edges[i]` is an `ElementHistory { modified, generated_faces, generated_edges, deleted, unchanged }`.
- `ElementHistory::status()` returns `ElementStatus`.
- `History::face(k, i)` and `History::edge(k, i)` look up a record.
- `History::face_origins(result_face)` returns the `Origin`s of a result face.

### Topology

Indices are stable for a given shape. They follow `TopExp::MapShapes` order and are 0-based.

| Signature | Notes |
|---|---|
| `count(TopoKind)` | |
| `sub_shape(kind, i)`, `face(i)`, `edge(i)`, `vertex(i)` | |
| `faces() -> Vec<FaceDescriptor>` | Surface type, area, centroid, normal, axis, radius, minor radius or semi-angle, bbox, `reversed`. |
| `edges() -> Vec<EdgeDescriptor>` | Curve type, length, start/end/mid, circle (centre, axis, radius), direction, `closed`, `degenerated`. |
| `vertices() -> Vec<Vec3>` | |
| `adjacent(from, i, to)` | |
| `edges_of_face(f)`, `faces_of_edge(e)` | |

### Tessellation

| Signature | Notes |
|---|---|
| `mesh(linear, angular) -> Mesh` | Parallel `BRepMesh`. |
| `Mesh` | Fields: `positions`, `normals`, `indices`, `face_ranges: Vec<(face, start, count)>`, `edges: Vec<EdgePolyline { edge_index, points }>`. Methods: `face_of_triangle(t)`, `to_stl()`. |
| `to_stl(linear, angular) -> Vec<u8>` | Binary STL. |

### Measurement

| Signature | Notes |
|---|---|
| `mass_properties()`, `volume()`, `area()`, `center_of_mass()` | |
| `bounding_box()` | Tight box (`AddOptimal`). |
| `bounding_box_fast()` | |
| `distance_to(&Shape) -> Distance { distance, point_on_a, point_on_b }` | |
| `distance_to_point(p)`, `face_distance_to_point(f, p)`, `edge_distance_to_point(e, p)` | |

### Validity

| Signature | Notes |
|---|---|
| `is_valid()` | Uses `BRepCheck_Analyzer`. |
| `fix(tol)` | Uses `ShapeFix_Shape`. |
| `Shape::sew(&[faces], tol)` | |
| `solid_from_shell()` | |

### Drawings

| Signature | Notes |
|---|---|
| `hlr_project(view_dir, up_dir, exact) -> HlrResult` | `HlrResult { visible, hidden: HlrSet { sharp, smooth, sewn, outline }, x_axis, y_axis }`. Each line is an `HlrLine { points: Vec<[f64; 2]>, source_edge: Option<u32> }`. `exact` uses `HLRBRep_Algo`; otherwise `HLRBRep_PolyAlgo`. |
| `hlr_project_with(.., deflection)` | Same, with an explicit deflection. |
| `section(&plane) -> Vec<SectionWire { closed, length, points }>` | |
| `section_with(.., deflection)` | |
| `section_faces(&plane)` | Section as planar faces. |

### I/O

Free functions in the `io` module:

- `io::write_step(&[NamedShape])` (AP214, product names)
- `io::read_step(bytes) -> Vec<NamedShape>`
- `io::write_step_file(path, ..)`
- `io::read_step_file(path)`
- `io::write_iges(&[Shape])`
- `io::read_iges(bytes)`
- file variants of the IGES functions

Methods on `Shape`:

- `to_step(Option<name>)`
- `Shape::from_step(bytes)`
- `to_iges()`
- `Shape::from_iges(bytes)`
- `to_brep()` / `Shape::from_brep(bytes)`: native, lossless, and index-stable

### OpenSCAD

Behind the `scad` feature, which is on by default:

- `scad::to_shape(&gc_scad::csg::Node) -> Shape`. Returns the null shape when the tree is empty.
- `scad::convert(&Node, &ScadOptions) -> ScadGeometry`. `ScadGeometry` is one of `Empty`, `Planar(Shape)` or `Solid(Shape)`.

The module docs list which CSG nodes have exact conversions. The rest return `OcctError::Unsupported`.

## Tests

```sh
cargo test -p gc-occt
cargo clippy -p gc-occt --all-targets
```
