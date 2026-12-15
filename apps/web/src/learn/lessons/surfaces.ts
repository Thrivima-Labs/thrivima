/**
 * Track "surfaces" (learn/lessons/types.ts TRACKS): surface modelling, the
 * quality checks that go with it, and the tools that have no track of their
 * own: direct editing (parts without history, imports included), weldments,
 * Dome and Deform.
 *
 * Every lesson builds on the exact kernel, so each marks needsKernel at its
 * first surface, face or frame step and is checked end to end by
 * e2e/lessons.mjs. Demos find what they need in the document (the newest
 * sketch's curves, the newest surface's id) or through find_faces /
 * find_edges, so they also work on what the learner drew.
 */
import type { Feature } from "../../doc/types";
import { count, feats, last, lastId, mm, param, sketchGeom, construction } from "./checks";
import type { DemoContext, Lesson } from "./types";

// ---------------------------------------------------------------- helpers

type Doc = Parameters<typeof feats>[0];
type FaceRow = { ref: string };
type EdgeRow = { ref: string; faces?: string[]; start_mm?: number[]; end_mm?: number[] };
type Region = { ref: string; holes?: number };

/** The i-th result of the step's demo, typed as the tool returns it. */
const res = <T>(c: DemoContext, i: number): T => c.results[i] as T;

const refsOf = (f: Feature | undefined, key: string): string[] => {
  const p = f?.params[key];
  return p?.t === "refs" ? p.v : [];
};
const isTrue = (f: Feature | undefined, key: string) => param(f, key) === "true";
const jsonList = (f: Feature | undefined, key: string): unknown[] => {
  const p = f?.params[key];
  return p?.t === "json" && Array.isArray(p.v) ? p.v : [];
};

/** A sketch's drawn curves as path refs (what create_sketch returns as `curves`). */
function curveRefs(f: Feature | undefined, type?: string): string[] {
  const g = sketchGeom(f);
  if (!f || !g) return [];
  const c = new Set(construction(f));
  return g.entities.filter((e) => e.type !== "point" && !c.has(e.id) && !e.id.startsWith("ref-") && (!type || e.type === type)).map((e) => `sline:${f.id}:${e.id}`);
}
/** Sketches that have a curve of `type`, in tree order. */
const sketchesWith = (d: Doc, type: string) => feats(d, "sketch").filter((f) => curveRefs(f, type).length > 0);
/** The first curve of `type` in each sketch that has one, in tree order. */
const sections = (d: Doc, type: string) => sketchesWith(d, type).map((f) => curveRefs(f, type)[0]);
/** A 3D sketch's curve by entity id. */
const curve3d = (f: Feature | undefined, id: string) => `curve:${f?.id ?? "sketch3d"}:${id}`;
const body = (id: string) => `body:${id}`;

/** A 3D sketch's geometry from named points and entities. */
function geometry3d(points: Record<string, [number, number, number]>, entities: { id: string; type: string; points: string[] }[]) {
  return { points: Object.entries(points).map(([id, [x, y, z]]) => ({ id, x, y, z })), entities, constraints: [] };
}

/** Toolbar groups that fold into More on narrower screens: the menu, or More when it is folded away. */
const tool = (name: string | RegExp) => [{ selector: "button", name }, { selector: "button", name: "More" }];

const lines = (d: Doc) => feats(d, "sketch").reduce((n, f) => n + curveRefs(f, "line").length, 0);

// ---------------------------------------------------------------- surfaces

const surfExtrude: Lesson = {
  id: "surf-extrude-thicken",
  title: "Surfaces: extrude a sheet and thicken it",
  summary: "Make a corrugated sheet as a surface from an open profile, then give it a wall and turn it into a solid part.",
  minutes: 8,
  track: "surfaces",
  level: 2,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["first-part"],
  tools: ["surface_extrude", "thicken"],
  steps: [
    {
      title: "Surfaces have no inside",
      kind: "read",
      hint: "Read why surface modelling exists, then press Next.",
      body: "A solid is a closed skin with material inside. A surface is the skin alone: zero thickness and zero volume. Surfaces let you shape a skin first (a sheet, a car panel, a mouse top) and only then decide where the material goes, with Thicken or by knitting surfaces closed. They show in the parts list as surfaces, not parts with mass.",
      done: () => false,
    },
    {
      title: "Sketch an open zigzag on Front",
      hint: "Start a sketch on Front, draw four connected lines in a zigzag with Line (L), and finish without closing the shape.",
      body: "A surface extrude needs curves, not a closed region, so an open chain works. Leave it open: a closed outline would give a tube with no ends, and a stray closing line gives an extra face you did not want.",
      target: [{ selector: "button", name: "Line" }, { selector: "button", name: "Sketch" }],
      done: (d) => lines(d) >= 2,
      diagnose: (d) => (count(d, "sketch") ? "The sketch needs at least two lines in a chain." : "Start a sketch on the Front plane first."),
      demo: [
        {
          tool: "create_sketch",
          args: { plane: "plane:front", name: "Zigzag", entities: [{ type: "polyline", id: "w", points: [[-40, 0], [-20, 15], [0, 0], [20, 15], [40, 0]], closed: false, fixed: true }] },
        },
      ],
    },
    {
      title: "Surface extrude the zigzag",
      hint: "Open the Surface menu, choose Surface extrude, pick the zigzag's lines, set Depth to 60 mm and tick Symmetric.",
      body: "Surface extrude pushes the curves along the sketch's normal into a sheet. Symmetric grows half the depth to each side, so the sketch plane stays the middle of the part. Arcs and splines become short straight segments here: for a smooth curved sheet use Boundary surface instead.",
      target: tool("Surface"),
      needsKernel: true,
      done: (d) => refsOf(last(d, "surface_extrude"), "curves").length > 0,
      diagnose: (d) => (count(d, "surface_extrude") ? "The surface extrude has no curves: pick the zigzag's lines." : "No surface extrude yet: Surface menu, Surface extrude."),
      demo: [{ tool: "add_surface_extrude", args: (c: DemoContext) => ({ curves: curveRefs(last(c.doc, "sketch")), depth: 60, symmetric: true, name: "Sheet" }) }],
    },
    {
      title: "Thicken it into a solid",
      hint: "Open the Surface menu, choose Thicken, pick every face of the sheet and set Thickness to 2 mm.",
      body: "Thicken offsets the faces along their normals and closes the sides: the result is a solid part with mass. Operation New makes a separate part; Add, Remove and Intersect act on parts already there. A thickness larger than the tightest inside bend cannot work, so keep it under the smallest concave radius.",
      target: tool("Surface"),
      done: (d) => refsOf(last(d, "thicken"), "faces").length > 0,
      diagnose: (d) => (count(d, "thicken") ? "The thicken has no faces: pick the sheet's faces." : "No thicken yet: Surface menu, Thicken."),
      demo: [
        { tool: "find_faces", args: (c: DemoContext) => ({ feature: lastId(c, "surface_extrude"), limit: 100 }) },
        { tool: "add_thicken", args: (c: DemoContext) => ({ faces: res<{ faces: FaceRow[] }>(c, 0).faces.map((f) => f.ref), thickness: 2, operation: "new", name: "Corrugated sheet" }) },
      ],
    },
    {
      title: "Change the design: a 3 mm wall",
      hint: "Edit Corrugated sheet (double-click it in the feature list) and set Thickness to 3 mm.",
      body: "The solid stays linked to its surface: change the zigzag, the depth or the wall and everything after it rebuilds. Hide the surface (it is still in the parts list) once the solid is made, so you see the part you will make.",
      target: { selector: ".tree li", name: /Corrugated sheet/ },
      done: (d) => mm(param(last(d, "thicken"), "thickness")) === 3,
      diagnose: (d) => (count(d, "thicken") ? `Thickness is ${param(last(d, "thicken"), "thickness")}: set it to 3 mm.` : "Thicken the sheet first."),
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: lastId(c, "thicken"), params: { thickness: 3 } }) }],
    },
  ],
};

