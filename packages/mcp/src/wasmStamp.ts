/**
 * Refuse a stale gc-wasm build instead of loading it.
 *
 * packages/wasm/pkg is not committed, so a checkout can hold bindings built
 * from an older commit (a new worktree with a copied pkg, a `git pull`
 * without a rebuild). Loading them works, it just serves an old feature
 * catalogue with no error anywhere. tools/build-wasm.mjs writes
 * `build-info.json` next to the .wasm; this compares it with the checkout.
 *
 * The check is cheap on purpose: one small JSON file, HEAD read from .git
 * without running git, and a stat walk of the WASM source crates. A git
 * subprocess runs only when HEAD has moved since the build, to tell a
 * docs-only commit (fine) from one that touched the WASM sources (stale).
 * gc-server has the same check in Rust (services/gc-server/src/wasm_stamp.rs).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

/** packages/wasm/pkg/build-info.json, as written by tools/build-wasm.mjs. */
export interface BuildInfo {
  schema: number;
  /** HEAD when the build ran; null when it was not built in a git checkout. */
  commit: string | null;
  commitDate: string | null;
  /** The WASM sources (`inputs`) had uncommitted changes. */
  dirty: boolean;
  /** When `cargo build` started: sources modified after it may not be in the build. */
  builtAt: string;
  /** Repository-relative files and crate directories that make up the WASM. */
  inputs: string[];
  /** Directory names under the inputs that never reach the WASM (tests, benches…). */
  excludeDirs?: string[];
  modules: Record<string, { file: string; bytes: number; sha256: string; budgetBytes: number; headroomBytes: number }>;
}

export type WasmStatus = "fresh" | "unknown" | "stale" | "missing";

export interface Verdict {
  status: WasmStatus;
  /** The commit the build came from, if known. */
  built: string | null;
  dirty: boolean;
  /** The checkout's HEAD, or null when there is no checkout to compare with (a published package). */
  head: string | null;
  /** The repository root, when the package sits in a checkout. */
  root: string | null;
  /** Why, in one line. */
  detail: string;
}

/** What classify needs to know. The two functions are only called when the answer matters. */
export interface Facts {
  stamp: BuildInfo | null;
  /** Why the stamp is null (missing or unreadable). */
  stampProblem?: string;
  /** The gc_wasm_bg.wasm actually on disk; sha256 is optional (the server only stats it). */
  wasm: { bytes: number; sha256?: string } | null;
  head: string | null;
  root: string | null;
  /** The first WASM source file modified after the build started, if any. */
  newerInput: () => { path: string; mtime: Date } | null;
  /** Whether git sees changes to the WASM sources between two commits; null when it cannot tell. */
  inputsChanged: (from: string, to: string) => boolean | null;
}

export const FIX_COMMAND = "node tools/build-wasm.mjs";
export const STAMP_FILE = "build-info.json";
const CORE = "gc_wasm";
const DEFAULT_EXCLUDE = ["tests", "benches", "examples", "target", "node_modules"];

