// Feature-class palette check (docs/design/feature-icon-language.md).
//
// The --fc-* tokens in apps/web/src/styles/tokens.css colour tree rows,
// toolbar glyphs, the Assistant's @ list and their type labels. This prints,
// for every theme (Graphite, Paper and the tinted themes):
//   - each token's lowest contrast over the surfaces a row can sit on;
//   - the OKLab distance between every pair of classes, as seen with normal
//     vision and simulated deuteranopia, protanopia and tritanopia
//     (Machado, Oliveira & Fernandes 2009, severity 1).
//
// Contrast itself is enforced by tools/check-contrast.mjs (contrast-pairs.json).
// This exits 1 when additive and subtractive fall under 0.15 in any
// simulation (the one pair a user must never confuse), or when any pair
// falls under 0.05 for deuteranopia or protanopia (about 6 % of men).
// Tritanopia (about 0.01 %) is reported, not enforced.
//
//   node tools/check-feature-palette.mjs [--md]
import { readFileSync } from "node:fs";
import { TOKENS_CSS, over, parseColor, ratio, resolve, themes } from "./check-contrast.mjs";

const CLASSES = ["sketch", "add", "cut", "pattern", "modify", "assembly"];
const SURFACES = ["--bg-app", "--bg-panel", "--bg-raised", "--bg-hover", "--bg-raised-hover", "--bg-selected"];
const MUST = [["add", "cut"]];
const MUST_MIN = 0.15;
const PAIR_MIN = 0.05;
const md = process.argv.includes("--md");

// Linear-RGB matrices for full dichromacy (Machado et al. 2009, table at severity 1.0).
const SIM = {
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const lin = (c) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const clamp = (x) => Math.min(1, Math.max(0, x));
function oklab([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function seen(rgb, vision) {
  const linear = rgb.slice(0, 3).map(lin);
  const m = SIM[vision];
  return oklab(m ? m.map((row) => clamp(row[0] * linear[0] + row[1] * linear[1] + row[2] * linear[2])) : linear);
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const all = themes(readFileSync(TOKENS_CSS, "utf8"));
const problems = [];
const out = [];
const say = (s = "") => out.push(s);

for (const [name, theme] of Object.entries(all)) {
  const color = (t) => parseColor(resolve(theme, t));
  const surface = (t) => {
    const c = color(t);
    return c[3] >= 1 ? c : over(c, over(color("--bg-panel"), color("--bg-app")));
  };
  const fc = Object.fromEntries(CLASSES.map((k) => [k, color(`--fc-${k}`)]));
  say(md ? `\n### ${name}\n\n| class | colour | lowest contrast | on |\n|---|---|---|---|` : `\n== ${name}`);
  for (const k of CLASSES) {
    const rs = SURFACES.map((s) => [ratio(fc[k], surface(s)), s]).sort((a, b) => a[0] - b[0]);
    const hexOf = resolve(theme, `--fc-${k}`);
    say(md ? `| ${k} | \`${hexOf}\` | ${rs[0][0].toFixed(2)}:1 | ${rs[0][1]} |` : `${k.padEnd(9)} ${hexOf.padEnd(8)} lowest ${rs[0][0].toFixed(2)}:1 on ${rs[0][1]}, panel ${ratio(fc[k], surface("--bg-panel")).toFixed(2)}:1`);
  }
  if (md) say(`\n| vision | closest pairs (OKLab distance) | add / cut |\n|---|---|---|`);
  for (const vision of ["normal", "deuteranopia", "protanopia", "tritanopia"]) {
    const pts = Object.fromEntries(CLASSES.map((k) => [k, seen(fc[k], vision)]));
    const pairs = [];
    for (let i = 0; i < CLASSES.length; i++) for (let j = i + 1; j < CLASSES.length; j++) pairs.push([dist(pts[CLASSES[i]], pts[CLASSES[j]]), `${CLASSES[i]}/${CLASSES[j]}`]);
    pairs.sort((a, b) => a[0] - b[0]);
    const addCut = dist(pts.add, pts.cut);
    const close = pairs.slice(0, 3).map(([d, p]) => `${p} ${d.toFixed(3)}`).join(", ");
    say(md ? `| ${vision} | ${close} | ${addCut.toFixed(3)} |` : `${vision.padEnd(13)} closest ${close}; add/cut ${addCut.toFixed(3)}`);
    for (const [a, b] of MUST) {
      const d = dist(pts[a], pts[b]);
      if (d < MUST_MIN) problems.push(`${name} ${vision}: ${a}/${b} ${d.toFixed(3)} < ${MUST_MIN}`);
    }
    if (vision === "deuteranopia" || vision === "protanopia") {
      for (const [d, p] of pairs) if (d < PAIR_MIN) problems.push(`${name} ${vision}: ${p} ${d.toFixed(3)} < ${PAIR_MIN}`);
    }
  }
}

console.log(out.join("\n"));
if (problems.length) {
  for (const p of problems) console.error(`problem: ${p}`);
  console.error("check-feature-palette: FAILED");
  process.exit(1);
}
console.log("\ncheck-feature-palette: ok");
