// WCAG contrast check for the UI tokens (plan section 2.3, F0b guardrail).
//
// Reads apps/web/src/styles/tokens.css, builds both themes (Graphite from
// :root; Paper from :root[data-theme="light"] layered over it, as the
// cascade does), resolves var() aliases and checks every pair listed in
// apps/web/src/ui/tokens/contrast-pairs.json. Text pairs need 4.5:1; control
// outlines and focus indicators need 3:1 (WCAG 2.2 1.4.3 and 1.4.11).
// Translucent backgrounds are composited over the pair's `over` surface, and
// a pair with `tint` mixes its background into `over` at that strength first
// (the 26 % presence tint behind avatar initials). Advisory pairs are printed
// but never fail the run.
//
//   node tools/check-contrast.mjs [--theme dark|light] [--json]
//
// Exits 1 when a required pair is below its minimum or a token does not
// resolve to a colour. The parsing and WCAG helpers are exported for
// tools/check-feature-palette.mjs; importing this file runs no check.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOKENS = join(root, "apps/web/src/styles/tokens.css");
const PAIRS = join(root, "apps/web/src/ui/tokens/contrast-pairs.json");
const MIN = { text: 4.5, control: 3, focus: 3 };
const DEFAULT_OVER = "--bg-panel";

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? undefined : argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : true;
};
const onlyTheme = flag("theme");
const asJson = flag("json") === true;

// ---------------------------------------------------------------- parsing

/** Top-level rules as { selector, body }; at-rules (the reduced-motion block) come back with their selector and are skipped by the caller. */
function topLevelRules(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  let depth = 0;
  let selectorStart = 0;
  let bodyStart = 0;
  let selector = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") {
      if (depth === 0) {
        selector = text.slice(selectorStart, i).trim();
        bodyStart = i + 1;
      }
      depth++;
    } else if (text[i] === "}") {
      depth--;
      if (depth === 0) {
        rules.push({ selector, body: text.slice(bodyStart, i) });
        selectorStart = i + 1;
      }
    }
  }
  return rules;
}

/** Custom property declarations of one rule body; values may contain commas and parentheses. */
function customProperties(body) {
  const out = {};
  let depth = 0;
  let current = "";
  const add = (decl) => {
    const m = decl.match(/^\s*(--[\w-]+)\s*:\s*([\s\S]*?)\s*$/);
    if (m) out[m[1]] = m[2];
  };
  for (const ch of body) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === ";" && depth === 0) {
      add(current);
      current = "";
    } else current += ch;
  }
  add(current);
  return out;
}

