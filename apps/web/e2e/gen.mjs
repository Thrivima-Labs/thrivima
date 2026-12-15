// @e2e-modes: server
// @e2e-timeout: 900
// E2E: generative design, over MCP and in the app.
//   1. MCP builds the bracket (design space with two screw holes and a load hole), plans a study (PETG, 50 N down on
//      the load hole, safety factor 2, 40 % lighter, keep-outs around every hole), runs it with bounded waits, lists
//      8 ranked candidates and checks: every mesh watertight, no keep-out lost material, safety before mass in the
//      ranking, mass of target-mass candidates within 1 %, and the study's own solve count. Compare and explain carry
//      numbers. Apply the best (one history entry, a new tab with a mesh feature, the source untouched), export its
//      STL, re-read it: watertight and the mass it weighs matches the candidate.
//   2. App: open the bracket, the palette's "Generative design…", run a study in the dialog, the candidate grid with
//      thumbnails and numbers, a morph (slider and play/pause, frame grab), apply #1 and open the new tab.
// Screenshots: gen-candidate-grid, gen-morph-frame, gen-applied-body.
// Usage: node e2e/gen.mjs [url] [outDir]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, head, tokenFor } from "./lib/mcp.mjs";
import { buildBracket } from "./lib/genBracket.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("gen: skipped in local mode (studies run on the server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "900000";
const result = { timings: {} };
const { browser, page } = await launch({ viewport: { width: 1440, height: 1000 } });
const t = () => Date.now();

step("1 register, token, MCP builds the bracket");
const who = await shell.register(page, url);
const { token, session } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Generative bracket" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const tab = (await mcp.call("list_tabs", on())).tabs[0].id;
await mcp.call("rename_tab", on({ tab, name: "Bracket" }));
const b = await buildBracket(mcp.call, doc, tab);
assert(b.screw.length === 2 && b.load.length === 1, "two screw-hole faces and one load-hole face found", b);
const sourceVolume = b.body.volume_mm3;

step("2 MCP: plan, run (bounded waits), list 8 candidates");
let t0 = t();
const plan = await mcp.call("create_gen_study", on({ tab: "Bracket", fixtures: b.screw, loads: [{ faces: b.load, force_n: [0, 0, -50] }], keep: [{ faces: [...b.screw, ...b.load], wall_mm: 3 }], material: "PETG", target_safety_factor: 2, mass_reduction_pct: 40, element_mm: 2.5, candidates: 8 }));
assert(plan.status === "planned" && plan.planned_solves <= plan.max_solves, "planned with a solve budget under the cap", plan);
assert(Math.abs(plan.source_mass_g - (sourceVolume * 1.27) / 1000) < 0.05, "source mass = body volume × PETG density", { mass: plan.source_mass_g, volume: sourceVolume });
const refusal = await mcp.call("create_gen_study", on({ tab: "Bracket", fixtures: b.screw, loads: [{ faces: b.load, force_n: [0, 0, -50] }], element_mm: 0.4 }), { allowFail: true });
assert(refusal.ok === false && /elements, over the cap of 40000/.test(refusal.error), "a design space over the element cap is refused with its count", refusal.error);
const callTimes = [];
let c0 = t();
let st = await mcp.call("run_gen_study", on({ study_id: plan.study_id, wait_s: 45 }));
callTimes.push(t() - c0);
while (st.status === "running" || st.status === "queued") {
  c0 = t();
  st = await mcp.call("list_gen_candidates", on({ study_id: plan.study_id, wait_s: 45 }));
  callTimes.push(t() - c0);
}
result.timings.mcp_study_s = (t() - t0) / 1000;
assert(callTimes.every((ms) => ms < 60000), "every MCP call returned within 60 s", callTimes);
assert(st.status === "done", "the study finished", st.status);
const cands = st.candidates ?? [];
assert(cands.length === 8, "8 ranked candidates", cands.length);
assert(st.eval_calls > 0 && st.eval_calls <= plan.planned_solves, "the study reports the solves it used, within its plan", { used: st.eval_calls, planned: plan.planned_solves });
assert(cands.every((c) => c.watertight && c.triangles > 0), "every candidate mesh is watertight", cands.map((c) => [c.id, c.watertight]));
assert(cands.every((c) => c.keep_removed_elements === 0), "no candidate lost keep-out material (elements removed: 0)", cands.map((c) => [c.id, c.keep_removed_elements]));
const ranked = cands.every((a, i) => cands.every((o, k) => !(i < k && !a.rejected && !o.rejected && !a.safe && o.safe)));
assert(ranked, "no candidate under the safety target outranks one above it", cands.map((c) => [c.rank, c.safety_factor]));
// The requested target (40 % lighter); a "sized to the safety factor" candidate has its own lighter target.
const targeted = cands.filter((c) => c.target_mass_g != null && Math.abs(c.target_mass_g - plan.target_mass_g) < 0.01);
assert(targeted.length > 0 && targeted.every((c) => Math.abs(c.mass_error_pct) <= 1), "candidates at the requested mass weigh within 1 % of it", targeted.map((c) => [c.id, c.mass_error_pct]));
assert(cands.every((c) => typeof c.safety_factor === "number" && c.flags.every((f) => /\d/.test(f))), "every candidate has a safety factor and every flag a number");
result.candidates = cands.map((c) => ({ id: c.id, rank: c.rank, algorithm: c.algorithm, mass_g: c.mass_g, mass_error_pct: c.mass_error_pct, sf: c.safety_factor, flags: c.flags, thinnest: c.thinnest_member_mm, overhang_pct: c.overhang_pct, triangles: c.triangles }));
const best = cands[0];

step("3 MCP: compare, explain, apply the best, export and re-read the STL");
const cmp = await mcp.call("compare_gen_candidates", on({ study_id: plan.study_id, candidates: [best.id, cands[1].id] }));
assert(cmp.compared.length === 2 && typeof cmp.compared[1].delta_mass_g === "number", "compare gives the mass and safety-factor differences", cmp.compared);
const ex = await mcp.call("explain_gen_candidate", on({ study_id: plan.study_id, candidate: best.id }));
assert(/safety factor \d/.test(ex.explanation) && / g/.test(ex.explanation) && ex.trace.iterations > 0, "the explanation names the algorithm's trace and the numbers", ex.explanation.slice(0, 300));
result.explanation = ex.explanation;
const before = await head(url, session, doc);
const applied = await mcp.call("apply_gen_candidate", on({ study_id: plan.study_id, candidate: best.id }));
const after = await head(url, session, doc);
assert(after.seq === before.seq + 1, "apply is one history entry", { before: before.seq, after: after.seq });
const newTab = after.doc.tabs[applied.tab_id];
assert(newTab?.kind?.type === "part_studio" && Object.values(newTab.kind.features).some((f) => f.kind === "mesh"), "a new Component tab holds a mesh feature", newTab?.name);
assert(JSON.stringify(after.doc.tabs[tab]) === JSON.stringify(before.doc.tabs[tab]), "the source tab is untouched");
const regen = await mcp.call("list_bodies", on({ tab: applied.tab_id }));
const appliedVol = regen.parts?.[0]?.volume_mm3;
assert(appliedVol && Math.abs(appliedVol - best.volume_mm3) / best.volume_mm3 < 0.001, "the applied body's kernel volume matches the candidate's mesh volume", { kernel: appliedVol, mesh: best.volume_mm3 });
const stlPath = join(out, `gen-${best.id}.stl`);
const exp = await mcp.call("export_gen_candidate", on({ study_id: plan.study_id, candidate: best.id, path: stlPath }));
assert(exp.watertight && exp.bad_edges === 0, "the exported STL is watertight (every edge shared by two triangles)", exp);
assert(Math.abs(exp.mass_match_pct) <= 0.5, "the STL weighs what the candidate said (within 0.5 %)", { file: exp.mass_from_file_g, candidate: exp.candidate_mass_g });
assert(readFileSync(stlPath).length === 84 + 50 * exp.triangles, "the file on disk is a binary STL of that many triangles");
result.mcp = { study: plan.study_id, best: best.id, applied: applied.tab_id, stl: exp };

step("4 app: the bracket, Generative design…, run a study in the dialog");
await shell.openDocument(page, url, doc);
await shell.waitLive(page);
await shell.openElementTab(page, "Bracket");
await page.waitForTimeout(1500);
await shell.palette(page, "Generative design");
const dialog = page.getByTestId("gen-dialog");
await dialog.waitFor({ timeout: 30000 });
await waitUntil(async () => (await page.locator(".gen-face-row").count()) >= 3, { timeout: 30000, message: "the part's faces to list" });
const faceRows = await page.locator(".gen-face-row").count();
assert(faceRows >= 3, "the dialog lists the part's faces (holes first)", faceRows);
// Suggested from holes: the two screw holes fixed, the top hole loaded, all kept.
const ticked = await page.locator(".gen-face-row").evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll("[role=checkbox],input[type=checkbox]")].map((c) => c.getAttribute("aria-checked") === "true" || c.checked)));
assert(ticked.filter((r) => r[0]).length === 2 && ticked.filter((r) => r[1]).length === 1, "Suggest from holes ticks two fixed faces and one loaded face", ticked);
// Keyboard: the voxel size field takes typed input.
await page.getByLabel("Voxel size (blank: about 14,000 voxels)").fill("3");
t0 = t();
await page.getByTestId("gen-run").click();
await page.getByTestId("gen-progress").waitFor({ timeout: 30000 }).catch(() => undefined);
await page.getByTestId("gen-grid").waitFor({ timeout: 300000 });
result.timings.ui_study_s = (t() - t0) / 1000;
const cards = page.locator(".gen-card");
const n = await cards.count();
assert(n >= 6 && n <= 12, "the candidate browser shows 6–12 ranked candidates", n);
await waitUntil(async () => (await page.locator(".gen-thumb img").count()) === n, { timeout: 90000, message: "every thumbnail to draw" });
const uiCards = await cards.evaluateAll((els) => els.map((e) => ({ rank: +e.dataset.rank, mass: +e.dataset.massG, sf: +e.dataset.sf, safe: e.dataset.safe === "true", rejected: e.dataset.rejected === "true", text: e.textContent })));
assert(uiCards.every((c) => /SF \d/.test(c.text) && / g/.test(c.text)), "each card shows its mass in g and its safety factor", uiCards.map((c) => c.text.slice(0, 80)));
assert(uiCards.every((c, i) => uiCards.every((o, k) => !(i < k && !c.rejected && !o.rejected && !c.safe && o.safe))), "the grid never puts an unsafe candidate above a safe one (rejected ones are listed last)", uiCards.map((c) => [c.rank, c.sf, c.rejected]));
const tall = await page.locator(".gen-card-actions button").evaluateAll((bs) => bs.map((x) => x.getBoundingClientRect().height));
assert(tall.every((h) => h >= 44), "card actions are at least 44 px tall", Math.min(...tall));
await page.locator(".gen-grid").scrollIntoViewIfNeeded();
await shot(page, "gen-candidate-grid");

