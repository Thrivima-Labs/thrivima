/**
 * R7-A: right-click actions for surfaces: the surface tools, offered on a
 * surface body and on its open edges where they are wanted. Every row is the
 * feature's own command with the picked refs, so the menu, the toolbar and
 * agents (add_knit, add_fill…) build the same feature.
 */
import type { MenuItem } from "../../ui";
import { commandItem, type CommandIndex } from "../commands";
import type { RegenBody } from "../regen";

export function surfaceMenuItems(cmds: CommandIndex, bodies: readonly RegenBody[], refs: readonly string[], parts: readonly string[]): MenuItem[] {
  const surfaces = parts.filter((id) => bodies.find((b) => b.id === id)?.kind === "surface").map((id) => `body:${id}`);
  const open = refs.filter((r) => r.startsWith("edge:") && bodies.some((b) => b.edges?.some((e) => e.ref === r && e.free)));
  const items: (MenuItem | null)[] = [];
  // On the surfaces themselves (the part or one of its faces), not on an edge of one.
  const onSurface = refs.every((r) => r.startsWith("body:") || r.startsWith("face:"));
  if (onSurface && surfaces.length && surfaces.length === parts.length) {
    const params = { surfaces };
    items.push(commandItem(cmds, "feature.knit", { params }), commandItem(cmds, "feature.trim", { params }), commandItem(cmds, "feature.offset_surface", { params }));
    if (surfaces.length === 2) items.push(commandItem(cmds, "feature.surface_fillet", { params: { side1: [surfaces[0]], side2: [surfaces[1]] } }));
    items.push(commandItem(cmds, "feature.fair_surface", { params }), commandItem(cmds, "feature.reverse_normal", { params }), commandItem(cmds, "feature.untrim", { params }), commandItem(cmds, "feature.unstitch", { params }));
  }
  if (open.length && open.length === refs.length) {
    items.push(commandItem(cmds, "feature.fill", { params: { edges: open } }), commandItem(cmds, "feature.extend_surface", { params: { edges: open } }));
    // Two open edges: move the first onto the second, or bridge them.
    if (open.length === 2) {
      items.push(commandItem(cmds, "feature.match_surface", { params: { edge: [open[0]], target: [open[1]] } }), commandItem(cmds, "feature.blend_surface", { params: { edge1: [open[0]], edge2: [open[1]] } }));
    }
  }
  return items.filter((i): i is MenuItem => !!i);
}
