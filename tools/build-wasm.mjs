// Build the browser WASM modules and generate JS bindings into packages/wasm/pkg.
//   gc_wasm          core (OpenSCAD, sketch/assembly solvers, BOM, doc ops), loaded at start
//   gc_wasm_drawing  drawings (layout, display list, SVG/DXF/PDF), loaded with the Drawing tab
//   gc_wasm_interference  assembly clash/contact checks (parry), loaded in a worker on first use
//   gc_wasm_cam      CAM toolpaths, simulation and posts, loaded in a worker by the Manufacture tab
//
// Run it as `node tools/build-wasm.mjs` (what `pnpm wasm` does): pnpm is often
// not on the PATH of a non-login shell, node is.
//
// It ends by writing packages/wasm/pkg/build-info.json, the stamp that
// gc-server and graphicad-mcp compare with the checkout at startup so that a
// stale build is refused instead of silently serving an old feature catalogue.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = join(root, "packages/wasm/pkg");
const stampPath = join(pkgDir, "build-info.json");
const cargoBin = join(homedir(), ".cargo", "bin");
// Windows names the variable `Path` and separates entries with `;`: reuse the
// existing key so the child does not get two PATH variables, one of them mangled.
const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
const env = { ...process.env, [pathKey]: `${cargoBin}${delimiter}${process.env[pathKey] ?? ""}` };
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: "inherit", env });
const read = (cmd, args) => execFileSync(cmd, args, { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 }).trim();

// Per-module budgets keep first load within PRD §7.1 (≤ 3 MB gzipped JS+WASM);
// the drawing and interference modules are lazy so they do not count against
// first load (they do count against the lazy total in tools/check-bundle.mjs).
const MODULES = [
  // The kernel module sits against a hard 2 MiB budget: -Oz buys ~33 kB of headroom
  // over -Os (measured 2026-11-20: 2,097,020 -> 2,063,584 B, 1.6%).
  // Raised to 2.02 MiB (2,068 KiB) on train/book-alpha2 (2026-12-01), at the
  // user's decision: the sketch regions rewrite in crates/gc-sketch/src/regions.rs
  // (+832 lines — ends a region a hair off a curve and keeps near-tangent joins
  // from leaving slivers) measured 2,113,331 B, 16,179 B over 2 MiB, and it is
  // the largest correctness fix in the release. The repayment is a simplification
  // pass over the region detector's boundary walk (it re-tests candidate curves
  // it has already accepted) before this budget is raised again.
  { crate: "gc-wasm", file: "gc_wasm", budgetKiB: 2068, opt: "-Oz" },
  { crate: "gc-wasm-drawing", file: "gc_wasm_drawing", budgetKiB: 1536 },
  { crate: "gc-wasm-interference", file: "gc_wasm_interference", budgetKiB: 768 },
  { crate: "gc-wasm-cam", file: "gc_wasm_cam", budgetKiB: 1024 },
];
// Directories inside an input crate that never reach the WASM (cfg(test) code,
// benches, examples, build output); the startup check skips them too.
const EXCLUDE_DIRS = ["tests", "benches", "examples", "target", "node_modules"];
// Below this much headroom the build prints a warning: the next feature will not fit.
const LOW_HEADROOM_BYTES = 16 * 1024;

function requireTool(cmd, hint) {
  try {
    execFileSync(cmd, ["--version"], { env, stdio: "ignore" });
  } catch {
    console.error(`build-wasm: \`${cmd}\` was not found on the PATH (${cargoBin} included). ${hint}`);
    process.exit(1);
  }
}
requireTool("cargo", "Install Rust with rustup.");
requireTool("wasm-bindgen", "Install it with `cargo install wasm-bindgen-cli --version <the wasm-bindgen version in Cargo.lock>`.");

// A build that stops halfway must not leave the previous stamp next to new (or
// partly new) files: without a stamp the startup check refuses the package.
rmSync(stampPath, { force: true });

// cargo metadata honours CARGO_TARGET_DIR and .cargo/config, which a fixed
// `<repo>/target` does not: worktrees sharing one target directory used to
// run wasm-bindgen on whatever stale .wasm was left in their own target/.
const meta = JSON.parse(read("cargo", ["metadata", "--format-version", "1", "--no-deps"]));
const inputs = wasmInputs(meta);

const git = gitState(inputs);
// Sources are read after this instant; a source newer than it may not be in the build.
const builtAt = new Date();

