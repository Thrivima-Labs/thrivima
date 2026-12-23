/**
 * The home's ready-made designs. Always: the data the app loads is what the recipes make, and each card's sentence says
 * the real size. With a server that has guest geometry: every one is built in the real kernel and measured, and again
 * with each of its sizes changed, as "make it taller" does.
 *
 *   GC_EXAMPLES_WRITE=1 npx vitest run src/shell/home/examples/designs.test.ts        writes the data after a recipe changed
 *   GC_KERNEL_SERVER=http://127.0.0.1:5660 GC_KERNEL_OUT=C:/tmp/proof npx vitest run src/shell/home/examples/designs.test.ts
 *
 * GC_KERNEL_OUT gets pictures: look at them, and make public/examples/<id>.webp again (../make.ts says how).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodePng, renderView, type RenderMesh } from "@graphicad/ai-core/src/viewRender";
import { fakeStudio, loadWasm } from "../../../ai/agent/fakeStudio";
import { ApiError } from "../../../api/http";
import { guestRegen } from "../../../partstudio/guestRegen";
import type { RegenBody, RegenProvider, RegenResult } from "../../../partstudio/regen";
import type { Document, Op, PartStudio, Tab } from "../../../doc/types";
import { local } from "../../../kernel/local";
import { SIMPLE_EXAMPLES, type SimpleExampleId } from "../make";
import { build, send } from "./build";
import { exampleTab, isUntouched } from "./data";
import { nameOp, nameTagOf } from "./nameTag";
import { RECIPES } from "./recipes";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const { GC_KERNEL_SERVER: SERVER, GC_KERNEL_OUT: OUT, GC_EXAMPLES_WRITE: WRITE } = env;
const [FS, ZLIB]: string[] = ["node:fs", "node:zlib"];
type Files = { writeFileSync(p: string | URL, d: string | Uint8Array): void; mkdirSync(p: string, o: object): void };
const files = () => import(/* @vite-ignore */ FS) as Promise<Files>;

const docOf = (tab: Tab): Document => ({ id: "doc1", name: "Example", units: "mm", tabs: { [tab.id]: tab } });
const component = (tab: Tab) => tab.kind as PartStudio;
/** Without the last digits of its numbers, which differ from one machine to the next: a billionth of a millimetre is no change to a design. (Adding 0 makes -0 a 0.) */
const settled = (tab: Tab) => JSON.parse(JSON.stringify(tab, (_k, v) => (typeof v === "number" ? Math.round(v * 1e9) / 1e9 + 0 : v))) as Tab;

beforeAll(loadWasm);

describe("the ready-made designs", () => {
  for (const { id, label, ready } of SIMPLE_EXAMPLES) {
    it(`${label}: the data is what its recipe makes`, { timeout: 30_000 }, async () => {
      const { tab, failed } = await build(id);
      expect(failed).toEqual([]);
      if (WRITE) (await files()).writeFileSync(new URL(`./${id}.json`, import.meta.url), JSON.stringify(tab));
      else expect(settled(await exampleTab(id))).toEqual(settled(tab));
      expect(component(tab).variables).toEqual(Object.fromEntries(Object.entries(RECIPES[id].variables).map(([k, v]) => [k, typeof v === "number" ? `${v} mm` : v])));
    });

    it(`${label}: its card says its real size`, () => {
      const [x, , z] = RECIPES[id].size;
      const said = [...ready.matchAll(/([\d.]+) cm (wide|tall|long)/g)].map(([, n, way]) => [way, Number(n) * 10]);
      expect(said.length).toBeGreaterThan(0);
      for (const [way, mm] of said) expect(mm, `${way} in "${ready}"`).toBe(way === "tall" ? z : x);
    });
  }

  it("knows a design nobody has changed", async () => {
    const tab = await exampleTab("pen");
    expect(isUntouched(docOf(tab), tab)).toBe(true);
    // As a server gives it back: other key order, and the fields it leaves out.
    const other = JSON.parse(JSON.stringify(tab, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v))) as Tab;
    expect(isUntouched(docOf(other), tab)).toBe(true);
    component(other).variables.height = "120 mm";
    expect(isUntouched(docOf(other), tab)).toBe(false);
    expect(isUntouched({ tabs: { ...docOf(tab).tabs, two: { ...tab, id: "two" } } }, tab)).toBe(false);
  });
});

/** Which ways each size goes; one not here changes the shape inside. */
const GROWS: Record<SimpleExampleId, Record<string, string>> = {
  phone: { width: "X", depth: "Y", height: "Z" },
  pen: { width: "XY", height: "Z" },
  tag: { width: "X", depth: "Y", thickness: "Z" },
  hook: { width: "X", reach: "Y", height: "Z" },
};

