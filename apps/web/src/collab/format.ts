/**
 * Words for collaboration panels (plan section 2.6: people, tab and feature
 * names, never ids or raw server strings). Pure, so vitest covers it.
 */
import type { Document, ParamValue, Tab } from "../doc/types";
import { plural } from "../ui/format";

/** "end_type" reads "End type". */
export function humanize(key: string): string {
  const s = key.replace(/[_-]+/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Shortens long text with an ellipsis. */
export function truncate(s: string, max = 60): string {
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** Names a feature parameter; `labels.ts` has the catalogue's version ("Depth"). */
export type ParamLabeler = (kind: string | undefined, key: string) => string;

/** The key made readable: the fallback when the catalogue is not at hand. */
export const keyLabel: ParamLabeler = (_kind, key) => humanize(key);

/** A parameter value as an engineer would write it: "15 mm", "On", "2 references". */
export function paramText(v: ParamValue | null | undefined): string {
  if (v == null) return "Not set";
  switch (v.t) {
    case "expr":
      return truncate(String(v.v));
    case "text":
      return truncate(`“${String(v.v)}”`);
    case "bool":
      return v.v ? "On" : "Off";
    case "choice":
      return humanize(String(v.v));
    case "refs": {
      const n = Array.isArray(v.v) ? v.v.length : 0;
      return n ? plural(n, "reference", "references") : "No references";
    }
    case "json":
      return "Edited geometry";
    default:
      return "Changed";
  }
}

/** A value of unknown shape (merge conflicts): a ParamValue, text, a flag or an entity. */
export function anyValueText(v: unknown): string {
  if (v == null) return "Not set";
  if (isParamValue(v)) return paramText(v);
  if (typeof v === "string") return truncate(v);
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "On" : "Off";
  if (typeof v === "object" && typeof (v as { name?: unknown }).name === "string") return truncate((v as { name: string }).name);
  return "Changed";
}

export function isParamValue(v: unknown): v is ParamValue {
  return !!v && typeof v === "object" && "t" in v && "v" in v && typeof (v as { t: unknown }).t === "string";
}

export function tabOf(doc: Document | null | undefined, tabId: string): Tab | undefined {
  return doc?.tabs?.[tabId];
}

/** A Component feature's name and kind in `doc`, if it has that feature. */
export function featureOf(doc: Document | null | undefined, tabId: string, featureId: string): { name: string; kind: string } | undefined {
  const tab = tabOf(doc, tabId);
  if (tab?.kind.type !== "part_studio") return undefined;
  const f = tab.kind.features[featureId];
  return f ? { name: f.name, kind: f.kind } : undefined;
}

// ---------------------------------------------------------------- mentions

/** Text and mentions of a comment body; gc-server writes a mention as `@[Name](user:<id>)`. */
export type BodyPart = { text: string } | { mention: string; userId: string };

const MENTION = /@\[([^\]\n]{1,100})\]\(user:([^)\s]{1,100})\)/g;

export function parseMentions(body: string): BodyPart[] {
  const out: BodyPart[] = [];
  let at = 0;
  for (const m of body.matchAll(MENTION)) {
    const i = m.index ?? 0;
    if (i > at) out.push({ text: body.slice(at, i) });
    out.push({ mention: m[1], userId: m[2] });
    at = i + m[0].length;
  }
  if (at < body.length) out.push({ text: body.slice(at) });
  return out;
}

/** The body as plain text, mentions as "@Name" and Markdown marks dropped (for previews and tooltips). */
export function plainBody(body: string): string {
  return parseMentions(body)
    .map((p) =>
      "mention" in p
        ? `@${p.mention}`
        : p.text
            .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1")
            .replace(/(\*\*|__)([^*_\n]+)\1/g, "$2")
            .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?!\w)/g, "$1$2")
            .replace(/`([^`\n]+)`/g, "$1"),
    )
    .join("");
}

// ---------------------------------------------------------------- people

const PRESENCE_COLOURS = 8;

/**
 * A person's colour: one of --presence-1 to --presence-8 (tokens.css), the
 * same for one user id everywhere (header avatars, history, comments), and
 * never a status colour. gc-server's own palette predates those tokens.
 */
export function presenceColor(userId: string): string {
  // FNV-1a: cheap, stable and well spread for short ids.
  let h = 0x811c9dc5;
  for (let i = 0; i < userId.length; i++) {
    h ^= userId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `var(--presence-${((h >>> 0) % PRESENCE_COLOURS) + 1})`;
}
