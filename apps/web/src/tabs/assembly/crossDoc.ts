/**
 * Cross-document instances: an assembly instance whose part lives in another
 * document (a shared library document of standard parts, a supplier's part).
 * The instance names the document
 * and either a version, which pins it, or no version, which follows the
 * other document's workspace (its main branch).
 *
 * - A source is *linked* when it carries a `version` key (a version id, or
 *   null for the workspace). Instances made in this document never write
 *   one, so a copied document (whose `source.document` still names the
 *   original) keeps reading its own tabs.
 * - The part is rebuilt by the other document's own regenerate endpoint, so
 *   the server checks the user's access to that document: no access shows
 *   "You don't have access" once, and the instances stay out of the view
 *   without stopping the rest of the assembly.
 * - Results are cached for the session by (document, version, tab,
 *   configuration); `reloadLinked` drops them (Update, Reload).
 */
import { ApiError, api } from "../../api/http";
import type { Document } from "../../doc/types";
import type { RegenResult } from "../../partstudio/regen";
import { serverRegen } from "../../partstudio/serverRegen";
import { toast } from "../../ui";

export interface PartSource {
  document?: string;
  tab: string;
  part?: string;
  configuration?: string | null;
  /**
   * Linked instances only: a version id (pinned), `branch:<name>` (follows
   * that branch's head), or null (the other document's workspace: its main branch).
   */
  version?: string | null;
  /** The other document's name when the link was made, for messages when it can no longer be read. */
  document_name?: string;
}

/** Whether `s` is another document's part (see the module comment). */
export const isLinked = (s: PartSource): boolean => s.version !== undefined && !!s.document;

/** The parts cache key of a source: the tab (and configuration) for this document's parts, as it always was. */
export function partSourceKey(s: PartSource): string {
  const own = s.configuration ? `${s.tab}\u0001${s.configuration}` : s.tab;
  return isLinked(s) ? `x:${s.document}@${s.version ?? "workspace"}/${own}` : own;
}

/** Why a linked part did not load. */
export type LinkProblem = "no-access" | "missing" | "failed";

export interface LinkedResult extends RegenResult {
  linkProblem?: LinkProblem;
}

/** A pin that follows a branch: `branch:<name>`. */
export const BRANCH_PIN = "branch:";
/** The branch a pin follows, or null when it is a version (or the workspace). */
export const branchOfPin = (version: string | null | undefined): string | null => (version?.startsWith(BRANCH_PIN) ? version.slice(BRANCH_PIN.length) : null);

/** The `at` ref of the regenerate endpoint for a version; none for a branch or the workspace (they rebuild at their head). */
export const versionRef = (version: string | null | undefined) => (version && !branchOfPin(version) ? `version:${version}` : undefined);

const docs = new Map<string, Promise<Document>>();
const results = new Map<string, Promise<LinkedResult>>();
// A pinned version never changes; a workspace or a branch does, so its parts are asked for again after a while (a tab reopened).
const WORKSPACE_TTL_MS = 30_000;
const loadedAt = new Map<string, number>();
const told = new Set<string>();

/** The other document as the instance sees it: at its version, or its workspace head. */
export function linkedDocument(id: string, version: string | null | undefined): Promise<Document> {
  const key = `${id}@${version ?? "workspace"}`;
  let p = docs.get(key);
  if (!p) {
    const branch = branchOfPin(version);
    p = version && !branch
      ? api<{ doc: Document }>("GET", `/documents/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`).then((r) => r.doc)
      : api<{ doc: Document }>("GET", `/documents/${encodeURIComponent(id)}/branches/${encodeURIComponent(branch ?? "main")}`).then((r) => r.doc);
    docs.set(key, p);
    p.catch(() => docs.delete(key));
  }
  return p;
}

/** Plain words for a failed load. */
export function linkProblemOf(e: unknown): LinkProblem {
  if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return /tab|version/i.test(e.message) ? "missing" : "no-access";
  return "failed";
}

export function linkMessage(problem: LinkProblem, name: string): string {
  if (problem === "no-access") return `You don't have access to “${name}”. Ask its owner to share it with you; its parts are not shown.`;
  if (problem === "missing") return `“${name}” no longer has this part or version; its instances are not shown.`;
  return `The parts from “${name}” could not be loaded; they are not shown.`;
}

/**
 * A linked source's part, rebuilt by its own document. Never rejects: a
 * failure is an empty result with `linkProblem` and `message`, said once
 * per document and problem.
 */
