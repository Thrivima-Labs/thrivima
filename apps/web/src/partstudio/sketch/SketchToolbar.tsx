/**
 * The sketch toolbar (plan 4.7 M2 task 6, W3) on S0's Toolbar: groups Select,
 * Create, Modify, Constrain and Inspect, icons with labels where they fit and
 * icon-only below, overflow into "More", and Finish sketch and Cancel pinned
 * at the right end where they never collapse.
 */
import { phrase } from "../../i18n";
import { Check, X } from "lucide-react";
import { Toolbar, ToolbarButton, ToolbarSeparator, type ToolbarGroup } from "../../ui/components/Toolbar";
import type { MenuItem } from "../../ui/components/Menu";
import { effectiveShortcut } from "../../ui/commands/keymap";
import { useKeymap } from "../../ui/commands/react";
import { Measure } from "../icons";
import { SketchConstraints, SketchConstruction, SketchGlyphs, SketchMirror } from "./icons/tools";
import { toolDef, type Tool } from "./tools";

export interface SketchToolbarProps {
  tool: Tool;
  onTool: (t: Tool) => void;
  /** The Constraints menu: every constraint, off with its reason when the selection can't take it. */
  constraintItems: () => MenuItem[];
  construction: { enabled: boolean; pressed: boolean; run: () => void };
  mirror: { active: boolean; run: () => void };
  glyphs: { shown: boolean; toggle: () => void };
  /** Measure the model without leaving the sketch; absent where the host can't pick the model. */
  measure?: { active: boolean; run: () => void };
  onFinish: () => void;
  onCancel: () => void;
  /** Why Finish would ask first (conflicts), for its tooltip. */
  finishNote?: string | null;
  className?: string;
  /** Adds S3b's tools to the groups (split menus, extra items). */
  decorate?: (groups: ToolbarGroup[], onTool: (t: Tool) => void) => ToolbarGroup[];
  /** The sketch canvas: focus goes back there after a tool or menu, so typed values reach the sketch (2db-05). */
  returnFocusTo?: () => HTMLElement | null;
}

const toolItem = (t: Tool, current: Tool, onTool: (t: Tool) => void, priority: 1 | 2 | 3, keepLabel = false) => {
  const d = toolDef(t);
  return { id: `sk-${t}`, label: d.label, icon: d.icon, shortcut: effectiveShortcut(`sketch.tool.${t}`, d.shortcut), description: d.description, priority, keepLabel, pressed: current === t, onClick: () => onTool(t) };
};

export function SketchToolbar({ tool, onTool, constraintItems, construction, mirror, glyphs, measure, onFinish, onCancel, finishNote, className, decorate, returnFocusTo }: SketchToolbarProps) {
  // Tooltips show the user's own keys (Preferences, Keyboard shortcuts).
  useKeymap();
  const base: ToolbarGroup[] = [
    { id: "select", label: "Select", items: [toolItem("select", tool, onTool, 1)] },
    {
      id: "create",
      label: "Draw",
      items: [toolItem("line", tool, onTool, 1, true), toolItem("rect", tool, onTool, 1, true), toolItem("circle", tool, onTool, 1, true), toolItem("arc", tool, onTool, 1), toolItem("point", tool, onTool, 3), toolItem("project", tool, onTool, 3)],
    },
    {
      id: "modify",
      label: "Modify",
      items: [
        toolItem("trim", tool, onTool, 1, true),
        toolItem("fillet", tool, onTool, 2),
        { id: "sk-mirror", label: "Mirror", icon: SketchMirror, description: "Copy entities across a line, tied by symmetric constraints", priority: 3, pressed: mirror.active, onClick: mirror.run },
        {
          id: "sk-construction",
          label: "Construction",
          icon: SketchConstruction,
          shortcut: "Q",
          description: "Turn the selected geometry into construction lines, which make no profile",
          priority: 3,
          pressed: construction.pressed,
          onClick: construction.run,
          disabled: !construction.enabled,
          disabledReason: "Select lines, circles or arcs first",
        },
      ],
    },
    {
      id: "constrain",
      label: "Constrain",
      items: [
        toolItem("dimension", tool, onTool, 1, true),
        { id: "sk-constraints", label: "Constraints", icon: SketchConstraints, kind: "menu", priority: 1, keepLabel: true, description: "Add a geometric constraint to the selection", items: constraintItems() },
      ],
    },
    {
      id: "inspect",
      label: "Inspect",
      items: [
        ...(measure
          ? [
              {
                id: "sk-measure",
                label: "Measure",
                icon: Measure,
                shortcut: "M",
                description: "Read the model's edges, faces and vertices (lengths, radii, diameters, distances, angles) without leaving the sketch; your tool waits",
                priority: 2 as const,
                pressed: measure.active,
                onClick: measure.run,
              },
            ]
          : []),
        { id: "sk-glyphs", label: "Constraint symbols", icon: SketchGlyphs, description: "Show or hide the constraint symbols", priority: 3, pressed: glyphs.shown, onClick: glyphs.toggle },
      ],
    },
  ];
  const groups = decorate ? decorate(base, onTool) : base;
  return (
    <Toolbar
      aria-label={phrase("Sketch tools")}
      persistKey="sketch"
      className={["sketch-toolbar", className].filter(Boolean).join(" ")}
      groups={groups}
      returnFocusTo={returnFocusTo}
      trailing={
        <>
          <ToolbarSeparator />
          <ToolbarButton label="Finish sketch" icon={Check} variant="primary" shortcut={effectiveShortcut("sketch.finish", "Mod+Enter")} description={finishNote ?? "Keep the sketch and leave sketch mode"} onClick={onFinish} />
          <ToolbarButton label="Cancel" icon={X} description="Leave the sketch without keeping changes" onClick={onCancel} />
        </>
      }
    />
  );
}
