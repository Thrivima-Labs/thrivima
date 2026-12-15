/**
 * Display opacity of assembly instances and Component parts: what the
 * right-click Appearance menu and the Appearance panel change. Stored as an
 * additive `appearance: { opacity }` on the instance (gc-assembly `Instance`,
 * serde default) or on the part's entry in the Component's `parts`
 * collection; absent means opaque. Shared by the app (apps/web/src/appearance)
 * and the MCP tools at the end of this file. A display property only: no export, mass
 * or interference check reads it. Each change is one op (a batch when it
 * touches several), so one undo step.
 */
import type { Op } from "./types";

export interface OpacityPreset {
  label: string;
  value: number;
}

export const OPACITY_PRESETS: readonly OpacityPreset[] = [
  { label: "Opaque", value: 1 },
  { label: "75 %", value: 0.75 },
  { label: "50 %", value: 0.5 },
  { label: "Ghost 20 %", value: 0.2 },
  { label: "Hidden", value: 0 },
];

/** "This instance", "every instance of this part", "all visible". */
export type ApplyTo = "this" | "part" | "visible";

export interface StoredAppearance {
  opacity: number;
}

/** An opacity as stored or typed, clamped to 0..1, or null when it is not a number. */
export function parseOpacity(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
}

/** The opacity an item is drawn with: its stored appearance, else opaque. */
export function opacityOf(item: { appearance?: unknown } | null | undefined): number {
  const a = item?.appearance;
  return (a && typeof a === "object" ? parseOpacity((a as { opacity?: unknown }).opacity) : null) ?? 1;
}

export const pctLabel = (o: number) => `${Math.round(o * 100)} %`;

/** The preset an opacity is, if it is one. */
export const presetOf = (o: number) => OPACITY_PRESETS.find((p) => Math.abs(p.value - o) < 1e-6) ?? null;

/** An item the appearance can be applied to. `group` is what "every instance of this part" matches. */
export interface AppearanceItem {
  id: string;
  name: string;
  group: string;
  visible: boolean;
  opacity: number;
}

/** The items "Apply to" reaches from `id`. */
export function targetsOf(items: readonly AppearanceItem[], id: string, applyTo: ApplyTo): string[] {
  const self = items.find((i) => i.id === id);
  if (!self) return [];
  if (applyTo === "this") return [id];
  if (applyTo === "part") return items.filter((i) => i.group === self.group).map((i) => i.id);
  return items.filter((i) => i.visible).map((i) => i.id);
}

/** An entry with its appearance set to `opacity`, or without one (null: reset to opaque). Other fields stay. */
export function withOpacity<T extends Record<string, unknown>>(entry: T, opacity: number | null): T {
  const { appearance: _a, ...rest } = entry as T & { appearance?: unknown };
  if (opacity == null) return rest as T;
  const own = _a && typeof _a === "object" ? (_a as Record<string, unknown>) : {};
  return { ...rest, appearance: { ...own, opacity: parseOpacity(opacity) ?? 1 } } as unknown as T;
}

/**
 * The op that sets `opacity` (null resets) on `ids` in `collection`: one
 * set_entry, or a batch of them, skipping entries already there. `entries`
 * are the collection's stored values; a Component part with no entry yet
 * gets one.
 */
export function opacityOp(tab: string, collection: string, entries: Record<string, unknown>, ids: readonly string[], opacity: number | null, makeEntry?: (id: string) => Record<string, unknown>): Op | null {
  const ops: Op[] = [];
  for (const id of ids) {
    const cur = entries[id] as Record<string, unknown> | undefined;
    if (!cur && !makeEntry) continue;
    // Already so (stored key order may differ, so compare what it means): nothing to do.
    const has = !!cur && cur.appearance != null;
    if (opacity == null ? !has : has && opacityOf(cur) === parseOpacity(opacity)) continue;
    const next = withOpacity(cur ?? makeEntry!(id), opacity);
    ops.push({ op: "set_entry", tab, collection, id, value: next as never } as Op);
  }
  if (!ops.length) return null;
  return ops.length === 1 ? ops[0] : { op: "batch", ops };
}

// ------------------------------------------------------------------ MCP tools