const surfLoft: Lesson = {
  id: "surf-loft",
  title: "Ruled and lofted surfaces",
  summary: "Loft a surface between two crossing lines into a saddle, add a middle section, and smooth it out.",
  minutes: 10,
  track: "surfaces",
  level: 3,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["surf-extrude-thicken"],
  tools: ["surface_loft", "plane", "thicken"],
  steps: [
    {
      title: "Draw the bottom edge on Top",
      hint: "Sketch on Top and draw one line from (-40, 0) to (40, 0).",
      body: "A loft is defined by its sections, in order. Here each section is a single straight line; the surface is everything between them.",
      target: [{ selector: "button", name: "Line" }, { selector: "button", name: "Sketch" }],
      done: (d) => sketchesWith(d, "line").length >= 1,
      demo: [{ tool: "create_sketch", args: { plane: "plane:top", name: "Bottom edge", entities: [{ type: "line", id: "l", from: [-40, 0], to: [40, 0], fixed: true }] } }],
    },
    {
      title: "Add a plane 50 mm up and draw the top edge across",
      hint: "Add a Plane offset 50 mm from Top, sketch on it, and draw a line from (0, -40) to (0, 40).",
      body: "The top edge runs at right angles to the bottom one. Sections on parallel planes keep a loft easy to predict; a Plane feature offset from Top is the usual way to place them.",
      target: tool("Plane"),
      done: (d) => count(d, "plane") >= 1 && sketchesWith(d, "line").length >= 2,
      diagnose: (d) => (count(d, "plane") ? "Sketch the top edge on the new plane." : "Add a Plane offset 50 mm from Top first."),
      demo: [
        { tool: "add_plane", args: { method: "offset", reference: ["plane:top"], offset: 50, name: "Upper plane" } },
        { tool: "create_sketch", args: { plane: "feature:${0.feature.id}", name: "Top edge", entities: [{ type: "line", id: "l", from: [0, -40], to: [0, 40], fixed: true }] } },
      ],
    },
    {
      title: "Loft a ruled surface between them",
      hint: "Surface menu, Boundary / loft surface: pick the bottom line, then the top line, and tick Ruled.",
      body: "Ruled joins matching points with straight lines. Two lines at right angles make a saddle (a hyperbolic paraboloid): curved both ways, yet straight lines lie on it, which is why it can be built from straight timber or rebar. Pick the curves in order; a curve picked from its other end twists the surface.",
      target: tool("Surface"),
      needsKernel: true,
      done: (d) => refsOf(last(d, "surface_loft"), "curves").length >= 2,
      diagnose: (d) => (count(d, "surface_loft") ? "The loft needs both lines as sections." : "No loft yet: Surface menu, Boundary / loft surface."),
      demo: [{ tool: "add_surface_loft", args: (c: DemoContext) => ({ curves: sections(c.doc, "line").slice(0, 2), ruled: true, name: "Saddle" }) }],
    },
    {
      title: "Add a middle section",
      hint: "Add a Plane 25 mm above Top and sketch a diagonal line from (-40, -40) to (40, 40) on it.",
      body: "A third section pulls the surface through a shape the two ends alone would not give. Here the middle line is longer than the saddle is wide at that height, so the loft has to bulge out to reach it.",
      target: tool("Plane"),
      done: (d) => sketchesWith(d, "line").length >= 3,
      demo: [
        { tool: "add_plane", args: { method: "offset", reference: ["plane:top"], offset: 25, name: "Middle plane" } },
        { tool: "create_sketch", args: { plane: "feature:${0.feature.id}", name: "Middle edge", entities: [{ type: "line", id: "l", from: [-40, -40], to: [40, 40], fixed: true }] } },
      ],
    },
    {
      title: "Loft through all three, smoothly",
      hint: "Drag Middle plane and Middle edge above Saddle in the feature list, then edit Saddle: pick bottom, middle and top in that order, untick Ruled and set Continuity at sections to G2.",
      body: "A feature can only use what comes before it in the tree: the middle section was made after Saddle, so move it above first. Sections are then used in the order you pick them, not the order of the tree, so put the middle one in the middle. Ruled with three sections gives two straight strips and a crease at the middle line; smooth with G2 runs one surface through all three with no crease. G0 lofts each stretch on its own, G1 keeps the tangent, G2 the curvature; Per section sets it section by section.",
      target: { selector: ".tree li", name: /Saddle/ },
      done: (d) => refsOf(last(d, "surface_loft"), "curves").length >= 3 && !isTrue(last(d, "surface_loft"), "ruled"),
      diagnose: (d) => (refsOf(last(d, "surface_loft"), "curves").length < 3 ? "The loft still has two sections: add the middle line between them." : "Untick Ruled so the loft runs smoothly through the middle section."),
      demo: [
        // The middle plane and its sketch came after the loft: move them above it, or the loft can't see them.
        { tool: "move_feature", args: (c: DemoContext) => ({ feature: lastId(c, "plane"), before: lastId(c, "surface_loft") }) },
        { tool: "move_feature", args: (c: DemoContext) => ({ feature: lastId(c, "sketch"), before: lastId(c, "surface_loft") }) },
        {
          tool: "edit_feature",
          args: (c: DemoContext) => {
            const [bottom, top, middle] = sections(c.doc, "line");
            return { feature: lastId(c, "surface_loft"), params: { curves: [bottom, middle, top], ruled: false, continuity: "g2" } };
          },
        },
      ],
    },
    {
      title: "Thicken it into a vane",
      hint: "Surface menu, Thicken: pick the loft's face and set Thickness to 2 mm.",
      body: "A thin twisted vane like this (a mixer blade, a fan stator) is hard to make with solid features and easy with a surface plus Thicken. If Thicken fails, the wall is thicker than the surface's tightest curve: make it thinner or smooth the shape.",
      target: tool("Surface"),
      done: (d) => count(d, "thicken") > 0,
      demo: [
        { tool: "find_faces", args: (c: DemoContext) => ({ feature: lastId(c, "surface_loft"), limit: 100 }) },
        { tool: "add_thicken", args: (c: DemoContext) => ({ faces: res<{ faces: FaceRow[] }>(c, 0).faces.map((f) => f.ref), thickness: 2, name: "Vane" }) },
      ],
    },
  ],
};

const surfVase: Lesson = {
  id: "surf-vase",
  title: "From surfaces to a solid: boundary, fill and knit",
  summary: "Loft an exact surface through three circles, patch both ends with Fill, knit it into a solid and shell it into a vase.",
  minutes: 12,
  track: "surfaces",
  level: 3,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["surf-extrude-thicken"],
  tools: ["boundary_surface", "fill", "knit", "shell"],
  steps: [
    {
      title: "Sketch the base circle",
      hint: "Sketch on Top and draw a circle of 60 mm diameter at the origin.",
      body: "Each section of the vase is one closed curve. A whole closed outline counts as one section, so one circle is one section.",
      target: [{ selector: "button", name: "Circle" }, { selector: "button", name: "Sketch" }],
      done: (d) => sketchesWith(d, "circle").length >= 1,
      demo: [{ tool: "create_sketch", args: { plane: "plane:top", name: "Base", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 60, fixed: true }] } }],
    },
    {
      title: "Add the waist and neck sections",
      hint: "Add Planes 40 mm and 80 mm above Top; on them sketch circles of 36 mm and 44 mm.",
      body: "Narrow waist, wider neck: the profile changes direction, which a single draft or revolve cannot follow as freely. Keep sections roughly the same shape; very different outlines (a square to a circle) loft with a twist unless their start points line up.",
      target: tool("Plane"),
      done: (d) => sketchesWith(d, "circle").length >= 3,
      diagnose: (d) => `There are ${sketchesWith(d, "circle").length} circle sections; the vase needs three.`,
      demo: [
        { tool: "add_plane", args: { method: "offset", reference: ["plane:top"], offset: 40, name: "Waist plane" } },
        { tool: "create_sketch", args: { plane: "feature:${0.feature.id}", name: "Waist", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 36, fixed: true }] } },
        { tool: "add_plane", args: { method: "offset", reference: ["plane:top"], offset: 80, name: "Neck plane" } },
        { tool: "create_sketch", args: { plane: "feature:${2.feature.id}", name: "Neck", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 44, fixed: true }] } },
      ],
    },
    {
      title: "Boundary surface through the sections",
      hint: "Surface menu, Boundary surface: pick the three circles in Direction 1, bottom to top. Leave Direction 2 empty.",
      body: "With curves only in Direction 1, Boundary surface lofts through them in order and keeps circles and splines exact: the vase is one smooth face. (Boundary / loft surface turns curves into short straight segments, fine for straight sections, faceted for round ones.)",
      target: tool("Surface"),
      needsKernel: true,
      done: (d) => refsOf(last(d, "boundary_surface"), "direction1").length >= 2,
      diagnose: (d) => (count(d, "boundary_surface") ? "Pick at least two circles in Direction 1." : "No boundary surface yet: Surface menu, Boundary surface."),
      demo: [{ tool: "add_boundary_surface", args: (c: DemoContext) => ({ direction1: sections(c.doc, "circle"), name: "Skin" }) }],
    },
    {
      title: "Fill the bottom and the top",
      hint: "Surface menu, Fill: pick the bottom edge loop with Continuity Contact; then Fill the top loop the same way.",
      body: "Fill patches a closed loop of edges. Contact (G0) on a flat loop gives an exact plane; Tangent or Curvature blends the patch into the faces beside the loop, as for a domed lid. The skin's open edges are its free edges: they show where the surface is still open.",
      target: tool("Surface"),
      done: (d) => count(d, "fill") >= 2,
      // Whole sentences, so each translates as one (i18n/learn).
      diagnose: (d) => (count(d, "fill") === 1 ? "There is one fill: patch the other open end too." : "There are no fills yet: patch both open ends."),
      demo: [
        { tool: "surface_info", args: (c: DemoContext) => ({ body: lastId(c, "boundary_surface") }) },
        { tool: "add_fill", args: { edges: "${0.surfaces.0.open_loops.0.edges}", continuity: "contact", name: "Bottom" } },
        { tool: "add_fill", args: { edges: "${0.surfaces.0.open_loops.1.edges}", continuity: "contact", name: "Top" } },
      ],
    },
    {
      title: "Knit them into a solid",
      hint: "Surface menu, Knit: pick the skin and both patches, and tick Form a solid.",
      body: "Knit sews surfaces that meet edge to edge. When nothing is left open the result can become a solid part with a volume. If the knit reports gaps, the edges did not quite meet: raise the gap tolerance a little or fix the curves, never by a lot, since a large tolerance hides real holes.",
      target: tool("Surface"),
      done: (d) => isTrue(last(d, "knit"), "solid"),
      diagnose: (d) => (count(d, "knit") ? "Tick Form a solid on the knit." : "No knit yet: Surface menu, Knit."),
      demo: [{ tool: "add_knit", args: (c: DemoContext) => ({ surfaces: [body(lastId(c, "boundary_surface")), ...feats(c.doc, "fill").map((f) => body(f.id))], solid: true, name: "Knit" }) }],
    },
    {
      title: "Shell it into a vase",
      hint: "Click Shell, pick the flat top face and set the wall to 2 mm.",
      body: "Once the surfaces are a solid, every solid tool works on it. Shell removes the top and leaves a 2 mm wall: a vase. The smallest radius of the skin must stay bigger than the wall, or the inside offset folds over itself.",
      target: { selector: "button", name: "Shell" },
      done: (d) => count(d, "shell") > 0,
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", sort: "+Z", limit: 1 } },
        { tool: "add_shell", args: { faces: ["${0.faces.0.ref}"], thickness: 2, name: "Vase wall" } },
      ],
    },
  ],
};

