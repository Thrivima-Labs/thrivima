/**
 * Structure: precision linear shafts and 20-series aluminium extrusions.
 *
 * Sources:
 * - Linear shafts: Misumi PSFJ / ISO 286 h6 shafting, 0.5 mm end chamfers.
 * - 2020 and 2040 extrusions: the 20-series B-type profile with 6 mm slots
 *   (Misumi HFS5, Openbuilds-compatible T-slot): 6.2 mm slot opening, 1.8 mm
 *   lips, Ø4.2 core bore for M5 taps. The corner channels are left solid, so
 *   the computed mass is high: set the mass in the BOM for a weight budget.
 */
import type { ScriptParam } from "../csg";
import { len, cnt, source } from "../recipe";
import { num, type LibraryFamily, type LibraryItem } from "../types";

const SHAFT_PARAMS: ScriptParam[] = [len("d", "Diameter", "8 mm"), len("length", "Length", "300 mm"), len("chamfer", "End chamfer", "0.5 mm")];
const SHAFT_BODY = source(SHAFT_PARAMS, `
const r = p.d / 2, c = p.chamfer, L = p.length;
return revolve({}, polygon([[0, 0], [r - c, 0], [r, c], [r, L - c], [r - c, L], [0, L]]));
`);

export const SHAFT_LENGTHS = [100, 150, 200, 250, 300, 330, 350, 400, 450, 500, 600, 800, 1000];
export function shaftItem(d: number, l: number): LibraryItem {
  return {
    config: `Ø${num(d)} × ${num(l)} mm`,
    choice: { Diameter: `Ø${num(d)}`, Length: `${num(l)} mm` },
    vars: { d: `${d} mm`, length: `${l} mm` },
    designation: `Linear shaft Ø${num(d)} × ${num(l)} mm`,
    description: `Hardened precision shaft Ø${num(d)} h6, ${num(l)} mm long, chamfered ends`,
  };
}
const shaftItems = [6, 8, 10, 12].flatMap((d) => SHAFT_LENGTHS.map((l) => shaftItem(d, l)));
const shaftBase = shaftItems.findIndex((i) => i.config === "Ø8 × 300 mm");

export const SHAFT_FAMILY: LibraryFamily = {
  id: "linear-shaft",
  name: "Linear shaft",
  category: "structure",
  standard: "ISO 286 h6",
  summary: "Precision rods Ø6, Ø8, Ø10 and Ø12 in stock lengths or any length you type.",
  source: "Misumi PSFJ linear shafts (h6 tolerance, 0.5 mm end chamfers).",
  keywords: ["rod", "shaft", "linear", "8mm", "smooth rod", "axle", "guide"],
  frame: "Axis Z on the origin, from z = 0 to the length.",
  material: "Steel",
  pickers: ["Diameter", "Length"],
  variants: [{
    key: "shaft", tabName: "Linear shaft", partName: "Linear shaft",
    variables: { chamfer: "0.5 mm", ...shaftItems[shaftBase].vars },
    items: [shaftItems[shaftBase], ...shaftItems.filter((_, i) => i !== shaftBase)],
    features: [{ kind: "script", key: "body", name: "Shaft", source: SHAFT_BODY, values: { d: "d", length: "length", chamfer: "chamfer" }, operation: "new" }],
  }],
  defaultItem: "shaft/Ø8 × 300 mm",
  params: SHAFT_PARAMS,
};

// ------------------------------------------------------------------ extrusions

const EXTRUSION_PARAMS: ScriptParam[] = [len("length", "Length", "300 mm"), cnt("cells", "20 mm cells", "1")];

/** One B-type slot at the top face (y = 10), centred on x = cx. */
const EXTRUSION_BODY = source(EXTRUSION_PARAMS, `
const W = 20 * p.cells, H = 20;
const slot = (cx) => polygon([[-3.1, 10.1], [-3.1, 8.2], [-5.65, 8.2], [-5.65, 6.4], [-3, 3.75], [3, 3.75], [5.65, 6.4], [5.65, 8.2], [3.1, 8.2], [3.1, 10.1]].map(([x, y]) => [x + cx, y]));
const centres = range(p.cells).map((i) => -W / 2 + 10 + 20 * i);
const slots = [];
for (const cx of centres) {
  slots.push(slot(cx));
  slots.push(mirror([0, 1, 0], slot(cx)));
}
slots.push(translate([centres[centres.length - 1], 0, 0], rotate(-90, slot(0))));
slots.push(translate([centres[0], 0, 0], rotate(90, slot(0))));
const profile = difference(square({ size: [W, H], center: true }), slots);
const bores = centres.map((cx) => translate([cx, 0, -1], cylinder({ d: 4.2, h: p.length + 2 })));
return difference(extrude({ height: p.length }, profile), bores);
`);

export const EXTRUSION_LENGTHS = [100, 150, 200, 250, 300, 350, 400, 450, 500, 600, 750, 1000];
export function extrusionItem(cells: 1 | 2, l: number): LibraryItem {
  const name = cells === 1 ? "2020" : "2040";
  return {
    config: `${num(l)} mm`,
    choice: { Profile: name, Length: `${num(l)} mm` },
    vars: { length: `${l} mm` },
    designation: `${name} aluminium extrusion × ${num(l)} mm`,
    description: `20-series B-type ${name === "2020" ? "20×20" : "20×40"} T-slot extrusion, 6 mm slots, cut to ${num(l)} mm`,
  };
}

export const EXTRUSION_FAMILY: LibraryFamily = {
  id: "extrusion",
  name: "Aluminium extrusion",
  category: "structure",
  standard: "20-series B-type",
  summary: "2020 and 2040 T-slot aluminium extrusion with 6 mm slots, cut to any length.",
  source: "Misumi HFS5 20-series B-type profile (6.2 mm slot opening, Ø4.2 core bore); corner channels simplified to solid.",
  keywords: ["extrusion", "2020", "2040", "t-slot", "v-slot", "aluminium", "aluminum", "frame", "profile", "misumi"],
  frame: "Length along +Z from z = 0, profile centred on the origin; 2040 is 40 mm along X.",
  material: "Aluminium 6061",
  pickers: ["Profile", "Length"],
  variants: ([1, 2] as const).map((cells) => {
    const items = EXTRUSION_LENGTHS.map((l) => extrusionItem(cells, l));
    const base = items.findIndex((i) => i.config === "300 mm");
    const name = cells === 1 ? "2020" : "2040";
    return {
      key: name, tabName: `${name} aluminium extrusion`, partName: `${name} extrusion`,
      variables: { cells: String(cells), ...items[base].vars },
      items: [items[base], ...items.filter((_, i) => i !== base)],
      features: [{ kind: "script" as const, key: "body", name: `${name} profile`, source: EXTRUSION_BODY, values: { length: "length", cells: "cells" }, operation: "new" as const }],
    };
  }),
  defaultItem: "2020/300 mm",
  params: EXTRUSION_PARAMS,
};
