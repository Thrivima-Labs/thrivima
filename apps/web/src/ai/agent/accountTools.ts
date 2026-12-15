/**
 * The Assistant beyond the open document: every document the user can open
 * on their account.
 *
 * - find_documents: search them by name (the dashboard's search).
 * - read_document: a document's tabs, and for a Component its features,
 *   variables and parts with sizes (rebuilt by that document), so the model
 *   can base a design here on one there.
 * - edit_other_document: change variables, feature values or suppression
 *   in another document, as one edit there. It can't be taken back from
 *   this chat's change card, so it asks the user first (confirmed), rebuilds
 *   what it touched, and undoes its own edit if that broke a feature.
 *
 * Bringing parts in stays with the existing tools, which take a document id:
 * add_derived (a Component, linked) and insert_instance (an assembly).
 */
import type { ToolDef, ToolResult } from "@graphicad/ai-core";
import { api } from "../../api/http";
import type { DocInfo } from "../../api/types";
import { orderedFeatures, orderedTabs, type Document, type Feature, type Op, type ParamValue, type Tab } from "../../doc/types";
import { serverRegen } from "../../partstudio/serverRegen";
import { loadLinked, reloadLinked } from "../../tabs/assembly/crossDoc";
import { regenView, type AgentTransaction } from "./transaction";

const NO_SERVER = "Other documents live on a Thrivima account; this document is not on one, so only it can be used here.";
const round = (n: number) => Math.round(n * 1000) / 1000;
const show = (v: unknown) => JSON.stringify(v);

/** The document's head as stored (not the cached copy linked parts use: it may be older). */
async function fetchDoc(id: string): Promise<Document> {
  return (await api<{ doc: Document }>("GET", `/documents/${encodeURIComponent(id)}/branches/main`)).doc;
}

const byIdOrName = <T extends { id: string; name: string }>(list: T[], key: string): T | undefined =>
  list.find((x) => x.id === key) ?? list.find((x) => x.name.toLowerCase() === key.toLowerCase());

function tabIn(doc: Document, key: unknown): { tab?: Tab; error?: string } {
  const tabs = orderedTabs(doc);
  if (typeof key !== "string" || !key.trim()) return { error: `name a tab: ${tabs.map((t) => t.name).join(", ")}` };
  const tab = byIdOrName(tabs, key.trim());
  return tab ? { tab } : { error: `${doc.name} has no tab ${show(key)}; tabs: ${tabs.map((t) => t.name).join(", ")}` };
}

/** One line per parameter worth reading: expressions, choices, booleans and text, not sketch data or refs. */
function paramsOf(f: Feature): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f.params ?? {}) as [string, ParamValue][]) {
    if (v.t === "expr" || v.t === "choice" || v.t === "text") {
      if (typeof v.v === "string" && v.v && v.v.length <= 80) out[k] = v.v;
    } else if (v.t === "bool") out[k] = v.v;
  }
  return out;
}

function tabSummary(doc: Document, t: Tab): Record<string, unknown> {
  const k = t.kind;
  const base = { id: t.id, name: t.name, type: k.type };
  if (k.type === "part_studio") {
    const parts = Object.values((k.collections?.parts ?? {}) as Record<string, { name?: string }>).map((p) => p.name).filter(Boolean);
    return {
      ...base,
      features: Object.keys(k.features ?? {}).length,
      ...(Object.keys(k.variables ?? {}).length ? { variables: k.variables } : {}),
      ...(Object.keys(k.configurations ?? {}).length ? { configurations: Object.keys(k.configurations ?? {}) } : {}),
      ...(parts.length ? { named_parts: parts } : {}),
    };
  }
  if (k.type === "assembly") {
    const inst = Object.values((k.collections?.instances ?? {}) as Record<string, { name: string; source?: { document?: string; tab?: string; version?: unknown } }>);
    return {
      ...base,
      instances: inst.length,
      parts: inst.slice(0, 40).map((i) => {
        const src = i.source;
        const own = !src?.document || src.document === doc.id || src.version === undefined;
        return own ? `${i.name} (${doc.tabs[src?.tab ?? ""]?.name ?? "?"})` : `${i.name} (linked from another document)`;
      }),
    };
  }
  return base;
}

