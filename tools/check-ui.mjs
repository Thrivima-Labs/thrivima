#!/usr/bin/env node
// UI guardrails for the redesign (plan §4.4 step 13, §2.4, §2.6, §5). Since
// integration week (plan §4.11) it is strict by default: any finding fails.
// Silence a deliberate exception on its line, with the reason (below).
//
//   node tools/check-ui.mjs [--warn] [--base <ref>] [--verbose] [--json] [--only <rule,...>]
//
//   --strict    exit 1 on findings (the default). With --base, only on new ones.
//   --warn      report only, exit 0 (to survey a branch with known debt).
//   --base ref  compare with the merge base of <ref> and HEAD ("no new violations",
//               plan §4.0). Totals per rule are compared, so moving code between
//               files does not count as new.
//   --verbose   list every finding with its line.
//   --json      machine-readable output.
//   --only      run some rules, e.g. --only native-dialog,raw-hex.
//
// Silence one finding with a comment naming the rule, on its line or the line above:
//   {/* check-ui-allow glyph-icon: GD&T symbol, not an icon */}
//   /* check-ui-allow raw-hex: favicon cannot read CSS variables */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB = join(ROOT, "apps/web");

const RULES = {
  "native-dialog": "prompt(), confirm() and alert(): use InlineEdit, a Popover, an Undo toast or ConfirmDialog (plan §2.6)",
  "glyph-icon": "Unicode glyphs used as icons: use a Lucide icon or a CAD glyph (plan §2.4)",
  "raw-hex": "hex colours outside the token files: use a token from tokens.css or viewport-tokens.css (plan §2.3)",
  "hover-menu": "menus or panels opened on hover: open on click, Enter, Space or ↓ (plan §2.3 motion rules)",
  "uppercase-label": "uppercase micro-labels: captions are sentence case at 12/600 (plan §2.3, --text-sm with .ui-caption)",
  "google-fonts": "Google Fonts requests: the app ships its own fonts and must work air-gapped (plan §5.2)",
  "dependency-licence": "browser packages outside MIT, ISC, Apache-2.0, BSD, 0BSD and OFL (plan §5.6)",
};

// Plan §2.3: the only files that may define colours.
const TOKEN_FILES = new Set(["apps/web/src/styles/tokens.css", "apps/web/src/styles/viewport-tokens.css"]);

// Glyphs that are content, not icons, in these places.
const GLYPH_EXEMPT = [
  { glob: "apps/web/src/ui/commands/keys.ts", why: "keyboard symbols (⌘ ⇧ ⌥ ↩ ← →) label keys" },
  { glob: "apps/web/src/ui/components/Kbd.tsx", why: "keyboard symbols label keys" },
  { glob: "apps/web/src/drawing/**", chars: "○◎↗", why: "GD&T characteristic symbols are drawing notation (ISO 1101)" },
  { glob: "apps/web/src/i18n/phrases/**", chars: "×", why: "translated multiplication phrase (× allowable), not a close icon" },
];

const LICENCE_OK = /^(MIT|ISC|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|BSD|0BSD|OFL-1\.1(-RFN|-no-RFN)?)$/i;

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  const lines = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1);
  const head = lines.slice(0, lines.findIndex((l) => !l.startsWith("//")));
  console.log(`${head.map((l) => l.replace(/^\/\/ ?/, "")).join("\n")}\n\nRules:\n${Object.entries(RULES).map(([k, v]) => `  ${k.padEnd(19)}${v}`).join("\n")}`);
  process.exit(0);
}
const only = opts.only ? new Set(String(opts.only).split(",").map((s) => s.trim()).filter(Boolean)) : null;
for (const r of only ?? []) if (!RULES[r]) fail(`unknown rule "${r}"; rules: ${Object.keys(RULES).join(", ")}`);
const enabled = (rule) => !only || only.has(rule);

// ---------------------------------------------------------------- files

function sourceFiles() {
  const out = existsSync(join(WEB, "index.html")) ? ["apps/web/index.html"] : [];
  const walk = (dir) => {
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== "dist") walk(p);
      } else if (isScanned(p)) out.push(p);
    }
  };
  walk("apps/web/src");
  return out.sort();
}

function isScanned(p) {
  if (p === "apps/web/index.html") return true;
  if (!p.startsWith("apps/web/src/")) return false;
  // Tests may stub window.confirm and the like; they never ship.
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || p.endsWith(".d.ts")) return false;
  return /\.(css|[cm]?[jt]sx?)$/.test(p);
}