export interface AppearanceHost {
  doc(): import("./types").Document;
  apply(op: Op, change: import("./engine").ChangeInfo): Promise<{ ok: true } | { ok: false; error: string }>;
  readOnlyReason?(): string | null;
  findTab(doc: import("./types").Document, key: unknown, type?: string | string[]): { tab?: import("./types").Tab; error?: string };
  /** A Component's parts (id and kernel name), from its rebuild; null without a kernel. */
  partsOf?(tab: string): Promise<{ id: string; name?: string }[] | null>;
}

const PRESET_WORDS: Record<string, number> = { opaque: 1, "75": 0.75, "50": 0.5, ghost: 0.2, hidden: 0 };

/** The opacity a tool call asks for: a number, a preset word, or reset; or an error. */
function wantedOpacity(a: Record<string, unknown>): { opacity?: number | null; error?: string } {
  const given = ["opacity", "preset", "reset"].filter((k) => a[k] !== undefined && a[k] !== false);
  if (given.length !== 1) return { error: "Give exactly one of opacity (0 to 1), preset or reset: true." };
  if (a.reset === true) return { opacity: null };
  if (a.preset !== undefined) {
    const v = PRESET_WORDS[String(a.preset).toLowerCase().replace(/\s*%$/, "")];
    return v === undefined ? { error: `preset: one of ${Object.keys(PRESET_WORDS).join(", ")}.` } : { opacity: v };
  }
  const o = typeof a.opacity === "number" ? a.opacity : NaN;
  if (!Number.isFinite(o) || o < 0 || o > 1) return { error: "opacity: a number from 0 (hidden) to 1 (opaque); 0.3 is 30 %." };
  return { opacity: o };
}

const OPACITY_PROPS = {
  opacity: { type: "number", minimum: 0, maximum: 1, description: "0 (hidden) to 1 (opaque); 0.3 is 30 %" },
  preset: { type: "string", enum: Object.keys(PRESET_WORDS), description: "Or a preset: opaque, 75, 50, ghost (20 %), hidden" },
  reset: { type: "boolean", description: "Or reset to the default (opaque)" },
  dry_run: { type: "boolean", description: "Return what would change without saving (default false)" },
} as const;

