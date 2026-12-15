/**
 * Views menu entries that read state from outside the view's own props, kept
 * out of ViewControls so that file stays small (plan §3.10).
 */
import { phrase, t as tr } from "../i18n";
import { Axis3d, Box, Cuboid, PenLine, ScanEye, Square, SquareDashed } from "lucide-react";
import { runCommand, useCommands } from "../ui/commands";
import type { Command } from "../ui/commands";
import type { MenuCheckboxItem } from "../ui/components/menuModel";
import { AO_BLOCK_REASON, useAmbientOcclusion } from "./aoState";
import type { DisplayMode, ProjectionMode } from "./types";

/**
 * "Ambient occlusion": the app preference (the same as Preferences and the
 * palette's command), disabled with the reason when the view holds it back.
 */
export function useAmbientOcclusionItem(): MenuCheckboxItem {
  const { on, block } = useAmbientOcclusion();
  return {
    kind: "checkbox",
    label: "Ambient occlusion",
    checked: on && !block,
    disabled: !!block,
    disabledReason: block ? AO_BLOCK_REASON[block] : "",
    onCheckedChange: (v) => void runCommand("prefs.ambientOcclusion", { on: v }),
  };
}

const PROJECTION_COMMANDS: { id: ProjectionMode; label: string; icon: Command["icon"]; description: string }[] = [
  { id: "auto", label: "Perspective + ortho faces", icon: Axis3d, description: "Perspective while you orbit; the six face views, Normal to and sketches are orthographic." },
  { id: "perspective", label: "Perspective", icon: Cuboid, description: "Always perspective, including the face views." },
  { id: "orthographic", label: "Orthographic", icon: Square, description: "No foreshortening: parallel edges stay parallel." },
];

const DISPLAY_COMMANDS: { id: DisplayMode; label: string; icon: Command["icon"]; description: string }[] = [
  { id: "shaded-edges", label: "Shaded with edges", icon: Box, description: "Shaded faces and the model edges." },
  { id: "shaded", label: "Shaded", icon: Cuboid, description: "Shaded faces only, no edges." },
  { id: "wireframe", label: "Wireframe", icon: SquareDashed, description: "Edges only; hidden edges are dimmed." },
  { id: "hidden-line", label: "Hidden line", icon: PenLine, description: "A drawing-like view: visible edges on a flat background." },
  { id: "xray", label: "X-ray", icon: ScanEye, description: "See-through faces with every edge." },
];

/**
 * One palette command per projection and display mode ("Wireframe",
 * "Orthographic"), beside the Views menu's radio items, so each mode is a
 * command with an icon and a description (C4).
 */
export function useViewModeCommands(p: {
  projection: ProjectionMode;
  displayMode: DisplayMode;
  onProjection: (m: ProjectionMode) => void;
  onDisplayMode: (m: DisplayMode) => void;
}): void {
  const commands: Command[] = [
    ...PROJECTION_COMMANDS.map((m): Command => ({
      id: `view.projection.${m.id}`,
      label: tr("cmd.projection", { name: phrase(m.label) }),
      group: "view",
      icon: m.icon,
      keywords: ["projection", "camera", m.id],
      description: m.description,
      enabled: () => p.projection !== m.id,
      disabledReason: () => (p.projection === m.id ? "This projection is on" : null),
      run: () => p.onProjection(m.id),
    })),
    ...DISPLAY_COMMANDS.map((m): Command => ({
      id: `view.display.${m.id}`,
      label: tr("cmd.display", { name: phrase(m.label) }),
      group: "view",
      icon: m.icon,
      keywords: ["display", "render", "style", m.label.toLowerCase()],
      description: m.description,
      enabled: () => p.displayMode !== m.id,
      disabledReason: () => (p.displayMode === m.id ? "This display mode is on" : null),
      run: () => p.onDisplayMode(m.id),
    })),
  ];
  useCommands("tab", commands, [p.projection, p.displayMode]);
}
