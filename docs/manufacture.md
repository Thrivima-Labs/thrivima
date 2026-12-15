# Manufacturing hand-off

What a shop or a printer needs from the model: a cut list of the flat parts, those parts nested on stock sheets with the DXF files a laser shop cuts from, the cut list of an extrusion frame, a 3D-print check, and step-by-step assembly instructions. The app has it as **Manufacturing hand-off…** (command palette: *Cut list and nesting*, *Frame cut list*, *3D print check*, *Assembly instructions*); MCP has the same as `cut_list`, `nest_sheets`, `frame_cut_list`, `print_check` and `instructions_pdf`. Both run the same code, `packages/ai-core/src/manufacture/`, so a number in the dialog is the number the tool returns.

It reads the document as the server rebuilds it (flat patterns, frame members and meshes come from the exact kernel), so it needs a server. It never changes the document.

## Cut list (`cut_list`)

A flat part is one of:

- a **sheet-metal part**: its flat pattern, exact lines, arcs and circles, as `sheet_metal_info` and `flat_pattern` give it;
- a **thin plate that is not sheet metal** (up to 12 mm thick and at most a third as thick as it is wide): the outline of its largest planar face, taken from the mesh (the boundary of the face's triangles; round holes come back as circles) and squared up to its tightest bounding box. It is a *projection*, not a flat pattern: chamfers, countersinks and steps on the far side are not in it, and every place it appears says so (the row's notes, the warnings, the CSV). `projection: false` leaves these out.

Frame members (weldments) are not flat parts; `frame_cut_list` has them. Solids that are neither (blocks, thick parts) are listed under `skipped` with the reason.

Per row: material (the part's own, else the sheet-metal rules' material, else "unspecified" with a note), thickness, quantity, length × width of the flat's bounding box (long side first), net area, holes, bends, mass of one piece, source. Identical flats (same material, thickness, size, area, holes and bends) are one row, with their part names joined. **Quantity** is the number of non-suppressed instances of the part in the document's assemblies; a part no assembly places counts once and says so.

CSV columns: `Item,Name,Material,Thickness (mm),Qty,Length (mm),Width (mm),Area (mm2),Holes,Bends,Mass each (kg),Source,Notes`.

## Nesting (`nest_sheets`)

Parts are grouped by material and thickness (one sheet is one material at one thickness), each group nested on its own stock (default 1220 × 2440 mm, `sheet`; `stock` gives other sizes per material and thickness) with a border (default 5 mm) and a gap between parts (default the larger of 3 mm and the thickness).

**Algorithm.** Greedy bottom-left with rotation, on the true outlines (polygons: a circle is a circle, not its bounding square). Parts go in by size, largest first, on the first sheet where they fit, else a new one. On a sheet a part is tried at each allowed rotation (0, 90, 180, 270°; a part marked as having grain is turned by 180° only) at candidate corners: the border, just past the right and top of every part already placed, and the inside corners of earlier parts' outlines (so a small part can sit in the notch of an L). The first free spot, lowest then leftmost, is slid down and left until it touches. Overlap and the gap are exact (edge crossing, edge distance, containment). Holes are not nested into. Four passes run (parts by bounding-box area or by longest side; rotation scored lowest-first or leftmost-first) and the best is kept: fewest sheets, then the parts packed onto the earliest sheets. A part that fits no sheet is reported as `unplaced` with the reason; nothing is dropped silently. Deterministic.

Utilisation of a sheet is the parts' net material area (outline minus holes) over the sheet's area.

**Files** (`dir`, or *Download job* in the app; `dry_run` lists them without writing):

| File | Content |
|---|---|
| `sheets/<material>_<thickness>mm_S01.dxf` | One nested sheet, millimetres (R12, `$INSUNITS` 4). |
| `parts/<name>.dxf` | One flat part in its own coordinates (corner at the origin), with its bend lines, for hand cutting. |
| `cut-list.csv` | The cut list. |
| `manifest.json` | `thrivima-cut-job/1`: options, totals, per sheet its file, size, utilisation and every placement (part, copy, x, y, rotation), the cut list, the part files, unplaced and skipped parts, warnings. |

**DXF layers** (a layer per kind of contour, so the cut order can be set per layer): `SHEET` (the stock's edge, do not cut), `CUT_INNER` (holes and cut-outs, written first: cut these first), `CUT_OUTER` (part outlines, cut last), `BEND_UP` and `BEND_DOWN` (dashed, mark do not cut), `LABEL` (part names; engrave or switch off). `layers: "part"` prefixes `CUT_INNER`, `CUT_OUTER` and `LABEL` with the part's name (`BRACKET_1_CUT_OUTER`) for shops that assign power and speed per part. Circles, arcs and lines are written as `CIRCLE`, `ARC` and `LINE`; a projected outline is one closed `POLYLINE`.

## Frames (`frame_cut_list`)

Members, end caps and gussets of the Frame and weldment features across every Component (or `studio`): profile, cut length tip to tip, the angle at each end, quantity, material and mass, the stock length per profile. With `stock_length` (and `kerf`, default 3 mm) the cuts are planned on bars, first fit decreasing, with the bars to buy and the waste. **Hardware:** the frame features record none (T-nuts, corner brackets, screws), so `hardware.recorded` is false and no counts are invented; `assembly_hardware` counts the fasteners that assemblies place, from their part names (the BOM's rules, `hardware.ts`).

## 3D-print check (`print_check`)

For each solid body (a sheet-metal body counts; surfaces and frame members do not): the orientations tried are the part's six axes and each big planar face lying on the bed. For each, the footprint is turned about the vertical (every 5° and along each edge of its hull, so a long bar finds the bed's diagonal) to see whether it fits the bed; the **overhang** is the area of faces that lean outward and down past the limit angle (default 45° from vertical, as the DFM FDM pack has it) and do not rest on the bed. The suggested orientation is the one that fits with the least overhang (differences under half a percentage point are a tie), then the lowest. A body that fits in none is flagged with the overflow per axis; a part whose overhang is above `max_overhang_pct` (default 5 %) of its surface is flagged; so is one with under 20 mm² on the bed.

**Mass** = density × (shell + infill × (volume − shell)), where shell = min(volume, surface area × perimeters × nozzle). It ignores top and bottom layers and supports. Presets: `mk4` (default), `mini`, `bambu`, `ender3`, `voron350`, `ultimaker_s5`; `bed` and `nozzle` override them.

## Assembly instructions (`instructions_pdf`)

One A4 page per explode step. Explode step *k* moves some instances; the picture after it has every instance at the sum of the moves of the steps up to *k* that list it. Building is that played backwards, so by default (`direction: assemble`) the pages run from the last explode step to the first; `disassemble` follows the explode steps in order. On the page of explode step *k*: the instances it moves are drawn in colour at their exploded place with an arrow to where they go; instances that an earlier explode step moves are not in the picture (not yet installed, or already removed); the rest are drawn in grey at home. The page lists the parts that move with names and quantities (identical parts are grouped: `2 × Motor bracket`), the movement, and the fasteners involved: those that move, and those joined by a mate to a part that does. Fasteners are recognised from part names as the BOM does.

The pictures come from a built-in software renderer (`raster.ts`: orthographic, flat shaded, outlined), not from the viewport, so they are the same in the app and over MCP, and a PDF can be made headless. All pages share one framing. The PDF writer (`pdf.ts`) is small and has no dependencies; pictures are deflated when the host has zlib or fflate, run-length coded otherwise.
