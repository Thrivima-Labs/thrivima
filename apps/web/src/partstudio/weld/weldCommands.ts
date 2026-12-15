/**
 * Weldment commands (R7-C): Trim / extend, End cap, Gusset and Weld bead as
 * the Frame menu, the palette and the canvas menu offer them, plus the
 * profile library. They replace the catalogue's generic feature.<kind>
 * commands (same ids, so menus, palette and agents run one thing) to add what
 * the generic ones can't know: they need a frame's members, and they need the
 * server's kernel, so they say so instead of opening an empty dialog.
 *
 * Modelled on SolidWorks' Weldments toolbar (Trim/Extend, End Cap, Gusset,
 * Fillet Bead); the canvas menu offers them on a
 * member like Fusion's marking menu offers context tools.
 */
import { phrase, t } from "../../i18n";
import type { MemberView } from "@graphicad/ai-core/src/weld";
import type { MenuItem } from "../../ui";
import { featureKindIcon } from "../../ui/icons/cad/core";
import { featureDef } from "../catalog";
import { commandItem, editReason, featureParams, type CommandIndex, type FeatureArgs, type StudioApi, type StudioCommand } from "../commands";
import { NEEDS_SERVER } from "../regen";
import { ProfileLibrary } from "./icons";

export const WELD_KINDS = ["trim_extend", "end_cap", "gusset", "weld_bead"] as const;
export type WeldKind = (typeof WELD_KINDS)[number];

const KEYWORDS: Record<WeldKind, string[]> = {
  trim_extend: ["weldment", "frame", "member", "trim", "extend", "cope", "coped joint", "notch"],
  end_cap: ["weldment", "frame", "tube", "plug", "plate", "cap", "end"],
  gusset: ["weldment", "frame", "corner", "bracket", "stiffener", "plate", "corner bracket"],
  weld_bead: ["weldment", "weld", "fillet weld", "bead", "seam", "weld table"],
};

export interface WeldExtra {
  /** The rebuild's frame members, end caps and gussets by part id. */
  members(): Record<string, MemberView>;
  /** Opens the profile library. */
  openProfiles(): void;
}

const isMember = (m: MemberView | undefined) => !!m && (m.kind ?? "member") === "member";

/** Ids of frame members (not caps or gussets) among `parts`. */
export const memberParts = (members: Record<string, MemberView>, parts: readonly string[]) => parts.filter((id) => isMember(members[id]));

/** `face:<member>.start|end` refs among `refs`: the square ends an end cap closes. */
export function memberEndFaces(members: Record<string, MemberView>, refs: readonly string[]): string[] {
  return refs.filter((r) => {
    const m = /^face:(.+)\.(start|end)$/.exec(r);
    return !!m && isMember(members[m[1]]);
  });
}

const refsOf = (args: unknown, key: string): string[] | null => {
  const v = (args as FeatureArgs | undefined)?.params?.[key];
  return Array.isArray(v) ? v : null;
};

/** Why `kind` can't start now (or with `args`), or null. */
export function weldReason(api: Pick<StudioApi, "readOnly" | "sketching" | "local">, members: Record<string, MemberView>, kind: WeldKind, args?: unknown): string | null {
  const edit = editReason(api as StudioApi);
  if (edit) return edit;
  if (api.local) return NEEDS_SERVER;
  if (!Object.values(members).some(isMember)) return "Add a Frame first: these tools work on its members.";
  if (kind === "gusset") {
    const given = refsOf(args, "members");
    if (given && given.length > 2) return "A gusset joins exactly two members.";
  }
  return null;
}

