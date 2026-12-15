// E2E (R7-I): manufacturability built and fixed only through MCP, then opened in the app.
//   1. Through MCP (lib/dfmShowcase.mjs): a moulded cover (0° walls, 0.6 mm shell, ABS) and a milled plate (R1 pocket
//      corners, aluminium), each part declaring its process with set_dfm_profile.
//   2. list_dfm_checks: six processes, every rule cited. run_dfm: draft, wall, sharp corner and inside-corner issues with
//      measured against limit and fix plans; a waiver greys one and stops it counting; unwaive brings it back.
//   3. apply_dfm_fix all: one batch op (one undo step); run_dfm again is clean.
//   4. In the app: the Manufacturability badge and panel say what run_dfm says (clean), and after an Undo in the app
//      both show run_dfm's first counts again.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/dfm-mcp.mjs [url] [outDir] [serverLog]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, head, tokenFor } from "./lib/mcp.mjs";
import { buildDfmShowcase, byCheck } from "./lib/dfmShowcase.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("dfm-mcp: skipped in local mode (the MCP server needs a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token, session } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);

step("2 MCP builds the showcase and checks it");
const t0 = Date.now();
const s = await buildDfmShowcase(mcp, assert);
const cat = await mcp.call("list_dfm_checks", s.on({ tab: s.tab }));
assert(cat.processes.length === 6 && cat.checks.length >= 26, "list_dfm_checks: six processes and their checks", cat.processes.map((p) => p.id));
assert(cat.packs.every((p) => p.rules.every((r) => r.source?.title)), "every rule has a source");
assert(cat.studio.made_by[s.housing] === "injection_molding" && cat.studio.made_by[s.plate] === "cnc_milling", "the profile has each part's process", cat.studio.made_by);
const first = await mcp.call("run_dfm", s.on({ tab: s.tab }));
const counts = byCheck(first);
result.first = { summary: first.summary, counts, timings: first.timings_ms };
assert(counts["im.draft"] === 8, "8 walls below 0.5° of draft", counts);
assert(counts["im.wall"] >= 8, "the 0.6 mm walls are under ABS's 1.143 mm", counts);
assert(counts["cnc.corner"] === 4, "4 pocket corners R1 < R3 (Ø6 cutter)", counts);
const draft = first.issues.find((i) => i.check === "im.draft");
assert(draft.measured === 0 && draft.limit === 0.5 && draft.unit === "deg" && draft.severity === "error" && draft.source.publisher === "Protolabs", "draft issue: 0° against 0.5°, Protolabs", draft);
const wall = first.issues.find((i) => i.check === "im.wall" && i.rule.endsWith("wall_min"));
assert(Math.abs(wall.measured - 0.6) < 2e-3 && wall.limit === 1.143, "wall issue: 0.6 mm against 1.143 mm", wall);
const corner = first.issues.find((i) => i.check === "cnc.corner");
assert(corner.measured === 1 && corner.limit === 3 && corner.fix_plans[0]?.kind === "set_param", "corner issue: R1 against R3, fixed by the fillet's radius", corner);
assert(first.issues.every((i) => /^dfm-[0-9a-f]{12}$/.test(i.id)), "stable issue ids");
const again = await mcp.call("run_dfm", s.on({ tab: s.tab }));
assert(JSON.stringify(again.issues.map((i) => i.id)) === JSON.stringify(first.issues.map((i) => i.id)), "the same ids on a second run");
// Comparison: which process suits the plate?
const matrix = await mcp.call("run_dfm", s.on({ tab: s.tab, parts: [s.plate], processes: ["cnc_milling", "fdm", "injection_molding"] }));
assert(matrix.matrix?.length === 3, "a comparison matrix for three processes", matrix.matrix);
result.matrix = matrix.matrix;

