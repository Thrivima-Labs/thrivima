/**
 * Multi-part commands (R6): Split part, Combine parts, a part's colour and
 * a feature's (the faces it made, featureColors.ts), Fix and Orient,
 * first-class in the parts menu, the canvas menu and the palette.
 */
import type { OrientRequest } from "@graphicad/ai-core";
import { ListOrdered, Palette, Pin, Rotate3d } from "lucide-react";
import type { Op } from "../../doc/types";
import type { ObjectParamSchema } from "../../ui";
import { BooleanUnion, SplitBody } from "../../ui/icons/cad/core";
import { DeleteFace } from "../../ui/icons/cad/core/direct";
import { editReason, findPart, targetFeatures, targetParts, type StudioApi, type StudioCommand } from "../commands";
import { bodyOfRef } from "../measure";
import { featureColorOp, type Rgb3 } from "../featureColors";
import { PARTS_COLLECTION, serializePartProps, type PartProps } from "../partProps";

/** Part colours offered in menus: the presets' tints, readable on both themes. */
export const PART_COLOURS: { label: string; rgb: [number, number, number] }[] = [
  { label: "Grey", rgb: [0.62, 0.65, 0.69] },
  { label: "Blue", rgb: [0.25, 0.47, 0.85] },
  { label: "Teal", rgb: [0.1, 0.6, 0.58] },
  { label: "Green", rgb: [0.3, 0.62, 0.3] },
  { label: "Yellow", rgb: [0.93, 0.75, 0.2] },
  { label: "Orange", rgb: [0.93, 0.5, 0.18] },
  { label: "Red", rgb: [0.82, 0.24, 0.24] },
  { label: "Black", rgb: [0.16, 0.17, 0.19] },
];

interface Extra {
  tabId: string;
  /** Frame members to list, and opening the Cut list panel. */
  cutList?: { members: number; open(): void };
  props(id: string): PartProps | undefined;
  apply(op: Op, label?: string): boolean;
  /** A feature's own colour (featureColors.ts), if it has one. */
  featureColor?(id: string): Rgb3 | undefined;
  /** Turn a part in place, or (null) ask for the face to lay it flat on. */
  orient?(id: string, req: (OrientRequest & { face?: string }) | null): void;
}

const schema = (properties: ObjectParamSchema["properties"], required?: string[]): ObjectParamSchema => ({ type: "object", properties, required });
const parts = { type: "array", items: { type: "string", format: "ref" }, description: "Part ids or names; defaults to the selected parts" } as const;

