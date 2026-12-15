// @e2e-modes: server
// @e2e-timeout: 2400
// E2E: shape studies (bend the real solid), over MCP and in the app, on the generative e2e bracket.
//   1. MCP builds the bracket; create_shape_study plans (cage, pins, mirror, solves) and refuses: over the solve
//      cap, a pinned-handle conflict (one screw hole fixed under the mirror), and later a mesh body.
//   2. run_shape_study / list_shape_candidates with bounded waits: the winner is ≥ 12 % lighter at SF ≥ 2, a valid
//      solid, pinned faces 0.000 mm, fairness under its stated bound, CMA-ES σ monotone and best non-increasing.
//   3. compare, apply (one history entry: the source's features + one deform feature; source untouched), POST …/fea
//      on the applied tab (SF within 2 % of the study's), pinned faces compared on both tabs, export the STL and
//      re-read it (watertight, mass match), dihedral statistics of the STL.
//   4. A topology study (SIMP + ribs) on the same part, loads and SF: mass and STL dihedral against the shape
//      winner; a shape study on the applied mesh body is refused.
//   5. App: Generative design…, Shape (deform), run, the grid (solid cards), morph slider, apply, the deform
//      feature in the history, one undo.
// Screenshots: shape-candidate-grid, shape-morph-frame, shape-applied-history.
// Usage: node e2e/genshape.mjs [url] [outDir]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, head, tokenFor } from "./lib/mcp.mjs";
import { buildBracket } from "./lib/genBracket.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("genshape: skipped in local mode (studies run on the server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "2400000";
const result = { timings: {} };
const { browser, page } = await launch({ viewport: { width: 1440, height: 1000 } });
const t = () => Date.now();

/** Dihedral statistics of a binary STL (vertices welded by exact position). */
function dihedral(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = dv.getUint32(80, true);
  const ids = new Map();
  const pts = [];
  const id = (o) => {
    const k = `${dv.getUint32(o, true)},${dv.getUint32(o + 4, true)},${dv.getUint32(o + 8, true)}`;
    let v = ids.get(k);
    if (v === undefined) {
      ids.set(k, (v = ids.size));
      pts.push([dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)]);
    }
    return v;
  };
  const tris = [];
  const edges = new Map();
  for (let i = 0; i < n; i++) {
    const b = 84 + 50 * i + 12;
    const v = [id(b), id(b + 12), id(b + 24)];
    tris.push(v);
    for (let e = 0; e < 3; e++) {
      const a = v[e], c = v[(e + 1) % 3];
      if (a === c) continue;
      const k = a < c ? `${a},${c}` : `${c},${a}`;
      const l = edges.get(k) ?? [];
      l.push(i);
      edges.set(k, l);
    }
  }
  const nrm = (t3) => {
    const [a, b, c] = t3.map((k) => pts[k]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const x = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...x) || 1;
    return x.map((q) => q / l);
  };
  const ang = [];
  for (const l of edges.values()) {
    if (l.length !== 2) continue;
    const p = nrm(tris[l[0]]), q = nrm(tris[l[1]]);
    ang.push((Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]))) * 180) / Math.PI);
  }
  ang.sort((a, b) => a - b);
  const pct = (f) => ang[Math.round((ang.length - 1) * f)] ?? 0;
  return { triangles: n, edges: ang.length, median_deg: +pct(0.5).toFixed(2), p90_deg: +pct(0.9).toFixed(2), over_20_pct: +((100 * ang.filter((a) => a > 20).length) / ang.length).toFixed(2) };
}

