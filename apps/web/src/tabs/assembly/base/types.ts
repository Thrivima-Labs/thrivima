/**
 * What the Assembly tab hands the mobile base configurator and the Drive
 * panel (both loaded on demand). Types only, so the tab does not pull the
 * drivetrain library in at first load.
 */
import type { Document } from "@graphicad/ai-core";
import type { DriveAssembly } from "@graphicad/ai-core/src/library";
import type { Op } from "../../../doc/types";

export interface DriveHost {
  tabId: string;
  /** The document now (plans read it for library tabs to reuse). */
  doc: () => Document;
  /** This assembly's instances, connectors, mates, groups and drives. */
  assembly: DriveAssembly;
  /** Why this user cannot edit, or null. */
  editReason: string | null;
  /** Why library parts cannot be built here (no server), or null. */
  serverReason: string | null;
  /** Applies ops as one undoable change; false when refused. */
  apply: (ops: Op[]) => boolean;
  /** Undoes the last change (the base just built). */
  undo: () => void;
  undoToast: (title: string, undo: () => void, description?: string) => void;
  /** Poses drawn instead of the committed ones while the base drives (display only); null puts them back. */
  setMotion: (transforms: Record<string, number[]> | null) => void;
  openDrivePanel: () => void;
}