/** Findings for one file. `text` is passed in so the base revision can be scanned from git. */
function scan(file, text) {
  const ext = extname(file);
  let found = [];
  if (ext === ".css") found = scanCss(file, text);
  else if (ext === ".html") found = scanHtml(file, text);
  else found = scanScript(file, text);
  const allowed = allowances(text);
  return found.filter((f) => enabled(f.rule) && !allowed.get(f.line)?.has(f.rule));
}

/** Line -> rules silenced by `check-ui-allow` comments on that line or the one above. */
function allowances(text) {
  const map = new Map();
  text.split("\n").forEach((line, i) => {
    const m = /check-ui-allow\s+([a-z-]+(?:\s*,\s*[a-z-]+)*)/.exec(line);
    if (!m) return;
    for (const n of [i + 1, i + 2]) {
      const set = map.get(n) ?? new Set();
      for (const r of m[1].split(",")) set.add(r.trim());
      map.set(n, set);
    }
  });
  return map;
}

// ---------------------------------------------------------------- scripts

function scanScript(file, text) {
  const lang = { ".tsx": "tsx", ".ts": "ts", ".jsx": "jsx" }[extname(file)] ?? "js";
  const parsed = vite.parseSync(file, text, { lang });
  if (parsed.errors.length) {
    process.stderr.write(`check-ui: cannot parse ${file} (${parsed.errors[0].message}); skipped\n`);
    return [];
  }
  const pos = positions(text);
  const out = [];
  const add = (rule, offset, detail) => out.push({ rule, file, ...pos(offset), detail });
  const bound = boundNames(parsed.program);

  walk(parsed.program, (node, parent, key) => {
    switch (node.type) {
      case "CallExpression": {
        const name = dialogCallee(node.callee, bound);
        if (name) add("native-dialog", node.start, `${name}()`);
        break;
      }
      case "JSXElement":
      case "JSXFragment": {
        // Text children are read together, with every element or {expression} as a
        // word, so an arrow between two names is text but "✓ {count}" is an icon.
        const pieces = node.children.map((c) => (c.type === "JSXText" ? { text: decodeEntities(c.value), at: c.start } : { text: "X", at: c.start }));
        glyphIcons(file, pieces, (offset, run) => add("glyph-icon", offset, run));
        break;
      }
      case "Literal":
        if (typeof node.value === "string") {
          if (/fonts\.(googleapis|gstatic)\.com/.test(node.value)) add("google-fonts", node.start, node.value);
          if (isNonUiString(parent, key)) break;
          glyphIcons(file, [{ text: node.value, at: node.start + 1 }], (offset, run) => add("glyph-icon", offset, run));
          hexInString(file, node.value, (i, hex) => add("raw-hex", node.start + 1 + i, hex));
        } else if (typeof node.raw === "string" && /^0x[0-9a-f]{6}$/i.test(node.raw) && !TOKEN_FILES.has(file)) {
          add("raw-hex", node.start, node.raw); // three.js colour literals
        }
        break;
      case "TemplateLiteral": {
        const pieces = [];
        node.quasis.forEach((q, i) => {
          if (i) pieces.push({ text: "X", at: q.start });
          pieces.push({ text: q.value.cooked ?? q.value.raw, at: q.start });
        });
        glyphIcons(file, pieces, (offset, run) => add("glyph-icon", offset, run));
        for (const q of node.quasis) {
          const s = q.value.cooked ?? q.value.raw;
          hexInString(file, s, (i, hex) => add("raw-hex", q.start + i, hex), node.quasis.length > 1);
          if (/fonts\.(googleapis|gstatic)\.com/.test(s)) add("google-fonts", q.start, s);
        }
        break;
      }
      case "JSXAttribute": {
        const name = node.name?.name;
        if (/^on(Mouse|Pointer)(Enter|Over)$/.test(name) && opensSomething(node.value)) add("hover-menu", node.start, `${name} opens a menu or panel`);
        break;
      }
      case "Property": {
        // Inline styles: { textTransform: "uppercase" }.
        const key = node.key?.name ?? node.key?.value;
        if (key === "textTransform" && node.value?.type === "Literal" && node.value.value === "uppercase") add("uppercase-label", node.start, "textTransform: uppercase");
        break;
      }
      default:
        break;
    }
  });
  return out;
}

