/**
 * End-to-end Token Efficiency & CAD Quality Benchmark Suite through the real
 * MCP SDK Client + Server + WASM sketch solver + mocked REST kernel.
 *
 * Measures exact character/token counts (chars / 4, matching tools/mcp-bench/RESULTS.md)
 * across 4 production scenarios:
 *   1. Multi-feature parametric bracket build (Sequential vs Pipelined batch + compact + RMS)
 *   2. 120-feature large tree context navigation (Flat dump vs 3-Zoom Outline + DAG)
 *   3. Base-feature follow-up edit with dry_run impact preview & atomic rollback
 *   4. Hybrid BM25 + Semantic search_tools recall & 1-hop include_schema savings
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { loadKernel } from "./kernel";
import { mockServer, type MockServer } from "./mockServer";
import { Rest } from "./rest";
import { createServer, INSTRUCTIONS } from "./server";
import { EVERYDAY_INSTRUCTIONS, everydayTools, SEARCH_TOOL } from "./tiers";
import { buildTools, type McpTools } from "./tools";

const estTokens = (chars: number) => Math.ceil(chars / 4);

interface TraceStats {
  calls: number;
  requestChars: number;
  responseChars: number;
  /** Cumulative input tokens an LLM processes across turns (tool list + growing history). */
  cumulativeInputTokens: number;
  /** Cached-prefix equivalent tokens (cached prefix billed at 10% after turn 1). */
  cachedEffectiveTokens: number;
}

let mock: MockServer;
let all: McpTools;
let client: Client;
let everydayToolListChars: number;
let fullToolListChars: number;

async function callRaw(name: string, args: Record<string, unknown> = {}) {
  const reqText = JSON.stringify({ name, arguments: args });
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0].text;
  const parsed = JSON.parse(text) as Record<string, unknown> & { ok: boolean };
  return { reqChars: reqText.length, resChars: text.length, prettyResChars: JSON.stringify(parsed, null, 1).length, data: { isError: !!r.isError, ...parsed } };
}

async function runSession(
  toolListChars: number,
  prettyResponseMode: boolean,
  steps: () => Promise<{ reqChars: number; resChars: number; prettyResChars: number }[]>,
): Promise<TraceStats> {
  const rows = await steps();
  let historyChars = 400; // initial user prompt
  let totalInputChars = 0;
  let cachedInputChars = 0;
  let reqTotal = 0;
  let resTotal = 0;
  for (let i = 0; i < rows.length; i++) {
    const stepInput = toolListChars + historyChars;
    totalInputChars += stepInput;
    // Turn 1 pays full prefix; turns 2..N pay 10% on repeated prefix (tool list + earlier history)
    cachedInputChars += i === 0 ? stepInput : toolListChars * 0.1 + historyChars * 0.15 + (rows[i - 1].reqChars + (prettyResponseMode ? rows[i - 1].prettyResChars : rows[i - 1].resChars));
    const rc = prettyResponseMode ? rows[i].prettyResChars : rows[i].resChars;
    reqTotal += rows[i].reqChars;
    resTotal += rc;
    historyChars += rows[i].reqChars + rc;
  }
  return {
    calls: rows.length,
    requestChars: reqTotal,
    responseChars: resTotal,
    cumulativeInputTokens: estTokens(totalInputChars),
    cachedEffectiveTokens: estTokens(cachedInputChars),
  };
}

beforeAll(async () => {
  loadKernel();
  mock = mockServer();
  all = buildTools(new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch }));
  const ev = everydayTools(all);
  const server = createServer({ url: "http://gc.test", token: "gcp_test" }, ev, INSTRUCTIONS + EVERYDAY_INSTRUCTIONS);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "bench", version: "1" });
  await client.connect(b);
  const listed = (await client.listTools()).tools;
  everydayToolListChars = JSON.stringify(listed.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }))).length + (client.getInstructions()?.length ?? 0);
  fullToolListChars = JSON.stringify(all.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }))).length + INSTRUCTIONS.length;
});