/** Decide whether the build matches the checkout. Pure: everything it reads is in `f`. */
export function classify(f: Facts): Verdict {
  const base = { built: f.stamp?.commit ?? null, dirty: f.stamp?.dirty ?? false, head: f.head, root: f.root };
  if (!f.wasm) return { ...base, status: "missing", detail: "gc_wasm_bg.wasm is missing" };
  if (!f.stamp) return { ...base, status: "missing", detail: f.stampProblem ?? `${STAMP_FILE} is missing, so nothing says which commit the WASM was built from` };
  const core = f.stamp.modules?.[CORE];
  if (!core) return { ...base, status: "missing", detail: `${STAMP_FILE} has no entry for ${CORE}` };
  if (core.bytes !== f.wasm.bytes || (f.wasm.sha256 !== undefined && core.sha256 !== f.wasm.sha256)) {
    return { ...base, status: "stale", detail: `gc_wasm_bg.wasm (${f.wasm.bytes} B) is not the file the stamp describes (${core.bytes} B): it was replaced after the build` };
  }
  // A published package or a deployment has no checkout: the stamp still describes the file, so load it.
  if (f.head === null) return { ...base, status: "unknown", detail: "no git checkout to compare the build with" };
  const newer = f.newerInput();
  if (newer) {
    return { ...base, status: "stale", detail: `${newer.path} changed after the build (${newer.mtime.toISOString()}; the build started ${f.stamp.builtAt})` };
  }
  if (f.stamp.commit && f.stamp.commit !== f.head) {
    const changed = f.inputsChanged(f.stamp.commit, f.head);
    if (changed === null) return { ...base, status: "stale", detail: `HEAD moved since the build and git could not compare ${short(f.stamp.commit)} with ${short(f.head)}` };
    if (changed) return { ...base, status: "stale", detail: `the WASM sources changed between ${short(f.stamp.commit)} and ${short(f.head)}` };
    return { ...base, status: "fresh", detail: "HEAD moved since the build, but not in the WASM sources" };
  }
  return { ...base, status: "fresh", detail: "built from this tree" };
}

export function short(commit: string | null): string {
  return commit ? commit.slice(0, 12) : "an unknown commit";
}

/** The refusal (or, with --allow-stale-wasm, the warning). */
export function staleMessage(v: Verdict): string {
  const built = v.status === "missing" && v.built === null ? "an unknown commit" : `${short(v.built)}${v.dirty ? "+dirty" : ""}`;
  const tree = v.head ? short(v.head) : "not a git checkout";
  const where = v.root ? ` in ${v.root}` : "";
  return [
    `gc-wasm is stale (built from ${built}, tree is at ${tree}): run \`${FIX_COMMAND}\`${where}`,
    `  why: ${v.detail}`,
    "  Loading it would serve an old feature catalogue without any error. To start anyway, pass --allow-stale-wasm (or set GC_ALLOW_STALE_WASM=1).",
  ].join("\n");
}

export class StaleWasmError extends Error {
  // A plain field: Node's type stripping (bin/graphicad-mcp.mjs) does not support parameter properties.
  readonly verdict: Verdict;
  constructor(verdict: Verdict) {
    super(staleMessage(verdict));
    this.name = "StaleWasmError";
    this.verdict = verdict;
  }
}

/** Throw for a stale or unstamped build, unless allowed, in which case warn and carry on. */
export function enforce(v: Verdict, opts: { allowStale: boolean; warn: (message: string) => void }): void {
  if (v.status === "fresh" || v.status === "unknown") return;
  if (!opts.allowStale) throw new StaleWasmError(v);
  opts.warn(`warning: ${staleMessage(v)}\n  Continuing because of --allow-stale-wasm.`);
}

/** Same reading as clap's boolean env flags (gc-server): unset, "", 0, false, no, off, n, f are false. */
export function allowStaleFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.GC_ALLOW_STALE_WASM;
  return v !== undefined && !["", "0", "false", "no", "off", "n", "f"].includes(v.trim().toLowerCase());
}

/** Gather the facts for the gc_wasm_bg.wasm at `wasmPath` and decide. */
export function inspect(wasmPath: string, bytes?: Uint8Array): Verdict {
  const pkgDir = dirname(wasmPath);
  const { stamp, problem } = readStamp(join(pkgDir, STAMP_FILE));
  let wasm: Facts["wasm"] = null;
  try {
    const b = bytes ?? readFileSync(wasmPath);
    wasm = { bytes: b.length, sha256: createHash("sha256").update(b).digest("hex") };
  } catch {
    wasm = null;
  }
  const root = checkoutRoot(pkgDir);
  const exclude = stamp?.excludeDirs ?? DEFAULT_EXCLUDE;
  return classify({
    stamp,
    stampProblem: problem,
    wasm,
    head: root ? gitHead(root) : null,
    root,
    newerInput: () => (root && stamp ? newerInput(root, stamp.inputs ?? [], exclude, new Date(stamp.builtAt)) : null),
    inputsChanged: (from, to) => (root && stamp ? inputsChanged(root, from, to, stamp.inputs ?? [], exclude) : null),
  });
}