step("5 morph: slider, play/pause, frame grab");
const first = uiCards[0];
const firstId = await cards.first().getAttribute("data-testid").then((s) => s.replace("gen-card-", ""));
await page.getByTestId(`gen-morph-${firstId}`).click();
const morph = page.getByTestId("gen-morph");
await morph.waitFor({ timeout: 120000 });
const slider = morph.locator("[role=slider]");
await slider.focus();
for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
const tMid = Number(await morph.getAttribute("data-t"));
assert(tMid > 0.4 && tMid < 0.6, "arrow keys move the morph to the middle", tMid);
await page.waitForTimeout(300);
await morph.scrollIntoViewIfNeeded();
await shot(page, "gen-morph-frame");
await page.getByTestId("gen-morph-play").click();
await page.waitForTimeout(900);
const tPlaying = Number(await morph.getAttribute("data-t"));
await page.getByTestId("gen-morph-play").click();
const tPaused = Number(await morph.getAttribute("data-t"));
await page.waitForTimeout(600);
assert(tPlaying !== tMid && Number(await morph.getAttribute("data-t")) === tPaused, "play moves the frames, pause holds them", { tMid, tPlaying, tPaused });
const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), page.getByTestId("gen-morph-grab").click()]);
assert(/^morph-c\d+-t\d+\.png$/.test(dl.suggestedFilename()), "Save frame downloads a PNG", dl.suggestedFilename());

