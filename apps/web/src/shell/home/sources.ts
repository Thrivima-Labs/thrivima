/**
 * Where the home page's documents live: this browser (local mode) or the
 * server. Both answer the same questions, so one page serves both modes
 * (SH-15, W4).
 */
import { api } from "../../api/http";
import type { DocDetail, DocInfo, Me, Project } from "../../api/types";
import type { Document } from "../../doc/types";
import { deleteLocalDoc, duplicateLocalDoc, listLocalDocs, loadLocalDocument, localDocKinds, type LocalDocMeta, markLocalDoc, newDocument, newLocalId, newSingleTabDocument, renameLocalDocById, saveNewLocalDoc } from "../local/localDocs";
import { stashImportFile } from "../../import/bus";
import { guestKernel } from "../guest";
import { requestNameEdit, requestShare } from "../nameEdit";
import { loadThumbnail, saveThumbnail } from "../thumbnails";
import { createServerDocument, createServerOrganizer, createServerSample, head } from "../server/docs";
import { exampleTab, isUntouched } from "./examples/data";
import { exampleName, pictureOf, type SimpleExampleId } from "./make";
import { nothingMade } from "./missingPicture";
import { organizerDocument } from "./organizerSample";
import type { Created, HomeDoc, HomeProject, HomeSource, HomeView, StartKind } from "./types";

// ---------------------------------------------------------------- local

const LOCAL_ONLY = "Requires a Thrivima server";

function localDoc(m: LocalDocMeta): HomeDoc {
  const doc = loadLocalDocument(m.id);
  return {
    id: m.id,
    name: m.name,
    updated: m.updated,
    path: `d/${m.id}`,
    thumbKey: `local:${m.id}`,
    kinds: localDocKinds(m.id, doc),
    empty: !!doc && nothingMade(doc),
    starred: !!m.starred,
    trashed: !!m.trashed,
    trashedAt: m.trashed ?? null,
    can: { rename: null, duplicate: null, move: LOCAL_ONLY, trash: null, share: LOCAL_ONLY },
  };
}

/** A copy looks like what it was copied from until it is opened and changed. */
async function copyPicture(from: string, to: string): Promise<void> {
  const blob = await loadThumbnail(from);
  if (blob) await saveThumbnail(to, blob);
}

/** Until the design is drawn once, the home shows the picture it was chosen by. */
async function exampleThumbnail(id: SimpleExampleId, key: string): Promise<void> {
  try {
    const r = await fetch(pictureOf(id));
    if (r.ok) await saveThumbnail(key, await r.blob());
  } catch {
    /* it gets its picture when it is drawn */
  }
}