/** The guest kernel, waited for: it takes so many rebuilds a minute from one address, whoever else is testing from it. */
function patient(p: RegenProvider): RegenProvider {
  const regen: RegenProvider["regen"] = async (...a) => {
    for (;;) {
      try {
        return await p.regen(...a);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 429) throw e;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  };
  return { ...p, regen };
}

describe.skipIf(!SERVER)("the ready-made designs, in the kernel", () => {
  const realFetch = globalThis.fetch;
  beforeAll(() => {
    globalThis.fetch = ((u: RequestInfo | URL, i?: RequestInit) => realFetch(typeof u === "string" && u.startsWith("/") ? `${SERVER}${u}` : u, i)) as typeof fetch;
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const size = (bodies: readonly RegenBody[]) => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const b of bodies) for (let i = 0; i < b.positions.length; i++) (min[i % 3] = Math.min(min[i % 3], b.positions[i])), (max[i % 3] = Math.max(max[i % 3], b.positions[i]));
    return { size: max.map((m, k) => m - min[k]), floor: min[2] };
  };
  /** One solid, standing on the ground, with nothing to say about any of its steps. */
  const whole = (r: RegenResult, what: string) => {
    expect(r.offline ? r.message : undefined, what).toBeUndefined();
    for (const [f, s] of Object.entries(r.features)) expect(s, `${what}: ${f}`).toMatchObject({ status: "ok" });
    const solids = r.bodies.filter((b) => b.kind === "solid");
    expect(solids, what).toHaveLength(1);
    const s = size(solids);
    expect(Math.abs(s.floor), what).toBeLessThan(0.01);
    return s.size;
  };
  // Curves are drawn in short straight pieces, which stay just inside them.
  const near = (got: number, want: number, what: string) => expect(Math.abs(got - want), `${what}: ${got} should be ${want}`).toBeLessThan(0.15);

  const picture = async (r: RegenResult, name: string, views: readonly ("iso" | "right" | "front" | "top")[]) => {
    if (!OUT) return;
    const fs = await files();
    const zlib = (await import(/* @vite-ignore */ ZLIB)) as { deflateSync(b: Uint8Array): Uint8Array };
    fs.mkdirSync(OUT, { recursive: true });
    const meshes: RenderMesh[] = r.bodies.map((b) => ({ positions: b.positions, indices: b.indices, normals: b.normals }));
    for (const view of views) {
      const p = renderView(meshes, { width: 480, height: 480, view, quality: "standard", perspective: view === "iso" });
      fs.writeFileSync(`${OUT}/${name}-${view}.png`, encodePng(p.rgba, p.width, p.height, (raw) => zlib.deflateSync(raw)));
    }
  };

  it("a name on the key ring tag, short and long", { timeout: 300_000 }, async () => {
    const tab = await exampleTab("tag");
    const regen = patient(guestRegen());
    for (const name of ["Jo", "Meera", "Jyothi", "Alexander", "Thiruvananthap", "MWMWMWMWMWMWMW", "Екатерина", "Nguyễn Đức"]) {
      const { op } = nameOp(nameTagOf(tab.id, component(tab))!, name);
      const doc = local.docApply<Document, Op>(docOf(tab), op).doc;
      const { width } = nameTagOf(tab.id, component(doc.tabs[tab.id]))!;
      const r = await regen.regen(doc, tab.id);
      const [x, y, z] = whole(r, name);
      near(x, width, `${name}: long`), near(y, 25, `${name}: wide`), near(z, 4, `${name}: high`);
      // What stands above the plate is the name: clear of the ring on its left and of the rim on its right.
      const letters = r.bodies.flatMap((b) => [...b.positions].flatMap((v, i, all) => (i % 3 === 2 && v > 3.5 ? [[all[i - 2], all[i - 1]]] : [])));
      const xs = letters.map((p) => p[0]), ys = letters.map((p) => p[1]);
      expect(Math.min(...xs), name).toBeGreaterThan(-width / 2 + 13.5);
      expect(Math.max(...xs), name).toBeLessThan(width / 2 - 2.5);
      expect(Math.max(...ys.map(Math.abs)), name).toBeLessThan(11.7);
      await picture(r, `name-${name.replace(/\W/g, "_")}`, ["top"]);
    }
  });

  for (const { id, label } of SIMPLE_EXAMPLES)
    it(label, { timeout: 300_000 }, async () => {
      const tab = await exampleTab(id);
      const regen = patient(guestRegen());
      const r = await regen.regen(docOf(tab), tab.id);
      const made = whole(r, label);
      made.forEach((got, k) => near(got, RECIPES[id].size[k], `${label}, ${"XYZ"[k]}`));
      await picture(r, id, ["iso", "right", "front"]);

      // "Make it taller": one variable, through the Assistant's own tool, and everything that hangs on it follows.
      for (const [name, was] of Object.entries(RECIPES[id].variables)) {
        const mm = typeof was === "number" ? was : parseFloat(was);
        const unit = typeof was === "number" ? "mm" : was.replace(/^[\d.\s]+/, "");
        for (const times of [0.8, 1.25]) {
          const studio = fakeStudio({ doc: docOf(structuredClone(tab)), regen });
          expect(await send(studio, [{ name: "set_variables", args: { variables: { [name]: `${mm * times} ${unit}` } } }])).toEqual([]);
          const what = `${label}, ${name} × ${times}`;
          const now = whole(studio.host.snapshot().result!, what);
          now.forEach((got, i) => near(got, RECIPES[id].size[i] + (GROWS[id][name]?.includes("XYZ"[i]) ? mm * (times - 1) : 0), `${what}, ${"XYZ"[i]}`));
        }
      }
    });
});