export function loadLinked(s: PartSource): Promise<LinkedResult> {
  const key = partSourceKey(s);
  if ((!s.version || branchOfPin(s.version)) && Date.now() - (loadedAt.get(key) ?? 0) > WORKSPACE_TTL_MS) {
    results.delete(key);
    docs.delete(`${s.document}@${s.version ?? "workspace"}`);
  }
  let p = results.get(key);
  if (!p) {
    loadedAt.set(key, Date.now());
    const id = s.document!;
    p = linkedDocument(id, s.version)
      .then((doc) => serverRegen(id, branchOfPin(s.version) ?? "main", versionRef(s.version)).regen(doc, s.tab, null, s.configuration ?? null))
      .then((r): LinkedResult => r)
      .catch((e: unknown): LinkedResult => {
        results.delete(key);
        const problem = linkProblemOf(e);
        const message = linkMessage(problem, s.document_name || "another document");
        const once = `${id}|${problem}`;
        if (!told.has(once)) {
          told.add(once);
          toast({ tone: problem === "failed" ? "danger" : "warning", title: problem === "no-access" ? "Linked parts not shown" : "Linked parts missing", description: message });
        }
        return { bodies: [], features: {}, planes: {}, message, linkProblem: problem };
      });
    results.set(key, p);
  }
  return p;
}

/** Forgets what was loaded from `docId` (all documents when omitted), so the next load asks again. */
export function reloadLinked(docId?: string) {
  for (const k of [...results.keys()]) if (!docId || k.startsWith(`x:${docId}@`)) results.delete(k);
  for (const k of [...docs.keys()]) if (!docId || k.startsWith(`${docId}@`)) docs.delete(k);
  for (const k of [...told]) if (!docId || k.startsWith(`${docId}|`)) told.delete(k);
}

/** One linked document as an assembly uses it: which versions its instances pin. */
export interface LinkedUse {
  document: string;
  name: string;
  /** Distinct versions (null: the workspace) and how many instances use each. */
  versions: { version: string | null; count: number }[];
  instances: string[];
}

/** The documents an assembly's instances link to, by first appearance. */
export function linkedUses(instances: readonly { id: string; source: PartSource }[]): LinkedUse[] {
  const out = new Map<string, LinkedUse>();
  for (const i of instances) {
    if (!isLinked(i.source)) continue;
    const d = i.source.document!;
    let u = out.get(d);
    if (!u) out.set(d, (u = { document: d, name: i.source.document_name || d, versions: [], instances: [] }));
    u.instances.push(i.id);
    const v = i.source.version ?? null;
    const row = u.versions.find((x) => x.version === v);
    if (row) row.count++;
    else u.versions.push({ version: v, count: 1 });
  }
  return [...out.values()];
}

/** A version as the server lists it (newest last or first: callers sort). */
export interface LinkVersion { id: string; name: string; created_at: number }

/** The newest of `versions`, or null when the document has none. */
export const latestVersion = (versions: readonly LinkVersion[]): LinkVersion | null =>
  versions.reduce<LinkVersion | null>((best, v) => (!best || v.created_at > best.created_at || (v.created_at === best.created_at && v.id > best.id) ? v : best), null);

/** "V2 (latest)", "V1", "Workspace": what an instance follows. */
export function versionLabel(versions: readonly LinkVersion[], version: string | null | undefined): string {
  if (!version) return "Workspace (follows its changes)";
  const branch = branchOfPin(version);
  if (branch) return `Branch ${branch} (follows its changes)`;
  const v = versions.find((x) => x.id === version);
  if (!v) return "A version that no longer exists";
  return latestVersion(versions)?.id === v.id ? `${v.name} (latest)` : v.name;
}

/**
 * The same instances pointing at `version` of their document (null: its workspace), as (id, new value) pairs for
 * SetEntry ops; instances already there are left out.
 */
export function relinked<T extends { id: string; source: PartSource }>(instances: readonly T[], document: string, version: string | null): T[] {
  return instances
    .filter((i) => isLinked(i.source) && i.source.document === document && (i.source.version ?? null) !== version)
    .map((i) => ({ ...i, source: { ...i.source, version } }));
}

/** A tab kind without its `collections` (part names, materials, colours): what a rebuild of its geometry depends on. */
export function geometryKind<T>(kind: T): T | Omit<T & object, "collections"> {
  if (!kind || typeof kind !== "object" || !("collections" in kind)) return kind;
  const { collections: _, ...rest } = kind as T & { collections?: unknown };
  void _;
  return rest;
}

