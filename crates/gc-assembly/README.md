# gc-assembly

This crate holds the assembly data model, the mate solver (LM with sparse normal equations, limits, relations, drag, animation and DOF analysis), exploded views and interference checks.

```rust
let r = gc_assembly::solve(&asm);                                           // SolveResult
let r = gc_assembly::drag(&asm, "arm", &DragTarget::Point { grab, target }, false)?;
let r = gc_assembly::animate_mate(&asm, "hinge", 45.0)?;                     // primary DOF
let r = gc_assembly::animate_mate_dof(&asm, "cyl", Some(Dof::Rz), 90.0, &SolveOptions::default())?;
let r = gc_assembly::animate_mates(&asm, &[("j1".into(), None, 30.0), ("j2".into(), Some(Dof::Rz), 45.0)], &opts)?;
let asm2 = gc_assembly::apply_result(&asm, &r);                              // write transforms back
let t = gc_assembly::exploded_transforms(&asm, 1.5);                         // {id: [16]}
let clashes = gc_assembly::interference::interference(&meshes, &Default::default());
let set = CollisionSet::from_shared([(id, Arc::new(Geometry::new(&pos, &idx)?), transform), …]);
let contacts = set.contacts(0.2);                                            // touching or overlapping pairs
```

The crate is `wasm32-unknown-unknown` clean: no threads and no I/O. The `interference` feature, on by default, pulls in `parry3d-f64` (Apache-2.0).

## Conventions

- **Units:** lengths in mm, angles in degrees at the API. Internally the solver uses radians.
- **Transform:** 16 numbers, row-major 4×4, mapping instance (part) coordinates to assembly coordinates. Translation is at indices 3, 7 and 11.
- **Optional fields:** every field below that has a default may be omitted in the input JSON.

## JSON: `Assembly` (input)

```jsonc
{
  "instances": [
    { "id": "base", "name": "Base", "kind": "part",            // "part" | "assembly" (sub-assembly = rigid)
      "source": { "document": "d1", "tab": "ps1", "part": "JHD",
                  "configuration": "long", "version": "v12" },  // configuration/version optional
      "transform": [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1],       // default identity
      "fixed": true, "suppressed": false, "hidden": false, "folder": "f1" }
  ],
  "connectors": [                                               // frames in the instance's coordinates
    { "id": "c1", "instance": "base", "origin": [0,0,20],
      "x_axis": [1,0,0], "z_axis": [0,0,1],                     // defaults: x=[1,0,0], z=[0,0,1]
      "attach": { "ref": "face:F3", "snap": "circle",            // optional, see below
                  "edge": "edge:E7", "end": 0, "flip": false },
      "ref": "face:F3" }                                        // optional, see below
  ],
  "mates": [
    { "id": "m1", "name": "Hinge", "kind": "revolute",
      "a": "c1", "b": "c2",            // connector ids; a is the reference frame
      "c": "c3",                       // width only (optional)
      "offset": [0,0,0],               // mm, in a's frame (distance: offset[2] is the distance)
      "angle_offset": 0,               // deg about a's z (angle: the angle between z axes)
      "flip": false,                   // reverse the primary (z) axis
      "limits": [ { "dof": "rz", "min": -90, "max": 90 } ],   // min/max optional (deg or mm)
      "suppressed": false }
  ],
  "relations": [
    { "id": "r1", "kind": { "type": "gear", "ratio": 2 }, "mate_a": "m1", "mate_b": "m2", "reverse": true },
    { "id": "r2", "kind": { "type": "rack_pinion", "distance_per_rev": 62.83 }, "mate_a": "pinion", "mate_b": "rack" },
    { "id": "r3", "kind": { "type": "screw", "pitch": 1.5 }, "mate_a": "cyl" },
    { "id": "r4", "kind": { "type": "linear", "ratio": 0.5 }, "mate_a": "s1", "mate_b": "s2" },
    { "id": "r5", "kind": { "type": "belt", "ratio": 0.5, "teeth": [20, 40] },  // teeth optional
      "mate_a": "drive", "mate_b": "idler" }
  ],
  "groups":  [ { "id": "g1", "name": "Weldment", "instances": ["a", "b"], "suppressed": false } ],
  "folders": [ { "id": "f1", "name": "Fasteners", "parent": null } ],
  "display_states": [ { "id": "ds1", "name": "Internals", "hidden": ["cover"], "transparent": ["housing"] } ],
  "explode_steps": [
    { "id": "e1", "instances": ["cover"], "translate": [0,0,50],
      "rotate_axis": [1,0,0], "rotate_angle": 30, "rotate_origin": [0,0,0] }   // rotation optional
  ]
}
```

Mate `kind` values:

- `fastened`, `revolute`, `slider`, `cylindrical`, `pin_slot`, `planar`, `ball`
- `parallel`, `universal`, `tangent`, `width`, `coincident`, `concentric`
- `distance`, `angle`, `perpendicular`, `lock`

