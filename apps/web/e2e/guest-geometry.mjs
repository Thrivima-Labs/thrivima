// E2E (server mode, GC_GUEST_GEOMETRY on): a signed-out guest builds a solid.
// "Continue as guest" on the sign-in page, a new document in this browser, a
// rectangle on Top, an Extrude: the part appears, built by the server's kernel
// through POST /api/guest/regenerate, and nothing is stored on the server.
// Usage: node e2e/guest-geometry.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
const { url } = args();
const { browser, page } = await launch();
const guestCalls = [];
page.on("response", (r) => r.url().includes("/api/guest/regenerate") && guestCalls.push(r.status()));

step("continue as a guest");
await page.goto(`${url}#/`);
await page.getByRole("button", { name: "Continue as guest" }).click();
const note = page.getByText(/You're a guest/).first();
await note.waitFor({ timeout: 15000 });
// The note changes once the server says it builds guests' solids.
await page.getByText(/this server builds their solids/).first().waitFor({ timeout: 15000 });
await shot(page, "gg1-guest-home");

step("a rectangle on Top, extruded");
// A new browser gets the first-run welcome over the documents page.
const skip = page.getByRole("button", { name: "Skip for now" });
if (await skip.isVisible().catch(() => false)) await skip.click();
await page.getByRole("button", { name: "New document" }).first().click();
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-120, -80], [120, 80]);
await sk.finish(page);
await ps.startFeature(page, "Extrude");
await vp.clickAt(page, 0, 0);
await page.waitForTimeout(800);
await shot(page, "gg2-extrude-preview");
await ps.dialogDone(page);
const parts = await ps.bodies(page, { atLeast: 1 });
await shot(page, "gg3-solid");
assert(parts.length >= 1, "the extrude made a part", parts);
assert(guestCalls.length > 0 && guestCalls.every((s) => s === 200), "the guest endpoint built it", guestCalls);
const offline = await page.getByText("Sketches only").count();
assert(offline === 0, 'no "Sketches only" badge for a guest on this server', offline);

await finish(browser, { parts, guestCalls });
