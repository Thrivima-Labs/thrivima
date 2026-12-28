import type { Document, Op, ToolDef } from "@graphicad/ai-core";
import { beforeEach, describe, expect, it } from "vitest";
import {
  REQUIREMENTS_COLLECTION,
  STACKUPS_COLLECTION,
  verificationMcpTools,
  type VerificationRest,
} from "./verificationTools";

function makeFakeRest() {
  let seq = 1;
  const collections: Record<string, Record<string, unknown>> = {};
  const ops: { docId: string; branch: string; op: Op; label?: string }[] = [];
  const requests: { method: string; path: string; body?: unknown }[] = [];
  let nextResponse: Record<string, unknown> = { ok: true };

  const doc = (): Document => ({
    id: "d1",
    name: "Drone Frame",
    units: "mm",
    tabs: {
      ps1: {
        id: "ps1",
        name: "Component 1",
        order: "V",
        kind: {
          type: "part_studio",
          variables: { wall: "2 mm" },
          features: {},
          collections,
        },
      },
    },
  });

  const rest: VerificationRest = {
    async document(id) {
      return { id, name: "Drone Frame", default_branch: "main" };
    },
    async head(_id, branch) {
      return { id: "b1", name: branch, seq, doc: doc() };
    },
    async postOp(docId, branch, op, label) {
      ops.push({ docId, branch, op, label });
      if (op.op === "set_entry") {
        collections[op.collection] ??= {};
        if (op.value === null) {
          delete collections[op.collection][op.id];
        } else {
          collections[op.collection][op.id] = op.value;
        }
      }
      seq += 1;
      return { seq, summary: label ?? op.op };
    },
    async request<T>(method: string, path: string, body?: unknown): Promise<T> {
      requests.push({ method, path, body });
      return nextResponse as T;
    },
  };

  return {
    rest,
    ops,
    requests,
    setNextResponse(r: Record<string, unknown>) {
      nextResponse = r;
    },
  };
}

function byName(tools: ToolDef[]): Map<string, ToolDef> {
  return new Map(tools.map((t) => [t.name, t]));
}