export function localSource(): HomeSource {
  return {
    mode: "local",
    async list(view) {
      const all = listLocalDocs();
      if (view.kind === "trash") return all.filter((d) => d.trashed).map(localDoc);
      const live = all.filter((d) => !d.trashed);
      if (view.kind === "starred") return live.filter((d) => d.starred).map(localDoc);
      if (view.kind === "recent") return live.map(localDoc);
      return [];
    },
    async projects() {
      return [];
    },
    async create(kind: StartKind, _projectId?: string, name?: string): Promise<Created> {
      if (kind === "organizer") {
        const id = saveNewLocalDoc(await organizerDocument(newLocalId()));
        return { path: `d/${id}`, editName: false };
      }
      const doc =
        kind === "sample"
          ? newDocument("Enclosure (sample)", true)
          : kind === "document" || kind === "part_studio_scad"
            ? newDocument(name ?? "Untitled document", false, kind === "part_studio_scad")
            : newSingleTabDocument(name ?? (kind === "scad" ? "Untitled script" : "Untitled part"), kind);
      const id = saveNewLocalDoc(doc);
      // DT-22: the sample is its OpenSCAD file, so it opens there, not on an empty Component.
      const scad = kind === "sample" ? Object.values(doc.tabs).find((t) => t.kind.type === "scad") : undefined;
      const editName = kind !== "sample" && !name && requestNameEdit(id);
      return { path: scad ? `d/${id}/${scad.id}` : `d/${id}`, editName };
    },
    async example(id) {
      const tab = await exampleTab(id);
      const name = exampleName(id);
      const same = listLocalDocs().find((d) => {
        const doc = !d.trashed && d.name === name && loadLocalDocument(d.id);
        return doc && isUntouched(doc, tab);
      });
      if (same) return { path: `d/${same.id}`, editName: false };
      // Its steps are how the document begins and no edits of the person's, so no undo takes them away.
      const doc: Document = { id: newLocalId(), name, units: "mm", tabs: { [tab.id]: tab } };
      const made = saveNewLocalDoc(doc);
      void exampleThumbnail(id, `local:${made}`);
      // On a slow phone its page is seconds from asking for the solid itself.
      void guestKernel().then(async (on) => {
        if (on) (await import("../../partstudio/guestRegen")).regenAhead(doc, tab.id, (d) => d.id === made && isUntouched(d, tab));
      });
      return { path: `d/${made}`, editName: false };
    },
    async rename(d, name) {
      renameLocalDocById(d.id, name);
    },
    async duplicate(d, name = `${d.name} copy`) {
      const id = duplicateLocalDoc(d.id, name);
      if (!id) throw new Error("That document is no longer in this browser.");
      await copyPicture(d.thumbKey, `local:${id}`);
      return `d/${id}`;
    },
    async move() {
      throw new Error(LOCAL_ONLY);
    },
    async trash(d) {
      markLocalDoc(d.id, { trashed: Date.now() });
      return async () => markLocalDoc(d.id, { trashed: null });
    },
    async restore(d) {
      markLocalDoc(d.id, { trashed: null });
    },
    async deleteForever(d) {
      return deleteLocalDoc(d.id);
    },
    async star(d, on) {
      markLocalDoc(d.id, { starred: on });
    },
  };
}

// ---------------------------------------------------------------- server

/** gc-server's DocInfo carries who made it; the shared type does not list it yet. */
type ServerDoc = DocInfo & { created_by?: { id: string; name: string } };

const ACCESS: Record<string, string> = { editor: "Can edit", commenter: "Can comment", viewer: "Can view" };
const OWNER_ONLY = "Only the document's owner can do this";
const EDITORS_ONLY = "You can view this document but not change it";

function serverDoc(d: ServerDoc, me: Me): HomeDoc {
  const owner = d.role === "owner";
  const editor = owner || d.role === "editor";
  const by = d.created_by && d.created_by.id !== me.user.id ? d.created_by.name : undefined;
  return {
    id: d.id,
    name: d.name,
    updated: d.updated_at,
    path: `d/${d.id}/main`,
    thumbKey: d.id,
    thumbUrl: `/api/documents/${encodeURIComponent(d.id)}/thumbnail${d.thumbnail_updated_at ? `?v=${d.thumbnail_updated_at}` : ""}`,
    thumbUpdatedAt: d.thumbnail_updated_at ?? null,
    starred: d.starred,
    trashed: d.trashed_at != null,
    trashedAt: d.trashed_at ?? null,
    project: { id: d.project_id, name: d.project_name },
    owner: by,
    access: d.role && !owner ? ACCESS[d.role] : undefined,
    can: {
      rename: editor ? null : EDITORS_ONLY,
      duplicate: editor || d.can_export ? null : "You need edit or export access to copy this document",
      move: owner ? null : OWNER_ONLY,
      trash: owner ? null : OWNER_ONLY,
      share: owner ? null : "Only the document's owner can share it",
    },
  };
}

