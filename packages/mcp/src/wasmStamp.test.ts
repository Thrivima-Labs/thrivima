import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allowStaleFromEnv, type BuildInfo, checkoutRoot, classify, enforce, type Facts, gitHead, inspect, StaleWasmError, staleMessage } from "./wasmStamp";

const BUILT = "1111111111111111111111111111111111111111";
const HEAD = "2222222222222222222222222222222222222222";
const WASM = { bytes: 2_097_020, sha256: "ab".repeat(32) };

function stamp(over: Partial<BuildInfo> = {}): BuildInfo {
  return {
    schema: 1,
    commit: BUILT,
    commitDate: "2026-11-17T01:00:00+05:30",
    dirty: false,
    builtAt: "2026-11-17T01:21:00.000Z",
    inputs: ["Cargo.lock", "crates/gc-core", "crates/gc-wasm"],
    excludeDirs: ["tests"],
    modules: { gc_wasm: { file: "gc_wasm_bg.wasm", bytes: WASM.bytes, sha256: WASM.sha256, budgetBytes: 2_097_152, headroomBytes: 132 } },
    ...over,
  };
}

function facts(over: Partial<Facts> = {}): Facts {
  return {
    stamp: stamp(),
    wasm: WASM,
    head: BUILT,
    root: "/repo",
    newerInput: () => null,
    inputsChanged: () => false,
    ...over,
  };
}

describe("classify", () => {
  it("fresh: built from HEAD, no source touched since, and no git subprocess", () => {
    const inputsChanged = vi.fn(() => true);
    const v = classify(facts({ inputsChanged }));
    expect(v.status).toBe("fresh");
    expect(inputsChanged).not.toHaveBeenCalled();
  });

  it("fresh: HEAD moved, but only outside the WASM sources", () => {
    const v = classify(facts({ head: HEAD, inputsChanged: () => false }));
    expect(v.status).toBe("fresh");
  });

  it("stale: HEAD moved and the WASM sources changed (the fresh-worktree case)", () => {
    const inputsChanged = vi.fn(() => true);
    const v = classify(facts({ head: HEAD, inputsChanged }));
    expect(v).toMatchObject({ status: "stale", built: BUILT, head: HEAD });
    expect(inputsChanged).toHaveBeenCalledWith(BUILT, HEAD);
  });

  it("stale: a source file is newer than the build, even at the same commit", () => {
    const v = classify(facts({ newerInput: () => ({ path: "crates/gc-core/src/ops.rs", mtime: new Date("2026-11-19T10:00:00Z") }) }));
    expect(v.status).toBe("stale");
    expect(v.detail).toContain("crates/gc-core/src/ops.rs changed after the build");
  });

  it("stale: git cannot compare the commits (e.g. the stamp's commit is not in this clone)", () => {
    expect(classify(facts({ head: HEAD, inputsChanged: () => null })).status).toBe("stale");
  });

  it("stale: the .wasm is not the file the stamp describes", () => {
    expect(classify(facts({ wasm: { bytes: WASM.bytes + 1 } })).status).toBe("stale");
    expect(classify(facts({ wasm: { bytes: WASM.bytes, sha256: "cd".repeat(32) } })).status).toBe("stale");
  });

  it("unknown: no checkout to compare with (published package, deployment)", () => {
    const newerInput = vi.fn(() => null);
    const v = classify(facts({ head: null, root: null, newerInput }));
    expect(v.status).toBe("unknown");
    expect(newerInput).not.toHaveBeenCalled();
  });

  it("missing: no stamp (built before stamping, or a build that stopped halfway)", () => {
    const v = classify(facts({ stamp: null, head: HEAD }));
    expect(v).toMatchObject({ status: "missing", built: null, head: HEAD });
    expect(v.detail).toContain("build-info.json is missing");
    expect(classify(facts({ stamp: null, head: null, root: null })).status).toBe("missing");
  });

  it("missing: no .wasm at all", () => {
    expect(classify(facts({ wasm: null })).status).toBe("missing");
  });
});

describe("staleMessage", () => {
  it("names both commits and the exact command that fixes it", () => {
    const v = classify(facts({ head: HEAD, inputsChanged: () => true }));
    const m = staleMessage(v);
    expect(m.split("\n")[0]).toBe("gc-wasm is stale (built from 111111111111, tree is at 222222222222): run `node tools/build-wasm.mjs` in /repo");
    expect(m).toContain("--allow-stale-wasm");
    expect(m).toContain("GC_ALLOW_STALE_WASM=1");
  });

  it("marks a dirty build and an unknown origin", () => {
    expect(staleMessage(classify(facts({ stamp: stamp({ dirty: true }), newerInput: () => ({ path: "Cargo.lock", mtime: new Date() }) })))).toContain("built from 111111111111+dirty");
    expect(staleMessage(classify(facts({ stamp: null, head: HEAD })))).toContain("built from an unknown commit, tree is at 222222222222");
  });
});

