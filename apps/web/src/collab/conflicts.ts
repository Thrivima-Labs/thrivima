/**
 * Merge conflicts in words (CO-2): gc-server names a conflict by its path in
 * the flattened document (`tabs/<tab>/features/<f>/params/depth`) and
 * describes it with ids. This turns that into "Depth · Extrude 1 · Part
 * Component 1" with readable base, target and source values. Pure, so vitest
 * covers it.
 */
import type { Document } from "../doc/types";
import { plural } from "../ui/format";
import { anyValueText, featureOf, humanize, isParamValue, keyLabel, type ParamLabeler, paramText, tabOf, truncate } from "./format";
import { sketchConflict } from "./sketchDiff";

/** gc-server's merge conflict (vcs/merge.rs). Ours is the target branch, theirs the source. */
export interface Conflict {
  path: string;
  kind: "value" | "delete_modify" | "text";
  description: string;
  base: unknown;
  ours: unknown;
  theirs: unknown;
  merged_with_markers?: string;
}

/** What a reviewer chooses for one conflict: the target's value, the source's, or the value both started from. */
export type ConflictChoice = "ours" | "theirs" | "base";

export interface ConflictView {
  /** What changed: "Depth", "Name", "Variable thickness", "Extrude 1". */
  title: string;
  /** Where it is: "Extrude 1 · Component 1". */
  context: string;
  /** One sentence about what each branch did. */
  explanation: string;
  /** Readable values; `base` is null when nothing was there before. */
  base: string | null;
  ours: string;
  theirs: string;
  /** Whether the value both branches started from can be chosen (not for deletions). */
  baseChoosable: boolean;
}

/** Path segments, unescaped like JSON Pointer (`~1` is "/", `~0` is "~"). */
export function pathSegments(path: string): string[] {
  return path.split("/").map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
}

const entityName = (v: unknown): string | null =>
  v && typeof v === "object" && typeof (v as { name?: unknown }).name === "string" ? (v as { name: string }).name : null;

const entityKind = (v: unknown): string | undefined =>
  v && typeof v === "object" && typeof (v as { kind?: unknown }).kind === "string" ? (v as { kind: string }).kind : undefined;

/**
 * `docs` are searched in order for tab and feature names (the merged
 * document first, then the branch being viewed). `names` are the branches;
 * `label` names parameters (the feature catalogue in the app).
 */
export function conflictView(
  c: Conflict,
  docs: readonly (Document | null | undefined)[],
  names: { target: string; source: string },
  label: ParamLabeler = keyLabel,
): ConflictView {
  const seg = pathSegments(c.path);
  const tabId = seg[1] ?? "";
  const marker = c.kind === "delete_modify";
  const sides = [c.theirs, c.ours, c.base];
  const tabName = () => {
    for (const d of docs) {
      const t = tabOf(d, tabId);
      if (t) return t.name;
    }
    if (seg.length === 2) for (const v of sides) if (entityName(v)) return entityName(v)!;
    return "a deleted tab";
  };
  const feature = (fid: string) => {
    for (const d of docs) {
      const f = featureOf(d, tabId, fid);
      if (f) return f;
    }
    if (seg.length === 4) for (const v of sides) if (entityName(v)) return { name: entityName(v)!, kind: entityKind(v) ?? "" };
    return { name: "a deleted feature", kind: "" };
  };

  let title = "A change";
  let context = "";
  let text: (v: unknown) => string = anyValueText;
  // Readable values decided as a whole (a sketch's dimensions), instead of one value at a time.
  let values: { ours: string; theirs: string; base: string } | null = null;
  if (seg[0] === "variables" && seg.length === 2) {
    title = `Document variable ${seg[1]}`;
    context = "Document variables";
  } else if (seg[0] === "tabs" && seg.length === 2) {
    title = tabName();
    context = "Element tab";
  } else if (seg[0] === "tabs" && seg.length === 3) {
    context = tabName();
    if (seg[2] === "name") {
      title = "Tab name";
      text = (v) => (typeof v === "string" ? truncate(v) : anyValueText(v));
    } else if (seg[2] === "order") {
      title = "Tab position";
      text = () => "Moved";
    } else if (seg[2] === "source") {
      title = "Code";
      text = (v) => (typeof v === "string" ? plural(v.split("\n").length, "line", "lines") : anyValueText(v));
    } else title = humanize(seg[2]);
  } else if (seg[2] === "variables" && seg.length === 4) {
    title = `Variable ${seg[3]}`;
    context = tabName();
  } else if (seg[2] === "configurations" && seg.length === 5) {
    title = `${seg[4]} in configuration ${seg[3]}`;
    context = tabName();
  } else if (seg[2] === "data" && seg.length === 5) {
    const name = entityName(c.theirs) ?? entityName(c.ours) ?? entityName(c.base);
    const what = humanize(seg[3].replace(/s$/, ""));
    title = name ? `${what} ${name}` : what;
    context = tabName();
  } else if (seg[2] === "features" && seg.length >= 4) {
    const f = feature(seg[3]);
    if (seg.length === 4) {
      title = f.name;
      context = tabName();
    } else {
      context = `${f.name} · ${tabName()}`;
      const prop = seg[4];
      if (prop === "params" && seg.length === 6) {
        title = label(f.kind || undefined, seg[5]);
        text = (v) => (isParamValue(v) ? paramText(v) : v == null ? "Default" : anyValueText(v));
        // A sketch is one JSON value: say which dimension differs, with its value on each side.
        const sketch = c.kind === "value" ? sketchConflict(c.base, c.ours, c.theirs) : null;
        if (sketch) {
          title = sketch.title ?? "Sketch geometry";
          values = { ours: sketch.ours, theirs: sketch.theirs, base: sketch.base };
        }
      } else if (prop === "name") title = "Name";
      else if (prop === "order") {
        title = "Position in the feature list";
        text = () => "Moved";
      } else if (prop === "suppressed") {
        title = "Suppressed";
        text = (v) => (v === true ? "Suppressed" : "Active");
      } else title = humanize(prop);
    }
  }

  const { target, source } = names;
  if (marker) {
    const kept = (v: unknown) => (v == null ? "Deleted" : "Kept, with its changes");
    return {
      title,
      context,
      explanation: c.ours == null ? `${target} deleted it; ${source} changed it.` : `${source} deleted it; ${target} changed it.`,
      base: null,
      ours: kept(c.ours),
      theirs: kept(c.theirs),
      baseChoosable: false,
    };
  }
  const baseChoosable = c.base != null && c.base !== "ours" && c.base !== "theirs";
  return {
    title,
    context,
    explanation: c.kind === "text" ? `${target} and ${source} both edited the same lines.` : `${target} and ${source} both changed this.`,
    base: c.base == null ? null : (values?.base ?? text(c.base)),
    ours: values?.ours ?? text(c.ours),
    theirs: values?.theirs ?? text(c.theirs),
    baseChoosable,
  };
}

/** The `resolutions` body of a merge: "ours", "theirs" or the base value itself. */
export function resolutionsFor(conflicts: readonly Conflict[], choices: Readonly<Record<string, ConflictChoice>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of conflicts) {
    const choice = choices[c.path];
    if (!choice) continue;
    out[c.path] = choice === "base" ? c.base : choice;
  }
  return out;
}
