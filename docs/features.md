# Thrivima features

Everything Thrivima does today, area by area. The README has the short version; the server's REST and WebSocket protocol is in `services/gc-server/README.md`.

## Modelling (Component)

- **Sketcher:**
  - lines, rectangles, circles, arcs, slots, polygons, splines, points
  - every constraint type, and driving dimensions written as expressions (`=bolt_d*2`)
  - trim, fillet and mirror
  - a solver that runs in the browser, drags in under 8 ms, and shows the remaining degrees of freedom
- **Solid features:**
  - extrude, revolve, sweep, loft
  - fillet, chamfer, shell, draft
  - hole (ISO/UNC: clearance, tapped, counterbore, countersink)
  - cosmetic thread
  - rib (gussets and housing ribs, with draft), wrap / emboss / deboss / scribe of sketch regions or text onto planar, cylindrical and conical faces, coil, and springs (compression, extension, torsion) that report their rate
  - linear/circular pattern, mirror, boolean, transform
  - reference planes
  - reference images: a **canvas** (a photo or drawing on a plane, placed with handles, calibrated by two points, traced into a sketch) and **decals** on faces
- **Surface, sheet metal and scripting:**
  - surface extrude/loft, thicken
  - surface modelling: boundary surface, fill (contact, tangent, curvature), knit (into a solid), trim (by surface, plane, projected curves or each other), offset surface, surface fillet, extend surface; agents get the same through MCP, with `surface_info` and free-edge queries
  - sheet metal: base flange or Convert to sheet metal, edge flanges (positions, offsets, open/closed/mitred corners, bend and corner relief), hems, sketched bends and jogs, Unfold/Fold to cut across bends; rules with K-factor, bend allowance or deduction and gauge tables; an exact flat pattern (Σ flats + Σ bend allowances) with bend table and bend checks, exported as layered DXF or SVG and placed on drawings
  - weldments: frames of T-slot, EN tube, angle, channel, I-beam, flat bar or your own library profiles (pierce point, mirror, mitre or butt corners with a weld gap), trim/extend and coping, end caps, gussets, fillet weld beads with a weld table, and a cut list (CSV, and as a drawing table)
  - SCAD feature (OpenSCAD inside a Component)
  - **GraphiScript**: sandboxed JavaScript custom features whose parameters become dialog fields
- **Parameters.** Variables and expressions with units (`5 mm + 1 in`). **Configurations** override variables, feature parameters and suppression, edited as a **design table** (CSV/TSV in and out, errors per cell); an assembly instance can pick one.
- **Stable references.** Faces and edges keep persistent names, so fillets, mates and drawing dimensions survive upstream edits.

## OpenSCAD

- A clean-room interpreter compiled to WASM, with Manifold booleans and the Customizer.
- It also supports `text()`, `import()` and `surface()`.
- The regression corpus matches the `openscad` binary within 0.1% volume and 0.01 mm bounding box.
- On the server, the same tree becomes exact B-rep (OCCT).

## Assemblies and BOM

- **Mates:**
  - fastened, revolute, slider, cylindrical, planar, ball, pin-slot, parallel
  - geometric mates
  - **gear, rack and pinion, screw and linear coupler** relations
- **Assembly tools:**
  - automatic connectors on faces
  - dragging that respects mates, mate animation, exploded views
- **Robots** (assembly tab, Robot group):
  - joints with limits, named poses, a zero set at any pose and a calibration offset per joint
  - materials per part or per link, with infill for printed parts and a mass for bought ones
  - drag the gripper and the joints follow within their limits (damped least-squares IK); the reach envelope as a point cloud
  - trajectories: keyframes under a speed limit, a collision check along the motion, CSV and ROS-style JSON for LeRobot or ROS
  - URDF and MJCF export with decimated visual meshes and convex-hull collisions, read back and checked against the assembly's own kinematics
  - interference pairs set aside are saved in the document; assembly STEP export keeps the product structure (server)
- **BOM:**
  - live from the assembly: flattened, structured, parts-only or top-level views
  - formula columns, editable properties, stable item numbers
  - one line per configuration
  - CSV export

## Drawings

- **Views:**
  - exact hidden-line views from the server (OCCT HLR)
  - ISO first-angle or ANSI third-angle layout, at standard scales
  - projected, section (hatched), detail and isometric views
