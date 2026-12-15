/**
 * Learn centre content. Tool reference pages are generated from the feature
 * catalogue (so docs never drift from the product); guides, tool notes and
 * pathways are written here. Lessons are in learn/lessons.
 */

export interface Guide {
  id: string;
  title: string;
  minutes: number;
  /**
   * Lightweight markdown: paragraphs, `- ` lists, `**bold**`, `code`, tables with `|`. The general guides
   * carry it here; a track's guides leave it out and keep it in public/learn/guides/<id>.md, fetched
   * when the guide is opened (guideBody), so long reading never weighs on the app's bundles.
   */
  body?: string;
  tags: string[];
  /** The track it belongs to on Learn's home (learn/lessons/types.ts TRACKS). */
  track?: import("./lessons/types").TrackId;
  /** Where its numbers come from, listed under the guide. */
  sources?: { title: string; url: string }[];
}

// Lessons live in learn/lessons (index.ts lists them; load.ts loads their steps).
export type { Lesson, LessonMeta, LessonStep } from "./lessons/types";

export interface Pathway {
  id: string;
  title: string;
  audience: string;
  items: { kind: "guide" | "lesson" | "tool"; id: string }[];
}

// ---------------------------------------------------------------- tool notes
/** Extra how-to notes per feature kind, appended to the generated reference. */
export const TOOL_NOTES: Record<string, { steps: string[]; tips: string[]; scad?: string }> = {
  sketch: {
    steps: [
      "Double-click a plane (Top, Front, Right) in the feature list, or select a planar face and press Sketch.",
      "Pick a tool: **L** line, **R** rectangle, **C** circle, **A** arc, **P** point.",
      "Add dimensions with **D** — type values with units (`20 mm`, `1 in`) or variables (`wall * 2`).",
      "Add constraints from the constraint bar; points turn solid when fully constrained.",
      "Press **Finish sketch**.",
    ],
    tips: [
      "Lines drawn within 3° of horizontal/vertical get the constraint automatically.",
      "Clicking an existing point reuses it — no coincident constraint needed.",
      "Press **Q** to toggle construction geometry (ignored by extrude).",
      "The status pill shows remaining degrees of freedom; red means conflicting constraints.",
    ],
    scad: "// A sketch is like a 2D OpenSCAD shape\nsquare([40, 20]);",
  },
  extrude: {
    steps: ["Click Extrude (Shift+E).", "Click one or more sketch regions or planar faces.", "Choose New body / Add / Remove / Intersect.", "Set the depth or end type and press Done."],
    tips: ["Symmetric extrudes half the depth each way.", "Remove with Through all makes cut-outs that survive thickness changes.", "A draft angle tapers the sides for moulded parts."],
    scad: "linear_extrude(height = 10) square([40, 20]);",
  },
  revolve: {
    steps: ["Sketch a profile on one side of an axis line.", "Click Revolve, select the region, then the axis.", "Set the angle (360° for a full turn)."],
    tips: ["The profile must not cross the axis.", "Use a construction line as the axis."],
    scad: "rotate_extrude(angle = 360) translate([10, 0]) square([5, 20]);",
  },
  fillet: {
    steps: ["Click Fillet (Shift+F).", "Click edges (Shift-click a face to take all its edges).", "Set the radius."],
    tips: ["Fillet late in the feature list; downstream features referencing filleted edges are fragile.", "If a fillet fails, try a smaller radius or fewer edges at a time."],
  },
  chamfer: { steps: ["Click Chamfer.", "Select edges.", "Set the distance."], tips: ["Chamfers are cheaper to machine than fillets on external edges."] },
  shell: { steps: ["Click Shell.", "Select the faces to remove (the openings).", "Set the wall thickness."], tips: ["Shell before adding small fillets for best reliability."] },
  hole: {
    steps: ["Sketch points where the holes go.", "Click Hole (Shift+H) and select the points.", "Choose style (simple, counterbore, countersink), type and standard size.", "Choose Through all or Blind."],
    tips: ["Tapped holes keep their thread callout for drawings (e.g. `M5x0.8 - 6H ▽ 8`).", "Counterbore and countersink sizes default to the standard; type a value to override."],
  },
  linear_pattern: { steps: ["Click Linear pattern.", "Select features or bodies.", "Select a direction (edge or axis), set count and spacing."], tips: ["Pattern features (not bodies) to keep holes as holes."] },
  circular_pattern: { steps: ["Click Circular pattern.", "Select features or bodies and an axis.", "Set count and total angle."], tips: ["360° with 6 copies spaces them 60° apart."] },
  mirror: { steps: ["Click Mirror.", "Select features or bodies and a mirror plane."], tips: ["Model half of a symmetric part and mirror it — edits stay symmetric."] },
  boolean: { steps: ["Click Boolean.", "Pick Union, Subtract or Intersect.", "Select target and tool bodies."], tips: ["Keep tools to reuse a cutter body."] },
  scad: {
    steps: ["Click OpenSCAD in the Code group.", "Type or paste OpenSCAD code.", "Customizer variables (`// [min:step:max]`) become feature parameters."],
    tips: ["The result is exact geometry: you can fillet it, mate to it and export STEP.", "Use a separate OpenSCAD tab for longer programs and libraries."],
    scad: "difference() {\n  cube(20, center = true);\n  sphere(13);\n}",
  },
  sheet_metal: { steps: ["Sketch the base outline.", "Click Sheet metal base, select the region, set thickness, bend radius and K-factor.", "Add Edge flanges on the sheet edges."], tips: ["K-factor 0.44 suits mild steel; aluminium is often 0.38–0.42.", "The flat pattern updates live and exports to DXF with bend lines."] },
  flange: { steps: ["Select one or more sheet-metal edges.", "Set length, angle and position.", "Where two edges meet, pick open, closed or mitred corners."], tips: ["Material inside keeps the outer dimension equal to the flange length.", "Offsets make a partial flange; a bend relief is cut at its ends.", "Flat pattern (Sheet metal menu) shows the bend table and any bend checks."] },
  // R7-B: sheet metal.
  sketched_bend: { steps: ["Sketch a line across a flat face of the sheet.", "Click Sketched bend, pick the line, set the angle and position."], tips: ["Holes and cut-outs that cross the line fold with the bend.", "The smaller side moves; Flip fixed side keeps it."] },
  jog: { steps: ["Sketch a line across a flat face of the sheet.", "Click Jog, pick the line and set the offset."], tips: ["Outside measures between the outer faces of the two flats."] },
  convert_sheet_metal: { steps: ["Model a thin or shelled solid.", "Click Convert to sheet metal and pick the face that stays fixed."], tips: ["Sharp edges between walls become bends; joints the flat pattern cannot open are ripped with corner relief."] },
  unfold: { steps: ["Click Unfold: the sheet-metal part lies flat.", "Sketch on its top and cut across the bends.", "Add Fold to fold it back with the cuts."], tips: ["Cuts made flat keep their flat shape in the flat pattern."] },
  fold: { steps: ["After Unfold and your cuts, click Fold."], tips: ["Only cuts are carried back; material added while flat is reported."] },
  plane: {
    steps: [
      "Click Plane.",
      "Choose a method: Offset, Angled, Mid plane, Three point, Point and line, Point and plane, or Point normal.",
      "Pick the references that method needs — a plane and offset, an edge and an angle, two faces, three sketch points, and so on.",
    ],
    tips: ["Offset and mid planes are good sketch bases for lofts.", "Angled needs a straight edge (the hinge) and a plane to measure from.", "Three point and Point and plane use sketch points; place them first."],
  },
};

