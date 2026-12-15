# gc-drawing

Engineering drawings for GraphiCAD: the sheet/view/annotation model, view
layout, rendering to a display list, and SVG / DXF (R12) / PDF writers.

The crate has no kernel dependency. Hidden-line-removed view geometry comes in
as `ViewGeometry` JSON (computed on the server with OCCT HLR through the
`ViewProvider` trait) so the same code renders in the browser (WASM) and on
the server.

```
cargo test -p gc-drawing
cargo run -p gc-drawing --example sample_sheet -- /tmp/out [ansi]   # SVG, PDF, DXF, JSON
```

## Coordinates

- **Sheet**: millimetres, origin at the bottom-left corner of the sheet, y up.
  All annotation positions (`position`, `text_position`, leader points) are
  sheet coordinates.
- **View-local**: model millimetres at scale 1, origin at the view's projected
  bounding-box centre (`ViewGeometry.origin` is the model point there).
  `sheet = view.position + scale * local`. Section `line` and detail
  `center`/`radius` are in the *parent's* view-local coordinates, so they
  stay attached when the parent moves or is rescaled.
- Model orientation is Z-up: `front` looks along +Y, `top` along −Z.

## JSON shapes

Field names are `snake_case`; tagged enums use `"type"`. Optional fields can
be omitted (defaults in brackets).

### Drawing

```jsonc
{
  "standard": "iso",              // "iso" | "ansi"            ["iso"]
  "units": "mm",                  // "mm" | "in"               ["mm"]
  "default_precision": 2,         // decimals                  [2]
  "font_height": 3.5,             // cap height, mm            [3.5]
  "decimal_separator": "point",   // "point" | "comma"         ["point"]
  "sheets": [Sheet]
}
```

### Sheet

```jsonc
{
  "id": "s1", "name": "Sheet 1",
  "size": "a3",                   // a4|a3|a2|a1|a0|ansi_a..ansi_e | {"custom":{"w":500,"h":300}}
  "landscape": true,              // [true]; ignored for custom sizes
  "projection": "first_angle",    // "first_angle" | "third_angle"  ["first_angle"]
  "title_block": {                // every field optional; "{{prop}}" allowed
    "title": "", "part_number": "", "revision": "", "material": "{{material}}",
    "finish": "", "mass": "", "scale": "",      // empty scale → base view scale
    "sheet": "",                                 // empty → "1/2" (ISO) or "1 OF 2" (ANSI)
    "drawn_by": "", "checked_by": "", "approved_by": "", "date": "",
    "company": "", "general_tolerances": "ISO 2768-m",
    "custom": { "project": "Phoenix" }           // extra cells above the block
  },
  "views": [View],
  "annotations": [Annotation],
  "revision_table": [{ "rev": "A", "description": "", "date": "", "author": "" }]
}
```

Empty title-block fields fall back to the part property of the same name
(`title` also tries `name`).

### View

```jsonc
{
  "id": "v1", "label": "",        // label shown under base/projected views
  "position": [120, 150],         // sheet mm of the view-local origin
  "scale": 0.5,                   // [1]
  "show_hidden": false, "show_tangent": false, "show_threads": true,
  "exploded": null,
  "kind": ViewKind
}
```

`kind`:

```jsonc
{"type":"base", "source":{"document":"d","tab":"t","part":"p","configuration":null,"version":null},
 "orientation":"front"}           // front|back|top|bottom|left|right|isometric|dimetric
                                  // | {"custom":{"dir":[0,1,0],"up":[0,0,1]}}
{"type":"projected", "parent":"v1", "direction":"right"}
                                  // up|down|left|right|up_left|up_right|down_left|down_right
{"type":"section", "parent":"v1", "line":[[-30,0],[30,0]], "label":"A", "depth":null, "half":false}
                                  // looks toward the right-hand side of line[0]→line[1]
{"type":"detail", "parent":"v1", "center":[10,5], "radius":8, "scale":2, "label":"B"}
{"type":"auxiliary", "parent":"v1", "edge":"e12"}
```

What a projected view shows depends on the sheet's projection: a view placed
to the right of the front view is the right-side view in third angle and the
left-side view in first angle. Diagonal directions give isometric views.

### Annotation

Every annotation has `"type"` and a string `"id"`. Geometry references:

```jsonc
GeomRef   = { "view": "v1", "target": {"edge":"e12"} | {"vertex":"v3"} | {"point":[x, y]} }
```

