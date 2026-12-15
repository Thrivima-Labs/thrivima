# Electronics in the mechanical design

A PCB comes into an assembly as an instance, gets an enclosure generated around it, and the panels a laser shop needs go out as DXF. Everything runs on the server (crate `gc-electronics`, endpoint `POST /documents/{id}/branches/{b}/electronics`), from the **Board & enclosure** panel of the Assembly tab (toolbar, or Ctrl+K) or from MCP (`import_board`, `generate_enclosure`, `list_apertures`, `check_enclosure`, `export_panel_dxf`, `list_boards`).

The generated enclosure is an ordinary Component: planes, sketches and extrudes, with nothing special about the bodies. Edit it like any other model.

## The board's frame

A board keeps the coordinate frame it came in:

- x and y are those of the outline DXF (or the STEP file), not re-centred.
- z = `bottom_z` (0 unless the sidecar says otherwise) is the board's underside; its top surface is `bottom_z + thickness`.
- The edges are named by direction: **north** is +y, **south** −y, **east** +x, **west** −x (also accepted: top/bottom/left/right, +y/−y/+x/−x).

The instance's transform maps that frame into the assembly. By default it is the identity: the board's frame is the assembly's. Mount it elsewhere with a placement (below).

## The sidecar (`graphicad-board/1`)

A small JSON file next to the outline DXF. Lengths are in millimetres unless `units` says `in` or `mil`; unknown keys are refused (a typo such as `heigth` is an error, not silently ignored); every problem found is reported at once.

```json
{
  "format": "graphicad-board/1",
  "name": "Synthetic board",
  "thickness": 1.6,
  "mounting_holes": [{ "x": 3.5, "y": 3.5, "diameter": 3.2 }],
  "connectors": [
    { "id": "usb", "name": "USB-C", "kind": "usb", "edge": "west", "position": 20,
      "width": 9, "height": 3.3, "z": 0, "depth": 7.5, "overhang": 0.8 }
  ],
  "components": [
    { "name": "C1", "x": 18, "y": 30, "size": [6, 6], "rotation": 0, "height": 9 }
  ]
}
```

