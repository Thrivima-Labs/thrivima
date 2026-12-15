/**
 * Lesson progress (plan M3 task 8, SH-2): how far each lesson got, kept per
 * account in server mode and per browser in local mode. Learn shows it on
 * the lesson cards; a run in a document records each step it ticks.
 *
 * Signed in, the account's record lives on the server (`/api/me/lessons`),
 * so it follows the user to another browser. localStorage, under the
 * user's id, is the copy Learn reads from: it is filled from the server on
 * sign-in, written at once on every tick, and anything it holds that the
 * server lacks (ticked offline, or before the server kept progress) is
 * uploaded. Both sides keep the best run and the first completion, so
 * merging in either order agrees. In local mode it is the only record.
 */
import { api } from "../api/http";

export interface LessonProgress {
  /** Most steps ever ticked in one run. */
  done: number;
  total: number;
  /** When the lesson was first finished, ms; absent until then. */
  completed?: number;
  /** Last step ticked, ms. */
  updated: number;
}

export type ProgressMap = Record<string, LessonProgress>;

const KEY = "graphicad.lessons";
let scope = "local";
/** True while the scope is a signed-in account on a server that keeps progress. */
let synced = false;
const listeners = new Set<() => void>();

/**
 * Whose progress is read and written: "local", or the signed-in user's id.
 * With `server`, the account's record is fetched and kept in step.
 */
export function setProgressScope(userId: string | null, opts: { server?: boolean } = {}): void {
  const next = userId ? `user:${userId}` : "local";
  const sync = !!userId && !!opts.server;
  if (next === scope && sync === synced) return;
  scope = next;
  synced = sync;
  emit();
  if (sync) void pullFromServer(next);
}

/** The server's record shape (`LessonProgress` in @graphicad/protocol). */
interface ServerProgress {
  done: number;
  total: number;
  completed_at: number | null;
  updated_at: number;
}

const fromServer = (p: ServerProgress): LessonProgress => ({ done: p.done, total: p.total, ...(p.completed_at != null ? { completed: p.completed_at } : {}), updated: p.updated_at });

/** Two records of the same lesson as one: the best run, the first completion, the latest improvement. */
export function combined(a: LessonProgress | undefined, b: LessonProgress | undefined): LessonProgress | undefined {
  if (!a || !b) return a ?? b;
  const best = a.done >= b.done ? a : b;
  const completed = a.completed != null && b.completed != null ? Math.min(a.completed, b.completed) : (a.completed ?? b.completed);
  return { done: best.done, total: best.total, ...(completed != null ? { completed } : {}), updated: Math.max(a.updated, b.updated) };
}

/** Lessons whose local record is ahead of the server's: they still need uploading. */
export function aheadOfServer(local: ProgressMap, server: ProgressMap): string[] {
  return Object.keys(local).filter((id) => {
    const l = local[id];
    const r = server[id];
    return !r || l.done > r.done || (l.completed != null && r.completed == null);
  });
}

async function pullFromServer(forScope: string): Promise<void> {
  let remote: ProgressMap;
  try {
    const raw = await api<Record<string, ServerProgress>>("GET", "/me/lessons");
    remote = Object.fromEntries(Object.entries(raw ?? {}).map(([id, p]) => [id, fromServer(p)]));
  } catch {
    // An older server, or offline: the browser's copy stands, and is uploaded next time.
    return;
  }
  if (forScope !== scope) return;
  const local = readProgress();
  const ahead = aheadOfServer(local, remote);
  const all = readAll();
  const ids = new Set([...Object.keys(local), ...Object.keys(remote)]);
  all[scope] = Object.fromEntries([...ids].map((id) => [id, combined(local[id], remote[id])!]));
  write(all);
  emit();
  for (const id of ahead) {
    const p = all[scope][id];
    void pushToServer(id, p.done, p.total);
  }
}

async function pushToServer(id: string, done: number, total: number): Promise<void> {
  const forScope = scope;
  try {
    const p = await api<ServerProgress>("PUT", `/me/lessons/${encodeURIComponent(id)}`, { done, total });
    if (forScope !== scope) return;
    // The server's answer may carry an earlier completion from another browser.
    const all = readAll();
    const mine = all[scope] ?? {};
    const next = combined(mine[id], fromServer(p))!;
    if (JSON.stringify(next) === JSON.stringify(mine[id])) return;
    all[scope] = { ...mine, [id]: next };
    write(all);
    emit();
  } catch {
    /* kept locally; uploaded on the next sign-in */
  }
}

function write(all: Record<string, ProgressMap>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* storage blocked: the run still shows its ticks, Learn won't remember them */
  }
}

function readAll(): Record<string, ProgressMap> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" ? (v as Record<string, ProgressMap>) : {};
  } catch {
    return {};
  }
}

/** Every lesson's progress for the current scope. */
export function readProgress(): ProgressMap {
  return readAll()[scope] ?? {};
}

export function lessonProgress(id: string): LessonProgress | null {
  return readProgress()[id] ?? null;
}

/**
 * The record after a run ticked `done` of `total` steps: it keeps the best
 * run, and the first time the lesson was finished. Pure, for tests.
 */
export function merged(old: LessonProgress | undefined, done: number, total: number, now: number): LessonProgress {
  const best = Math.max(old?.done ?? 0, done);
  const completed = old?.completed ?? (done >= total && total > 0 ? now : undefined);
  return { done: Math.min(best, total), total, ...(completed != null ? { completed } : {}), updated: done > (old?.done ?? -1) ? now : (old?.updated ?? now) };
}

/** Records that a run of `id` has ticked `done` of `total` steps. */
export function recordProgress(id: string, done: number, total: number): void {
  const all = readAll();
  const mine = all[scope] ?? {};
  const old = mine[id];
  const next = merged(old, done, total, Date.now());
  if (old && old.done === next.done && old.total === next.total && old.completed === next.completed) return;
  all[scope] = { ...mine, [id]: next };
  write(all);
  emit();
  if (synced) void pushToServer(id, next.done, next.total);
}

export function subscribeProgress(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

function emit() {
  for (const l of [...listeners]) l();
}

/** "Completed", "3 of 5 steps" or null, for a lesson card. */
export function progressLabel(p: LessonProgress | null): string | null {
  if (!p || p.done <= 0) return null;
  if (p.completed != null) return "Completed";
  return `${p.done} of ${p.total} steps`;
}
