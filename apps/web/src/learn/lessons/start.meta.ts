/** Listing of the "Start here" lessons (start.ts); index.ts combines the tracks. */
import type { LessonMeta } from "./types";

export const META: LessonMeta[] = [
  { id: "first-part", title: "Your first part", summary: "Sketch a plate, dimension it and extrude it into a solid.", minutes: 6, track: "start", level: 1, start: "blank", tab: "part_studio", needsServer: true, tools: ["sketch", "extrude"], stepCount: 5 },
  { id: "variables", title: "Drive a model with variables", summary: "Create a variable and use it in a feature.", minutes: 4, track: "start", level: 1, start: "blank", tab: "part_studio", needsServer: true, prerequisites: ["first-part"], tools: ["variables", "extrude"], stepCount: 3 },
  { id: "customizer", title: "OpenSCAD with the Customizer", summary: "Change a model with sliders, then add a slider of your own.", minutes: 4, track: "start", level: 1, start: "sample", tab: "scad", tools: ["openscad"], stepCount: 4 },
];
