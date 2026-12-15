/**
 * The desk organizer the guest tour builds, offered to everyone on the home
 * page's Start row: one Component with its width, depth and height
 * variables and twelve features (sketches, extrudes, fillet, shell), in PLA.
 * `samples/desk-organizer.json` is the tab exactly as the tour leaves it
 * before the Talk step; it loads only when someone asks for it, so it stays
 * out of the first-load bundle.
 */
import type { Document, Tab } from "../../doc/types";

export const ORGANIZER_NAME = "Desk organizer";

export async function organizerTab(): Promise<Tab> {
  const { default: raw } = await import("./samples/desk-organizer.json?raw");
  return JSON.parse(raw) as Tab;
}

/** A whole document holding the organizer, for this browser's documents. */
export async function organizerDocument(id: string): Promise<Document> {
  const tab = await organizerTab();
  return { id, name: ORGANIZER_NAME, units: "mm", tabs: { [tab.id]: tab } } as Document;
}
