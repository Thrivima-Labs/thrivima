import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const panelCalls: { id: string; deps: unknown[] }[] = [];

vi.mock("../../ui", () => ({
  Spinner: () => null,
  useCommands: () => {},
  useDock: () => ({ active: null, open: () => {}, close: () => {}, toggle: () => {} }),
  useDockPanel: (def: { id: string } | null, deps: unknown[]) => {
    if (def) panelCalls.push({ id: def.id, deps });
  },
}));

import type { Document as CadDocument } from "../../doc/types";
import { useAnalysisPanels, type AnalysisContext } from "./useAnalysisPanels";

function makeCtx(collections: Record<string, Record<string, unknown>>): AnalysisContext {
  const doc = {
    id: "d1",
    name: "Bracket",
    tabs: {
      ps1: { id: "ps1", name: "Component 1", order: 0, kind: { type: "part_studio", variables: {}, features: {}, collections } },
    },
  } as unknown as CadDocument;
  return {
    doc,
    tabId: "ps1",
    regen: { regen: async () => ({ bodies: [], features: {}, planes: {} }) },
    result: { bodies: [], features: {}, planes: {} },
    overlay: null,
    viewport: { current: null },
    selection: new Set(),
    setSelection: () => {},
    describe: (r) => r,
    apply: () => true,
    readOnly: false,
    offline: null,
    units: "mm",
    theme: "dark",
  };
}

function Harness({ ctx }: { ctx: AnalysisContext }) {
  return createElement("div", null, useAnalysisPanels(ctx));
}

describe("useAnalysisPanels dock deps (3.3)", () => {
  afterEach(() => {
    panelCalls.length = 0;
  });

  it("changes analysis panel deps when collections.fea updates", () => {
    renderToStaticMarkup(createElement(Harness, { ctx: makeCtx({ fea: {} }) }));
    const before = panelCalls.find((c) => c.id === "analysis")!.deps;

    panelCalls.length = 0;
    renderToStaticMarkup(createElement(Harness, { ctx: makeCtx({ fea: { study: { kind: "study", material: "pla" } } }) }));
    const after = panelCalls.find((c) => c.id === "analysis")!.deps;

    expect(after).not.toEqual(before);
  });

  it("changes pmi panel deps when collections.pmi_views updates", () => {
    renderToStaticMarkup(createElement(Harness, { ctx: makeCtx({ pmi: {}, pmi_views: {} }) }));
    const before = panelCalls.find((c) => c.id === "pmi")!.deps;

    panelCalls.length = 0;
    renderToStaticMarkup(createElement(Harness, { ctx: makeCtx({ pmi: {}, pmi_views: { v1: { name: "Front" } } }) }));
    const after = panelCalls.find((c) => c.id === "pmi")!.deps;

    expect(after).not.toEqual(before);
  });
});