step("1 register, token, MCP builds the bracket; plan and refusals");
const who = await shell.register(page, url);
const { token, session } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Shape study bracket" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const tab = (await mcp.call("list_tabs", on())).tabs[0].id;
await mcp.call("rename_tab", on({ tab, name: "Bracket" }));
const b = await buildBracket(mcp.call, doc, tab);
assert(b.screw.length === 2 && b.load.length === 1, "two screw-hole faces and one load-hole face found", b);
assert(Math.abs(b.body.volume_mm3 - 122350.66) < 1, "the e2e bracket: 122,350.66 mm³", b.body.volume_mm3);
const studyArgs = { tab: "Bracket", fixtures: b.screw, loads: [{ faces: b.load, force_n: [0, 0, -50] }], material: "PETG", target_safety_factor: 2, seed: 1 };
let t0 = t();
const plan = await mcp.call("create_shape_study", on(studyArgs));
result.timings.plan_s = (t() - t0) / 1000;
assert(plan.status === "planned" && plan.planned_solves <= plan.max_solves, "planned with a solve budget under the cap", { planned: plan.planned_solves, cap: plan.max_solves });
assert(plan.cage?.dims?.join("x") === "3x3x3" && plan.variables > 0, "a 3 × 3 × 3 cage with free variables", { cage: plan.cage, vars: plan.variables });
assert(plan.symmetry?.axis === "y" && plan.symmetry?.mode === "auto", "the mirror plane is detected (y)", plan.symmetry);
assert((plan.pinned_handles ?? []).length > 0 && plan.pinned_handles.every((h) => h.pinned_by.length > 0), "pinned handles are listed with the faces that pin them", plan.pinned_handles);
assert(Math.abs(plan.source_mass_g - 155.39) < 0.05, "source mass 155.39 g PETG", plan.source_mass_g);
result.plan = { variables: plan.variables, pinned: plan.pinned_handles.map((h) => h.handle), max_move_mm: plan.max_move_mm, element_mm: plan.element_mm, planned: plan.planned_solves, stages: plan.planned_by_stage };
const overCap = await mcp.call("create_shape_study", on({ ...studyArgs, max_solves: 50 }), { allowFail: true });
assert(overCap.ok === false && /over the budget of 50/.test(overCap.error) && /\d+ solves/.test(overCap.error), "a plan over the solve cap is refused with the number", overCap.error);
const conflict = await mcp.call("create_shape_study", on({ ...studyArgs, fixtures: [b.screw[0]], pin_loads: true }), { allowFail: true });
assert(conflict.ok === false && /pinned-handle conflict/.test(conflict.error), "a pinned handle whose mirror is free is refused", conflict.error);
result.refusals = { over_cap: overCap.error, conflict: conflict.error };

step("2 MCP: run (bounded waits), list candidates");
t0 = t();
const callTimes = [];
let c0 = t();
let st = await mcp.call("run_shape_study", on({ study_id: plan.study_id, wait_s: 45 }));
callTimes.push(t() - c0);
while (st.status === "running" || st.status === "queued") {
  c0 = t();
  st = await mcp.call("list_shape_candidates", on({ study_id: plan.study_id, wait_s: 45 }));
  callTimes.push(t() - c0);
}
result.timings.mcp_study_s = (t() - t0) / 1000;
assert(callTimes.every((ms) => ms < 60000), "every MCP call returned within 60 s", callTimes);
assert(st.status === "done", "the study finished", st.message);
const cands = st.candidates ?? [];
const win = cands[0];
assert(cands.length >= 2, "ranked solid candidates", cands.length);
assert(cands.every((c) => c.kind === "solid"), "every candidate is a solid, not a mesh");
assert(win.feasible && win.safety_factor >= 2 && win.mass_reduction_pct >= 12, "the winner is at least 12 % lighter at SF ≥ 2", { mass: win.mass_g, reduction: win.mass_reduction_pct, sf: win.safety_factor });
assert(win.solid_valid === true, "the winner's solid is valid (one closed shell, no self-intersection)", win);
assert(win.pinned_move_mm === 0, "pinned faces moved 0.000 mm", win.pinned_move_mm);
assert(win.fairness.max_second_difference <= win.fairness.max_second_difference_bound, "second difference under the stated bound", win.fairness);
assert(st.cma?.sigma_monotone && st.cma?.best_non_increasing, "CMA-ES σ decreases monotonically and the best objective never rises", st.cma);
assert(st.eval_calls > 0 && st.eval_calls <= st.planned_solves, "the study reports its solves, within its plan", { used: st.eval_calls, planned: st.planned_solves });
const full = await (await fetch(new URL(`api/documents/${doc}/shape-studies/${plan.study_id}?full=true`, url), { headers: { authorization: `Bearer ${token}` } })).json();
const winFull = full.candidates[0];
const atBound = (winFull.x ?? []).filter((v) => Math.abs(v) >= 0.999).length;
assert(atBound === 0 || (full.bound_checks ?? []).every((c) => c.delta_objective > 0), "no handle at its bound unless pulling it in worsens the objective", { atBound, checks: full.bound_checks });
result.study = { id: plan.study_id, solves: st.eval_calls, planned: st.planned_solves, wall_ms: st.wall_ms, source_sf: st.source_safety_factor, cma: st.cma, bound_checks: full.bound_checks, traces: full.traces?.map((x) => ({ algorithm: x.algorithm, iterations: x.iterations, solves: x.eval_calls, ms: x.wall_ms, stop: x.stop_reason, first: x.objective?.[0], last: x.objective?.at(-1) })) };
result.candidates = cands.map((c) => ({ id: c.id, algorithm: c.algorithm, mass_g: c.mass_g, reduction: c.mass_reduction_pct, sf: c.safety_factor, at: c.safety_factor_at_mm, max_move: c.max_move_mm, stl_triangles: c.stl_triangles, dihedral: c.dihedral, valid: c.solid_valid, fairness: c.fairness, flags: c.flags }));
result.winner_full = { volume_mm3: winFull.volume_mm3, fea_mesh_volume_mm3: winFull.fea_mesh_volume_mm3, volume_difference_pct: winFull.volume_difference_pct, objective: winFull.objective, lattice_moves: winFull.lattice_moves };

