import { describe, expect, it, vi } from "vitest";
import type { Command } from "../ui";
import { exportMenuEntries, fallbackExports, isActionItem } from "./ExportMenu";

const cmd = (id: string, label: string): Command => ({
  id,
  label,
  group: "export",
  run: () => {},
});

describe("ExportMenu fallback & global PNG exports (7.9)", () => {
  it("invokes fallback() when only global view.renderPng commands are registered, while keeping PNG items visible", () => {
    const globals = [cmd("view.renderPng", "Render PNG"), cmd("view.renderPngTransparent", "Render PNG (transparent background)")];
    const fallback = vi.fn(() => fallbackExports("part_studio", undefined, "Downloads are disabled"));

    const items = exportMenuEntries(globals, [], fallback);

    expect(fallback).toHaveBeenCalledTimes(1);
    const actionIds = items.filter(isActionItem).map((i) => i.id);
    expect(actionIds).toEqual(["export.step", "export.stl", "export.dxf", "view.renderPng", "view.renderPngTransparent"]);
    const step = items.filter(isActionItem).find((i) => i.id === "export.step")!;
    expect(step.disabled).toBe(true);
    expect(step.disabledReason).toBe("Downloads are disabled");
  });

  it("uses the tab's own export commands without calling fallback() when the tab registers exports", () => {
    const commands = [cmd("export.step", "STEP (AP214)"), cmd("view.renderPng", "Render PNG")];
    const fallback = vi.fn(() => fallbackExports("part_studio"));

    const items = exportMenuEntries(commands, [], fallback);

    expect(fallback).not.toHaveBeenCalled();
    expect(items.filter(isActionItem).map((i) => i.id)).toEqual(["export.step", "view.renderPng"]);
  });
});
