// Bundle budgets (PRD §7.1, plan §5.1). Run after `vite build` (it needs the
// build's .vite/manifest.json).
//
// "First load" is what a browser fetches before a first screen works, walked
// from Vite's manifest the way the browser walks it:
//   - shell: index.html's entry script, its static imports (the modulepreload
//     links), its CSS, and the font file the first paint uses;
//   - each route: the shell plus the route's lazy chunk with its own static
//     imports and CSS, and the binaries it fetches before it can draw (a
//     document needs the geometry kernel).
// The 3 MiB budget applies to the largest route. Everything no route reaches
// loads on demand (tabs, panels, the Drawing and OpenSCAD kernels, the
// worker, the latin-ext font subsets); it is reported as one total with its
// own guard so it can't balloon unnoticed.
//
//   node tools/check-bundle.mjs [--json] [--verbose] [--dist=<vite outDir>]
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const distArg = process.argv.find((a) => a.startsWith("--dist="))?.slice("--dist=".length);
const dist = distArg ? resolve(distArg) : join(dirname(fileURLToPath(import.meta.url)), "../apps/web/dist");
const MiB = 1024 * 1024;
const FIRST_LOAD_BUDGET = 3 * MiB;
// Lazy total, gzip: 0.97 MiB at the integration-week cut (2026-11-09). The cap
// leaves about 25 % for later work. Raise it on purpose, in review, never just
// to make a build pass.
// Raised to 1.5 MiB in R5 (2026-11-11) on purpose: STEP import, the standard
// parts library, URDF export and the interference checker added on-demand code,
// most of it the 180 KiB gc_wasm_interference module that only loads when a
// user runs a clash check. First load did not grow (1.32 MiB).
// Proposed 1.75 MiB in R6-A (2026-11-11), for review: the Manufacture tab adds
// about 0.30 MiB of on-demand code, 0.27 of it the gc_wasm_cam module (gc-cam:
// i_overlay's polygon engine and serde_json for its requests), loaded only by
// a Manufacture tab. First load did not grow (1.32 MiB).
// Raised to 2.0 MiB at the R7 integration (2026-11-13), for review: R7 added
// eight on-demand features (surfaces, sheet metal, weldments and design
// tables, direct edit, form, analysis and PMI, reference images, chat
// attachments). Each panel is its own small chunk, about 58 KiB gzipped in
// all, the largest 8 KiB; the lazy total reached 1.78 MiB, with the DFM
// checker and multi-file attachments still to come. First load: 1.39 MiB.
// Raised to 2.5 MiB at the 2026-11-17 merge train, at the user's decision: R8's
// thread and hole standards tables live in the lazy drawing WASM (854 KiB,
// 331 KiB gzipped), which took the total to 2.03 MiB; wasm-opt -Oz saved
// nothing. Nothing on first load changed (1.49 MiB of 3.00).
// Raised to 2.75 MiB on feat/learn-advanced (2026-11-24), at the user's
// decision: five advanced Learn tracks (versions, MBD, sculpting, the RD-12
// capstone, advanced assemblies) took the total to 2.54 MiB. Each track is
// its own chunk (the largest 29 KiB gzipped) and a learner loads one at a
// time, so this sum overstates what anyone downloads. First load: 1.63 MiB.
// Raised to 2.76 MiB on train/alpha-39 (2026-11-28), at the user's decision:
// six finished branches land in one release — FEA (+11.1 KiB of chunks),
// generative design (+13.0), surface quality, deform shape studies (+2.0), the
// agent geometry digest (+0.5) and the clarity pass on the three analysis
// dialogs. The queue needed about 4.5 KiB more than 2.75 MiB and none of it is
// waste: each byte belongs to a panel or a tool that loads only when opened,
// and first load stays at 1.73 MiB of 3.00. Trimmed what could be trimmed
// first (481 B of repeated tool prose, a duplicated download helper). The
// repayment is a split of the 61 KiB `toolset` chunk by domain, which should
// buy about 20 KiB — do that before raising this again.
// Raised to 2.77 MiB on train/book-alpha2 (2026-12-01), at the user's decision:
// the book's exercise fixes land in one release — the sketch regions rewrite
// (what ends a region a hair off a curve, and keeps near-tangent joins from
// leaving slivers), the 3D UI focus handbacks and the kernel corrections to
// extrude draft, pattern order and sweep paths. The train measured 675 B over
// 2.76 MiB, which is not worth a code change in either direction; the raise
// covers it with ~10 KiB of slack for the session that is still finishing.
// First load is unchanged at 1.69 MiB of 3.00. The repayment is still the
// `toolset` split by domain (about 20 KiB) and it is still owed: two raises in
// a row have gone by without it — do it before the next one.
//
// 2026-12-02, fix/viewcube-frame: third raise, and the measurement says the
// debt is not this branch's. `origin/main` at 9612d11c measures 2,909,973 B
// and was already 5,417 B over 2.77 MiB before this change; the view-cube
// framing fix measures 2,909,900 B, i.e. 73 B *lighter* than the base. The
// 5,417 B came in with the round-3 merges. 2.78 MiB leaves 5,141 B of slack —
// enough for this fix and nothing else. Until the `toolset` split lands, no
// further feature may spend lazy bytes: the debt now blocks, it does not just
// wait.
//
// 2026-12-14, claude/wonderful-keller-m3qx9c: raised to 2.95 MiB at the user's
// decision, after weighing the costs. The block above held in name only: CI
// stopped at `cargo fmt` from early December, so no one saw this check fail
// while it was overrun. The production line (feat/ai-credits-support at
// dc220329: AI credits, voice, partners) already measured 2.84 MiB; main's 21
// commits since (6f31ce5d: phone chat, Pareto studio, Assistant in Drawing,
// CAM and BOM, the wave fixes) took it to 3,082,052 B. The growth, gzipped:
// DocumentShell +34 KiB of JS and +12 KiB of CSS, gc_wasm +26 KiB, Drawing
// +10, Assembly +9, the engine +8, Generative +7, CAM +5. 2.95 MiB leaves
// 11,247 B of slack. First load is 1.78 MiB of 3.00 (it was 1.73).
//
// 2026-12-15, merge of feat/document-navigator + claude/wonderful-keller-m3qx9c:
// raised from 2.95 to 2.98 MiB for the two user-requested feature releases that
// landed on main in parallel with claude/wonderful-keller-m3qx9c — Capture &
// Annotate Region Studio (2dd0f616), 3D FEA visual decision suite & inline chat
// heatmaps (2dd0f616), and persistent FEA study history + part-named exports +
// server-synced document thumbnails (b7bc496e). Trimmed 7.3 KiB gzipped first
// by replacing `@graphicad/ai-core/src/viewRender` in browser FEA previews with
// a ~100-line Gouraud z-buffer rasteriser. Measured 3,108,795 B (2.96 MiB)
// leaving ~15.6 KiB of slack. First load stays at 1.79 MiB of 3.00.
//
// Owed before the next raise; each is a task, not a hope:
//   1. Split the `toolset` chunk (75 KiB now) by domain, so a tab loads only
//      its own tools: about 20 KiB. Promised at three raises, never done.
//   2. Find why DocumentShell grew 46 KiB in one release. It is on the first
//      load of every document, so it costs every user on every visit; what
//      only one tab or one panel needs should load when that opens.
//   3. gc_wasm is 2,087,325 B against its hard 2 MiB cap (tools/build-wasm.mjs,
//      CLAUDE.md): about 30 KB of room. Plan what moves to an on-demand module
//      before the next kernel feature lands, because that cap cannot be raised.
// 2026-12-20, user-approved raise: 2.98 -> 3.05 MiB for the zero-dependency
// Canvas ideation Studio + Sketch-to-CAD AI workspace (~20.7 KiB gzipped on
// demand) and 6-DOF Mate offsets/rotations/multi-DOF limits (~1 KiB gzipped).
// First load stays unchanged at 1.84 MiB of 3.00 MiB.
const LAZY_BUDGET = 3.05 * MiB;
// The admin console (/admin, src/admin/) is a separate app for Thrivima staff:
// no CAD route reaches it and no user downloads it, yet its 42 KiB counted in
// the lazy total above. Counted on its own from the 2026-11-29 merge train, at
// the user's decision, when the AI usage page pushed the total over. Chunks it
// shares with the app (src/ui and the like) still count in the lazy total.
// Raised from 48 to 56 KiB with the Partners page (6.7 KiB, which took the
// console to 50.8 KiB), at the user's decision: staff open it, customers never do.
// Raised to 72 KiB on 2026-12-14 at the user's decision: the AI providers and
// credits pages on the production line had already taken it to 70 KiB, unseen
// while CI stopped early. It measures 72,172 B, leaving 1,556 B of slack.
const ADMIN_BUDGET = 72 * 1024;
const ADMIN_SRC = /(?:^|\/)(?:src|cloud\/web)\/admin\//;
// Separate apps of a hosted distribution, each on its own paths and sent only
// by a server that turns it on, are counted on their own and not in the lazy
// total: cloud/web/bundle-budgets.json lists them as { name, src, budget }
// (src: a regular expression on the source path; budget: gzipped bytes). Chunks
// only such an app imports are its own too; what it shares with the CAD app
// still counts there. A checkout without the file has none.
const APPS_FILE = join(dirname(fileURLToPath(import.meta.url)), "../cloud/web/bundle-budgets.json");
const APP_BUDGETS = existsSync(APPS_FILE) ? JSON.parse(readFileSync(APPS_FILE, "utf8")).map((a) => ({ ...a, re: new RegExp(a.src) })) : [];
// Interface languages (src/i18n): each language other than English is its own
// pair of chunks (messages/<code>.ts, phrases/<code>.ts), fetched only when a
// user picks it, so a user downloads one language at most. Counted per
// language from 2026-12-15, at the user's decision, instead of in the lazy
// total above: five languages measured about 100 KiB each, 0.5 MiB together,
// which would have spent the app's lazy budget on files no one loads at once.
// Each language must stay within this budget; adding a language costs nothing
// here, growing one does.
// Raised from 128 to 256 KiB on 2026-12-15, at the user's decision, when the
// remaining panels (version control, AI, Drawing, Assembly, CAM, billing…) were
// translated: the largest, ru, measures 229 KiB. A non-English user loads it
// before the first screen: ru takes that first load from 1.79 to ~2.0 MiB of
// the 3.00 MiB first-load budget. English users load none of it.
// Raised from 256 to 320 KiB the same day, at the user's decision, when Malayalam
// was added: its script takes more bytes per character, and it measures 285 KiB
// (ru 255). A Malayalam user's first load is about 2.07 of the 3.00 MiB.
const LANGUAGE_BUDGET = 320 * 1024;
const LANGUAGE_SRC = /^src\/i18n\/(?:messages|phrases)\/([A-Za-z-]+)\.ts$/;
// Learn's lesson and guide text per language (src/i18n/learn/<code>.ts): fetched
// only when Learn or a lesson is open, on top of that language's interface text,
// so it is counted per language too, against its own budget.
const LEARN_BUDGET = 384 * 1024;
const LEARN_SRC = /^src\/i18n\/learn\/([A-Za-z-]+)\.ts$/;
// Physics Simulation tab & MuJoCo 4.1 WASM runtime (src/tabs/sim/, src/ai/agent/sim/,
// @mujoco/mujoco's mujoco.wasm): strictly opt-in and downloaded only when a user opens
// a Simulation tab or asks the AI Assistant to run_physics_sim. Counted against its own
// budget so the ~1.65 MiB gzipped MuJoCo WASM binary is tracked transparently without
// inflating the core lazy budget or touching first load (<= 1.80 MiB of 3.00 MiB).
const SIM_WASM_BUDGET = 2.0 * MiB;
const SIM_SRC = /^src\/(?:tabs|ai\/agent)\/sim\//;
const SIM_ASSET = /^(?:mujoco-[^/]+\.wasm|simWorker-[^/]+\.js)$/;