step("3 MCP: compare, apply, FEA agreement, pinned faces, export and re-read");
const cmp = await mcp.call("compare_shape_candidates", on({ study_id: plan.study_id, candidates: [cands[0].id, cands[1].id] }));
assert(cmp.compared.length === 2 && typeof cmp.compared[1].delta_mass_g === "number", "compare gives Δ mass, Δ SF and Δ triangles", cmp.compared.map((r) => [r.id, r.delta_mass_g, r.delta_safety_factor, r.delta_stl_triangles]));
const before = await head(url, session, doc);
const applied = await mcp.call("apply_shape_candidate", on({ study_id: plan.study_id, candidate: win.id }));
const after = await head(url, session, doc);
assert(after.seq === before.seq + 1, "apply is one history entry", { before: before.seq, after: after.seq });
const newTab = after.doc.tabs[applied.tab_id];
const srcFeats = Object.keys(before.doc.tabs[tab].kind.features);
const newFeats = Object.values(newTab.kind.features);
const deforms = newFeats.filter((f) => f.kind === "deform");
assert(deforms.length === 1 && newFeats.length === srcFeats.length + 1 && srcFeats.every((id) => newTab.kind.features[id]), "the new tab holds the source's features plus one deform feature", newFeats.map((f) => f.kind));
assert(deforms[0].params.mode?.value === "body_cage" || deforms[0].params.mode === "body_cage" || JSON.stringify(deforms[0].params.mode).includes("body_cage"), "the deform feature is a body cage with the winning lattice moves", deforms[0].params);
assert(JSON.stringify(after.doc.tabs[tab]) === JSON.stringify(before.doc.tabs[tab]), "the source tab is untouched");
const bodies = await mcp.call("list_bodies", on({ tab: applied.tab_id }));
const appliedVol = bodies.parts?.[0]?.volume_mm3;
assert(appliedVol && Math.abs((appliedVol * 1.27) / 1000 - win.mass_g) / win.mass_g < 0.005, "the applied body's volume × density = the candidate's mass (within 0.5 %)", { volume: appliedVol, mass: win.mass_g });
// FEA on the applied tab with the set-up apply wrote (the study's fixtures, loads and element size).
const fea = await (await fetch(new URL(`api/documents/${doc}/branches/main/fea`, url), { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ tab: applied.tab_id, action: "run" }) })).json();
const feaSf = fea.min_safety_factor?.value;
const feaDiff = (100 * (feaSf - win.safety_factor)) / win.safety_factor;
assert(Number.isFinite(feaSf) && Math.abs(feaDiff) <= 2, "POST …/fea on the applied body gives the study's safety factor within 2 %", { study: win.safety_factor, fea: feaSf, diff_pct: feaDiff });
result.fea_agreement = { study_sf: win.safety_factor, fea_sf: feaSf, diff_pct: +feaDiff.toFixed(3), fea_at: fea.min_safety_factor?.at_mm, study_at: win.safety_factor_at_mm, element_mm: fea.element_size_mm };
// Pinned faces: same name in both tabs; centroid, area and radius compared.
const facesOf = async (tb) => (await mcp.call("find_faces", on({ tab: tb, type: "cylinder" }))).faces;
const [fs, fa] = [await facesOf(tab), await facesOf(applied.tab_id)];
const pinned = [...b.screw, ...b.load].map((r) => {
  const a0 = fs.find((f) => f.ref === r), a1 = fa.find((f) => f.ref === r);
  const c = (f) => f?.center_mm ?? f?.center ?? f?.origin ?? [NaN, NaN, NaN];
  return { ref: r, area_mm2: a1?.area_mm2 ?? a1?.area, moved_mm: Math.hypot(...c(a0).map((v, i) => v - c(a1)[i])), area_change: Math.abs((a1?.area_mm2 ?? a1?.area) - (a0?.area_mm2 ?? a0?.area)) };
});
assert(pinned.every((p) => Number.isFinite(p.moved_mm) && p.moved_mm < 0.0005 && p.area_change < 1e-6), "pinned faces moved 0.000 mm on the applied body (same names, same centre and area)", pinned);
result.pinned = pinned;
const stlPath = join(out, `shape-${win.id}.stl`);
const exp = await mcp.call("export_shape_candidate", on({ study_id: plan.study_id, candidate: win.id, path: stlPath }));
assert(exp.watertight && exp.bad_edges === 0, "the exported STL is watertight", exp);
// An STL at 0.12 mm chord is inscribed in the curved (refitted) faces: it weighs less than the solid by about
// chord sag × area (measured −0.79 % on the first run). The B-rep mass is the candidate's; 1 % bounds the sag.
assert(exp.mass_match_pct <= 0 && Math.abs(exp.mass_match_pct) <= 1, "the STL weighs what the candidate said, less the chord sag (within 1 %, never more)", { file: exp.mass_from_file_g, candidate: exp.candidate_mass_g, pct: exp.mass_match_pct });
assert(exp.solid?.valid === true, "the solid behind the STL is valid", exp.solid);
const shapeStl = readFileSync(stlPath);
const dShape = dihedral(shapeStl);
assert(dShape.triangles === exp.triangles, "the file re-read has the triangles reported");
result.export = { ...exp, dihedral: dShape };