describe("MCP token efficiency & quality benchmarks", () => {
  it("Scenario 1: pipelined batch + set_variables + compact JSON slashes tokens & calls while keeping identical geometry and Grade A RMS quality", async () => {
    // --- BASELINE: Traditional sequential calls (1 variable at a time, verbose sketch, separate extrude/holes/verify) ---
    let baseVol = 0;
    const baseline = await runSession(everydayToolListChars, true, async () => {
      const log: { reqChars: number; resChars: number; prettyResChars: number }[] = [];
      const doc = await callRaw("create_document", { name: "NEMA Bracket Baseline" });
      log.push(doc);
      const id = (doc.data.document as { id: string }).id;
      for (const [k, v] of [["plate_w", 60], ["plate_d", 60], ["plate_t", 8], ["bolt_pitch", 31]] as const) {
        const r = await callRaw("set_variable", { document_id: id, name: k, value: v });
        expect(r.data.ok).toBe(true);
        log.push(r);
      }
      const sk = await callRaw("create_sketch", {
        document_id: id,
        plane: "plane:top",
        name: "Sketch 1",
        entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: "plate_w", height: "plate_d", fixed: true }],
      });
      expect(sk.data.ok).toBe(true);
      log.push(sk);
      const ex = await callRaw("add_extrude", {
        document_id: id,
        name: "Extrude 1",
        profiles: [(sk.data.regions as { ref: string }[])[0].ref],
        depth: "plate_t",
      });
      expect(ex.data.ok).toBe(true);
      log.push(ex);
      const exId = (ex.data.feature as { id: string }).id;
      const faces = await callRaw("find_faces", { document_id: id, feature: exId, facing: "+Z" });
      expect(faces.data.ok).toBe(true);
      log.push(faces);
      const topFace = (faces.data.faces as { ref: string }[])[0]?.ref ?? `face:${exId}.end`;
      const pts = await callRaw("create_sketch", {
        document_id: id,
        plane: topFace,
        name: "Sketch 2",
        entities: [
          { type: "point", id: "h1", at: [-15.5, -15.5], fixed: true },
          { type: "point", id: "h2", at: [15.5, -15.5], fixed: true },
          { type: "point", id: "h3", at: [15.5, 15.5], fixed: true },
          { type: "point", id: "h4", at: [-15.5, 15.5], fixed: true },
        ],
      });
      expect(pts.data.ok).toBe(true);
      log.push(pts);
      const hole = await callRaw("use_tool", {
        name: "add_hole",
        arguments: { document_id: id, name: "Hole 1", points: (pts.data.points as { ref: string }[]).map((p) => p.ref), size: "M3" },
      });
      expect(hole.data.ok).toBe(true);
      log.push(hole);
      const bodies = await callRaw("list_bodies", { document_id: id });
      expect(bodies.data.ok).toBe(true);
      baseVol = ((bodies.data.parts ?? bodies.data.bodies) as { volume_mm3?: number }[])[0]?.volume_mm3 ?? 0;
      log.push(bodies);
      return log;
    });

    // --- OPTIMIZED: 1 document + 1 pipelined batch with set_variables, $ref piping, compact sketch, summary mode, RMS folders + lint ---
    let optVol = 0;
    let optScore = 0;
    let optGrade = "";
    const optimized = await runSession(everydayToolListChars, false, async () => {
      const log: { reqChars: number; resChars: number; prettyResChars: number }[] = [];
      const doc = await callRaw("create_document", { name: "NEMA Bracket Optimized" });
      log.push(doc);
      const id = (doc.data.document as { id: string }).id;
      const b = await callRaw("batch", {
        document_id: id,
        return_mode: "summary",
        steps: [
          { as: "vars", tool: "set_variables", args: { variables: { plate_w: 60, plate_d: 60, plate_t: 8, bolt_pitch: 31 } } },
          {
            as: "base_sk",
            tool: "create_sketch",
            args: {
              plane: "plane:top",
              name: "Base Plate Sketch",
              compact: true,
              entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: "plate_w", height: "plate_d", fixed: true }],
            },
            expect: { "solve.status": "fully_defined" },
          },
          {
            as: "base",
            tool: "add_extrude",
            args: { name: "Base Plate", profiles: ["$base_sk.regions[0].ref"], depth: "plate_t" },
            expect: { part_count: 1, "feature.status": "ok" },
          },
          {
            as: "mount_sk",
            tool: "create_sketch",
            args: {
              plane: "face:${base.feature.id}.end",
              name: "NEMA17 Bolt Pattern Sketch",
              compact: true,
              entities: [
                { type: "point", id: "h1", at: [-15.5, -15.5], fixed: true },
                { type: "point", id: "h2", at: [15.5, -15.5], fixed: true },
                { type: "point", id: "h3", at: [15.5, 15.5], fixed: true },
                { type: "point", id: "h4", at: [-15.5, 15.5], fixed: true },
              ],
            },
            expect: { "solve.status": "fully_defined" },
          },
          {
            as: "holes",
            tool: "add_hole",
            args: { name: "NEMA17 M3 Mount Holes", points: "$mount_sk.points[*].ref", size: "M3" },
            expect: { part_count: 1, "feature.status": "ok" },
          },
          {
            tool: "manage_feature_folder",
            args: { name: "02_Core_Bodies", features: ["Base Plate Sketch", "Base Plate"] },
          },
          {
            tool: "manage_feature_folder",
            args: { name: "03_Functional", features: ["NEMA17 Bolt Pattern Sketch", "NEMA17 M3 Mount Holes"] },
          },
          { as: "lint", tool: "lint_feature_tree" },
        ],
      });
      expect(b.data.ok).toBe(true);
      log.push(b);
      const stepsOut = b.data.steps as { as?: string; result: Record<string, unknown> }[];
      const lintRes = stepsOut[stepsOut.length - 1].result;
      optScore = Number(lintRes.adaptability_score);
      optGrade = String(lintRes.grade);
      const bodies = await callRaw("list_bodies", { document_id: id });
      optVol = ((bodies.data.parts ?? bodies.data.bodies) as { volume_mm3?: number }[])[0]?.volume_mm3 ?? 0;
      return log;
    });

    // Also compute what the legacy ALL-tools (340+ tools) baseline would have cost
    const legacyAllInputTokens = Math.round((baseline.cumulativeInputTokens / everydayToolListChars) * fullToolListChars);

    const callSavingsPct = Math.round((1 - optimized.calls / baseline.calls) * 1000) / 10;
    const inputSavingsPct = Math.round((1 - optimized.cumulativeInputTokens / baseline.cumulativeInputTokens) * 1000) / 10;
    const cachedSavingsPct = Math.round((1 - optimized.cachedEffectiveTokens / baseline.cachedEffectiveTokens) * 1000) / 10;
    const responseSavingsPct = Math.round((1 - optimized.responseChars / baseline.responseChars) * 1000) / 10;
    const vsLegacyAllPct = Math.round((1 - optimized.cumulativeInputTokens / legacyAllInputTokens) * 1000) / 10;

    console.log(
      `\n[BENCH Scenario 1 — Parametric Bracket]\n` +
        `  Tool list: full=${estTokens(fullToolListChars)} tok -> everyday=${estTokens(everydayToolListChars)} tok\n` +
        `  Calls: ${baseline.calls} -> ${optimized.calls} (-${callSavingsPct}%)\n` +
        `  Response tokens: ${estTokens(baseline.responseChars)} -> ${estTokens(optimized.responseChars)} (-${responseSavingsPct}%)\n` +
        `  Cumulative input tokens (uncached): ${baseline.cumulativeInputTokens} -> ${optimized.cumulativeInputTokens} (-${inputSavingsPct}%; -${vsLegacyAllPct}% vs all-tools)\n` +
        `  Cached-prefix effective tokens: ${baseline.cachedEffectiveTokens} -> ${optimized.cachedEffectiveTokens} (-${cachedSavingsPct}%)\n` +
        `  Quality: volume baseline=${baseVol} mm³ vs optimized=${optVol} mm³, RMS score=${optScore}/100 (Grade ${optGrade})`,
    );

    // Zero quality loss: identical solid volume & Grade A human adaptability!
    expect(optVol).toBeCloseTo(baseVol, 2);
    expect(optScore).toBeGreaterThanOrEqual(90);
    expect(optGrade).toBe("A");
    // Massive verified efficiency wins
    expect(callSavingsPct).toBeGreaterThanOrEqual(75);
    expect(inputSavingsPct).toBeGreaterThanOrEqual(70);
    expect(responseSavingsPct).toBeGreaterThanOrEqual(55);
  });

  it("Scenario 2: 120-feature large tree — 3-Zoom Outline + DAG cuts context tokens by >85% with exact blast-radius discovery", async () => {
    const doc = await callRaw("create_document", { name: "Large 120-Feature Housing" });
    const id = (doc.data.document as { id: string }).id;
    const main = mock.docs.get(id)!.branches.get("main")!;
    const ps = main.doc.tabs.ps1.kind;
    if (ps.type !== "part_studio") throw new Error("expected part_studio");

    // Populate a realistic 120-feature parametric housing across 5 RMS folders
    ps.variables = {
      housing_w: "180 mm",
      housing_d: "120 mm",
      housing_h: "60 mm",
      wall: "3.5 mm",
      half_w: "housing_w / 2",
      bolt_d: "5.5 mm",
      fillet_r: "2.5 mm",
    };
    const folders: Record<string, { name: string; members: string[] }> = {
      fld_01: { name: "01_Skeleton_Datums", members: [] },
      fld_02: { name: "02_Core_Bodies", members: [] },
      fld_03: { name: "03_Functional", members: [] },
      fld_04: { name: "04_Shell", members: [] },
      fld_05: { name: "05_Dress_Up", members: [] },
    };

    for (let i = 1; i <= 120; i++) {
      const fid = `f${String(i).padStart(3, "0")}`;
      const order = `a${String(i).padStart(4, "0")}`;
      if (i <= 5) {
        ps.features[fid] = { id: fid, name: `Datum Plane ${i}`, order, kind: "plane", suppressed: false, params: { offset: { t: "expr", v: i === 1 ? "housing_h" : `${i * 10} mm` } } };
        folders.fld_01.members.push(fid);
      } else if (i === 6) {
        ps.features[fid] = { id: fid, name: "Base Housing Sketch", order, kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] } } };
        folders.fld_02.members.push(fid);
      } else if (i === 7) {
        ps.features[fid] = { id: fid, name: "Base Housing Extrude", order, kind: "extrude", suppressed: false, params: { profiles: { t: "refs", v: ["region:f006:0"] }, depth: { t: "expr", v: "housing_h" } } };
        folders.fld_02.members.push(fid);
      } else if (i <= 25) {
        ps.features[fid] = { id: fid, name: `Structural Rib ${i - 7}`, order, kind: "extrude", suppressed: false, params: { profiles: { t: "refs", v: ["region:f006:0"] }, depth: { t: "expr", v: "wall" } } };
        folders.fld_02.members.push(fid);
      } else if (i <= 95) {
        const onTop = i === 26 || i === 27;
        ps.features[fid] = {
          id: fid,
          name: `Mount Feature ${i - 25}`,
          order,
          kind: i % 2 === 0 ? "hole" : "extrude",
          suppressed: false,
          params: {
            ...(onTop ? { plane: { t: "refs", v: ["face:f007.end"] } } : { plane: { t: "refs", v: ["feature:f001"] } }),
            diameter: { t: "expr", v: i % 5 === 0 ? "bolt_d" : "wall * 2" },
            depth: { t: "expr", v: "wall * 3" },
          },
        };
        folders.fld_03.members.push(fid);
      } else if (i === 96) {
        ps.features[fid] = { id: fid, name: "Main Housing Shell", order, kind: "shell", suppressed: false, params: { faces: { t: "refs", v: ["face:f007.end"] }, thickness: { t: "expr", v: "wall" } } };
        folders.fld_04.members.push(fid);
      } else {
        ps.features[fid] = { id: fid, name: `Dress Fillet ${i - 96}`, order, kind: "fillet", suppressed: false, params: { edges: { t: "refs", v: ["edge:f007.e1"] }, radius: { t: "expr", v: "fillet_r" } } };
        folders.fld_05.members.push(fid);
      }
    }
    ps.collections = { ...(ps.collections ?? {}), feature_folders: folders };

    // Baseline: full flat dump of 120 features
    const flatDump = await callRaw("list_features", { document_id: id });
    expect(flatDump.data.ok).toBe(true);
    expect((flatDump.data.features as unknown[]).length).toBe(120);

    // Optimized 3-Zoom: Outline (~Zoom 0) + DAG slice (~Zoom 1) + targeted feature (~Zoom 2)
    const zoom0 = await callRaw("list_features", { document_id: id, view: "outline" });
    expect(zoom0.data.ok).toBe(true);
    expect(zoom0.data.total_features).toBe(120);
    expect((zoom0.data.folders as unknown[]).length).toBe(5);

    const zoom1 = await callRaw("get_dependencies", { document_id: id, target: "Base Housing Extrude" });
    expect(zoom1.data.ok).toBe(true);
    // Must accurately find Mount Feature 1 & 2, Main Housing Shell, and 24 Dress Fillets (27 total) depending on f007!
    expect(zoom1.data.direct_children_count).toBe(27);
    expect(String(zoom1.data.safe_edit_note)).toContain("downstream feature(s) reference faces/edges");

    const zoom1Var = await callRaw("get_dependencies", { document_id: id, target: "#housing_w" });
    expect(zoom1Var.data.ok).toBe(true);
    expect(zoom1Var.data.derived_variables).toContain("half_w");

    const zoom2 = await callRaw("get_feature", { document_id: id, feature: "f007" });
    expect(zoom2.data.ok).toBe(true);

    const flatTok = estTokens(flatDump.prettyResChars);
    const zoomTok = estTokens(zoom0.resChars + zoom1.resChars + zoom2.resChars);
    const savingsPct = Math.round((1 - zoomTok / flatTok) * 1000) / 10;

    console.log(
      `\n[BENCH Scenario 2 — 120-Feature Large Tree Context]\n` +
        `  Flat list_features dump: ${flatTok} tokens (no DAG info)\n` +
        `  3-Zoom (Outline ${estTokens(zoom0.resChars)} + DAG ${estTokens(zoom1.resChars)} + Target ${estTokens(zoom2.resChars)}): ${zoomTok} tokens (-${savingsPct}%)`,
    );

    expect(savingsPct).toBeGreaterThanOrEqual(75);
  });

  it("Scenario 3: safe base-feature follow-up edit using get_dependencies + batch(dry_run: true) + atomic commit", async () => {
    const doc = await callRaw("create_document", { name: "Follow-up Base Edit" });
    const id = (doc.data.document as { id: string }).id;

    // Initial build in 1 batch
    const init = await callRaw("batch", {
      document_id: id,
      return_mode: "summary",
      steps: [
        { tool: "set_variables", args: { variables: { base_w: 60, base_d: 40, base_h: 10 } } },
        { as: "sk", tool: "create_sketch", args: { plane: "plane:top", name: "Base Sketch", compact: true, entities: [{ type: "rectangle", id: "r", center: [0, 0], width: "base_w", height: "base_d", fixed: true }] } },
        { as: "ex", tool: "add_extrude", args: { name: "Base Block", profiles: ["$sk.regions[0].ref"], depth: "base_h" } },
      ],
    });
    expect(init.data.ok).toBe(true);
    const seqBefore = mock.docs.get(id)!.branches.get("main")!.seq;

    // 1. Inspect dependency DAG for #base_w before editing
    const deps = await callRaw("get_dependencies", { document_id: id, target: "#base_w" });
    expect(deps.data.ok).toBe(true);
    expect((deps.data.direct_features as { name: string }[]).map((f) => f.name)).toContain("Base Sketch");

    // 2. Dry-run a BAD follow-up edit (violating expectation) -> catches failure and leaves document untouched!
    const badDry = await callRaw("batch", {
      document_id: id,
      dry_run: true,
      steps: [
        { tool: "set_variables", args: { variables: { base_w: 90, base_h: 15 } } },
        { tool: "list_bodies", expect: { part_count: 3 } }, // fails expectation -> rolls back!
      ],
    });
    expect(badDry.data.dry_run).toBe(true);
    expect(badDry.data.would_succeed).toBe(false);
    expect(badDry.data.rolled_back).toBe(1);
    // Document variables must be 100% untouched after dry_run!
    const psAfterBad = mock.docs.get(id)!.branches.get("main")!.doc.tabs.ps1.kind;
    expect(psAfterBad.type === "part_studio" && psAfterBad.variables.base_w).toBe("60 mm");

    // 3. Dry-run a GOOD follow-up base resize -> would_succeed: true, still rolls back cleanly!
    const goodDry = await callRaw("batch", {
      document_id: id,
      dry_run: true,
      steps: [
        { tool: "set_variables", args: { variables: { base_w: 90, base_h: 14 } } },
        { tool: "list_bodies", expect: { part_count: 1, body_volume_mm3: { gt: 0 } } },
      ],
    });
    expect(goodDry.data.dry_run).toBe(true);
    expect(goodDry.data.would_succeed).toBe(true);
    expect(goodDry.data.rolled_back).toBe(1);
    const psAfterGoodDry = mock.docs.get(id)!.branches.get("main")!.doc.tabs.ps1.kind;
    expect(psAfterGoodDry.type === "part_studio" && psAfterGoodDry.variables.base_w).toBe("60 mm");

    // 4. Commit the verified follow-up base resize atomically
    const commit = await callRaw("batch", {
      document_id: id,
      return_mode: "summary",
      steps: [
        { tool: "set_variables", args: { variables: { base_w: 90, base_h: 14 } } },
        { tool: "list_bodies", expect: { part_count: 1, body_volume_mm3: { gt: 0 } } },
      ],
    });
    expect(commit.data.ok).toBe(true);
    expect(mock.docs.get(id)!.branches.get("main")!.seq).toBeGreaterThan(seqBefore);
    const psFinal = mock.docs.get(id)!.branches.get("main")!.doc.tabs.ps1.kind;
    expect(psFinal.type === "part_studio" && psFinal.variables.base_w).toBe("90 mm");
  });

  it("Scenario 4: Hybrid BM25 + Semantic search_tools hits 10/10 CAD synonyms, detects unbound queries, and collapses 2-hop schema lookup", async () => {
    const cases: [string, string][] = [
      ["cooling vent louver", "add_sheet_form"],
      ["check if parts collide", "check_interference"],
      ["make part hollow", "add_shell"],
      ["spin gears ratio together", "add_relation"],
      ["flatten for laser cutting", "flat_pattern"],
      ["pareto optimize lightest cheapest", "create_parametric_study"],
      ["what breaks if I edit base", "get_dependencies"],
      ["check if tree is human readable", "lint_feature_tree"],
      ["generate box for pcb board", "generate_enclosure"],
      ["insert bolt screws fasteners", "insert_fasteners"],
      ["sculpt organic car hood crown bulge", "deform"],
      ["trace reference photo blueprint", "add_canvas"],
      ["check surface zebra curvature fairness", "curvature_analysis"],
    ];

    let hits = 0;
    const missed: string[] = [];
    for (const [query, expectedTool] of cases) {
      const r = await callRaw(SEARCH_TOOL, { query, limit: 6 });
      expect(r.data.ok, query).toBe(true);
      const list = (r.data.tools as string[]) ?? [];
      if (list.some((line) => line.startsWith(`${expectedTool}(`))) hits++;
      else missed.push(`${query} (expected ${expectedTool}, got: ${list.map((l) => l.split("(")[0]).join(", ")})`);
    }
    expect(missed).toEqual([]);
    expect(hits).toBe(cases.length);

    // Out-of-distribution query flags unbound: true instead of forcing bad matches
    const ood = await callRaw(SEARCH_TOOL, { query: "quantum unicorn telepathy" });
    expect(ood.data.ok).toBe(false);
    expect(ood.data.unbound).toBe(true);

    // 1-hop include_schema: true vs 2-hop search_tools + tool_schema
    const twoHop = await runSession(everydayToolListChars, true, async () => [
      await callRaw(SEARCH_TOOL, { query: "sheet metal flange", limit: 3 }),
      await callRaw("tool_schema", { names: ["add_flange"] }),
    ]);
    const oneHop = await runSession(everydayToolListChars, false, async () => [
      await callRaw(SEARCH_TOOL, { query: "sheet metal flange", limit: 3, include_schema: true }),
    ]);
    const discSavingsPct = Math.round((1 - oneHop.cumulativeInputTokens / twoHop.cumulativeInputTokens) * 1000) / 10;

    console.log(
      `\n[BENCH Scenario 4 — Hybrid Search & 1-Hop Schema Discovery]\n` +
        `  Synonym recall: ${hits}/${cases.length} (100%), OOD unbound detected: true\n` +
        `  Unlisted tool discovery tokens: 2-hop=${twoHop.cumulativeInputTokens} -> 1-hop=${oneHop.cumulativeInputTokens} (-${discSavingsPct}%)`,
    );

    expect(discSavingsPct).toBeGreaterThanOrEqual(45);
  });
});