export function appearanceTools(host: AppearanceHost): import("./engine").ToolDef[] {
  async function save(op: Op | null, label: string, dry: boolean, extra: Record<string, unknown>) {
    if (!op) return { ok: true, status: "unchanged", summary: "Already so; nothing to change", ...extra };
    if (dry) return { ok: true, status: "dry_run", summary: `${label} (not saved: dry run)`, ...extra };
    const reason = host.readOnlyReason?.();
    if (reason) return { ok: false, status: "refused", error: reason };
    const r = await host.apply(op, { kind: "other", label });
    return r.ok ? { ok: true, status: "applied", summary: label, ...extra } : { ok: false, status: "failed", error: r.error };
  }
  return [
    {
      name: "set_instance_appearance",
      description:
        "Make assembly instances translucent or hide them in the view, as the right-click Appearance menu does: opacity 0 to 1, a preset, or reset. apply_to: this instance (default), every instance of the same part, or all visible instances. Display only: no export, mass or interference check reads it. One undo step. dry_run returns the change without saving.",
      parameters: {
        type: "object", additionalProperties: false, required: ["instance"],
        properties: {
          tab: { type: "string", minLength: 1, description: "Assembly tab id or name; default the only one" },
          instance: { type: "string", minLength: 1, description: "Instance id or name (get_assembly)" },
          apply_to: { type: "string", enum: ["this", "part", "visible"], description: "this instance (default), every instance of this part, or all visible instances" },
          ...OPACITY_PROPS,
        },
      } as import("./schema").JsonSchema,
      mutates: true,
      async run(a) {
        const { tab, error } = host.findTab(host.doc(), a.tab, "assembly");
        if (!tab) return { ok: false, status: "invalid", error: error! };
        const w = wantedOpacity(a);
        if (w.error) return { ok: false, status: "invalid", error: w.error };
        const entries = ((tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.instances ?? {}) as Record<string, Record<string, unknown>>;
        const list = Object.values(entries) as unknown as { id: string; name: string; hidden?: boolean; suppressed?: boolean; source: { document?: string; tab: string; part: string; configuration?: string | null; version?: string | null }; appearance?: unknown }[];
        const key = String(a.instance).trim();
        const self = entries[key] ? (entries[key] as unknown as (typeof list)[number]) : list.find((i) => i.name.toLowerCase() === key.toLowerCase());
        if (!self) return { ok: false, status: "invalid", error: `No instance ${JSON.stringify(a.instance)} in ${tab.name}; instances: ${list.map((i) => `${i.name} (${i.id})`).join(", ") || "none"}.` };
        const applyTo = (a.apply_to ?? "this") as ApplyTo;
        const items: AppearanceItem[] = list.map((i) => ({
          id: i.id, name: i.name, visible: !i.hidden && !i.suppressed, opacity: opacityOf(i),
          group: `${i.source.document ?? ""}|${i.source.tab}|${i.source.part}|${i.source.configuration ?? ""}|${i.source.version ?? ""}`,
        }));
        const ids = targetsOf(items, self.id, applyTo);
        const op = opacityOp(tab.id, "instances", entries, ids, w.opacity!);
        const words = w.opacity == null ? "opaque (reset)" : pctLabel(w.opacity);
        const label = `${ids.length === 1 ? self.name : `${ids.length} instances`}: ${words}`;
        return save(op, label, a.dry_run === true, { instances: ids.map((id) => ({ id, name: entries[id]?.name, opacity: w.opacity ?? 1 })) });
      },
    },
    {
      name: "set_body_appearance",
      description:
        "Make Component parts translucent or hide them in the view, as the right-click Appearance menu does: opacity 0 to 1, a preset, or reset; apply_to this part (default) or all parts. Display only: exports and mass never read it. One undo step. dry_run returns the change without saving.",
      parameters: {
        type: "object", additionalProperties: false, required: ["part"],
        properties: {
          tab: { type: "string", minLength: 1, description: "Component tab id or name; default the only one" },
          part: { type: "string", minLength: 1, description: "Part id (or body:<id>) or name, from list_bodies" },
          apply_to: { type: "string", enum: ["this", "visible"], description: "this part (default) or all parts" },
          ...OPACITY_PROPS,
        },
      } as import("./schema").JsonSchema,
      mutates: true,
      async run(a) {
        const { tab, error } = host.findTab(host.doc(), a.tab, "part_studio");
        if (!tab) return { ok: false, status: "invalid", error: error! };
        const w = wantedOpacity(a);
        if (w.error) return { ok: false, status: "invalid", error: w.error };
        const entries = ((tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.parts ?? {}) as Record<string, Record<string, unknown>>;
        const rebuilt = (await host.partsOf?.(tab.id)) ?? null;
        const known = rebuilt ?? Object.keys(entries).map((id) => ({ id, name: entries[id]?.name as string | undefined }));
        const nameOf = (id: string) => (entries[id]?.name as string | undefined) ?? known.find((p) => p.id === id)?.name ?? id;
        const key = String(a.part).trim().replace(/^body:/, "");
        const self = known.find((p) => p.id === key) ?? known.find((p) => nameOf(p.id).toLowerCase() === key.toLowerCase());
        if (!self) return { ok: false, status: "invalid", error: `No part ${JSON.stringify(a.part)} in ${tab.name}; parts: ${known.map((p) => `${nameOf(p.id)} (${p.id})`).join(", ") || "none (no rebuild here)"}.` };
        const ids = a.apply_to === "visible" ? known.map((p) => p.id) : [self.id];
        const op = opacityOp(tab.id, "parts", entries, ids, w.opacity!, () => ({}));
        const words = w.opacity == null ? "opaque (reset)" : pctLabel(w.opacity);
        return save(op, `${ids.length === 1 ? nameOf(self.id) : `${ids.length} parts`}: ${words}`, a.dry_run === true, { parts: ids.map((id) => ({ id, name: nameOf(id), opacity: w.opacity ?? 1 })) });
      },
    },
  ];
}

export const APPEARANCE_TOOL_NAMES = ["set_instance_appearance", "set_body_appearance"] as const;