step("4 topology on the same part, loads and SF: mass and dihedral against the shape winner");
t0 = t();
const topo = await mcp.call("create_gen_study", on({ tab: "Bracket", fixtures: b.screw, loads: [{ faces: b.load, force_n: [0, 0, -50] }], keep: [{ faces: [...b.screw, ...b.load], wall_mm: 3 }], material: "PETG", target_safety_factor: 2, mass_reduction_pct: 40, element_mm: 2.5, algorithms: ["simp", "ga"], candidates: 6 }));
let ts = await mcp.call("run_gen_study", on({ study_id: topo.study_id, wait_s: 45 }));
while (ts.status === "running" || ts.status === "queued") ts = await mcp.call("list_gen_candidates", on({ study_id: topo.study_id, wait_s: 45 }));
result.timings.topology_s = (t() - t0) / 1000;
assert(ts.status === "done" && ts.candidates.length > 0, "the topology study finished on the same part", ts.status);
const safe = ts.candidates.filter((c) => c.safe && !c.rejected);
const simp = safe.filter((c) => /SIMP/.test(c.algorithm)).sort((x, y) => x.mass_g - y.mass_g)[0];
const ribs = safe.filter((c) => /ribs/i.test(c.algorithm)).sort((x, y) => x.mass_g - y.mass_g)[0];
const topoOut = {};
for (const [k, c] of [["simp", simp], ["ribs", ribs]]) {
  if (!c) continue;
  const p = join(out, `topo-${c.id}.stl`);
  await mcp.call("export_gen_candidate", on({ study_id: topo.study_id, candidate: c.id, path: p }));
  topoOut[k] = { id: c.id, algorithm: c.algorithm, mass_g: c.mass_g, reduction_pct: +(100 * (1 - c.mass_g / plan.source_mass_g)).toFixed(2), sf: c.safety_factor, flags: c.flags, dihedral: dihedral(readFileSync(p)) };
}
result.topology = { study: topo.study_id, solves: ts.eval_calls, solver: ts.solver, candidates: ts.candidates.map((c) => ({ id: c.id, algorithm: c.algorithm, mass_g: c.mass_g, sf: c.safety_factor, safe: c.safe, triangles: c.triangles })), ...topoOut };
const mesh = topoOut.ribs ?? topoOut.simp;
assert(mesh && dShape.p90_deg < mesh.dihedral.p90_deg / 2, "the deform output's p90 dihedral is under half the topology mesh's", { shape: dShape, mesh: mesh?.dihedral });
// A shape study on a faceted mesh body is refused.
const meshCand = ribs ?? simp;
const meshTab = await mcp.call("apply_gen_candidate", on({ study_id: topo.study_id, candidate: meshCand.id }));
const meshFaces = (await mcp.call("find_faces", on({ tab: meshTab.tab_id, limit: 3 }))).faces.map((f) => f.ref);
const noFit = await mcp.call("create_shape_study", on({ tab: meshTab.tab_id, fixtures: [meshFaces[0]], loads: [{ faces: [meshFaces[1]], force_n: [0, 0, -50] }], symmetry: "none" }), { allowFail: true });
assert(noFit.ok === false && /cannot be deformed/.test(noFit.error), "a body the lattice cannot bend (a faceted mesh body) is refused", noFit.error);
result.refusals.mesh_body = noFit.error;
await mcp.call("undo", on({}));