const PATCH = geometry3d(
  { p00: [0, 0, 0], p10: [100, 0, 0], p11: [100, 80, 0], p01: [0, 80, 0], m1: [50, 0, 15], m2: [100, 40, 25], m3: [50, 80, 15], m4: [0, 40, 25] },
  [
    { id: "front", type: "spline", points: ["p00", "m1", "p10"] },
    { id: "back", type: "spline", points: ["p01", "m3", "p11"] },
    { id: "left", type: "spline", points: ["p00", "m4", "p01"] },
    { id: "right", type: "spline", points: ["p10", "m2", "p11"] },
  ],
);

const surfPatch: Lesson = {
  id: "surf-boundary-patch",
  title: "A four-sided patch in two directions",
  summary: "Draw four edge curves in a 3D sketch, span them with a boundary surface, offset a copy and thicken the patch.",
  minutes: 10,
  track: "surfaces",
  level: 4,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["surf-vase"],
  tools: ["boundary_surface", "sketch3d", "offset_surface", "thicken"],
  steps: [
    {
      title: "Draw the four edges in a 3D sketch",
      hint: "Curve menu, 3D sketch: place the four corners of a 100 × 80 mm rectangle and draw a spline along each side through a raised middle point.",
      body: "A 3D sketch draws curves through points in space, so each edge can rise and fall. The four curves must share their corner points exactly: a boundary needs a closed frame, and a gap of a hundredth of a millimetre is still a gap.",
      target: tool("Curve"),
      done: (d) => count(d, "sketch3d") > 0,
      demo: [{ tool: "add_sketch3d", args: { name: "Patch edges", geometry: PATCH } }],
    },
    {
      title: "Boundary surface in two directions",
      hint: "Surface menu, Boundary surface: front and back curves in Direction 1, left and right curves in Direction 2.",
      body: "Direction 1 holds one pair of opposite edges, Direction 2 the other. The outer curves of each direction bound the patch; any curves in between guide it. The rebuild reports how far the surface strays from its edges (deviation): it should be near zero.",
      target: tool("Surface"),
      needsKernel: true,
      done: (d) => refsOf(last(d, "boundary_surface"), "direction2").length >= 2,
      diagnose: (d) => (count(d, "boundary_surface") ? "Put the left and right curves in Direction 2." : "No boundary surface yet: Surface menu, Boundary surface."),
      demo: [
        {
          tool: "add_boundary_surface",
          args: (c: DemoContext) => {
            const s = last(c.doc, "sketch3d");
            return { direction1: [curve3d(s, "front"), curve3d(s, "back")], direction2: [curve3d(s, "left"), curve3d(s, "right")], continuity: "contact", name: "Patch" };
          },
        },
      ],
    },
    {
      title: "Edge continuity: contact, tangent, curvature",
      kind: "read",
      hint: "Read how a patch meets its neighbours, then press Next.",
      body: "Edge continuity says how the patch meets faces already on its boundary edges. Contact (G0) only touches them, leaving a crease; Tangent (G1) leaves them at the same angle; Curvature (G2) also matches how fast they bend, so reflections run on unbroken. Here the edges are bare curves, so Contact is the only choice that means anything. The common mistake is asking for G2 against a sharp edge: there is no tangent to match.",
      done: () => false,
    },
    {
      title: "Offset a copy 5 mm up",
      hint: "Surface menu, Offset surface: pick the patch and set Distance to 5 mm.",
      body: "Offset surface copies faces along their normals: the outer skin of a double-walled panel, a clearance surface, a tool path. A negative distance goes the other way and 0 copies in place. Past the surface's radius of curvature the offset would fold over itself, so it fails and says the largest distance that works.",
      target: tool("Surface"),
      done: (d) => count(d, "offset_surface") > 0,
      demo: [{ tool: "add_offset_surface", args: (c: DemoContext) => ({ surfaces: [body(lastId(c, "boundary_surface"))], distance: 5, name: "Outer skin" }) }],
    },
    {
      title: "Thicken the patch 3 mm",
      hint: "Surface menu, Thicken: pick the patch's face and set Thickness to 3 mm.",
      body: "The patch becomes a 3 mm shell part, curved both ways, like a seat pan or a cover. Thicken grows along the face normal; if it grows the wrong way, flip the result with a negative thickness or offset the surface first.",
      target: tool("Surface"),
      done: (d) => count(d, "thicken") > 0,
      demo: [
        { tool: "find_faces", args: (c: DemoContext) => ({ feature: lastId(c, "boundary_surface"), limit: 20 }) },
        { tool: "add_thicken", args: (c: DemoContext) => ({ faces: res<{ faces: FaceRow[] }>(c, 0).faces.map((f) => f.ref), thickness: 3, name: "Seat pan" }) },
      ],
    },
  ],
};

const WAVE = [[-60, 0], [-20, 12], [20, -12], [60, 0]];

