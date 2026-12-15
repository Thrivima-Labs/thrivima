/**
 * Order of a page's regenerations (serverRegen.ts).
 *
 * Opening a document asks the server for many tabs at once: the visible
 * Component's own model, and every tab an assembly, a drawing, a BOM or
 * in-context ghosts read. The server runs `GC_GEOMETRY_JOBS` of them at a
 * time and queues the rest in arrival order, so the tab on screen waited
 * behind all the others (82 s on one production open, 0.7 ms of it
 * rebuilding).
 *
 * Foreground requests (the editor's own: they carry an abort signal) leave at
 * once. Background requests (no signal: they fill in another tab's parts)
 * leave after them, a few at a time, never more than leaves the server a
 * worker for each foreground request: so the visible tab, or a tab switched
 * to, is never queued behind this page's background work. On a server with
 * one or two workers that means cancelling background requests on their way
 * when a foreground model request starts; they go back to the front of the
 * line, each at most once, so a busy editor cannot starve them. Nothing is
 * dropped: every background request is answered.
 *
 * A request holds its place only while the server works on it: it lets go
 * when the answer has arrived, before it is decoded, so the next one is
 * already on the server while this page decodes (on a two-worker server,
 * holding it through the decode cost 6 to 13 % of a 20-tab open).
 *
 * Background requests run beside the visible tab rather than after it: with
 * workers to spare, holding them back until it is drawn made the whole open
 * slower (20 tabs, 6 workers: 6.2 s instead of 5.3 s) for a visible tab only
 * 0.3 s sooner (1.1 s alone, 1.4 s beside them, 5.2 s before this queue).
 */

import { serverGeometryWorkers } from "../api/http";

/**
 * Assumed when neither /api/health (read at start, api/http.ts) nor an answer
 * (`timings.workers`) has said how many workers the server has.
 */
export const DEFAULT_WORKERS = 4;

/** Workers the last answer reported, kept for the page: the next document opens with it. */
let lastKnownWorkers: number | null = null;

const valid = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 1;

/**
 * Background requests that may be on their way with `foreground` requests
 * running, on a server with `workers` geometry workers: every foreground
 * request keeps one worker free; with none running, all but one are used
 * (at least two, so a one-worker server still makes progress).
 */
export function backgroundRoom(workers: number, foreground: number): number {
  const w = Math.floor(workers);
  return foreground > 0 ? Math.max(0, w - foreground) : Math.max(2, w - 1);
}

interface Job {
  run: (signal: AbortSignal, release: () => void) => Promise<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  ac: AbortController | null;
  /** Cancelled once for a foreground request: runs to the end next time. */
  bumped: boolean;
}

export class RegenQueue {
  /** Foreground requests the server is working on. */
  private foregroundHolding = 0;
  /** Background requests the server is working on, in start order. */
  private readonly holding: Job[] = [];
  private readonly waiting: Job[] = [];
  private pumpQueued = false;
  private workers: number;

  constructor(workers?: number) {
    this.workers = valid(workers) ? workers : (lastKnownWorkers ?? serverGeometryWorkers() ?? DEFAULT_WORKERS);
  }

  /** The server's worker count arrived with an answer. */
  setWorkers(n: number | undefined) {
    if (!valid(n)) return;
    lastKnownWorkers = n;
    if (n === this.workers) return;
    this.workers = n;
    this.schedule();
  }

  /**
   * Starts `run` now; it calls `release` once the server has answered (or
   * not at all: settling releases). `preempt` (a model request: a page open,
   * a tab switched to, the model after an edit): cancel background requests
   * beyond the room left beside it, newest first; they run again after.
   */
  foreground<T>(run: (release: () => void) => Promise<T>, preempt: boolean): Promise<T> {
    this.foregroundHolding++;
    if (preempt) {
      let over = this.holding.length - backgroundRoom(this.workers, this.foregroundHolding);
      for (let i = this.holding.length - 1; i >= 0 && over > 0; i--) {
        const j = this.holding[i];
        if (j.bumped) continue;
        j.bumped = true;
        j.ac?.abort();
        over--;
      }
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.foregroundHolding--;
      this.schedule();
    };
    let p: Promise<T>;
    try {
      p = run(release);
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(release, release);
    return p;
  }

  /**
   * Runs `run` when there is room beside the foreground. Its signal fires if
   * it is cancelled to make room; it calls `release` once the server has
   * answered.
   */
  background<T>(run: (signal: AbortSignal, release: () => void) => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.waiting.push({ run, resolve: resolve as (v: unknown) => void, reject, ac: null, bumped: false });
      this.schedule();
    });
  }

  /** Requests waiting and held on the server (tests, diagnostics). */
  stats() {
    return { foreground: this.foregroundHolding, background: this.holding.length, waiting: this.waiting.length, workers: this.workers };
  }

  /**
   * Starts work on the next task, not now: a page's effects run in one task,
   * so the visible tab's own request (asked in the same commit as the
   * background ones) leaves first and is counted before any background one.
   */
  private schedule() {
    if (this.pumpQueued) return;
    this.pumpQueued = true;
    setTimeout(() => {
      this.pumpQueued = false;
      this.pump();
    }, 0);
  }

  private pump() {
    const room = backgroundRoom(this.workers, this.foregroundHolding);
    while (this.holding.length < room && this.waiting.length) this.start(this.waiting.shift()!);
  }

  private start(job: Job) {
    const ac = new AbortController();
    job.ac = ac;
    this.holding.push(job);
    const release = () => {
      const i = this.holding.indexOf(job);
      if (i < 0) return;
      this.holding.splice(i, 1);
      this.schedule();
    };
    let p: Promise<unknown>;
    try {
      p = job.run(ac.signal, release);
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      (v) => {
        release();
        // A run cancelled too late to fail still answered: keep the answer.
        job.resolve(v);
      },
      (e) => {
        release();
        if (ac.signal.aborted) {
          // Cancelled to make room: back to the front of the line.
          job.ac = null;
          this.waiting.unshift(job);
        } else job.reject(e);
      },
    );
  }
}