run("cargo", ["build", ...MODULES.flatMap((m) => ["-p", m.crate]), "--target", "wasm32-unknown-unknown", "--profile", "wasm"]);
const wasmOpt = join(root, "node_modules/.bin/wasm-opt");
let failed = false;
const modules = {};
for (const m of MODULES) {
  const wasm = join(meta.target_directory, `wasm32-unknown-unknown/wasm/${m.file}.wasm`);
  run("wasm-bindgen", ["--target", "web", "--out-dir", "packages/wasm/pkg", "--omit-default-module-path", wasm]);
  const out = join(pkgDir, `${m.file}_bg.wasm`);
  if (existsSync(wasmOpt)) {
    try {
      run(wasmOpt, [m.opt ?? "-Os", "--strip-debug", "--strip-producers", "--enable-bulk-memory", "--enable-nontrapping-float-to-int", "--enable-sign-ext", "--enable-mutable-globals", "--enable-reference-types", "--enable-multivalue", "-o", out, out]);
    } catch {
      console.warn("wasm-opt unavailable on this platform; skipping size optimisation");
    }
  }
  const bytes = readFileSync(out);
  const budgetBytes = m.budgetKiB * 1024;
  modules[m.file] = {
    file: `${m.file}_bg.wasm`,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    budgetBytes,
    headroomBytes: budgetBytes - bytes.length,
  };
  if (bytes.length > budgetBytes) failed = true;
}

const stamp = {
  schema: 1,
  commit: git.commit,
  commitDate: git.commitDate,
  dirty: git.dirty,
  builtAt: builtAt.toISOString(),
  inputs,
  excludeDirs: EXCLUDE_DIRS,
  modules,
};
writeFileSync(stampPath, `${JSON.stringify(stamp, null, 2)}\n`);

const n = (v) => v.toLocaleString("en-US");
const budgetText = (b) => (b % (1024 * 1024) === 0 ? `${b / (1024 * 1024)} MiB` : `${b / 1024} KiB`);
console.log("\nWASM build");
for (const m of Object.values(modules)) {
  const over = m.headroomBytes < 0;
  const left = over ? `OVER BUDGET by ${n(-m.headroomBytes)} B` : `headroom ${n(m.headroomBytes)} B`;
  console.log(`  ${m.file.padEnd(30)} ${n(m.bytes).padStart(10)} B of ${budgetText(m.budgetBytes).padEnd(8)} ${left}`);
}
console.log(`  commit ${git.commit ?? "unknown (not a git checkout)"}${git.dirty ? " + uncommitted changes in the WASM sources" : ""}${git.commitDate ? ` (${git.commitDate})` : ""}`);
console.log(`  wrote ${relative(root, stampPath)}`);
const core = modules.gc_wasm;
if (core && core.headroomBytes >= 0 && core.headroomBytes < LOW_HEADROOM_BYTES) {
  console.warn(`\nwarning: gc_wasm_bg.wasm has only ${n(core.headroomBytes)} B left under its ${budgetText(core.budgetBytes)} budget; the next feature in gc-wasm will not fit without trimming something.`);
}
for (const m of Object.values(modules)) if (m.headroomBytes < 0) console.error(`WASM size budget exceeded for ${m.file}`);
if (failed) process.exit(1);

/**
 * The paths whose contents end up in the WASM modules: the workspace crates
 * the four wasm crates depend on (normal and build dependencies, transitively)
 * plus the workspace manifest and lockfile. The startup check only treats a
 * change under these as making the build stale, so a docs or server-only
 * commit does not force a rebuild.
 */
function wasmInputs(meta) {
  const byName = new Map(meta.packages.map((p) => [p.name, p]));
  const seen = new Set();
  const stack = MODULES.map((m) => m.crate);
  while (stack.length) {
    const name = stack.pop();
    if (seen.has(name) || !byName.has(name)) continue;
    seen.add(name);
    for (const d of byName.get(name).dependencies) if (d.path && d.kind !== "dev") stack.push(d.name);
  }
  const rel = (p) => relative(meta.workspace_root, p).split(sep).join("/");
  const dirs = [...seen].map((name) => rel(dirname(byName.get(name).manifest_path)));
  const files = ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "rust-toolchain", ".cargo/config.toml"].filter((f) => existsSync(join(meta.workspace_root, f)));
  return [...files, ...dirs.sort()];
}

/** The commit being built and whether the WASM sources differ from it. */
function gitState(inputs) {
  try {
    const commit = read("git", ["rev-parse", "HEAD"]);
    const commitDate = read("git", ["show", "-s", "--format=%cI", "HEAD"]);
    const dirty = read("git", ["status", "--porcelain", "--untracked-files=normal", "--", ...inputs, ...EXCLUDE_DIRS.map((d) => `:(glob,exclude)**/${d}/**`)]) !== "";
    return { commit, commitDate, dirty };
  } catch {
    return { commit: null, commitDate: null, dirty: false };
  }
}
