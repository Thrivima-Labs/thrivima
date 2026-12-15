/**
 * Selection-reactive floating Action Dock at the bottom-center of the 3D stage.
 *
 * Replaces the need to hunt across a dense top ribbon: shows the most relevant
 * commands for whatever is currently selected (or the core starting actions
 * when nothing is selected), plus 1-click access to the Assistant and Command
 * Palette. Never steals focus, never resizes the canvas, and hides while
 * sketching or editing a feature.
 */
import { phrase } from "../i18n";
import { useSyncExternalStore } from "react";
import { Search, Sparkles } from "lucide-react";
import { type Command, effectiveShortcut, Kbd, registry, runCommand, Tooltip, useKeymap, usePhone } from "../ui";
import { openPalette } from "../shell/palette/state";

export type SelectionContextKind = "empty" | "plane" | "face" | "edge" | "sketch" | "body" | "mixed";

export interface SelectionContext {
  kind: SelectionContextKind;
  count: number;
  label: string;
}

/** Classify a set of viewport/tree selection refs into a single UX context. */
export function classifySelection(selection: ReadonlySet<string>, isSketchFeature?: (id: string) => boolean): SelectionContext {
  const count = selection.size;
  if (count === 0) return { kind: "empty", count: 0, label: "Ready" };
  const kinds = new Set<SelectionContextKind>();
  for (const ref of selection) {
    if (ref.startsWith("plane:")) kinds.add("plane");
    else if (ref.startsWith("face:")) kinds.add("face");
    else if (ref.startsWith("edge:") || ref.startsWith("vertex:")) kinds.add("edge");
    else if (
      ref.startsWith("sketch:") ||
      ref.startsWith("region:") ||
      ref.startsWith("sregion:") ||
      ref.startsWith("sline:") ||
      ref.startsWith("spoint:") ||
      ref.startsWith("curve:") ||
      (ref.startsWith("feature:") && isSketchFeature?.(ref.slice(8)))
    ) {
      kinds.add("sketch");
    } else if (ref.startsWith("body:")) kinds.add("body");
    else kinds.add("mixed");
  }
  if (kinds.size > 1 || kinds.has("mixed")) {
    return { kind: "mixed", count, label: `${count} selected` };
  }
  const only = [...kinds][0] as Exclude<SelectionContextKind, "empty" | "mixed">;
  const singular: Record<Exclude<SelectionContextKind, "empty" | "mixed">, string> = {
    plane: "Plane",
    face: "Face",
    edge: "Edge",
    sketch: "Sketch",
    body: "Part",
  };
  const plural: Record<Exclude<SelectionContextKind, "empty" | "mixed">, string> = {
    plane: "planes",
    face: "faces",
    edge: "edges",
    sketch: "sketches",
    body: "parts",
  };
  return {
    kind: only,
    count,
    label: count === 1 ? singular[only] : `${count} ${plural[only]}`,
  };
}

/** Command ids offered for each selection context, in priority order. */
export function dockCommandIds(ctx: SelectionContext): readonly string[] {
  switch (ctx.kind) {
    case "plane":
      return ["feature.sketch", "feature.plane", "measure.selection"];
    case "face":
      return ["feature.sketch", "feature.extrude", "feature.hole", "feature.shell", "feature.offset_face", "feature.draft"];
    case "edge":
      return ["feature.fillet", "feature.chamfer", "measure.selection"];
    case "sketch":
      return ["sketch.editSelected", "feature.extrude", "feature.revolve", "feature.sweep"];
    case "body":
      return ["feature.shell", "feature.transform", "feature.mirror", "feature.linear_pattern", "panel.mass-properties"];
    case "mixed":
      return ctx.count === 2
        ? ["measure.selection", "feature.extrude", "feature.fillet", "feature.boolean"]
        : ["feature.fillet", "feature.extrude", "feature.transform"];
    case "empty":
    default:
      return ["feature.sketch", "feature.extrude", "feature.revolve", "feature.fillet", "feature.hole"];
  }
}

export interface ActionDockProps {
  cmds: Map<string, Command>;
  selection: ReadonlySet<string>;
  /** True when the selection filter island is also visible beneath this dock. */
  hasFilterBelow: boolean;
  /** Optional suggested next command id to highlight with the primary volt mark. */
  suggestedCommandId?: string | null;
  /** Optional predicate identifying sketch feature ids for `feature:<id>` refs. */
  isSketchFeature?: (id: string) => boolean;
}

export function ActionDock({ cmds, selection, hasFilterBelow, suggestedCommandId, isSketchFeature }: ActionDockProps) {
  useKeymap();
  useSyncExternalStore(registry.subscribe, registry.getVersion);
  const phone = usePhone();
  if (phone || selection.size === 0) return null;

  const ctx = classifySelection(selection, isSketchFeature);
  const ids = dockCommandIds(ctx);
  const items = ids
    .map((id) => cmds.get(id) ?? registry.resolve(id))
    .filter((c): c is Command => !!c);
  if (!items.length) return null;

  return (
    <div
      className={`ps-island ps-action-dock${hasFilterBelow ? " has-filter" : ""}`}
      role="toolbar"
      aria-label={phrase("Selection quick actions")}
      data-island-avoid=""
      data-context={ctx.kind}
    >
      <span className="ps-action-dock-ctx" aria-live="polite">
        {ctx.label}
      </span>
      <div className="ps-action-dock-group">
        {items.map((c, idx) => {
          const Icon = c.icon;
          const isDisabled = c.enabled ? !c.enabled() : false;
          const reason = isDisabled ? (c.disabledReason?.() ?? "Unavailable") : undefined;
          const shortcut = effectiveShortcut(c.id, c.shortcut);
          const isPrimary = suggestedCommandId ? c.id === suggestedCommandId : (idx === 0 && !isDisabled);
          return (
            <Tooltip
              key={c.id}
              content={c.label}
              shortcut={shortcut}
              description={reason ?? c.description}
              side="top"
            >
              <button
                type="button"
                className={`ps-action-dock-btn${isPrimary ? " is-primary" : ""}`}
                disabled={isDisabled}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void runCommand(c.id)}
              >
                {Icon && <Icon size={16} aria-hidden="true" />}
                <span>{c.label}</span>
              </button>
            </Tooltip>
          );
        })}
      </div>
      <span className="ps-action-dock-sep" aria-hidden="true" />
      <div className="ps-action-dock-group">
        <Tooltip content="Ask Thrivima AI" description="Ask AI about this selection" side="top">
          <button
            type="button"
            className="ps-action-dock-btn is-ai"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void runCommand("panel.assistant")}
          >
            <Sparkles size={15} aria-hidden="true" />
            <span>AI</span>
          </button>
        </Tooltip>
        <Tooltip content="Commands & AI" shortcut={effectiveShortcut("app.palette", "Mod+K")} description="Run any tool or ask AI in plain words" side="top">
          <button
            type="button"
            className="ps-action-dock-btn is-icon"
            aria-label={phrase("Search commands and AI")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => openPalette()}
          >
            <Search size={15} aria-hidden="true" />
            <Kbd shortcut={effectiveShortcut("app.palette", "Mod+K") ?? "Mod+K"} />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
