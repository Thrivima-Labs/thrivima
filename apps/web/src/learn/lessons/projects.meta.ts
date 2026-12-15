/** Listing of the "projects" lessons (projects.ts); index.ts combines the tracks. */
import type { LessonMeta } from "./types";

export const META: LessonMeta[] = [
  { id: "project-1-phone-stand", title: "Project 1: a phone stand", summary: "A 3D-printable phone stand from one side profile: variables, a closed outline, extrude, fillets, then a wider version.", minutes: 15, track: "projects", level: 1, start: "blank", tab: "part_studio", needsServer: true, prerequisites: ["first-part", "variables"], tools: ["sketch", "extrude", "fillet"], stepCount: 6 },
  { id: "project-2-wall-bracket", title: "Project 2: an L-shaped wall bracket", summary: "A shelf bracket: an L profile extruded symmetrically, counterbored screw holes in both legs, sized from a variable.", minutes: 20, track: "projects", level: 2, start: "blank", tab: "part_studio", needsServer: true, prerequisites: ["project-1-phone-stand", "solid-hole"], tools: ["extrude", "hole"], stepCount: 6 },
  { id: "project-3-enclosure", title: "Project 3: an electronics enclosure", summary: "A box for a circuit board: rounded corners, a shell with an open top, mounting holes, and a size that follows the board.", minutes: 20, track: "projects", level: 3, start: "blank", tab: "part_studio", needsServer: true, prerequisites: ["project-1-phone-stand", "solid-shell", "solid-fillet"], tools: ["extrude", "fillet", "shell", "hole"], stepCount: 7 },
];
