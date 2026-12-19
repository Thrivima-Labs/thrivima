/**
 * What the relationship graph needs from outside the document, in server
 * mode: other documents' names, versions and variables (at the version this
 * document uses and at their latest), who uses this document (the server's
 * used-by index), this document's own versions, and whether in-context
 * snapshots are stale. Local mode has none of it and the graph says so.
 */
import { useEffect, useMemo, useState } from "react";
import type { RelOptions, UsedByResponse, VersionRow } from "@graphicad/ai-core";
import { api, ApiError } from "../api/http";
import type { Document } from "../doc/types";
import { linkedDocument } from "../tabs/assembly/crossDoc";
import { captureInstances, instancesChanged, type StudioContext } from "../partstudio/r6/context";

/** Another document as this one uses it. */
export interface LinkedInfo {
  id: string;
  name: string;
  versions: VersionRow[] | null;
  branches: string[];
  /** Its document variables at each version this document uses ("" = main branch), and at its latest version. */
  variablesAt: Record<string, Record<string, string>>;
  /** Its tab names and kinds at each loaded version, for expanding a linked-document node in the graph. */
  tabsAt: Record<string, Record<string, { name: string; kind: string }>>;
  latest: VersionRow | null;
  /** It could not be read. */
  error?: string;
}

export interface RelationsData {
  opts: RelOptions;
  linked: Record<string, LinkedInfo>;
  /** The used-by index answered (false: an older server, or local mode). */
  usedByKnown: boolean;
  loading: boolean;
}

const field = (v: unknown, key: string): unknown => (v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined);

/** Other documents this one reads, with the versions it reads of each ("" = main branch / workspace). */
export function linkedRefs(doc: Document): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (d: string, v: string) => (out.get(d) ?? out.set(d, new Set()).get(d)!).add(v);
  for (const t of Object.values(doc.tabs)) {
    const k = t.kind;
    if (k.type === "part_studio") {
      for (const f of Object.values(k.features)) {
        if (f.kind !== "derived" || f.suppressed) continue;
        const d = f.params.document?.t === "text" ? f.params.document.v.trim() : "";
        if (d && d !== doc.id) add(d, f.params.version?.t === "text" ? f.params.version.v.trim() : "");
      }
    } else if (k.type === "assembly") {
      for (const inst of Object.values(k.collections.instances ?? {})) {
        const s = field(inst, "source");
        const d = field(s, "document");
        if (typeof d === "string" && d && d !== doc.id && s && typeof s === "object" && "version" in s) add(d, typeof field(s, "version") === "string" ? (field(s, "version") as string) : "");
      }
    }
  }
  return out;
}

const versionsCache = new Map<string, Promise<{ versions: VersionRow[]; branches: string[]; name: string }>>();
function versionsOf(id: string, fresh: boolean) {
  if (fresh) versionsCache.delete(id);
  let p = versionsCache.get(id);
  if (!p) {
    p = Promise.all([
      api<VersionRow[]>("GET", `/documents/${encodeURIComponent(id)}/versions`),
      api<{ name: string }[]>("GET", `/documents/${encodeURIComponent(id)}/branches`).catch(() => []),
      // The name people see (renaming a document changes the server's record, not the model's name).
      api<{ name: string }>("GET", `/documents/${encodeURIComponent(id)}`).then((d) => d.name, () => ""),
    ]).then(([versions, branches, name]) => ({ versions, branches: branches.map((b) => b.name), name }));
    versionsCache.set(id, p);
    p.catch(() => versionsCache.delete(id));
  }
  return p;
}

const latestOf = (rows: readonly VersionRow[]) => rows.reduce<VersionRow | null>((b, v) => (!b || v.created_at > b.created_at || (v.created_at === b.created_at && v.id > b.id) ? v : b), null);

/** Whether an in-context snapshot no longer matches the assembly (instances moved, added, removed). */
export function contextState(doc: Document, studio: string, ctx: unknown): "stale" | "synced" | undefined {
  const c = ctx as StudioContext;
  if (!c?.assembly || !doc.tabs[c.assembly] || !Array.isArray(c.instances)) return undefined;
  try {
    return instancesChanged(c.instances, captureInstances(doc, c.assembly, studio, c.instance ?? null)) ? "stale" : "synced";
  } catch {
    return undefined;
  }
}

/**
 * Loads what the graph needs from the server; `refresh` asks again (after a
 * version change). `docId` is the server's id of this document.
 */