const surfTrim: Lesson = {
  id: "surf-trim-extend",
  title: "Trim and extend surfaces",
  summary: "Cut a wavy surface with a plane, grow it back past the cut, and punch a hole in it with a sketch curve.",
  minutes: 10,
  track: "surfaces",
  level: 3,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["surf-vase"],
  tools: ["trim", "extend_surface", "boundary_surface"],
  steps: [
    {
      title: "Sketch a wave on Front",
      hint: "Sketch on Front and draw a spline through (-60, 0), (-20, 12), (20, -12) and (60, 0).",
      body: "A spline through points is the usual way to draw a free curve. Four points give an S: one hump up, one down.",
      target: [{ selector: "button", name: /^Spline/ }, { selector: "button", name: "Sketch" }],
      done: (d) => sketchesWith(d, "spline").length >= 1,
      demo: [{ tool: "create_sketch", args: { plane: "plane:front", name: "Wave front", entities: [{ type: "spline", id: "s", points: WAVE, fixed: true }] } }],
    },
    {
      title: "Copy the wave 60 mm back",
      hint: "Add a Plane 60 mm from Front and sketch the same spline on it.",
      body: "Two identical sections give a straight-sided wave sheet, like corrugated roofing. Different sections would twist or taper it.",
      target: tool("Plane"),
      done: (d) => sketchesWith(d, "spline").length >= 2,
      demo: [
        { tool: "add_plane", args: { method: "offset", reference: ["plane:front"], offset: 60, name: "Back plane" } },
        { tool: "create_sketch", args: { plane: "feature:${0.feature.id}", name: "Wave back", entities: [{ type: "spline", id: "s", points: WAVE, fixed: true }] } },
      ],
    },
    {
      title: "Span them with a boundary surface",
      hint: "Surface menu, Boundary surface: both splines in Direction 1.",
      body: "One smooth face between the two waves. It is a surface, so it can be cut and grown freely before it ever becomes a solid.",
      target: tool("Surface"),
      needsKernel: true,
      done: (d) => refsOf(last(d, "boundary_surface"), "direction1").length >= 2,
      demo: [{ tool: "add_boundary_surface", args: (c: DemoContext) => ({ direction1: sections(c.doc, "spline").slice(0, 2), name: "Wave" }) }],
    },
    {
      title: "Trim it with the Right plane",
      hint: "Surface menu, Trim surface: pick the wave, Trim with Plane, pick Right, Keep Behind the tool.",
      body: "Front and Behind are measured against the tool's normal: Right's normal points to +X, so Behind keeps the half at negative X. The trim's report lists every piece with a point on it; to keep pieces by hand, switch Keep to Pieces at points. Trim with Surface uses another surface, Curves projects sketch curves, Each other cuts two surfaces at once.",
      target: tool("Surface"),
      done: (d) => param(last(d, "trim"), "tool_type") === "plane",
      diagnose: (d) => (count(d, "trim") ? "Set Trim with to Plane and pick Right." : "No trim yet: Surface menu, Trim surface."),
      demo: [{ tool: "add_trim", args: (c: DemoContext) => ({ surfaces: [body(lastId(c, "boundary_surface"))], tool_type: "plane", plane: ["plane:right"], keep: "back", name: "Cut at Right" }) }],
    },
    {
      title: "Extend the cut edge 20 mm",
      hint: "Surface menu, Extend surface: pick the straight edge the trim left at X = 0, Distance 20 mm, Shape Same surface.",
      body: "Extend grows a surface past a free edge. Same surface carries on the curvature, so the wave keeps waving; Linear carries on straight along the tangent. Extending is how you make two surfaces cross before trimming them against each other: a trim needs an overlap.",
      target: tool("Surface"),
      done: (d) => refsOf(last(d, "extend_surface"), "edges").length > 0,
      diagnose: (d) => (count(d, "extend_surface") ? "Pick the cut edge to extend." : "No extend yet: Surface menu, Extend surface."),
      demo: [
        { tool: "find_edges", args: (c: DemoContext) => ({ body: lastId(c, "boundary_surface"), free: true }) },
        {
          tool: "add_extend_surface",
          args: (c: DemoContext) => {
            const atCut = (e: EdgeRow) => Math.abs(e.start_mm?.[0] ?? 1) < 1e-3 && Math.abs(e.end_mm?.[0] ?? 1) < 1e-3;
            return { edges: res<{ edges: EdgeRow[] }>(c, 0).edges.filter(atCut).map((e) => e.ref), distance: 20, shape: "same", name: "Grow back" };
          },
        },
      ],
    },
    {
      title: "Punch a hole with a sketch curve",
      hint: "Sketch a 30 mm circle on Top at (-30, -30), then Trim surface with Curves: pick the circle, Keep Outside the curves.",
      body: "Trim with Curves projects the curves along the sketch's normal onto the surface and cuts there: Outside keeps the surface with a hole, Inside keeps only the disc. A curve that misses the surface cuts nothing, so check it lies over the surface in the projection direction.",
      target: [{ selector: "button", name: "Circle" }, ...tool("Surface")],
      done: (d) => feats(d, "trim").some((f) => param(f, "tool_type") === "curve"),
      demo: [
        { tool: "create_sketch", args: { plane: "plane:top", name: "Hole outline", entities: [{ type: "circle", id: "c", center: [-30, -30], diameter: 30, fixed: true }] } },
        { tool: "add_trim", args: (c: DemoContext) => ({ surfaces: [body(lastId(c, "boundary_surface"))], tool_type: "curve", curves: ["${0.curves.0.ref}"], keep: "outside", name: "Hole" }) },
      ],
    },
  ],
};

const surfFillet: Lesson = {
  id: "surf-fillet",
  title: "Round the corner between two surfaces",
  summary: "Join a floor and a wall with a surface fillet, put the round on the right side with the flips, and thicken the result.",
  minutes: 9,
  track: "surfaces",
  level: 4,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["surf-extrude-thicken"],
  tools: ["surface_fillet", "surface_extrude", "thicken"],
  steps: [
    {
      title: "Sketch a floor line and a wall line",
      hint: "Sketch on Front: a line from (-20, 0) to (60, 0) and a line from (0, -20) to (0, 50).",
      body: "The two lines cross, and so will their surfaces. A surface fillet rolls a ball along where two surfaces meet; it needs them to cross or at least touch.",
      target: [{ selector: "button", name: "Line" }, { selector: "button", name: "Sketch" }],
      done: (d) => lines(d) >= 2,
      demo: [
        {
          tool: "create_sketch",
          args: { plane: "plane:front", name: "Floor and wall", entities: [{ type: "line", id: "floor", from: [-20, 0], to: [60, 0], fixed: true }, { type: "line", id: "wall", from: [0, -20], to: [0, 50], fixed: true }] },
        },
      ],
    },
    {
      title: "Surface extrude each line",
      hint: "Surface extrude the floor line 40 mm symmetric, then the wall line the same way, as two surfaces.",
      body: "Two separate surfaces, a floor and a wall, crossing along a line. Each has a normal: the side its face points to. That direction decides where the fillet goes.",
      target: tool("Surface"),
      needsKernel: true,
      done: (d) => count(d, "surface_extrude") >= 2,
      demo: [
        { tool: "add_surface_extrude", args: (c: DemoContext) => ({ curves: [curveRefs(last(c.doc, "sketch"), "line")[0]], depth: 40, symmetric: true, name: "Floor" }) },
        { tool: "add_surface_extrude", args: (c: DemoContext) => ({ curves: [curveRefs(last(c.doc, "sketch"), "line")[1]], depth: 40, symmetric: true, name: "Wall" }) },
      ],
    },
    {
      title: "Round the corner, radius 8 mm",
      hint: "Surface menu, Surface fillet: First side the floor, Second side the wall, Radius 8 mm, Trim and attach on.",
      body: "The round sits in front of both sides' normals. The floor faces up (+Z) and the wall faces -X, so this first try lands in the small corner behind the wall, and Trim and attach keeps the short ends. That is the most common surface fillet mistake: look where it went before going on.",
      target: tool("Surface"),
      done: (d) => count(d, "surface_fillet") > 0,
      demo: [
        {
          tool: "add_surface_fillet",
          args: (c: DemoContext) => {
            const [floor, wall] = feats(c.doc, "surface_extrude");
            return { side1: [body(floor.id)], side2: [body(wall.id)], radius: 8, trim: true, name: "Corner round" };
          },
        },
      ],
    },
    {
      title: "Flip the wall side",
      hint: "Edit Corner round and tick Flip second side.",
      body: "Flipping the wall's side moves the round in front of the wall, into the corner between the long floor and the tall wall. With Trim and attach the floor, the round and the wall are trimmed and knitted into one surface; untick it to get only the round, for trimming yourself.",
      target: { selector: ".tree li", name: /Corner round/ },
      done: (d) => isTrue(last(d, "surface_fillet"), "flip2"),
      diagnose: (d) => (count(d, "surface_fillet") ? "Tick Flip second side on Corner round." : "Add the surface fillet first."),
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: lastId(c, "surface_fillet"), params: { flip2: true } }) }],
    },
    {
      title: "Thicken it into a bent bracket",
      hint: "Surface menu, Thicken: pick all three faces and set Thickness to 3 mm.",
      body: "Because the round is tangent to both flats, Thicken gives an even 3 mm wall all the way round: a bent bracket. The inside radius must stay bigger than the wall (8 mm against 3 mm here); otherwise the inner offset collapses and Thicken fails.",
      target: tool("Surface"),
      done: (d) => count(d, "thicken") > 0,
      demo: [
        { tool: "find_faces", args: (c: DemoContext) => ({ body: feats(c.doc, "surface_extrude")[0]?.id, limit: 20 }) },
        { tool: "add_thicken", args: (c: DemoContext) => ({ faces: res<{ faces: FaceRow[] }>(c, 0).faces.map((f) => f.ref), thickness: 3, name: "Bracket" }) },
      ],
    },
  ],
};