const DIALOGS = new Set(["alert", "confirm", "prompt"]);
const GLOBALS = new Set(["window", "globalThis", "self"]);

/** "confirm" for a native dialog call; null for a local function that happens to share the name. */
function dialogCallee(callee, bound) {
  const c = unwrap(callee);
  if (c.type === "Identifier" && DIALOGS.has(c.name) && !bound.has(c.name)) return c.name;
  if (c.type === "MemberExpression" && !c.computed && unwrap(c.object).type === "Identifier" && GLOBALS.has(unwrap(c.object).name) && DIALOGS.has(c.property.name)) {
    return `${unwrap(c.object).name}.${c.property.name}`;
  }
  return null;
}

const unwrap = (n) => (n.type === "ParenthesizedExpression" || n.type === "ChainExpression" || n.type === "TSNonNullExpression" ? unwrap(n.expression) : n);

/** Every name the file binds, so `const confirm = useConfirm()` is not a native dialog. */
function boundNames(program) {
  const names = new Set();
  const pattern = (p) => {
    if (!p) return;
    if (p.type === "Identifier") names.add(p.name);
    else if (p.type === "ObjectPattern") p.properties.forEach((q) => pattern(q.type === "RestElement" ? q.argument : q.value));
    else if (p.type === "ArrayPattern") p.elements.forEach(pattern);
    else if (p.type === "AssignmentPattern") pattern(p.left);
    else if (p.type === "RestElement") pattern(p.argument);
    else if (p.type === "TSParameterProperty") pattern(p.parameter);
  };
  walk(program, (n) => {
    if (n.type === "VariableDeclarator") pattern(n.id);
    else if (/^(Function|ArrowFunction)/.test(n.type)) {
      if (n.id) pattern(n.id);
      n.params.forEach(pattern);
    } else if (n.type === "ClassDeclaration" && n.id) pattern(n.id);
    else if (/^Import(Default|Namespace)?Specifier$/.test(n.type)) pattern(n.local);
    else if (n.type === "CatchClause") pattern(n.param);
  });
  return names;
}

/** Strings that never reach the screen: module paths, object keys, type literals, class names. */
function isNonUiString(parent, key) {
  if (!parent) return false;
  if (key === "source" && /Import|Export/.test(parent.type)) return true;
  if (parent.type === "Property" && key === "key" && !parent.computed) return true;
  if (parent.type === "TSLiteralType" || parent.type === "TSEnumMember") return true;
  if (parent.type === "JSXAttribute") return /^(className|id|key|href|src|type|name|role|htmlFor|data-.*)$/.test(parent.name?.name ?? "");
  return false;
}

/** onMouseEnter={() => setOpen(true)} and the like; tooltips may open on hover. */
function opensSomething(value) {
  let hit = false;
  if (!value) return false;
  walk(value, (n) => {
    if (n.type !== "CallExpression") return;
    const c = unwrap(n.callee);
    const name = c.type === "Identifier" ? c.name : c.type === "MemberExpression" && !c.computed ? c.property.name : "";
    if (!/open|show|expand|visible|menu|dropdown|popover|flyout/i.test(name) || /tip|hover|highlight|preview|hint/i.test(name)) return;
    const arg = n.arguments[0] ? unwrap(n.arguments[0]) : null;
    if (arg?.type === "Literal" && (arg.value === false || arg.value === null)) return;
    hit = true;
  });
  return hit;
}

// ---------------------------------------------------------------- glyphs

// Arrows, a few technical symbols that read as icons (house, watch, hourglass,
// keyboard, branch, eject, media keys), geometric shapes, misc symbols,
// dingbats, more arrows, emoji, plus × • ⋮ ⋯ ℹ. Drafting symbols (⌀ ⌒ ⌖ ⏤ …)
// are notation, and modifier and editing key symbols (⌘ ⇧ ⌥ ⌃ ↩ ⌫ …) label
// keys, so both stay out.
const GLYPH = /^(?![\u21e7\u21ea\u21a9\u21b5\u21e4\u21e5])[\u2190-\u21ff\u2302\u231a\u231b\u2328\u2387\u23cf\u23e9-\u23fa\u25a0-\u25ff\u2600-\u27bf\u2b00-\u2bff\u00d7\u2022\u2139\u22ee\u22ef\u{1f000}-\u{1faff}]/u;
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * A glyph is an icon when it stands alone or opens or closes the text
 * ("●", "✓ Done", "main 🔒"); between words ("A → B", "10 × 20") it is text.
 * Runs of three or more ("••••••") are masks or decoration.
 */