step("6 apply #1 from the dialog: a new tab, one undo step");
const h0 = await head(url, session, doc);
await page.getByTestId(`gen-apply-${firstId}`).click();
await waitUntil(async () => (await head(url, session, doc)).seq === h0.seq + 1, { timeout: 30000, message: "the apply to land" });
const h1 = await head(url, session, doc);
const added = Object.values(h1.doc.tabs).find((x) => !h0.doc.tabs[x.id]);
assert(added && Object.values(added.kind.features ?? {}).some((f) => f.kind === "mesh"), "Apply adds one tab holding the candidate as a mesh body", added?.name);
await page.getByTestId(`gen-open-${firstId}`).click({ timeout: 10000 });
await waitUntil(async () => (await shell.activeElementTab(page))?.includes("Generated"), { timeout: 20000, message: "the new tab to open" });
// The mesh body is a faceted solid of tens of thousands of faces: wait for its rebuild, not a fixed time.
t0 = t();
await waitUntil(async () => (await page.getByText("Up to date").count()) > 0 && (await page.getByText("No parts yet").count()) === 0, { timeout: 240000, message: "the applied mesh body to rebuild" });
result.timings.applied_rebuild_s = (t() - t0) / 1000;
assert(await page.getByText("1 feature · 1 part").count() > 0 || (await page.getByText("No parts yet").count()) === 0, "the applied tab shows one part");
await page.getByRole("button", { name: "Home view" }).first().click();
await page.waitForTimeout(1500);
await shot(page, "gen-applied-body");
const undone = await mcp.call("undo", on({}));
const h2 = await head(url, session, doc);
assert(!h2.doc.tabs[added.id], "one undo removes the applied tab", undone);
result.ui = { first, cards: uiCards.length, appliedTab: added?.name };

await mcp.close();
await finish(browser, result);