const surfQuality: Lesson = {
  id: "surf-quality",
  title: "Check surface quality: zebra stripes and continuity",
  summary: "Loft a ridge with a crease, see it in zebra stripes, learn what G0, G1 and G2 mean, and loft it smooth.",
  minutes: 10,
  track: "surfaces",
  level: 4,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["surf-loft"],
  tools: ["surface_loft"],
  steps: [
    {
      title: "Add two planes either side of Right",
      hint: "Add a Plane 50 mm from Right on each side (offset -50 mm and 50 mm).",
      body: "The ridge runs along X, with a section at X = -50, 0 and 50. Right is the middle one; the two Plane features carry the outer ones.",
      target: tool("Plane"),
      done: (d) => count(d, "plane") >= 2,
      demo: [
        { tool: "add_plane", args: { method: "offset", reference: ["plane:right"], offset: -50, name: "Left section plane" } },
        { tool: "add_plane", args: { method: "offset", reference: ["plane:right"], offset: 50, name: "Right section plane" } },
      ],
    },
    {
      title: "Draw a line on each section plane",
      hint: "On each plane sketch a 60 mm line across: at height 0 on the outer planes, at height 30 on Right.",
      body: "Three straight sections, the middle one raised: a ridge. Whether the ridge is a sharp crease or a smooth crown is decided by the loft, not by the sections.",
      target: [{ selector: "button", name: "Line" }, { selector: "button", name: "Sketch" }],
      done: (d) => sketchesWith(d, "line").length >= 3,
      demo: [
        { tool: "create_sketch", args: (c: DemoContext) => ({ plane: `feature:${feats(c.doc, "plane")[0]?.id}`, name: "Left section", entities: [{ type: "line", id: "l", from: [-30, 0], to: [30, 0], fixed: true }] }) },
        { tool: "create_sketch", args: { plane: "plane:right", name: "Ridge section", entities: [{ type: "line", id: "l", from: [-30, 30], to: [30, 30], fixed: true }] } },
        { tool: "create_sketch", args: (c: DemoContext) => ({ plane: `feature:${feats(c.doc, "plane")[1]?.id}`, name: "Right section", entities: [{ type: "line", id: "l", from: [-30, 0], to: [30, 0], fixed: true }] }) },
      ],
    },
    {
      title: "Loft with G0 at the sections",
      hint: "Surface menu, Boundary / loft surface: pick the three lines in order and set Continuity at sections to G0.",
      body: "G0 lofts each stretch on its own: two flat strips that meet at the ridge with a sharp edge. The faces touch (position, G0) but their tangents jump.",
      target: tool("Surface"),
      needsKernel: true,
      done: (d) => param(last(d, "surface_loft"), "continuity") === "g0",
      diagnose: (d) => (count(d, "surface_loft") ? "Set Continuity at sections to G0 for this step." : "No loft yet: Surface menu, Boundary / loft surface."),
      demo: [
        {
          tool: "add_surface_loft",
          args: (c: DemoContext) => {
            const [ridge, left, right] = sections(c.doc, "line");
            return { curves: [left, ridge, right], continuity: "g0", name: "Ridge" };
          },
        },
      ],
    },
    {
      title: "Turn on zebra stripes",
      hint: "Open Analysis on the right-hand rail and choose Zebra stripes, or press Zebra stripes in the command palette.",
      body: "Zebra stripes are reflections of a striped room. On a G0 edge the stripes break off and jump; across a G1 edge they meet but kink; across G2 they flow on smoothly. Turn the model while you look: a defect shows best when the stripes cross the edge at an angle.",
      target: { selector: "[data-dock-button]", name: "Analysis", side: "left" },
      done: (_d, ui) => ui.visible({ selector: 'section[aria-label="Zebra stripes"]' }),
      demo: [{ command: "view.zebra" }],
    },
    {
      title: "G0, G1, G2 and how to measure them",
      kind: "read",
      hint: "Read how to measure continuity at an edge, then press Next.",
      body: "Select an edge with Zebra stripes on and the Analysis panel reads it: G0 with the angle between the faces, G1 when they share a tangent but not a curvature (a fillet always meets its faces in G1), G2 when the curvature matches too, with the radius on each side. Curvature comb shows the same along an edge: a step in the comb is a curvature jump. Visible, touched surfaces such as consumer products want G2; hidden or functional ones are fine at G1.",
      done: () => false,
    },
    {
      title: "Make it curvature-continuous",
      hint: "Edit Ridge and set Continuity at sections to G2.",
      body: "With G2 the loft runs one surface through all three sections: the ridge becomes a smooth crown and the stripes flow across it without a break. The edge is gone, so there is nothing left to measure: the best continuity is no edge at all.",
      target: { selector: ".tree li", name: /Ridge/ },
      done: (d) => param(last(d, "surface_loft"), "continuity") === "g2",
      diagnose: (d) => `Continuity is ${param(last(d, "surface_loft"), "continuity") ?? "not set"}: set it to G2.`,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: lastId(c, "surface_loft"), params: { continuity: "g2" } }) }],
    },
  ],
};

// ---------------------------------------------------------------- direct editing

/** A plate with a through hole, as an imported part would arrive: one extrude of the region with the hole. */
const standInBlock = (name: string, holes: { at: [number, number]; d: number }[]): { tool: string; args: unknown }[] => [
  {
    tool: "create_sketch",
    args: {
      plane: "plane:top",
      name: `${name} outline`,
      entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 80, height: 50, fixed: true }, ...holes.map((h, i) => ({ type: "circle", id: `h${i + 1}`, center: h.at, diameter: h.d, fixed: true }))],
    },
  },
  { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: [(res<{ regions: Region[] }>(c, 0).regions.find((r) => (r.holes ?? 0) > 0) ?? res<{ regions: Region[] }>(c, 0).regions[0]).ref], depth: 20, name }) },
];

/** Round the four vertical corners of the newest extrude (edges between two side faces). */
const roundCorners = (radius: number) => [
  { tool: "find_edges", args: (c: DemoContext) => ({ feature: lastId(c, "extrude"), along: "z", shape: "line" }) },
  { tool: "add_fillet", args: (c: DemoContext) => ({ edges: res<{ edges: EdgeRow[] }>(c, 0).edges.filter((e) => e.ref.includes("|")).map((e) => e.ref), radius, name: "Corners" }) },
];

const directOffsetMove: Lesson = {
  id: "direct-offset-move",
  title: "Direct edit: offset and move faces",
  summary: "Change a part with no useful history: pull a face, open up a hole and move it, then change the move.",
  minutes: 9,
  track: "surfaces",
  level: 3,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["first-part"],
  tools: ["offset_face", "move_face"],
  steps: [
    {
      title: "Editing without history",
      kind: "read",
      hint: "Read when direct editing is the right tool, then press Next.",
      body: "An imported STEP part has no sketches or features behind it: just faces. Direct edit tools change those faces and let the neighbours extend or trim to follow. Each edit is still a feature in the tree, so it can be changed or deleted later. Use them on imports, on a supplier's model, or for a quick change that would mean digging deep into someone else's history.",
      done: () => false,
    },
    {
      title: "Make a stand-in part",
      hint: "Sketch an 80 × 50 mm rectangle with a 10 mm circle at (20, 0) on Top, and extrude the plate (not the circle) 20 mm.",
      body: "In real work this would be an imported part. Here a plate with a through hole stands in for it: from now on, act as if you could not edit its sketch.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => count(d, "extrude") > 0,
      demo: standInBlock("Plate", [{ at: [20, 0], d: 10 }]),
    },
    {
      title: "Pull the top face up 2 mm",
      hint: "Select the top face, open Direct edit and choose Offset face, Distance 2 mm.",
      body: "Offset face moves faces along their own normals. Positive adds material (the face moves out of the part), negative removes it. The side faces grow to meet the new top: that is the heal that makes direct editing work.",
      target: tool("Direct edit"),
      needsKernel: true,
      done: (d) => feats(d, "offset_face").some((f) => (mm(param(f, "distance")) ?? 0) > 0),
      diagnose: (d) => (count(d, "offset_face") ? "Use a positive distance to raise the face." : "No offset face yet: Direct edit, Offset face."),
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", limit: 1 } },
        { tool: "add_offset_face", args: { faces: ["${0.faces.0.ref}"], distance: 2, name: "Raise top" } },
      ],
    },
    {
      title: "Open the hole by 1 mm",
      hint: "Select the hole's bore and Offset face by -0.5 mm.",
      body: "A bore offset by -0.5 mm moves its wall 0.5 mm out of the part all round, so the diameter grows by 1 mm: 10 mm becomes 11. Round faces stay concentric. The sign trips people up: on a hole, negative removes material, which makes the hole bigger.",
      target: tool("Direct edit"),
      done: (d) => feats(d, "offset_face").some((f) => (mm(param(f, "distance")) ?? 0) < 0),
      diagnose: () => "Offset the hole's bore by a negative distance: -0.5 mm opens a 10 mm hole to 11 mm.",
      demo: [
        { tool: "find_faces", args: { kind: "hole", role: "bore" } },
        { tool: "add_offset_face", args: (c: DemoContext) => ({ faces: res<{ faces: FaceRow[] }>(c, 0).faces.map((f) => f.ref), distance: -0.5, name: "Open hole" }) },
      ],
    },
    {
      title: "Move the hole 10 mm left",
      hint: "Select the hole's faces, Direct edit, Move face: Translate, Distance 10 mm, Direction the X axis, tick Opposite direction.",
      body: "A flat face moves along its normal; round faces need a direction, and a hole's faces move as a whole. Rotate turns faces about an axis instead: a quick draft or a tilted mounting face. Keep an eye on the walls: a hole moved too near an edge breaks out of the part.",
      target: tool("Direct edit"),
      done: (d) => count(d, "move_face") > 0,
      demo: [
        { tool: "find_faces", args: { kind: "hole" } },
        { tool: "add_move_face", args: (c: DemoContext) => ({ faces: res<{ faces: FaceRow[] }>(c, 0).faces.map((f) => f.ref), method: "translate", distance: 10, direction: ["axis:x"], flip: true, name: "Move hole" }) },
      ],
    },
    {
      title: "Change the design: move it 15 mm",
      hint: "Edit Move hole and set Distance to 15 mm.",
      body: "Direct edits are features, so they stay editable: change the number and the part rebuilds. That is the difference from pushing faces in a mesh editor, where each change is final.",
      target: { selector: ".tree li", name: /Move hole/ },
      done: (d) => mm(param(last(d, "move_face"), "distance")) === 15,
      diagnose: (d) => `Distance is ${param(last(d, "move_face"), "distance") ?? "not set"}: set it to 15 mm.`,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: lastId(c, "move_face"), params: { distance: 15 } }) }],
    },
  ],
};

