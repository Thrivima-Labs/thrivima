/**
 * A lesson attached to a document (SH-2): the lesson a document was made for,
 * or one started from the palette or the Help panel, how far its run has got,
 * and the way through it the learner chose (Show me, Step by step, Let me
 * try). Kept in sessionStorage per document, so a reload keeps the run, and a
 * new window starts clean.
 *
 * The lesson's steps load with it (learn/lessons/load.ts): a document page
 * carries only the id until a lesson is open.
 */
import { useCallback, useEffect, useState } from "react";
import type { Lesson, LessonMeta } from "./content";
import { loadLesson } from "./lessons/load";

const key = (docId: string) => `graphicad.lesson.${docId}`;

/** "watch": Show me (autoplay); "step": Step by step; "try": Let me try. Unset until chosen. */
export type LessonMode = "watch" | "step" | "try" | "tutor";

interface Run {
  lesson: string;
  reached: number;
  mode?: LessonMode;
  /** Read-only steps the learner has moved past. */
  read?: number[];
  /** The lesson's setup (work from an earlier lesson) has been done in this document. */
  setUp?: boolean;
}

function read(docId: string): Run | null {
  try {
    const raw = sessionStorage.getItem(key(docId));
    if (!raw) return null;
    // Round 2 stored the bare lesson id.
    if (!raw.startsWith("{")) return { lesson: raw, reached: 0 };
    const v = JSON.parse(raw) as Partial<Run>;
    if (typeof v.lesson !== "string") return null;
    const mode = v.mode === "watch" || v.mode === "step" || v.mode === "try" || v.mode === "tutor" ? v.mode : undefined;
    return { lesson: v.lesson, reached: Number(v.reached) || 0, mode, read: Array.isArray(v.read) ? v.read.filter((n) => Number.isInteger(n)) : [], setUp: v.setUp === true };
  } catch {
    return null;
  }
}

function write(docId: string, run: Run | null) {
  try {
    if (run) sessionStorage.setItem(key(docId), JSON.stringify(run));
    else sessionStorage.removeItem(key(docId));
  } catch {
    /* storage blocked: the run lasts while the page is open */
  }
}

/** Marks `docId` as made for `lessonId`; its page opens the lesson. */
export function attachLesson(docId: string, lessonId: string, mode?: LessonMode): void {
  write(docId, { lesson: lessonId, reached: 0, mode });
}

/** The steps a run of the document's lesson has ticked. */
export function runReached(docId: string): number {
  return read(docId)?.reached ?? 0;
}

export function saveRunReached(docId: string, lessonId: string, reached: number): void {
  const run = read(docId);
  if (!run || run.lesson !== lessonId) return;
  if (run.reached !== reached) write(docId, { ...run, reached });
}

export function runMode(docId: string): LessonMode | undefined {
  return read(docId)?.mode;
}
export function saveRunMode(docId: string, lessonId: string, mode: LessonMode): void {
  const run = read(docId);
  if (run?.lesson === lessonId) write(docId, { ...run, mode });
}

export const runSetUp = (docId: string): boolean => read(docId)?.setUp === true;
export function saveRunSetUp(docId: string, lessonId: string): void {
  const run = read(docId);
  if (run?.lesson === lessonId) write(docId, { ...run, setUp: true });
}

export function runRead(docId: string): number[] {
  return read(docId)?.read ?? [];
}
export function saveRunRead(docId: string, lessonId: string, steps: number[]): void {
  const run = read(docId);
  if (run?.lesson === lessonId) write(docId, { ...run, read: steps });
}

/**
 * The lesson open over a document page: `start` attaches one (a fresh run),
 * `close` takes it away. `run` changes with every start, so a restarted
 * lesson starts over. Both document pages use it.
 */
export function useDocumentLesson(docId: string): { lesson: Lesson | null; run: number; start: (l: LessonMeta) => void; close: () => void } {
  const [id, setId] = useState<string | null>(() => read(docId)?.lesson ?? null);
  const [run, setRun] = useState(0);
  const [lesson, setLesson] = useState<Lesson | null>(null);
  useEffect(() => {
    if (!id) {
      setLesson(null);
      return;
    }
    let live = true;
    void loadLesson(id).then((l) => live && setLesson(l));
    return () => {
      live = false;
    };
  }, [id, run]);
  const start = useCallback(
    (l: LessonMeta) => {
      attachLesson(docId, l.id);
      setId(l.id);
      setRun((n) => n + 1);
    },
    [docId],
  );
  const close = useCallback(() => {
    write(docId, null);
    setId(null);
  }, [docId]);
  return { lesson: lesson && lesson.id === id ? lesson : null, run, start, close };
}
