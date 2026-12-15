/**
 * Help for the tabs' own tools (S4, plan M3 task 9). Loaded with Learn and
 * the Help panel only, never with the first screen.
 */
/**
 * Help for the tabs' own tools, which the feature catalogue doesn't list:
 * the pages behind "How this tool works" in the OpenSCAD, Assembly, Drawing
 * and BOM tabs (`tool:openscad`, `tool:mate`, `tool:drawing-views`…).
 */
export interface TabTopic {
  title: string;
  /** The tab kind, for its glyph. */
  element: "scad" | "assembly" | "drawing" | "bom" | "cam";
  kicker: string;
  summary: string;
  steps: string[];
  tips: string[];
}

export const TAB_TOPICS: Record<string, TabTopic> = {
  cam: {
    title: "Manufacture",
    element: "cam",
    kicker: "Manufacture tab",
    summary: "CNC toolpaths for a part: setups, 2D and 3D operations, simulation, G-code and a setup sheet. Toolpaths follow the model when it changes.",
    steps: [
      "Click **New setup** and choose the part (a Component part on a server, or an OpenSCAD tab), its material, where X0 Y0 Z0 is and the stock it is cut from.",
      "Add operations from the toolbar: Facing, 2D adaptive clearing, 2D pocket, 2D contour, Drill, 2D chamfer, 3D parallel and 3D waterline. Each previews its toolpath as you edit it.",
      "Pick what to machine in the viewport (a pocket floor or wall) or from the field's list (holes by size, the outer profile).",
      "Click **Simulate** to remove stock along the toolpaths; it stops at collisions and gouges, and Compare with part says how close the result is.",
      "Click **Post process** to write G-code for GRBL, LinuxCNC, Fanuc or Haas, and **Setup sheet** for the machinist.",
    ],
    tips: [
      "Feeds and speeds come from the material and the tool's chip load; Calculate in an operation recomputes them.",
      "Drag operations in the browser to reorder them, or press Alt+↑ and Alt+↓; S suppresses one.",
      "When the part changes, the operations regenerate; those whose toolpath moved show Changed until you accept them.",
      "2D adaptive clearing keeps the tool's engagement constant, so you can cut deep with a light stepover.",
    ],
  },
  openscad: {
    title: "OpenSCAD file",
    element: "scad",
    kicker: "OpenSCAD tab",
    summary: "A model written as OpenSCAD code, rebuilt as you type, with sliders for its parameters.",
    steps: [
      "Write or paste OpenSCAD code in **Code**. The model rebuilds a moment after you stop typing.",
      "Click an object in the list, or a part of the model, to see the code that made it.",
      "Open **Customizer** to change annotated variables with sliders and fields, without touching the code.",
      "Export STL, 3MF or the .scad source from **Export** in the header.",
    ],
    tips: [
      "Annotate a variable to give it a slider: `width = 60; // [30:2:120]`.",
      "Group parameters with a comment like `/* [Size] */` above them.",
      "Errors show in the console under the model and on the line in the code.",
      "New to it? Follow the lesson [OpenSCAD with the Customizer](lesson:customizer).",
    ],
  },
  assembly: {
    title: "Assembly",
    element: "assembly",
    kicker: "Assembly tab",
    summary: "Place parts from your Components and connect them with mates so they move like the real thing.",
    steps: [
      "Click **Insert** and pick parts from the document's Components.",
      "Add mates between instances: fastened, revolute, slider, cylindrical and more. See [Mates](tool:mate).",
      "Drag a part to see how it moves within its mates.",
      "Explode the assembly or animate a mate for presentations.",
    ],
    tips: ["Fix one instance first, so the rest have something to mate to.", "Relations (gear, rack and pinion, screw) tie the motion of two mates together."],
  },
  mate: {
    title: "Mates",
    element: "assembly",
    kicker: "Assembly tab",
    summary: "A mate joins two instances and says how they may still move.",
    steps: ["Click **Mate** and choose its type.", "Pick a face, edge or connector on each instance.", "Set offsets or limits if the type has them, then press Done."],
    tips: ["Fastened removes all motion; revolute leaves one rotation; slider one translation.", "A mate that can't be met turns red and says why in the list."],
  },
  drawing: {
    title: "Drawings",
    element: "drawing",
    kicker: "Drawing tab",
    summary: "Engineering drawings of your parts: views, dimensions, notes and a title block, exported to PDF, SVG or DXF.",
    steps: [
      "Click **Create drawing** and pick a sheet size and the part to draw.",
      "Place standard views (front, top, right, isometric) and sections.",
      "Add dimensions, or run **Auto-dimension** on a view.",
      "Add datums, GD&T frames and notes, then export from **Export** in the header.",
    ],
    tips: ["Views update when the part changes; dimensions keep their place.", "The wheel zooms at the cursor and a drag on the desk pans."],
  },
  bom: {
    title: "Bill of materials",
    element: "bom",
    kicker: "BOM tab",
    summary: "The parts list of an assembly, with quantities, materials and your own columns.",
    steps: ["Pick the assembly the list is for.", "Choose a structured (indented) or flattened view.", "Add columns, including formula columns, and export CSV from **Export**."],
    tips: ["Part properties set in a Component (name, number, material) show up here."],
  },
};

/** The tab topic for `id`, including the Drawing tab's tools (`drawing-views`, `drawing-datum`…). */
export function tabTopicFor(id: string): TabTopic | undefined {
  return TAB_TOPICS[id] ?? (id.startsWith("drawing-") ? TAB_TOPICS.drawing : id.startsWith("cam-") ? TAB_TOPICS.cam : undefined);
}
