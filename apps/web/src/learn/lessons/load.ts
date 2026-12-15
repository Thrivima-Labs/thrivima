/**
 * A lesson's steps, loaded when it is opened: each track is its own chunk,
 * so the first load carries only the index (index.ts).
 */
import { lessonMeta } from "./index";
import type { Lesson, TrackId } from "./types";

const TRACK_MODULES: Partial<Record<TrackId, () => Promise<{ LESSONS: Lesson[] }>>> = {
  start: () => import("./start"),
  sketch: () => import("./sketch"),
  solid: () => import("./solid"),
  patterns: () => import("./patterns"),
  "sheet-metal": () => import("./sheet-metal"),
  cnc: () => import("./cnc"),
  surfaces: () => import("./surfaces"),
  assemblies: () => import("./assemblies"),
  drawings: () => import("./drawings"),
  projects: () => import("./projects"),
  versions: () => import("./versions"),
  mbd: () => import("./mbd"),
  sculpt: () => import("./sculpt"),
  capstone: () => import("./capstone"),
};

/** Every track that has lessons, loaded (tests, search over step text). */
export async function loadAllLessons(): Promise<Lesson[]> {
  const mods = await Promise.all(Object.values(TRACK_MODULES).map((f) => f!()));
  return mods.flatMap((m) => m.LESSONS);
}

export async function loadLesson(id: string): Promise<Lesson | null> {
  const meta = lessonMeta(id);
  const load = meta && TRACK_MODULES[meta.track];
  if (!load) return null;
  const mod = await load();
  return mod.LESSONS.find((l) => l.id === id) ?? null;
}
