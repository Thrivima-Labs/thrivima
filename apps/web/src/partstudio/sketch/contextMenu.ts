/**
 * Right-click menus in a sketch (UX-B): on curves and points, dimensions,
 * constraint symbols, regions and the empty canvas. Built with S0's
 * contextMenuItems in the UX-B order: a Suggested block (at most 3, UX-C),
 * the object's own actions, then the generic ones (help, delete). Every item
 * runs a registered sketch command with the object as its arguments (UX-D),
 * so the menu, the palette, the keyboard and agents do the same thing.
 */
import { registry, type RankedSuggestion } from "../../ui/commands";
import { commandItem, commandItems, contextMenuItems, standardItems } from "../../ui/components/contextItems";
import type { MenuItem } from "../../ui/components/Menu";
import type { ConstraintOption } from "./constraints";
import type { Suggestion } from "./suggest";

export type MenuTarget =
  | { kind: "entity"; id: string; label: string }
  | { kind: "point"; id: string }
  | { kind: "region"; id: string; area: number }
  | { kind: "dimension"; index: number; label: string }
  | { kind: "glyph"; index: number; label: string }
  | { kind: "canvas" };

export interface MenuContext {
  target: MenuTarget;
  /** The selection the menu acts on (a right-click on an unselected object selected it first). */
  ids: string[];
  suggestions: RankedSuggestion[];
  constraints: ConstraintOption[];
  isConstruction: boolean;
  canDimension: boolean;
  help: () => void;
  /** More of the object's own actions (S3b: Edit pattern on a pattern's copies). */
  extra?: MenuItem[];
}

/** The tools the empty canvas offers, in toolbar order. */
const CANVAS_TOOLS = ["sketch.tool.line", "sketch.tool.rect", "sketch.tool.circle", "sketch.tool.arc", "sketch.tool.point", "sketch.tool.project", "sketch.tool.dimension"];

const present = <T,>(x: T | null | false | undefined): x is T => !!x;

/** The constraints that apply, as items; with more than four they share a submenu. */
function constraintBlock(m: MenuContext): MenuItem[] {
  const ok = m.constraints.filter((o) => o.ok);
  const items = ok.map((o) => commandItem(`sketch.constraint.${o.kind}`, { args: { ids: m.ids }, label: o.label })).filter(present);
  if (items.length <= 4) return items;
  return [{ kind: "submenu", label: "Add constraint", icon: ok[0].icon, items }];
}

/** The menu for `m.target`. */
export function sketchMenu(m: MenuContext): MenuItem[] {
  const t = m.target;
  const help = standardItems({ help: m.help });
  switch (t.kind) {
    case "entity":
    case "point": {
      const many = m.ids.length > 1;
      return contextMenuItems({
        suggested: m.suggestions,
        actions: [
          { kind: "header", title: many ? `${m.ids.length} selected` : t.kind === "point" ? "Point" : t.label },
          ...constraintBlock(m),
          m.canDimension && commandItem("sketch.tool.dimension", { args: { ids: m.ids }, label: "Dimension" }),
          t.kind === "point" && !many && commandItem("sketch.point.edit", { args: { id: m.ids[0] }, label: "Edit point…" }),
          t.kind === "entity" && commandItem("sketch.construction", { args: { ids: m.ids }, label: m.isConstruction ? "Make regular geometry" : "Make construction" }),
          ...(m.extra?.length ? [{ kind: "separator" } as const, ...m.extra] : []),
        ],
        standard: [...help, { kind: "separator" }, commandItem("edit.delete", { args: { ids: m.ids }, label: many ? `Delete ${m.ids.length} items` : "Delete" })],
        dedupe: true,
      });
    }
    case "dimension":
      return contextMenuItems({
        actions: [
          { kind: "header", title: t.label },
          commandItem("sketch.dimension.edit", { args: { index: t.index }, label: "Edit value" }),
          commandItem("sketch.dimension.toggleDiameter", { args: { index: t.index }, label: "Show as diameter / radius" }),
          commandItem("sketch.dimension.makeDriven", { args: { index: t.index }, label: "Make driven (reference)" }),
          commandItem("sketch.dimension.text", { args: { index: t.index }, label: "Dimension text…" }),
          commandItem("sketch.dimension.resetPosition", { args: { index: t.index } }),
          commandItem("sketch.constraint.selectGeometry", { args: { index: t.index }, label: "Select what it measures" }),
        ],
        standard: [...help, { kind: "separator" }, commandItem("sketch.constraint.delete", { args: { index: t.index }, label: "Delete dimension" })],
      });
    case "glyph":
      return contextMenuItems({
        actions: [
          { kind: "header", title: t.label },
          commandItem("sketch.constraint.selectGeometry", { args: { index: t.index } }),
          commandItem("sketch.glyphs"),
        ],
        standard: [...help, { kind: "separator" }, commandItem("sketch.constraint.delete", { args: { index: t.index } })],
      });
    case "region":
      return contextMenuItems({
        suggested: m.suggestions,
        actions: [{ kind: "header", title: "Region" }, commandItem("sketch.region.selectBoundary", { args: { region: t.id } }), commandItem("sketch.finish")],
        standard: help,
      });
    case "canvas":
      return contextMenuItems({
        suggested: m.suggestions,
        actions: [...commandItems(CANVAS_TOOLS), { kind: "separator" }, commandItem("edit.selectAll"), commandItem("view.normalTo"), commandItem("sketch.glyphs")],
        standard: help,
        dedupe: true,
      });
  }
}

/**
 * suggest.ts's suggestions as the registry's (C4): each runs its sketch
 * command with the selection it was made for, so a menu opened right after
 * the right-click changed the selection still acts on the right things.
 */
export function rankedSuggestions(list: readonly Suggestion[], ids: readonly string[]): RankedSuggestion[] {
  return list.flatMap((s): RankedSuggestion[] => {
    const a = s.action;
    const id = a.kind === "constraint" ? `sketch.constraint.${a.constraint}` : a.kind === "dimension" ? "sketch.tool.dimension" : "sketch.closeProfile";
    const command = registry.resolve(id);
    if (!command) return [];
    const args = a.kind === "constraint" ? { ids } : a.kind === "close-profile" ? { a: a.a, b: a.b } : ids.length && ids.length <= 2 ? { ids } : undefined;
    return [{ id, command, scope: "sketch", score: s.score, label: s.label, icon: s.icon, reason: s.description, args, primary: false }];
  });
}