const directDeleteReplace: Lesson = {
  id: "direct-delete-replace",
  title: "Delete and replace faces",
  summary: "Remove rounds and heal the part, then make its top lie on a plane that you can move later.",
  minutes: 9,
  track: "surfaces",
  level: 3,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["direct-offset-move"],
  tools: ["delete_face", "replace_face", "plane"],
  steps: [
    {
      title: "Make a stand-in part",
      hint: "Sketch an 80 × 50 mm rectangle on Top and extrude it 20 mm.",
      body: "Again a stand-in for an imported part: act as if its history were not there.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => count(d, "extrude") > 0,
      demo: standInBlock("Block", []),
    },
    {
      title: "Round the four corners",
      hint: "Click Fillet, pick the four vertical edges, Radius 5 mm.",
      body: "Imported parts often come with rounds you do not want, for a simulation or a simpler machining setup. Make some here to remove.",
      target: { selector: "button", name: "Fillet" },
      needsKernel: true,
      done: (d) => count(d, "fillet") > 0,
      demo: roundCorners(5),
    },
    {
      title: "Delete the rounds and heal",
      hint: "Select the four round faces, Direct edit, Delete face, Then: Heal.",
      body: "Heal grows the neighbouring faces until they close the gap, so the sharp corners come back. Cap patches the opening flat instead, and Leave open turns the part into a surface. Pick every face of what should go (a hole needs its bore and its bottom); leaving one out leaves a gap the neighbours cannot close.",
      target: tool("Direct edit"),
      done: (d) => count(d, "delete_face") > 0,
      demo: [
        { tool: "find_faces", args: { kind: "fillet" } },
        { tool: "add_delete_face", args: (c: DemoContext) => ({ faces: res<{ faces: FaceRow[] }>(c, 0).faces.map((f) => f.ref), mode: "heal", name: "Sharp corners" }) },
      ],
    },
    {
      title: "Add a height plane at 30 mm",
      hint: "Add a Plane offset 30 mm from Top and name it Height limit.",
      body: "A plane that stands for a design rule (the space a part may fill) is a handle you can move later, and every face tied to it follows.",
      target: tool("Plane"),
      done: (d) => count(d, "plane") > 0,
      demo: [{ tool: "add_plane", args: { method: "offset", reference: ["plane:top"], offset: 30, name: "Height limit" } }],
    },
    {
      title: "Replace the top face with the plane",
      hint: "Select the top face, Direct edit, Replace face, Replace with: Height limit.",
      body: "Replace face makes flat faces lie on a target: a plane, a planar face, or any face of another part or surface, even a curved one. The part grows out to it or is cut back to it. Offset keeps a gap from the target, along the replaced face's normal.",
      target: tool("Direct edit"),
      done: (d) => refsOf(last(d, "replace_face"), "target").length > 0,
      diagnose: (d) => (count(d, "replace_face") ? "Pick Height limit as the target." : "No replace face yet: Direct edit, Replace face."),
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", limit: 1 } },
        { tool: "add_replace_face", args: (c: DemoContext) => ({ faces: ["${0.faces.0.ref}"], target: [`feature:${lastId(c, "plane")}`], name: "Top to limit" }) },
      ],
    },
    {
      title: "Change the design: lower the limit to 26 mm",
      hint: "Edit Height limit and set its offset to 26 mm.",
      body: "The top follows the plane down: one number now drives the height of a part that had no history. Moving the plane below the part's bottom would leave nothing, so the rebuild would fail and say why.",
      target: { selector: ".tree li", name: /Height limit/ },
      done: (d) => mm(param(last(d, "plane"), "offset")) === 26,
      diagnose: (d) => `The offset is ${param(last(d, "plane"), "offset") ?? "not set"}: set it to 26 mm.`,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: lastId(c, "plane"), params: { offset: 26 } }) }],
    },
  ],
};

const directRecognize: Lesson = {
  id: "direct-recognize",
  title: "Edit a dumb solid: recognise, resize, remove",
  summary: "Let Thrivima find the holes and rounds on a part with no history, resize the holes for M8 screws, remove the rounds and press-pull a face.",
  minutes: 10,
  track: "surfaces",
  level: 4,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["direct-delete-replace"],
  tools: ["offset_face", "delete_face"],
  steps: [
    {
      title: "Make a stand-in part",
      hint: "Sketch an 80 × 50 mm rectangle with two 6.6 mm circles at (-25, 0) and (25, 0) on Top; extrude the plate 20 mm.",
      body: "6.6 mm is the normal clearance hole for an M6 screw. The task: the part must now take M8 screws, and an imported part has no hole feature to edit.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => count(d, "extrude") > 0,
      demo: standInBlock("Mount", [{ at: [-25, 0], d: 6.6 }, { at: [25, 0], d: 6.6 }]),
    },
    {
      title: "Round the four corners",
      hint: "Click Fillet, pick the four vertical edges, Radius 4 mm.",
      body: "Rounds for the recogniser to find, as an imported part would have them.",
      target: { selector: "button", name: "Fillet" },
      needsKernel: true,
      done: (d) => count(d, "fillet") > 0,
      demo: roundCorners(4),
    },
    {
      title: "Open Recognised features",
      hint: "Open Recognised features from the Direct edit menu or the command palette.",
      body: "Thrivima reads the faces and finds holes (diameter, depth, through or blind, which screw they fit), fillets (radius, convex or concave), chamfers and bosses, on any part, imports included. It is the map for every edit that follows.",
      target: tool("Direct edit"),
      done: (_d, ui) => ui.visible({ selector: ".ps-r7-recognized" }),
      demo: [{ command: "direct.recognize" }],
    },
    {
      title: "Resize the holes to 9 mm for M8",
      hint: "In Recognised features select the holes and set their diameter to 9 mm.",
      body: "Resizing adds one Offset face per current diameter on the bores (a 6.6 mm hole offset by -1.2 mm becomes 9 mm), so the change stays in the tree and can be edited. 9 mm is the normal ISO 273 clearance for M8; check the wall left between the hole and the edge.",
      target: { selector: ".ps-r7-recognized" },
      done: (d) => count(d, "offset_face") > 0,
      demo: [{ tool: "set_hole_diameter", args: { to: 9 } }],
    },
    {
      title: "Remove the rounds",
      hint: "In Recognised features select the fillets and remove them.",
      body: "Removing recognised features is one Delete face that heals the part. Faces that cannot heal are skipped and named in a warning instead of failing the whole edit: read it, the part is not always what you expect.",
      target: { selector: ".ps-r7-recognized" },
      done: (d) => count(d, "delete_face") > 0,
      demo: [{ tool: "remove_features", args: { kind: "fillet", max_radius: 5 } }],
    },
    {
      title: "Press pull a side face 5 mm",
      hint: "Select the face at +X and use Press pull from the Direct edit menu, 5 mm.",
      body: "Press pull picks the edit from what you select: flat and round faces offset along their normals; a straight fillet given a new radius is deleted and made again with it. It is the quickest way to make a part longer, a boss bigger or a round smaller.",
      target: tool("Direct edit"),
      done: (d) => count(d, "offset_face") >= 2,
      demo: [
        { tool: "find_faces", args: { facing: "+X", type: "plane", limit: 1 } },
        { tool: "press_pull", args: { faces: ["${0.faces.0.ref}"], distance: 5 } },
      ],
    },
  ],
};

// ---------------------------------------------------------------- weldments

const LEGS = geometry3d(
  { t0: [-300, -200, 0], t1: [300, -200, 0], t2: [300, 200, 0], t3: [-300, 200, 0], b0: [-300, -200, -500], b1: [300, -200, -500], b2: [300, 200, -500], b3: [-300, 200, -500] },
  [0, 1, 2, 3].map((i) => ({ id: `leg${i}`, type: "line", points: [`b${i}`, `t${i}`] })),
);