describe("verificationMcpTools", () => {
  let env: ReturnType<typeof makeFakeRest>;
  let tools: Map<string, ToolDef>;

  beforeEach(() => {
    env = makeFakeRest();
    tools = byName(verificationMcpTools(env.rest));
  });

  it("exports all 10 verification tools with correct mutation flags", () => {
    const mutating = [
      "add_requirement",
      "edit_requirement",
      "delete_requirement",
      "create_tolerance_stackup",
      "delete_tolerance_stackup",
    ];
    const readOnly = [
      "list_requirements",
      "check_requirements",
      "analyze_impact",
      "evaluate_tolerance_stackup",
      "list_tolerance_stackups",
    ];
    expect(tools.size).toBe(10);
    for (const name of mutating) {
      expect(tools.get(name)?.mutates, name).toBe(true);
    }
    for (const name of readOnly) {
      expect(tools.get(name)?.mutates, name).toBeFalsy();
    }
  });

  it("handles full requirement CRUD lifecycle via set_entry ops", async () => {
    const added = (await tools.get("add_requirement")!.run({
      document_id: "d1",
      id: "req_mass",
      name: "Max mass",
      metric: { kind: "mass_g", density_g_cm3: 1.24 },
      op: "lte",
      target: 100,
    })) as Record<string, unknown>;
    expect(added.ok).toBe(true);
    expect(env.ops[0].op).toMatchObject({
      op: "set_entry",
      tab: "ps1",
      collection: REQUIREMENTS_COLLECTION,
      id: "req_mass",
    });

    const listed = (await tools.get("list_requirements")!.run({ document_id: "d1" })) as Record<string, unknown>;
    expect(listed.ok).toBe(true);
    expect(listed.count).toBe(1);
    expect((listed.requirements as { id: string }[])[0].id).toBe("req_mass");

    const edited = (await tools.get("edit_requirement")!.run({
      document_id: "d1",
      id: "req_mass",
      target: 85,
      enabled: false,
    })) as Record<string, unknown>;
    expect(edited.ok).toBe(true);
    expect((edited.requirement as { target: number; enabled: boolean }).target).toBe(85);
    expect((edited.requirement as { enabled: boolean }).enabled).toBe(false);

    const deleted = (await tools.get("delete_requirement")!.run({
      document_id: "d1",
      id: "req_mass",
    })) as Record<string, unknown>;
    expect(deleted.ok).toBe(true);
    expect(env.ops.at(-1)!.op).toEqual({
      op: "set_entry",
      tab: "ps1",
      collection: REQUIREMENTS_COLLECTION,
      id: "req_mass",
      value: null,
    });

    const empty = (await tools.get("list_requirements")!.run({ document_id: "d1" })) as Record<string, unknown>;
    expect(empty.count).toBe(0);
  });

  it("validates requirement metric and between target_max", async () => {
    const badBetween = (await tools.get("add_requirement")!.run({
      document_id: "d1",
      name: "Range",
      metric: { kind: "body_count" },
      op: "between",
      target: 1,
    })) as Record<string, unknown>;
    expect(badBetween.ok).toBe(false);
    expect(String(badBetween.error)).toMatch(/target_max/);

    const badClearance = (await tools.get("add_requirement")!.run({
      document_id: "d1",
      name: "Gap",
      metric: { kind: "clearance_mm", body_a: "b1" },
      op: "gte",
      target: 1,
    })) as Record<string, unknown>;
    expect(badClearance.ok).toBe(false);
    expect(String(badClearance.error)).toMatch(/body_b/);
    expect(env.ops).toHaveLength(0);
  });

  it("posts check_requirements and analyze_impact to server endpoints", async () => {
    env.setNextResponse({ ok: true, passed: 2, failed: 0, results: [] });
    const chk = (await tools.get("check_requirements")!.run({
      document_id: "d1",
      branch: "feature-1",
    })) as Record<string, unknown>;
    expect(chk.ok).toBe(true);
    expect(env.requests[0]).toEqual({
      method: "POST",
      path: "/documents/d1/branches/feature-1/requirements/check",
      body: { tab: "ps1" },
    });

    env.setNextResponse({ ok: true, risk_level: "breaking", broken_features: [{ id: "ex1" }] });
    const imp = (await tools.get("analyze_impact")!.run({
      document_id: "d1",
      action: { kind: "delete_feature", feature_id: "sk1" },
    })) as Record<string, unknown>;
    expect(imp.ok).toBe(true);
    expect(imp.risk_level).toBe("breaking");
    expect(env.requests[1]).toEqual({
      method: "POST",
      path: "/documents/d1/branches/main/impact",
      body: { tab: "ps1", action: { kind: "delete_feature", feature_id: "sk1" } },
    });

    const badAction = (await tools.get("analyze_impact")!.run({
      document_id: "d1",
      action: { kind: "edit_variable", name: "wall" },
    })) as Record<string, unknown>;
    expect(badAction.ok).toBe(false);
    expect(String(badAction.error)).toMatch(/expression/);
  });

  it("handles tolerance stack-up CRUD and evaluation", async () => {
    const created = (await tools.get("create_tolerance_stackup")!.run({
      document_id: "d1",
      id: "stk_gap",
      name: "Bearing Gap",
      target_min: 0.1,
      target_max: 0.9,
      contributors: [
        { name: "Housing", nominal_mm: 50, sign: 1, plus_tol: 0.1, minus_tol: 0.1 },
        { name: "Shaft", nominal_mm: 49.5, sign: -1, plus_tol: 0.05, minus_tol: 0.05 },
      ],
    })) as Record<string, unknown>;
    expect(created.ok).toBe(true);
    expect(env.ops[0].op).toMatchObject({
      op: "set_entry",
      tab: "ps1",
      collection: STACKUPS_COLLECTION,
      id: "stk_gap",
    });

    const listed = (await tools.get("list_tolerance_stackups")!.run({ document_id: "d1" })) as Record<string, unknown>;
    expect(listed.ok).toBe(true);
    expect(listed.count).toBe(1);

    env.setNextResponse({ id: "stk_gap", nominal_gap: 0.5, wc_pass: true, rss_pass: true });
    const evaluated = (await tools.get("evaluate_tolerance_stackup")!.run({
      document_id: "d1",
      stackup_id: "stk_gap",
    })) as Record<string, unknown>;
    expect(evaluated.ok).toBe(true);
    expect((evaluated.report as { nominal_gap: number }).nominal_gap).toBe(0.5);
    expect(env.requests.at(-1)).toEqual({
      method: "POST",
      path: "/documents/d1/branches/main/stackup/evaluate",
      body: { tab: "ps1", stackup_id: "stk_gap" },
    });

    const missing = (await tools.get("evaluate_tolerance_stackup")!.run({
      document_id: "d1",
    })) as Record<string, unknown>;
    expect(missing.ok).toBe(false);

    const deleted = (await tools.get("delete_tolerance_stackup")!.run({
      document_id: "d1",
      id: "stk_gap",
    })) as Record<string, unknown>;
    expect(deleted.ok).toBe(true);
    expect(env.ops.at(-1)!.op).toEqual({
      op: "set_entry",
      tab: "ps1",
      collection: STACKUPS_COLLECTION,
      id: "stk_gap",
      value: null,
    });
  });
});
