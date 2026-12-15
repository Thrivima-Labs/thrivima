// Shared steps for the book-exercise scripts of the tangency fixes (book-tangent*.mjs): a throwaway
// account, a sketch on Top, a screen mapping of the sketch plane, typed points, and reading the
// stored sketch back. The drawing itself goes through human.mjs so actions and KLM are counted.
import { readFileSync } from "node:fs";
import { api, launch } from "./common.mjs";
import * as shell from "./shell.mjs";
import * as ps from "./partstudio.mjs";
import * as sk from "./sketch.mjs";
import { canvasCenter } from "./viewport.mjs";
import { human } from "../book/human.mjs";

export { sk };

/** A new throwaway account, a document named `name`, a sketch on Top; the human wrapper. */
export async function setup(exercise, name, out, url) {
  const { browser, page } = await launch();
  await shell.register(page, url, { email: `tangent-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.local`, name: "Book tangent" });
  const docId = await shell.newDocument(page);
  const field = page.locator('input[aria-label="Document name"]').first();
  if (await field.waitFor({ timeout: 15000 }).then(() => true, () => false)) {
    await field.fill(name);
    await field.press("Enter");
  }
  await page.waitForTimeout(400);
  await shell.waitLive(page).catch(() => {});
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  const h = human(page, { exercise, out });
  return { browser, page, h, docId };
}

async function hudXY(page, dx, dy) {
  const c = await canvasCenter(page);
  await page.mouse.move(c.x + dx, c.y + dy, { steps: 2 });
  await page.waitForTimeout(150);
  const t = await page.locator(".sk-hud").first().innerText().catch(() => "");
  return [...t.replace(/−/g, "-").matchAll(/(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
}

/** World (mm) → canvas offset, read from the Point tool's X, Y readout at two hovers (not counted). */
export async function calibrate(page, probes = [[-300, -250], [300, 250]]) {
  await page.keyboard.press("p");
  await page.waitForTimeout(120);
  const [ax, ay] = await hudXY(page, ...probes[0]);
  const [bx, by] = await hudXY(page, ...probes[1]);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  const sx = (probes[1][0] - probes[0][0]) / (bx - ax), sy = (probes[1][1] - probes[0][1]) / (by - ay);
  const ox = probes[0][0] - ax * sx, oy = probes[0][1] - ay * sy;
  return (x, y) => [Math.round((ox + x * sx) * 10) / 10, Math.round((oy + y * sy) * 10) / 10];
}

export async function wheel(page, dy) {
  const c = await canvasCenter(page);
  await page.mouse.move(c.x, c.y);
  await page.mouse.wheel(0, dy);
  await page.waitForTimeout(500);
}

export async function pan(page, dx, dy) {
  const c = await canvasCenter(page);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(c.x + dx, c.y + dy, { steps: 6 });
  await page.mouse.up({ button: "middle" });
  await page.waitForTimeout(300);
}

/** `x, y` typed into the readout and Enter. */
export async function typePt(h, x, y) {
  const f = (v) => String(Math.round(v * 1e6) / 1e6);
  await h.type(`${f(x)}, ${f(y)}`);
  await h.key("Enter");
  await h.wait(150);
}

/** Sketch settings › Dimensions off, as the survey did (typed points' labels cover the picks). */
export async function hideDims(h, page) {
  const direct = sk.toolbar(page).getByRole("button", { name: "Sketch settings" }).first();
  if (await direct.isVisible().catch(() => false)) await h.click(direct, "Sketch settings");
  else {
    await h.click(sk.toolbar(page).getByRole("button", { name: "More", exact: true }).first(), "More");
    await h.tap(page.getByRole("menu").getByText("Sketch settings", { exact: true }).first(), "Sketch settings");
  }
  const panel = page.locator(".sk-settings-panel").first();
  await panel.waitFor({ timeout: 3000 });
  await h.tap(panel.getByRole("switch", { name: /^Dimensions/ }).first(), "Dimensions off");
  await h.tap(panel.getByRole("button", { name: "Done", exact: true }).first(), "Done");
  await page.waitForTimeout(200);
}

/** The first sketch as stored on the server, with its construction ids. */
export async function storedSketch(page, docId) {
  const b = await api(page, "GET", `/documents/${docId}/branches/main`);
  for (const tab of Object.values(b.doc.tabs)) {
    for (const f of Object.values(tab.kind?.features ?? {})) {
      if (f.kind === "sketch") return { sketch: f.params.geometry?.v ?? null, construction: f.params.construction?.v ?? [] };
    }
  }
  return null;
}

/** The regions Extrude would see, from the app's own WASM build (Node). */
export async function regionsOf(stored) {
  const pkg = new URL("../../../../packages/wasm/pkg/", import.meta.url);
  const wasm = await import(new URL("gc_wasm.js", pkg).href);
  wasm.initSync({ module: readFileSync(new URL("gc_wasm_bg.wasm", pkg)) });
  const helpers = (stored.sketch.helpers ?? []).map((x) => x.id);
  const r = JSON.parse(wasm.sketch_regions(JSON.stringify(stored.sketch), JSON.stringify([...stored.construction, ...helpers])));
  return r.map((x) => Math.abs(x.area));
}

/** More › Constraint symbols off: the glyphs sit on small features and take the clicks meant for curves. */
export async function hideGlyphs(h, page) {
  const direct = sk.toolbar(page).getByRole("button", { name: "Constraint symbols" }).first();
  if (await direct.isVisible().catch(() => false)) await h.click(direct, "Constraint symbols off");
  else {
    await h.click(sk.toolbar(page).getByRole("button", { name: "More", exact: true }).first(), "More");
    await h.tap(page.getByRole("menu").getByText("Constraint symbols", { exact: true }).first(), "Constraint symbols off");
  }
  await page.waitForTimeout(200);
}