DOF names: `tx`, `ty`, `tz`, `rx`, `ry`, `rz`.

Which DOF each kind leaves free, and which can be measured, limited, animated and coupled by relations, is in the ADR's table. In short:

| Kind | Measurable DOF |
|---|---|
| revolute | `rz` |
| slider | `tz` |
| cylindrical, concentric | `tz`, `rz` |
| pin_slot | `rz`, `tx` |
| planar | `tx`, `ty`, `rz` |
| parallel | `tx`, `ty`, `tz`, `rz` |
| tangent | `tx`, `ty` |

The first DOF listed is the primary one, used by `animate_mate`.

Relations act on changes from the pose you pass in, which is the reference state.

**Relation direction.** `gear` and `belt` both compute θb − θb₀ = s·ratio·(θa − θa₀), with s = −1 when `reverse` is set. Each angle is measured about its own mate's z axis (A′), so with both mate axes pointing the same way:

- neither implies a reversal. An external gear pair counter-rotates, so the UI should create gears with `reverse: true`; a belt or chain (and an internal gear) leaves `reverse` off.
- `ratio` = driver teeth / driven teeth (`mate_a` drives), so θ_driven = ratio·θ_driver. `belt.teeth` = [driver, driven] is kept for display only; the solver reads `ratio`.

**Connector references (`attach`, `ref`).** Both are pass-through: the solver never reads them, and Rust code that round-trips an `Assembly` keeps them.

- `attach` is the full recipe the web client writes: `ref` (a `face:…` or `edge:…` of the instance's part), `snap` (`center`, `edge`, `vertex`, `circle` or `axis`), `edge` (the edge a face snap used), `end` (0/1, which end of `edge` a vertex snap used) `flip` (z reversed relative to the inferred frame) and `offset` (mm along the inferred frame's x, y, z, applied before the flip). Defaults are omitted. The web client (`apps/web/src/tabs/assembly/connectorAttach.ts`) resolves it after every rebuild; the MCP's `add_mate_connector` and `add_mate` write it too (with `flip` and `offset`), so both follow design changes.
- `ref` alone (written by tools that don't build a recipe, such as the MCP tools) is resolved by the client with its default inference.
- In both cases the client resolves the reference against the part's current faces and writes the result into `origin`/`x_axis`/`z_axis`, which stay the stored fallback when the reference no longer resolves.

## JSON: `SolveResult` (output of solve / drag / animate)

```jsonc
{
  "status": "under_constrained",   // under_constrained | fully_constrained | over_constrained | conflicting | solved (no analysis)
  "dof": 1,                        // whole assembly (0 when not analysed)
  "transforms": { "arm": [16 numbers], "base": [16 numbers] },   // every instance, solved
  "instance_dof": { "arm": 1, "base": 0 },                       // active instances; empty when not analysed
  "instance_local_dof": { "arm": 1, "base": 0 },                 // same keys; see below
  "mates": [
    { "id": "m1",
      "status": "satisfied",       // satisfied | unsatisfied | redundant | suppressed | invalid
      "residual": 0.0,             // max |residual| (mm / rad)
      "values": [ { "dof": "rz", "value": 0.0 } ],   // current measurable values (deg / mm)
      "at_limit": ["rz"],          // omitted when empty
      "message": "unknown connector `x`" }           // omitted unless suppressed/invalid
  ],
  "relations": [ { "id": "r1", "status": "satisfied", "residual": 0.0 } ],
  "max_residual": 0.0,
  "iterations": 3,
  "warnings": []
}
```

`instance_dof` is the rank of an instance's motion through the whole chain: a gripper jaw at the end of a 6-joint arm reports 6 (or 7 with its own slider). `instance_local_dof` is what the instance does on its own joint(s): bodies that still reach a fixed part when this one is taken out are held still, bodies that only hang off it (its children) move with it, and mate-DOF variables of limits/relations stay free. So every link of a serial chain reports its own joint (1 for a revolute), an unmated part 6, a fixed part 0, a crank in a closed four-bar 0 (it can't move with the rest of the loop held). Relations are left out: a joint driven through a gear or belt still reports its own rotation, since the readout says what the instance's mates leave it. In an assembly with nothing fixed (and no relations) it equals `instance_dof`. Missing in old results: it defaults to empty.

## wasm entry points (`gc-wasm`)