- **Annotation:**
  - associative dimensions and auto-dimensioning
  - automatic **hole callouts** from hole metadata
  - **GD&T** feature control frames (including composite), datums, surface texture
  - notes, balloons, BOM table
  - ISO 7200 / ASME title block and a revision table
- **Export:** PDF (all sheets), SVG and DXF R12. The drawing engine is a separate WASM module, loaded only when a Drawing tab opens.

## Version control and collaboration

- **History:** every edit is an invertible op. You can scrub micro-versions, name versions and work on branches.
- **Merging:**
  - 3-way merge with per-conflict resolution
  - **design reviews**: CAD pull requests with reviewers, approvals and merge
- **Comparing versions:**
  - a readable diff ("Extrude 1 · depth: 10 mm → 25 mm")
  - a **3D diff** with added material in green and removed material in red
- **Releases:** revisions A, B, … AA, with approvers, released and obsolete states.
- **Real-time co-editing:**
  - presence, and **follow mode** (follow someone's tab and camera)
  - comments with @mentions, and a notification centre
- **Teams and administration:**
  - organisations, nested teams, document and project roles, share links, audit log (CSV)
  - **OIDC single sign-on**, with enforcement per domain
  - **SCIM 2.0** user and group provisioning
  - password reset and login rate limiting

## Platform

- **Learn hub:** tool pages, interactive lessons, onboarding, and "coming from" guides.
- **Assistant attachments:** drop PDFs, images, spreadsheets, text and STEP files into the assistant chat; the server reads them (natively for Claude, as text and images for OpenAI-compatible models), as data the model may not take orders from.
- **Automation:** a Python SDK (`sdk/python`) and a REST/WebSocket API (`services/gc-server/README.md`).
- **Local deployment:** Docker and Docker Compose setup (`deploy/`, `docs/self-hosting.md`).
- **Phones and tablets:**
  - Docks and panels open as bottom sheets (peek, half, full) above a bottom bar, and the header folds into More actions.
  - The model is driven by touch: one finger orbits, two pan, pinch zooms, tap selects, a long press opens the context menu, a double tap fits.
  - Value fields bring a compact keypad.
  - Tables become cards at phone width.
  - Every control is 44 px or more (`e2e/mobile.mjs` verifies the mobile layout).
- **Bundle size:** the first load stays under 3 MiB gzipped, checked by `tools/check-bundle.mjs`.

## Known gaps

- **Not built yet:**
  - CAM beyond 3-axis milling: turning, 4/5-axis, scallop finishing, thread milling and engraving; user-scripted (JavaScript) posts
- **Approximate or limited:**
  - 3D PMI (R7-F): STEP AP242 carries dimensions, geometric tolerances and datums semantically; surface finish and notes go in a `.pmi.json` side-car, an ISO 286 fit is written as its nominal size, and there is no 3D PDF. Thickness and deviation analysis work on the display mesh (accurate to its chord tolerance); draft and curvature are exact at its vertices. Analysis and PMI need a server.
  - Manufacturability (R7-I): rules are the shipped packs (Protolabs, Protolabs Network/Hubs, Prusa and Formlabs numbers where cited, "typical" elsewhere) with per-document overrides; organisation shop profiles are not built (the seam is `Resolved::new` in `regen/dfm/packs.rs`). Laser cutting, casting and texture-depth draft are not checked yet. Wall thickness, undercut and access are ray cast on the display mesh. Each check run rebuilds the Component on the server (results are cached per body, but there is no shared B-rep cache with the regeneration). Without a server, only the build-volume and overhang checks run, in the browser on the meshes of OpenSCAD tabs (a local Component has no solids); the panel lists what needs the server. The lazily loaded DFM panel is about 18 KB gzipped.
  - Drawings in local mode draw OpenSCAD tabs from their meshes (approximate hidden lines, facets show); Component views need the server.
  - Drawing layout: Arrange annotations (and Auto-dimension) move overlapping annotations clear; section and detail markup on the parent view is not moved.
  - Several nodes on one database: edits, rate limits and SSO state are shared, but presence (cursors) is per node, so route a document's editors to one node (docs/self-hosting.md).
  - SAML single logout is not implemented, and encrypted assertions are not accepted.
  - Release items are whole tabs in the UI; the API also accepts individual parts.
