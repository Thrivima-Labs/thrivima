import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const useAgentSurfacePanelSpy = vi.fn();

vi.mock("../../ai/AssistantPanel", () => ({
  useAgentSurfacePanel: (...args: unknown[]) => useAgentSurfacePanelSpy(...args),
}));

vi.mock("../../ui/layout/LayoutBars", () => ({
  MyToolsBar: () => null,
  ToolbarEdgeDrag: () => null,
  ToolbarGrip: () => null,
}));

import type { DocSession } from "../../doc/session";
import type { Document as CadDocument } from "../../doc/types";
import { BomStudio } from "./BomStudio";

function fakeSession(doc: CadDocument): DocSession {
  return {
    kind: "local",
    doc: () => doc,
    role: () => "owner",
    status: () => "live",
    saving: () => false,
    apply: () => true,
    undo: () => {},
    redo: () => {},
    canUndo: () => false,
    canRedo: () => false,
    history: () => [],
    collaborators: () => [],
    setPresence: () => {},
    subscribe: () => () => {},
    close: () => {},
  };
}

function docWithAssemblies(withAsm: boolean): CadDocument {
  const tabs: CadDocument["tabs"] = {
    bom1: { id: "bom1", name: "BOM 1", order: 0, kind: { type: "bom", collections: {} } } as unknown as CadDocument["tabs"][string],
  };
  if (withAsm) {
    tabs.asm1 = {
      id: "asm1",
      name: "Assembly 1",
      order: 1,
      kind: { type: "assembly", collections: { instances: {} } },
    } as unknown as CadDocument["tabs"][string];
  }
  return { id: "doc1", name: "Test", tabs } as CadDocument;
}

describe("BomStudio (hook order across 0 <-> 1 assemblies)", () => {
  afterEach(() => {
    useAgentSurfacePanelSpy.mockClear();
    vi.unstubAllGlobals();
  });

  it("calls useAgentSurfacePanel in both empty (0 assemblies) and populated (1 assembly) renders", () => {
    vi.stubGlobal("window", { location: { hash: "#/d/doc1/main/bom1" }, addEventListener: () => {}, removeEventListener: () => {} });
    const emptyHtml = renderToStaticMarkup(createElement(BomStudio, { session: fakeSession(docWithAssemblies(false)), tabId: "bom1" }));
    const emptyCalls = useAgentSurfacePanelSpy.mock.calls.length;

    useAgentSurfacePanelSpy.mockClear();
    const oneAsmHtml = renderToStaticMarkup(createElement(BomStudio, { session: fakeSession(docWithAssemblies(true)), tabId: "bom1" }));
    const oneAsmCalls = useAgentSurfacePanelSpy.mock.calls.length;

    expect(emptyCalls).toBe(1);
    expect(oneAsmCalls).toBe(1);
    expect(emptyHtml).toContain("No assembly to list yet");
    expect(oneAsmHtml).not.toContain("No assembly to list yet");
  });

  it("handles malformed percent-encoding in branch route without throwing URIError", () => {
    vi.stubGlobal("window", { location: { hash: "#/d/doc1/%E0%A4%A/bom1" }, addEventListener: () => {}, removeEventListener: () => {} });
    expect(() => renderToStaticMarkup(createElement(BomStudio, { session: fakeSession(docWithAssemblies(false)), tabId: "bom1" }))).not.toThrow();
  });
});