// Routes after the shell: the lazy chunk(s) by module name and what they fetch at once.
const ROUTES = [
  { name: "dashboard", chunks: [], fetches: [] },
  { name: "local document", chunks: ["LocalDocumentPage"], fetches: [/^gc_wasm_bg-.*\.wasm$/] },
  { name: "server document", chunks: ["ServerDocument"], fetches: [/^gc_wasm_bg-.*\.wasm$/] },
];
// The body text face. Its basic-latin file is on every first paint; any other
// face or subset (JetBrains Mono, latin-ext) is fetched only when text needs it.
const FIRST_PAINT_FONT = "InterVariable";

const opts = new Set(process.argv.slice(2));
const manifestPath = join(dist, ".vite/manifest.json");
if (!existsSync(manifestPath)) fail(`${manifestPath} is missing; run \`pnpm --filter @graphicad/web build\` first`);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const entryKey = Object.keys(manifest).find((k) => manifest[k].isEntry && k.endsWith("index.html"));
if (!entryKey) fail("the manifest has no index.html entry");

const sizes = new Map();
const gz = (file) => {
  if (!sizes.has(file)) sizes.set(file, gzipSync(readFileSync(join(dist, file)), { level: 9 }).length);
  return sizes.get(file);
};

/** A chunk's static closure: its JS, its static imports, and every CSS file they carry. */
function closure(key, into = new Set()) {
  const c = manifest[key];
  if (!c || into.has(c.file)) return into;
  into.add(c.file);
  for (const css of c.css ?? []) into.add(css);
  for (const k of c.imports ?? []) closure(k, into);
  return into;
}