| Key | Meaning |
|---|---|
| `format` | `graphicad-board/1` (optional; refused when it names another format) |
| `name` | Board name (default `Board`, or the file's) |
| `units` | `mm` (default), `in`, `mil`. Scales every length here and in the outline DXF |
| `thickness` | Board thickness, default 1.6 |
| `bottom_z` | z of the board's underside in its frame, default 0 |
| `outline` | Closed outline as `[[x, y], …]`; optional when an outline DXF is given |
| `size`, `origin` | A rectangular board: `[w, h]` from `origin` (default `[0, 0]`) |
| `mounting_holes` | `{x, y, diameter}` each. When absent, circles of 1.5 to 8 mm in the outline DXF are the mounting holes |
| `connectors[].id` | Unique id |
| `connectors[].edge` | The board edge it faces: `north`, `south`, `east`, `west` |
| `connectors[].position` | Centre along that edge, a coordinate of the board frame (x for north and south, y for east and west) |
| `connectors[].width`, `height` | The connector body's width along the edge and its height: the opening's size |
| `connectors[].z` | Bottom of the connector above the board's **top** surface (default 0; negative for a part on the underside) |
| `connectors[].depth` | How far the body reaches into the board from the edge (default 8) |
| `connectors[].overhang` | How far the body sticks out past the board edge (default 0) |
| `connectors[].kind`, `name` | Labels |
| `components[]` | `name`, `x`, `y` (centre), `size` `[w, d]`, `rotation` (degrees, default 0), `height` above the board's top surface |

The tallest connector or component sets the lid's height; component footprints and heights feed the clearance checks.

The outline DXF is ASCII DXF: `LINE`, `ARC`, `LWPOLYLINE` (with bulges) and `POLYLINE` are chained into closed loops and the largest is the outline (other loops are cutouts); `CIRCLE`s are mounting-hole candidates. A DXF whose pieces do not close into a loop is refused with the gap size.

## Importing

- **Outline DXF + sidecar** — a Component `Board: <name>` is built from ordinary features: the board outline with its holes extruded by the thickness, then a block per connector and component at the sidecar's heights. One instance.
- **STEP** — a Component with one Import feature; one assembly instance per body, held in a rigid group so the board moves as one and its parts are not compared with each other. The sidecar is optional: connectors and component heights come from it; without `outline` or `size`, the outline is the bounding rectangle of the widest body (a warning says so; a STEP that fuses the parts into the board makes this rectangle include connector overhangs, so give `outline` or an outline DXF for the exact shape).

**Placement** (`mount`): none (frame = assembly frame); `position` `[x, y, z]` with `rotation_z`; or on a face: `origin` (a point on the face) and `normal` (its outward normal), `x_axis` (which way the board's x points), `offset` (gap) and `flip` (hang from the face). The board's underside goes on the face, its z axis along the normal. `anchor: "center"` puts the board's centre, not its frame origin, on the point. `transform` takes a 4×4 matrix directly. MCP can name the face: `mount_face: {instance, face}`.

**Pinned version.** The record stored in the assembly's `boards` collection pins every file the board came from by content hash (STEP, outline, sidecar), with when it was imported (and the document version, when the caller passes `version`). Files are stored in the document, so the pin cannot change under the board. `list_boards` / the Board section compare the pins with the document's stored files, the way a derived part checks its source: a **different file of the same name stored since** is `newer` ("source moved"), a pinned file that is gone is `missing`. A sidecar given inline is pinned by its hash and has nothing to move. Import the new file to take it.

## The enclosure generator

A two-part enclosure, base and lid, in the board's frame (the parts go into the assembly with the board's transform, so they fit it exactly). The shell is the board outline offset by `clearance` and then `wall` (mitred corners keep a rectangular board four lines; `round_corners` tessellates them).

| Parameter | Default | |
|---|---|---|
| `wall` | 2 | wall thickness |
| `floor` | 2 | floor thickness |
| `lid_thickness` | 2 | lid plate |
| `clearance` | 1 | board edge to the inside of the wall |
| `clearance_above` | 2 | tallest component to the lid's underside |
| `standoff_height` | 4 | floor to the board's underside |
| `standoff_diameter` | 6 | |
| `pilot_diameter`, `pilot_depth` | 2.5, 6 | pilot hole for a self-tapping M3; the depth is kept 0.8 mm clear of the floor's underside (a warning says when it was cut short) |
| `screw_clearance` | 3.4 | clearance hole through the lid boss |
| `boss_diameter` | 7 | lid screw boss |
| `lip_height`, `lip_thickness`, `lip_clearance` | 2, 1, 0.2 | the lid's lip and its fit gap in the base |
| `aperture_clearance` | 0.4 | added around each connector, each side |
| `vents` | none | `{count, slot_width, slot_length, pitch, along_x}`: slots through the lid, centred; slots that would reach the lip or a screw boss are left out and reported |
| `cable_passes` | none | `[{id, edge, position, diameter, z}]` round holes through a wall |
| `tab_id`, `tab_name` | `enclosure`, Enclosure | the Component; an existing one with that id is replaced |

Parameters are validated with their ranges (`wall: 0.1 is not between 0.8 and 10 mm`); a standoff that would stick out through the outer wall is refused with the hole it is at.

### Features it creates

All in one Component; ids start `enc_`. The result's `features` lists them with what each is for.

| Part | Features |
|---|---|
| reference | Seven planes: floor level, standoff base, board underside, board top, lid lip bottom, lid underside, lid top |
| base | **Base outline** sketch (outside and inside of the wall) → **Base walls** extrude (new body) → **Base floor** extrude |
| base | **Standoffs** sketch + extrude (a circle per mounting hole, floor to the board's underside) → **Pilot holes** sketch + extrude (remove) |
| base | per wall with openings: a wall plane, **Openings** sketch + extrude (remove): the connectors and cable pass-throughs on that wall |
| lid | **Lid lip** sketch + extrude (new body) → **Lid plate** sketch + extrude → **Screw bosses** sketch + extrude (aligned with the standoffs, down to the board's top) → **Screw holes** sketch + extrude (remove) → **Vents** sketch + extrude (remove, when asked for) |

The bodies are named Enclosure base and Enclosure lid; every cut is scoped to its own body. Generating again deletes and recreates the Component: to keep hand edits, copy the Component first, or edit instead of regenerating.

## Apertures

Each connector's opening is projected onto the wall in front of it: found by walking from the connector's edge point through the cavity outline and the outer outline, so notched and chamfered boards work. The rectangle is `width + 2 × aperture_clearance` by `height + 2 × aperture_clearance`, centred on `position` and on `z`. Each aperture has a status:

- **ok** — cut.
- **blocked** — still cut, but check it: the wall in front is angled or a corner (not square within about 20°); the opening runs past the straight part of the wall; another part of the board is in front of the connector; the opening would cut into a standoff or screw boss; it reaches below the floor level or above the top of the wall.
- **outside** — the connector is not on the board outline: `position` is not on the board at all, or its body hangs off the end of the edge. No opening is cut.

`list_apertures` / the Enclosure section's *Show openings* report these before anything is built; `generate_enclosure` reports them in `report.blocked` and `report.outside`.

## Checks

- **Clearance** (`check`): from the sidecar's heights, every component closer than `min_wall` (0.5 mm) to a wall or to a lid screw boss, outside the cavity, or closer than `min_lid` (0.5 mm) to the lid; connectors against the lid and the screw bosses, and a connector that sticks out further than the wall's outside.
- **Board against enclosure** uses the assembly's own interference check on the board's instances and the enclosure's: the Interference panel in the app (the button runs it on the board and enclosure instances), `check_interference` in MCP (`generate_enclosure` runs it after saving; `check_enclosure` too).

## Panel export

`export_panel`: the **lid** (seen from above: screw holes and vents) or a **wall** by its edge (seen from outside, bottom edge down: connector openings and cable holes). A DXF (R12 ASCII, millimetres, origin at the lower left) with layers `CUT` (outline and openings), `LABELS` (opening names, not to be cut) and `NOTES`; and a cut list (JSON, and CSV `panel,item,feature,shape,x_mm,y_mm,width_mm,height_mm,diameter_mm,perimeter_mm`) with the material thickness, every cut's centre and size, and the total cut length. In the app: Download DXF and cut list. In MCP: `path` writes the DXF and `<name>.csv` next to it; without `path` (or on the hosted endpoint) both come back as text.

## REST

`POST /documents/{id}/branches/{b}/electronics`, body `{action, …}`:

| action | |
|---|---|
| `boards` | boards, pinned files, `source_moved`, enclosures |
| `import_board` | `step`/`outline`/`sidecar_file` `{hash}` (files uploaded to `/documents/{id}/blobs` first) or an inline `sidecar` object; `name`, `mount`, `version`, `dry_run` |
| `generate_enclosure` | `board`, `params`, `dry_run` |
| `list_apertures`, `check`, `export_panel` | `board`, `params` (default: the stored enclosure's), `limits`, `panel`, `labels` |

`import_board` and `generate_enclosure` apply the change to a copy of the document, rebuild the Component it creates, and refuse it (400, nothing saved) when a feature does not rebuild; otherwise they save one undoable change. `dry_run: true` does the same checks and saves nothing.

## Not done

- The panel's placement takes a face's point and normal as numbers; only MCP resolves a face reference (`mount_face`).
- Cable pass-throughs are set through MCP/REST, not in the panel.
- Re-importing a moved source creates a new board; it does not repoint the existing one.
- Walls are straight cuts: an opening is not drafted or filleted, and a wall panel of a rounded or notched shell is its bounding rectangle.
- No snap-fits or lid hinges; the lid is held by screws only.
- The sidecar is written by hand or by a script from the EDA export; there is no KiCad or Altium reader.
