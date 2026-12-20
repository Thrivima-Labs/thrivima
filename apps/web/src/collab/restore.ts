/**
 * "Restore" for a history entry or a version (addendum UX-B): the ops that
 * turn the document as it is now into the document as it was. They go out as
 * one batch, so the restore is one undoable step in the history, made by the
 * person who chose it, like any other edit (CLAUDE.md: every edit is an op).
 *
 * Components change feature by feature (plus variables, configurations, and
 * part-property collections) and OpenSCAD tabs by source, so the history reads
 * as edits; data tabs (assembly, drawing, BOM, Manufacture/CAM) change entry by
 * entry. A tab whose kind changed is replaced. Pure, so vitest covers it.
 */
import type { Document, Feature, Op, Tab } from "../doc/types";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function featureOps(tab: string, now: Record<string, Feature>, then: Record<string, Feature>): Op[] {
  const out: Op[] = [];
  for (const [id, is] of Object.entries(now)) {
    const was = then[id];
    if (!was || was.kind !== is.kind) out.push({ op: "delete_feature", tab, feature: id });
  }
  for (const [id, f] of Object.entries(then)) {
    const is = now[id];
    if (!is || is.kind !== f.kind) out.push({ op: "add_feature", tab, feature: f });
  }
  for (const [id, was] of Object.entries(then)) {
    const is = now[id];
    if (!is || is.kind !== was.kind) continue;
    if (is.name !== was.name) out.push({ op: "rename_feature", tab, feature: id, name: was.name });
    if (is.suppressed !== was.suppressed) out.push({ op: "set_suppressed", tab, feature: id, suppressed: was.suppressed });
    for (const key of Object.keys(is.params)) if (!(key in was.params)) out.push({ op: "set_param", tab, feature: id, key, value: null });
    for (const [key, v] of Object.entries(was.params)) if (!same(is.params[key], v)) out.push({ op: "set_param", tab, feature: id, key, value: v });
    if (is.order !== was.order) out.push({ op: "move_feature", tab, feature: id, order: was.order });
  }
  return out;
}

function variableOps(tab: string, now: Record<string, string>, then: Record<string, string>): Op[] {
  const out: Op[] = [];
  for (const name of Object.keys(now)) if (!(name in then)) out.push({ op: "set_variable", tab, name, expr: null });
  for (const [name, expr] of Object.entries(then)) if (now[name] !== expr) out.push({ op: "set_variable", tab, name, expr });
  return out;
}

function configOps(
  tab: string,
  now: Record<string, Record<string, string>> = {},
  then: Record<string, Record<string, string>> = {},
): Op[] {
  const out: Op[] = [];
  const confs = new Set([...Object.keys(now), ...Object.keys(then)]);
  for (const configuration of confs) {
    const a = now[configuration] ?? {};
    const b = then[configuration] ?? {};
    const names = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const name of names) {
      if (a[name] !== b[name]) {
        out.push({ op: "set_config_value", tab, configuration, name, expr: name in b ? b[name] : null });
      }
    }
  }
  return out;
}

function entryOps(
  tab: string,
  now: Record<string, Record<string, unknown>> = {},
  then: Record<string, Record<string, unknown>> = {},
): Op[] {
  const out: Op[] = [];
  for (const [collection, entries] of Object.entries(now)) {
    for (const id of Object.keys(entries)) if (!then[collection] || !(id in then[collection])) out.push({ op: "set_entry", tab, collection, id, value: null });
  }
  for (const [collection, entries] of Object.entries(then)) {
    for (const [id, value] of Object.entries(entries)) if (!same(now[collection]?.[id], value)) out.push({ op: "set_entry", tab, collection, id, value });
  }
  return out;
}

/** The content of one tab that exists in both documents. */
function tabOps(now: Tab, then: Tab): Op[] {
  const a = now.kind;
  const b = then.kind;
  if (same(a, b)) return [];
  if (a.type === "part_studio" && b.type === "part_studio") {
    return [
      ...featureOps(now.id, a.features, b.features),
      ...variableOps(now.id, a.variables, b.variables),
      ...configOps(now.id, a.configurations, b.configurations),
      ...entryOps(now.id, a.collections, b.collections),
    ];
  }
  if (a.type === "scad" && b.type === "scad") return [{ op: "set_scad_source", tab: now.id, source: b.source }];
  if ((a.type === "assembly" || a.type === "drawing" || a.type === "bom" || a.type === "cam" || a.type === "sim" || a.type === "canvas") && a.type === b.type) {
    return entryOps(now.id, a.collections, b.collections);
  }
  // A tab whose kind changed: the tab as it was, whole.
  return [
    { op: "delete_tab", tab: now.id },
    { op: "create_tab", tab: then },
  ];
}

/** The ops that make `now` equal to `then` (empty when they already are). */
export function restoreOps(now: Document, then: Document): Op[] {
  const out: Op[] = [];
  const [nowVars, thenVars] = [now.variables ?? {}, then.variables ?? {}];
  for (const name of Object.keys(nowVars)) if (!(name in thenVars)) out.push({ op: "set_doc_variable", name, expr: null });
  for (const [name, expr] of Object.entries(thenVars)) if (nowVars[name] !== expr) out.push({ op: "set_doc_variable", name, expr });
  for (const id of Object.keys(now.tabs)) if (!then.tabs[id]) out.push({ op: "delete_tab", tab: id });
  for (const [id, tab] of Object.entries(then.tabs)) if (!now.tabs[id]) out.push({ op: "create_tab", tab });
  for (const [id, was] of Object.entries(then.tabs)) {
    const is = now.tabs[id];
    if (!is) continue;
    const content = tabOps(is, was);
    out.push(...content);
    // A replaced tab came back with its old name and place already.
    const replaced = content.some((o) => o.op === "create_tab");
    if (!replaced && is.name !== was.name) out.push({ op: "rename_tab", tab: id, name: was.name });
    if (!replaced && is.order !== was.order) out.push({ op: "move_tab", tab: id, order: was.order });
  }
  return out;
}
