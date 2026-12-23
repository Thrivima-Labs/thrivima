/**
 * A design on the phone's home that has no picture. An empty cube there reads as a design that was lost, so the home
 * finds out: either nothing has been made in it, and the tile says so, or it is built once more and pictured. That
 * happens when the phone closed the page before a picture was taken, or cleared its storage.
 */
import { api } from "../../api/http";
import type { Document } from "../../doc/types";
import type { RegenProvider } from "../../partstudio/regen";
import { guestKernel } from "../guest";
import { loadLocalDocument } from "../local/localDocs";
import { savePictureOf, thumbnailKeyOf } from "../thumbnails";
import type { HomeDoc } from "./types";

/** "unknown": there is something in it, and it cannot be shown now (no internet, too many rebuilds). */
export type Found = "picture" | "nothing" | "unknown";

const features = (t: Document["tabs"][string]) => (t.kind.type === "part_studio" ? Object.values(t.kind.features).filter((f) => !f.suppressed).length : 0);

/** Whether a design is as it was when it was created. Anything but an untouched Component counts as made. */
export const nothingMade = (doc: Document): boolean => Object.values(doc.tabs).every((t) => t.kind.type === "part_studio" && !features(t));

/** The Component to picture: the one with the most in it, as the server chooses too (documents.rs `pick_thumbnail_tab`). */
export const mainTab = (doc: Document): string | null =>
  Object.values(doc.tabs).reduce<{ id: string; n: number } | null>((best, t) => (features(t) > (best?.n ?? 0) ? { id: t.id, n: features(t) } : best), null)?.id ?? null;

const asked = new Map<string, Promise<Found>>();
/** One at a time: each is a rebuild on the server, and a guest has a number of those a minute. */
let line: Promise<unknown> = Promise.resolve();

export function findPicture(d: Pick<HomeDoc, "id" | "updated">): Promise<Found> {
  const key = `${d.id}|${d.updated}`;
  let p = asked.get(key);
  if (!p) {
    p = line.then(() => look(d.id)).catch((): Found => "unknown");
    line = p;
    asked.set(key, p);
    // Worth asking again on the next visit.
    void p.then((f) => f === "unknown" && asked.delete(key));
  }
  return p;
}

async function look(id: string): Promise<Found> {
  const onServer = thumbnailKeyOf(id) === id;
  const doc = onServer ? (await api<{ doc: Document }>("GET", `/documents/${encodeURIComponent(id)}/branches/main`)).doc : loadLocalDocument(id);
  if (!doc) return "unknown";
  if (nothingMade(doc)) return "nothing";
  const tab = mainTab(doc);
  if (!tab) return "unknown";
  let from: RegenProvider;
  if (onServer) from = (await import("../../partstudio/serverRegen")).serverRegen(id, "main");
  else if (await guestKernel()) from = (await import("../../partstudio/guestRegen")).guestRegen();
  else return "unknown";
  const made = await from.regen(doc, tab);
  if (made.offline) return "unknown";
  // Lines drawn and no shape yet: to someone in the simple view that is nothing.
  if (!made.bodies.some((b) => !b.ghost && b.indices.length)) return "nothing";
  return (await savePictureOf(id, made)) ? "picture" : "unknown";
}
