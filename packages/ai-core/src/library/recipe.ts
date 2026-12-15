/** Building blocks for recipe sources: the `params` declaration and shared JS helpers. */
import type { ScriptParam } from "./csg";

/** A length parameter declaration. */
export const len = (key: string, label: string, def: string, help?: string): ScriptParam => ({ key, label, type: "length", default: def, ...(help ? { help } : {}) });
/** A count parameter declaration. */
export const cnt = (key: string, label: string, def: string): ScriptParam => ({ key, label, type: "count", default: def });
/** A unitless number parameter declaration. */
export const nbr = (key: string, label: string, def: string): ScriptParam => ({ key, label, type: "number", default: def });

/**
 * A script feature's source: its parameter declarations, the helper snippets
 * it needs, and its `feature(p)` body. Each source is self-contained, because
 * the server runs every script feature in a fresh sandbox.
 */
export function source(params: ScriptParam[], body: string, ...helpers: string[]): string {
  const decl = params.map((p) => `  ${JSON.stringify(p)},`).join("\n");
  return `// Thrivima standard parts library. Edit the variables (or this feature's parameters), not the code.
const params = [
${decl}
];
${helpers.join("\n")}
function feature(p) {
${body.trim().replace(/^/gm, "  ")}
}
`;
}

/** Square of side w with 45° corner chamfers of leg c, centred on the origin. */
export const CHAMFERED_SQUARE = `function chamferedSquare(w, c) {
  const h = w / 2;
  return polygon([[h - c, -h], [h, -h + c], [h, h - c], [h - c, h], [-h + c, h], [-h, h - c], [-h, -h + c], [-h + c, -h]]);
}`;

/** Regular hexagon with across-flats s, centred on the origin, flats parallel to X. */
export const HEXAGON = `function hexagon(s) {
  const r = s / Math.sqrt(3);
  return polygon([0, 1, 2, 3, 4, 5].map((i) => [r * Math.cos((i * Math.PI) / 3), r * Math.sin((i * Math.PI) / 3)]));
}`;

/** A ring (annulus) from radius ri to ro, height h, from z = 0. */
export const RING = `function ring(ri, ro, h) {
  return difference(cylinder({ r: ro, h: h }), translate([0, 0, -1], cylinder({ r: ri, h: h + 2 })));
}`;

/**
 * GT2 (2 mm pitch) toothed outline: the outside circle (pitch diameter less
 * the 0.254 mm pitch-line offset each side) with one groove per tooth. The
 * groove is a simplified GT2 tooth space: 0.75 mm deep, a 0.555 mm radius
 * bottom and straight flanks opening to 1.4 mm at the outside diameter.
 */
export const GT2_OUTLINE = `function gt2Outline(teeth) {
  const R = (teeth * 2) / Math.PI / 2 - 0.254;
  const rg = 0.555, depth = 0.75, w0 = 0.7;
  const cx = R - depth + rg;
  const xo = Math.sqrt(R * R - w0 * w0);
  const phi = Math.asin(w0 / R);
  const step = (2 * Math.PI) / teeth;
  const pts = [];
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    const ca = Math.cos(a), sa = Math.sin(a);
    const put = (x, y) => pts.push([x * ca - y * sa, x * sa + y * ca]);
    put(xo, -w0);
    for (let k = 0; k <= 6; k++) {
      const t = ((270 - k * 30) * Math.PI) / 180;
      put(cx + rg * Math.cos(t), rg * Math.sin(t));
    }
    put(xo, w0);
    for (let k = 1; k <= 2; k++) {
      const t = phi + ((step - 2 * phi) * k) / 3;
      put(R * Math.cos(t), R * Math.sin(t));
    }
  }
  return pts;
}`;
