/**
 * Reading a library Component's tags (`collections.library`): which family
 * and variant it holds, and each configuration's designation. Types only, no
 * catalogue: the BOM imports this on the Component's first load.
 */
import type { Document, PartStudio, Tab } from "../types";
import type { BoreThread, HoleThread } from "./types";

/** What `collections.library.meta` says about a library tab. */
export interface LibraryMeta {
  family: string;
  variant: string;
  version: number;
  /** Designation and description of the base (no configuration). */
  designation: string;
  description: string;
  standard?: string;
  source?: string;
}

/** What `collections.library["cfg:<name>"]` says about one configuration. */
export interface LibraryConfigInfo {
  designation: string;
  description: string;
  mass?: number;
  /** Optional supplier / vendor name (e.g. "Robu.in", "Sharvi Electronics", "igus", "MISUMI"). */
  vendor?: string;
  /** Optional vendor SKU or manufacturer part number (MPN). */
  part_number?: string;
  /** Optional unit cost (numeric, in document/BOM currency). */
  cost?: number;
  /** Optional currency hint (e.g. "INR", "USD"). */
  currency?: string;
  /** Optional product page URL for procurement / BOM traceability. */
  vendor_url?: string;
}

const studio = (t: Tab | undefined): (PartStudio & { type: "part_studio" }) | null => (t?.kind.type === "part_studio" ? (t.kind as PartStudio & { type: "part_studio" }) : null);

export function libraryMeta(doc: Document, tabId: string): LibraryMeta | null {
  const meta = studio(doc.tabs[tabId])?.collections?.library?.meta as LibraryMeta | undefined;
  return meta && typeof meta.family === "string" ? meta : null;
}

/** BOM facts for an instance of a library tab: its designation, description and datasheet mass. Null for other tabs. */
export function libraryInfo(doc: Document, tabId: string, configuration: string | null | undefined): (LibraryConfigInfo & { purchased: true; family: string }) | null {
  const meta = libraryMeta(doc, tabId);
  if (!meta) return null;
  const lib = studio(doc.tabs[tabId])?.collections?.library ?? {};
  const own = configuration ? (lib[`cfg:${configuration}`] as LibraryConfigInfo | undefined) : undefined;
  const base = lib["cfg:"] as LibraryConfigInfo | undefined;
  const info = own ?? (configuration ? null : base) ?? { designation: configuration ? `${meta.designation} (${configuration})` : meta.designation, description: meta.description };
  return { ...info, purchased: true, family: meta.family };
}


/** A library tab's known threaded holes: by Hole feature id, and plain bores by diameter. Empty for other tabs and older library tabs. */
export function libraryThreads(doc: Document, tabId: string): { holes: Record<string, HoleThread>; bores: BoreThread[] } {
  const lib = studio(doc.tabs[tabId])?.collections?.library ?? {};
  const holes = lib.holes && typeof lib.holes === "object" ? (lib.holes as Record<string, HoleThread>) : {};
  const bores = Array.isArray(lib.bores) ? (lib.bores as BoreThread[]) : [];
  return { holes, bores };
}

/** Library families that are fasteners themselves: their bores are never holes to fill. */
export const HARDWARE_FAMILIES: ReadonlySet<string> = new Set(["iso4762", "iso7380", "iso10642", "asme-flat82", "shoulder-bolt", "iso7045", "tapping-screw", "iso4032", "iso7089", "shim-washer"]);

/** Library families whose instances are hardware for links, DOF counts and URDF (fasteners, spacers, inserts). */
export const FASTENER_FAMILIES: ReadonlySet<string> = new Set([...HARDWARE_FAMILIES, "hex-spacer", "heat-set-insert"]);
