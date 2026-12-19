/** Guides (their text is in public/learn/guides/<id>.md, fetched when read) for the "assemblies" track; guides/index.ts combines them. */
import type { Guide } from "../content";

const SRC = {
  pairs: { title: "Wikipedia: Kinematic pair (lower pairs and their freedoms)", url: "https://en.wikipedia.org/wiki/Kinematic_pair" },
  dof: { title: "Wikipedia: Degrees of freedom (mechanics)", url: "https://en.wikipedia.org/wiki/Degrees_of_freedom_(mechanics)" },
  gearTrain: { title: "Wikipedia: Gear train", url: "https://en.wikipedia.org/wiki/Gear_train" },
  rack: { title: "Wikipedia: Rack and pinion", url: "https://en.wikipedia.org/wiki/Rack_and_pinion" },
  lead: { title: "Wikipedia: Leadscrew", url: "https://en.wikipedia.org/wiki/Leadscrew" },
};

export const GUIDES: Guide[] = [
  {
    id: "asm-top-down-bottom-up",
    title: "Top-down or bottom-up: how to build an assembly",
    minutes: 6,
    tags: ["assembly", "top-down", "bottom-up", "layout", "skeleton", "design in context", "workflow"],
    track: "assemblies",
    sources: [SRC.dof],
  },
  {
    id: "asm-scaffold-components",
    title: "Scaffold Components: one source of truth for top-down design",
    minutes: 6,
    tags: ["assembly", "top-down", "scaffold", "skeleton", "master model", "layout", "derived", "remove parts", "relationships", "variables", "data flow"],
    track: "assemblies",
  },
  {
    id: "asm-mate-connectors",
    title: "Connectors and what to reference",
    minutes: 7,
    tags: ["assembly", "connector", "reference", "offset", "flip", "edge", "axis", "robust"],
    track: "assemblies",
  },
  {
    id: "asm-mate-types",
    title: "Every mate type and the freedom it leaves",
    minutes: 8,
    tags: ["assembly", "mate", "degrees of freedom", "dof", "revolute", "slider", "cylindrical", "planar", "ball", "pin slot", "fix", "limits"],
    track: "assemblies",
    sources: [SRC.pairs, SRC.dof],
  },
  {
    id: "asm-relations-mechanisms",
    title: "Relations and mechanisms: gears, racks and screws",
    minutes: 7,
    tags: ["assembly", "relation", "gear", "rack and pinion", "screw", "lead", "ratio", "drive", "mechanism", "belt"],
    track: "assemblies",
    sources: [SRC.gearTrain, SRC.rack, SRC.lead],
  },
  {
    id: "asm-design-in-context",
    title: "Design in context, its risks, and how Thrivima keeps it explicit",
    minutes: 8,
    tags: ["assembly", "design in context", "edit in context", "new part in context", "update context", "references", "top-down"],
    track: "assemblies",
  },
  {
    id: "asm-subassemblies-variants",
    title: "Sub-assemblies, rigid groups, iterations and variants",
    minutes: 7,
    tags: ["assembly", "sub-assembly", "rigid group", "link", "iteration", "variant", "configuration", "another document", "version"],
    track: "assemblies",
  },
];