/** Font files the first paint fetches: the body face's file whose unicode-range holds "A". */
function firstPaintFonts(cssFiles) {
  const out = new Set();
  for (const css of cssFiles) {
    const text = readFileSync(join(dist, css), "utf8");
    for (const face of text.match(/@font-face\s*{[^}]*}/g) ?? []) {
      const family = face.match(/font-family:\s*["']?([^"';]+)/)?.[1]?.trim();
      const url = face.match(/url\((?!data:)["']?\/?([^)"']+)["']?\)/)?.[1];
      const range = face.match(/unicode-range:\s*([^;}]+)/)?.[1] ?? "U+0-10FFFF";
      if (family === FIRST_PAINT_FONT && url && coversLatinA(range)) out.add(url);
    }
  }
  return out;
}

function coversLatinA(range) {
  return range.split(",").some((part) => {
    // Minifiers write U+0000-00FF as the wildcard U+??.
    const [a, b = a] = part.trim().replace(/^U\+/i, "").split("-");
    const lo = parseInt(a.replace(/\?/g, "0"), 16);
    const hi = parseInt(b.replace(/\?/g, "F"), 16);
    return lo <= 0x41 && 0x41 <= hi;
  });
}

// A lazy route module is a dynamic entry, or, when another chunk imports it too, a shared chunk of that name.
const chunkKey = (name) => Object.keys(manifest).find((k) => manifest[k].name === name && (manifest[k].isDynamicEntry || k.startsWith("_")));