function glyphIcons(file, pieces, report) {
  const text = pieces.map((p) => p.text).join("");
  if (!/[^\x00-\xff]|\u00d7/.test(text)) return;
  const exempt = GLYPH_EXEMPT.filter((x) => matchGlob(x.glob, file));
  if (exempt.some((x) => !x.chars)) return;
  const skip = new Set(exempt.flatMap((x) => [...x.chars]));
  const clusters = [...segmenter.segment(text)];
  for (let i = 0; i < clusters.length; ) {
    if (!GLYPH.test(clusters[i].segment)) {
      i++;
      continue;
    }
    let j = i;
    while (j < clusters.length && GLYPH.test(clusters[j].segment)) j++;
    const run = clusters.slice(i, j).map((c) => c.segment).join("");
    const before = text.slice(0, clusters[i].index).trim();
    const after = text.slice(clusters[j - 1].index + clusters[j - 1].segment.length).trim();
    if (j - i <= 2 && (!before || !after) && ![...run].some((ch) => skip.has(ch))) report(offsetIn(pieces, clusters[i].index), run);
    i = j;
  }
}

/** Source offset of character `index` of the joined pieces. */
function offsetIn(pieces, index) {
  let seen = 0;
  for (const p of pieces) {
    if (index < seen + p.text.length) return p.at + (index - seen);
    seen += p.text.length;
  }
  return pieces.at(-1)?.at ?? 0;
}

const ENTITIES = { times: "×", bull: "•", larr: "←", rarr: "→", uarr: "↑", darr: "↓", harr: "↔", crarr: "↵", lArr: "⇐", rArr: "⇒", hearts: "♥", spades: "♠", clubs: "♣", diams: "♦", loz: "◊", check: "✓", cross: "✗", star: "☆", starf: "★" };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] !== "#") return ENTITIES[e] ?? all;
    const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
  });
}

// ---------------------------------------------------------------- colours

/**
 * Hex colours inside a JS string. Six and eight digits always count. Three and
 * four count when the string is the colour or reads like CSS ("1px solid #333"),
 * so "Issue #123" in prose does not.
 */