export function accountTools(tx: AgentTransaction): ToolDef[] {
  const here = () => tx.doc().id;
  const offline = () => !!tx.kernelReason();

  const find: ToolDef = {
    name: "find_documents",
    description:
      "Search every document the user can open on their account, by name or description (empty query: the most recent). Returns ids for read_document, add_derived {document, tab}, insert_instance {document, part_studio} and edit_other_document. Use it whenever the user names another document, file or design.",
    parameters: { type: "object", properties: { query: { type: "string", maxLength: 100 } }, additionalProperties: false },
    async run(args): Promise<ToolResult> {
      if (offline()) return { ok: false, error: NO_SERVER };
      const q = typeof args.query === "string" ? args.query.trim() : "";
      const list = await api<DocInfo[]>("GET", `/documents?limit=20${q ? `&q=${encodeURIComponent(q)}` : ""}`);
      return {
        ok: true,
        documents: list.map((d) => ({ id: d.id, name: d.name, project: d.project_name, ...(d.id === here() ? { open_now: true } : {}), edited: new Date(d.updated_at).toISOString().slice(0, 10) })),
        ...(list.length ? {} : { note: q ? `Nothing matches ${show(q)}; try fewer words.` : "The user has no documents yet." }),
      };
    },
  };

  const read: ToolDef = {
    name: "read_document",
    description:
      "Read another document (id from find_documents, or an @mention whose ref is doc:<document id>/tab:<tab id>): its tabs; with tab, that Component's features with their values, variables, configurations and parts (sizes, volume) as it rebuilds, or that assembly's parts. Use it to copy or match a design from there.",
    parameters: {
      type: "object",
      properties: { document: { type: "string", minLength: 1 }, tab: { type: "string", description: "A tab's id or name, for its details" } },
      required: ["document"],
      additionalProperties: false,
    },
    async run(args): Promise<ToolResult> {
      if (offline()) return { ok: false, error: NO_SERVER };
      const id = String(args.document).trim();
      let doc: Document;
      try {
        doc = id === here() ? tx.doc() : await fetchDoc(id);
      } catch {
        return { ok: false, error: `document: ${show(id)} can't be opened; check the id with find_documents (the user may have no access).` };
      }
      const out: ToolResult = {
        ok: true,
        document: { id: doc.id, name: doc.name, units: doc.units, ...(id === here() ? { open_now: true } : {}) },
        ...(Object.keys(doc.variables ?? {}).length ? { document_variables: doc.variables } : {}),
        tabs: orderedTabs(doc).map((t) => tabSummary(doc, t)),
      };
      if (args.tab === undefined) return out;
      const { tab, error } = tabIn(doc, args.tab);
      if (!tab) return { ok: false, error: `tab: ${error}` };
      if (tab.kind.type !== "part_studio") return { ...out, tab: tabSummary(doc, tab) };
      const ps = tab.kind;
      const features = orderedFeatures(ps).slice(0, 80).map((f) => ({ id: f.id, name: f.name, kind: f.kind, ...(f.suppressed ? { suppressed: true } : {}), params: paramsOf(f) }));
      const r = id === here() ? null : await loadLinked({ document: doc.id, version: null, tab: tab.id, configuration: null });
      const view = r && !r.linkProblem ? regenView(r) : null;
      const parts = view?.bodies.map((b) => {
        const size = b.bbox ? b.bbox.max.map((v, i) => round(v - b.bbox!.min[i])) : undefined;
        return { id: b.id, name: b.name, kind: b.kind, ...(size ? { size_mm: size, box_min_mm: b.bbox!.min.map(round) } : {}), ...(b.volume ? { volume_mm3: round(b.volume) } : {}) };
      });
      return {
        ...out,
        tab: { id: tab.id, name: tab.name, features, ...(ps.variables ? { variables: ps.variables } : {}) },
        ...(parts ? { parts } : id === here() ? {} : { parts_note: r?.message ?? "Its parts could not be rebuilt here." }),
        next: "Bring its parts into the open Component, linked: add_derived {document, tab, parts}. Place one in an assembly: insert_instance {document, part_studio, part}.",
      };
    },
  };

  const edit: ToolDef = {
    name: "edit_other_document",
    description:
      "Change another document (not the open one: use the normal tools for that), as one edit there: set variables, feature values or suppression. This chat's Undo can't take it back, so first tell the user exactly what changes in which document and call with confirmed: true only after they agree. Rebuilds what it touched and undoes itself if a feature breaks.",
    parameters: {
      type: "object",
      properties: {
        document: { type: "string", minLength: 1 },
        changes: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              tab: { type: "string", description: "Component id or name; without it a variable is a document variable" },
              variable: { type: "string", description: "Variable to set (created if missing)" },
              feature: { type: "string", description: "Feature id or name (read_document)" },
              param: { type: "string", description: "With feature: the parameter key (read_document lists them)" },
              value: { type: ["string", "number", "boolean"], description: "An expression (\"40 mm\", \"width / 2\"), a choice id, or true/false; a bare number takes the unit the old value had" },
              suppressed: { type: "boolean", description: "With feature: suppress or restore it" },
            },
            additionalProperties: false,
          },
        },
        label: { type: "string", maxLength: 80, description: "What its history calls the edit" },
        confirmed: { type: "boolean" },
      },
      required: ["document", "changes"],
      additionalProperties: false,
    },
    async run(args): Promise<ToolResult> {
      if (offline()) return { ok: false, error: NO_SERVER };
      const id = String(args.document).trim();
      if (id === here()) return { ok: false, error: "That is the open document: change it with the normal tools, so the change card can undo it." };
      let doc: Document;
      try {
        doc = await fetchDoc(id);
      } catch {
        return { ok: false, error: `document: ${show(id)} can't be opened; check the id with find_documents.` };
      }
      const ops: Op[] = [];
      const said: string[] = [];
      const touched = new Set<string>();
      const changes = args.changes as Record<string, unknown>[];
      for (const [i, c] of changes.entries()) {
        const at = `changes[${i}]`;
        let tab: Tab | undefined;
        if (c.tab !== undefined) {
          const r = tabIn(doc, c.tab);
          if (!r.tab) return { ok: false, error: `${at}.tab: ${r.error}` };
          tab = r.tab;
        }
        if (typeof c.variable === "string") {
          const old = tab?.kind.type === "part_studio" ? tab.kind.variables?.[c.variable] : doc.variables?.[c.variable];
          const expr = typeof c.value === "number" ? `${c.value} ${unitOf(old) ?? doc.units ?? "mm"}` : typeof c.value === "string" ? c.value.trim() : null;
          if (!expr) return { ok: false, error: `${at}.value: an expression for ${c.variable}` };
          if (tab) {
            if (tab.kind.type !== "part_studio") return { ok: false, error: `${at}.tab: ${tab.name} is not a Component` };
            ops.push({ op: "set_variable", tab: tab.id, name: c.variable, expr } as Op);
            touched.add(tab.id);
          } else {
            ops.push({ op: "set_doc_variable", name: c.variable, expr } as Op);
            for (const t of orderedTabs(doc)) if (t.kind.type === "part_studio") touched.add(t.id);
          }
          said.push(`${c.variable}: ${old ?? "(new)"} → ${expr}${tab ? ` in ${tab.name}` : " (document variable)"}`);
          continue;
        }
        if (typeof c.feature !== "string") return { ok: false, error: `${at}: give variable, or feature with param or suppressed` };
        if (!tab || tab.kind.type !== "part_studio") return { ok: false, error: `${at}.tab: the Component the feature is in` };
        const f = byIdOrName(orderedFeatures(tab.kind), c.feature);
        if (!f) return { ok: false, error: `${at}.feature: ${tab.name} has no feature ${show(c.feature)}` };
        touched.add(tab.id);
        if (typeof c.suppressed === "boolean") {
          ops.push({ op: "set_suppressed", tab: tab.id, feature: f.id, suppressed: c.suppressed } as Op);
          said.push(`${f.name}: ${c.suppressed ? "suppressed" : "restored"} in ${tab.name}`);
          continue;
        }
        if (typeof c.param !== "string" || c.value === undefined) return { ok: false, error: `${at}: param and value, or suppressed` };
        const old = f.params?.[c.param] as ParamValue | undefined;
        if (!old) return { ok: false, error: `${at}.param: ${f.name} has no ${show(c.param)}; it has ${Object.keys(f.params ?? {}).join(", ")}` };
        const value = paramValue(old, c.value);
        if (!value) return { ok: false, error: `${at}.value: ${c.param} is ${old.t === "refs" || old.t === "json" ? "geometry, not a value that can be set here" : `a ${old.t}; give ${old.t === "bool" ? "true or false" : "a string"}`}` };
        ops.push({ op: "set_param", tab: tab.id, feature: f.id, key: c.param, value } as Op);
        said.push(`${f.name} ${c.param}: ${show(old.v)} → ${show(value.v)} in ${tab.name}`);
      }
      if (args.confirmed !== true) {
        return {
          ok: false,
          needs_confirmation: true,
          planned: said,
          error: `This changes “${doc.name}”, which this chat's Undo can't take back. Tell the user these changes in one or two lines and ask them to confirm; call again with confirmed: true only after they agree.`,
        };
      }
      // What was already broken there is not this edit's doing.
      const tabs = [...touched].slice(0, 6);
      const regen = serverRegen(id, "main");
      const broken = async (d: Document) => {
        const out = new Map<string, string>();
        for (const t of tabs) {
          const r = await regen.regen(d, t, null, null).catch(() => null);
          for (const [fid, s] of Object.entries(r?.features ?? {})) if (s.status === "error") out.set(`${t}/${fid}`, `${d.tabs[t]?.name}: ${(d.tabs[t]?.kind as { features?: Record<string, Feature> }).features?.[fid]?.name ?? fid}: ${s.message ?? "failed"}`);
        }
        return out;
      };
      const before = await broken(doc);
      const op: Op = ops.length === 1 ? ops[0] : ({ op: "batch", ops } as Op);
      const label = typeof args.label === "string" && args.label.trim() ? args.label.trim() : `Assistant: ${said[0]}${said.length > 1 ? ` and ${said.length - 1} more` : ""}`;
      try {
        await api("POST", `/documents/${encodeURIComponent(id)}/branches/main/ops`, { op, label });
      } catch (e) {
        return { ok: false, error: `“${doc.name}” refused the change: ${e instanceof Error ? e.message : String(e)}` };
      }
      const after = await broken(await fetchDoc(id));
      const fresh = [...after].filter(([k]) => !before.has(k)).map(([, v]) => v);
      if (fresh.length) {
        await api("POST", `/documents/${encodeURIComponent(id)}/branches/main/undo`, { count: 1 }).catch(() => undefined);
        reloadLinked(id);
        return { ok: false, error: `The change broke ${fresh.join("; ")}, so it was undone in “${doc.name}”. Nothing changed there.` };
      }
      // Assemblies here that link its parts see the new version.
      reloadLinked(id);
      return { ok: true, document: doc.name, changed: said, rebuilt: tabs.map((t) => doc.tabs[t]?.name), summary: `Changed “${doc.name}”: ${said.join("; ")}. Its history has the edit, to undo it there.` };
    },
  };

  return [find, read, edit];
}

/** The unit word at the end of an expression ("40 mm" → "mm"), if any. */
function unitOf(expr: string | undefined): string | null {
  const m = expr ? /^\s*-?[\d.]+\s*([a-zA-Zµ°]+)\s*$/.exec(expr) : null;
  return m ? m[1] : null;
}

/** `v` as a value of the same kind as `old`, or null when it can't be. */
function paramValue(old: ParamValue, v: unknown): ParamValue | null {
  switch (old.t) {
    case "expr":
      if (typeof v === "number") {
        const u = unitOf(typeof old.v === "string" ? old.v : undefined);
        return { t: "expr", v: u ? `${v} ${u}` : String(v) };
      }
      return typeof v === "string" && v.trim() ? { t: "expr", v: v.trim() } : null;
    case "bool":
      return typeof v === "boolean" ? { t: "bool", v } : null;
    case "choice":
    case "text":
      return typeof v === "string" ? { t: old.t, v } : null;
    default:
      return null;
  }
}
