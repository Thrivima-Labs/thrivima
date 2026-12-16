/**
 * Making server documents from the shell: the dashboard's New document and
 * Start row, the palette's New document, and lessons in server mode (SH-2).
 * Each returns the new document's id and the tab to open.
 */
import { api } from "../../api/http";
import type { DocDetail, Me, Project } from "../../api/types";
import type { Document, Tab } from "../../doc/types";
import { orderedTabs } from "../../doc/types";
import { SAMPLE_ENCLOSURE } from "../../samples";
import { ORGANIZER_NAME, organizerTab } from "../home/organizerSample";

/** gc-server's templates; `default` is the older name of `part_studio_scad`. */
export type ServerTemplate = "default" | "part_studio" | "part_studio_scad" | "scad" | "blank";

/** A project to put a new document in: the one given, the first one, or a new "My designs". */
export async function ensureProject(me: Me, projectId?: string): Promise<string> {
  if (projectId) return projectId;
  const projects = await api<Project[]>("GET", "/projects");
  if (projects[0]) return projects[0].id;
  const org = me.orgs[0];
  if (!org) throw new Error("You are not a member of any organisation, so there is nowhere to put a document.");
  return (await api<Project>("POST", "/projects", { org_id: org.id, name: "My designs" })).id;
}

export interface Created {
  id: string;
  /** The tab to open first, when it is not the first tab. */
  tabId?: string;
}

export async function createServerDocument(me: Me, { name = "Untitled document", template = "part_studio", projectId, sample }: { name?: string; template?: ServerTemplate; projectId?: string; sample?: boolean } = {}): Promise<Created> {
  const project = await ensureProject(me, projectId);
  const d = await api<DocDetail>("POST", "/documents", { project_id: project, name, template, ...(sample ? { sample: true } : {}) });
  return { id: d.id };
}

async function head(docId: string): Promise<Document> {
  return (await api<{ doc: Document }>("GET", `/documents/${docId}/branches/main`)).doc;
}

const postOp = (docId: string, op: unknown) => api("POST", `/documents/${docId}/branches/main/ops`, { op });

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
  const tab = await organizerTab();
  const { id } = await createServerDocument(me, { name: ORGANIZER_NAME, template: "blank", projectId, sample: true });
  await postOp(id, { op: "create_tab", tab });
  return { id, tabId: tab.id };
}

/** The first tab of `kind` in a new document, for opening it there. */
export async function tabOfKind(docId: string, kind: Tab["kind"]["type"]): Promise<string | undefined> {
  return orderedTabs(await head(docId)).find((t) => t.kind.type === kind)?.id;
}