function readStamp(path: string): { stamp: BuildInfo | null; problem?: string } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { stamp: null };
  }
  try {
    const s = JSON.parse(text) as BuildInfo;
    if (typeof s !== "object" || s === null || typeof s.builtAt !== "string" || Number.isNaN(Date.parse(s.builtAt))) throw new Error("bad shape");
    return { stamp: s };
  } catch {
    return { stamp: null, problem: `${STAMP_FILE} is not a valid build stamp` };
  }
}

/**
 * The repository the package was built in: only when it sits at
 * <root>/packages/wasm/pkg next to a .git. A published copy under some
 * project's node_modules must not be compared with that project's HEAD.
 */
export function checkoutRoot(pkgDir: string): string | null {
  const abs = resolve(pkgDir);
  const tail = `${sep}packages${sep}wasm${sep}pkg`;
  if (!abs.endsWith(tail)) return null;
  const root = abs.slice(0, -tail.length);
  return existsSync(join(root, ".git")) ? root : null;
}

/** HEAD's commit, read from the .git files (worktrees, packed refs) without running git. */
export function gitHead(root: string): string | null {
  const dotGit = join(root, ".git");
  let gitDir: string;
  try {
    if (statSync(dotGit).isDirectory()) gitDir = dotGit;
    else {
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
      if (!m) return null;
      gitDir = resolve(root, m[1].trim());
    }
  } catch {
    return null;
  }
  let common = gitDir;
  try {
    common = resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim());
  } catch {
    // Not a linked worktree: refs live in gitDir.
  }
  let value: string;
  try {
    value = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
  } catch {
    return null;
  }
  for (let depth = 0; depth < 8; depth++) {
    const ref = /^ref:\s*(\S+)$/.exec(value);
    if (!ref) return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value) ? value : null;
    const name = ref[1];
    const loose = [gitDir, common].map((d) => join(d, name)).find((p) => existsSync(p));
    if (loose) {
      value = readFileSync(loose, "utf8").trim();
      continue;
    }
    try {
      for (const line of readFileSync(join(common, "packed-refs"), "utf8").split("\n")) {
        const [sha, refName] = line.trim().split(" ");
        if (refName === name && sha) return sha;
      }
    } catch {
      // No packed-refs.
    }
    return null;
  }
  return null;
}

/** The first input file (depth first) modified after `since`, skipping excluded and hidden directories. */
export function newerInput(root: string, inputs: string[], exclude: string[], since: Date): { path: string; mtime: Date } | null {
  const limit = since.getTime();
  const visit = (rel: string): { path: string; mtime: Date } | null => {
    const abs = join(root, rel);
    let st;
    try {
      st = statSync(abs);
    } catch {
      return null;
    }
    if (st.isDirectory()) {
      for (const e of readdirSync(abs, { withFileTypes: true })) {
        if (e.isDirectory() && (exclude.includes(e.name) || e.name.startsWith("."))) continue;
        const r = visit(`${rel}/${e.name}`);
        if (r) return r;
      }
      return null;
    }
    return st.mtimeMs > limit ? { path: rel, mtime: new Date(st.mtimeMs) } : null;
  };
  for (const i of inputs) {
    const r = visit(i);
    if (r) return r;
  }
  return null;
}

/** `git diff --quiet from to -- <inputs>`: false when the WASM sources are the same, null when git cannot say. */
export function inputsChanged(root: string, from: string, to: string, inputs: string[], exclude: string[]): boolean | null {
  try {
    execFileSync("git", ["-C", root, "diff", "--quiet", from, to, "--", ...inputs, ...exclude.map((d) => `:(glob,exclude)**/${d}/**`)], { stdio: "ignore", timeout: 10_000 });
    return false;
  } catch (e) {
    return (e as { status?: number }).status === 1 ? true : null;
  }
}
