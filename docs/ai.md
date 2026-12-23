# AI in GraphiCAD

GraphiCAD can be changed programmatically by two kinds of AI:

- **The in-app assistant.** This is the Assistant panel in the Component and in OpenSCAD tabs. It uses the user's own model (OpenAI, Anthropic Claude, DeepSeek, Ollama, or any OpenAI-compatible endpoint).
- **External agents.** Claude Code, Claude Desktop and other MCP clients work through the MCP server in `packages/mcp`.

Both use **one tool engine**, `packages/ai-core`, so they have the same schemas, validation and verification. A change an agent makes is an ordinary document op: it is undoable, appears in the history, and collaborators see it live.

## Architecture

```
            in-app assistant (apps/web/src/ai/agent)          MCP server (packages/mcp)
            ─────────────────────────────────────────         ─────────────────────────
 model  →   llm.ts: /api/ai/chat proxy, streamed (or direct)   MCP client (Claude Code, …)
 loop   →   loop.ts: tool calls, limits, commit / rollback     server.ts (official MCP SDK, stdio)
 tools  →   toolset.ts: engine + convenience tools + commands  tools.ts: engine + document tools
                     │                                                  │
                     └────────────── @graphicad/ai-core ────────────────┘
                       schema.ts   JSON Schema validation, did-you-mean errors
                       catalog.ts  add_<kind> tools generated from the gc-core catalogue
                       sketch.ts   sketch DSL → gc-sketch JSON, solve report, regions
                       sketchKit.ts the sketcher's own pattern, offset and shape modules
                       units.ts    the document's length unit
                       geometry.ts face/edge descriptors, find_faces, measure, parts
                       engine.ts   the tools; validate → gate → apply through the host
                       verify.ts   which features a change broke
                     │                                                  │
 host   →   transaction.ts: stage on a working copy,           host.ts: apply locally (gc-wasm),
            preview-rebuild, verify, commit one batch op       preview-rebuild, verify, POST the op
```

`ai-core` is pure TypeScript with no runtime dependencies. The solver, the expression evaluator, the order keys and the catalogue all come from gc-wasm, through the **EngineHost** interface (`engine.ts`). The browser and Node each implement that interface:

| | In-app (`AgentTransaction`) | MCP (`RemoteHost`) |
|---|---|---|
| Working document | The session's document, plus the changes staged in this request | The branch head, as fetched |
| Verifying a change | `regenPreview(staged + op)`: the server applies `preview` ops to a copy and never saves them | `POST …/regenerate` with `preview: [op]` |
| Keeping a change | It is staged. The whole request is committed as **one batch op**: one undo step, one history entry | It is posted at once with `POST …/ops` |
| No kernel | Local mode: sketches and variables only; solids are refused, with the reason | Server `not_configured`: the change is posted unverified, and the result says so |

The assistant's dock panel and everything under `ai/agent` load lazily, when the panel opens. They are not part of the Component's first load.

## The tools

Shared, from `ai-core/engine.ts`:

| Tool | Notes |
|---|---|
| `get_feature_catalog` | Every kind, or one kind's parameter schemas. |
| `list_features`, `get_feature` | The tree with status and kernel messages. For a sketch, `get_feature` also gives its entities, constraints, regions and DOF. |
| `list_bodies`, `find_faces`, `find_edges`, `measure` | See the model. Faces carry tags: `top`, `bottom`, `largest planar`, `faces +Z`, `cylindrical r=…`; planar faces carry `sketch_center`. |
| `list_variables` | Variables with their evaluated values, and the configurations. |
| `create_sketch`, `edit_sketch` | The sketch DSL (below). Sketches are solved before they are saved. On a face or a Plane feature, (0, 0) is the world origin projected onto that plane, as in the sketcher: new sketches store `origin: projected` (`sketchFrame.ts`), so the origin stays put when a later feature changes the face's outline (arm report F4). Older sketches without it keep the face's centroid, and edits keep each sketch's rule. `find_faces` gives a planar face's `sketch_center`, its centre in a sketch on it. |
| `add_<kind>` | Generated from the catalogue for every kind except `sketch`, patterns and mirror included. |
| `add_feature`, `edit_feature`, `delete_feature` | Generic forms, checked against the same schemas. `delete_feature` is destructive. |
| `set_variable`, `delete_variable`, `set_configuration_value` | Parametric models. A variable keeps its kind (a count stays a number) in later edits and configuration overrides. Document variables are in scope; a Component variable of the same name shadows one. |
| `move_feature`, `set_part` | Reorder the tree; name a part, set its material and density. |
| `delete_part` | Delete parts by deleting their history (ai-core `partDelete.ts`): the creating feature, features that only shaped or used the part, and sketches and planes nothing else uses; kept features lose their refs to it. Refused when the creating feature made other parts too. Destructive, one batch. The app's *Delete part* (part menu, Delete key on a selected part) uses the same plan. |
| `set_feature_color` | Colour the faces one feature made (`collections.feature_colors`), over their part's colour; `null` clears it. Display only, one `set_entry`. |
| `mate_points` | Where a Component mate (`add_studio_mate`) can act on a part: face centres, round faces' axes, hole and circle centres, edge midpoints, corners, each with the ref whose connector is exactly there (`matePoints.ts`, the kernel's `mate_pick` rule), its position, axis and faces; nearest first to `near` (a ref or `[x, y, z]`), capped at `limit` (24). The Component's Mate dialog snaps to the same points. Read only. |