function hexInString(file, s, report, partOfTemplate = false) {
  if (TOKEN_FILES.has(file) || !s.includes("#")) return;
  const css = (!partOfTemplate && /^\s*#[0-9a-f]{3,4}\s*$/i.test(s)) || /\d(px|em|rem|%)|\b(solid|dashed|dotted|inset|rgba?|hsla?|gradient)\b|:\s*#/i.test(s);
  const re = css ? /(^|[\s(,:="'])(#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4}))(?![\w-])/gi : /(^|[\s(,:="'])(#(?:[0-9a-f]{8}|[0-9a-f]{6}))(?![\w-])/gi;
  for (const m of s.matchAll(re)) report(m.index + m[1].length, m[2]);
}

// ---------------------------------------------------------------- CSS

function scanCss(file, text) {
  const pos = positions(text);
  const out = [];
  const add = (rule, offset, detail) => out.push({ rule, file, ...pos(offset), detail });
  const clean = blankComments(text);
  for (const m of clean.matchAll(/fonts\.(googleapis|gstatic)\.com/g)) add("google-fonts", m.index, m[0]);
  parseCss(clean, {
    decl(d) {
      if (TOKEN_FILES.has(file)) return;
      for (const m of blankStrings(d.value).matchAll(/(^|[^\w&-])(#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4}))(?![\w-])/gi)) {
        add("raw-hex", d.valueStart + m.index + m[1].length, `${d.prop}: ${m[2]}`);
      }
    },
    rule(r) {
      const upper = r.decls.find((d) => d.prop === "text-transform" && /^\s*uppercase\b/i.test(d.value));
      if (upper) {
        const size = r.decls.find((d) => d.prop === "font-size")?.value.trim();
        add("uppercase-label", r.start, `${r.selector.trim()} { text-transform: uppercase${size ? `; font-size: ${size}` : ""} }`);
      }
      const shows = r.decls.find((d) => showsElement(d.prop, d.value));
      if (!shows) return;
      for (const sel of splitTopLevel(r.selector, ",")) {
        const target = hoverTarget(sel);
        if (target && !/tip|tooltip/i.test(target)) add("hover-menu", r.start, `${sel.trim()} { ${shows.prop}: ${shows.value.trim()} }`);
      }
    },
  });
  return out;
}

/** The element a `:hover` selector styles when that element is not the hovered one, else null. */
function hoverTarget(selector) {
  const i = selector.indexOf(":hover");
  if (i < 0) return null;
  // Skip the rest of the hovered compound, then see whether a combinator follows.
  const rest = selector.slice(i + 6).replace(/^(?:[^\s>+~(]|\([^)]*\))*/, "");
  if (!/^\s*[>+~]?\s*\S/.test(rest)) return null;
  return rest.trim().split(/\s*[\s>+~]\s*/).at(-1) ?? null;
}

function showsElement(prop, value) {
  const v = value.trim().toLowerCase();
  if (prop === "display") return !v.startsWith("none");
  if (prop === "visibility") return v.startsWith("visible");
  if (prop === "opacity") return Number.parseFloat(v) > 0;
  if (prop === "pointer-events") return v === "auto" || v === "all";
  return false;
}

/**
 * Just enough CSS structure for these rules: rule selectors (nesting resolved
 * with `&`) and declarations with offsets. Comments must already be blanked.
 */
function parseCss(text, on) {
  const stack = [];
  let start = 0;
  let paren = 0;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    if (paren || (ch !== "{" && ch !== ";" && ch !== "}")) continue;
    const chunk = text.slice(start, i);
    const at = start + (chunk.length - chunk.trimStart().length);
    start = i + 1;
    if (ch === "{") {
      const prelude = chunk.trim();
      const parent = [...stack].reverse().find((r) => r.selector !== null);
      const selector = prelude.startsWith("@") ? null : nestSelector(parent?.selector ?? null, prelude);
      stack.push({ selector, start: at, decls: [] });
      continue;
    }
    const colon = chunk.indexOf(":");
    const prop = colon > 0 ? chunk.slice(0, colon).trim().toLowerCase() : "";
    if (/^(--[\w-]+|-?[a-z][a-z-]*)$/.test(prop) && stack.length) {
      const d = { prop, value: chunk.slice(colon + 1), valueStart: start - 1 - chunk.length + colon + 1 };
      stack.at(-1).decls.push(d);
      on.decl(d);
    }
    if (ch === "}") {
      const r = stack.pop();
      if (r?.selector) on.rule(r);
    }
  }
}

function nestSelector(parent, prelude) {
  if (!parent) return prelude;
  const parents = splitTopLevel(parent, ",");
  return splitTopLevel(prelude, ",")
    .flatMap((child) => parents.map((p) => (child.includes("&") ? child.replaceAll("&", p.trim()) : `${p.trim()} ${child.trim()}`)))
    .join(", ");
}

function splitTopLevel(s, sep) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.filter((x) => x.trim());
}

const blankComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
const blankStrings = (s) => s.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, (c) => " ".repeat(c.length));

// ---------------------------------------------------------------- HTML

function scanHtml(file, text) {
  const pos = positions(text);
  const out = [];
  const clean = text.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "));
  for (const m of clean.matchAll(/fonts\.(googleapis|gstatic)\.com/g)) out.push({ rule: "google-fonts", file, ...pos(m.index), detail: m[0] });
  for (const m of clean.matchAll(/<style[^>]*>([\s\S]*?)<\/style>|\sstyle="([^"]*)"/gi)) {
    const css = m[1] ?? m[2];
    const at = m.index + m[0].indexOf(css);
    for (const h of css.matchAll(/(^|[^\w&-])(#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4}))(?![\w-])/gi)) {
      out.push({ rule: "raw-hex", file, ...pos(at + h.index + h[1].length), detail: h[2] });
    }
  }
  return out;
}

// ---------------------------------------------------------------- dependencies

/**
 * Licences of the packages that end up in the production bundle. Building is
 * what tells browser code from Node-only code: the install tree also holds
 * sharp and its LGPL libvips (manifold-3d -> @gltf-transform/functions ->
 * ndarray-pixels -> sharp), which only ndarray-pixels' Node export imports.
 */
async function checkDependencies() {
  let ids;
  let source = "production bundle";
  let note = null;
  try {
    ids = await bundledModuleIds();
  } catch (e) {
    source = "install tree";
    const why = String(e?.errors?.[0]?.message ?? e?.message ?? e).replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim();
    note = `bundle build failed (${clip(why)}); checked every runtime dependency instead, which includes Node-only packages`;
    ids = installTreeDirs();
  }
  const packages = new Map();
  for (const id of ids) {
    const p = packageOf(id);
    if (!p || packages.has(p.dir)) continue;
    const pj = JSON.parse(readFileSync(join(p.dir, "package.json"), "utf8"));
    packages.set(p.dir, { name: pj.name ?? p.name, version: pj.version ?? "?", licence: licenceOf(pj) });
  }
  const list = [...packages.values()].sort((a, b) => a.name.localeCompare(b.name));
  const findings = list
    .filter((p) => !licenceAllowed(p.licence))
    .map((p) => ({ rule: "dependency-licence", file: `${p.name}@${p.version}`, line: 0, col: 0, detail: p.licence || "no licence field" }));
  return { source, note, packages: list, findings };
}

async function bundledModuleIds() {
  const ids = new Set();
  const collect = {
    name: "check-ui:collect-modules",
    generateBundle(_options, bundle) {
      for (const out of Object.values(bundle)) {
        if (out.type === "chunk") for (const id of out.moduleIds ?? Object.keys(out.modules ?? {})) ids.add(id);
        else for (const n of out.originalFileNames ?? []) ids.add(isAbsolute(n) ? n : join(WEB, n));
      }
    },
  };
  const outDir = mkdtempSync(join(tmpdir(), "check-ui-"));
  try {
    await vite.build({
      root: WEB,
      configFile: join(WEB, "vite.config.ts"),
      mode: "production",
      logLevel: "silent",
      plugins: [collect],
      // The geometry worker (manifold-3d) is bundled separately.
      worker: { plugins: () => [collect] },
      build: { write: false, outDir, emptyOutDir: false, minify: false, reportCompressedSize: false, copyPublicDir: false },
    });
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
  return ids;
}

/** Fallback: package.json files of every runtime dependency, transitively. */
function installTreeDirs() {
  const seen = new Set();
  const visit = (dir) => {
    const pj = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    for (const name of Object.keys({ ...pj.dependencies, ...pj.optionalDependencies })) {
      const found = findPackage(dir, name);
      if (found && !seen.has(found)) {
        seen.add(found);
        visit(found);
      }
    }
  };
  visit(WEB);
  return [...seen].map((d) => join(d, "package.json"));
}

function findPackage(from, name) {
  for (let d = from; ; d = dirname(d)) {
    const p = join(d, "node_modules", name);
    if (existsSync(join(p, "package.json"))) return realpathSync(p);
    if (dirname(d) === d) return null;
  }
}

function packageOf(id) {
  const clean = id.replace(/^\0/, "").replace(/\?.*$/, "");
  const i = clean.lastIndexOf("/node_modules/");
  if (i < 0) return null; // first-party: apps/web, packages/geometry, packages/wasm
  const parts = clean.slice(i + 14).split("/");
  const name = parts[0].startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
  const dir = clean.slice(0, i + 14) + name;
  return existsSync(join(dir, "package.json")) ? { name, dir } : null;
}

function licenceOf(pj) {
  if (typeof pj.license === "string") return pj.license;
  if (pj.license?.type) return pj.license.type;
  if (Array.isArray(pj.licenses)) return pj.licenses.map((l) => l.type ?? l).join(" OR ");
  return "";
}

/** SPDX expressions: OR needs one allowed side, AND needs both, parentheses group. */
function licenceAllowed(expr) {
  const tokens = expr.match(/\(|\)|[^\s()]+/g) ?? [];
  let i = 0;
  const or = () => {
    let ok = and();
    while (/^or$/i.test(tokens[i] ?? "")) {
      i++;
      ok = and() || ok;
    }
    return ok;
  };
  const and = () => {
    let ok = atom();
    while (/^and$/i.test(tokens[i] ?? "")) {
      i++;
      ok = atom() && ok;
    }
    return ok;
  };
  const atom = () => {
    if (tokens[i] === "(") {
      i++;
      const ok = or();
      i++; // ")"
      return ok;
    }
    const id = (tokens[i++] ?? "").replace(/\+$/, "");
    if (/^with$/i.test(tokens[i] ?? "")) i += 2; // exceptions only add permissions
    return LICENCE_OK.test(id);
  };
  return tokens.length > 0 && or() && i >= tokens.length;
}

// ---------------------------------------------------------------- base comparison

async function compareWithBase(ref, current) {
  let mergeBase;
  try {
    mergeBase = git(["merge-base", ref, "HEAD"]).trim();
  } catch {
    fail(`no merge base between "${ref}" and HEAD`);
  }
  const paths = git(["ls-tree", "-r", "--name-only", mergeBase, "--", "apps/web/src", "apps/web/index.html"]).split("\n").filter((p) => p && isScanned(p));
  const contents = catFiles(mergeBase, paths);
  const before = paths.flatMap((p) => (contents.has(p) ? scan(p, contents.get(p)) : []));
  // The base tree is not built; a licence finding is new when its package@version is not in the base lockfile.
  const licences = current.filter((x) => x.rule === "dependency-licence");
  const lockfile = licences.length ? (gitShow(mergeBase, "pnpm-lock.yaml") ?? "") : "";
  for (const f of licences) {
    const at = f.file.lastIndexOf("@");
    const key = `${f.file.slice(0, at)}@${f.file.slice(at + 1)}`;
    if (lockfile.includes(`\n  ${key}`) || lockfile.includes(`\n  '${key}`)) before.push(f);
  }
  const rules = {};
  let newTotal = 0;
  for (const rule of Object.keys(RULES).filter(enabled)) {
    const now = countBy(current.filter((f) => f.rule === rule));
    const was = countBy(before.filter((f) => f.rule === rule));
    const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0);
    const added = Math.max(0, sum(now) - sum(was));
    // Which files hold more than before; a moved file shows up here although its findings are not new.
    const grew = [...now].filter(([file, n]) => n > (was.get(file) ?? 0)).map(([file, n]) => `${file} (${was.get(file) ?? 0} -> ${n})`);
    rules[rule] = { was: sum(was), now: sum(now), new: added, grew };
    newTotal += added;
  }
  return { ref, mergeBase, rules, newTotal };
}

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function gitShow(rev, path) {
  try {
    return git(["show", `${rev}:${path}`]);
  } catch {
    return null;
  }
}

/** Reads many blobs in one `git cat-file --batch` call. */
function catFiles(rev, paths) {
  const out = new Map();
  if (!paths.length) return out;
  const buf = execFileSync("git", ["cat-file", "--batch"], { cwd: ROOT, input: paths.map((p) => `${rev}:${p}`).join("\n") + "\n", maxBuffer: 256 * 1024 * 1024 });
  let at = 0;
  for (const p of paths) {
    const nl = buf.indexOf(10, at);
    const header = buf.subarray(at, nl).toString("utf8");
    at = nl + 1;
    const m = /^\S+ blob (\d+)$/.exec(header);
    if (!m) continue; // "missing"
    const size = Number(m[1]);
    out.set(p, buf.subarray(at, at + size).toString("utf8"));
    at += size + 1;
  }
  return out;
}

// ---------------------------------------------------------------- output

function report(all, cmp, deps) {
  if (opts.json) {
    const rules = {};
    for (const rule of Object.keys(RULES).filter(enabled)) {
      const list = all.filter((f) => f.rule === rule);
      rules[rule] = { total: list.length, files: Object.fromEntries(countBy(list)), ...(cmp ? { new: cmp.rules[rule].new } : {}) };
    }
    console.log(JSON.stringify({
      mode: opts.strict ? "strict" : "warn",
      base: cmp ? { ref: cmp.ref, mergeBase: cmp.mergeBase, newTotal: cmp.newTotal } : null,
      rules,
      dependencies: deps ? { source: deps.source, note: deps.note, packages: deps.packages } : null,
      findings: all,
    }, null, 2));
    return;
  }
  const scanned = `${files.length} files${deps ? ` and ${deps.packages.length} packages in the ${deps.source}` : ""}`;
  console.log(`check-ui (${opts.strict ? "strict" : "warn"} mode): ${scanned}${cmp ? `, compared with ${cmp.ref} at ${cmp.mergeBase.slice(0, 9)}` : ""}\n`);
  for (const rule of Object.keys(RULES).filter(enabled)) {
    const list = all.filter((f) => f.rule === rule);
    const change = cmp ? `  (${cmp.rules[rule].was} at base, ${cmp.rules[rule].new ? `+${cmp.rules[rule].new} new` : "none new"})` : "";
    console.log(`${rule.padEnd(19)}${String(list.length).padStart(4)}  ${RULES[rule]}${change}`);
    for (const [file, n] of [...countBy(list)].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      console.log(`${String(n).padStart(23)}  ${file}${rule === "dependency-licence" ? `  ${list.find((f) => f.file === file).detail}` : ""}`);
      if (opts.verbose && rule !== "dependency-licence") {
        for (const f of list.filter((x) => x.file === file)) console.log(`${"".padStart(25)}${f.line}:${f.col}  ${clip(f.detail)}`);
      }
    }
    if (cmp?.rules[rule].new) console.log(`${"".padStart(25)}more than at base: ${cmp.rules[rule].grew.join(", ")}`);
  }
  if (deps && opts.verbose) {
    console.log(`\npackages in the ${deps.source}:`);
    for (const p of deps.packages) console.log(`  ${`${p.name}@${p.version}`.padEnd(44)} ${p.licence || "no licence field"}`);
  }
  if (deps?.note) console.log(`\nnote: ${deps.note}`);
  const fileCount = new Set(all.map((f) => f.file)).size;
  console.log(`\n${all.length} finding${all.length === 1 ? "" : "s"} in ${fileCount} file${fileCount === 1 ? "" : "s"}.`);
  if (cmp) console.log(cmp.newTotal ? `${cmp.newTotal} new since ${cmp.ref}.` : `Nothing new since ${cmp.ref}.`);
  if (!opts.strict) console.log("Warnings only (--warn): without it, any finding fails.");
}

// ---------------------------------------------------------------- utilities

function walk(node, visit, parent = null, key = null) {
  if (!node || typeof node.type !== "string") return;
  visit(node, parent, key);
  for (const k in node) {
    if (k === "type" || k === "start" || k === "end") continue;
    const v = node[k];
    if (Array.isArray(v)) {
      for (const c of v) if (c && typeof c === "object") walk(c, visit, node, k);
    } else if (v && typeof v === "object") walk(v, visit, node, k);
  }
}

function positions(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - starts[lo] + 1 };
  };
}

function matchGlob(glob, path) {
  const re = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?|\*/g, (m) => (m === "*" ? "[^/]*" : "(?:.*/)?"));
  return new RegExp(`^${re.replace(/\(\?:\.\*\/\)\?$/, ".*")}$`).test(path);
}

function countBy(list) {
  const m = new Map();
  for (const f of list) m.set(f.file, (m.get(f.file) ?? 0) + 1);
  return m;
}

const clip = (s) => {
  const one = String(s).replace(/\s+/g, " ").trim();
  return one.length > 100 ? `${one.slice(0, 97)}...` : one;
};

async function loadVite() {
  try {
    const require = createRequire(join(WEB, "package.json"));
    return await import(pathToFileURL(require.resolve("vite")).href);
  } catch (e) {
    fail(`cannot load vite from apps/web (run pnpm install): ${e.message}`);
  }
}

function parseArgs(argv) {
  const o = { strict: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "-v" || a === "--verbose") o.verbose = true;
    else if (a === "--strict" || a === "--json") o[a.slice(2)] = true;
    else if (a === "--warn") o.strict = false;
    else if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split(/=(.*)/s);
      o[k] = v ?? argv[++i];
      if (o[k] === undefined) fail(`--${k} needs a value`);
    } else fail(`unexpected argument "${a}"`);
  }
  return o;
}

function fail(msg) {
  console.error(`check-ui: ${msg}`);
  process.exit(2);
}

// ---------------------------------------------------------------- main

// Last, so every module-level constant above is initialised before use.
const vite = await loadVite();
const files = sourceFiles();
const findings = files.flatMap((f) => scan(f, readFileSync(join(ROOT, f), "utf8"))).sort((a, b) => a.line - b.line || a.col - b.col);
const bundle = enabled("dependency-licence") ? await checkDependencies() : null;
if (bundle) findings.push(...bundle.findings);

let base = null;
if (opts.base) base = await compareWithBase(String(opts.base), findings);

report(findings, base, bundle);
const failing = opts.strict && (base ? base.newTotal > 0 : findings.length > 0);
process.exit(failing ? 1 : 0);