export function weldCommands(api: StudioApi, x: WeldExtra): StudioCommand[] {
  const out: StudioCommand[] = [];
  for (const kind of WELD_KINDS) {
    const def = featureDef(kind);
    if (!def) continue;
    const reason = (args?: unknown) => weldReason(api, x.members(), kind, args);
    out.push({
      id: `feature.${kind}`,
      label: def.label,
      group: "feature",
      icon: featureKindIcon(kind),
      keywords: [def.category, ...KEYWORDS[kind]],
      description: api.local ? `${phrase(def.summary)} ${t("common.needsServer")}.` : def.summary,
      params: featureParams(def),
      enabled: () => !reason(),
      disabledReason: () => reason(),
      reasonFor: reason,
      run: (args) => {
        if (!reason(args)) api.createFeature(kind, args as FeatureArgs | undefined);
      },
    });
  }
  out.push({
    id: "weld.profiles",
    label: "Weldment profiles",
    menuLabel: "Profiles…",
    group: "panel",
    icon: ProfileLibrary,
    keywords: ["weldment", "frame", "profile", "section", "library", "tube", "extrusion", "beam", "custom profile"],
    description: "Standard structural sections and their sizes, and this Component's own profiles made from sketch regions.",
    enabled: () => true,
    disabledReason: () => null,
    run: () => x.openProfiles(),
  });
  return out;
}

/** Commands with `over` taking the place of those with the same id (weldment versions of catalogue features). */
export function withOverrides<C extends { id: string }>(base: readonly C[], over: readonly C[]): C[] {
  const ids = new Set(over.map((c) => c.id));
  return [...base.filter((c) => !ids.has(c.id)), ...over];
}

/**
 * The canvas menu's weldment rows for what was right-clicked: on frame
 * members Trim / extend, Gusset (one or two members) and Weld bead with them
 * preselected; on a member's square end, End cap on that end.
 */
export function weldMenuItems(cmds: CommandIndex, parts: readonly string[], refs: readonly string[], members: Record<string, MemberView>): MenuItem[] {
  const ends = memberEndFaces(members, refs);
  const ms = memberParts(members, parts);
  const welded = parts.filter((id) => !!members[id]);
  const out: (MenuItem | null)[] = [];
  if (ends.length && ends.length === refs.length) out.push(commandItem(cmds, "feature.end_cap", { params: { faces: ends } }, { label: ends.length === 1 ? "End cap on this end" : `End caps on ${ends.length} ends` }));
  if (ms.length && ms.length === parts.length) {
    const body = ms.map((id) => `body:${id}`);
    out.push(commandItem(cmds, "feature.trim_extend", { params: { members: body } }, { label: ms.length === 1 ? "Trim / extend this member" : `Trim / extend ${ms.length} members` }));
    if (ms.length <= 2) out.push(commandItem(cmds, "feature.gusset", { params: { members: body } }, { label: ms.length === 2 ? "Gusset between these members" : "Gusset" }));
  }
  if (welded.length && welded.length === parts.length) out.push(commandItem(cmds, "feature.weld_bead", { params: { members: welded.map((id) => `body:${id}`) } }, { label: welded.length === 1 ? "Weld bead" : `Weld ${welded.length} parts` }));
  return out.filter((i): i is MenuItem => !!i);
}

/**
 * What a weldment dialog's selection list offers: an End cap's faces are the
 * members' square ends only (a frame has hundreds of faces); the member
 * fields of Trim / extend and Gusset list frame members first.
 */
export function weldCandidates(kind: string | undefined, select: string, all: string[], members: Record<string, MemberView>): string[] {
  if (kind === "end_cap" && select === "faces") return memberEndFaces(members, all);
  if ((kind === "trim_extend" || kind === "gusset") && select === "bodies") {
    const isM = (r: string) => isMember(members[r.slice(5)]);
    return [...all.filter(isM), ...all.filter((r) => !isM(r))];
  }
  return all;
}

/** "2020 extrusion 3 · top end" for a member's end face, by the part's name; null for other refs. */
export function memberEndLabel(ref: string, members: Record<string, MemberView>, partName: (id: string) => string | undefined): string | null {
  const m = /^face:(.+)\.(start|end)$/.exec(ref);
  if (!m || !isMember(members[m[1]])) return null;
  return `${partName(m[1]) ?? "Member"} · ${m[2]}`;
}
