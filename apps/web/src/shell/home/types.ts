/**
 * The home page's data (plan W4, M2 task 7): one page for both modes, fed by
 * a source that keeps documents in this browser (local) or on the server.
 */

import type { SimpleExampleId } from "./make";

/** Which documents the page lists. */
export type HomeView = { kind: "recent" | "shared" | "starred" | "trash" } | { kind: "project"; id: string };

/** What a Start tile or "New document" makes. */
export type StartKind = "document" | "part_studio" | "scad" | "part_studio_scad" | "sample" | "organizer";

/** Null when the action is allowed, else why not (shown in the menu, plan 2.6). */
export type Allowed = string | null;

export interface HomeDoc {
  id: string;
  name: string;
  /** Last edit, ms. */
  updated: number;
  /** The route that opens it, for `go` and links ("d/<id>/main"). */
  path: string;
  /** Where its thumbnail is kept (thumbnails.ts). */
  thumbKey: string;
  /** Optional server thumbnail endpoint for cross-device & auto-rendered previews. */
  thumbUrl?: string;
  /** Timestamp of the server's cached thumbnail, if any. */
  thumbUpdatedAt?: number | null;
  /** Its tab kinds in tab order, when the source knows them (the cover's chip and illustration). */
  kinds?: string[];
  /** Nothing has been made in it, where the source can tell from here (a design kept on this phone). */
  empty?: boolean;
  starred: boolean;
  trashed: boolean;
  /** When it was deleted, ms. */
  trashedAt?: number | null;
  project?: { id: string; name: string };
  /** Who made it, when that is someone else (Shared with me). */
  owner?: string;
  /** The user's access when it is not "owner": "Can edit", "Can view". */
  access?: string;
  can: { rename: Allowed; duplicate: Allowed; move: Allowed; trash: Allowed; share: Allowed };
}

export interface HomeProject {
  id: string;
  name: string;
  count: number;
  rename: Allowed;
  remove: Allowed;
}

export interface Created {
  /** The route of the new document. */
  path: string;
  /** Open with the name ready to type over (D-14). */
  editName: boolean;
}

export interface HomeSource {
  mode: "local" | "server";
  list(view: HomeView): Promise<HomeDoc[]>;
  /** The simple view's "Your designs", newest change first, where Recent is not that already. */
  mine?(): Promise<HomeDoc[]>;
  /** Server projects; local mode has none. */
  projects(): Promise<HomeProject[]>;
  /** `name` names it at once (the phone's "Make it"), so it opens without asking for one. */
  create(kind: StartKind, projectId?: string, name?: string): Promise<Created>;
  /**
   * The simple view's ready-made designs: a tap opens one as the person's own (examples/data.ts). While nobody has
   * changed it, the same one opens again; `mine` is the list to look in.
   */
  example(id: SimpleExampleId, mine: readonly HomeDoc[]): Promise<Created>;
  /** Server mode: a new document named after a STEP or IGES file, which then opens its import dialog. */
  importFile?: (file: File, projectId?: string) => Promise<Created>;
  rename(d: HomeDoc, name: string): Promise<void>;
  /** Returns the copy's route. */
  duplicate(d: HomeDoc, /** Default "<name> copy". */ name?: string): Promise<string>;
  move(d: HomeDoc, projectId: string): Promise<void>;
  /** Moves it to the trash; the returned function brings it back (the Undo toast). */
  trash(d: HomeDoc): Promise<() => Promise<void>>;
  restore(d: HomeDoc): Promise<void>;
  /** Local mode: removes it for good from the trash; the returned function puts it back. */
  deleteForever?: (d: HomeDoc) => Promise<() => void>;
  star(d: HomeDoc, on: boolean): Promise<void>;
  /** Opens the document with its Share panel (owners). */
  share?: (d: HomeDoc) => void;
  newProject?: (name: string) => Promise<HomeProject>;
  renameProject?: (p: HomeProject, name: string) => Promise<void>;
  deleteProject?: (p: HomeProject) => Promise<void>;
}

export const sameView = (a: HomeView, b: HomeView) => a.kind === b.kind && (a.kind !== "project" || (b.kind === "project" && a.id === b.id));
