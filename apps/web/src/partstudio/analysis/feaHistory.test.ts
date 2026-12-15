import { beforeEach, describe, expect, it } from "vitest";
import type { FeaEntry } from "@graphicad/ai-core/src/fea";
import {
  buildRestoreSetupOp,
  compareFeaRuns,
  formatRelativeTime,
  getFeaHistoryList,
  recordLocalFeaRun,
  resetFeaHistoryForTests,
  type FeaHistorySummary,
} from "./feaHistory";

describe("feaHistory", () => {
  beforeEach(() => {
    resetFeaHistoryForTests();
  });

  it("records, deduplicates identical runs, and records changed runs", () => {
    const baseOut = {
      history_id: "fea_run_1",
      field_hash: "hash_a",
      verdict: "Safe",
      target_safety_factor: 2,
      min_safety_factor: { value: 3.0, governed_by: "filament", at_mm: [10, 2, -5] },
      max_von_mises: { mpa: 11.6 },
      max_deflection: { mm: 0.27 },
      material: { key: "abs", name: "ABS" },
      print_settings: { up: "+y", infill: 0.4 },
      part: { id: "b1", name: "Mirror Stem Arm" },
    };
    const setupA: Record<string, FeaEntry> = {
      study: { kind: "study", material: "abs", print: { up: "+y", infill: 0.4 } },
      fx1: { kind: "fixture", faces: ["face:f1.start"] },
      ld1: { kind: "load", type: "force", faces: ["face:f1.end"], force_n: 500 },
    };

    const r1 = recordLocalFeaRun({
      docId: "doc1",
      tabId: "tab1",
      out: baseOut,
      setup: setupA,
      target: 2,
      source: "panel",
      partName: "Mirror Stem Arm",
    });
    expect(r1?.id).toBe("fea_run_1");
    expect(getFeaHistoryList("doc1", "tab1")).toHaveLength(1);

    // Same hash + same setup -> deduplicated
    recordLocalFeaRun({
      docId: "doc1",
      tabId: "tab1",
      out: baseOut,
      setup: setupA,
      target: 2,
      source: "panel",
    });
    expect(getFeaHistoryList("doc1", "tab1")).toHaveLength(1);

    // New geometry/hash -> appended on top
    const r2 = recordLocalFeaRun({
      docId: "doc1",
      tabId: "tab1",
      out: {
        ...baseOut,
        history_id: "fea_run_2",
        field_hash: "hash_b",
        min_safety_factor: { value: 3.43, governed_by: "filament" },
        max_von_mises: { mpa: 10.2 },
      },
      setup: setupA,
      target: 2,
      source: "assistant",
      partName: "Mirror Stem Arm",
    });
    expect(r2?.id).toBe("fea_run_2");
    const list = getFeaHistoryList("doc1", "tab1");
    expect(list).toHaveLength(2);
    expect(list[0].id).toBe("fea_run_2");
    expect(list[0].min_sf).toBe(3.43);
    expect(list[0].fixture_count).toBe(1);
    expect(list[0].load_count).toBe(1);
  });

  it("computes accurate side-by-side comparison deltas and change summaries", () => {
    const base: FeaHistorySummary = {
      id: "r1", document_id: "d1", branch_id: "main", tab_id: "t1", seq: 66,
      source: "panel", material_name: "ABS", material_key: "abs", print_up: "+z", infill: 0.4,
      target_sf: 2, min_sf: 3.0, max_vm_mpa: 11.6, max_defl_mm: 0.30,
      governed_by: "layer_shear", verdict: "Safe", fixture_count: 1, load_count: 4, created_at: 1000,
    };
    const next: FeaHistorySummary = {
      ...base, id: "r2", seq: 78, material_name: "PETG", material_key: "petg", print_up: "+y",
      min_sf: 3.43, max_vm_mpa: 10.2, max_defl_mm: 0.27, governed_by: "filament", created_at: 2000,
    };
    const cmp = compareFeaRuns(base, next);
    expect(cmp.sfPct).toBe(14);
    expect(cmp.vmPct).toBe(-12);
    expect(cmp.deflPct).toBe(-10);
    expect(cmp.changes).toEqual([
      "Material: ABS → PETG",
      "Print: +z → +y",
      "Model rev #66 → #78",
    ]);
  });

  it("builds a single atomic restore op replacing changed/removed FEA setup items", () => {
    const cur: Record<string, FeaEntry> = {
      study: { kind: "study", material: "abs" },
      fx1: { kind: "fixture", faces: ["face:a"] },
      ldExtra: { kind: "load", force_n: 99 },
    };
    const saved: Record<string, FeaEntry> = {
      study: { kind: "study", material: "petg" },
      fx1: { kind: "fixture", faces: ["face:a"] },
      ldOld: { kind: "load", force_n: 50 },
    };
    const op = buildRestoreSetupOp("tab1", cur, saved);
    expect(op).toEqual({
      op: "batch",
      ops: [
        { op: "set_entry", tab: "tab1", collection: "fea", id: "ldExtra", value: null },
        { op: "set_entry", tab: "tab1", collection: "fea", id: "study", value: saved.study },
        { op: "set_entry", tab: "tab1", collection: "fea", id: "ldOld", value: saved.ldOld },
      ],
    });
    expect(buildRestoreSetupOp("tab1", cur, cur)).toBeNull();
  });

  it("formats relative timestamps cleanly", () => {
    const now = 1_700_000_000_000;
    expect(formatRelativeTime(now - 10_000, now)).toBe("Just now");
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe("5m ago");
    expect(formatRelativeTime(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(formatRelativeTime(now - 26 * 3_600_000, now)).toBe("Yesterday");
  });
});