const shell = closure(entryKey);
for (const f of firstPaintFonts([...shell].filter((f) => f.endsWith(".css")))) shell.add(f);

const allFiles = readdirSync(join(dist, "assets")).sort().map((f) => `assets/${f}`);
const routes = ROUTES.map((r) => {
  const files = new Set(shell);
  for (const name of r.chunks) {
    const key = chunkKey(name);
    if (!key) fail(`route "${r.name}": no chunk named ${name} in the manifest (was the route renamed?)`);
    closure(key, files);
  }
  for (const re of r.fetches) {
    const hit = allFiles.filter((f) => re.test(f.slice("assets/".length)));
    if (!hit.length) fail(`route "${r.name}": no file matches ${re}`);
    for (const f of hit) files.add(f);
  }
  return { name: r.name, files: [...files].sort(), bytes: [...files].reduce((n, f) => n + gz(f), 0) };
});

const reached = new Set(routes.flatMap((r) => r.files));
// Only what is built from the admin console itself: each admin module's own chunk and stylesheet.
const admin = new Set(
  Object.entries(manifest)
    .filter(([k]) => ADMIN_SRC.test(k))
    .flatMap(([, v]) => [v.file, ...(v.css ?? [])])
    .filter((f) => !reached.has(f)),
);
const adminBytes = [...admin].reduce((n, f) => n + gz(f), 0);
const apps = APP_BUDGETS.map((a) => {
  const keys = new Set(Object.keys(manifest).filter((k) => a.re.test(k)));
  for (let grew = keys.size > 0; grew; ) {
    grew = false;
    for (const [k, v] of Object.entries(manifest)) {
      if (keys.has(k) || v.isEntry || v.isDynamicEntry) continue;
      const by = Object.keys(manifest).filter((p) => manifest[p].imports?.includes(k));
      if (by.length && by.every((p) => keys.has(p))) grew = !!keys.add(k);
    }
  }
  const files = new Set([...keys].flatMap((k) => [manifest[k].file, ...(manifest[k].css ?? []), ...(manifest[k].assets ?? [])]).filter((f) => !reached.has(f)));
  return { name: a.name, budget: a.budget, files, bytes: [...files].reduce((n, f) => n + gz(f), 0) };
});
const appFiles = new Set(apps.flatMap((a) => [...a.files]));
// Each language's own chunks; English ships with the app and is already in the first load.
const languages = new Map();
for (const [k, v] of Object.entries(manifest)) {
  const code = k.match(LANGUAGE_SRC)?.[1];
  if (!code || code === "en") continue;
  const files = languages.get(code) ?? new Set();
  for (const f of [v.file, ...(v.css ?? [])]) if (!reached.has(f)) files.add(f);
  languages.set(code, files);
}
const learnByLang = new Map();
for (const [k, v] of Object.entries(manifest)) {
  const code = k.match(LEARN_SRC)?.[1];
  if (!code) continue;
  const files = learnByLang.get(code) ?? new Set();
  for (const f of [v.file, ...(v.css ?? [])]) if (!reached.has(f)) files.add(f);
  learnByLang.set(code, files);
}
const learnRows = [...learnByLang].map(([code, files]) => ({ code, files: [...files], bytes: [...files].reduce((n, f) => n + gz(f), 0) })).sort((a, b) => b.bytes - a.bytes);
const languageRows = [...languages].map(([code, files]) => ({ code, files: [...files], bytes: [...files].reduce((n, f) => n + gz(f), 0) })).sort((a, b) => b.bytes - a.bytes);
const languageFiles = new Set([...languageRows, ...learnRows].flatMap((l) => l.files));
// Opt-in Physics Simulation / MuJoCo 4.1 WASM chunks & assets (never on first load).
const sim = new Set([
  ...Object.entries(manifest)
    .filter(([k]) => SIM_SRC.test(k))
    .flatMap(([, v]) => [v.file, ...(v.css ?? []), ...(v.assets ?? [])])
    .filter((f) => !reached.has(f)),
  ...allFiles.filter((f) => !reached.has(f) && SIM_ASSET.test(f.slice("assets/".length))),
]);
const simBytes = [...sim].reduce((n, f) => n + gz(f), 0);
const lazy = allFiles.filter((f) => !reached.has(f) && !admin.has(f) && !languageFiles.has(f) && !sim.has(f) && !appFiles.has(f));
const lazyBytes = lazy.reduce((n, f) => n + gz(f), 0);
const worst = routes.reduce((a, b) => (b.bytes > a.bytes ? b : a));
const shellBytes = [...shell].reduce((n, f) => n + gz(f), 0);