step("3 waive, unwaive, fix all");
const sharp = first.issues.find((i) => i.check === "im.corner");
const w = await mcp.call("waive_dfm_issue", s.on({ tab: s.tab, issue: sharp.id, reason: "Polished corner, approved by tooling" }));
assert(w.waived === true, "waived", w);
const afterWaive = await mcp.call("run_dfm", s.on({ tab: s.tab }));
assert(afterWaive.summary.waived === 1 && afterWaive.summary.warnings === first.summary.warnings - 1, "the waived issue no longer counts", afterWaive.summary);
assert(afterWaive.issues.find((i) => i.id === sharp.id).waiver.reason === "Polished corner, approved by tooling", "the waiver keeps its reason");
await mcp.call("unwaive_dfm_issue", s.on({ tab: s.tab, issue: sharp.id }));
const seqBefore = (await head(url, session, s.doc)).seq;
const fix = await mcp.call("apply_dfm_fix", s.on({ tab: s.tab, all: true }));
const seqAfter = (await head(url, session, s.doc)).seq;
result.fix = { applied: fix.applied.map((a) => a.label), rolled_back: fix.rolled_back, before: fix.before, after: fix.after };
assert(seqAfter === seqBefore + 1, "apply_dfm_fix is one change (one undo step)", { seqBefore, seqAfter });
assert(fix.applied.some((a) => /Draft 2°/.test(a.label)) && fix.applied.some((a) => /Shell thickness/.test(a.label)) && fix.applied.some((a) => /radius 3\.2 mm/.test(a.label)), "fixes edit the driving parameters", fix.applied);
const clean = await mcp.call("run_dfm", s.on({ tab: s.tab }));
result.after = { summary: clean.summary, counts: byCheck(clean) };
assert(clean.summary.errors === 0 && clean.summary.warnings === 0, "run_dfm after the fixes is clean", clean.issues.map((i) => i.title));
result.mcp = { calls: mcp.stats.calls, ms: Date.now() - t0 };

step("4 the app shows the same");
await shell.openDocument(page, url, s.doc);
await shell.waitLive(page);
await ps.bodies(page, { atLeast: 2 });
// The badge is ambient: a part declares its process, so the app checks without the panel open.
const toolbar = page.getByRole("toolbar", { name: "Component tools" });
const badge = page.locator(".ps-dfm-split .ps-dfm-badge");
await waitUntil(async () => (await badge.count()) > 0, { timeout: 30000, message: "the toolbar badge" });
const clean0 = await badge.getAttribute("class");
assert(/is-pass/.test(clean0) && !(await badge.innerText()).trim(), "the toolbar badge is a tick with no count, as run_dfm is clean", clean0);
const partBadges = await page.locator(".ps-part .ps-dfm-badge.is-pass").count();
assert(partBadges === 2, "both parts in the Parts list carry a clean badge", partBadges);
// The panel: its summary is run_dfm's.
await toolbar.getByRole("button", { name: "Check manufacturability", exact: true }).click();
const panel = page.getByRole("region", { name: "Manufacturability", exact: true });
await panel.waitFor();
const want = `No issues · ${clean.summary.passed} passed`;
await waitUntil(async () => (await panel.locator(".ps-dfm-summary").innerText()).startsWith(want), { timeout: 60000, message: want });
result.app = { summary: await panel.locator(".ps-dfm-summary").innerText() };
assert(true, "the panel's summary is run_dfm's", result.app);
await shot(page, "dfm-mcp-app");
// Undo the fixes in the app: the issues run_dfm found at first come back, in the panel and on the badge.
await page.locator(".studio-view canvas").first().click({ position: { x: 30, y: 30 } });
await page.keyboard.press("Control+z");
const before = `${first.summary.errors} errors, ${first.summary.warnings} warnings`;
await waitUntil(async () => (await panel.locator(".ps-dfm-summary").innerText()).startsWith(before), { timeout: 60000, message: before });
assert((await badge.innerText()).trim() === String(first.summary.errors), "after Undo the badge counts run_dfm's first errors", await badge.innerText());
const again2 = await mcp.call("run_dfm", s.on({ tab: s.tab }));
assert(again2.summary.errors === first.summary.errors && again2.summary.warnings === first.summary.warnings, "run_dfm agrees with the app after the Undo", again2.summary);
result.afterUndo = { app: await panel.locator(".ps-dfm-summary").innerText(), mcp: again2.summary };
await shot(page, "dfm-mcp-app-undo");
result.ok = true;
writeFileSync(join(out, "dfm-mcp.json"), JSON.stringify(result, null, 2));
await mcp.close();
await finish(browser, result);