```jsonc
{"type":"dimension", "id":"d1",
 "kind": {"type":"linear","orientation":"horizontal"}   // horizontal|vertical|aligned
       | {"type":"radius"} | {"type":"diameter"} | {"type":"angle"}
       | {"type":"ordinate","origin":GeomRef,"vertical":false}
       | {"type":"arc_length"} | {"type":"chamfer"},
 "refs": [GeomRef],               // 1 edge, or 2 features (angle: 2 lines)
 "text_position": [x, y],         // the dimension line passes through it
 "override_text": "<> TYP",       // optional; "<>" = measured value
 "tolerance": {"type":"none"}     // | {"type":"symmetric","value":0.1}
             // | {"type":"deviation","upper":0.1,"lower":-0.05} | {"type":"limits","upper":0.1,"lower":-0.05}
             // | {"type":"fit","fit":"H7"} | {"type":"basic"} | {"type":"reference"}
 "precision": null, "prefix": "", "suffix": ""}

{"type":"note", "id":"n1", "text":"MATERIAL {{material}}\nBREAK EDGES", "position":[x,y],
 "leader":[[x,y]], "height":null}

{"type":"gdt", "id":"g1", "position":[x,y], "leader":[[x,y]],    // position = top-left
 "frames":[{"symbol":"position", "diameter_zone":true, "tolerance":0.1,
            "material_modifier":"mmc",                             // none|mmc|lmc|rfs
            "modifiers":["projected"],                             // free_state|projected|tangent_plane|statistical
            "datums":[{"letter":"A","modifier":"none"}]}]}
   // symbols: straightness flatness circularity cylindricity profile_line profile_surface
   //          angularity perpendicularity parallelism position concentricity symmetry
   //          circular_runout total_runout. Consecutive frames with the same symbol = composite.

{"type":"datum", "id":"da", "letter":"A", "position":[x,y], "attach":GeomRef}
{"type":"datum_target", "id":"dt", "label":"A1", "size":"⌀6", "position":[x,y], "attach":GeomRef}
{"type":"surface_finish", "id":"sf", "ra":1.6, "process":"required",   // optional|required|prohibited
 "lay":"=", "position":[x,y], "attach":GeomRef}                         // position = symbol tip
{"type":"balloon", "id":"b1", "item":"1", "position":[x,y], "attach":GeomRef}
{"type":"center_mark", "id":"cm", "view":"v1", "circle":"e7"}
{"type":"centerline", "id":"cl", "view":"v1", "a":{"edge":"e1"}, "b":{"edge":"e3"}}
{"type":"hole_callout", "id":"hc", "view":"v1", "edge":"e7", "count":4, "position":[x,y],
 "hole":{"standard":"iso","size":"M5","kind":"tapped",     // tapped|clearance|simple
         "fit":"normal","depth":8,"through":false,"diameter":null,
         "cbore":{"diameter":null,"depth":null},            // null values → table sizes
         "csink":{"diameter":null,"angle":90}}}
{"type":"bom_table", "id":"bom", "position":[x,y], "anchor":"top_left",  // top_left|top_right|bottom_left|bottom_right
 "columns":[{"key":"item","header":"ITEM","width":12}], "rows":[["1"]]}  // rows filled by the caller
{"type":"weld_symbol", "id":"w1", "position":[x,y], "arrow":[x,y], "weld":"fillet",
 "size":"5", "length":null, "other_side":false, "all_around":false, "field_weld":false}
```

Hole callout text comes from `gc_core::standards::callout` (e.g.
`M5x0.8 - 6H ▽ 8`, `⌀5.5 THRU`), followed by `⌴ ⌀10 ▽ 5.4` / `⌵ ⌀11.2 × 90°`
lines for counterbores and countersinks.

### ViewGeometry (input, per view id)

```jsonc
{
  "visible":  [[[x,y], ...]],     // polylines, view-local mm at scale 1
  "hidden":   [...], "smooth": [...], "outlines": [...], "threads": [...],
  "edges":    [["e12", [[x,y], ...]]],   // pickable refs, not drawn
  "circles":  [["e7", [cx,cy], r]],      // circle edges (diameter dims, centre marks)
  "vertices": [["v3", [x,y]]],
  "hatch":    [[ [[x,y],...], ... ]],    // section regions: loops, even-odd
  "bbox":     [[xmin,ymin],[xmax,ymax]], // optional
  "origin":   [x,y,z]                    // model point at local (0,0)
}
```