const weldFrame: Lesson = {
  id: "weld-frame",
  title: "Weldment frame: members on sketch lines",
  summary: "Frame a rectangle in square hollow section with mitred corners, add legs from a 3D sketch, trim them to the frame and read the cut list.",
  minutes: 12,
  track: "surfaces",
  level: 3,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["first-part"],
  tools: ["frame", "trim_extend", "sketch3d"],
  steps: [
    {
      title: "Sketch the frame's centre lines",
      hint: "Sketch on Top and draw a 600 × 400 mm rectangle centred on the origin.",
      body: "A frame is drawn as lines: each line becomes one member, cut from stock. Draw where the members run, not their outline; the profile is added around the lines.",
      target: [{ selector: "button", name: "Rectangle" }, { selector: "button", name: "Sketch" }],
      done: (d) => lines(d) >= 4,
      demo: [{ tool: "create_sketch", args: { plane: "plane:top", name: "Frame lines", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 600, height: 400, fixed: true }] } }],
    },
    {
      title: "Frame the rectangle in 40 × 40 × 3 SHS",
      hint: "Click Frame, pick the four lines, Profile Square hollow section, Size 40 × 40 × 3, Corners End mitre.",
      body: "The profile library has T-slot extrusions, tubes, angles, channels, I-beams and flat bar in standard sizes, or your own profiles. End mitre cuts both members at 45° where they meet; Butt lets one run through; Untrimmed leaves them crossing for Trim / extend. Pierce point says which point of the profile sits on the line: centre here, Top middle for a frame whose top must be flush with the line.",
      target: tool("Frame"),
      needsKernel: true,
      done: (d) => refsOf(last(d, "frame"), "path").length >= 4,
      diagnose: (d) => (count(d, "frame") ? "Pick all four lines as segments." : "No frame yet: click Frame."),
      demo: [{ tool: "add_frame", args: (c: DemoContext) => ({ path: curveRefs(last(c.doc, "sketch"), "line"), profile: "shs", shs_size: "40x40x3", corner: "miter", name: "Top frame" }) }],
    },
    {
      title: "Draw the legs in a 3D sketch",
      hint: "Curve menu, 3D sketch: four lines from each corner of the frame straight down 500 mm.",
      body: "Legs do not lie in one plane with the frame, so they come from a 3D sketch: lines between points in space. Start each leg at the frame's corner point so it is tied to the frame's layout.",
      target: tool("Curve"),
      done: (d) => count(d, "sketch3d") > 0,
      demo: [{ tool: "add_sketch3d", args: { name: "Leg lines", geometry: LEGS } }],
    },
    {
      title: "Frame the legs, untrimmed",
      hint: "Click Frame, pick the four leg lines, same profile and size, Corners Untrimmed.",
      body: "Each leg is a separate member, so corners between them do not apply. For now the legs run up through the frame: the next step cuts them where they meet it.",
      target: tool("Frame"),
      done: (d) => count(d, "frame") >= 2,
      demo: [
        {
          tool: "add_frame",
          args: (c: DemoContext) => ({ path: [0, 1, 2, 3].map((i) => curve3d(last(c.doc, "sketch3d"), `leg${i}`)), profile: "shs", shs_size: "40x40x3", corner: "none", name: "Legs" }),
        },
      ],
    },
    {
      title: "Trim the legs to the frame",
      hint: "Frame menu, Trim / extend: Members to trim the four legs, Trim to Members or parts, Boundary members the four frame members.",
      body: "End trim cuts each leg square where it meets the frame's face, so the legs are 480 mm, not 500. Coped cuts a member to the outside shape of another (a round tube meeting a round tube). Weld gap leaves room for the weld; Allow extension also lengthens members that stop short.",
      target: tool("Frame"),
      done: (d) => refsOf(last(d, "trim_extend"), "members").length > 0,
      demo: [
        {
          tool: "add_trim_extend",
          args: (c: DemoContext) => {
            const [top, legs] = feats(c.doc, "frame");
            return { members: [0, 1, 2, 3].map((k) => body(`${legs.id}.m${k}`)), bodies: [0, 1, 2, 3].map((k) => body(`${top.id}.m${k}`)), name: "Legs to frame" };
          },
        },
      ],
    },
    {
      title: "Read the cut list",
      hint: "Open the Frame menu and choose Cut list.",
      body: "The cut list groups identical members: profile, cut length, end angles and quantity, with the total stock length to order. It is what the saw operator works from, so check the mitre angles and lengths here before a drawing goes out.",
      target: tool("Frame"),
      done: (_d, ui) => ui.visible({ selector: ".ps-r6-cutpanel" }),
      demo: [{ command: "frame.cutList" }],
    },
  ],
};

const PORTAL = geometry3d(
  { f1: [0, 0, 0], c1: [0, 0, 400], c2: [500, 0, 400], f2: [500, 0, 0] },
  [
    { id: "leg1", type: "line", points: ["f1", "c1"] },
    { id: "rail", type: "line", points: ["c1", "c2"] },
    { id: "leg2", type: "line", points: ["c2", "f2"] },
  ],
);

const weldDetails: Lesson = {
  id: "weld-details",
  title: "Gussets, end caps and welds",
  summary: "Stiffen a mitred portal frame with gussets, close its tube ends with caps, add fillet welds and read the weld table.",
  minutes: 12,
  track: "surfaces",
  level: 4,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["weld-frame"],
  tools: ["gusset", "end_cap", "weld_bead", "frame"],
  steps: [
    {
      title: "Draw a portal in a 3D sketch",
      hint: "Curve menu, 3D sketch: a 400 mm leg up, a 500 mm rail across, a 400 mm leg down, end to end.",
      body: "Three lines that meet end to end make one chain, so one frame can treat both corners. Draw them in order around the chain; the members are numbered in that order.",
      target: tool("Curve"),
      done: (d) => count(d, "sketch3d") > 0,
      demo: [{ tool: "add_sketch3d", args: { name: "Portal lines", geometry: PORTAL } }],
    },
    {
      title: "Frame it with mitred corners",
      hint: "Click Frame, pick the three lines in order, Square hollow section 40 × 40 × 3, Corners End mitre.",
      body: "Mitred corners look clean and weld along a single seam. They are also the weakest corner on their own, which is what gussets are for.",
      target: tool("Frame"),
      needsKernel: true,
      done: (d) => refsOf(last(d, "frame"), "path").length >= 3,
      demo: [{ tool: "add_frame", args: (c: DemoContext) => ({ path: ["leg1", "rail", "leg2"].map((id) => curve3d(last(c.doc, "sketch3d"), id)), profile: "shs", shs_size: "40x40x3", corner: "miter", name: "Portal" }) }],
    },
    {
      title: "A gusset in each corner",
      hint: "Frame menu, Gusset: pick the left leg and the rail, 80 mm along each, 5 mm thick. Repeat for the right corner.",
      body: "A gusset is a plate across the inside corner. Length along member 1 and 2 are measured from the inside corner; Triangular or Polygonal (with an end length); Location centred or flush with one side. The corner chamfer clears the weld that already runs along the joint.",
      target: tool("Frame"),
      done: (d) => count(d, "gusset") >= 2,
      diagnose: (d) => `${count(d, "gusset")} of 2 gussets: add one in each corner.`,
      demo: [
        { tool: "add_gusset", args: (c: DemoContext) => ({ members: [body(`${lastId(c, "frame")}.m0`), body(`${lastId(c, "frame")}.m1`)], d1: 80, d2: 80, thickness: 5, name: "Left gusset" }) },
        { tool: "add_gusset", args: (c: DemoContext) => ({ members: [body(`${lastId(c, "frame")}.m1`), body(`${lastId(c, "frame")}.m2`)], d1: 80, d2: 80, thickness: 5, name: "Right gusset" }) },
      ],
    },
    {
      title: "Cap the open leg ends",
      hint: "Frame menu, End cap: pick both legs' bottom end faces, Thickness 4 mm, Outward.",
      body: "End caps close open tube ends: water and dirt stay out, and a cap makes a foot to stand on. Outward adds the plate beyond the end, Inward sits it inside the bore; Inset shrinks it from the profile's outline to leave room for the weld. Corner chamfer only applies to sharp-cornered profiles: SHS corners are rounded already.",
      target: tool("Frame"),
      done: (d) => refsOf(last(d, "end_cap"), "faces").length >= 2,
      demo: [
        {
          tool: "add_end_cap",
          args: (c: DemoContext) => ({ faces: [`face:${lastId(c, "frame")}.m0.start`, `face:${lastId(c, "frame")}.m2.end`], thickness: 4, direction: "outward", name: "Feet" }),
        },
      ],
    },
    {
      title: "Weld everything that touches",
      hint: "Frame menu, Weld bead: pick every member, gusset and cap, Fillet size 4 mm.",
      body: "Weld bead finds where the parts touch and lays fillet welds along the concave corners; mitres and flush seams are listed as butt seams. The fillet leg is usually about the thickness of the thinner part joined. Intermittent welds (a bead length at a pitch) save time and distortion where full strength is not needed.",
      target: tool("Frame"),
      done: (d) => count(d, "weld_bead") > 0,
      demo: [
        { tool: "list_bodies", args: {} },
        { tool: "add_weld_bead", args: (c: DemoContext) => ({ members: res<{ parts: { ref: string }[] }>(c, 0).parts.map((p) => p.ref), size: 4, name: "Welds" }) },
      ],
    },
    {
      title: "Read the cut list and weld table",
      hint: "Open the Frame menu and choose Cut list.",
      body: "Members, gussets and caps are listed with their sizes, and the weld table gives each seam's fillet size and length. Total weld length drives welding time and cost, so it is worth a look before you add one more gusset.",
      target: tool("Frame"),
      done: (_d, ui) => ui.visible({ selector: ".ps-r6-cutpanel" }),
      demo: [{ command: "frame.cutList" }],
    },
  ],
};