Every `add_<kind>`, `add_feature` and `create_sketch` takes `before` or `after` (a feature) to insert mid-tree. Refs, and a face sketch's frame, are then checked against the model at that point: the host's `regenUpTo` (the server's rollback regenerate) gives it. Edits check their refs against the model before the feature they edit, not the final one. Dimensions drawn in the app have no names; tools address them as `dim_<type>_<refs>` (from what they measure, not their value), and setting one stores that name.

Shared, from `ai-core/docEngine.ts` (a `DocHost` gives it the document, one-op saves and the kernels):

| Tool | Notes |
|---|---|
| `list_tabs`, `create_tab`, `rename_tab`, `move_tab`, `delete_tab` | Tabs of every type. `delete_tab` is destructive. |
| `list_document_variables`, `set_document_variable`, `delete_document_variable` | Document variables (`Document.variables`, op `set_doc_variable`). Every Component that uses one is rebuilt before a change is saved (`verifyTabs`). |
| `insert_instance`, `set_instance`, `get_assembly` | Instances by Component, part and configuration; poses by position and rotations, axes or a matrix. |
| `add_mate_connector`, `add_mate`, `edit_mate`, `delete_mate` | All 16 mate kinds with limits. Connectors on a face or edge (`{ instance, ref }`, the Assembly tab's implicit connectors; two faces mate face to face) or by numbers in part or world coordinates. A part held by nothing else is put on the other side's connector before the solve, so the mate's free motion starts at zero. A mate the solver cannot meet is refused. |
| `add_relation`, `drive_mate`, `solve_assembly`, `add_explode_step` | Relations; driving a mate (refused outside its limits; the pose is saved); DOF and mate status. |
| `check_interference` | Overlap volumes between placed parts (the host's mesh booleans: Manifold in the MCP server). |
| `create_drawing`, `add_drawing_view`, `auto_dimension`, `get_drawing`, `export_drawing` | Need gc-wasm-drawing and the server's hidden-line views. |
| `create_bom`, `get_bom`, `set_bom_properties`, `export_bom` | gc-bom with the BOM tab's rules (`ai-core/bom.ts`). |

The in-app assistant has the tab, assembly, BOM and document-variable tools; they stage in its transaction like everything else, and the change card names what they did. Drawings, interference and file exports are MCP only.

In-app only:

| Tool | Notes |
|---|---|
| The original convenience tools | Whatever `ai/tools.ts` `TOOL_DEFS` lists (`create_box`, `create_hole`, `create_cutout`, `chamfer`, `fillet`, `set_part_properties`, …). They run against a staging `StudioApi`, so they are verified and committed with the rest. Engine tools win on a name clash. |
| `list_commands`, `run_command` | The C4 command registry, for UI actions such as views, panels, selection, export and help. Arguments are validated against each command's `params`. Commands in the `feature`, `edit` and `sketch` groups are refused, so that model changes stay checked and undoable as one step. `edit.undo` and `edit.redo` are blocked. |

MCP only: `list_projects`, `list_documents`, `create_document`, `get_document`, `regenerate`, `export`, `set_scad_source`, `create_branch`, `create_version`, `apply_ops`, and version control and reviews (`list_branches`, `get_history`, `compare`, `merge_branch`, `request_review`, `list_reviews`, `get_review`, `review_verdict`, `merge_review`). See `packages/mcp/README.md`. People make the token an MCP client uses on the **Personal access tokens** page (`#/account/tokens`).

Both (from `ai-core/src/library/tools.ts`, registered by `mcp/src/libraryTools.ts` and the in-app toolset):

| Tool | Notes |
|---|---|
| `list_standard_parts` | The standard parts library: NEMA steppers, servos (STS3215, MG996R, SG90), bearings, ISO screws, nuts, washers, heat-set inserts, GT2 pulleys, idlers and belts, spur gears, couplers, shafts, 2020/2040 extrusions. With `family`, its configurations; families with free sizes list their `custom` fields. |
| `insert_standard_part` | `{family, config, target}`. Into an assembly (default when there is one): the variant's library Component is created or reused, the configuration added once, and `count` instances placed from `position`. Into a Component: the recipe as features, values written in. `custom` sizes a belt from two pulleys and a centre distance (snapped to a stocked length) or cuts a shaft or extrusion to length. One undoable change; MCP rebuilds the part and reports its volume and box. |

Library parts are recipes, not meshes: variables, configurations and GraphiScript or Hole features that the server turns into exact B-rep. Their tabs carry `collections.library` (family, variant, a designation per configuration), which the BOM reads to list them as purchased hardware ("ISO 4762 M3×10", "608-2RS").

### CAM tools

Both (from `ai-core/src/cam.ts`; the in-app toolset runs gc-cam in the Manufacture tab's worker, MCP loads the same `gc_wasm_cam` module in Node and asks the server for exact sections):

| Tool | Notes |
|---|---|
| `create_setup` | `{part_tab, part?, material?, origin?, z_face?, flip?, stock_side?, stock_top?, stock_bottom?, stock_size?}`. Adds a Manufacture tab when there is none, and a setup: the part (a Component part, or an OpenSCAD tab's mesh), its work coordinates (default: Z up, origin on the stock's top centre) and the stock (the part's box plus offsets, or a fixed size). Reports the stock and part boxes in WCS millimetres. |
| `add_cam_operation` | `{setup, kind, tool, geometry?, params?}`. Kinds: `facing`, `adaptive`, `pocket`, `contour`, `drill`, `chamfer`, `parallel`, `waterline`. The tool is a document tool, a starter library id (`std-flat-6`) or a description (`"6 mm flat"`, `"3.4 mm drill"`); a library tool is copied into the document. Geometry picks by position, so it follows model changes: `[{type:"silhouette"}]`, `[{type:"point", point:[x, y]}]` (the pocket or wall nearest that WCS point), `[{type:"holes", diameter:3.4}]`. Feeds and speeds default from the setup's material and the tool's chip load. One undoable change. |
| `generate_toolpaths` | Per operation: moves, cut length, time, generation time and warnings (gouges, holder collisions, rapids below the safe height, tool length, stepdown); the holes found; the cycle time. Read-only: toolpaths are derived, never stored. |
| `simulate` | Removes stock along the toolpaths on a height map; reports collision and gouge events and compares the final stock with the part (material left, gouges, wall error). |
| `post_gcode` | `{post: grbl \| linuxcnc \| fanuc \| haas \| a saved post, units?, path?}`. Writes the program (MCP) or returns its first lines. |

### Catalogue-generated feature tools

`catalog.ts` turns each `FeatureDef` into a JSON Schema:

- Lengths and angles accept a number (in the document's length unit, or degrees) or an expression (`"10 mm"`, `"width / 2"`, `"#width"`). The number `10` is stored as `"10 mm"` in a millimetre document and `"10 in"` in an inch one.
- Choices are enums of their ids. Labels are accepted too: `"Through all"` becomes `through_all`.
- Reference fields say which ref kinds they accept and where to get them, with min and max counts.
- Conditional fields (`visible_when`) say when they apply. Giving one that does not apply produces a note, not an error.

Coercion then checks expressions with gc-core's evaluator, using the document's variables. It also checks that every ref exists in the working model. For example: `region:<sketch>:<id>` must be one of that sketch's actual regions; `face:…` must be a face of a part, and if it is not, the faces of the same feature are listed.

### The sketch DSL

```json
{
  "plane": "plane:top",
  "entities": [
    { "type": "rectangle", "id": "plate", "center": [0, 0], "width": "width", "height": 40, "fixed": true },
    { "type": "slot", "id": "s", "center": [0, 0], "length": 30, "width": 8 },
    { "type": "circle", "id": "h1", "center": [-24, -14], "diameter": 5 }
  ],
  "operations": [
    { "type": "linear_pattern", "id": "row", "of": ["h1"], "direction": "x", "count": 3, "spacing": 24 },
    { "type": "offset", "id": "lip", "of": ["plate"], "distance": 2, "side": "inside" }
  ],
  "constraints": [
    { "type": "horizontal_distance", "a": "plate.bottom_left", "b": "h1.center", "value": 6 },
    { "type": "vertical_distance", "a": "plate.bottom_left", "b": "h1.center", "value": 6 }
  ]
}
```

- **Shapes.**

  | Shape | Arguments | Constraints it brings |
  |---|---|---|
  | `point`, `line`, `polyline` | positions | none (`fixed` pins the points) |
  | `circle`, `arc` | centre, `diameter` or `radius`, arc angles | radius or diameter dimension |
  | `rectangle` | `center` (a centre rectangle) or `corner`, `width`, `height`, `angle` | horizontal and vertical sides, or parallel and perpendicular ones plus an angle dimension when turned; centre on a construction diagonal |
  | `slot` | centre, `length` (centre to centre), `width`, `angle` | tangent ends as perpendicular construction radii |
  | `arc_slot` | centre, `radius`, `start_angle`, `end_angle`, `width` | the sketcher's arc slot (`shapes.ts`): radius, sweep, width and start angle dimensions |
  | `polygon` | centre, `sides`, `radius`, `fit` (`inscribed`: corners on the circle; `circumscribed`: sides touch it), `angle` | the sketcher's polygon: equal sides, corners on a circle (a hidden one when circumscribed) |
  | `ellipse`, `elliptical_arc` | centre, `major_radius`, `minor_radius`, `angle`; the arc's `start_angle` and `end_angle` from the major axis | major and minor radius dimensions, the axis direction, the arc's end angles |
  | `spline` | `points`, `through` (default true: through the points; false: control points), `degree`, `closed` | none (`fixed` pins the points) |
  | `bolt_circle` | centre, `pitch_diameter`, `count`, `hole_diameter`, `start_angle` | a construction pitch circle, the first hole on it, and the sketcher's circular pattern for the rest (equal spokes, an angle and equal angles) |

  Every size you give becomes a named dimension (`plate.width`, `s.length`, `h1.diameter`, `e.major_radius`). A turned shape's angle is a dimension from the X axis (`plate.angle`). `fixed: true` pins the shape's anchor, so sizes plus `fixed` define the shape fully.
- **Operations** run after the shapes, by the sketcher's own modules (`sketchKit.ts`), so what the assistant makes is what the user would have drawn, and the Edit-pattern dialog works on it:
  - `linear_pattern` (`direction`: `x`, `-y`, a line handle or an angle; `count`, `spacing`, and `second` for a grid) and `circular_pattern` (`center`, `count`, `angle`). The spacing is a dimension `<id>.spacing`; copies are `<id>_<source>_<n>`.
  - `offset` of a shape, a circle, or a chain (one line or arc of a profile takes the whole connected chain), `outside` or `inside` (closed), `left` or `right` (open), or `both`. One dimension `<id>.distance` holds it. An ellipse, elliptical arc or spline offsets as in the sketcher: a spline through points of its true offset (an ellipse's closed, outward by default), with no dimension, so it does not follow the original.
  - `edit_pattern` changes a pattern's (or bolt circle's) count, spacing or angle; the copies are made again under the same names.
  Pattern definitions and hidden helpers live in the sketch JSON (gc-sketch ignores them); `edit_sketch` keeps them, and removing a pattern's original dissolves it, as the sketcher does.
- **Constraints** by handle: coincident, horizontal, vertical, parallel, perpendicular, equal, tangent, concentric, point on line, midpoint, point on circle, point on curve (any curve, splines and ellipses included), symmetric, fix; dimensions distance (and horizontal or vertical), point-to-line distance, line distance (parallel lines at any angle), length, radius, diameter, major and minor radius, angle, and equal angle.
- **Handles.** Each part of a shape has a handle: `plate.top`, `plate.bottom_left`, `plate.center`, `s.start`, `s.end_arc`, `hex.e1`, `hex.v3`, `h1.center`, `e.major`, `sp.p2`, `bolt.h3.center`. `origin`, `x_axis` and `y_axis` are the sketcher's reference geometry. Internally the handles become ids with `_` in place of `.`, and region ids and face names use those ids.
- **Units.** Numbers without a unit, coordinates included, are in the document's length unit (`doc.units`); `"10 mm"` is always millimetres. The sketch JSON is millimetres. Results report positions (`at`, `inside`) in the document unit and say which (`units`); anything named `_mm`, `_mm2` or `_mm3` is millimetres. The in-app prompt and `list_features` state the unit.
- **Expressions.** A dimension written with a variable keeps that expression (the constraint's `expr`), so the sketch follows the variable. gc-features re-evaluates it on rebuild.
- **The solve report.** The report is in the model's own names: `fully_defined`, `under_defined` (with the DOF and the free points), `redundant`, or `conflicting` (with the constraints that cannot hold). A conflicting sketch is never saved.
- **The result.** The result lists region refs, largest first (a plate with its holes before the holes), for `add_extrude` and `add_revolve`; point refs, for `add_hole`; the plane's frame, which maps sketch to world coordinates; the named dimensions, for `edit_sketch set_dimensions`; and the sketch's patterns.
- **Regions that move.** A region's id names its boundary, so an edit that adds a hole renames the region an extrude uses. `edit_sketch` moves such refs to the region with the same outline, in the same change, and lists them under `followed`. When a region cannot be followed (its outline changed), the edit is refused before the rebuild, with the regions it would have; `reassign {"<old ref>": "<new ref>"}` applies the edit with the refs moved.

The slot's tangency is built from perpendicular construction radii, not from line–arc tangent constraints. With a shared endpoint, a tangent constraint is rank-deficient, and the solver's DOF analysis would call a fully defined slot under-defined.

### OpenSCAD tabs

The Assistant panel in an OpenSCAD tab works on the program instead of a feature tree (`apps/web/src/ai/agent/scad/`). It shares the panel, the loop (`runAgent` with a `workspace`), the model settings, attachments, change cards and conversation storage with the Component's; only the tools, the instructions (`scad/prompt.ts`) and the staging differ.

| Tool | Notes |
|---|---|
| `read_code` | The program with line numbers, or a range (up to 400 lines). A program up to 300 lines comes whole in each message's context; a longer one comes as an outline (modules, functions, the first variables). |
| `edit_code` | `{old_text, new_text, replace_all?}`: one exact piece of text. Missing text points at similar lines; text that occurs more than once lists where. |
| `insert_code` | `{code, after_line?}`: after a line, at the top (0) or at the end. |
| `write_code` | `{code}`: the whole program, for a new model or a rewrite. |
| `render` | Whether the program renders, errors and warnings by line, `echo()` output, each object's name (as the Objects list names it), size, position and volume, the overall size, and the Customizer parameters. |
| `view_model` | The view as an image, framed to fit (the server leaves it out for models without vision). |

Every edit is rendered by the tab's interpreter in a worker of its own (the tab's worker is latest-wins, so the two would cancel each other's renders), with the user's Customizer values and uploaded files. An edit that makes the program fail is not kept and the model gets the errors; on a program that already failed, an edit that removes errors is kept. The view shows the assistant's work in progress until the tab has rendered the saved code. The request ends as one `set_scad_source` op, labelled like the change card ("Assistant: edited the OpenSCAD code (+7 −3 lines)"), whose *Show in code* goes to the first changed line. If the user types in the editor while a request runs, the request continues on the new code when it has changed nothing yet, and otherwise stops and keeps nothing.

### Assembly tabs

The Assistant in an Assembly tab changes the assembly, typed or spoken (`apps/web/src/ai/agent/assembly/`). Its workspace runs the shared document tools in an `AgentTransaction` (each mate and joint move is solved, the request is one undo step): `get_assembly`, `insert_instance`, `set_instance`, `add_mate`, `edit_mate`, `delete_mate`, `add_relation`, `drive_mate`, `set_joints`, `save_pose`, `go_to_pose`, `list_poses`, `delete_pose`, `create_animation`, `list_animations`, `delete_animation`, `add_explode_step`, rigid groups, fixing, connectors and the interference ignore list. Component tools are not offered there. Four tools act on the view and run once the request is saved, so "make a wave and play it" plays the wave just made:

| Tool | Notes |
|---|---|
| `play_animation` | `{animation?, loop?}`: plays a trajectory (the Trajectory panel's) in the view. |
| `stop_animation` | Stops it; the joints stay where it stopped. |
| `show_exploded` | `{amount}`: 0 assembled … 1 every explode step, moved there smoothly (the Explode slider). |
| `generate_image` | `{prompt?}`: Nano Banana pictures of the assembly as it stands (pose and explode included), from a clean render of the placed parts from the user's side. |

`create_animation` (ai-core `assemblyTools.ts`, so MCP has it too) builds a trajectory from steps, each a saved pose and/or joint values with an optional hold, under a speed limit, stored as the Trajectory panel stores it. Talk works in an assembly with its own spoken rules (`assembly/prompt.ts`) and tools (`assemblyVoiceTool`); drawing on the model to point is a Component feature and is off there. The change card names what the request made ("Assistant: saved 2 poses, made animation Wave, added an explode step"). `e2e/assembly-ai.mjs` covers it in the app.

### What one request sends (tool tiers)

Every model step resends the system prompt, the tool list and the chat. A Component's full toolset is 251 tools, ~517 KB of JSON Schema (~130k tokens a step; `create_sketch` and `edit_sketch` are 62 KB each), which was about three quarters of the Assistant's input cost. So `apps/web/src/ai/agent/tiers.ts`, like Talk's `voice/toolTiers.ts`:

- declares ~35 everyday tools in full (`ASSISTANT_CORE`), each repeated field description said once (`compactDeclaration`), and the two sketch tools in an everyday form (common shapes and operations, constraints kept). Shapes outside it are still accepted: the engine validates every call against the full schema;
- lists every other tool as one line of the system prompt: `name(required, optional?, …): what it does`;
- adds `tool_schema` (any tool's full declaration) and `use_tool` (call a listed tool, through the same checked path). A `use_tool` call whose arguments do not fit comes back with the tool's full parameters, once per request.

A step now sends ~40k fixed tokens instead of ~133k. A small toolset (an assembly's 41 tools, ~48 KB) is declared whole; `runAgent({ allTools: true })` declares everything (evals).

The declared list and the system prompt are identical on every step and request, so the provider's cache can serve them (Gemini 4: implicit only, cached input at 5% of the price, best effort; Claude: the proxy's `cache_control`). Trimming the chat (`trim.ts`) cuts to 70% of its budget in one go, so later steps only append and the cached prefix holds. One request stops at ~2M input tokens (estimated) with its work kept and Continue offered.

Token counts come back on every step (`stream_options.include_usage`; the proxy asks for them and retries without for a host that refuses the field) and go to the console's AI usage page as feature `assistant`, with the cached share (`ai_usage.cached_in`, migration 0013), priced at each Gemini 4 model's list price.

**Everyday requests** (`agent/everyday.ts`) send less still: ~47k characters on the first step instead of ~177k. A request counts as everyday when the phone's simple view sent it (`runAgent({ plain: true })`), the coin price list does not call it large, and the design is still small. It declares about twenty tools with only the fields a household object needs (the engine still checks every call against the full schema), lists the rest by name behind `tool_schema`, and gives worked answers that send all their calls at once; `everydayKernel.test.ts` builds each of them on a real server when given one. Files, imported parts and grown designs keep the full set.

- **Plain replies** (`agent/plain.ts`): the answer is at most three short sentences, in the language the person wrote in, with sizes in cm and no CAD words.
- **Refs by name** (ai-core `namedRefs.ts`, for every caller including MCP): `region:Stand outline`, `face:Box.end` or `body:Lid` stands for the feature of that name, so a sketch, its extrude and its shell go in one answer instead of three. An id always wins, and a name two features share is refused as before.
- **Thinking** (`services/gc-server/src/api/ai_thinking.rs`): each platform model has a setting in the console (Automatic, Low, Off, High). Automatic asks for low effort for guests, the free plan and everyday requests, because a reasoning model otherwise thinks for minutes about a pen holder.

`assistantEval.test.ts` runs the same CAD requests against a real model with `GC_EVAL_TOOLS=full` or `slim`, judged on kernel volumes, with input, cached and output tokens per request.

## The safety model

1. **Validation before anything happens.** `runTool` parses the arguments as JSON and validates them against the tool's schema. That includes `additionalProperties: false`, so a misspelt key gets "did you mean". Failures come back as one actionable message, and nothing is applied. No provider enforces tool schemas: Anthropic's OpenAI-compatible endpoint, for example, ignores `strict`.
2. **Verification after every change.** The host applies the op locally (gc-wasm, as the server will), rebuilds the document with it, and compares feature statuses with the state before the change (`verify.judge`). A feature that rebuilt before and fails now, or a new feature that fails, makes the change a failure. The change is not kept, and the model gets the kernel's message. Warnings are kept and reported.
3. **Transactions (in-app).**
   - All changes from one user request are staged. While the model works, the canvas shows a preview, and the step list shows each call live.
   - When the model answers in words, the staged changes are committed as one `batch` op: one undo step, one history entry. The change card titles it in the history's voice ("Assistant: added 2 sketches, an extrude and 4 holes"), with glyphs, Undo and "Show in tree". The same title is sent as the op's history `label`, so History, undo ("Undo: Assistant: …") and collaborators show it, not "N changes".
   - Undo is offered only while the document still matches the commit (a fingerprint of the tab). After other edits, the card points to Edit › Undo instead.
   - The request is rolled back, with the reason shown, when the user presses Stop (or Esc), after 4 failed changes in a row, after 24 model turns, or when the session refuses the commit.
   - **Edits by others.** Before every tool call the transaction checks whether someone else (the user in another panel, a collaborator) changed the document. The staged changes are moved onto the new document and rebuilt; the model gets `document_changed` with what changed ("set thickness = 4 mm", "deleted Plate") and is told to re-read before using old refs. When the staged changes no longer apply or no longer build on it, the request stops and keeps nothing, and says why.
   - **Long requests.** Before each model turn, when the messages pass about 240,000 characters, older tool results are shortened to their `ok`, summary and refs (`"trimmed": true`), the six newest stay whole, then earlier conversation turns go, oldest first and in user-first pairs (`agent/trim.ts`). The system prompt, this request's message and every assistant message (Claude's thinking blocks) are never changed.
4. **Read-only documents.** Mutating tools are refused with the reason, and the panel says so. Questions still work.
5. **Destructive actions.** `delete_feature` and `delete_part` need the user's go-ahead. In the app, the request has to ask for it ("delete …", "remove …") or answer a confirmation ("yes", "go ahead"). The panel offers *Go ahead* and *Keep it* replies. Through MCP, the caller must pass `confirmed: true`, after its own user agreed. MCP clients also see `destructiveHint` and `readOnlyHint` annotations.
6. **Keys.** Signed in to a server, the model key is saved to the account (`PUT /api/ai/keys`, sealed with AES-256-GCM; `ai/keyVault.ts`, `ai/SavedKeyField.tsx`). The browser keeps only its fingerprint and last four characters, and chat requests name it by `provider`, so it survives signing out and follows the user to other devices. A saved key is sent only to the origin it was saved for. Without a server (local mode) the key stays in the browser's localStorage (`ai/settings.ts`) and goes with each request. A key sent with a request wins for that request and is never stored or logged. Threat model: docs/security/byok.md. Conversations are kept in memory and in sessionStorage, per document tab, and never on the server.
7. **Local mode.** There is no kernel, so sketches, variables and configurations work, and solids are refused with "Requires a GraphiCAD server". The partstudio e2e rule is "never add a feature that cannot build".

## Providers

Presets:

| Provider | Base URL | Models |
|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` (any) |
| Anthropic | `https://api.anthropic.com/v1` | `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5` |
| Google Gemini 4 | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-4-hydrogen` (fast, everyday), `gemini-4-neon` (frontier, fast), `gemini-4-carbon` (strongest reasoning), `gemini-4-argon` (efficient reasoning) |
| Google Gemma 4 | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemma-4-26b-a4b-it` (mixture of experts, ~4B active), `gemma-4-31b-it` (dense): Google's open model, free tier only |
| OpenRouter | `https://openrouter.ai/api/v1` | `anthropic/claude-sonnet-5.5` (any OpenRouter model id that supports tools) |
| Ollama | `http://127.0.0.1:11434/v1` | `llama3.2` (any local model) |

**Gemini.** Google's OpenAI-compatible endpoint (chat completions at `…/openai/chat/completions`). A Gemini model with no key of its own uses the Gemini key from the voice settings, the same key Talk and images use. With neither, it uses the server's key through `POST /api/gemini/chat` (the four Gemini 4 models only, 120 turns per client IP per 10 minutes, no files from a document's store), so guests can type to it too. A tool call's `extra_content` (Gemini's thought signature) is kept on the assistant message and goes back with the next turn of the loop, as Gemini requires.

**OpenRouter.** One OpenAI-compatible endpoint in front of many providers' models, on the user's own OpenRouter key, so it runs on the same path as OpenAI and DeepSeek (no code of its own for requests or streaming). The preset is the host: any model id typed or picked there (`vendor/model`) keeps it the OpenRouter preset, the saved-key family is `openrouter`, and the model last used there comes back when the user switches away and back (`graphicad.pref.ai.models`). The setup offers OpenRouter's public list of tool-calling models (`GET /api/v1/models?supported_parameters=tools`, fetched once a session without a key); the picker beside Send says "`<model>` via OpenRouter" and, in its tooltip, "through OpenRouter, using …" the key. Requests carry the attribution headers `HTTP-Referer` (the app's origin: the page's on a direct call, the server's public URL through the proxy), `X-Title` and `X-OpenRouter-Title` (`Thrivima`), only to openrouter.ai. Reasoning models there return `reasoning_details`; they are kept on the assistant message and sent back to OpenRouter only, as its tool loops need (other hosts never see them). Errors use OpenAI's shape with a numeric `code`; a failure after the stream started arrives as a chunk with `error` and `finish_reason: "error"`, which ends the answer with OpenRouter's message. A saved key's Test asks `GET /api/v1/key` (the model list is public, so it would pass any key) and reports the credit left on the key's limit. Org allowlists name it as `openrouter.ai`.

**Gemma.** Gemma 4 calls tools natively, so it runs the same loop. Two ways:

- **On Google's API** (the two presets): Google hosts the 26B A4B and 31B models on the free tier only, so they run under that tier's rate limits, on the user's own Gemini key (typed in, Talk's, or saved to the account). The server never lends its key to Gemma (`serverLends`, settings.ts, mirrors `CHAT_MODELS` in api/gemini.rs): a Gemma with no key of its own goes through the proxy, which asks for one.
- **Self-hosted** (Ollama or vLLM, for example on a GPU VM next to the server): a Custom host, such as `http://10.0.0.5:11434/v1` with `gemma4:26b-a4b-it-qat`. Plain http on localhost or a private network needs no key, in the browser (`needsApiKey`) as in the proxy. The proxy only reaches such a host when the server runs with `GC_AI_ALLOW_PRIVATE_HOSTS` (off by default, so a shared server cannot be used to reach its own network; `services/gc-server/src/api/ai.rs`, `Egress`). Give the host at least a 64k-token context (`OLLAMA_CONTEXT_LENGTH`, vLLM `--max-model-len`): one Assistant step is about 40k tokens. Gemma 4 model names are sent images; vLLM's `google/gemma-…` name is not recognised, so choose Images › Yes.

The AI usage page prices Gemma at $0 a token (`store/ai_usage.rs`); a self-hosted one costs GPU hours instead. Before an eval run, `node tools/ai-probe.mjs <base-url> <model>` (key in `GC_PROBE_KEY`) checks a host's tool calls in one response, streamed, and after a tool result. `assistantEval.test.ts` then takes any host through `GC_EVAL_BASE_URL`, `GC_EVAL_MODEL` and `GC_EVAL_API_KEY`.

The client always speaks the OpenAI chat-completions shape. How it travels depends on the path:

- **Through the server** (`/api/ai/chat`, server mode). OpenAI-compatible hosts get the request as it is. For `*.anthropic.com` the proxy speaks Anthropic's native Messages API instead (see the [server README](../services/gc-server/README.md#ai-chat-proxy)):
  - **Prompt caching** is automatic, so each turn of a tool loop reads the system prompt, the tool catalogue and the earlier turns from the cache.
  - **Thinking.** Claude's thinking blocks come back on the assistant message as `anthropic_content`. `loop.ts` keeps the message as it is, so the blocks go back verbatim with the next request of the loop, as Claude requires. Earlier requests in the conversation are replayed as text only (`conversation.ts`), which never invalidates a block: a block is only ever replayed after the exact prefix that produced it. If the API still reports a mismatch, the proxy drops the thinking and retries once.
  - **Effort.** The Opus line is asked for `high` effort (`effortFor`); its default suits chat more than multi-step tool use.
  - **Refusal fallbacks.** On models that support it, the proxy sets `fallbacks: "default"`, so a safety decline is retried by the API on another model rather than failing the request (billed at that model's rates).
  - **Strict tool schemas are not used.** Every call is already validated against its full schema by `ai-core` before it runs, and strict mode accepts only a subset of JSON Schema (no numeric or length bounds), which the catalogue's schemas use. Turning it on would need a schema-subsetting pass and per-request limits on strict tools; the gain is small while validation catches every bad call.
  - No `temperature` is sent to Claude.
- **Direct** (local mode, when no server answers and the host allows browser calls, such as Ollama): the browser calls `{base}/v1/chat/completions` itself, Anthropic's OpenAI-compatible endpoint for Claude. That endpoint has no caching or thinking, and Claude rejects a temperature below 1 there, so `llm.ts` sends none.

Transient failures are retried twice: 429, 503 and 504, or a 502 that says the host did not respond or stopped responding. A failure after text has appeared is not retried, because the text would show twice.

**Streaming.** Both paths stream: every tool call appears as it starts and ends, and model text appears token by token. The proxy relays OpenAI-compatible event streams and translates Claude's into the same chunks. A server from before streaming answers with one JSON message, which the client also reads.

## Testing

- `packages/ai-core`: `npx vitest run`.
  - Schema validation.
  - Catalogue-to-tool generation for every kind.
  - The sketch DSL through the real solver: a fixed rectangle, slot and hexagon are fully defined, and a conflict is named. `sketch2.test.ts`: ellipses, elliptical arcs, splines (through points, control points, closed), arc slots, circumscribed polygons, turned shapes, bolt circles and `edit_pattern`, linear and circular patterns, offsets, the newer constraints, inch documents.
  - The brief's scenarios through the engine, with validation, revert-on-failure, confirmation and view-only rules.
- `apps/web/src/ai/agent`: `npx vitest run src/ai`. This is the scripted-model harness (`scripted.ts`, `fakeStudio.ts`). A fake LLM replays tool calls through the real loop, toolset, transaction and LocalSession:
  - the four scenarios, and one undo step named in history as on the change card;
  - the Round 4 scenarios (an elliptical boss, a flange with a bolt circle, a slot cut, a spline profile), an inch document, sketch operations;
  - someone else's edit mid-request (carried, and the model told), a conflicting one (stopped, nothing kept), and context trimming on a long request;
  - recovery from a kernel failure, rollback after repeated failures, and Stop;
  - deletion confirmation, local mode, view-only;
  - the original tools staged, and the command bridge.
- `apps/web/src/ai/agent/scad/workspace.test.ts`: the OpenSCAD assistant through the real loop and the real interpreter (gc-wasm and Manifold, as the worker runs them): writing a program, exact edits and their refusals, a breaking edit not kept, rollback after repeated failures, an edit by the user mid-request, view-only, the context's outline.
- `apps/web/e2e/scad-assistant.mjs` (`// @e2e-modes: local server`): the OpenSCAD tab's panel with the scripted model: the change card and code pane, a refused breaking edit, Show in code and Undo, Stop; in server mode one history entry named as the card is.
- `apps/web/e2e/assistant.mjs` (`// @e2e-modes: local server`) drives the panel with the dev-only hook `window.__gcAssistantScript`.
  - It checks the change card, Undo as one step, recovery, Stop, the go-ahead flow, context menus and conversation persistence.
  - In server mode, it also checks the kernel's volumes and bounding boxes for the plate, the pocket pattern and the variable width, and for the Round 4 shapes: the elliptical boss, the flange, the slot cut and the spline profile (against the solver's region area). Local mode draws those sketches and checks they are fully defined.
  - Placeholders such as `${0.regions.0.ref}` splice earlier tool results into later calls.
- `llm.test.ts`: the proxy path against a stubbed `fetch` (streamed and whole answers, `anthropic_content` kept and stripped for other hosts, errors inside a stream, no retry once text is shown).
- `services/gc-server/tests/ai.rs`: the proxy against mock hosts, including the native Anthropic dialect.
- `packages/mcp`: `npx vitest run`.
  - The SDK client against a mocked REST layer.
  - A live smoke test that starts the real binary over stdio against gc-server on `127.0.0.1:8080`, with a throwaway user and token.

## Adding a tool

1. **Does it read or change a Component, and is it useful to both assistants?** Then add it to `engine.ts`:
   - Give it a `ToolDef` with `name`, a one-paragraph `description` (say what it returns and how to get its inputs), a strict `parameters` schema (`additionalProperties: false`), and `mutates` (and `destructive`) when it changes or deletes something.
   - In `run`, build the op, then call `commit(op, { kind, features, label })`. `label` is past tense ("Added …"), because the change card and the history use it.
   - Return compact JSON: `ok`, a `summary`, and what the next call needs (ids, refs). The rebuild state is added for you.
2. **Is it a new feature kind?** Add it to the gc-core catalogue (`crates/gc-core/src/features.rs`). Its `add_<kind>` tool appears on its own; add a line to `KIND_NOTES` in `catalog.ts` if its references need explaining.
3. **Is it app-only (UI or browser state)?** Prefer a C4 command with `description` and `params`; `run_command` reaches it. For a tool that must stage document changes, add it to `toolset.ts` and apply through the transaction.
4. **Is it MCP-only (documents, files, branches)?** Add it to `documentTools` in `packages/mcp/src/tools.ts`, and add a row to its README.
5. **Test it.**
   - Add a unit test in `ai-core` (`engine.test.ts`, which uses the wasm-backed `testing/wasmHost.ts`).
   - Add a scripted scenario in `apps/web/src/ai/agent/loop.test.ts`.
   - If the tool changes geometry, add a server-mode check to `assistant.mjs` or to `packages/mcp/src/live.test.ts`.