export function partCommands(api: StudioApi, x: Extra): StudioCommand[] {
  const why = (min: number) => (args?: unknown) => editReason(api) ?? (api.local ? "Requires a Thrivima server" : targetParts(api, args).length >= min ? null : min > 1 ? "Select two or more parts first." : "Select a part first.");
  const featureWhy = (args?: unknown) => editReason(api) ?? (targetFeatures(api, args).length ? null : "Select a feature first.");
  const cutWhy = () => (x.cutList?.members ? null : "Add a Frame first: its members make the cut list.");
  const pick = (args?: unknown) => editReason(api) ?? (targetParts(api, args).length ? null : "Select a part first.");
  // Orient acts on the part named, or the one a selected face is on (that face is then the one laid flat).
  const orientOf = (args?: unknown) => {
    const a = (args ?? {}) as { face?: unknown };
    const face = typeof a.face === "string" ? a.face : api.selection.find((r) => r.startsWith("face:"));
    return { part: targetParts(api, args)[0] ?? (face ? findPart(api, bodyOfRef(api.bodies, face) ?? undefined) : undefined), face };
  };
  const orientWhy = (args?: unknown) => {
    const { part } = orientOf(args);
    return editReason(api) ?? (api.local ? "Requires a Thrivima server" : !part ? "Select a part or one of its flat faces first." : x.props(part.id)?.fixed ? `${part.name ?? "The part"} is fixed. Unfix it first.` : null);
  };
  return [
    {
      id: "frame.cutList", label: "Cut list", group: "panel", icon: ListOrdered, keywords: ["weldment", "frame", "members", "lengths", "saw"],
      description: "List the frame members by profile, cut length and end angles, with quantities.",
      enabled: () => !cutWhy(), disabledReason: cutWhy,
      run: () => x.cutList?.open(),
    },
    {
      id: "part.split", label: "Split part", group: "feature", icon: SplitBody, keywords: ["split", "cut", "divide", "body"],
      description: "Cut the selected parts in two along a plane or flat face; each piece becomes a part.",
      params: schema({ part: parts }),
      enabled: () => !why(1)(), disabledReason: () => why(1)(), reasonFor: why(1),
      run: (args) => api.createFeature("split", { params: { bodies: targetParts(api, args).map((b) => `body:${b.id}`) } }),
    },
    {
      id: "part.combine", label: "Combine parts", group: "feature", icon: BooleanUnion, keywords: ["combine", "merge", "union", "join", "boolean"],
      description: "Merge the selected parts into one part (a Boolean union).",
      params: schema({ part: parts }),
      enabled: () => !why(2)(), disabledReason: () => why(2)(), reasonFor: why(2),
      run: (args) => api.createFeature("boolean", { params: { operation: "union", targets: targetParts(api, args).map((b) => `body:${b.id}`) } }),
    },
    {
      id: "part.remove", label: "Remove part", group: "feature", icon: DeleteFace, keywords: ["remove", "drop", "scaffold", "delete", "body", "part"],
      description: "Drop the selected parts at this point in the feature tree (features above keep using them).",
      params: schema({ part: parts }),
      enabled: () => !why(1)(), disabledReason: () => why(1)(), reasonFor: why(1),
      run: (args) => api.createFeature("remove_parts", { params: { bodies: targetParts(api, args).map((b) => `body:${b.id}`) } }),
    },
    {
      id: "part.color", label: "Part colour", group: "edit", icon: Palette, keywords: ["colour", "color", "appearance", "tint"],
      description: "Give the selected parts a colour; Default goes back to the material's.",
      params: schema({ part: parts, color: { type: "string", description: `One of ${PART_COLOURS.map((c) => c.label).join(", ")}, or Default` } }, ["color"]),
      enabled: () => !(editReason(api) ?? (targetParts(api, undefined).length ? null : "Select a part first.")),
      disabledReason: () => editReason(api) ?? (targetParts(api, undefined).length ? null : "Select a part first."),
      reasonFor: (a) => editReason(api) ?? (targetParts(api, a).length ? null : "Select a part first."),
      run: (args) => {
        const name = String((args as { color?: unknown } | undefined)?.color ?? "");
        const c = PART_COLOURS.find((k) => k.label.toLowerCase() === name.toLowerCase());
        const ops: Op[] = targetParts(api, args).map((b) => {
          const next: PartProps = { ...(x.props(b.id) ?? {}), color: c?.rgb };
          if (!c) delete next.color;
          return { op: "set_entry", tab: x.tabId, collection: PARTS_COLLECTION, id: b.id, value: serializePartProps(next) };
        });
        if (ops.length) x.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, c ? `Colour ${c.label}` : "Default colour");
      },
    },
    {
      id: "part.fix", label: "Fix part", group: "edit", icon: Pin, keywords: ["fix", "unfix", "lock", "pin", "anchor", "ground"],
      description: "Fix the selected parts where they are: dragging, Move, Orient and Mate leave them in place. Run it again to unfix.",
      params: schema({ part: parts, fixed: { type: "boolean", description: "true fixes, false unfixes; default: fix, or unfix when all are fixed" } }),
      enabled: () => !pick(), disabledReason: () => pick(), reasonFor: pick,
      run: (args) => {
        const ps = targetParts(api, args);
        const given = (args as { fixed?: unknown } | undefined)?.fixed;
        const want = typeof given === "boolean" ? given : !ps.every((b) => x.props(b.id)?.fixed);
        const ops: Op[] = ps.filter((b) => !!x.props(b.id)?.fixed !== want).map((b) => {
          const next: PartProps = { ...(x.props(b.id) ?? {}), fixed: want };
          return { op: "set_entry", tab: x.tabId, collection: PARTS_COLLECTION, id: b.id, value: serializePartProps(next) };
        });
        if (ops.length) x.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, want ? "Fix" : "Unfix");
      },
    },
    {
      id: "part.orient", label: "Orient part", group: "edit", icon: Rotate3d, keywords: ["orient", "rotate", "turn", "lay flat", "face down", "flip", "90"],
      description: "Turn a part 90° about X, Y or Z through its centre, or lay it flat on one of its flat faces (that face down, resting on the Top plane).",
      params: schema({
        part: { type: "string", format: "ref", description: "Part id or name; defaults to the selected part, or the part of the selected face" },
        axis: { type: "string", enum: ["x", "y", "z"], description: "Turn about this axis through the part's centre" },
        deg: { type: "number", description: "Degrees to turn (default 90)" },
        face: { type: "string", format: "ref", description: "A flat face of the part to turn toward `toward`" },
        toward: { type: "string", enum: ["down", "up", "front", "back", "right", "left"], description: "Where the face points afterwards; down lays the part flat" },
      }),
      enabled: () => !orientWhy(), disabledReason: () => orientWhy(), reasonFor: orientWhy,
      run: (args) => {
        const a = (args ?? {}) as { axis?: unknown; deg?: unknown; toward?: unknown };
        const { part, face } = orientOf(args);
        if (!part) return;
        const toward = typeof a.toward === "string" ? a.toward : undefined;
        if (a.axis === "x" || a.axis === "y" || a.axis === "z") x.orient?.(part.id, { turn: { axis: a.axis, deg: Number(a.deg ?? 90) } });
        else x.orient?.(part.id, face ? { face, toward } : null);
      },
    },
    {
      id: "feature.color", label: "Feature colour", group: "edit", icon: Palette, keywords: ["colour", "color", "faces", "tint", "extrude"],
      description: "Draw the faces the selected features made in a colour, over their part's; Default clears it.",
      params: schema({ feature: { type: "array", items: { type: "string", format: "ref" }, description: "Feature ids or names; defaults to the selected features" }, color: { type: "string", description: `One of ${PART_COLOURS.map((c) => c.label).join(", ")}, or Default` } }, ["color"]),
      enabled: () => !featureWhy(),
      disabledReason: () => featureWhy(),
      reasonFor: featureWhy,
      run: (args) => {
        const name = String((args as { color?: unknown } | undefined)?.color ?? "");
        const c = PART_COLOURS.find((k) => k.label.toLowerCase() === name.toLowerCase());
        // Clearing a feature that has no colour would only add an empty undo step.
        const ops = targetFeatures(api, args).filter((f) => c || x.featureColor?.(f.id)).map((f) => featureColorOp(x.tabId, f.id, c?.rgb ?? null));
        if (ops.length) x.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, c ? `Colour ${c.label}` : "Clear colour");
      },
    },
  ];
}
