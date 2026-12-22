// E2E (server mode): the optional "Try it" scene of a simulation. A push toy is built over MCP, one build_play_scene
// call makes its scene, and in the app:
//   1. a document without a scene has no Try it button and loads none of its code;
//   2. the scene opens by itself on its tab; a held push rolls the toy and the readouts follow;
//   3. "Watch the gears" puts it on the stand with the train turning; dragging a wheel turns it by hand;
//   4. Restart, Reset view and Edit scene work, and the studio is there underneath.
// @e2e-modes: server
// Usage: node e2e/playscene.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { buildPushToy } from "./lib/pushToy.mjs";

const { url } = args();
if (!(await shell.serverMode(url))) {
  console.log("playscene: skipped in local mode (the parts are built by the server)");
  process.exit(0);
}
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
const loaded = [];
page.on("request", (r) => /sim\/play\/|PlayView/.test(r.url()) && loaded.push(r.url()));

step("build the toy and its scene");
const who = await shell.register(page, url, { prefix: "play" });
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const { doc } = await buildPushToy(mcp);
await mcp.call("create_sim", { document_id: doc, name: "Plain" });

step("a simulation without a scene is as it was");
await shell.openDocument(page, url, doc);
await shell.openElementTab(page, "Plain");
await page.getByText("MuJoCo 4.1 WASM ready").waitFor({ timeout: 90000 });
assert(!(await page.getByRole("button", { name: "Try it", exact: true }).count()), "no Try it button without a scene");
assert(loaded.length === 0, "none of the scene's code was loaded", loaded);

const made = await mcp.call("build_play_scene", { document_id: doc, tab: "Plain", title: "Flapping toy", hint: "Push it and the wing flaps", see_through: ["Frame"] });
console.log(JSON.stringify(made));
assert(made.roll_test?.rolled_mm > 20 && !made.roll_test.tipped_over, "the check rolls it", made.roll_test);
assert(made.roll_test?.moving_joints.some((j) => j.joint === "Wing"), "the check sees the wing move", made.roll_test);

step("the scene opens and a push rolls it");
const play = page.locator(".sim-play");
await page.locator('.sim-play[data-state="ready"]').waitFor({ timeout: 90000 });
const readout = async (name) => Number.parseFloat(await play.locator(".sim-play-readouts div", { hasText: name }).locator("dd").innerText());
await page.waitForTimeout(800);
await shot(page, "play-floor");
const box = await play.getByRole("button", { name: "Push it along" }).boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.mouse.down();
await waitUntil(async () => (await readout("Speed")) >= 0.3, { timeout: 15000, message: "the toy to gather speed" });
await shot(page, "play-push");
await page.mouse.up();
assert((await readout("Turns")) > 0.1, "its wheels turned");

step("the gears on the stand");
await play.getByRole("button", { name: "Watch the gears" }).click();
await page.locator('.sim-play[data-mode="gears"][data-state="ready"]').waitFor({ timeout: 30000 });
await waitUntil(async () => (await readout("Turns")) >= 0.3, { timeout: 15000, message: "the gears to turn" });
await shot(page, "play-gears");
await play.getByRole("button", { name: "Stop turning" }).click();
await page.waitForTimeout(1500);
const still = await readout("Turns");

const canvas = await play.locator("canvas").boundingBox();
const before = await page.evaluate(() => window.__gcPlayStage?.screenOf("front_axle"));
assert(!!before, "the front axle is on screen", before);
await page.mouse.move(canvas.x + before.x, canvas.y + before.y);
await page.mouse.down();
await page.mouse.move(canvas.x + before.x - 40, canvas.y + before.y - 90, { steps: 12 });
await page.mouse.move(canvas.x + before.x - 130, canvas.y + before.y - 60, { steps: 12 });
// Held until it answers: a busy machine can take the whole gesture in one late frame.
await waitUntil(async () => Math.abs((await readout("Turns")) - still) >= 0.1, { timeout: 10000, message: "the dragged wheel to turn" });
await shot(page, "play-drag");
await page.mouse.up();

step("back to the floor, restart, and the studio underneath");
await play.getByRole("button", { name: "Back to the floor" }).click();
await page.locator('.sim-play[data-mode="floor"][data-state="ready"]').waitFor({ timeout: 30000 });
const push = play.getByRole("button", { name: "Push it along" });
await push.focus();
await page.keyboard.press("Enter");
await waitUntil(async () => (await readout("Turns")) >= 0.1, { timeout: 10000, message: "the keyboard's push" });
await play.getByRole("button", { name: "Restart" }).click();
await waitUntil(async () => (await readout("Turns")) < 0.1, { timeout: 5000, message: "the restart" });
await play.getByRole("button", { name: "Reset view" }).click();
await play.getByRole("button", { name: "Edit scene" }).click();
await play.waitFor({ state: "detached" });
await shot(page, "play-studio");
await page.getByRole("button", { name: "Try it", exact: true }).click();
await play.waitFor();
await page.setViewportSize({ width: 390, height: 800 });
await page.getByRole("button", { name: /Close|Hide|Collapse/ }).last().click({ timeout: 3000 }).catch(() => {});
await page.waitForTimeout(1200);
await shot(page, "play-phone");

await mcp.close();
await finish(browser);