// ---------------------------------------------------------------- freeform

const freeDome: Lesson = {
  id: "free-dome",
  title: "Dome a face",
  summary: "Raise the top of a knob into a dome, make it elliptical and tangent, and dent a thumb rest into the bottom.",
  minutes: 6,
  track: "surfaces",
  level: 2,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["first-part"],
  tools: ["dome"],
  steps: [
    {
      title: "Make a 40 mm knob",
      hint: "Sketch a 40 mm circle on Top and extrude it 10 mm.",
      body: "Dome works on one flat face of a part. A round face gets a spherical cap; any other outline gets a smooth fill through the top point.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => count(d, "extrude") > 0,
      demo: [
        { tool: "create_sketch", args: { plane: "plane:top", name: "Knob outline", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 40, fixed: true }] } },
        { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Knob" } },
      ],
    },
    {
      title: "Dome the top 6 mm",
      hint: "Click Dome, pick the top face, Height 6 mm.",
      body: "Height is measured from the face to the top of the dome. A spherical cap leaves a visible edge where it meets the side wall: the sphere's surface meets the cylinder at an angle.",
      target: tool("Dome"),
      needsKernel: true,
      done: (d) => count(d, "dome") > 0,
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", limit: 1 } },
        { tool: "add_dome", args: { face: ["${0.faces.0.ref}"], height: 6, name: "Dome" } },
      ],
    },
    {
      title: "Make it elliptical and continuous",
      hint: "Edit Dome and tick Elliptical and Continuous.",
      body: "Elliptical makes a half-ellipsoid with the height as one semi-axis: fuller at the edge than a sphere. Continuous leaves the side wall tangentially, so there is no edge where the dome starts: nicer to hold and to look at, and no sharp edge to paint or chip.",
      target: { selector: ".tree li", name: /Dome/ },
      done: (d) => isTrue(last(d, "dome"), "elliptical") && isTrue(last(d, "dome"), "continuous"),
      diagnose: (d) => (isTrue(last(d, "dome"), "elliptical") ? "Tick Continuous too." : "Tick Elliptical and Continuous."),
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: lastId(c, "dome"), params: { elliptical: true, continuous: true } }) }],
    },
    {
      title: "Dent a thumb rest into the bottom",
      hint: "Click Dome, pick the bottom face, Height 2 mm, tick Reverse.",
      body: "Reverse dents the dome into the part instead of raising it. Keep the depth well under the part's thickness: a dent deeper than the wall breaks through, and a thin spot is weak and sinks in moulding.",
      target: tool("Dome"),
      done: (d) => feats(d, "dome").some((f) => isTrue(f, "reverse")),
      demo: [
        { tool: "find_faces", args: { facing: "-Z", type: "plane", limit: 1 } },
        { tool: "add_dome", args: { face: ["${0.faces.0.ref}"], height: 2, reverse: true, name: "Thumb rest" } },
      ],
    },
    {
      title: "Change the design: a 8 mm dome",
      hint: "Edit Dome and set Height to 8 mm.",
      body: "Like any feature, the dome follows its numbers. Taller domes on small faces get steep at the rim; with Continuous on they stay tangent to the wall however tall they are.",
      target: { selector: ".tree li", name: /^Dome/ },
      done: (d) => mm(param(feats(d, "dome")[0], "height")) === 8,
      diagnose: (d) => `Height is ${param(feats(d, "dome")[0], "height") ?? "not set"}: set it to 8 mm.`,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: feats(c.doc, "dome")[0]?.id, params: { height: 8 } }) }],
    },
  ],
};

/** The middle four points of a 4 × 4 cage, pushed out along the face normal. */
const swell = (dn: number) => [1, 2].flatMap((u) => [1, 2].map((v) => ({ u, v, dn })));
const setMoves = (dn: number) => ({
  op: (c: DemoContext) => ({ op: "set_param" as const, tab: c.tab, feature: lastId(c, "deform"), key: "moves", value: { t: "json" as const, v: swell(dn) } }),
});

const freeDeform: Lesson = {
  id: "free-deform",
  title: "Deform a face with a control cage",
  summary: "Lay a 4 × 4 cage on a face, push its middle up into a palm swell, and see how border continuity changes the result.",
  minutes: 10,
  track: "surfaces",
  level: 4,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["free-dome", "surf-quality"],
  tools: ["deform"],
  steps: [
    {
      title: "Make a block",
      hint: "Sketch an 80 × 50 mm rectangle on Top and extrude it 15 mm.",
      body: "Deform pushes an existing face into a free shape: a palm swell on a grip, a crowned lid, a dished seat. It works on any part, imports included, and needs the server's kernel.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => count(d, "extrude") > 0,
      demo: [
        { tool: "create_sketch", args: { plane: "plane:top", name: "Grip outline", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 80, height: 50, fixed: true }] } },
        { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 15, name: "Grip" } },
      ],
    },
    {
      title: "Lay a 4 × 4 cage on the top face",
      hint: "Click Deform, pick the top face, Mode Face cage, Grid 4 × 4, Border continuity G1.",
      body: "The cage is a grid of points laid on the face, its outer ring on the face's border. The face must be four-sided with no holes: a face with a hole cannot carry a cage. With nothing moved yet, the part does not change.",
      target: tool("Deform"),
      needsKernel: true,
      done: (d) => refsOf(last(d, "deform"), "faces").length > 0,
      diagnose: (d) => (count(d, "deform") ? "Pick the top face for the cage." : "No deform yet: click Deform."),
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", limit: 1 } },
        { tool: "add_deform", args: { mode: "face_cage", faces: ["${0.faces.0.ref}"], continuity: "g1", name: "Palm swell" } },
      ],
    },
    {
      title: "Push the middle points up 6 mm",
      hint: "Drag the four middle cage points up, or type 6 mm for each in the Deform panel's table.",
      body: "Each moved point goes along the face's normal (or by an x, y, z move); unmoved points stay. With Lock border on, the border ring stays put and only the face changes shape. Falloff lets nearby points follow a move, fading smoothly, and a symmetry plane mirrors every move.",
      target: tool("Deform"),
      done: (d) => jsonList(last(d, "deform"), "moves").length > 0,
      diagnose: (d) => (count(d, "deform") ? "Move at least one cage point." : "Lay the cage first."),
      demo: [setMoves(6)],
    },
    {
      title: "Border continuity",
      kind: "read",
      hint: "Read what the border setting does, then press Next.",
      body: "G0 keeps the border in place but lets the face leave it at a new angle: a kink where the swell starts. G1 also keeps the angle the face leaves its border at, so no new crease. G2 also keeps the curvature, which needs a tangent neighbour: across a sharp edge like this block's, G2 comes back as G1 with a warning. The rebuild reports how far the refitted surface strays (keep it under the refit tolerance).",
      done: () => false,
    },
    {
      title: "Compare with G0",
      hint: "Edit Palm swell and set Border continuity to G0; look at the edges of the swell.",
      body: "With G0 the swell rises straight from the border with a visible kink, the look of a pressed dent. Try zebra stripes on it: they break along the border.",
      target: { selector: ".tree li", name: /Palm swell/ },
      done: (d) => param(last(d, "deform"), "continuity") === "g0",
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: lastId(c, "deform"), params: { continuity: "g0" } }) }],
    },
    {
      title: "Back to G1, and a bigger swell",
      hint: "Set Border continuity back to G1 and raise the four middle points to 8 mm.",
      body: "G1 is the usual choice for anything held in the hand. A taller swell needs a larger part or a finer grid to stay smooth: with too few points the shape bunches near the moved ones.",
      target: { selector: ".tree li", name: /Palm swell/ },
      done: (d) => param(last(d, "deform"), "continuity") === "g1" && jsonList(last(d, "deform"), "moves").some((m) => (m as { dn?: number }).dn === 8),
      diagnose: (d) => (param(last(d, "deform"), "continuity") !== "g1" ? "Set Border continuity back to G1." : "Raise the middle points to 8 mm."),
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: lastId(c, "deform"), params: { continuity: "g1" } }) }, setMoves(8)],
    },
  ],
};

export const LESSONS: Lesson[] = [
  surfExtrude,
  freeDome,
  surfLoft,
  surfVase,
  surfTrim,
  directOffsetMove,
  directDeleteReplace,
  weldFrame,
  surfPatch,
  surfFillet,
  surfQuality,
  directRecognize,
  weldDetails,
  freeDeform,
];
