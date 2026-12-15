/**
 * Track "Solid modelling" (learn/lessons/types.ts TRACKS): one lesson per
 * solid tool, each going through the tool's main options, when to pick
 * which, and the mistakes people make with it. Demos find what they work on
 * by reading the document (the demo's feature by name, else the learner's
 * newest of that kind), and faces and edges with find_faces / find_edges,
 * so "Do it for me" also works on the learner's own model.
 *
 * Kernel notes (checked against the server, 2026-11): the separate Draft
 * feature does not build yet ("use a draft angle on Extrude"), so the draft
 * lesson drafts with Extrude; Sweep follows a bend only along a joined path
 * (Composite curve), so the sweep lesson joins its path first.
 */
import type { Document, Feature } from "../../doc/types";
import { construction, count, feats, param, regionCount, sketchGeom } from "./checks";
import type { DemoCall, DemoContext, Lesson } from "./types";

// ---------------------------------------------------------------- reading the document

const refsOf = (f: Feature | undefined, key: string): string[] => {
  const p = f?.params[key];
  return p?.t === "refs" ? p.v : [];
};
const opOf = (f: Feature) => param(f, "operation") ?? "new";
const isOn = (f: Feature | undefined, key: string) => param(f, key) === "true";
/** A length or angle as typed ("3 deg", "40 mm"), as a number; NaN for an expression. */
const valueOf = (f: Feature | undefined, key: string) => parseFloat(param(f, key) ?? "");
const withOp = (d: Document, kind: string, operation: string) => feats(d, kind).filter((f) => opOf(f) === operation);

/** The feature a demo made, by its name, else the newest of its kind that passes `ok` (the learner's own). */
function pick(d: Document, kind: string, name: string, ok: (f: Feature) => boolean = () => true): Feature | undefined {
  const list = feats(d, kind);
  return list.find((f) => f.name === name) ?? list.filter(ok).at(-1);
}
const idOf = (c: DemoContext, kind: string, name: string, ok?: (f: Feature) => boolean) => pick(c.doc, kind, name, ok)?.id ?? name;
const isNew = (f: Feature) => opOf(f) === "new";
const onFace = (f: Feature) => (refsOf(f, "plane")[0] ?? "").startsWith("face:");

/** A sketch's open curves (lines, arcs, splines that are not construction), as path refs. */
function curvesOf(f: Feature | undefined): string[] {
  const g = sketchGeom(f);
  if (!f || !g) return [];
  const cons = new Set(construction(f));
  return g.entities.filter((e) => ["line", "arc", "spline"].includes(e.type) && !cons.has(e.id)).map((e) => `sline:${f.id}:${e.id}`);
}

/** The sketch points of a sketch (not the projected origin helpers), in its own coordinates. */
function pointsOf(f: Feature | undefined): { ref: string; x: number; y: number }[] {
  const g = sketchGeom(f);
  if (!f || !g) return [];
  return g.points.filter((p) => !p.id.startsWith("ref")).map((p) => ({ ref: `spoint:${f.id}:${p.id}`, x: p.x, y: p.y }));
}

// ---------------------------------------------------------------- demo helpers

type Xy = [number, number];
const rect = (id: string, center: Xy, width: number, height: number) => ({ type: "rectangle", id, center, width, height, fixed: true });
const circle = (id: string, center: Xy, diameter: number) => ({ type: "circle", id, center, diameter, fixed: true });

/** A sketch and the extrude of its first region, as one step (one undo). */
const sketchAndExtrude = (plane: string, sketchName: string, entities: unknown[], extrude: Record<string, unknown>): DemoCall[] => [
  { tool: "create_sketch", args: { plane, name: sketchName, entities } },
  { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], ...extrude } },
];
/** A centred block on Top, the starting part of the edge and face lessons. */
const block = (w: number, h: number, depth: number, name = "Block") => sketchAndExtrude("plane:top", `${name} sketch`, [rect("b", [0, 0], w, h)], { depth, name });
/** A round boss on Top. */
const rod = (diameter: number, depth: number, name: string, center: Xy = [0, 0]) => sketchAndExtrude("plane:top", `${name} sketch`, [circle("c", center, diameter)], { depth, name });

/** get_feature on a sketch (by name, else the newest), so "${N.regions.0.ref}" names its first region. */
const sketchInfo = (name: string): DemoCall => ({ tool: "get_feature", args: (c: DemoContext) => ({ feature: idOf(c, "sketch", name) }) });
/** The top planar face of a part (the newest new-body extrude, unless the named one exists). */
const topFace = (extrude: string): DemoCall => ({ tool: "find_faces", args: (c: DemoContext) => ({ feature: idOf(c, "extrude", extrude, isNew), facing: "+Z", type: "plane", sort: "+Z", limit: 1 }) });
/** The vertical straight edges of a part. */
const verticalEdges = (extrude: string): DemoCall => ({ tool: "find_edges", args: (c: DemoContext) => ({ feature: idOf(c, "extrude", extrude, isNew), along: "z", shape: "line" }) });
/** The round side face of a cylinder made by an extrude (the first piece, when a wrap has split it). */
const roundFace = (extrude: string): DemoCall => ({ tool: "find_faces", args: (c: DemoContext) => ({ feature: idOf(c, "extrude", extrude, isNew), type: "cylinder", limit: 4 }) });

type Found = { ref: string; start_mm?: number[] };
const found = (c: DemoContext, i: number, key: "edges" | "faces"): Found[] => ((c.results[i] as Record<string, Found[] | undefined> | undefined)?.[key] ?? []);
const allEdges = (c: DemoContext, i: number) => found(c, i, "edges").map((e) => e.ref);

const SKETCH_ON_TOP = [
  { selector: ".tree li", name: "Top", side: "right" as const },
  { selector: "button", name: "Sketch on Top" },
];
const FRONT = { selector: ".tree li", name: "Front", side: "right" as const };
const btn = (name: string | RegExp) => ({ selector: "button", name });
const tree = (name: string) => ({ selector: ".tree li", name: new RegExp(`^${name}`) });
const EXTRUDE = btn("Extrude");
const FORM = btn("Form");

