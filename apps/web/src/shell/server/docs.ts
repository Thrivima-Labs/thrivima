/**
 * Making server documents from the shell: the dashboard's New document and
 * Start row, the palette's New document, and lessons in server mode (SH-2).
 * Each returns the new document's id and the tab to open.
 */
import { api, type ApiOptions } from "../../api/http";
import type { DocDetail, Me, Project } from "../../api/types";
import type { Document, Op, Tab } from "../../doc/types";
import { orderedTabs } from "../../doc/types";
import { SAMPLE_ENCLOSURE } from "../../samples";
import { ORGANIZER_NAME, organizerTab } from "../home/organizerSample";

/** gc-server's templates; `default` is the older name of `part_studio_scad`. */
export type ServerTemplate = "default" | "part_studio" | "part_studio_scad" | "scad" | "blank";

/** A project to put a new document in: the one given, the first one they can add to, or a new "My designs". */
export async function ensureProject(me: Me, projectId?: string, opts?: ApiOptions): Promise<string> {
  if (projectId) return projectId;
  const projects = await api<Project[]>("GET", "/projects", undefined, opts);
  const first = projects.find((p) => p.role === "owner" || p.role === "editor");
  if (first) return first.id;
  const org = me.orgs[0];
  if (!org) throw new Error("You are not a member of any organisation, so there is nowhere to put a document.");
  return (await api<Project>("POST", "/projects", { org_id: org.id, name: "My designs" }, opts)).id;
}

export interface Created {
  id: string;
  /** The tab to open first, when it is not the first tab. */
  tabId?: string;
}

export async function createServerDocument(me: Me, { name = "Untitled document", template = "part_studio", projectId, sample, tab }: { name?: string; template?: ServerTemplate; projectId?: string; sample?: boolean; /** One more tab it starts with, whole. */ tab?: Tab } = {}, opts?: ApiOptions): Promise<Created> {
  const project = await ensureProject(me, projectId, opts);
  const d = await api<DocDetail & { tab?: string }>("POST", "/documents", { project_id: project, name, template, ...(sample ? { sample: true } : {}), ...(tab ? { tab } : {}) }, opts);
  // A server from before `tab` ignored it.
  if (tab && d.tab !== tab.id) await postOp(d.id, { op: "create_tab", tab }, undefined, opts);
  return { id: d.id, ...(tab ? { tabId: tab.id } : {}) };
}

export async function head(docId: string, opts?: ApiOptions): Promise<Document> {
  return (await api<{ doc: Document }>("GET", `/documents/${docId}/branches/main`, undefined, opts)).doc;
}

/** One edit to a document that is not open; `label` names it in the history. */
export const postOp = (docId: string, op: Op, label?: string, opts?: ApiOptions) => api("POST", `/documents/${docId}/branches/main/ops`, { op, ...(label ? { label } : {}) }, opts);

/**
 * The sample enclosure (DT-22): a Component and its OpenSCAD file, opened
 * on the file. The server has no sample template, so a Component + OpenSCAD
 * document gets the sample's source.
 */
export async function createServerSample(me: Me, { name = "Enclosure (sample)", projectId }: { name?: string; projectId?: string } = {}): Promise<Created> {
  const { id } = await createServerDocument(me, { name, template: "part_studio_scad", projectId, sample: true });
  const scad = orderedTabs(await head(id)).find((t: Tab) => t.kind.type === "scad");
  if (!scad) return { id };
  await postOp(id, { op: "set_scad_source", tab: scad.id, source: SAMPLE_ENCLOSURE });
  await postOp(id, { op: "rename_tab", tab: scad.id, name: "enclosure.scad" });
  return { id, tabId: scad.id };
}

/** The guest tour's desk organizer (shell/home/organizerSample.ts) as a new document: its one Component, whole. */
export async function createServerOrganizer(me: Me, { projectId }: { projectId?: string } = {}): Promise<Created> {
  return createServerDocument(me, { name: ORGANIZER_NAME, template: "blank", projectId, sample: true, tab: await organizerTab() });
}

/** The first tab of `kind` in a new document, for opening it there. */
export async function tabOfKind(docId: string, kind: Tab["kind"]["type"]): Promise<string | undefined> {
  return orderedTabs(await head(docId)).find((t) => t.kind.type === kind)?.id;
}