describe("enforce", () => {
  const stale = classify(facts({ head: HEAD, inputsChanged: () => true }));

  it("refuses a stale or unstamped build", () => {
    const warn = vi.fn();
    expect(() => enforce(stale, { allowStale: false, warn })).toThrow(StaleWasmError);
    expect(() => enforce(classify(facts({ stamp: null })), { allowStale: false, warn })).toThrow(/gc-wasm is stale/);
    expect(warn).not.toHaveBeenCalled();
  });

  it("--allow-stale-wasm bypasses the check but logs a warning", () => {
    const warn = vi.fn();
    expect(() => enforce(stale, { allowStale: true, warn })).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    const text = warn.mock.calls[0][0] as string;
    expect(text).toMatch(/^warning: gc-wasm is stale \(built from 111111111111, tree is at 222222222222\)/);
    expect(text).toContain("Continuing because of --allow-stale-wasm");
  });

  it("is silent for fresh and unknown builds", () => {
    const warn = vi.fn();
    enforce(classify(facts()), { allowStale: false, warn });
    enforce(classify(facts({ head: null, root: null })), { allowStale: false, warn });
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads GC_ALLOW_STALE_WASM like gc-server's flag", () => {
    expect(allowStaleFromEnv({})).toBe(false);
    expect(allowStaleFromEnv({ GC_ALLOW_STALE_WASM: "0" })).toBe(false);
    expect(allowStaleFromEnv({ GC_ALLOW_STALE_WASM: "false" })).toBe(false);
    expect(allowStaleFromEnv({ GC_ALLOW_STALE_WASM: "1" })).toBe(true);
    expect(allowStaleFromEnv({ GC_ALLOW_STALE_WASM: "true" })).toBe(true);
  });
});

describe("on disk", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  /** A fake checkout: .git with HEAD on a branch, one source crate, and a stamped pkg built at `builtAt`. */
  function checkout(builtAt: Date): { root: string; wasm: string } {
    dir = mkdtempSync(join(tmpdir(), "gc-wasm-stamp-"));
    const root = join(dir, "repo");
    mkdirSync(join(root, ".git/refs/heads"), { recursive: true });
    writeFileSync(join(root, ".git/HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(root, ".git/refs/heads/main"), `${BUILT}\n`);
    mkdirSync(join(root, "crates/gc-core/src"), { recursive: true });
    mkdirSync(join(root, "crates/gc-core/tests"), { recursive: true });
    const old = new Date(builtAt.getTime() - 60_000);
    for (const f of ["crates/gc-core/src/lib.rs", "crates/gc-core/tests/t.rs", "Cargo.lock"]) {
      writeFileSync(join(root, f), "//\n");
      utimesSync(join(root, f), old, old);
    }
    const pkg = join(root, "packages/wasm/pkg");
    mkdirSync(pkg, { recursive: true });
    const bytes = Buffer.from("not really wasm");
    writeFileSync(join(pkg, "gc_wasm_bg.wasm"), bytes);
    const s = stamp({
      builtAt: builtAt.toISOString(),
      inputs: ["Cargo.lock", "crates/gc-core"],
      modules: { gc_wasm: { file: "gc_wasm_bg.wasm", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), budgetBytes: 2_097_152, headroomBytes: 0 } },
    });
    writeFileSync(join(pkg, "build-info.json"), JSON.stringify(s));
    return { root, wasm: join(pkg, "gc_wasm_bg.wasm") };
  }

  it("fresh right after a build; stale once a source is edited; tests/ edits do not count", () => {
    const { root, wasm } = checkout(new Date(Date.now() - 10_000));
    expect(inspect(wasm).status).toBe("fresh");
    writeFileSync(join(root, "crates/gc-core/tests/t.rs"), "// edited\n");
    expect(inspect(wasm).status).toBe("fresh");
    writeFileSync(join(root, "crates/gc-core/src/lib.rs"), "// edited\n");
    const v = inspect(wasm);
    expect(v.status).toBe("stale");
    expect(v.detail).toContain("crates/gc-core/src/lib.rs");
  });

  it("missing when the stamp is gone, unknown outside a checkout", () => {
    const { root, wasm } = checkout(new Date());
    rmSync(join(root, "packages/wasm/pkg/build-info.json"));
    expect(inspect(wasm).status).toBe("missing");
    rmSync(join(root, ".git"), { recursive: true });
    expect(checkoutRoot(join(root, "packages/wasm/pkg"))).toBeNull();
  });

  it("reads HEAD from a linked worktree's .git file and packed refs", () => {
    const { root } = checkout(new Date());
    const common = join(dir, "main.git");
    mkdirSync(join(common, "worktrees/wt"), { recursive: true });
    writeFileSync(join(common, "worktrees/wt/HEAD"), "ref: refs/heads/feat\n");
    writeFileSync(join(common, "worktrees/wt/commondir"), "../..\n");
    writeFileSync(join(common, "packed-refs"), `# pack-refs with: peeled fully-peeled sorted\n${HEAD} refs/heads/feat\n`);
    rmSync(join(root, ".git"), { recursive: true });
    writeFileSync(join(root, ".git"), `gitdir: ${join(common, "worktrees/wt")}\n`);
    expect(gitHead(root)).toBe(HEAD);
  });
});