export const LESSONS: Lesson[] = [
  // ---------------------------------------------------------------- extrude
  {
    id: "solid-extrude",
    title: "Extrude: add, remove and intersect",
    summary: "One tool, four operations: a plate, a boss added to it, a bore removed from it, and an outline trimmed by intersecting.",
    minutes: 8,
    track: "solid",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["extrude"],
    steps: [
      {
        title: "Extrude an 80 × 50 mm plate, 10 mm",
        hint: "Sketch a centred 80 × 50 mm rectangle on Top, click Extrude, pick the region, keep New body and Blind, set Depth to 10 mm and press Done.",
        body: "New body makes a part of its own; the first extrude in a Component always does. Blind means an exact depth from the sketch plane. Type the depth as a value with its unit, or a variable, so you can change it later.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => withOp(d, "extrude", "new").length > 0,
        demo: block(80, 50, 10, "Plate"),
      },
      {
        title: "Add a 24 mm boss, 25 mm tall",
        hint: "Sketch a 24 mm circle at the centre of Top, Extrude it 25 mm and set Operation to Add.",
        body: "Add joins the new shape to the part it touches, so the plate and the boss stay one part. The classic mistake is leaving it on New body: you get two parts that only overlap, which a mass report counts twice and a printer or a mill treats as separate pieces.",
        target: EXTRUDE,
        done: (d) => withOp(d, "extrude", "add").length > 0,
        diagnose: (d) => (withOp(d, "extrude", "add").length ? null : count(d, "extrude") > 1 ? "The boss is a separate part: edit it and set Operation to Add." : "No boss yet: sketch a circle and extrude it with Add."),
        demo: sketchAndExtrude("plane:top", "Boss sketch", [circle("boss", [0, 0], 24)], { operation: "add", depth: 25, name: "Boss" }),
      },
      {
        title: "Taper the boss: Draft angle 3°",
        hint: "Double-click Boss in the feature list, set Draft angle to 3 deg and press Done.",
        body: "A draft angle leans every side face of the extrude. Positive narrows the shape away from the sketch plane, which stays the exact size: that plane is the neutral plane. Moulded and cast parts need 1 to 3° so they release from the tool; machined and printed parts usually need none.",
        target: tree("Boss"),
        done: (d) => feats(d, "extrude").some((f) => valueOf(f, "draft") !== 0 && !Number.isNaN(valueOf(f, "draft"))),
        diagnose: (d) => (feats(d, "extrude").some((f) => valueOf(f, "draft") !== 0) ? null : "No extrude has a draft angle yet: edit Boss and set Draft angle to 3 deg."),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "extrude", "Boss", (f) => opOf(f) === "add"), params: { draft: 3 } }) }],
      },
      {
        title: "Bore a 10 mm hole: Remove, Through all",
        hint: "Sketch a 10 mm circle at the centre of Top, Extrude it with Operation Remove and End type Through all.",
        body: "Remove subtracts the shape from the part. Through all cuts however thick the part becomes; a blind cut set to today's thickness either leaves a skin or misses when the part grows. If the cut goes the wrong way, tick Opposite direction.",
        target: EXTRUDE,
        done: (d) => withOp(d, "extrude", "remove").some((f) => param(f, "end") === "through_all"),
        diagnose: (d) => {
          const cuts = withOp(d, "extrude", "remove");
          if (!cuts.length) return "No cut yet: extrude a circle with Operation set to Remove.";
          return cuts.some((f) => param(f, "end") === "through_all") ? null : "The cut is blind: set its End type to Through all.";
        },
        demo: sketchAndExtrude("plane:top", "Bore sketch", [circle("bore", [0, 0], 10)], { operation: "remove", end: "through_all", name: "Bore" }),
      },
      {
        title: "Round the corners: Intersect, Symmetric",
        hint: "Sketch an 86 mm circle at the centre of Top, Extrude it with Operation Intersect, End type Symmetric and Depth 80 mm.",
        body: "Intersect keeps only the material inside both shapes: here it trims the plate's corners to an 86 mm circle in one feature. Symmetric extrudes half the depth each side of the sketch plane, so the tool covers the whole part above and below. A tool that misses part of the body deletes that part of it, so make it generously big.",
        target: EXTRUDE,
        done: (d) => withOp(d, "extrude", "intersect").length > 0,
        diagnose: (d) => (withOp(d, "extrude", "intersect").length ? null : "No intersect yet: extrude a large circle with Operation set to Intersect."),
        demo: sketchAndExtrude("plane:top", "Outline sketch", [circle("trim", [0, 0], 86)], { operation: "intersect", end: "symmetric", depth: 80, name: "Round corners" }),
      },
      {
        title: "Choosing the end type",
        hint: "Read how each end type behaves when the design changes.",
        body: "Blind: an exact depth. Symmetric: centred on the sketch plane, good for parts mirrored about it. Through all: cuts that must always go through. Up to face: stops on a face you pick, so a boss reaches a lid's underside however tall the part becomes. Merge with limits Add, Remove and Intersect to the parts you list, when a Component holds several.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- revolve
  {
    id: "solid-revolve",
    title: "Revolve: turned parts, grooves and elbows",
    summary: "Spin a half profile into a knob, cut a groove with a revolve, and make a 90° elbow with a partial, symmetric revolve.",
    minutes: 8,
    track: "solid",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["revolve"],
    steps: [
      {
        title: "Sketch a half profile on Front",
        hint: "Start a sketch on Front and draw a closed outline to the right of the vertical axis: from 6 to 30 mm out and 0 to 20 mm up, with a 12 mm step at the top.",
        body: "Revolve wants half a section: what you would see if you cut the part in half through its axis, drawn on one side of the axis only. Front contains the Z axis, so it is the natural plane for parts that turn about Z. Starting 6 mm from the axis leaves a 12 mm bore through the middle.",
        target: FRONT,
        done: (d) => feats(d, "sketch").some((f) => refsOf(f, "plane")[0] === "plane:front" && regionCount(f) > 0),
        demo: [
          {
            tool: "create_sketch",
            args: { plane: "plane:front", name: "Knob profile", entities: [{ type: "polyline", id: "p", points: [[6, 0], [30, 0], [30, 12], [20, 12], [20, 20], [6, 20]], closed: true, fixed: true }] },
          },
        ],
      },
      {
        title: "Revolve it a full turn about Z",
        hint: "Click Revolve, pick the profile, pick the Z axis as Axis (or a centre line), keep Angle 360 deg and press Done.",
        body: "The axis can be a world axis, a line in the sketch (a construction centre line is usual, and lets you dimension diameters) or a straight edge. The profile may touch the axis, which makes a solid centre, but must not cross it: a profile on both sides would sweep through itself.",
        target: btn("Revolve"),
        done: (d) => feats(d, "revolve").some((f) => refsOf(f, "axis").length > 0),
        diagnose: (d) => (count(d, "revolve") ? "The revolve has no axis: pick the Z axis or a sketch line." : "No revolve yet: click Revolve."),
        demo: [sketchInfo("Knob profile"), { tool: "add_revolve", args: { profiles: ["${0.regions.0.ref}"], axis: ["axis:z"], name: "Knob" } }],
      },
      {
        title: "Cut a groove: Revolve with Remove",
        hint: "Sketch a 4 mm circle on Front centred on the outer wall (30 mm out, 6 mm up), then Revolve it about Z with Operation Remove.",
        body: "A revolved cut makes grooves, undercuts and belt tracks that stay round and centred. A circle centred on the wall cuts a half-round groove; for an O-ring, draw the rectangle the seal maker's table gives instead of guessing.",
        target: btn("Revolve"),
        done: (d) => withOp(d, "revolve", "remove").length > 0,
        diagnose: (d) => (withOp(d, "revolve", "remove").length ? null : "No revolved cut yet: revolve the small circle with Operation set to Remove."),
        demo: [
          { tool: "create_sketch", args: { plane: "plane:front", name: "Groove", entities: [circle("g", [30, 6], 4)] } },
          { tool: "add_revolve", args: { profiles: ["${0.regions.0.ref}"], axis: ["axis:z"], operation: "remove", name: "Groove cut" } },
        ],
      },
      {
        title: "Revolve part of a turn: a 90° elbow",
        hint: "Sketch a 10 mm circle on Front at 60 mm out and 30 mm up, then Revolve it about Z as a New body with Angle 90 deg.",
        body: "An angle under 360° makes elbows, sectors and cut-away views. The profile is not on the axis here, so the result is a bent tube of constant section: the same circle carried round a 60 mm bend radius.",
        target: btn("Revolve"),
        done: (d) => feats(d, "revolve").some((f) => valueOf(f, "angle") < 360),
        diagnose: (d) => (feats(d, "revolve").some((f) => valueOf(f, "angle") < 360) ? null : "Every revolve is a full turn: make one with Angle 90 deg."),
        demo: [
          { tool: "create_sketch", args: { plane: "plane:front", name: "Elbow section", entities: [circle("e", [60, 30], 10)] } },
          { tool: "add_revolve", args: { profiles: ["${0.regions.0.ref}"], axis: ["axis:z"], angle: 90, name: "Elbow" } },
        ],
      },
      {
        title: "Centre it: Symmetric",
        hint: "Double-click Elbow, tick Symmetric and press Done.",
        body: "Symmetric turns half the angle each way from the sketch plane: 45° either side. Use it when the sketch plane should be the part's plane of symmetry, so a mirror or a mate can use that plane later.",
        target: tree("Elbow"),
        done: (d) => feats(d, "revolve").some((f) => isOn(f, "symmetric")),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "revolve", "Elbow", (f) => valueOf(f, "angle") < 360), params: { symmetric: true } }) }],
      },
      {
        title: "Revolve or extrude?",
        hint: "Read when each one is the right tool.",
        body: "Anything a lathe would make (shafts, knobs, pulleys, bottles) is one revolve of its half section, with every diameter in one sketch. Stacked extruded circles give the same shape but scatter the diameters over many features. If Revolve reports a self-intersection, the profile crosses the axis; if it has nothing to revolve, the profile is not closed.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- fillet
  {
    id: "solid-fillet",
    title: "Fillets: rounding edges",
    summary: "Round several edges in one feature, round a whole face's loop, change the radius, and learn the largest radius that fits.",
    minutes: 7,
    track: "solid",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["fillet"],
    steps: [
      {
        title: "Make a 60 × 40 × 20 mm block",
        hint: "Sketch a centred 60 × 40 mm rectangle on Top and extrude it 20 mm.",
        body: "Fillets work on the edges of a solid, so start with one. Keep the sharp-edged shape simple: rounds are added at the end, on top of it.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => withOp(d, "extrude", "new").length > 0,
        demo: block(60, 40, 20),
      },
      {
        title: "Round the four vertical edges, 6 mm",
        hint: "Click Fillet, click the four vertical edges, set Radius to 6 mm and press Done.",
        body: "Pick every edge that takes the same radius in one fillet: one feature, one number to change, and the rounds meet cleanly where they touch. Do the largest radius first; small rounds then run along it.",
        target: btn("Fillet"),
        needsKernel: true,
        done: (d) => count(d, "fillet") > 0,
        diagnose: (d) => (count(d, "fillet") ? null : "No fillet yet: click Fillet and pick the vertical edges."),
        demo: [verticalEdges("Block"), { tool: "add_fillet", args: (c: DemoContext) => ({ edges: allEdges(c, 0), radius: 6, name: "Corner fillets" }) }],
      },
      {
        title: "Round the top face's edges, 2 mm",
        hint: "Click Fillet, Shift-click the top face to take all its edges, set Radius to 2 mm and press Done.",
        body: "Picking a face rounds every edge around it, and the round follows the 6 mm corners as one smooth chain. The order matters: corners first, then the loop. Round the loop first and the corner fillets have to meet three faces at once, which gives lumpy patches or fails.",
        target: btn("Fillet"),
        done: (d) => count(d, "fillet") >= 2,
        diagnose: (d) => (count(d, "fillet") >= 2 ? null : "Add a second fillet: pick the top face and set Radius to 2 mm."),
        demo: [topFace("Block"), { tool: "add_fillet", args: { edges: ["${0.faces.0.ref}"], radius: 2, name: "Top edge fillet" } }],
      },
      {
        title: "Change the corner radius to 10 mm",
        hint: "Double-click Corner fillets, set Radius to 10 mm and press Done.",
        body: "A fillet is a number you can change at any time; everything after it rebuilds. There is a ceiling, though: a round must fit inside the faces beside it. On this 40 mm side two corners of 20 mm already meet, so 25 mm fails and the error names the corner. Skip edges that fail rounds the rest and lists the others.",
        target: tree("Corner fillets"),
        done: (d) => feats(d, "fillet").some((f) => valueOf(f, "radius") >= 10),
        diagnose: (d) => (feats(d, "fillet").some((f) => valueOf(f, "radius") >= 10) ? null : "The corner fillets are still under 10 mm: edit them and set Radius to 10 mm."),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "fillet", "Corner fillets", (f) => refsOf(f, "edges").length >= 4), params: { radius: 10 } }) }],
      },
      {
        title: "Why fillets come last",
        hint: "Read where fillets belong in the feature list.",
        body: "Fillets add many small faces and edges. Put cosmetic rounds at the end of the tree so later features never reference them, and fillet before Shell only where the inside should follow. Rounds that carry load, on inside corners, cut stress where cracks start. For CNC, an inside corner radius of at least a third of the pocket depth, and 1 mm more than the cutter's radius, lets the tool turn the corner without slowing.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- chamfer
  {
    id: "solid-chamfer",
    title: "Chamfers: bevels and lead-ins",
    summary: "Bevel a block's corners, put a lead-in on a hole, and know when a chamfer beats a fillet.",
    minutes: 6,
    track: "solid",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["chamfer"],
    steps: [
      {
        title: "Make a block with a 12 mm hole",
        hint: "Sketch a centred 60 × 40 mm rectangle on Top with a 12 mm circle in the middle, then extrude the region with the hole 15 mm.",
        body: "A circle inside a rectangle makes a region with a hole in it: extrude that region and the hole comes with it, no second feature needed.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => withOp(d, "extrude", "new").length > 0,
        demo: [
          { tool: "create_sketch", args: { plane: "plane:top", name: "Block sketch", entities: [rect("b", [0, 0], 60, 40), circle("h", [0, 0], 12)] } },
          {
            tool: "add_extrude",
            args: (c: DemoContext) => {
              const regions = (c.results[0] as { regions?: { ref: string; holes?: number }[] } | undefined)?.regions ?? [];
              return { profiles: [(regions.find((r) => (r.holes ?? 0) > 0) ?? regions[0])?.ref], depth: 15, name: "Block" };
            },
          },
        ],
      },
      {
        title: "Bevel the four vertical edges, 4 mm",
        hint: "Click Chamfer, pick the four vertical edges, set Distance to 4 mm and press Done.",
        body: "Chamfer cuts the same distance back along both faces, a 45° bevel on a square edge. All the edges that share a size go in one feature, so one number changes them all.",
        target: btn("Chamfer"),
        needsKernel: true,
        done: (d) => count(d, "chamfer") > 0,
        diagnose: (d) => (count(d, "chamfer") ? null : "No chamfer yet: click Chamfer and pick the vertical edges."),
        demo: [verticalEdges("Block"), { tool: "add_chamfer", args: (c: DemoContext) => ({ edges: allEdges(c, 0), distance: 4, name: "Corner chamfers" }) }],
      },
      {
        title: "Put a 1 mm lead-in on the hole",
        hint: "Click Chamfer, pick the hole's top edge, set Distance to 1 mm and press Done.",
        body: "A small chamfer at a hole's mouth guides a pin or screw in and takes off the burr the drill leaves. 0.5 to 1 mm is usual; on a press-fit bore it is what stops the part shaving the pin.",
        target: btn("Chamfer"),
        done: (d) => count(d, "chamfer") >= 2,
        diagnose: (d) => (count(d, "chamfer") >= 2 ? null : "Add a second chamfer on the hole's top edge."),
        demo: [
          { tool: "find_edges", args: (c: DemoContext) => ({ feature: idOf(c, "extrude", "Block", isNew), shape: "circle" }) },
          {
            tool: "add_chamfer",
            args: (c: DemoContext) => {
              const top = [...found(c, 0, "edges")].sort((a, b) => (b.start_mm?.[2] ?? 0) - (a.start_mm?.[2] ?? 0))[0];
              return { edges: [top?.ref], distance: 1, name: "Hole lead-in" };
            },
          },
        ],
      },
      {
        title: "Make the corner bevels 2 mm",
        hint: "Double-click Corner chamfers, set Distance to 2 mm and press Done.",
        body: "Drawings often just say break all edges 0.5 mm; size the bevels you model by what they do: a handling edge, a lead-in, or room for a weld.",
        target: tree("Corner chamfers"),
        done: (d) => feats(d, "chamfer").some((f) => refsOf(f, "edges").length >= 4 && valueOf(f, "distance") === 2),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "chamfer", "Corner chamfers", (f) => refsOf(f, "edges").length >= 4), params: { distance: 2 } }) }],
      },
      {
        title: "Chamfer or fillet?",
        hint: "Read when each one is the better choice.",
        body: "On outside edges a chamfer is cheaper to machine (one pass of a chamfer mill) and prints without support on downward edges. On inside corners a fillet is the one that lowers stress. Thrivima's Chamfer is equal-distance; for another angle, sketch the bevel's triangle on a side plane and cut it with Extrude, Remove.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- shell
  {
    id: "solid-shell",
    title: "Shell: hollow parts with even walls",
    summary: "Round the corners, hollow the box from its open top, then thicken outward instead and see what each keeps.",
    minutes: 7,
    track: "solid",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["solid-fillet"],
    tools: ["shell"],
    steps: [
      {
        title: "Make an 80 × 50 × 30 mm box",
        hint: "Sketch a centred 80 × 50 mm rectangle on Top and extrude it 30 mm.",
        body: "Shell works on a solid: model the outside shape first, then hollow it. That is much easier than drawing walls one by one, and the wall stays one number.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => withOp(d, "extrude", "new").length > 0,
        demo: block(80, 50, 30, "Box"),
      },
      {
        title: "Round the vertical corners first, 8 mm",
        hint: "Click Fillet, pick the four vertical edges, set Radius to 8 mm and press Done.",
        body: "Fillet the outside before you shell and the shell carries the round inside too: 8 mm outside, 6 mm inside, the wall even all the way round. Fillet after shelling and the inside corners stay sharp, a stress raiser and hard to mould. The outside radius must be larger than the wall or the inside stays sharp anyway.",
        target: btn("Fillet"),
        needsKernel: true,
        done: (d) => count(d, "fillet") > 0,
        demo: [verticalEdges("Box"), { tool: "add_fillet", args: (c: DemoContext) => ({ edges: allEdges(c, 0), radius: 8, name: "Corner fillets" }) }],
      },
      {
        title: "Shell it from the top, 2 mm walls",
        hint: "Click Shell, pick the top face as Faces to remove, set Thickness to 2 mm and press Done.",
        body: "The faces you remove become the opening; every other face becomes a wall of that thickness. Remove none and the part is hollowed closed, a sealed cavity for a float or a lightweight print.",
        target: btn("Shell"),
        done: (d) => feats(d, "shell").some((f) => refsOf(f, "faces").length > 0),
        diagnose: (d) => (count(d, "shell") ? "The shell has no opening: pick the top face as Faces to remove." : "No shell yet: click Shell."),
        demo: [topFace("Box"), { tool: "add_shell", args: { faces: ["${0.faces.0.ref}"], thickness: 2, name: "Shell" } }],
      },
      {
        title: "Thicken outward instead",
        hint: "Double-click Shell, tick Thicken outward and press Done.",
        body: "Inward (the default) keeps the outside size: right for an enclosure that must fit a slot. Outward keeps the inside size and grows the walls out, here to 84 × 54 × 32 mm: right when the box must fit what goes in it, such as a board.",
        target: tree("Shell"),
        done: (d) => feats(d, "shell").some((f) => isOn(f, "outward")),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "shell", "Shell"), params: { outward: true } }) }],
      },
      {
        title: "Wall thickness and failing shells",
        hint: "Read how thick a wall should be and what stops a shell.",
        body: "Keep walls uniform: moulded plastic 1.5 to 3 mm, machined metal at least 0.8 mm and plastic 1.5 mm. A shell fails when the wall is thicker than a concave radius it must follow or a face it must offset; the error says which. Shell before small cosmetic fillets, after the large ones.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- draft
  {
    id: "solid-draft",
    title: "Draft for moulded parts",
    summary: "Give a housing and its boss the taper a mould needs, shell it, and check the angles with Analysis.",
    minutes: 8,
    track: "solid",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["solid-shell"],
    tools: ["draft", "extrude"],
    steps: [
      {
        title: "Extrude a housing with a 2° draft",
        hint: "Sketch a centred 80 × 50 mm rectangle on Top, Extrude it 30 mm and set Draft angle to 2 deg.",
        body: "A mould opens along one direction, the pull direction: here up, the way the extrude goes. Faces parallel to it scrape the tool and stick, so they lean by the draft angle. The sketch plane is the neutral plane, where the outline keeps its exact size; above it the walls lean in.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => feats(d, "extrude").some((f) => isNew(f) && valueOf(f, "draft") > 0),
        diagnose: (d) => (withOp(d, "extrude", "new").length ? "The housing has no draft: edit it and set Draft angle to 2 deg." : null),
        demo: sketchAndExtrude("plane:top", "Housing sketch", [rect("b", [0, 0], 80, 50)], { depth: 30, draft: 2, name: "Housing" }),
      },
      {
        title: "Shell it after the draft, 2 mm",
        hint: "Click Shell, pick the top face, set Thickness to 2 mm and press Done.",
        body: "Draft first, then shell: the inside walls get the same taper, so the core half of the mould pulls out too, and the wall stays 2 mm all the way up. Shell first and you would have to draft inside and outside faces separately.",
        target: btn("Shell"),
        needsKernel: true,
        done: (d) => count(d, "shell") > 0,
        demo: [topFace("Housing"), { tool: "add_shell", args: { faces: ["${0.faces.0.ref}"], thickness: 2, name: "Shell" } }],
      },
      {
        title: "Add a drafted screw boss inside",
        hint: "Sketch a 10 mm circle on Top 25 mm right of the centre, Extrude it 20 mm with Add and Draft angle 1 deg.",
        body: "Every face parallel to the pull needs draft, bosses and ribs included. Plastic shrinks onto cores as it cools, so inside faces grip harder than outside ones: never give them less draft.",
        target: EXTRUDE,
        done: (d) => withOp(d, "extrude", "add").some((f) => valueOf(f, "draft") > 0),
        diagnose: (d) => (withOp(d, "extrude", "add").length ? "The boss has no draft: edit it and set Draft angle to 1 deg." : "No boss yet: extrude a circle with Add."),
        demo: sketchAndExtrude("plane:top", "Boss sketch", [circle("boss", [25, 0], 10)], { operation: "add", depth: 20, draft: 1, name: "Screw boss" }),
      },
      {
        title: "Check the draft with Analysis",
        hint: "Click Analysis on the right-hand rail and choose Draft, with the pull direction up.",
        body: "Draft analysis colours each face by its angle to the pull: faces with enough draft one way, faces with too little, and undercuts that would lock the part in the mould. Check it before you send a part to a moulder.",
        target: { selector: "[data-dock-button]", name: "Analysis", side: "left" },
        done: (_d, ui) => ui.visible({ selector: '[data-dock-panel="analysis"]' }),
        demo: [{ click: { selector: "[data-dock-button]", name: "Analysis" } }],
      },
      {
        title: "How much draft",
        hint: "Read the usual numbers.",
        body: "0.5° is a minimum, 1 to 2° is typical, and textured faces need about 1° more for every 0.025 mm of texture depth. Thrivima's separate Draft feature, for tapering faces of an existing part, does not build on the server yet: put the draft on the Extrude, as here, with its sketch plane as the neutral plane.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- hole
  {
    id: "solid-hole",
    title: "Holes: counterbores, countersinks and tapped holes",
    summary: "Drill standard holes from sketch points: counterbored and countersunk M5 clearance holes and a blind tapped M6.",
    minutes: 9,
    track: "solid",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["hole"],
    steps: [
      {
        title: "Make an 80 × 50 × 15 mm plate",
        hint: "Sketch a centred 80 × 50 mm rectangle on Top and extrude it 15 mm.",
        body: "Hole drills into a part from a face, so make the part first. 15 mm leaves room for a blind tapped hole with material below it.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => withOp(d, "extrude", "new").length > 0,
        demo: block(80, 50, 15, "Plate"),
      },
      {
        title: "Sketch five hole centres on the top face",
        hint: "Click the top face, press Sketch, and place points at (±28, −15), (±28, 15) and (0, 0). Then Finish sketch.",
        body: "A hole goes where a sketch point is, square to the face the sketch is on. Sketch on the face itself, not on a plane at the same height: the holes then follow the face if it moves. Dimension the points so their positions are design intent, not wherever you clicked.",
        target: [btn("Sketch"), btn("Hole")],
        needsKernel: true,
        done: (d) => feats(d, "sketch").some((f) => onFace(f) && pointsOf(f).length >= 3),
        diagnose: (d) => (feats(d, "sketch").some(onFace) ? "Place at least three points in the face sketch." : "No sketch on the plate's top face yet: click the face, then Sketch."),
        demo: [
          topFace("Plate"),
          {
            tool: "create_sketch",
            args: {
              plane: "${0.faces.0.ref}",
              name: "Hole centres",
              entities: [
                { type: "point", id: "a", at: [-28, -15] },
                { type: "point", id: "b", at: [28, -15] },
                { type: "point", id: "c", at: [-28, 15] },
                { type: "point", id: "d", at: [28, 15] },
                { type: "point", id: "t", at: [0, 0] },
              ],
            },
          },
        ],
      },
      {
        title: "Counterbore two M5 clearance holes",
        hint: "Click Hole, pick the two lower points, set Style Counterbore, Type Clearance, Size M5, Termination Through all, then Done.",
        body: "A counterbore sinks a socket head cap screw below the surface. Clearance holes are sized from the screw and a fit: Normal (ISO 273 medium) gives 5.5 mm for M5; Close is for accurate location, Loose for parts that must line up holes drilled separately. The counterbore's diameter and depth come from the fastener (ISO 4762), unless you type your own.",
        target: btn("Hole"),
        done: (d) => feats(d, "hole").some((f) => param(f, "style") === "counterbore"),
        diagnose: (d) => (count(d, "hole") ? "No counterbored hole yet: set a hole's Style to Counterbore." : "No hole yet: click Hole and pick points."),
        demo: [
          {
            tool: "add_hole",
            args: (c: DemoContext) => {
              const pts = pointsOf(pick(c.doc, "sketch", "Hole centres", onFace));
              const low = pts.filter((p) => p.y < -1);
              return { points: (low.length ? low : pts.slice(0, 2)).map((p) => p.ref), style: "counterbore", type: "clearance", size: "M5", end: "through_all", name: "M5 counterbore" };
            },
          },
        ],
      },
      {
        title: "Countersink two more for flat heads",
        hint: "Click Hole, pick the two upper points, set Style Countersink, Type Clearance, Size M5, Through all, then Done.",
        body: "A countersink seats a flat (countersunk) head flush: 90° for ISO 10642 metric screws, 82° for inch flat heads, so match the standard to the screw you buy. In thin sheet a countersink can eat the whole thickness: keep its depth under about 60 % of the sheet.",
        target: btn("Hole"),
        done: (d) => feats(d, "hole").some((f) => param(f, "style") === "countersink"),
        demo: [
          {
            tool: "add_hole",
            args: (c: DemoContext) => {
              const pts = pointsOf(pick(c.doc, "sketch", "Hole centres", onFace));
              const high = pts.filter((p) => p.y > 1);
              return { points: (high.length ? high : pts.slice(-2)).map((p) => p.ref), style: "countersink", type: "clearance", size: "M5", end: "through_all", name: "M5 countersink" };
            },
          },
        ],
      },
      {
        title: "Tap a blind M6 hole in the middle",
        hint: "Click Hole, pick the centre point, set Type Tapped, Size M6, Termination Blind, Depth 12 mm and Thread depth 9 mm, then Done.",
        body: "Tapped drills the tap drill (5 mm for M6 coarse) and records the thread for drawings. In a blind hole, drill deeper than the thread so the tap's tapered end has room. Thread engagement of about 1 × the diameter is enough in steel; aluminium wants about 2 ×.",
        target: btn("Hole"),
        done: (d) => feats(d, "hole").some((f) => param(f, "type") === "tapped"),
        diagnose: (d) => (feats(d, "hole").some((f) => param(f, "type") === "tapped") ? null : "No tapped hole yet: set a hole's Type to Tapped."),
        demo: [
          {
            tool: "add_hole",
            args: (c: DemoContext) => {
              const pts = pointsOf(pick(c.doc, "sketch", "Hole centres", onFace));
              const mid = pts.find((p) => Math.abs(p.x) < 1 && Math.abs(p.y) < 1) ?? pts.at(-1);
              return { points: [mid?.ref], type: "tapped", size: "M6", end: "blind", depth: 12, thread_depth: 9, name: "M6 tapped" };
            },
          },
        ],
      },
      {
        title: "Standards, callouts and threads",
        hint: "Read what the Hole tool writes for you.",
        body: "Each hole writes its callout, the line a drawing shows (⌀5.5 THRU, then the counterbore), from ISO metric, unified inch or pipe tables. Its thread is cosmetic by default: the drawing shows it, the solid keeps the plain tap drill, which is what a machine shop wants. M2 is about the smallest practical tap, M6 and up are cheaper, and threads longer than 3 × the diameter add cost, not strength.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- sweep
  {
    id: "solid-sweep",
    title: "Sweep: a profile along a path",
    summary: "Draw a bent path and a profile square to it, join the path into one curve, and sweep a rectangular bar round the bend.",
    minutes: 7,
    track: "solid",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["solid-revolve"],
    tools: ["sweep"],
    steps: [
      {
        title: "Sketch the path on Front",
        hint: "On Front, draw a line from the origin 40 mm up, a 20 mm arc bending right, and a line 50 mm to the right. Leave it open.",
        body: "A path is a chain of curves joined end to end; it stays open (no region). Round every corner with an arc: a sharp corner in a path gives a sweep that pinches or fails. The arc's radius must be larger than half the profile's width or the inside of the bend folds through itself.",
        target: FRONT,
        done: (d) => feats(d, "sketch").some((f) => curvesOf(f).length >= 2 && regionCount(f) === 0),
        diagnose: () => "Draw an open chain of at least two curves on Front: a line, an arc and a line.",
        demo: [
          {
            tool: "create_sketch",
            args: {
              plane: "plane:front",
              name: "Path",
              entities: [
                { type: "line", id: "up", from: [0, 0], to: [0, 40] },
                { type: "arc", id: "bend", center: [20, 40], radius: 20, start_angle: 90, end_angle: 180 },
                { type: "line", id: "across", from: [20, 60], to: [70, 60] },
              ],
            },
          },
        ],
      },
      {
        title: "Join the path into one curve",
        hint: "Open the Curve menu, click Composite curve, pick the three path curves and press Done.",
        body: "Composite curve joins sketch curves and model edges end to end into one exact path. Sweep follows a joined path smoothly through the bend; given loose pieces, the profile can stay pointing the way it started instead of turning.",
        target: btn("Curve"),
        done: (d) => count(d, "composite_curve") > 0,
        demo: [{ tool: "add_composite_curve", args: (c: DemoContext) => ({ curves: curvesOf(pick(c.doc, "sketch", "Path", (f) => curvesOf(f).length >= 2 && regionCount(f) === 0)), name: "Path curve" }) }],
      },
      {
        title: "Sketch the profile where the path starts",
        hint: "Start a sketch on Top and draw a 12 × 6 mm rectangle centred on the origin, where the path begins.",
        body: "The profile sits at the start of the path, square to it: the path leaves the origin straight up, so the profile goes on Top. A profile far from the path, or tilted to it, sweeps a distorted shape.",
        target: SKETCH_ON_TOP,
        done: (d) => feats(d, "sketch").some((f) => refsOf(f, "plane")[0] === "plane:top" && regionCount(f) > 0),
        demo: [{ tool: "create_sketch", args: { plane: "plane:top", name: "Profile", entities: [rect("r", [0, 0], 12, 6)] } }],
      },
      {
        title: "Sweep the profile along the path",
        hint: "Click Sweep, pick the rectangle as Profile and the composite curve as Path, then press Done.",
        body: "Sweep carries the profile along the path, turning it to stay square to the path, so the bar keeps its 12 × 6 mm section through the bend. Like Extrude, it can be a New body or Add, Remove or Intersect: a swept Remove cuts grooves and channels that follow a curve.",
        target: btn("Sweep"),
        done: (d) => feats(d, "sweep").some((f) => refsOf(f, "profiles").length > 0 && refsOf(f, "path").length > 0),
        diagnose: (d) => (count(d, "sweep") ? "The sweep needs both a Profile and a Path." : "No sweep yet: click Sweep."),
        demo: [
          sketchInfo("Profile"),
          { tool: "add_sweep", args: (c: DemoContext) => ({ profiles: ["${0.regions.0.ref}"], path: [`curve:${idOf(c, "composite_curve", "Path curve")}`], name: "Bar" }) },
        ],
      },
      {
        title: "Orientation and failed sweeps",
        hint: "Read what Keep profile orientation does and why sweeps fail.",
        body: "Keep profile orientation off (the default) turns the profile with the path, as here. On holds it parallel to where it started, for a profile that must stay level. Sweeps fail when the bend is tighter than the profile, when the path has a sharp corner, or when the profile is nowhere near the path's start. For a plain round tube, Pipe is quicker.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- loft
  {
    id: "solid-loft",
    title: "Loft: blend between sections",
    summary: "Stack a square, a circle and a smaller square on offset planes, loft through them, and compare smooth with ruled.",
    minutes: 8,
    track: "solid",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["solid-extrude"],
    tools: ["loft"],
    steps: [
      {
        title: "Sketch a 60 mm square on Top",
        hint: "Start a sketch on Top, draw a centred 60 × 60 mm square and finish the sketch.",
        body: "A loft is defined by its sections, closed profiles on separate planes that the solid passes through in order. This is the first one, the base.",
        target: SKETCH_ON_TOP,
        done: (d) => feats(d, "sketch").some((f) => regionCount(f) > 0),
        demo: [{ tool: "create_sketch", args: { plane: "plane:top", name: "Section 1", entities: [rect("base", [0, 0], 60, 60)] } }],
      },
      {
        title: "A plane 40 mm up, with a 40 mm circle",
        hint: "Click Plane, offset it 40 mm from Top, then sketch a centred 40 mm circle on it.",
        body: "Sections usually sit on parallel planes, so make offset planes for them. The middle section is where you control the shape's waist; its spacing from the others sets how quickly the shape changes.",
        target: btn("Plane"),
        done: (d) => count(d, "plane") >= 1 && feats(d, "sketch").filter((f) => regionCount(f) > 0).length >= 2,
        demo: [
          { tool: "add_plane", args: { method: "offset", reference: ["plane:top"], offset: 40, name: "Plane 40" } },
          { tool: "create_sketch", args: { plane: "feature:${0.feature.id}", name: "Section 2", entities: [circle("mid", [0, 0], 40)] } },
        ],
      },
      {
        title: "A plane 80 mm up, with a 30 mm square",
        hint: "Make another plane 80 mm from Top and sketch a centred 30 × 30 mm square on it.",
        body: "Three sections let the loft curve, not just taper. Keep sections simple and alike: a square and a circle loft cleanly; outlines with very different numbers of corners tend to twist.",
        target: btn("Plane"),
        done: (d) => count(d, "plane") >= 2 && feats(d, "sketch").filter((f) => regionCount(f) > 0).length >= 3,
        demo: [
          { tool: "add_plane", args: { method: "offset", reference: ["plane:top"], offset: 80, name: "Plane 80" } },
          { tool: "create_sketch", args: { plane: "feature:${0.feature.id}", name: "Section 3", entities: [rect("top", [0, 0], 30, 30)] } },
        ],
      },
      {
        title: "Loft through the three sections",
        hint: "Click Loft and pick the sections bottom to top: the square, the circle, the small square. Press Done.",
        body: "The pick order is the loft's order: pick out of order and the solid folds back through itself. Smooth (the default) runs one continuous skin through every section, its continuity at each inner section set by Continuity at sections.",
        target: btn("Loft"),
        done: (d) => feats(d, "loft").some((f) => refsOf(f, "profiles").length >= 3),
        diagnose: (d) => (count(d, "loft") ? "The loft should go through all three sections." : "No loft yet: click Loft."),
        demo: [
          sketchInfo("Section 1"),
          sketchInfo("Section 2"),
          sketchInfo("Section 3"),
          { tool: "add_loft", args: { profiles: ["${0.regions.0.ref}", "${1.regions.0.ref}", "${2.regions.0.ref}"], name: "Loft" } },
        ],
      },
      {
        title: "Try Ruled: straight sides",
        hint: "Double-click Loft, tick Ruled (straight) sides and press Done.",
        body: "Ruled joins each pair of sections with straight lines, so the sides are flat or simply curved and crease at the middle section. Smooth bulges between sections instead. Ruled suits hoppers, chutes and sheet-like parts that must be made from flat stock.",
        target: tree("Loft"),
        done: (d) => feats(d, "loft").some((f) => isOn(f, "ruled")),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "loft", "Loft"), params: { ruled: true } }) }],
      },
      {
        title: "Controlling a loft",
        hint: "Read how to steer the shape between sections.",
        body: "Loft has no guide rails here: to control the shape between two sections, add another section where it matters, or build the skin with Boundary surface and its guide curves, then Thicken. G2 continuity keeps reflections unbroken across a section; G0 lets it crease. If the loft twists, give the sections the same number of corners.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- dome
  {
    id: "solid-dome",
    title: "Dome: caps, bulges and dimples",
    summary: "Raise a dome on a round face, blend it in smoothly, and press a finger dimple into a button.",
    minutes: 6,
    track: "solid",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["dome"],
    steps: [
      {
        title: "Make a 40 mm boss, 20 mm tall",
        hint: "Sketch a centred 40 mm circle on Top and extrude it 20 mm.",
        body: "Dome works on one flat face. A round face gives the cleanest result: a true spherical cap.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => withOp(d, "extrude", "new").length > 0,
        demo: rod(40, 20, "Boss"),
      },
      {
        title: "Dome the top face, 8 mm",
        hint: "Click Dome, pick the top face, set Height to 8 mm and press Done.",
        body: "On a round face, Dome builds a spherical cap of that height. A cap meets the wall at an edge, which you can see and feel; that is fine for a lid but catches light and dirt.",
        target: btn("Dome"),
        needsKernel: true,
        done: (d) => count(d, "dome") > 0,
        demo: [topFace("Boss"), { tool: "add_dome", args: { face: ["${0.faces.0.ref}"], height: 8, name: "Dome" } }],
      },
      {
        title: "Blend it in: Continuous",
        hint: "Double-click Dome, tick Continuous and press Done.",
        body: "Continuous makes the dome leave the side wall tangentially: no edge where it starts, so no fillet is needed and it feels smooth in the hand. Elliptical gives a half-ellipsoid whose height you set, a fuller shape than a cap of the same height.",
        target: tree("Dome"),
        done: (d) => feats(d, "dome").some((f) => isOn(f, "continuous") || isOn(f, "elliptical")),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "dome", "Dome"), params: { continuous: true } }) }],
      },
      {
        title: "Make a 30 mm button beside it",
        hint: "Sketch a 30 mm circle on Top 50 mm right of the origin and extrude it 15 mm as a New body.",
        body: "A second part to dent: a push button whose top should guide the finger to its centre.",
        target: EXTRUDE,
        done: (d) => withOp(d, "extrude", "new").length >= 2,
        demo: rod(30, 15, "Button", [50, 0]),
      },
      {
        title: "Press a 2 mm dimple into it: Reverse",
        hint: "Click Dome, pick the button's top face, set Height to 2 mm, tick Reverse (into the part) and press Done.",
        body: "Reverse dents the dome into the part instead of raising it: finger dimples, dished pads, recesses for a label. Keep it shallow next to the part's height, or it breaks through the floor below.",
        target: btn("Dome"),
        done: (d) => feats(d, "dome").some((f) => isOn(f, "reverse")),
        demo: [topFace("Button"), { tool: "add_dome", args: { face: ["${0.faces.0.ref}"], height: 2, reverse: true, name: "Dimple" } }],
      },
      {
        title: "Dome on other outlines",
        hint: "Read what Dome does with a face that is not round.",
        body: "On a face that is not round, Dome fills the outline with a smooth surface through the apex: good for soft pads and keycaps. Reverse works best on round faces; on a square face, a revolved cut or a sketched dome with Loft gives more control.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- coil
  {
    id: "solid-coil",
    title: "Coils: printable threads and wound wire",
    summary: "Wind a coarse thread onto a rod with Coil, make it finer, and add a separate wire coil.",
    minutes: 7,
    track: "solid",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["coil"],
    steps: [
      {
        title: "Make a 20 mm rod, 30 mm long",
        hint: "Sketch a centred 20 mm circle on Top and extrude it 30 mm.",
        body: "The coil will wind round this rod's outside, like the thread on a jar lid's neck.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => withOp(d, "extrude", "new").length > 0,
        demo: rod(20, 30, "Rod"),
      },
      {
        title: "Wind a thread onto it",
        hint: "Open the Form menu, click Coil. Set Diameter 20 mm, Size by Height and pitch, Height 24 mm, Pitch 4 mm, Section Triangle (external), Section size 2.5 mm, Section position Outside, Operation Add. Press Done.",
        body: "Coil sweeps a section round a helix in one feature. Outside puts the section on the outside of the 20 mm diameter, so it sits on the rod's surface; Add merges it into the rod. A triangular section prints without support, which makes this the usual way to give a printed jar or cap its thread.",
        target: FORM,
        done: (d) => withOp(d, "coil", "add").length > 0,
        diagnose: (d) => (count(d, "coil") ? "The coil is a separate part: set its Operation to Add." : "No coil yet: open the Form menu and click Coil."),
        demo: [
          {
            tool: "add_coil",
            args: { axis: ["axis:z"], diameter: 20, spec: "height_pitch", height: 24, pitch: 4, section: "triangle_out", section_size: 2.5, position: "outside", operation: "add", name: "Jar thread" },
          },
        ],
      },
      {
        title: "Make it finer: 3 mm pitch",
        hint: "Double-click Jar thread, set Pitch to 3 mm and press Done.",
        body: "Size by says which two of revolutions, height and pitch you give; the third follows. With Height and pitch the thread stays 24 mm long whatever the pitch. Keep the section smaller than the pitch, or neighbouring turns fuse into one lump.",
        target: tree("Jar thread"),
        done: (d) => feats(d, "coil").some((f) => valueOf(f, "pitch") === 3),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "coil", "Jar thread", (f) => opOf(f) === "add"), params: { pitch: 3 } }) }],
      },
      {
        title: "Add a separate wire coil",
        hint: "Click Coil again: Diameter 40 mm, Revolutions and pitch, 5 revolutions, Pitch 5 mm, Section Circular, Section size 2 mm, Operation New body.",
        body: "A round section as a New body is a wound wire: a heating element, a coil of tube, a decorative spring. For a spring that must push with a known force, use Spring, which works from the spring's design values and reports its rate.",
        target: FORM,
        done: (d) => withOp(d, "coil", "new").length > 0,
        demo: [{ tool: "add_coil", args: { axis: ["axis:z"], diameter: 40, spec: "turns_pitch", turns: 5, pitch: 5, section: "circle", section_size: 2, name: "Wire coil" } }],
      },
      {
        title: "Coil, Helix and Sweep, or Thread?",
        hint: "Read which tool to reach for.",
        body: "Coil is quickest for a standard section. For an odd section, draw a Helix and Sweep your own profile along it. For machined threads, don't model them at all: use a Cosmetic thread or a tapped Hole, which drawings understand and which rebuild instantly.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- spring
  {
    id: "solid-spring",
    title: "Springs from design values",
    summary: "Model a compression spring from its wire, diameter and coils, read its rate, and see how wire size and ends change it.",
    minutes: 7,
    track: "solid",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["solid-coil"],
    tools: ["spring"],
    steps: [
      {
        title: "Insert a compression spring",
        hint: "Open the Form menu and click Spring. Keep Compression; set Wire diameter 1 mm, Mean diameter 10 mm, Active coils 8 and Free length 30 mm. Press Done.",
        body: "A spring is specified by the numbers a spring maker uses: wire diameter d, mean diameter D (outside diameter minus the wire), active coils n and free length. From them Spring reports the rate, k = G·d⁴ / (8·D³·n): about 1.28 N/mm here in music wire.",
        target: FORM,
        done: (d) => count(d, "spring") > 0,
        demo: [{ tool: "add_spring", args: { type: "compression", wire_d: 1, mean_d: 10, active_coils: 8, free_length: 30, name: "Spring" } }],
      },
      {
        title: "Stiffen it: 1.2 mm wire",
        hint: "Double-click Spring, set Wire diameter to 1.2 mm and press Done.",
        body: "Rate grows with the fourth power of the wire: 20 % thicker wire roughly doubles it, to about 2.6 N/mm. Fewer active coils or a smaller diameter stiffen it too. Check the stress at solid height stays under the material's allowable stress, or the spring takes a set the first time it is squashed flat.",
        target: tree("Spring"),
        done: (d) => feats(d, "spring").some((f) => valueOf(f, "wire_d") === 1.2),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "spring", "Spring"), params: { wire_d: 1.2 } }) }],
      },
      {
        title: "Choose the ends: Closed",
        hint: "Double-click Spring, set Ends to Closed and press Done.",
        body: "Closed and ground ends sit square and load evenly; grinding costs extra and is usual above about 0.5 mm wire. Closed (not ground) is cheaper and fine where the spring sits in a pocket. Open ends are rare: the spring tilts. The inactive end coils count toward solid height but not the rate.",
        target: tree("Spring"),
        done: (d) => feats(d, "spring").some((f) => param(f, "ends") === "closed"),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "spring", "Spring"), params: { ends: "closed" } }) }],
      },
      {
        title: "Reading the numbers",
        hint: "Read what makes a spring easy to make and safe to use.",
        body: "Keep the spring index D/d between about 4 and 12: tighter is hard to coil, looser tangles. Keep the free length under about 4 × the mean diameter, or support it on a rod, so it does not buckle. Spring also reports solid height and stress at solid; to hit a target rate, change the active coils.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- thread
  {
    id: "solid-thread",
    title: "Threads: cosmetic or modelled",
    summary: "Mark an M8 thread on a shaft, turn it into real helical geometry, and learn when each representation is right.",
    minutes: 7,
    track: "solid",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["solid-hole"],
    tools: ["thread"],
    steps: [
      {
        title: "Make an 8 mm shaft, 30 mm long",
        hint: "Sketch a centred 8 mm circle on Top and extrude it 30 mm.",
        body: "An external thread goes on a cylinder of the thread's major diameter: 8 mm for M8. Model the plain diameter; the thread is added on its face.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => withOp(d, "extrude", "new").length > 0,
        demo: rod(8, 30, "Shaft"),
      },
      {
        title: "Add a cosmetic M8 thread, 20 mm long",
        hint: "Click Cosmetic thread, pick the shaft's round face, set Designation M8x1.25 and Length 20 mm, then Done.",
        body: "Cosmetic marks the face as threaded without changing the solid: drawings show the thin-line thread and the note M8x1.25-6g, and STEP export carries it. It rebuilds instantly and is exactly what a machinist needs. 6g is the usual class for a bolt; nuts and tapped holes are 6H.",
        target: btn("Cosmetic thread"),
        needsKernel: true,
        done: (d) => count(d, "thread") > 0,
        demo: [roundFace("Shaft"), { tool: "add_thread", args: { face: ["${0.faces.0.ref}"], designation: "M8x1.25", length: 20, name: "M8 thread" } }],
      },
      {
        title: "Model it: Representation Modeled",
        hint: "Double-click M8 thread, set Representation to Modeled and press Done.",
        body: "Modeled cuts the real helical thread into the solid: the mass drops by about a tenth and the rebuild slows. Use it for 3D printing, renders and fit checks; keep machined parts cosmetic, and never model internal threads for CNC.",
        target: tree("M8 thread"),
        done: (d) => feats(d, "thread").some((f) => param(f, "representation") === "modeled"),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "thread", "M8 thread"), params: { representation: "modeled" } }) }],
      },
      {
        title: "Make it left-handed",
        hint: "Double-click M8 thread, set Hand to Left hand and press Done.",
        body: "Left-hand threads tighten the other way: a bicycle's left pedal, gas fittings, a turnbuckle's second end. The note gets -LH, and on a modeled thread you can see the helix lean the other way.",
        target: tree("M8 thread"),
        done: (d) => feats(d, "thread").some((f) => param(f, "hand") === "left"),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "thread", "M8 thread"), params: { hand: "left" } }) }],
      },
      {
        title: "Designations and lengths",
        hint: "Read how threads are named and sized.",
        body: "M8 alone means the coarse pitch, 1.25 mm; M8x1 is the fine thread. Inch threads read 1/4-20 UNC-2A. A thread longer than 1.5 to 3 × its diameter adds cost, not strength. Threads in holes come from Hole with Type Tapped; Cosmetic thread is for shafts and faces Hole did not make.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- rib
  {
    id: "solid-rib",
    title: "Ribs and gussets",
    summary: "Stiffen an L-bracket with a gusset grown from one sketch line, then make it mould-friendly.",
    minutes: 7,
    track: "solid",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["solid-extrude"],
    tools: ["rib"],
    steps: [
      {
        title: "Make a 5 mm L-bracket",
        hint: "On Front, sketch an L: 60 mm along the bottom, 55 mm up the side, 5 mm thick. Extrude it Symmetric, 40 mm.",
        body: "Symmetric puts the Front plane through the middle of the bracket, so a rib sketched on Front ends up centred on it.",
        target: [FRONT, EXTRUDE],
        done: (d) => withOp(d, "extrude", "new").length > 0,
        demo: sketchAndExtrude("plane:front", "L section", [{ type: "polyline", id: "l", points: [[0, 0], [60, 0], [60, 5], [5, 5], [5, 55], [0, 55]], closed: true, fixed: true }], { end: "symmetric", depth: 40, name: "Bracket" }),
      },
      {
        title: "Sketch the gusset as one line",
        hint: "Start a sketch on Front and draw one line across the inside corner, from (5, 45) to (50, 5). Leave it open.",
        body: "A rib's profile is an open line, not a closed shape: it describes the rib's edge, and Rib grows material from it until it meets the part. Drawing the outline of a triangle and extruding it is the slow way, and breaks when the bracket changes.",
        target: FRONT,
        done: (d) => feats(d, "sketch").some((f) => curvesOf(f).length >= 1 && regionCount(f) === 0),
        demo: [{ tool: "create_sketch", args: { plane: "plane:front", name: "Gusset line", entities: [{ type: "line", id: "g", from: [5, 45], to: [50, 5] }] } }],
      },
      {
        title: "Grow the rib: 4 mm thick",
        hint: "Open the Form menu, click Rib, pick the line, set Thickness to 4 mm and press Done.",
        body: "Rib thickens the line both sides of the sketch plane (Thickness side: Both sides) and extends its ends until they meet the part. Parallel direction grows it in the sketch plane: a gusset. Normal grows it out of the plane: ribs drawn above a housing's floor that grow down to it.",
        target: FORM,
        done: (d) => count(d, "rib") > 0,
        demo: [{ tool: "add_rib", args: (c: DemoContext) => ({ profiles: [`feature:${idOf(c, "sketch", "Gusset line", (f) => curvesOf(f).length >= 1 && regionCount(f) === 0)}`], thickness: 4, name: "Gusset" }) }],
      },
      {
        title: "Make it mould-friendly: 3 mm, 1° draft",
        hint: "Double-click Gusset, set Thickness to 3 mm and Draft angle to 1 deg, then Done.",
        body: "In moulded plastic a rib thicker than about 60 % of the wall it joins leaves a sink mark on the far side, so 3 mm suits a 5 mm wall. Keep ribs under about 3 × the wall tall and give them 0.5 to 1° of draft. Machined and printed ribs can be as thick as the wall.",
        target: tree("Gusset"),
        done: (d) => feats(d, "rib").some((f) => valueOf(f, "thickness") === 3 && valueOf(f, "draft") > 0),
        diagnose: (d) => (feats(d, "rib").some((f) => valueOf(f, "thickness") === 3) ? "Give the rib a draft angle of 1 deg." : "Set the rib's Thickness to 3 mm and Draft angle to 1 deg."),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "rib", "Gusset"), params: { thickness: 3, draft: 1 } }) }],
      },
      {
        title: "Extend to part, and rib errors",
        hint: "Read what to do when a rib will not build.",
        body: "Extend to part carries the line's ends on until they reach material, so a sketch need not be exact. With it off, a parallel rib must touch the part at both ends, and the error says how far off each end is. Several lines in one sketch make several ribs in one feature.",
        kind: "read",
        done: () => false,
      },
    ],
  },

  // ---------------------------------------------------------------- wrap
  {
    id: "solid-wrap",
    title: "Wrap: text and logos on curved faces",
    summary: "Emboss a label round a cylinder and deboss a sketched badge into it, keeping their true lengths.",
    minutes: 7,
    track: "solid",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["solid-extrude"],
    tools: ["wrap"],
    steps: [
      {
        title: "Make a 40 mm cylinder, 60 mm tall",
        hint: "Sketch a centred 40 mm circle on Top and extrude it 60 mm.",
        body: "Wrap puts flat artwork onto a cylindrical, conical or flat face. A cylinder shows why it exists: projected text would stretch towards the sides.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => withOp(d, "extrude", "new").length > 0,
        demo: rod(40, 60, "Bottle"),
      },
      {
        title: "Emboss a label round it",
        hint: "Open the Form menu, click Wrap / emboss. Set Wrap to Text, type Thrivima, Text height 8 mm, Text centre Y 40 mm, pick the round face, Type Emboss, Depth 0.8 mm. Press Done.",
        body: "Wrap bends the text round the face keeping its lengths, so letters keep their shape and spacing. Emboss raises it by Depth. Text centre X is along the circumference from the face's front, Y up the cylinder's axis.",
        target: FORM,
        needsKernel: true,
        done: (d) => feats(d, "wrap").some((f) => param(f, "mode") === "emboss"),
        demo: [roundFace("Bottle"), { tool: "add_wrap", args: { source: "text", text: "Thrivima", size: 8, y: 40, face: ["${0.faces.0.ref}"], mode: "emboss", depth: 0.8, name: "Label" } }],
      },
      {
        title: "Sketch a 12 mm badge on Front",
        hint: "Start a sketch on Front and draw a 12 mm circle at (0, 15).",
        body: "Any sketch region can be wrapped. Draw it on a plane that looks at the face: for a cylinder standing on Z, Front or Right. X = 0 lands on the face's front.",
        target: FRONT,
        done: (d) => feats(d, "sketch").some((f) => refsOf(f, "plane")[0] === "plane:front" && regionCount(f) > 0),
        demo: [{ tool: "create_sketch", args: { plane: "plane:front", name: "Badge", entities: [circle("b", [0, 15], 12)] } }],
      },
      {
        title: "Deboss the badge into the side",
        hint: "Click Wrap / emboss, keep Wrap on Sketch regions, pick the circle, pick the round face, set Type Deboss and Depth 0.6 mm, then Done.",
        body: "Deboss cuts the shape in: it survives handling and painting better than raised work, and on a moulded part it needs no extra steel removed from the mould. Scribe only splits the face, for a paint mask or a decal outline.",
        target: FORM,
        done: (d) => feats(d, "wrap").some((f) => param(f, "mode") === "deboss"),
        demo: [
          sketchInfo("Badge"),
          roundFace("Bottle"),
          { tool: "add_wrap", args: { source: "regions", profiles: ["${0.regions.0.ref}"], face: ["${1.faces.0.ref}"], mode: "deboss", depth: 0.6, name: "Badge mark" } },
        ],
      },
      {
        title: "Text that can be made",
        hint: "Read the sizes that survive machining, moulding and printing.",
        body: "Use a sans-serif font. For machining, keep strokes at least 0.84 mm wide and at least 0.5 mm deep, and prefer engraving to raised text, which needs everything round it cut away. Printed text reads best raised on vertical faces and engraved on top faces.",
        kind: "read",
        done: () => false,
      },
    ],
  },
];
