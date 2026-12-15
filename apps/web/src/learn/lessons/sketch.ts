/**
 * Track "Sketching": the 2D behind every feature, a lesson per skill. Each
 * demo builds on whatever is in the document (the learner's own sketch or
 * the demo's), so "Do it for me" works at any step.
 */
import type { Document } from "../../doc/types";
import { construction, count, fullyDefined, last, lastId, regionCount, sketchConstraints, sketchEntities, sketchGeom, variableExpr } from "./checks";
import type { DemoContext, Lesson } from "./types";

const DIMENSIONS = ["length", "distance", "h_distance", "v_distance", "point_line_distance"];

/** The newest sketch's lines (non-construction), in drawing order. */
function lines(c: DemoContext | Document) {
  const doc = "doc" in c ? c.doc : c;
  const f = last(doc, "sketch");
  const g = sketchGeom(f);
  const cons = new Set(f ? construction(f) : []);
  return (g?.entities.filter((e) => e.type === "line" && !cons.has(e.id)) ?? []) as unknown as { id: string; p1: string; p2: string }[];
}
const line = (c: DemoContext, i: number) => lines(c)[i]?.id ?? `e${i + 1}`;
/** The newest sketch's first real circle (not a construction helper an offset or pattern left). */
const firstCircle = (c: DemoContext) => {
  const f = last(c.doc, "sketch");
  const cons = new Set(f ? construction(f) : []);
  return sketchGeom(f)?.entities.find((e) => e.type === "circle" && !cons.has(e.id))?.id ?? "h";
};
const sketch = (c: DemoContext) => lastId(c, "sketch");
const dimsWithExpr = (d: Document, name: string) => {
  let n = 0;
  for (const f of [last(d, "sketch")]) n += sketchGeom(f)?.constraints.filter((k) => String(k.expr ?? "").includes(name)).length ?? 0;
  return n;
};
const RECT = { type: "polyline", id: "box", points: [[0, 0], [50, 0], [50, 30], [0, 30]], closed: true };
/** A rectangle the way the Rectangle tool draws one: four lines, kept horizontal and vertical, not yet sized. */
const rectangle = (plane = "plane:top", name = "Sketch 1") => ({
  tool: "create_sketch",
  args: {
    plane,
    name,
    entities: [{ ...RECT, points: [[10, 5], [60, 5], [60, 35], [10, 35]] }],
    constraints: [
      { type: "horizontal", line: "box.e1" },
      { type: "vertical", line: "box.e2" },
      { type: "horizontal", line: "box.e3" },
      { type: "vertical", line: "box.e4" },
    ],
  },
});

