/**
 * Collection entities in words (F31, F32): what an assembly, drawing, BOM or
 * a Component's part properties gained, lost or changed, from an entity's
 * old and new value ("Mate J1 base yaw added (revolute)", "Upper Arm moved",
 * "Axle 8mm (Elbow 64) marked purchased"). The review's Changes list and the
 * 3D diff render the row form; history uses the verb-first sentence
 * ("marked Axle 8mm (Elbow 64) purchased"). Names come from the entities and
 * the document, never ids (plan 2.1 principle 8), so a reviewer can tell
 * every changed element apart without opening it.
 * Pure, so vitest covers it.
 */
import type { Document, Op } from "../doc/types";
import { plural } from "../ui/format";
import { humanize, truncate } from "./format";

export type EntryKind = "add" | "del" | "mod";

/** One entity that differs (gc-server `DocDiff.entries`). */
export interface EntryChange {
  tab_id: string;
  tab_name?: string;
  tab_type?: string;
  collection: string;
  id: string;
  old: unknown;
  new: unknown;
}

/** An entity change as a row (`lead`, then `text`, with values as chips) and as a sentence. */
export interface EntryWords {
  key: string;
  kind: EntryKind;
  lead: string;
  text: string;
  before?: string;
  after?: string;
  /** Verb first, without the tab: "added mate J1 base yaw (revolute)". */
  sentence: string;
  tabId: string;
  /** Only the solver or a drag moved a part: summaries count these instead of listing them. */
  moveOnly?: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** "Part 1 (2)": copies are numbered in brackets (documents before Round 2 say "Part 1 <2>"). */
const shown = (name: string) => name.replace(/ <(\d+)>$/, " ($1)");

/** "a, b and c". */
export function listJoin(xs: readonly string[]): string {
  if (xs.length <= 1) return xs[0] ?? "";
  return `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

function valueText(v: unknown, unit = ""): string {
  if (v == null || v === "") return "none";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return `${Number.isInteger(v) ? v : Number(v.toFixed(4))}${unit}`;
  if (typeof v === "string") return truncate(v, 40) + (unit && /^-?[\d.]+$/.test(v) ? unit : "");
  if (Array.isArray(v) && v.every((x) => typeof x === "number")) return v.map((x) => valueText(x)).join(", ") + unit;
  return "changed";
}

// ---------------------------------------------------------------- names

/** Entities by tab, collection and id: the document's, then the old and new values of the changes. */
class Names {
  private extra = new Map<string, Obj>();
  private tabNames: Map<string, string>;
  private doc: Document | null | undefined;
  constructor(doc: Document | null | undefined, changes: readonly EntryChange[]) {
    this.doc = doc;
    for (const c of changes) {
      const v = isObj(c.new) ? c.new : isObj(c.old) ? c.old : null;
      if (v) this.extra.set(`${c.tab_id}\u0000${c.collection}\u0000${c.id}`, v);
    }
    this.tabNames = new Map(changes.filter((c) => c.tab_name).map((c) => [c.tab_id, c.tab_name!]));
  }

  collections(tab: string): Record<string, Record<string, unknown>> {
    const k = this.doc?.tabs[tab]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined;
    return k?.collections ?? {};
  }
  get(tab: string, collection: string, id: string): Obj | undefined {
    const v = this.collections(tab)[collection]?.[id];
    return isObj(v) ? v : this.extra.get(`${tab}\u0000${collection}\u0000${id}`);
  }
  /** Every entity of a collection, the document's and the changes'. */
  all(tab: string, collection: string): Obj[] {
    const out = new Map<string, Obj>();
    for (const [k, v] of this.extra) {
      const [t, c, id] = k.split("\u0000");
      if (t === tab && c === collection) out.set(id, v);
    }
    for (const [id, v] of Object.entries(this.collections(tab)[collection] ?? {})) if (isObj(v)) out.set(id, v);
    return [...out.values()];
  }
  tabName(tab: string): string {
    return this.doc?.tabs[tab]?.name ?? this.tabNames.get(tab) ?? "a deleted tab";
  }
  tabType(tab: string): string | undefined {
    return this.doc?.tabs[tab]?.kind.type;
  }
  instanceName(tab: string, id: unknown): string | undefined {
    const n = typeof id === "string" ? str(this.get(tab, "instances", id)?.name) : undefined;
    return n && shown(n);
  }
  mateName(tab: string, id: unknown): string | undefined {
    return typeof id === "string" ? str(this.get(tab, "mates", id)?.name) : undefined;
  }
  /** A Component part by name: its own name, else what an assembly calls its instance. */
  partName(studio: string, part: string): string | undefined {
    const own = str(this.get(studio, "parts", part)?.name);
    if (own) return own;
    for (const t of Object.values(this.doc?.tabs ?? {})) {
      if (t.kind.type !== "assembly") continue;
      for (const v of Object.values(t.kind.collections.instances ?? {})) {
        if (!isObj(v) || !isObj(v.source) || v.source.tab !== studio || v.source.part !== part) continue;
        // An instance's copy number is not the part's name.
        const name = str(v.name);
        if (name) return shown(name).replace(/ \(\d+\)$/, "");
      }
    }
    return undefined;
  }
}

// ---------------------------------------------------------------- clauses

/**
 * One thing that changed about an entity. `verb` reads before the entity's
 * name ("moved", "changed the colour of"); a clause without one says its own
 * sentence with `say`.
 */
interface Clause {
  text: string;
  verb?: string;
  say?: (name: string) => string;
  before?: string;
  after?: string;
}

const chip = (label: string, before: string, after: string, say: (name: string) => string): Clause => ({ text: label, before, after, say });

/** A field set to a value: "set the material of Upper Arm to PLA", or cleared. */
const fieldClause = (label: string, o: unknown, n: unknown, unit = ""): Clause => {
  const after = valueText(n, unit);
  return chip(label, valueText(o, unit), after, (x) => (n == null || n === "" ? `cleared the ${label.toLowerCase()} of ${x}` : `set the ${label.toLowerCase()} of ${x} to ${after}`));
};

interface Described {
  kind: EntryKind;
  lead: string;
  text: string;
  before?: string;
  after?: string;
  sentence: string;
  moveOnly?: boolean;
}

/** An entity's clauses as one row and one sentence. `name` is how a sentence names it ("mate J1"). */
function combine(lead: string, name: string, clauses: Clause[], where: string): Described {
  if (!clauses.length) return { kind: "mod", lead, text: `changed${where}`, sentence: `changed ${name}` };
  if (clauses.length === 1) {
    const c = clauses[0];
    const sentence = c.say ? c.say(name) : `${c.verb ?? c.text} ${name}`;
    return c.before != null ? { kind: "mod", lead, text: c.text, before: c.before, after: c.after, sentence } : { kind: "mod", lead, text: `${c.text}${where}`, sentence };
  }
  const text = clauses.map((c) => (c.before != null ? `${c.text.toLowerCase()} changed` : c.text)).join(", ");
  // "moved and fixed Upper Arm"; longer verbs do not chain, so they read as a list.
  const sentence = clauses.every((c) => c.verb && !c.verb.includes(" ")) ? `${listJoin(clauses.map((c) => c.verb!))} ${name}` : `changed ${name}: ${text}`;
  return { kind: "mod", lead, text: `${text}${where}`, sentence };
}

const flagClause = (on: boolean, yes: [string, string], no: [string, string]): Clause => (on ? { text: yes[0], verb: yes[1] } : { text: no[0], verb: no[1] });

// ---------------------------------------------------------------- assemblies

function instanceWords(c: EntryChange, where: string): Described {
  const o = isObj(c.old) ? c.old : null;
  const v = isObj(c.new) ? c.new : null;
  const name = shown(str(v?.name) ?? str(o?.name) ?? "a part");
  if (!o) return { kind: "add", lead: name, text: `inserted${where}`, sentence: `inserted ${name}` };
  if (!v) return { kind: "del", lead: name, text: `removed${where}`, sentence: `removed ${name}` };
  const oldName = shown(str(o.name) ?? name);
  const clauses: Clause[] = [];
  const srcO = isObj(o.source) ? o.source : {};
  const srcV = isObj(v.source) ? v.source : {};
  if (!sameTransform(o.transform, v.transform)) clauses.push({ text: "moved", verb: "moved" });
  if (!!o.fixed !== !!v.fixed) clauses.push(flagClause(!!v.fixed, ["fixed", "fixed"], ["unfixed", "unfixed"]));
  if (!!o.hidden !== !!v.hidden) clauses.push(flagClause(!!v.hidden, ["hidden", "hid"], ["shown", "showed"]));
  if (!!o.suppressed !== !!v.suppressed) clauses.push(flagClause(!!v.suppressed, ["suppressed", "suppressed"], ["unsuppressed", "unsuppressed"]));
  if (oldName !== name) clauses.push({ text: `renamed to ${name}`, verb: "renamed", say: () => `renamed ${oldName} to ${name}` });
  if ((srcO.configuration ?? null) !== (srcV.configuration ?? null)) {
    const after = str(srcV.configuration) ?? "Default";
    clauses.push(chip("Configuration", str(srcO.configuration) ?? "Default", after, (x) => `set ${x} to configuration ${after}`));
  }
  if (srcO.tab !== srcV.tab || srcO.part !== srcV.part || srcO.document !== srcV.document) clauses.push({ text: "replaced", verb: "replaced" });
  const known = new Set(["transform", "fixed", "hidden", "suppressed", "name", "source", "id", "kind"]);
  if (!clauses.length && Object.keys({ ...o, ...v }).some((k) => !known.has(k) && !same(o[k], v[k]))) clauses.push({ text: "changed", verb: "changed" });
  const d = combine(oldName, oldName, clauses, where);
  return { ...d, moveOnly: clauses.length === 1 && clauses[0].text === "moved" };
}

function sameTransform(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return same(a, b);
  return a.every((x, i) => Math.abs(Number(x) - Number(b[i])) <= 1e-7);
}

const mateKind = (k: unknown) => (typeof k === "string" ? humanize(k).toLowerCase() : "mate");
const article = (w: string) => (/^[aeiou]/i.test(w) ? `an ${w}` : `a ${w}`);

function mateWords(c: EntryChange, where: string, replaced: boolean): Described {
  const o = isObj(c.old) ? c.old : null;
  const v = isObj(c.new) ? c.new : null;
  const name = str(v?.name) ?? str(o?.name) ?? "mate";
  const lead = `Mate ${name}`;
  if (!o) return { kind: "add", lead, text: `added (${mateKind(v?.kind)})${where}`, sentence: `added mate ${name} (${mateKind(v?.kind)})` };
  if (!v) return { kind: "del", lead, text: `removed${where}`, sentence: `removed mate ${name}` };
  const oldName = str(o.name) ?? name;
  const clauses: Clause[] = [];
  if (o.kind !== v.kind) clauses.push(chip("Type", humanize(String(o.kind ?? "")), humanize(String(v.kind ?? "")), (x) => `made ${x} ${article(mateKind(v.kind))}`));
  if (oldName !== name) clauses.push({ text: `renamed to ${name}`, verb: "renamed", say: () => `renamed mate ${oldName} to ${name}` });
  if (replaced || o.a !== v.a || o.b !== v.b) clauses.push({ text: "re-placed", verb: "re-placed" });
  if (!same(o.offset, v.offset) || !same(o.angle_offset, v.angle_offset)) clauses.push({ text: "offset changed", verb: "changed the offset of" });
  if (!!o.flip !== !!v.flip) clauses.push({ text: "flipped", verb: "flipped" });
  if (!same(o.limits, v.limits)) {
    const had = Array.isArray(o.limits) && o.limits.length > 0;
    const has = Array.isArray(v.limits) && v.limits.length > 0;
    clauses.push(!had ? { text: "limits set", verb: "set limits on" } : !has ? { text: "limits removed", verb: "removed the limits of" } : { text: "limits changed", verb: "changed the limits of" });
  }
  if (!!o.suppressed !== !!v.suppressed) clauses.push(flagClause(!!v.suppressed, ["suppressed", "suppressed"], ["unsuppressed", "unsuppressed"]));
  return combine(`Mate ${oldName}`, `mate ${oldName}`, clauses, where);
}

const RELATION: Record<string, { label: string; field?: [string, string] }> = {
  gear: { label: "Gear", field: ["ratio", "Ratio"] },
  rack_pinion: { label: "Rack and pinion", field: ["distance_per_rev", "Travel per revolution"] },
  screw: { label: "Screw", field: ["pitch", "Pitch"] },
  linear: { label: "Linear", field: ["ratio", "Ratio"] },
};

function relationWords(c: EntryChange, n: Names, where: string): Described {
  const o = isObj(c.old) ? c.old : null;
  const v = isObj(c.new) ? c.new : null;
  const it = (v ?? o)!;
  const type = isObj(it.kind) ? String(it.kind.type ?? "") : "";
  const info = RELATION[type] ?? { label: humanize(type || "linked") };
  const [ma, mb] = [n.mateName(c.tab_id, it.mate_a), n.mateName(c.tab_id, it.mate_b)];
  const between = ma && mb ? ` (${ma} drives ${mb})` : ma ? ` (${ma})` : "";
  const lead = `${info.label} relation${between}`;
  const name = `the ${info.label.toLowerCase()} relation${between}`;
  if (!o) return { kind: "add", lead, text: `added${where}`, sentence: `added ${article(info.label.toLowerCase())} relation${between}` };
  if (!v) return { kind: "del", lead, text: `removed${where}`, sentence: `removed ${name}` };
  const clauses: Clause[] = [];
  const ko = isObj(o.kind) ? o.kind : {};
  const kv = isObj(v.kind) ? v.kind : {};
  if (ko.type !== kv.type) clauses.push(chip("Type", RELATION[String(ko.type)]?.label ?? humanize(String(ko.type ?? "")), info.label, (x) => `made ${x} ${article(info.label.toLowerCase())} relation`));
  for (const [k, label] of Object.values(RELATION).map((r) => r.field!)) {
    if (ko.type === kv.type && !same(ko[k], kv[k]) && !clauses.some((x) => x.text === label)) clauses.push(fieldClause(label, ko[k], kv[k], k === "ratio" ? "" : " mm"));
  }
  if (!!o.reverse !== !!v.reverse) clauses.push({ text: "reversed", verb: "reversed" });
  if (o.mate_a !== v.mate_a || o.mate_b !== v.mate_b) clauses.push({ text: "linked to other mates", verb: "relinked" });
  return combine(lead, name, clauses, where);
}

function explodeWords(c: EntryChange, n: Names, where: string): Described {
  const o = isObj(c.old) ? c.old : null;
  const v = isObj(c.new) ? c.new : null;
  // Numbered as the Explode panel numbers them: by order key, in the document as it is now.
  const inDoc = Object.values(n.collections(c.tab_id).explode_steps ?? {}).filter(isObj);
  const ordered = v && !inDoc.some((s) => s.id === c.id) ? [...inDoc, v] : [...inDoc];
  ordered.sort((a, b) => String(a.order ?? "").localeCompare(String(b.order ?? "")) || String(a.id).localeCompare(String(b.id)));
  const at = ordered.findIndex((s) => s.id === c.id);
  const label = v && at >= 0 ? `Explode step ${at + 1}` : "Explode step";
  const parts = (s: Obj | null) => {
    const ids = Array.isArray(s?.instances) ? (s!.instances as unknown[]) : [];
    const names = ids.map((i) => n.instanceName(c.tab_id, i) ?? "a part");
    return names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : listJoin(names);
  };
  const lower = label.charAt(0).toLowerCase() + label.slice(1);
  if (!o) return { kind: "add", lead: label, text: `added (${parts(v)})${where}`, sentence: `added ${lower} (${parts(v)})` };
  if (!v) return { kind: "del", lead: label, text: `removed (${parts(o)})${where}`, sentence: `removed an explode step (${parts(o)})` };
  const clauses: Clause[] = [];
  if (!same(o.translate, v.translate)) clauses.push(fieldClause("Offset", o.translate, v.translate, " mm"));
  if (!same(o.instances, v.instances)) clauses.push({ text: "parts changed", verb: "changed the parts of" });
  if (o.order !== v.order) clauses.push({ text: "reordered", verb: "reordered" });
  return combine(label, lower, clauses, where);
}

function connectorWords(c: EntryChange, n: Names, where: string): Described {
  const it = (isObj(c.new) ? c.new : isObj(c.old) ? c.old : {}) as Obj;
  const on = n.instanceName(c.tab_id, it.instance) ?? "a part";
  const lead = `Connector on ${on}`;
  if (c.old == null) return { kind: "add", lead, text: `added${where}`, sentence: `added a connector on ${on}` };
  if (c.new == null) return { kind: "del", lead, text: `removed${where}`, sentence: `removed a connector on ${on}` };
  return { kind: "mod", lead, text: `moved${where}`, sentence: `moved a connector on ${on}` };
}

// ---------------------------------------------------------------- BOM

/** The BOM's column labels (tabs/bomData.ts BOM_COLUMNS), kept here so history needs no BOM code. */
const BOM_LABEL: Record<string, string> = {
  part_number: "Part number", name: "Name", description: "Description", qty: "Qty", material: "Material", vendor: "Vendor",
  mass: "Mass", cost: "Unit cost", ext_cost: "Extended cost", purchased: "Purchased",
};

/** "Axle 8mm (Elbow 64)" for the BOM line `"<tab>:<part>@Elbow 64"`. */
function bomLineName(key: string, n: Names, props: Obj | null): string {
  const at = key.indexOf("@");
  const base = at < 0 ? key : key.slice(0, at);
  const colon = base.indexOf(":");
  const [tab, part] = colon < 0 ? [base, ""] : [base.slice(0, colon), base.slice(colon + 1)];
  const configuration = at < 0 ? null : key.slice(at + 1);
  const name = str(props?.name) ?? n.partName(tab, part) ?? (n.tabType(tab) ? n.tabName(tab) : "a part");
  return configuration ? `${name} (${configuration})` : name;
}

function bomPropertyWords(c: EntryChange, n: Names): Described {
  const o = isObj(c.old) ? c.old : {};
  const v = isObj(c.new) ? c.new : {};
  const name = bomLineName(c.id, n, isObj(c.old) ? c.old : isObj(c.new) ? c.new : null);
  const clauses: Clause[] = [];
  for (const k of [...new Set([...Object.keys(o), ...Object.keys(v)])]) {
    if (same(o[k], v[k])) continue;
    if (k === "purchased") {
      const yes = !!v[k];
      clauses.push({ text: yes ? "marked purchased" : "marked not purchased", say: (x) => `marked ${x} ${yes ? "purchased" : "not purchased"}` });
    } else if (k === "name") {
      const nn = str(v[k]);
      clauses.push(nn ? { text: `renamed to ${nn}`, say: (x) => `renamed ${x} to ${nn}` } : { text: "BOM name cleared", say: (x) => `cleared the BOM name of ${x}` });
    } else {
      clauses.push(fieldClause(BOM_LABEL[k] ?? humanize(k), o[k], v[k]));
    }
  }
  return combine(name, name, clauses, "");
}

function settingsWords(c: EntryChange, n: Names, labels: Record<string, string>, values: (k: string, v: unknown) => string): Described {
  const o = isObj(c.old) ? c.old : {};
  const v = isObj(c.new) ? c.new : {};
  const lead = `${n.tabName(c.tab_id)} settings`;
  const clauses: Clause[] = [];
  for (const k of [...new Set([...Object.keys(o), ...Object.keys(v)])]) {
    if (same(o[k], v[k])) continue;
    if (k === "hidden_columns") {
      const was = new Set(Array.isArray(o[k]) ? (o[k] as string[]) : []);
      const now = new Set(Array.isArray(v[k]) ? (v[k] as string[]) : []);
      const hid = [...now].filter((x) => !was.has(x)).map((x) => BOM_LABEL[x] ?? humanize(x));
      const showed = [...was].filter((x) => !now.has(x)).map((x) => BOM_LABEL[x] ?? humanize(x));
      if (hid.length) clauses.push({ text: `${listJoin(hid)} ${hid.length > 1 ? "columns" : "column"} hidden`, say: () => `hid the ${listJoin(hid)} ${hid.length > 1 ? "columns" : "column"}` });
      if (showed.length) clauses.push({ text: `${listJoin(showed)} ${showed.length > 1 ? "columns" : "column"} shown`, say: () => `showed the ${listJoin(showed)} ${showed.length > 1 ? "columns" : "column"}` });
      continue;
    }
    if (k === "item_numbers") {
      clauses.push({ text: "items renumbered", verb: "renumbered the items of" });
      continue;
    }
    const label = labels[k] ?? humanize(k);
    const after = values(k, v[k]);
    clauses.push(chip(label, values(k, o[k]), after, () => `set the ${label.toLowerCase()} to ${after}`));
  }
  return combine(lead, n.tabName(c.tab_id), clauses, "");
}

// ---------------------------------------------------------------- drawings

const ANNOTATION: Record<string, [string, string]> = {
  dimension: ["dimension", "dimensions"], note: ["note", "notes"], gdt: ["feature control frame", "feature control frames"],
  datum: ["datum", "datums"], datum_target: ["datum target", "datum targets"], surface_finish: ["surface finish symbol", "surface finish symbols"],
  balloon: ["balloon", "balloons"], center_mark: ["centre mark", "centre marks"], centerline: ["centreline", "centrelines"],
  hole_callout: ["hole callout", "hole callouts"], bom_table: ["BOM table", "BOM tables"], weld_symbol: ["weld symbol", "weld symbols"],
};
const annotationWord = (type: string, count: number) => {
  const [one, many] = ANNOTATION[type] ?? [humanize(type).toLowerCase(), `${humanize(type).toLowerCase()}s`];
  return count === 1 ? `${article(one)}` : `${count} ${many}`;
};

function viewLabel(v: Obj): string {
  const k = isObj(v.kind) ? v.kind : {};
  if (k.type === "base") return typeof k.orientation === "string" ? `${humanize(k.orientation)} view` : "Base view";
  if (k.type === "section") return `Section ${str(k.label) ?? "view"}`;
  if (k.type === "detail") return `Detail ${str(k.label) ?? "view"}`;
  return `${humanize(String(k.type ?? "drawing"))} view`;
}

const byId = (xs: unknown) => new Map((Array.isArray(xs) ? xs : []).filter(isObj).map((x) => [String(x.id), x]));

function sizeText(s: unknown): string {
  if (typeof s === "string") return s;
  if (isObj(s) && isObj(s.custom)) return `${s.custom.w} × ${s.custom.h} mm`;
  return "none";
}

function sheetWords(c: EntryChange, where: string): Described {
  const o = isObj(c.old) ? c.old : null;
  const v = isObj(c.new) ? c.new : null;
  const raw = str(v?.name) ?? str(o?.name) ?? "a sheet";
  const lead = /sheet/i.test(raw) ? raw : `Sheet ${raw}`;
  if (!o) return { kind: "add", lead, text: `added${where}`, sentence: `added ${lead}` };
  if (!v) return { kind: "del", lead, text: `removed${where}`, sentence: `removed ${lead}` };
  const oldRaw = str(o.name) ?? raw;
  const oldLead = /sheet/i.test(oldRaw) ? oldRaw : `Sheet ${oldRaw}`;
  const clauses: Clause[] = [];
  if (oldRaw !== raw) clauses.push({ text: `renamed to ${raw}`, verb: "renamed", say: () => `renamed ${oldLead} to ${raw}` });
  if (!same(o.size, v.size)) clauses.push(fieldClause("Size", sizeText(o.size), sizeText(v.size)));
  if (!!o.landscape !== !!v.landscape) clauses.push(fieldClause("Orientation", o.landscape ? "Landscape" : "Portrait", v.landscape ? "Landscape" : "Portrait"));
  if (!same(o.projection, v.projection)) clauses.push(fieldClause("Projection", humanize(String(o.projection ?? "")), humanize(String(v.projection ?? ""))));

  const vo = byId(o.views);
  const vn = byId(v.views);
  const added = [...vn.keys()].filter((k) => !vo.has(k)).map((k) => viewLabel(vn.get(k)!));
  const removed = [...vo.keys()].filter((k) => !vn.has(k)).map((k) => viewLabel(vo.get(k)!));
  const kept = [...vn.keys()].filter((k) => vo.has(k) && !same(vo.get(k), vn.get(k)));
  const movedOnly = kept.filter((k) => same({ ...vo.get(k), position: null }, { ...vn.get(k), position: null }));
  const changed = kept.filter((k) => !movedOnly.includes(k)).map((k) => viewLabel(vn.get(k)!));
  const moved = movedOnly.map((k) => viewLabel(vn.get(k)!));
  const views = (xs: string[]) => (xs.length === 1 ? xs[0] : `${xs.length} views`);
  const theViews = (xs: string[]) => (xs.length === 1 ? `the ${xs[0]}` : `${xs.length} views`);
  if (added.length) clauses.push({ text: `${views(added)} added`, verb: `added ${theViews(added)} to` });
  if (removed.length) clauses.push({ text: `${views(removed)} removed`, verb: `removed ${theViews(removed)} from` });
  if (changed.length) clauses.push({ text: `${views(changed)} changed`, verb: `changed ${theViews(changed)} on` });
  if (moved.length) clauses.push({ text: `${views(moved)} moved`, verb: `moved ${theViews(moved)} on` });

  const ao = byId(o.annotations);
  const an = byId(v.annotations);
  const tally = (ids: string[], from: Map<string, Obj>) => {
    const m = new Map<string, number>();
    for (const id of ids) {
      const t = String(from.get(id)?.type ?? "annotation");
      m.set(t, (m.get(t) ?? 0) + 1);
    }
    return [...m.entries()].map(([t, k]) => annotationWord(t, k));
  };
  // "Note added", "2 dimensions and a note added".
  const cap = (xs: string[]) => (xs.length === 1 ? xs[0].replace(/^an? /, "") : listJoin(xs)).replace(/^./, (x) => x.toUpperCase());
  const aAdded = tally([...an.keys()].filter((k) => !ao.has(k)), an);
  const aRemoved = tally([...ao.keys()].filter((k) => !an.has(k)), ao);
  const aChanged = tally([...an.keys()].filter((k) => ao.has(k) && !same(ao.get(k), an.get(k))), an);
  if (aAdded.length) clauses.push({ text: `${cap(aAdded)} added`, verb: `added ${listJoin(aAdded)} to` });
  if (aRemoved.length) clauses.push({ text: `${cap(aRemoved)} removed`, verb: `removed ${listJoin(aRemoved)} from` });
  if (aChanged.length) clauses.push({ text: `${cap(aChanged)} changed`, verb: `changed ${listJoin(aChanged)} on` });
  if (!same(o.title_block, v.title_block)) clauses.push({ text: "title block changed", verb: "changed the title block of" });
  if (!same(o.revision_table, v.revision_table)) {
    const grew = (Array.isArray(v.revision_table) ? v.revision_table.length : 0) > (Array.isArray(o.revision_table) ? o.revision_table.length : 0);
    clauses.push(grew ? { text: "revision added", verb: "added a revision to" } : { text: "revision table changed", verb: "changed the revision table of" });
  }
  if (!clauses.length && !same(o.order, v.order)) clauses.push({ text: "reordered", verb: "reordered" });
  return combine(oldLead, oldLead, clauses, where);
}

const DRAWING_LABEL: Record<string, string> = { standard: "Standard", units: "Units", default_precision: "Precision", font_height: "Text height", decimal_separator: "Decimal separator" };
const drawingValue = (k: string, v: unknown) => (v == null ? "none" : k === "standard" ? String(v).toUpperCase() : k === "font_height" ? valueText(v, " mm") : k === "default_precision" ? `${v} decimals` : humanize(String(v)));

// ---------------------------------------------------------------- Component part properties

function partWords(c: EntryChange, n: Names): Described {
  const o = isObj(c.old) ? c.old : {};
  const v = isObj(c.new) ? c.new : {};
  const name = str(o.name) ?? str(v.name) ?? n.partName(c.tab_id, c.id) ?? `a part of ${n.tabName(c.tab_id)}`;
  const clauses: Clause[] = [];
  for (const k of [...new Set([...Object.keys(o), ...Object.keys(v)])]) {
    if (same(o[k], v[k])) continue;
    if (k === "name") {
      const nn = str(v.name);
      clauses.push(nn ? { text: `renamed to ${nn}`, verb: "renamed", say: (x) => `renamed ${x} to ${nn}` } : { text: "name reset", verb: "reset the name of" });
    } else if (k === "color") clauses.push({ text: "colour changed", verb: "changed the colour of" });
    else if (k === "density") clauses.push(fieldClause("Density", o[k], v[k], " g/cm³"));
    else if (k === "material") clauses.push(fieldClause("Material", o[k], v[k]));
    else clauses.push(fieldClause(humanize(k), o[k], v[k]));
  }
  return combine(name, name, clauses, "");
}

// ---------------------------------------------------------------- everything

function genericWords(c: EntryChange, where: string): Described {
  const it = (isObj(c.new) ? c.new : isObj(c.old) ? c.old : {}) as Obj;
  const what = humanize(c.collection.replace(/ies$/, "y").replace(/s$/, ""));
  const name = str(it.name) ?? str(it.label);
  const lead = name ? `${what} ${truncate(name, 40)}` : what;
  const lower = lead.charAt(0).toLowerCase() + lead.slice(1);
  if (c.old == null) return { kind: "add", lead, text: `added${where}`, sentence: name ? `added ${lower}` : `added ${article(lower)}` };
  if (c.new == null) return { kind: "del", lead, text: `removed${where}`, sentence: name ? `removed ${lower}` : `removed ${article(lower)}` };
  return { kind: "mod", lead, text: `changed${where}`, sentence: name ? `changed ${lower}` : `changed ${article(lower)}` };
}

/** The mate a connector belongs to, among the changes first, then in the document. */
function owningMate(c: EntryChange, changes: readonly EntryChange[], n: Names): string | null {
  const holds = (m: unknown) => isObj(m) && (m.a === c.id || m.b === c.id);
  const ch = changes.find((x) => x.tab_id === c.tab_id && x.collection === "mates" && (holds(x.new) || holds(x.old)));
  if (ch) return ch.id;
  const m = n.all(c.tab_id, "mates").find(holds);
  return m && typeof m.id === "string" ? m.id : null;
}

/**
 * Entity changes in words, in the order given. A connector that belongs
 * to a mate is folded into the mate's row ("re-placed"): people place mates,
 * not connectors, so a mate and its connectors read as one change.
 */
export function entryWords(changes: readonly EntryChange[], doc: Document | null | undefined): EntryWords[] {
  const n = new Names(doc, changes);
  const out: EntryWords[] = [];
  const replaced = new Set<string>();
  const folded = new Set<EntryChange>();
  for (const c of changes) {
    if (c.collection !== "connectors") continue;
    const m = owningMate(c, changes, n);
    if (!m) continue;
    folded.add(c);
    replaced.add(`${c.tab_id}\u0000${m}`);
  }
  const mateRows = new Set(changes.filter((c) => c.collection === "mates").map((c) => `${c.tab_id}\u0000${c.id}`));
  // A mate whose only change is its connectors gets a row of its own.
  const extra: EntryChange[] = [];
  for (const k of replaced) {
    if (mateRows.has(k)) continue;
    const [tab, id] = k.split("\u0000");
    const m = n.get(tab, "mates", id);
    if (m) extra.push({ tab_id: tab, collection: "mates", id, old: m, new: m });
  }
  for (const c of [...changes, ...extra]) {
    if (folded.has(c) || (c.old == null && c.new == null)) continue;
    const type = c.tab_type ?? n.tabType(c.tab_id);
    const where = type === "assembly" || type === "drawing" || type === "bom" || type === "cam" || type === "sim" || type === "canvas" ? ` in ${n.tabName(c.tab_id)}` : "";
    let d: Described;
    if (type === "part_studio" && c.collection === "parts") d = partWords(c, n);
    else if (type === "assembly" && c.collection === "instances") d = instanceWords(c, where);
    else if (type === "assembly" && c.collection === "mates") d = mateWords(c, where, replaced.has(`${c.tab_id}\u0000${c.id}`));
    else if (type === "assembly" && c.collection === "connectors") d = connectorWords(c, n, where);
    else if (type === "assembly" && c.collection === "relations") d = relationWords(c, n, where);
    else if (type === "assembly" && c.collection === "explode_steps") d = explodeWords(c, n, where);
    else if (type === "bom" && c.collection === "properties") d = bomPropertyWords(c, n);
    else if (type === "bom" && c.collection === "settings")
      d = settingsWords(c, n, { assembly: "Assembly", view: "View", filter: "Filter", currency: "Currency" }, (k, v) => (v == null ? "none" : k === "assembly" ? n.tabName(String(v)) : k === "currency" ? String(v) : humanize(String(v))));
    else if (type === "drawing" && c.collection === "sheets") d = sheetWords(c, where);
    else if (type === "drawing" && c.collection === "settings") d = settingsWords(c, n, DRAWING_LABEL, drawingValue);
    else d = genericWords(c, where);
    out.push({ ...d, key: `${c.tab_id}:${c.collection}:${c.id}`, tabId: c.tab_id });
  }
  // What people did first; parts that only moved (often the solver's doing) after.
  return out.map((r, i) => [r, i] as const).sort((a, b) => Number(!!a[0].moveOnly) - Number(!!b[0].moveOnly) || a[1] - b[1]).map(([r]) => r);
}

/**
 * A history line for entity edits: "BOM 1: marked Axle 8mm (Elbow 64)
 * purchased", "Assembly 1: added mate J2 (revolute) and moved 2 parts". Parts
 * that only moved (the solver placing them) are counted, not listed. Null
 * when there is nothing to say.
 */
export function entrySummary(changes: readonly EntryChange[], doc: Document | null | undefined): string | null {
  const rows = entryWords(changes, doc);
  if (!rows.length) return null;
  const main = rows.filter((r) => !r.moveOnly);
  const moves = rows.filter((r) => r.moveOnly);
  const bits: string[] = [];
  if (main.length) bits.push(main[0].sentence);
  if (main.length > 1) bits.push(plural(main.length - 1, "more change", "more changes"));
  if (moves.length === 1 && !main.length) bits.push(moves[0].sentence);
  else if (moves.length) bits.push(`moved ${plural(moves.length, "part", "parts")}`);
  const tab = new Names(doc, changes).tabName((main[0] ?? moves[0]).tabId);
  return `${tab}: ${listJoin(bits)}`;
}

type EntryOp = Extract<Op, { op: "set_entry" }>;

/** The `set_entry` ops of an op, flattened; null when it holds anything else. */
export function entryOps(op: unknown): EntryOp[] | null {
  const out: EntryOp[] = [];
  const walk = (o: unknown): boolean => {
    if (!isObj(o)) return false;
    if (o.op === "batch" && Array.isArray(o.ops)) return o.ops.every(walk);
    if (o.op !== "set_entry") return false;
    out.push(o as unknown as EntryOp);
    return true;
  };
  return walk(op) && out.length ? out : null;
}

const opKey = (o: EntryOp) => `${o.tab}\u0000${o.collection}\u0000${o.id}`;

/**
 * The changes an entity edit made, from the op and its inverse (history
 * entries carry both). An entity set twice in one batch is one change: its
 * value before the first write, after the last.
 */
export function changesFromOps(op: unknown, inverse: unknown): EntryChange[] | null {
  const ops = entryOps(op);
  const inv = entryOps(inverse);
  if (!ops || !inv) return null;
  // The inverse runs in reverse order, so its last write of an entity holds the value from before the first.
  const old = new Map(inv.map((o) => [opKey(o), o.value]));
  const now = new Map(ops.map((o) => [opKey(o), o]));
  return [...now.values()].map((o) => ({ tab_id: o.tab, collection: o.collection, id: o.id, old: old.get(opKey(o)) ?? null, new: o.value ?? null })).filter((c) => !same(c.old, c.new));
}

/** The changes an entity edit makes to `before` (the document it is applied to). */
export function changesOnDoc(op: unknown, before: Document): EntryChange[] | null {
  const ops = entryOps(op);
  if (!ops) return null;
  const n = new Names(before, []);
  const now = new Map(ops.map((o) => [opKey(o), o]));
  return [...now.values()]
    .map((o) => ({ tab_id: o.tab, collection: o.collection, id: o.id, old: n.collections(o.tab)[o.collection]?.[o.id] ?? null, new: o.value ?? null }))
    .filter((c) => !same(c.old, c.new));
}

/**
 * A history line gc-server stored for an entity edit, said again in words
 * (F31: "BOM 1: set propertie ps_x:y@Elbow 64" becomes "BOM 1: marked Axle
 * 8mm (Elbow 64) purchased"). Only lines the server generated are reworded,
 * the ones that start with the tab's name or count changes; a client's own
 * label ("Assistant: …") stands. "Undo: " and "Redo: " are kept. Null when
 * the line stands as it is.
 */
export function rewordHistory(summary: string, changes: readonly EntryChange[] | null, doc: Document | null | undefined): string | null {
  if (!changes?.length || !doc) return null;
  const m = /^(Undo|Redo): ([\s\S]*)$/.exec(summary);
  const core = m ? m[2] : summary;
  const tab = new Names(doc, changes).tabName(changes[0].tab_id);
  if (!/^\d+ changes$/.test(core) && !core.startsWith(`${tab}: `)) return null;
  const words = entrySummary(changes, doc);
  return words ? (m ? `${m[1]}: ${words}` : words) : null;
}

/**
 * The line for an op another client made, as it arrives (`before` is the
 * document it applies to): reworded like `rewordHistory`. An undo's op puts
 * back the old values, so it is worded as the change it undoes.
 */
export function rewordLive(summary: string, op: unknown, before: Document): string | null {
  const ch = changesOnDoc(op, before);
  const undo = summary.startsWith("Undo: ");
  return rewordHistory(summary, undo ? ch?.map((c) => ({ ...c, old: c.new, new: c.old })) ?? null : ch, before);
}

/** A history summary for an entity edit applied to `before`, or null for other ops. */
export function entryOpSummary(op: unknown, before: Document): string | null {
  const ch = changesOnDoc(op, before);
  return ch ? entrySummary(ch, before) : null;
}