// ---------------------------------------------------------------- guides
export const GUIDES: Guide[] = [
  {
    id: "basics",
    title: "Thrivima in 5 minutes",
    minutes: 5,
    tags: ["beginner"],
    body: `Thrivima models are **feature-based**: a list of steps (sketch, extrude, fillet…) that rebuilds whenever you change a value. Edit any feature and everything after it updates.

- **Documents** hold tabs: Components (parametric parts), OpenSCAD files, assemblies, drawings.
- **Every change is versioned.** Open [Versions & history](cmd:panel.versions) to see each edit; you can always go back.
- **Navigation:** right-drag orbits, middle-drag pans, the wheel zooms to the cursor. Pick your CAD's mouse style in [Preferences](cmd:app.preferences).
- **Search everything** with **Ctrl K**: every tool, panel, document and help page.
- **Ask for help in words.** In a Component the [Assistant](guide:assistant) can explain, build or change features for you.

Start with the lesson [Your first part](lesson:first-part).`,
  },
  {
    id: "coming-from-solidworks",
    title: "Coming from SolidWorks",
    minutes: 4,
    tags: ["migration"],
    body: `Choose [Mouse navigation: SolidWorks](cmd:nav.preset.solidworks): middle-drag orbits, Ctrl+middle pans.

| SolidWorks | Thrivima |
|---|---|
| Part | Component (can hold many parts) |
| Extruded Boss / Cut | Extrude with New / Add / Remove |
| Hole Wizard | Hole (ISO / ANSI tables, callouts kept) |
| Equations / Global variables | [Variables](guide:variables) (units-aware expressions) |
| Configurations | Configurations (per component) |
| Mates | Mates on connectors, plus SolidWorks-style geometric mates |
| PDM revisions | Versions, branches and releases built in |

Shift+S sketch, Shift+E extrude, Shift+F fillet, Shift+H hole. Press **?** for every shortcut. Then try [Your first part](lesson:first-part).`,
  },
  {
    id: "coming-from-fusion",
    title: "Coming from Fusion",
    minutes: 3,
    tags: ["migration"],
    body: `Choose [Mouse navigation: Fusion](cmd:nav.preset.fusion): Shift+middle orbits, middle pans.

| Fusion | Thrivima |
|---|---|
| Timeline | Feature list with rollback ("Roll back to here") |
| Components / bodies | Parts (bodies) in a Component, instances in an Assembly |
| Joints | Mates (revolute, slider, cylindrical, pin-slot, planar, ball, fastened) and relations (gear, rack & pinion, screw) |
| User parameters | [Variables](guide:variables) |`,
  },
  {
    id: "coming-from-onshape",
    title: "Coming from Onshape",
    minutes: 3,
    tags: ["migration"],
    body: `Thrivima's own words for the things you will use most:

- **Component**: the modelling tab. Sketches and features build one or more parts in it, each with its own feature list.
- **Assembly**: places instances of parts and moves them with mates.
- **Connectors**: frames on faces, edges and hole axes that mates join, so a mate follows the geometry when a part changes.
- **Origin and planes**: every Component starts with an origin and the Top, Front and Right planes to sketch on.
- **Versions and branches**: name a version at any point, branch to try an idea, and merge it back through a design review with a visual geometric diff. See [Versions, branches and history](guide:versions).
- **Mouse navigation**: by default right-drag orbits, middle-drag pans and the wheel zooms. To keep the mouse mapping you are used to, choose [Mouse navigation: Onshape](cmd:nav.preset.onshape).

Also built in: **OpenSCAD** (as a tab or as a feature inside a Component) and **self-hosting** for air-gapped teams.`,
  },
  {
    id: "coming-from-openscad",
    title: "Coming from OpenSCAD",
    minutes: 4,
    tags: ["migration", "code"],
    body: `Your \`.scad\` files run as-is in an **OpenSCAD tab** — the interpreter matches OpenSCAD 2021 output within 0.1% volume on our test corpus.

- Annotate top-level variables (\`width = 20; // [10:1:50]\`) and they become **Customizer** sliders.
- Every edit is versioned; name versions instead of copying files.
- Use the **OpenSCAD feature** in a Component to mix code with sketches, fillets and holes — the result is exact B-rep geometry you can export to STEP.

Try it with the lesson [OpenSCAD with the Customizer](lesson:customizer).

Supported: \`text()\` with Liberation Sans (OpenSCAD's default font), \`import()\` of STL/OFF and \`surface()\` (upload files in the OpenSCAD tab).`,
  },
  {
    id: "variables",
    title: "Variables and expressions",
    minutes: 3,
    tags: ["parametric"],
    body: `Any numeric field accepts expressions with units:

- \`20 mm\`, \`1.5 in\`, \`45 deg\`
- \`wall * 2 + 1 mm\`
- \`max(width / 4, 5 mm)\`, \`sqrt(area)\`, \`sin(30 deg)\`

Define variables in the **Variables** panel of a Component (on the right-hand rail); the lesson [Drive a model with variables](lesson:variables) walks through it. Mixing units converts automatically; adding a length to an angle is an error, shown right next to the field.`,
  },
  {
    id: "versions",
    title: "Versions, branches and history",
    minutes: 3,
    tags: ["collaboration"],
    body: `- **History** lists every change (micro-versions). Undo only reverts *your* edits, even while others edit the same document.
- **Versions** are named snapshots. Drawings and assemblies can reference a version so they don't change unexpectedly.
- **Branches** let you try ideas without affecting main. Make one from the branch menu in the header with **New branch from here…** ([New branch](cmd:branch.create)): name it and you are on it. Merge it back through a **design review**, which lists every change (features, parameters, variables, assembly mates and parts, drawing sheets, BOM properties) and shows a 3D diff of added and removed material.`,
  },
  {
    id: "assistant",
    title: "Work with the assistant",
    minutes: 3,
    tags: ["ai", "assistant"],
    body: `The **Assistant** is a chat beside your Component. It sees the feature list, the parts and what you have selected, and it changes the model through the same commands you use, so every change it makes is an ordinary step you can undo, review and version.

- **Open it** from the right-hand rail of a Component, or [Ask the assistant](cmd:panel.assistant). Right-click a face or edge and choose **Ask assistant** to name it in your message.
- **Ask in words:** "Add 2 mm fillets to the top edges", "Make the plate 20 mm thicker", "Why did Extrude 2 fail?"
- **Check its work** in the feature list, then keep it or press Undo.

The assistant needs a model host set up by your administrator (or your own key in its settings). Everything else in Thrivima works without it.`,
  },
];

export const PATHWAYS: Pathway[] = [
  {
    id: "beginner",
    title: "Beginner to first printable part",
    audience: "New to CAD",
    items: [
      { kind: "guide", id: "basics" },
      { kind: "lesson", id: "first-part" },
      { kind: "tool", id: "sketch" },
      { kind: "tool", id: "extrude" },
      { kind: "tool", id: "fillet" },
      { kind: "guide", id: "versions" },
    ],
  },
  {
    id: "engineer",
    title: "Professional modelling",
    audience: "Mechanical engineers",
    items: [
      { kind: "guide", id: "coming-from-solidworks" },
      { kind: "guide", id: "variables" },
      { kind: "lesson", id: "variables" },
      { kind: "tool", id: "hole" },
      { kind: "tool", id: "linear_pattern" },
      { kind: "tool", id: "shell" },
      { kind: "tool", id: "sheet_metal" },
    ],
  },
  {
    id: "coder",
    title: "Code-first CAD",
    audience: "OpenSCAD users and programmers",
    items: [
      { kind: "guide", id: "coming-from-openscad" },
      { kind: "lesson", id: "customizer" },
      { kind: "tool", id: "scad" },
      { kind: "guide", id: "versions" },
    ],
  },
];