export const LESSONS: Lesson[] = [
  // ---------------------------------------------------------------- 1
  {
    id: "sketch-shapes",
    title: "Lines, rectangles and circles",
    summary: "Draw with the three tools you will use most, and see how closed shapes become regions.",
    minutes: 5,
    track: "sketch",
    level: 1,
    start: "blank",
    tab: "part_studio",
    tools: ["sketch"],
    steps: [
      {
        title: "Start a sketch on the Top plane",
        hint: "Double-click “Top” in the feature list, or press Sketch on Top.",
        body: "A sketch lives on a plane. The view turns to look straight at it, and the sketch toolbar appears.",
        target: [
          { selector: ".tree li", name: "Top", side: "right" },
          { selector: "button", name: "Sketch on Top" },
        ],
        done: (d) => count(d, "sketch") > 0,
        demo: [{ tool: "create_sketch", args: { plane: "plane:top", name: "Shapes", entities: [{ type: "point", id: "start", at: [0, 0] }] } }],
      },
      {
        title: "Draw a line",
        hint: "Press L, click where the line starts and click where it ends. Esc stops the tool.",
        body: "Keep clicking and the line tool chains segments end to end, which is how outlines are drawn quickly.",
        target: { selector: "button", name: "Line" },
        done: (d) => sketchEntities(d, "line") >= 1,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_entities: [{ type: "line", id: "slash", from: [-40, -10], to: [-15, 20] }] }) }],
      },
      {
        title: "Draw a rectangle",
        hint: "Press R, then click two opposite corners.",
        body: "The rectangle tool draws four lines and keeps them horizontal and vertical for you.",
        target: { selector: "button", name: "Rectangle" },
        done: (d) => sketchEntities(d, "line") >= 5,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_entities: [{ type: "polyline", id: "box", points: [[0, -15], [40, -15], [40, 15], [0, 15]], closed: true }] }) }],
      },
      {
        title: "Draw a circle inside it",
        hint: "Press C, click the centre inside the rectangle, then click again to set the size.",
        body: "A circle inside a closed shape becomes a hole in that shape's region, and a region of its own.",
        target: { selector: "button", name: "Circle" },
        done: (d) => sketchEntities(d, "circle") >= 1,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_entities: [{ type: "circle", id: "hole", center: [20, 0], diameter: 12 }] }) }],
      },
      {
        title: "Regions: what can be extruded",
        hint: "Look at the shaded areas: the rectangle with a hole, and the disc.",
        body: "Closed loops make regions (shaded); the open line makes none. Extrude and Revolve take regions, so a profile must close. A gap of a fraction of a millimetre is enough to lose a region.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Finish the sketch",
        hint: "Click “Finish sketch”.",
        target: { selector: "button", name: "Finish sketch" },
        done: (d) => regionCount(last(d, "sketch")) >= 2,
        diagnose: (d) => (regionCount(last(d, "sketch")) >= 2 ? null : "The sketch should have two regions: a closed rectangle and a circle inside it."),
        demo: [{ command: "sketch.finish" }],
      },
    ],
  },
  // ---------------------------------------------------------------- 2
  {
    id: "sketch-constraints",
    title: "Constraints: rules shapes keep",
    summary: "Horizontal, vertical, coincident and equal: the rules that turn a doodle into a design.",
    minutes: 6,
    track: "sketch",
    level: 1,
    start: "blank",
    tab: "part_studio",
    prerequisites: ["sketch-shapes"],
    tools: ["sketch"],
    steps: [
      {
        title: "Sketch two loose lines",
        hint: "Start a sketch on Top, press L and draw two separate lines at any angle.",
        body: "Lines drawn freehand go wherever you clicked. Constraints say what must stay true about them, whatever else changes.",
        target: { selector: "button", name: "Line" },
        done: (d) => lines(d).length >= 2,
        demo: [
          {
            tool: "create_sketch",
            args: { plane: "plane:top", name: "Constraints", entities: [{ type: "line", id: "a", from: [-30, -6], to: [8, 4] }, { type: "line", id: "b", from: [14, -18], to: [22, 16] }] },
          },
        ],
      },
      {
        title: "Make the first line horizontal",
        hint: "Select the first line, then press Horizontal in the constraint bar (or H).",
        body: "Horizontal and vertical are measured on the sketch plane, not the screen.",
        target: { selector: "button", name: /^Horizontal/ },
        done: (d) => sketchConstraints(d, "horizontal") >= 1,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_constraints: [{ type: "horizontal", line: line(c, 0) }] }) }],
      },
      {
        title: "Make the second line vertical",
        hint: "Select the second line and press Vertical (or V).",
        target: { selector: "button", name: /^Vertical/ },
        done: (d) => sketchConstraints(d, "vertical") >= 1,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_constraints: [{ type: "vertical", line: line(c, 1) }] }) }],
      },
      {
        title: "Join them at a corner",
        hint: "Drag the end of one line onto the end of the other, or select both ends and press Coincident.",
        body: "Coincident makes two points one. Corners joined this way stay joined when you drag or dimension the lines.",
        target: { selector: "button", name: /^Coincident/ },
        done: (d) => sketchConstraints(d, "coincident") >= 1,
        demo: [
          {
            tool: "edit_sketch",
            args: (c: DemoContext) => {
              const [a, b] = lines(c);
              return { sketch: sketch(c), add_constraints: [{ type: "coincident", a: a?.p2 ?? "a.end", b: b?.p1 ?? "b.start" }] };
            },
          },
        ],
      },
      {
        title: "Make them the same length",
        hint: "Select both lines and press Equal.",
        body: "Equal ties sizes together: dimension one line later and the other follows.",
        target: { selector: "button", name: /^Equal/ },
        done: (d) => sketchConstraints(d, "equal") >= 1,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_constraints: [{ type: "equal", a: line(c, 0), b: line(c, 1) }] }) }],
      },
      {
        title: "Read the glyphs",
        hint: "Look at the small symbols on the lines: each one is a constraint. Click one and press Delete to remove it.",
        body: "Constraints are shown as glyphs next to what they hold. Too many and the sketch conflicts (it turns red); too few and it is under-defined (it can still move). The next lesson makes one exactly defined.",
        kind: "read",
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 3
  {
    id: "sketch-dimensions",
    title: "Dimensions and a fully defined sketch",
    summary: "Size a rectangle, tie it to the origin, and watch it turn from blue to black.",
    minutes: 6,
    track: "sketch",
    level: 2,
    start: "blank",
    tab: "part_studio",
    prerequisites: ["sketch-constraints"],
    tools: ["sketch"],
    steps: [
      {
        title: "Draw a rectangle away from the origin",
        hint: "Start a sketch on Top, press R and draw a rectangle that does not touch the origin.",
        body: "This rectangle is square but unsized and floating: it has four degrees of freedom (width, height, and where it sits).",
        target: { selector: "button", name: "Rectangle" },
        done: (d) => lines(d).length >= 4,
        demo: [rectangle("plane:top", "Plate")],
      },
      {
        title: "Dimension the width: 50 mm",
        hint: "Press D, click the bottom edge, click below it to place the dimension, type 50 and press Enter.",
        body: "A dimension removes one degree of freedom and records design intent: this edge is 50 mm, on purpose.",
        target: { selector: "button", name: "Dimension" },
        done: (d) => sketchConstraints(d, ...DIMENSIONS) >= 1,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_constraints: [{ type: "length", line: line(c, 0), value: 50 }] }) }],
      },
      {
        title: "Dimension the height: 30 mm",
        hint: "Press D, click a side edge, place it, type 30.",
        target: { selector: "button", name: "Dimension" },
        done: (d) => sketchConstraints(d, ...DIMENSIONS) >= 2,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_constraints: [{ type: "length", line: line(c, 1), value: 30 }] }) }],
      },
      {
        title: "Put a corner on the origin",
        hint: "Drag the bottom-left corner onto the origin (it snaps), or select the corner and the origin and press Coincident.",
        body: "Tying the sketch to the origin fixes where it is. Now nothing can move: the sketch is fully defined and turns black.",
        target: { selector: "button", name: /^Coincident/ },
        done: (d) => fullyDefined(last(d, "sketch")),
        diagnose: (d) => (fullyDefined(last(d, "sketch")) ? null : "Something can still move: check the width, the height and that a corner sits on the origin."),
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_constraints: [{ type: "coincident", a: lines(c)[0]?.p1 ?? "box.v1", b: "origin" }] }) }],
      },
      {
        title: "Why define it fully?",
        hint: "Drag an edge: nothing moves. The status bar says “Fully defined”.",
        body: "A fully defined sketch only changes when you change a number. Under-defined sketches can shift when you edit something else, and the features built on them shift too. Professionals define every production sketch.",
        kind: "read",
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 4
  {
    id: "sketch-variables",
    title: "Sketch dimensions from variables",
    summary: "Size a sketch with named variables, then resize the design by changing one number.",
    minutes: 5,
    track: "sketch",
    level: 2,
    start: "blank",
    tab: "part_studio",
    prerequisites: ["sketch-dimensions", "variables"],
    tools: ["sketch", "variables"],
    steps: [
      {
        title: "Create a variable width = 80 mm",
        hint: "Open Variables on the right-hand rail, type width and 80 mm, press Add.",
        target: { selector: "[data-dock-button]", name: "Variables", side: "left" },
        done: (d) => variableExpr(d, "width") !== undefined,
        demo: [{ tool: "set_variable", args: { name: "width", value: "80 mm" } }],
      },
      {
        title: "Draw a rectangle",
        hint: "Start a sketch on Top and draw a rectangle.",
        target: { selector: "button", name: "Rectangle" },
        done: (d) => lines(d).length >= 4,
        demo: [rectangle("plane:top", "Base")],
      },
      {
        title: "Dimension its width as width",
        hint: "Press D, click the bottom edge, place it, and type #width (the # starts a variable name).",
        body: "The dimension now reads width = 80 mm. It follows the variable from here on.",
        target: { selector: "button", name: "Dimension" },
        done: (d) => dimsWithExpr(d, "width") >= 1,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_constraints: [{ type: "length", line: line(c, 0), value: "width" }] }) }],
      },
      {
        title: "Change the variable to 120 mm",
        hint: "In Variables, click the value of width, type 120 mm and press Enter. The rectangle stretches.",
        body: "One number, many places: use the same variable in several sketches and features, and the whole design resizes together.",
        target: { selector: '[data-dock-panel="variables"]', side: "left" },
        done: (d) => /^\s*120\s*mm\s*$/.test(variableExpr(d, "width") ?? ""),
        demo: [{ tool: "set_variable", args: { name: "width", value: "120 mm" } }],
      },
    ],
  },
  // ---------------------------------------------------------------- 5
  {
    id: "sketch-construction",
    title: "Construction lines and symmetry",
    summary: "Use a centre line that guides the design without becoming part of it.",
    minutes: 6,
    track: "sketch",
    level: 2,
    start: "blank",
    tab: "part_studio",
    prerequisites: ["sketch-constraints"],
    tools: ["sketch"],
    steps: [
      {
        title: "Draw a vertical centre line",
        hint: "Start a sketch on Front, draw a vertical line through the origin, select it and press Construction (or Q).",
        body: "Construction geometry is drawn dashed. It can carry constraints and dimensions but never makes a region.",
        target: { selector: "button", name: /^Construction/ },
        done: (d) => {
          const f = last(d, "sketch");
          return !!f && construction(f).length > 0;
        },
        demo: [
          {
            tool: "create_sketch",
            args: { plane: "plane:front", name: "Profile", entities: [{ type: "line", id: "axis", from: [0, -10], to: [0, 40], construction: true }], constraints: [{ type: "vertical", line: "axis" }, { type: "coincident", a: "axis.start", b: "origin" }] },
          },
        ],
      },
      {
        title: "Draw a shape on one side",
        hint: "Draw a closed outline with the line tool, starting and ending on the centre line.",
        target: { selector: "button", name: "Line" },
        done: (d) => lines(d).length >= 3,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_entities: [{ type: "polyline", id: "half", points: [[0, 0], [25, 0], [15, 30], [0, 30]], closed: true }] }) }],
      },
      {
        title: "Mirror it across the centre line",
        hint: "Select the outline's lines, then the centre line, and press Mirror.",
        body: "Mirror makes a copy that stays symmetric: change one side and the other follows, because symmetry constraints hold them.",
        target: { selector: "button", name: /^Mirror/ },
        done: (d) => sketchConstraints(d, "symmetric") >= 1 || lines(d).length >= 6,
        demo: [
          {
            tool: "edit_sketch",
            args: (c: DemoContext) => ({
              sketch: sketch(c),
              add_entities: [{ type: "polyline", id: "other", points: [[0, 0], [-25, 0], [-15, 30], [0, 30]], closed: true }],
              add_constraints: [{ type: "symmetric", a: "half.v2", b: "other.v2", line: "axis" }],
            }),
          },
        ],
      },
      {
        title: "Construction never extrudes",
        hint: "Finish the sketch: the shaded region is the outline only; the centre line stays a guide.",
        body: "Use construction lines for centre lines, bolt circles, and any reference you want to dimension to without cutting along it.",
        kind: "read",
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 6
  {
    id: "sketch-patterns",
    title: "Offsets and patterns in a sketch",
    summary: "Make an outline's inner wall with Offset, and a row of holes with a pattern.",
    minutes: 6,
    track: "sketch",
    level: 3,
    start: "blank",
    tab: "part_studio",
    prerequisites: ["sketch-dimensions"],
    tools: ["sketch"],
    steps: [
      {
        title: "Draw a 100 × 40 mm plate outline",
        hint: "Start a sketch on Top and draw a rectangle, 100 mm wide and 40 mm high.",
        target: { selector: "button", name: "Rectangle" },
        done: (d) => lines(d).length >= 4,
        demo: [{ tool: "create_sketch", args: { plane: "plane:top", name: "Plate", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 100, height: 40, fixed: true }] } }],
      },
      {
        title: "Offset it inwards by 3 mm",
        hint: "Select the outline's edges, press Offset, drag inwards and type 3.",
        body: "Offset copies a whole outline at a fixed distance, keeping corners joined. Wall thickness, gaskets and lips start this way.",
        target: { selector: "button", name: /^Offset/ },
        done: (d) => lines(d).length >= 8,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_operations: [{ type: "offset", id: "wall", of: lines(c).map((l) => l.id), distance: 3, side: "inside" }] }) }],
      },
      {
        title: "Add a 6 mm hole",
        hint: "Press C and draw a circle near the left end; dimension its diameter to 6 mm.",
        target: { selector: "button", name: "Circle" },
        done: (d) => sketchEntities(d, "circle") >= 1,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_entities: [{ type: "circle", id: "h", center: [-35, 0], diameter: 6 }] }) }],
      },
      {
        title: "Pattern it: 5 holes, 17.5 mm apart",
        hint: "Select the circle, press Linear pattern, set the count to 5 and the spacing to 17.5 mm along X.",
        body: "A sketch pattern keeps every copy tied to the first: resize the original and all of them follow. Change the count later and the row updates.",
        target: { selector: "button", name: /pattern/i },
        done: (d) => sketchEntities(d, "circle") >= 5,
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: sketch(c), add_operations: [{ type: "linear_pattern", id: "row", of: [firstCircle(c)], direction: "x", count: 5, spacing: 17.5 }] }) }],
      },
    ],
  },
];
