import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

let mirroredState = false;
const usePhoneSpy = vi.fn(() => false);
const useCompactSpy = vi.fn(() => false);
const useMediaQuerySpy = vi.fn((_query: string) => true);

vi.mock("../layout/screenLayout", () => ({
  useScreenLayout: () => ({ mirrored: mirroredState }),
}));

vi.mock("../lib/media", () => ({
  PHONE_LANDSCAPE_QUERY: "(orientation: landscape)",
  usePhone: () => usePhoneSpy(),
  useCompact: () => useCompactSpy(),
  useMediaQuery: (query: string) => useMediaQuerySpy(query),
}));

import { ResizableDock } from "./ResizableDock";

describe("ResizableDock (hook order & mirroring)", () => {
  afterEach(() => {
    mirroredState = false;
    usePhoneSpy.mockClear();
    useCompactSpy.mockClear();
    useMediaQuerySpy.mockClear();
  });

  it("calls usePhone unconditionally regardless of mirrored layout (no React #310)", () => {
    mirroredState = false;
    const normalHtml = renderToStaticMarkup(
      createElement(ResizableDock, { side: "left", label: "Features", children: createElement("div", null, "tree") }),
    );
    const normalCalls = usePhoneSpy.mock.calls.length;

    usePhoneSpy.mockClear();
    mirroredState = true;
    const mirroredHtml = renderToStaticMarkup(
      createElement(ResizableDock, { side: "left", label: "Features", children: createElement("div", null, "tree") }),
    );
    const mirroredCalls = usePhoneSpy.mock.calls.length;

    expect(normalCalls).toBe(1);
    expect(mirroredCalls).toBe(1);
    expect(normalHtml).toContain("is-left");
    expect(mirroredHtml).toContain("is-right");
  });
});