export function useRelationsData(doc: Document, server: { docId: string } | undefined, refresh: number): RelationsData {
  const refs = useMemo(() => linkedRefs(doc), [doc]);
  const key = JSON.stringify([...refs].map(([d, v]) => [d, [...v].sort()]));
  const [linked, setLinked] = useState<Record<string, LinkedInfo>>({});
  const [usedBy, setUsedBy] = useState<UsedByResponse | null>(null);
  const [own, setOwn] = useState<VersionRow[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!server) return;
    let live = true;
    setLoading(true);
    const jobs: Promise<unknown>[] = [];
    for (const [id, used] of refs) {
      jobs.push(
        (async (): Promise<LinkedInfo> => {
          try {
            const { versions, branches, name: listed } = await versionsOf(id, refresh > 0);
            const latest = latestOf(versions);
            const at = new Set([...used, ...(latest ? [latest.id] : [])]);
            const variablesAt: Record<string, Record<string, string>> = {};
            const tabsAt: Record<string, Record<string, { name: string; kind: string }>> = {};
            let name = listed;
            await Promise.all(
              [...at].map(async (v) => {
                const d = await linkedDocument(id, v || null).catch(() => null);
                if (d) {
                  variablesAt[v] = d.variables ?? {};
                  tabsAt[v] = Object.fromEntries(Object.values(d.tabs).map((t) => [t.id, { name: t.name, kind: t.kind.type }]));
                  name ||= d.name;
                }
              }),
            );
            return { id, name: name || "Another document", versions, branches, variablesAt, tabsAt, latest };
          } catch (e) {
            return { id, name: "Another document", versions: null, branches: [], variablesAt: {}, tabsAt: {}, latest: null, error: e instanceof ApiError && (e.status === 403 || e.status === 404) ? "You cannot open this document." : "It could not be read." };
          }
        })().then((info) => live && setLinked((m) => ({ ...m, [id]: info }))),
      );
    }
    jobs.push(
      api<UsedByResponse>("GET", `/documents/${encodeURIComponent(server.docId)}/used-by`).then(
        (r) => live && setUsedBy(r),
        () => live && setUsedBy(null),
      ),
    );
    jobs.push(
      api<VersionRow[]>("GET", `/documents/${encodeURIComponent(server.docId)}/versions`).then(
        (r) => live && setOwn(r),
        () => live && setOwn(null),
      ),
    );
    void Promise.allSettled(jobs).then(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [key, server?.docId, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const opts = useMemo<RelOptions>(() => {
    const versions: Record<string, VersionRow[]> = {};
    const documentNames: Record<string, string> = {};
    for (const [id, l] of Object.entries(linked)) {
      if (l.versions) versions[id] = l.versions;
      if (l.name && l.name !== "Another document") documentNames[id] = l.name;
    }
    return {
      versions,
      documentNames,
      contextState: (studio, _id, ctx) => contextState(doc, studio, ctx),
      ...(usedBy ? { usedBy: usedBy.used_by, usedByHidden: usedBy.hidden } : {}),
      ...(own ? { ownVersions: own } : {}),
    };
  }, [linked, usedBy, own, doc]);

  return { opts, linked, usedByKnown: !!usedBy, loading };
}

/**
 * The same, once, for the Assistant's get_relationships and get_dependencies:
 * best effort, a part that cannot be read is left out (the tools say so).
 */
export async function loadRelationOptions(doc: Document, docId: string): Promise<RelOptions> {
  const versions: Record<string, VersionRow[]> = {};
  const documentNames: Record<string, string> = {};
  const ids = [...linkedRefs(doc).keys()].slice(0, 24);
  const [, usedBy, own] = await Promise.all([
    Promise.all(
      ids.map(async (id) => {
        const v = await versionsOf(id, false).catch(() => null);
        if (v) versions[id] = v.versions;
        const name = v?.name || (await linkedDocument(id, null).catch(() => null))?.name;
        if (name) documentNames[id] = name;
      }),
    ),
    api<UsedByResponse>("GET", `/documents/${encodeURIComponent(docId)}/used-by`).catch(() => null),
    api<VersionRow[]>("GET", `/documents/${encodeURIComponent(docId)}/versions`).catch(() => null),
  ]);
  return {
    versions,
    documentNames,
    contextState: (studio, _id, ctx) => contextState(doc, studio, ctx),
    ...(usedBy ? { usedBy: usedBy.used_by, usedByHidden: usedBy.hidden } : {}),
    ...(own ? { ownVersions: own } : {}),
  };
}
