/**
 * Insert sources: other places parts come from besides this document's Part
 * Components (the standard parts library today). A source registers itself once;
 * the assembly lists it in its Insert popover, the command palette and, for
 * picks on a face, the right-click menu, and hands it an
 * `AssemblyInsertContext` to read the assembly and commit what it inserts.
 *
 * This is the one seam between the assembly (R5-D) and the library (R5-E):
 * the assembly knows nothing about what a source does.
 */
import type { Op } from "../../doc/types";
import type { RegenBody, RegenResult } from "../../partstudio/regen";
import type { IconComponent, MenuItem } from "../../ui";
import type { Box, Instance, M16, Vec3 } from "./model";

export interface AssemblyInsertContext {
  docId: string;
  tabId: string;
  /** Why the assembly cannot change (view only), or null. */
  readOnlyReason: string | null;
  instances(): readonly Instance[];
  /** An instance's rebuilt part and the Hole features its Component reported, once loaded. */
  geometry(instanceId: string): { body: RegenBody; holes: NonNullable<RegenResult["holes"]> } | null;
  /** A feature's name in a Component ("Hole 1"), for labels. */
  featureName(tabId: string, featureId: string): string;
  /** Where a new instance whose own box is `box` goes: beside what is there, as Insert part places it. */
  placement(box: Box | null): M16;
  /** Selected instance ids. */
  selection(): string[];
  /**
   * Applies `ops` as one undo step, selects `select` and keeps them in view.
   * False when nothing was applied (view only).
   */
  commit(ops: Op[], select?: string[]): boolean;
  /**
   * Inserts an assembly tab (here, or linked from another document at a version) as a sub-assembly, moved as one
   * body. Refused with a message when it would contain this assembly. Resolves to whether it was inserted.
   */
  insertSubassembly?(source: { document: string; tab: string; version?: string | null; document_name?: string }, name: string): Promise<boolean>;
}

/** A right-click on an instance's face or edge. */
export interface InsertHit {
  instance: string;
  /** The face's pick ref, `<instance>/face:…`. */
  ref: string;
  point: Vec3;
}

export interface InsertSource {
  id: string;
  /** Button and menu label, with its ellipsis: "Standard parts…". */
  label: string;
  description: string;
  icon: IconComponent;
  keywords?: string[];
  /** Why it is off here (local mode, view only), or null. */
  reason?(ctx: AssemblyInsertContext): string | null;
  open(ctx: AssemblyInsertContext): void;
  /** Suggested right-click items for a face (a fastener for a hole). */
  menuItems?(ctx: AssemblyInsertContext, hit: InsertHit): MenuItem[];
  /** Called while the assembly is on screen (its palette commands can reach it); returns the detach. */
  attach?(ctx: AssemblyInsertContext): () => void;
}

const sources: InsertSource[] = [];

export function registerInsertSource(s: InsertSource): void {
  const i = sources.findIndex((x) => x.id === s.id);
  if (i >= 0) sources[i] = s;
  else sources.push(s);
}

export function insertSources(): readonly InsertSource[] {
  return sources;
}