export function themes(css) {
  const rules = topLevelRules(css);
  const collect = (test) => Object.assign({}, ...rules.filter((r) => test(r.selector)).map((r) => customProperties(r.body)));
  const dark = collect((s) => s === ":root");
  const light = { ...dark, ...collect((s) => /^:root\[data-theme=["']?light["']?\]$/.test(s)) };
  // Tinted light themes: :root[data-theme="light"][data-palette="pink"] layered over Paper, as the cascade does.
  const tinted = {};
  for (const r of rules) {
    const m = /^:root\[data-theme=["']?light["']?\]\[data-palette=["']?([\w-]+)["']?\]$/.exec(r.selector);
    if (m) tinted[`light-${m[1]}`] = { ...light, ...(tinted[`light-${m[1]}`] ?? {}), ...customProperties(r.body) };
  }
  return { dark, light, ...tinted };
}

export function resolve(theme, name, seen = []) {
  if (seen.includes(name)) throw new Error(`var() cycle: ${[...seen, name].join(" -> ")}`);
  const raw = theme[name];
  if (raw === undefined) throw new Error(`${name} is not defined in tokens.css`);
  return raw.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (_, ref, fallback) => {
    if (ref in theme) return resolve(theme, ref, [...seen, name]);
    if (fallback !== undefined) return fallback.trim();
    throw new Error(`${name} refers to undefined ${ref}`);
  });
}

/** [r, g, b, a] with channels 0-255 and alpha 0-1, or null. */
export function parseColor(value) {
  const v = value.trim().toLowerCase();
  if (v === "white") return [255, 255, 255, 1];
  if (v === "black") return [0, 0, 0, 1];
  if (v === "transparent") return [0, 0, 0, 0];
  let m = v.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    const [r, g, b, a = 255] = h.match(/../g).map((x) => parseInt(x, 16));
    return [r, g, b, a / 255];
  }
  m = v.match(/^rgba?\(([^()]*)\)$/);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const channel = (p) => (p.endsWith("%") ? (parseFloat(p) * 255) / 100 : parseFloat(p));
    const alpha = parts[3] === undefined ? 1 : parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    const c = [channel(parts[0]), channel(parts[1]), channel(parts[2]), alpha];
    return c.some(Number.isNaN) ? null : c;
  }
  return null;
}

// ---------------------------------------------------------------- WCAG maths

export const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);

export function luminance([r, g, b]) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function ratio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// ---------------------------------------------------------------- check

export const TOKENS_CSS = TOKENS;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

function main() {
const allThemes = themes(readFileSync(TOKENS, "utf8"));
const spec = JSON.parse(readFileSync(PAIRS, "utf8"));
const list = (x) => (Array.isArray(x) ? x : [x]);
const rows = [];
const errors = [];

for (const [themeName, theme] of Object.entries(allThemes)) {
  if (onlyTheme && onlyTheme !== themeName) continue;
  const color = (token) => {
    const value = resolve(theme, token);
    const c = parseColor(value);
    if (!c) throw new Error(`${token} resolves to "${value}", which is not a colour this check can read (use hex or rgba())`);
    return c;
  };
  const surface = (token) => {
    const c = color(token);
    return c[3] >= 1 ? c : over(c, color("--bg-app"));
  };
  const opaque = (token, base, tint) => {
    const c = color(token);
    if (tint != null) return over([c[0], c[1], c[2], c[3] * tint], surface(base));
    if (c[3] >= 1) return c;
    return over(c, surface(base));
  };
  for (const pair of spec.pairs) {
    const min = MIN[pair.kind];
    if (!min) {
      errors.push(`unknown kind "${pair.kind}" for ${JSON.stringify(pair.fg)}`);
      continue;
    }
    for (const fgToken of list(pair.fg)) {
      for (const bgToken of list(pair.bg)) {
        try {
          const bg = opaque(bgToken, pair.over ?? DEFAULT_OVER, pair.tint);
          const fgRaw = color(fgToken);
          const fg = fgRaw[3] >= 1 ? fgRaw : over(fgRaw, bg);
          const r = ratio(fg, bg);
          const ok = r >= min;
          const bgLabel = pair.tint != null ? `${bgToken} at ${Math.round(pair.tint * 100)} % on ${pair.over ?? DEFAULT_OVER}` : bgToken;
          rows.push({ theme: themeName, fg: fgToken, bg: bgLabel, ratio: Math.floor(r * 100) / 100, min, kind: pair.kind, result: ok ? "pass" : pair.advisory ? "advisory" : "FAIL", use: pair.use });
        } catch (e) {
          errors.push(`${themeName}: ${fgToken} on ${bgToken}: ${e.message}`);
        }
      }
    }
  }
}

const failed = rows.filter((r) => r.result === "FAIL");
const advisory = rows.filter((r) => r.result === "advisory");

if (asJson) {
  console.log(JSON.stringify({ ok: !failed.length && !errors.length, rows, errors }, null, 2));
} else {
  const pairText = (r) => `${r.fg} on ${r.bg}`;
  const width = Math.max(...rows.map((r) => pairText(r).length), 4);
  console.log(`${"theme".padEnd(6)} ${"pair".padEnd(width)} ${"ratio".padStart(6)} ${"min".padStart(4)}  ${"result".padEnd(8)} use`);
  for (const r of rows) {
    console.log(`${r.theme.padEnd(6)} ${pairText(r).padEnd(width)} ${r.ratio.toFixed(2).padStart(6)} ${String(r.min).padStart(4)}  ${r.result.padEnd(8)} ${r.use}`);
  }
  for (const e of errors) console.error(`error: ${e}`);
  console.log(`\n${rows.length} pairs checked: ${rows.length - failed.length - advisory.length} pass, ${failed.length} fail, ${advisory.length} advisory below minimum.`);
}

if (failed.length || errors.length) {
  if (!asJson) console.error("check-contrast: FAILED");
  process.exit(1);
}
}