`views_geometry_json` passed to the WASM functions is `{ "<view id>": ViewGeometry }`.
Detail views may be omitted: they are clipped from their parent.

### DisplayList (output)

```jsonc
{
  "items": [
    {"type":"line","a":[x,y],"b":[x,y],"style":"visible"},
    {"type":"polyline","pts":[[x,y]],"closed":false,"style":"hidden"},
    {"type":"circle","center":[x,y],"radius":r,"style":"dimension"},
    {"type":"arc","center":[x,y],"radius":r,"start":0,"end":90,"style":"dimension"},   // CCW degrees
    {"type":"text","pos":[x,y],"height":3.5,"rotation":0,"anchor":"bottom_left","text":"⌀20","style":"text"},
    {"type":"filled_polygon","pts":[[x,y]],"style":"dimension"}
  ],
  "groups": [{"id":"v1","start":0,"end":42}],   // item ranges per view / annotation id ("frame" = border + title block)
  "warnings": ["dimension d3: unresolved reference"]
}
```

Styles: `visible` (0.5 mm), `hidden` (dashed), `center` (chain), `phantom`,
`tangent`, `thin`, `dimension`, `hatch`, `cutting_plane` (thick chain),
`border` (0.7), `border_thin`, `text` (widths and dash patterns:
`LineStyle::width/dash`; SVG classes and DXF layers: `LineStyle::name/layer`). Anchors: `{bottom|middle|top}_{left|center|right}`;
`bottom` is the baseline and `height` is the cap height.

## WASM functions (`gc-wasm-drawing`)

These live in their own module, `gc_wasm_drawing`, which the Drawing tab loads lazily (`apps/web/src/drawing/kernel.ts`), so drawing code never counts against first load.

All arguments are strings; empty strings mean "none". String results are
`{ "error": "..." }` on failure.

| Function | Returns |
|---|---|
| `drawing_render_svg(drawing_json, sheet_id, views_geometry_json, properties_json)` | SVG document |
| `drawing_display_list(drawing_json, sheet_id, views_geometry_json, properties_json)` | `{ "display_list", "size": [w, h] }` |
| `drawing_auto_layout(drawing_json, sheet_id, source_json, model_bbox_json, views_json)` | `{ "drawing", "scale", "views": [ids] }` |
| `drawing_auto_dimension(drawing_json, sheet_id, view_id, views_geometry_json)` | `{ "drawing", "added": [ids] }` |
| `drawing_move_view(drawing_json, sheet_id, view_id, x, y)` | Drawing |
| `drawing_dxf(drawing_json, sheet_id, views_geometry_json, properties_json)` | R12 DXF text |
| `drawing_pdf(drawing_json, sheet_ids_json, views_geometry_json, properties_json)` | `Uint8Array` (throws on error); `sheet_ids_json` `""`/`[]` = all sheets |

- `properties_json`: `{ "material": "AlMg3", "part_number": "...", ... }` for
  `{{field}}` substitution.
- `model_bbox_json`: `[[xmin,ymin,zmin],[xmax,ymax,zmax]]`.
- `views_json`: e.g. `["front","top","right","iso"]` (default). New view ids
  are `v_front`, `v_top`, ... (suffixed if taken).

The same functions exist natively in `gc_drawing::api` for the server.

## Rust entry points

- `render_sheet(&Drawing, sheet_id, &HashMap<String, ViewGeometry>, &PropertyMap) -> DisplayList`
- `to_svg(&DisplayList, [w, h])`, `to_dxf(&DisplayList)`, `to_pdf(&[(DisplayList, [w, h])])`
- `compute_sheet_geometry(&Sheet, &dyn ViewProvider)` — resolves view frames
  parent-first and asks the provider (server side).
- `view_frame`, `projected_frame`, `section_frame`, `auxiliary_frame` — cameras.
- `layout::{auto_layout, auto_dimension, projected_position, snap_projected, move_view}`.
- `geom::{detail_geometry, clip_polyline_circle, hatch_lines}`.
- `gc_features::views::OcctViews` — the real provider (OCCT HLR, persistent edge names), used by the server's `POST …/drawing-views`.
- `MockProvider` — analytic box (with Z holes) / cylinder for tests.
