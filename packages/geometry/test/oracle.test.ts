/**
 * OpenSCAD compatibility: every model in testdata/scad is evaluated by our
 * pipeline (gc-scad → Manifold) and by the official `openscad` binary (used
 * only as an external test oracle, never linked or shipped). Volumes and
 * bounding boxes must agree.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { CsgEvaluator, evaluateScad, loadKernels, registerFont, type Manifold3D } from "../src";

const root = join(__dirname, "../../..");
const corpus = join(root, "testdata/scad");
const outDir = join(root, "testdata/out");

let M: Manifold3D;
beforeAll(async () => {
  M = await loadKernels({ gcWasm: readFileSync(join(root, "packages/wasm/pkg/gc_wasm_bg.wasm")) });
  const font = join(root, "apps/web/public/fonts/LiberationSans-Regular.ttf");
  if (existsSync(font)) registerFont("Liberation Sans", new Uint8Array(readFileSync(font)));
});

function hasOpenscad(): boolean {
  try {
    execFileSync("openscad", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Volume and bbox of an ASCII or binary STL. */
function stlStats(file: string) {
  const buf = readFileSync(file);
  const tris: number[][] = [];
  if (buf.subarray(0, 5).toString() === "solid" && buf.includes("facet")) {
    const v = [...buf.toString().matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].map((m) => [+m[1], +m[2], +m[3]]);
    for (let i = 0; i + 2 < v.length; i += 3) tris.push([...v[i], ...v[i + 1], ...v[i + 2]]);
  } else {
    const n = buf.readUInt32LE(80);
    for (let t = 0; t < n; t++) {
      const o = 84 + t * 50 + 12;
      tris.push(Array.from({ length: 9 }, (_, k) => buf.readFloatLE(o + k * 4)));
    }
  }
  let vol = 0;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const [ax, ay, az, bx, by, bz, cx, cy, cz] of tris) {
    vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    for (const [x, y, z] of [[ax, ay, az], [bx, by, bz], [cx, cy, cz]])
      for (const [i, c] of [x, y, z].entries()) { min[i] = Math.min(min[i], c); max[i] = Math.max(max[i], c); }
  }
  return { volume: vol, min, max };
}

function oracleStl(name: string): string {
  mkdirSync(outDir, { recursive: true });
  const src = join(corpus, name);
  const out = join(outDir, name.replace(/\.scad$/, ".stl"));
  if (!existsSync(out) || statSync(out).mtimeMs < statSync(src).mtimeMs) {
    execFileSync("openscad", ["-o", out, src], { stdio: "ignore", timeout: 600_000 });
  }
  return out;
}

const files = readdirSync(corpus).filter((f) => f.endsWith(".scad")).sort();
const run = hasOpenscad() ? describe : describe.skip;

run("OpenSCAD oracle", () => {
  for (const file of files) {
    it(file, { timeout: 600_000 }, () => {
      const src = readFileSync(join(corpus, file), "utf8");
      const t0 = performance.now();
      const ev = evaluateScad(src, { preview: false });
      expect(ev.ok, JSON.stringify(ev.diagnostics)).toBe(true);
      const csg = new CsgEvaluator(M, ev);
      const g = csg.evaluate(ev.root);
      expect(g.kind).toBe("3d");
      if (g.kind !== "3d") return;
      const ours = { volume: g.m.volume(), box: g.m.boundingBox() };
      g.m.delete();
      const ms = performance.now() - t0;
      const theirs = stlStats(oracleStl(file));
      const relVol = Math.abs(ours.volume - theirs.volume) / Math.max(Math.abs(theirs.volume), 1e-9);
      console.log(
        `${file.padEnd(28)} ours ${ours.volume.toFixed(3).padStart(12)}  openscad ${theirs.volume.toFixed(3).padStart(12)}  Δ ${(relVol * 100).toFixed(4)}%  ${ms.toFixed(0)} ms`,
      );
      expect(relVol).toBeLessThan(1e-3);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(ours.box.min[i] - theirs.min[i]), `bbox min[${i}]: ours ${ours.box.min[i]} vs ${theirs.min[i]}`).toBeLessThan(1e-2);
        expect(Math.abs(ours.box.max[i] - theirs.max[i]), `bbox max[${i}]: ours ${ours.box.max[i]} vs ${theirs.max[i]}`).toBeLessThan(1e-2);
      }
    });
  }
});