| Function | Arguments | Returns |
|---|---|---|
| `assembly_solve` | `assembly_json` | `SolveResult` JSON or `{ "error": "..." }` |
| `assembly_drag` | `assembly_json, instance, target_json, analyse` | `SolveResult` JSON |
| `assembly_animate` | `assembly_json, mate, value` | `SolveResult` JSON (drives the primary DOF; for `distance`/`angle` mates it sets the distance/angle) |
| `assembly_animate_dof` | `assembly_json, mate, dof, value` | `SolveResult` JSON |
| `assembly_drive` | `assembly_json, drives_json` | `SolveResult` JSON; drives every listed mate DOF in one solve (joint sliders, named poses) |
| `assembly_explode` | `assembly_json, t` | `{ id: [16] }`; `t` ∈ [0, steps]; step i plays over [i, i+1] |
| `assembly_interference` | `request_json, positions: Float64Array, indices: Uint32Array` | see below; **only with the `interference` feature** |

`target_json` for drag accepts any of:

- a 16-number transform (the desired instance transform)
- `{ "grab": [x,y,z] (instance coordinates), "target": [x,y,z] (assembly coordinates) }`
- a tagged `{ "type": "point", ... }` or `{ "type": "transform", "transform": [...] }`

Pass `analyse: false` while the mouse moves and `true` on release.

`drives_json` for `assembly_drive` is `[{ "mate": "m1", "dof": "rz", "value": 30 }]` (`dof` optional: the primary DOF; degrees or mm; limits clamp; rotations take the shortest way from the input pose; for `distance`/`angle` mates without `dof` the value sets the distance/angle). That skips the DOF analysis, as an animation frame should; pass `{ "drives": [...], "analyse": true }` to get it. A later entry for the same mate DOF wins. On a 266-instance arm in 7 rigid groups with 6 limited revolutes, one call takes about 1 ms natively (release); nothing in compile or solve is quadratic in instances.

**Interference in the browser: `gc-wasm-interference`.** A separate wasm module, loaded lazily in a Web Worker by `apps/web/src/kernel/interference.ts` (use `checkInterference` from there). Each distinct mesh is sent once under a geometry key and its BVH is cached; later checks send only ids and transforms:

| Function | Arguments | Returns |
|---|---|---|
| `geometry_add` | `key, positions: Float32Array (part mm), indices: Uint32Array` (empty = triangle soup) | triangle count (0 = unusable, key unset) |
| `geometry_has` / `geometry_remove` / `geometry_clear` | `key` / `key` / none | |
| `check` | `request_json` | see below |

```jsonc
// request
{ "instances": [ { "id": "a", "geometry": "part-key", "transform": [16] } ],
  "clashes": true,                       // default true
  "contacts": 0.2,                       // contact tolerance mm; omitted = no contact pass
  "options": { "resolution": 16, "tolerance": 0.02 },   // clash options; defaults shown
  "pairs": [["a", "b"]] }                // optional: only these pairs (a selection)
// response
{ "clashes":  [ { "a": "a", "b": "b", "volume_estimate": 200.0, "penetration_depth": 2.0, "point": [9,5,5] } ],
  "contacts": [ { "a": "a", "b": "c", "distance": 0.0, "overlap": false, "depth": 0.0 } ],
  "missing": ["key"],                    // geometry keys never added (instances skipped); omitted when empty
  "ms": 12.0 }
```

- The default clash tolerance in `check` is `TOUCH_TOLERANCE` = 0.02 mm: faces that touch, and a faceted pin in a faceted hole of the same size (the surfaces cross by the chord sag), are not clashes.
- A contact is any pair within `contacts` mm: `distance` is the closest surface distance (0 when the surfaces cross or one solid contains the other); `overlap` is the clash test at 0.02 mm on a coarse (8³) grid, and `depth` its penetration depth (0 without overlap).
- Clash sampling is coarse to fine: an 8³ grid first, the full `resolution` grid only for pairs where it finds overlap (for the volume), and vertex depth for crossings thinner than the grid. A sample outside a solid at distance D skips every sample within D along the scan (exact).
- The broad phase is a sweep over world bounding boxes (grown by the contact tolerance).

**Interference in `gc-wasm` (opt-in, legacy).** The default `gc-wasm` build omits it. With the wasm name section kept, parry pushes the bundle past the 2 MiB budget (2553 KiB). To enable it, build `gc-wasm` with `--features interference`, ideally together with `wasm-bindgen --remove-name-section` (about 1.6 MiB total). Request and response:

```jsonc
// request_json
{ "meshes": [ { "id": "a", "positions": [start, len], "indices": [start, len], "transform": [16] } ],
  "options": { "resolution": 16, "tolerance": 0.0001 },     // optional
  "clearance": [["a", "b"]] }                                // optional pairs to measure
// response
{ "clashes": [ { "a": "a", "b": "b", "volume_estimate": 200.0, "penetration_depth": 2.0, "point": [9,5,5] } ],
  "clearance": [ { "a": "a", "b": "b", "distance": 3.0, "point_a": [...], "point_b": [...] } ] }
```

- Meshes must be closed and outward-oriented for volume and depth estimates. Open meshes only report surface crossings, with volume 0.
- Faces that touch within `tolerance` are not clashes.
