// E2E: the Assistant in an Assembly changes and shows it, typed (a scripted model) as Talk would by voice.
//   1. Through MCP: a two-joint arm (base, upper arm, forearm; Shoulder and Elbow revolutes).
//   2. In the app's Assembly tab: the Talk button is on the view; one request saves the poses Home and Reach, makes
//      the animation Wave from them, plays it on a loop and explodes the forearm out: one undo step, the animation
//      moves the view, and the Explode slider ends at its last step.
//   3. A second request stops it, puts the assembly back together and asks for a picture of it (the fake image
//      model in dev): a Generate image card with the picture, made from the assembly's view.
// @e2e-modes: server
// Usage: node e2e/assembly-ai.mjs [url] [outDir] [serverLog]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, head, tokenFor } from "./lib/mcp.mjs";

const { url } = args();
if (!(await shell.serverMode(url))) {
  console.log("assembly-ai: skipped in local mode (the MCP server and the part rebuilds need a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 MCP builds a two-joint arm");
const who = await shell.register(page, url);
const { token, session } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Arm" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const base = (await mcp.call("list_tabs", on())).tabs[0].id;
await mcp.call("rename_tab", on({ tab: base, name: "Base" }));
async function part(tab, y, name, entities) {
  const plane = y ? `feature:${(await mcp.call("add_plane", on({ tab, method: "offset", reference: ["plane:front"], offset: y, name: `y = ${y}` }))).feature.id}` : "plane:front";
  const s = await mcp.call("create_sketch", on({ tab, plane, entities: entities.map((e) => ({ ...e, fixed: true })) }));
  await mcp.call("add_extrude", on({ tab, profiles: [s.regions[0].ref], depth: 10, name }));
}
const tabOf = async (name) => (await mcp.call("create_tab", on({ type: "part_studio", name }))).tab.id;
const upper = await tabOf("Upper arm"), fore = await tabOf("Forearm");
await part(base, 0, "Base", [{ type: "rectangle", id: "r", center: [0, -25], width: 30, height: 60 }, { type: "circle", id: "b", center: [0, 0], diameter: 6 }]);
await part(upper, 10, "Upper arm", [{ type: "rectangle", id: "r", center: [100, 0], width: 220, height: 20 }, { type: "circle", id: "b0", center: [0, 0], diameter: 6 }, { type: "circle", id: "b1", center: [200, 0], diameter: 6 }]);
await part(fore, 20, "Forearm", [{ type: "rectangle", id: "r", center: [275, 0], width: 170, height: 20 }, { type: "circle", id: "b", center: [200, 0], diameter: 6 }]);
async function bore(tab, x) {
  const f = (await mcp.call("find_faces", on({ tab, type: "cylinder", radius: 3, limit: 20 }))).faces.find((g) => Math.abs(g.center_mm[0] - x) < 0.5);
  if (!f) throw new Error(`no bore at x = ${x} in ${tab}`);
  return f.ref;
}
const asm = (await mcp.call("create_tab", on({ type: "assembly", name: "Arm assembly" }))).tab.id;
for (const ps of ["Base", "Upper arm", "Forearm"]) await mcp.call("insert_instance", on({ tab: asm, part_studio: ps, name: ps }));
await mcp.call("add_mate", on({ tab: asm, kind: "revolute", name: "Shoulder", as_built: true, a: { instance: "Base", ref: await bore(base, 0) }, b: { instance: "Upper arm", ref: await bore(upper, 0) }, limits: { min: -170, max: 170 } }));
await mcp.call("add_mate", on({ tab: asm, kind: "revolute", name: "Elbow", as_built: true, a: { instance: "Upper arm", ref: await bore(upper, 200) }, b: { instance: "Forearm", ref: await bore(fore, 200) }, limits: { min: -150, max: 150 } }));
await mcp.close?.();

step("2 open the assembly: Talk is on the view");
await page.goto(`${url}#/d/${doc}/main/${asm}`);
// The dev server's fake image model (the reference picture, at once). A hash change does not reload, so set it here.
await page.evaluate(() => { window.__gcAdFake = true; });
await waitUntil(async () => (await page.locator("[data-placed='all']").count()) > 0, { timeout: 120000, message: "the arm placed" });
const talk = page.locator(".ai-launcher").getByRole("button", { name: "Talk" });
assert(await talk.isVisible(), "the Talk button is on the assembly's view", null);
await shot(page, "aa1-assembly");

/** One typed request to the Assistant, answered by `turns`. */
async function ask(text, turns) {
  await page.evaluate((t) => { window.__gcAssistantScript = t; }, turns);
  // The panel reads the scripted model when it opens (no key here): close it first if it is open.
  const rail = page.getByRole("button", { name: "Assistant", exact: true }).first();
  if (await page.locator(".ai-panel").first().isVisible().catch(() => false)) {
    await rail.click();
    await page.locator(".ai-panel").first().waitFor({ state: "hidden" });
  }
  await rail.click();
  const box = page.getByRole("textbox", { name: /Message|Ask/ }).last();
  await box.waitFor({ timeout: 30000 });
  await box.fill(text);
  await box.press("Control+Enter");
}
const frame = () => page.locator(".dt-asm-canvas canvas").first().screenshot();

step("3 one request: poses, an animation played on a loop, the exploded view");
const opsBefore = (await head(url, session, doc)).seq;
await ask("Save Home and Reach, animate between them, play it and explode the forearm out", [
  {
    calls: [
      { name: "save_pose", args: { name: "Home", joints: { Shoulder: 0, Elbow: 0 } } },
      { name: "save_pose", args: { name: "Reach", joints: { Shoulder: 70, Elbow: -60 } } },
      { name: "create_animation", args: { name: "Wave", steps: [{ pose: "Home" }, { pose: "Reach", hold_s: 0.3 }, { pose: "Home" }], speed_deg_s: 120 } },
      { name: "play_animation", args: { animation: "Wave", loop: true } },
      { name: "add_explode_step", args: { instances: ["Forearm"], translate: [0, -120, 0] } },
      { name: "show_exploded", args: { amount: 1 } },
    ],
  },
  { say: "Playing Wave, with the forearm exploded out." },
]);
await page.locator(".ai-change-head").last().waitFor({ timeout: 60000 });
const h = await head(url, session, doc);
const c = h.doc.tabs[asm].kind.collections;
const waves = Object.values(c.trajectories ?? {}).filter((t) => t.name === "Wave");
assert(waves.length === 1 && waves[0].keyframes.length === 3, "the animation Wave is saved with three steps", waves.map((t) => t.keyframes.length));
assert(Object.values(c.poses ?? {}).map((p) => p.name).join() === "Home,Reach", "the poses Home and Reach are saved", Object.values(c.poses ?? {}).map((p) => p.name));
assert(h.seq === opsBefore + 1, "the request is one undo step", { before: opsBefore, after: h.seq });
await page.waitForTimeout(1500);
const a = await frame();
await page.waitForTimeout(500);
const b = await frame();
assert(!a.equals(b), "the animation moves the arm in the view", null);
const slider = page.locator("[aria-labelledby$='-explode'][role='slider']").first();
const exploded = await slider.getAttribute("aria-valuenow").catch(() => null);
assert(Number(exploded) === 1, "the Explode slider is at its last step", exploded);
await shot(page, "aa2-playing-exploded");

step("4 stop, put it back together, and a picture of it");
await ask("Stop, put it back together and make a photo of it on a workbench", [
  { calls: [{ name: "stop_animation", args: {} }, { name: "show_exploded", args: { amount: 0 } }, { name: "generate_image", args: { prompt: "on a workbench in a robotics lab" } }] },
  { say: "Stopped; your picture is coming in the chat." },
]);
await page.locator("section.ai-ad .ai-ad-tile.is-done").first().waitFor({ timeout: 60000 });
const together = await slider.getAttribute("aria-valuenow").catch(() => null);
assert(Number(together) === 0, "the assembly is back together", together);
const c1 = await frame();
await page.waitForTimeout(500);
assert(c1.equals(await frame()), "the animation stopped", null);
const header = await page.locator("section.ai-ad").last().innerText();
assert(/Google AI · “on a workbench in a robotics lab”/.test(header), "the picture card shows the described picture", header.slice(0, 120));
await shot(page, "aa3-picture");

await finish(browser, { doc, asm });