// ------------------------------------------------------------------ one instance's source (the Source panel)

/** What an instance's part follows, in words, and whether a newer version of its document exists. */
export interface SourceState {
  kind: "own" | "version" | "workspace" | "branch";
  /** "Pinned to version V2", "Following the workspace", "Following branch exp", "This document". */
  label: string;
  /** Pinned, and the document has a version newer than the pin. */
  updateAvailable: boolean;
  latest: LinkVersion | null;
}

export function sourceState(s: PartSource, versions: readonly LinkVersion[] | null): SourceState {
  const latest = versions ? latestVersion(versions) : null;
  if (!isLinked(s)) return { kind: "own", label: "This document (follows it)", updateAvailable: false, latest: null };
  const branch = branchOfPin(s.version);
  if (branch) return { kind: "branch", label: `Following branch ${branch}`, updateAvailable: false, latest };
  if (!s.version) return { kind: "workspace", label: "Following the workspace", updateAvailable: false, latest };
  const pinned = versions?.find((v) => v.id === s.version);
  const label = `Pinned to version ${pinned ? pinned.name : "(no longer listed)"}`;
  // Newer: the latest was made after the pin (a pin gone from the list counts as behind).
  const updateAvailable = !!latest && latest.id !== s.version && (!pinned || latest.created_at >= pinned.created_at);
  return { kind: "version", label, updateAvailable, latest };
}

/** The instance with its source pinned to `version` (null: the workspace); the rest unchanged. */
export function repinned<T extends { source: PartSource }>(inst: T, version: string | null): T {
  return { ...inst, source: { ...inst.source, version } };
}

/** The instance relinked to another part (of this document when `own`, which carries no version key, as one inserted here). */
export function relinkedTo<T extends { source: PartSource }>(inst: T, to: { document: string; tab: string; part: string; version: string | null | undefined; document_name?: string; own: boolean }): T {
  const source: PartSource = to.own
    ? { document: to.document, tab: to.tab, part: to.part, configuration: null }
    : { document: to.document, tab: to.tab, part: to.part, configuration: null, version: to.version ?? null, ...(to.document_name ? { document_name: to.document_name } : {}) };
  return { ...inst, source };
}

/** Why a switch cannot be made, found before it is saved: the part is not in that version, or the document cannot be read. */
export type SwitchProblem = { kind: "no-access" | "failed"; message: string } | { kind: "missing-part"; message: string; parts: string[] };

export function switchProblem(r: LinkedResult, part: string | undefined, documentName: string, versionName: string): SwitchProblem | null {
  if (r.linkProblem === "no-access") return { kind: "no-access", message: linkMessage("no-access", documentName) };
  if (r.linkProblem === "missing") return { kind: "missing-part", message: `${versionName} of “${documentName}” does not have this Component.`, parts: [] };
  if (r.linkProblem) return { kind: "failed", message: r.message ?? linkMessage("failed", documentName) };
  if (part && !r.bodies.some((b) => b.id === part)) {
    const parts = r.bodies.map((b) => b.name || b.id);
    return { kind: "missing-part", message: `The part is not in ${versionName} of “${documentName}”${parts.length ? `; that version has ${parts.join(", ")}` : ""}.`, parts };
  }
  return null;
}

type Box3 = { min: readonly number[]; max: readonly number[] };

/** The part's size before and after, when it changed by more than `tol` mm on any axis; null when it did not. */
export function sizeChange(before: Box3 | null, after: Box3 | null, tol = 1e-3): { before: number[]; after: number[] } | null {
  if (!before || !after) return null;
  const a = [0, 1, 2].map((k) => before.max[k] - before.min[k]);
  const b = [0, 1, 2].map((k) => after.max[k] - after.min[k]);
  return a.some((v, k) => Math.abs(v - b[k]) > tol) ? { before: a, after: b } : null;
}

/** The mates on an instance the solver no longer satisfies, by name: what a size change broke. */
export function matesAtFault(
  instance: string,
  mates: readonly { id: string; name: string; a: string; b: string; suppressed?: boolean }[],
  connectors: Readonly<Record<string, { instance: string }>>,
  status: (mate: string) => string | undefined,
): string[] {
  return mates
    .filter((m) => !m.suppressed && (connectors[m.a]?.instance === instance || connectors[m.b]?.instance === instance))
    .filter((m) => {
      const st = status(m.id);
      return st === "unsatisfied" || st === "invalid" || st === "overconstrained";
    })
    .map((m) => m.name);
}