const kib = (n) => `${(n / 1024).toFixed(0).padStart(6)} KiB`;
const mib = (n) => `${(n / MiB).toFixed(2)} MiB`;
const short = (f) => f.slice("assets/".length);
if (opts.has("--json")) {
  const rows = (files) => files.map((f) => [short(f), gz(f)]);
  console.log(JSON.stringify({ shell: shellBytes, routes: routes.map(({ name, bytes, files }) => ({ name, bytes, files: rows(files) })), lazy: { bytes: lazyBytes, files: rows(lazy) }, sim: { bytes: simBytes, files: rows([...sim]) }, admin: { bytes: adminBytes, files: rows([...admin]) }, apps: apps.map((a) => ({ name: a.name, bytes: a.bytes, budget: a.budget, files: rows([...a.files]) })), languages: languageRows.map((l) => ({ code: l.code, bytes: l.bytes, files: rows(l.files) })), learn: learnRows.map((l) => ({ code: l.code, bytes: l.bytes, files: rows(l.files) })), budget: { firstLoad: FIRST_LOAD_BUDGET, lazy: LAZY_BUDGET, simWasm: SIM_WASM_BUDGET, admin: ADMIN_BUDGET, language: LANGUAGE_BUDGET, learn: LEARN_BUDGET } }, null, 2));
} else {
  const top = opts.has("--verbose") ? Infinity : 8;
  const largest = (files) => files.map((f) => [gz(f), f]).sort((a, b) => b[0] - a[0]).slice(0, top);
  const list = (files) => largest(files).forEach(([n, f]) => console.log(`  ${kib(n)}  ${short(f)}`));
  console.log(`shell (index.html graph + first-paint font): ${mib(shellBytes)} in ${shell.size} files`);
  list([...shell]);
  for (const r of routes.slice(1)) {
    const extra = r.files.filter((f) => !shell.has(f));
    console.log(`${r.name}: shell + ${extra.length} files`);
    list(extra);
  }
  console.log(`lazy (on demand): ${mib(lazyBytes)} in ${lazy.length} files`);
  list(lazy);
  if (simBytes > 0) {
    console.log(`sim / MuJoCo WASM (opt-in, on demand): ${mib(simBytes)} in ${sim.size} files`);
    list([...sim]);
  }
  for (const a of apps.filter((x) => x.bytes > 0)) {
    console.log(`${a.name} (its own pages, on demand): ${kib(a.bytes).trim()} in ${a.files.size} files`);
    list([...a.files]);
  }
  console.log(`languages (one per user, on demand): ${languageRows.map((l) => `${l.code} ${kib(l.bytes).trim()}`).join(" · ") || "none"}`);
  console.log(`Learn text (one per user, when Learn opens): ${learnRows.map((l) => `${l.code} ${kib(l.bytes).trim()}`).join(" · ") || "none"}`);
  console.log("");
  for (const r of routes) console.log(`first load, ${`${r.name}:`.padEnd(17)}${mib(r.bytes)} gzipped`);
  const simSummary = simBytes > 0 ? ` · sim/MuJoCo ${mib(simBytes)} (budget ${mib(SIM_WASM_BUDGET)})` : "";
  const adminSummary = adminBytes > 0 ? ` · admin console ${kib(adminBytes).trim()} (budget ${kib(ADMIN_BUDGET).trim()})` : "";
  const appSummary = apps.filter((a) => a.bytes > 0).map((a) => ` · ${a.name} ${kib(a.bytes).trim()} (budget ${kib(a.budget).trim()})`).join("");
  console.log(`first load: ${mib(worst.bytes)} gzipped (${worst.name}; budget ${mib(FIRST_LOAD_BUDGET)}) · lazy ${mib(lazyBytes)} (budget ${mib(LAZY_BUDGET)})${simSummary}${adminSummary}${appSummary} · largest language ${kib(languageRows[0]?.bytes ?? 0).trim()} (budget ${kib(LANGUAGE_BUDGET).trim()}) · largest Learn text ${kib(learnRows[0]?.bytes ?? 0).trim()} (budget ${kib(LEARN_BUDGET).trim()})`);
}
let over = false;
if (worst.bytes > FIRST_LOAD_BUDGET) {
  console.error(`first-load budget exceeded: ${worst.name} is ${mib(worst.bytes)}`);
  over = true;
}
if (lazyBytes > LAZY_BUDGET) {
  console.error(`lazy budget exceeded: ${mib(lazyBytes)}`);
  over = true;
}
if (simBytes > SIM_WASM_BUDGET) {
  console.error(`sim / MuJoCo WASM budget exceeded: ${mib(simBytes)}`);
  over = true;
}
for (const l of languageRows) {
  if (l.bytes > LANGUAGE_BUDGET) {
    console.error(`language budget exceeded: ${l.code} is ${kib(l.bytes).trim()}`);
    over = true;
  }
}
for (const l of learnRows) {
  if (l.bytes > LEARN_BUDGET) {
    console.error(`Learn text budget exceeded: ${l.code} is ${kib(l.bytes).trim()}`);
    over = true;
  }
}
if (adminBytes > 0 && adminBytes > ADMIN_BUDGET) {
  console.error(`admin console budget exceeded: ${kib(adminBytes).trim()}`);
  over = true;
}
for (const a of apps) {
  if (a.bytes > a.budget) {
    console.error(`${a.name} budget exceeded: ${kib(a.bytes).trim()}`);
    over = true;
  }
}
process.exit(over ? 1 : 0);

function fail(msg) {
  console.error(`check-bundle: ${msg}`);
  process.exit(2);
}
