/**
 * Track "Start here": the first three lessons. Their ids are the ones Learn
 * has always used, so progress already stored (in this browser and on the
 * server, lesson_progress) still applies.
 */
import { anyRegions, count, extrudeLastSketch, feats, firstLineOf, lastId, partStudio, sketchConstraints, sketchEntities } from "./checks";
import type { DemoContext, Lesson } from "./types";

const DIMENSIONS = ["length", "distance", "h_distance", "v_distance", "point_line_distance"];

export const LESSONS: Lesson[] = [
  {
    id: "first-part",
    title: "Your first part",
    summary: "Sketch a plate, dimension it and extrude it into a solid.",
    minutes: 6,
    track: "start",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    tools: ["sketch", "extrude"],
    steps: [
      {
        title: "Start a sketch on the Top plane",
        hint: "Double-click “Top” in the feature list, or press Sketch on Top.",
        body: "Every solid starts as a 2D sketch on a plane. Top is the floor of the world: what you draw there is extruded upwards.",
        target: [
          { selector: ".tree li", name: "Top", side: "right" },
          { selector: "button", name: "Sketch on Top" },
        ],
        done: (d) => count(d, "sketch") > 0,
        demo: [{ tool: "create_sketch", args: { plane: "plane:top", name: "Plate sketch", entities: [{ type: "point", id: "start", at: [0, 0] }] } }],
      },
      {
        title: "Draw a rectangle",
        hint: "Press R, then click two opposite corners in the view.",
        body: "A rectangle is four lines kept square to each other. Its size is still loose: you set it with dimensions next.",
        target: { selector: "button", name: "Rectangle" },
        done: (d) => sketchEntities(d, "line") >= 4,
        demo: [
          {
            tool: "edit_sketch",
            args: (c: DemoContext) => ({ sketch: lastId(c, "sketch"), add_entities: [{ type: "polyline", id: "plate", points: [[-30, -20], [30, -20], [30, 20], [-30, 20]], closed: true }] }),
          },
        ],
      },
      {
        title: "Dimension it",
        hint: "Press D, click an edge, click empty space, type 60 mm and press Enter.",
        body: "A dimension fixes a size and keeps it: change the number later and the part follows. Units are typed with the value (60 mm, 2.5 in).",
        target: { selector: "button", name: "Dimension" },
        done: (d) => sketchConstraints(d, ...DIMENSIONS) > 0,
        diagnose: (d) => (sketchEntities(d, "line") < 4 ? "There is no rectangle to dimension yet." : sketchConstraints(d, ...DIMENSIONS) ? null : "No dimension yet: press D and click an edge of the rectangle."),
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: lastId(c, "sketch"), add_constraints: [{ type: "length", line: firstLineOf(c), value: 60 }] }) }],
      },
      {
        title: "Finish the sketch",
        hint: "Click “Finish sketch”. The closed shape becomes a region.",
        body: "A closed loop of lines makes a region: the shaded area you can extrude. A gap anywhere in the loop and there is no region.",
        target: { selector: "button", name: "Finish sketch" },
        done: (d) => anyRegions(d),
        diagnose: (d) => (anyRegions(d) ? null : "The sketch has no closed region: make sure the rectangle's corners meet."),
        demo: [{ command: "sketch.finish" }],
      },
      {
        title: "Extrude the region",
        hint: "Click Extrude, click inside the rectangle, set Depth to 10 mm, press Done.",
        body: "Extrude pushes a region along its plane's normal into a solid. Depth is another dimension you can change at any time.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => feats(d, "extrude").some((f) => f.params.profiles?.t === "refs" && f.params.profiles.v.length > 0),
        demo: extrudeLastSketch({ depth: 10, name: "Plate" }),
      },
    ],
  },
  {
    id: "variables",
    title: "Drive a model with variables",
    summary: "Create a variable and use it in a feature.",
    minutes: 4,
    track: "start",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["variables", "extrude"],
    steps: [
      {
        title: "Open the Variables panel",
        hint: "Click Variables on the right-hand rail.",
        body: "Variables are named numbers the whole Component can use. Change one and every feature that uses it rebuilds.",
        target: { selector: "[data-dock-button]", name: "Variables", side: "left" },
        done: (d, ui) => ui.visible({ selector: '[data-dock-panel="variables"]' }) || Object.keys(partStudio(d)?.variables ?? {}).length > 0,
        demo: [{ click: { selector: "[data-dock-button]", name: "Variables" } }],
      },
      {
        title: "Add a variable thickness = 8 mm",
        hint: "Type the name and the value, then press Add.",
        body: "Give it a unit: 8 mm is a length, 30 deg an angle, a bare 4 a count.",
        target: { selector: '[data-dock-panel="variables"] input', side: "left" },
        done: (d) => Object.keys(partStudio(d)?.variables ?? {}).includes("thickness"),
        demo: [{ tool: "set_variable", args: { name: "thickness", value: "8 mm" } }],
      },
      {
        title: "Use it in an extrude depth",
        hint: "Sketch a shape, start an Extrude and type thickness in the Depth field.",
        body: "Anywhere a number goes, a variable or an expression can go instead: thickness, thickness * 2, thickness + 1 mm.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => feats(d, "extrude").some((f) => f.params.depth?.t === "expr" && String(f.params.depth.v).includes("thickness")),
        diagnose: (d) => (count(d, "extrude") ? "The extrude's Depth doesn't use thickness yet: type thickness in the Depth field." : null),
        demo: [
          { tool: "create_sketch", args: { plane: "plane:top", name: "Block sketch", entities: [{ type: "rectangle", id: "block", center: [0, 0], width: 50, height: 30, fixed: true }] } },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: "thickness", name: "Block" } },
        ],
      },
    ],
  },
  {
    id: "customizer",
    title: "OpenSCAD with the Customizer",
    summary: "Change a model with sliders, then add a slider of your own.",
    minutes: 4,
    track: "start",
    level: 1,
    start: "sample",
    tab: "scad",
    tools: ["openscad"],
    steps: [
      {
        title: "Open the Customizer",
        hint: "Click Customizer above the code.",
        body: "The Customizer turns the script's top-level variables into sliders and boxes: change the model without touching code.",
        // The OpenSCAD pane switch is a segmented control (radios); older layouts used tabs.
        target: { selector: '[role="radio"], [role="tab"]', name: /^Customizer/, side: "left" },
        done: (_d, ui) => ui.visible({ selector: '[data-param="width"]' }),
        demo: [{ click: { selector: '[role="radio"], [role="tab"]', name: /^Customizer/ } }],
      },
      {
        title: "Make the box wider",
        hint: "Drag the Inside width slider, or type 80 in its box.",
        target: { selector: '[data-param="width"]', side: "left" },
        // The Customizer's values are the tab's own; its Reset command is on once one changed.
        done: (_d, ui) => ui.commandEnabled("scad.resetCustomizer"),
      },
      {
        title: "Add a parameter of your own",
        hint: "Open Code and add a line at the top: label_depth = 1; // [0.5:0.5:3]",
        body: "A comment after a variable gives its slider a range: [min:step:max].",
        target: { selector: '[role="radio"], [role="tab"]', name: /^Code/, side: "left" },
        done: (d) => Object.values(d.tabs).some((t) => t.kind.type === "scad" && /label_depth\s*=/.test(t.kind.source)),
      },
      {
        title: "Find it in the Customizer",
        hint: "Open Customizer again: Label depth has its own slider.",
        target: { selector: '[role="radio"], [role="tab"]', name: /^Customizer/, side: "left" },
        done: (_d, ui) => ui.visible({ selector: '[data-param="label_depth"]' }),
        demo: [{ click: { selector: '[role="radio"], [role="tab"]', name: /^Customizer/ } }],
      },
    ],
  },
];
