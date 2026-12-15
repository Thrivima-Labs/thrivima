/** Listing of the "Sketching" lessons (sketch.ts); index.ts combines the tracks. */
import type { LessonMeta } from "./types";

export const META: LessonMeta[] = [
  { id: "sketch-shapes", title: "Lines, rectangles and circles", summary: "Draw with the three tools you will use most, and see how closed shapes become regions.", minutes: 5, track: "sketch", level: 1, start: "blank", tab: "part_studio", tools: ["sketch"], stepCount: 6 },
  { id: "sketch-constraints", title: "Constraints: rules shapes keep", summary: "Horizontal, vertical, coincident and equal: the rules that turn a doodle into a design.", minutes: 6, track: "sketch", level: 1, start: "blank", tab: "part_studio", prerequisites: ["sketch-shapes"], tools: ["sketch"], stepCount: 6 },
  { id: "sketch-dimensions", title: "Dimensions and a fully defined sketch", summary: "Size a rectangle, tie it to the origin, and watch it turn from blue to black.", minutes: 6, track: "sketch", level: 2, start: "blank", tab: "part_studio", prerequisites: ["sketch-constraints"], tools: ["sketch"], stepCount: 5 },
  { id: "sketch-variables", title: "Sketch dimensions from variables", summary: "Size a sketch with named variables, then resize the design by changing one number.", minutes: 5, track: "sketch", level: 2, start: "blank", tab: "part_studio", prerequisites: ["sketch-dimensions", "variables"], tools: ["sketch", "variables"], stepCount: 4 },
  { id: "sketch-construction", title: "Construction lines and symmetry", summary: "Use a centre line that guides the design without becoming part of it.", minutes: 6, track: "sketch", level: 2, start: "blank", tab: "part_studio", prerequisites: ["sketch-constraints"], tools: ["sketch"], stepCount: 4 },
  { id: "sketch-patterns", title: "Offsets and patterns in a sketch", summary: "Make an outline's inner wall with Offset, and a row of holes with a pattern.", minutes: 6, track: "sketch", level: 3, start: "blank", tab: "part_studio", prerequisites: ["sketch-dimensions"], tools: ["sketch"], stepCount: 4 },
];