export function serverSource(me: Me): HomeSource {
  const docs = (path: string) => api<ServerDoc[]>("GET", path).then((list) => list.map((d) => serverDoc(d, me)));
  return {
    mode: "server",
    list(view: HomeView) {
      switch (view.kind) {
        case "recent":
          return docs("/documents/recent?limit=60");
        case "starred":
          return docs("/documents?starred=true&limit=200");
        case "trash":
          return docs("/documents?trashed=true&limit=200");
        case "shared":
          // Shared with me: documents someone else made that I can open.
          return docs("/documents?limit=200").then((list) => list.filter((d) => d.owner != null || d.access != null));
        case "project":
          return docs(`/documents?${new URLSearchParams({ project_id: view.id, limit: "200" })}`);
      }
    },
    // Recent holds what was opened here before: a copy just made, or the designs a guest brought along (guestCarry.ts),
    // would be missing from "Your designs" until they are. So: all the person made, and what they opened of others'.
    async mine() {
      const [made, opened] = await Promise.all([docs("/documents?limit=200"), docs("/documents/recent?limit=60")]);
      const all = new Map([...opened, ...made.filter((d) => d.owner == null)].map((d) => [d.id, d]));
      return [...all.values()].sort((a, b) => b.updated - a.updated);
    },
    async projects() {
      const list = await api<Project[]>("GET", "/projects");
      return list.map((p) => ({
        id: p.id,
        name: p.name,
        count: p.document_count,
        rename: p.role === "owner" || p.role === "editor" ? null : "You can't rename this project",
        remove: p.role === "owner" ? (p.document_count ? "Move or trash its documents first" : null) : "Only the project's owner can delete it",
      }));
    },
    async create(kind, projectId, named) {
      if (kind === "sample") {
        const made = await createServerSample(me, { projectId });
        return { path: `d/${made.id}/main${made.tabId ? `/${made.tabId}` : ""}`, editName: false };
      }
      if (kind === "organizer") {
        const made = await createServerOrganizer(me, { projectId });
        return { path: `d/${made.id}/main`, editName: false };
      }
      // F20: a plain new document is one Component; OpenSCAD comes with its own Start tiles.
      const template = kind === "document" ? "part_studio" : kind;
      const name = named ?? (kind === "scad" ? "Untitled script" : kind === "part_studio" ? "Untitled part" : "Untitled document");
      const made = await createServerDocument(me, { name, template, projectId });
      return { path: `d/${made.id}/main`, editName: !named && requestNameEdit(made.id) };
    },
    async example(id, mine) {
      const tab = await exampleTab(id);
      const name = exampleName(id);
      const could = mine.filter((d) => d.name === name && !d.trashed && !d.owner && !d.can.rename).slice(0, 3);
      const heads = await Promise.all(could.map((d) => head(d.id).catch(() => null)));
      const same = could.find((_, i) => heads[i] && isUntouched(heads[i], tab));
      if (same) return { path: same.path, editName: false };
      const made = await createServerDocument(me, { name, template: "blank", sample: true, tab });
      void exampleThumbnail(id, made.id);
      return { path: `d/${made.id}/main`, editName: false };
    },
    async importFile(file, projectId) {
      const name = file.name.replace(/\.(step|stp|p21|iges|igs)$/i, "").trim() || "Imported model";
      const made = await createServerDocument(me, { name, template: "blank", projectId });
      stashImportFile(made.id, file);
      return { path: `d/${made.id}/main`, editName: false };
    },
    async rename(d, name) {
      await api<DocDetail>("PATCH", `/documents/${d.id}`, { name });
    },
    async duplicate(d, name = `${d.name} copy`) {
      const copy = await api<DocDetail>("POST", `/documents/${d.id}/duplicate`, { name });
      await copyPicture(d.thumbKey, copy.id);
      return `d/${copy.id}/main`;
    },
    async move(d, projectId) {
      await api<DocDetail>("POST", `/documents/${d.id}/move`, { project_id: projectId });
    },
    async trash(d) {
      await api("DELETE", `/documents/${d.id}`);
      return async () => {
        await api("POST", `/documents/${d.id}/restore`);
      };
    },
    async restore(d) {
      await api("POST", `/documents/${d.id}/restore`);
    },
    async star(d, on) {
      await api(on ? "PUT" : "DELETE", `/documents/${d.id}/star`);
    },
    share(d) {
      requestShare(d.id);
    },
    async newProject(name) {
      const org = me.orgs[0];
      if (!org) throw new Error("You are not a member of any organisation, so there is nowhere to put a project.");
      const p = await api<Project>("POST", "/projects", { org_id: org.id, name });
      return { id: p.id, name: p.name, count: 0, rename: null, remove: null };
    },
    async renameProject(p, name) {
      await api("PATCH", `/projects/${p.id}`, { name });
    },
    async deleteProject(p) {
      await api("DELETE", `/projects/${p.id}`);
    },
  };
}

export type { HomeProject };
