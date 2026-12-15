/**
 * inspect_geometry's client side (analysis.ts): it asks the server for the
 * digest with the densities mass_properties would use, remembers the reply's
 * `upto` per document, tab and part so the next call asks only for the
 * change, and `fresh` asks for the whole part again. The digest itself
 * (caps, labels, deltas) is tested in crates/gc-features/tests/digest.rs.
 */
import { describe, expect, it, vi } from "vitest";
import { analysisTools, type AnalysisHost } from "./analysis";
import type { Document } from "./types";

function setup() {
  const doc = {
    id: "doc1",
    name: "Bracket",
    tabs: {
      t1: { id: "t1", name: "Component 1", order: "V", kind: { type: "part_studio", features: {}, collections: { parts: { b1: { material: "PLA" }, b2: { density: 7.85 }, b3: { name: "no material" } } } } },
    },
  } as unknown as Document;
  let seq = 4;
  const analyze = vi.fn(async (req: Record<string, unknown>) => (req.since != null ? { ok: true, d: 1, upto: ++seq, chg: {}, tokens_est: 9 } : { ok: true, upto: ++seq, vol: 1, tokens_est: 30 }));
  const host: AnalysisHost = { doc: () => doc, apply: async () => ({ ok: true }), newId: (p) => `${p}1`, analyze };
  const tool = analysisTools(host).find((t) => t.name === "inspect_geometry")!;
  return { tool, analyze };
}

describe("inspect_geometry", () => {
  it("asks for the digest with densities, then only for the change, and the whole part with fresh", async () => {
    const { tool, analyze } = setup();
    const first = await tool.run({});
    expect(first).toMatchObject({ ok: true, upto: 5, vol: 1 });
    expect(analyze.mock.calls[0][0]).toMatchObject({ tab: "t1", kind: "digest", since: undefined, densities: { b1: 1.24, b2: 7.85 } });
    expect(analyze.mock.calls[0][0].densities).not.toHaveProperty("b3");

    const second = await tool.run({});
    expect(second).toMatchObject({ d: 1, upto: 6 });
    expect(analyze.mock.calls[1][0].since).toBe(5);

    await tool.run({ fresh: true, detail: "full" });
    expect(analyze.mock.calls[2][0]).toMatchObject({ since: undefined, detail: "full" });
    // A part-scoped digest keeps its own place.
    await tool.run({ part: "b1" });
    expect(analyze.mock.calls[3][0].since).toBeUndefined();
  });

  it("says plainly when there is no kernel", async () => {
    const { tool } = setup();
    const host = { doc: () => ({ id: "d", name: "d", tabs: {} }) } as unknown as AnalysisHost;
    const bare = analysisTools(host).find((t) => t.name === "inspect_geometry")!;
    expect(await bare.run({})).toMatchObject({ ok: false });
    expect(tool.parameters.properties).toHaveProperty("detail");
  });
});