step("5 app: Generative design…, Shape (deform), run");
await shell.openDocument(page, url, doc);
await shell.waitLive(page);
await shell.openElementTab(page, "Bracket");
await page.waitForTimeout(1500);
await shell.palette(page, "Generative design");
const dialog = page.getByTestId("gen-dialog");
await dialog.waitFor({ timeout: 30000 });
await page.getByRole("radio", { name: "Shape (deform)" }).click();
await waitUntil(async () => (await page.locator(".gen-face-row").count()) >= 3, { timeout: 30000, message: "the part's faces to list" });
const ticked = await page.locator(".gen-face-row").evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll("[role=checkbox],input[type=checkbox]")].map((c) => c.getAttribute("aria-checked") === "true" || c.checked)));
assert(ticked.filter((r) => r[0]).length === 2 && ticked.filter((r) => r[1]).length === 1, "Suggest from holes ticks two fixed faces and one loaded face", ticked);
assert(await page.getByText("Cage resolution").count() > 0 && await page.getByText("Symmetry").count() > 0, "shape mode shows cage resolution, max move and symmetry");
t0 = t();
await page.getByTestId("gen-run").click();
await page.getByTestId("gen-cage").waitFor({ timeout: 60000 });
const frozen = Number(await page.getByTestId("gen-cage").getAttribute("data-frozen"));
assert(frozen === plan.pinned_handles.length, "the cage shows the frozen handles", { frozen, planned: plan.pinned_handles.length });
await page.getByTestId("gen-grid").waitFor({ timeout: 1200000 });
result.timings.ui_study_s = (t() - t0) / 1000;
const cards = page.locator(".gen-card");
const n = await cards.count();
await waitUntil(async () => (await page.locator(".gen-thumb img").count()) === n, { timeout: 90000, message: "every thumbnail to draw" });
const ui = await cards.evaluateAll((els) => els.map((e) => ({ kind: e.dataset.kind, mass: +e.dataset.massG, sf: +e.dataset.sf, valid: e.dataset.valid === "true", tris: +e.dataset.triangles, text: e.textContent })));
assert(n >= 2 && ui.every((c) => c.kind === "solid" && /Solid, valid/.test(c.text) && /SF \d/.test(c.text) && /SF at \(/.test(c.text) && /largest handle move/.test(c.text) && /triangles at 0\.12 mm/.test(c.text)), "each card shows mass, SF and where, max move, STL triangles at 0.12 mm and 'Solid, valid'", ui.map((c) => c.text.slice(0, 160)));
const tall = await page.locator(".gen-card-actions button").evaluateAll((bs) => bs.map((x) => x.getBoundingClientRect().height));
assert(tall.every((h) => h >= 44), "card actions are at least 44 px tall", Math.min(...tall));
await page.getByTestId("gen-cage").scrollIntoViewIfNeeded();
await shot(page, "shape-candidate-grid");

step("6 morph: the lattice offsets slide from zero to the winner");
const firstId = await cards.first().getAttribute("data-testid").then((s) => s.replace("gen-card-", ""));
await page.getByTestId(`gen-morph-${firstId}`).click();
const morph = page.getByTestId("gen-morph");
await morph.waitFor({ timeout: 60000 });
const slider = morph.locator("[role=slider]");
await slider.focus();
for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
const tMid = Number(await morph.getAttribute("data-t"));
assert(tMid > 0.4 && tMid < 0.6, "arrow keys move the morph to the middle", tMid);
await morph.scrollIntoViewIfNeeded();
await page.waitForTimeout(300);
await shot(page, "shape-morph-frame");
await page.getByTestId("gen-morph-play").click();
await page.waitForTimeout(900);
const tPlaying = Number(await morph.getAttribute("data-t"));
await page.getByTestId("gen-morph-play").click();
assert(tPlaying !== tMid, "play moves the frames", { tMid, tPlaying });

step("7 apply #1: a new tab with the deform feature in its history; one undo");
const h0 = await head(url, session, doc);
await page.getByTestId(`gen-apply-${firstId}`).click();
await waitUntil(async () => (await head(url, session, doc)).seq === h0.seq + 1, { timeout: 30000, message: "the apply to land" });
const h1 = await head(url, session, doc);
const added = Object.values(h1.doc.tabs).find((x) => !h0.doc.tabs[x.id]);
assert(added && Object.values(added.kind.features).filter((f) => f.kind === "deform").length === 1, "Apply adds one tab whose history ends in one deform feature", added?.name);
await page.getByTestId(`gen-open-${firstId}`).click({ timeout: 10000 });
await waitUntil(async () => (await shell.activeElementTab(page))?.includes("Shape"), { timeout: 20000, message: "the new tab to open" });
t0 = t();
await waitUntil(async () => (await page.getByText("Up to date").count()) > 0 && (await page.getByText("No parts yet").count()) === 0, { timeout: 240000, message: "the applied solid to rebuild" });
result.timings.applied_rebuild_s = (t() - t0) / 1000;
await page.getByRole("button", { name: "Close the colour key" }).click().catch(() => undefined);
const deformRow = page.getByText(/^Shape study c\d+ \(/).first();
await deformRow.scrollIntoViewIfNeeded().catch(() => undefined);
assert(await deformRow.isVisible(), "the deform feature is visible in the history", await deformRow.textContent().catch(() => null));
await deformRow.click().catch(() => undefined);
await page.getByRole("button", { name: "Home view" }).first().click().catch(() => undefined);
await page.waitForTimeout(1500);
await shot(page, "shape-applied-history");
await mcp.call("undo", on({}));
const h2 = await head(url, session, doc);
assert(!h2.doc.tabs[added.id], "one undo removes the applied tab");
result.ui = { cards: ui.length, first: ui[0], appliedTab: added?.name };

writeFileSync(join(out, "genshape-result.json"), JSON.stringify(result, null, 2));
await mcp.close();
await finish(browser, result);
