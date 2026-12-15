/**
 * Every lesson, as Learn lists it: titles, tracks and levels, without the
 * steps. This module is in the first load (the palette, the document pages
 * and first-run list lessons); the steps load with a lesson (load.ts).
 *
 * Each track keeps its listing next to its lessons (<track>.meta.ts), so
 * tracks are written independently. learn/lessons/lessons.test.ts fails when
 * a listing and its lesson disagree, or a lesson is not listed.
 */
import { META as start } from "./start.meta";
import { META as sketch } from "./sketch.meta";
import { META as solid } from "./solid.meta";
import { META as patterns } from "./patterns.meta";
import { META as sheetMetal } from "./sheet-metal.meta";
import { META as cnc } from "./cnc.meta";
import { META as surfaces } from "./surfaces.meta";
import { META as assemblies } from "./assemblies.meta";
import { META as drawings } from "./drawings.meta";
import { META as projects } from "./projects.meta";
import { META as versions } from "./versions.meta";
import { META as mbd } from "./mbd.meta";
import { META as sculpt } from "./sculpt.meta";
import { META as capstone } from "./capstone.meta";
import type { Lesson, LessonMeta, TrackId } from "./types";

export const LESSON_INDEX: readonly LessonMeta[] = [...start, ...sketch, ...solid, ...patterns, ...sheetMetal, ...cnc, ...surfaces, ...assemblies, ...drawings, ...projects, ...versions, ...mbd, ...sculpt, ...capstone];

export const lessonMeta = (id: string): LessonMeta | undefined => LESSON_INDEX.find((l) => l.id === id);

/** A track's lessons in teaching order: by level, then as listed. */
export const trackLessons = (track: TrackId): LessonMeta[] => LESSON_INDEX.filter((l) => l.track === track).sort((a, b) => a.level - b.level);

/** The lesson after `id` in its track, or null at the end. */
export function nextLesson(id: string): LessonMeta | null {
  const m = lessonMeta(id);
  if (!m) return null;
  const list = trackLessons(m.track);
  return list[list.indexOf(m) + 1] ?? null;
}

/** A lesson's listing, from the lesson itself (what the index must say). */
export const metaOf = (l: Lesson): LessonMeta => {
  const { steps, setup, ...rest } = l;
  return { ...rest, stepCount: steps.length, ...(setup?.length ? { setupCount: setup.length } : {}) };
};
