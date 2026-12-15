/**
 * Design replay: plays a Component's history back one feature at a time, so
 * someone new to the design (or to CAD) can watch how it was built. It only
 * moves the rollback bar, which is this viewer's own view state: nothing in
 * the document changes, so it works on read-only and public documents too.
 *
 * - Play starts from an empty model (the bar above every feature) and moves
 *   the bar down one feature per step; Pause leaves the model at that step to
 *   look around, and Play goes on from wherever the bar is then.
 * - Each step waits for the rebuild to finish (busy), runs an optional async
 *   `onStepReady` hook (e.g. TTS narration + smart camera glide), then holds
 *   for a beat scaled by `speed`, before moving on.
 * - Moving the bar by hand, or opening a sketch or a feature dialog, pauses
 *   it; Prev/Next buttons step cleanly without leaving replay mode.
 */
import { useEffect, useRef, useState } from "react";

/** How long each step stays once it has rebuilt (when silent), and the empty model before the first. */
export const REPLAY_HOLD_MS = 1600;
export const REPLAY_START_MS = 700;
/** Short natural breathing pause after spoken narration finishes before moving to the next feature. */
export const REPLAY_AFTER_SPEECH_MS = 450;

export type ReplaySpeed = 0.8 | 1 | 1.25 | 1.5;
export const REPLAY_SPEEDS: readonly ReplaySpeed[] = [0.8, 1, 1.25, 1.5];

/**
 * What a step does from bar index `index` (-1 = above every feature) with
 * `count` features: show the next feature, or finish once the last one has
 * been shown.
 */
export function replayStep(index: number, count: number): { next: number } | { done: true } {
  return index >= count - 1 ? { done: true } : { next: Math.max(-1, index) + 1 };
}

/** Where Play starts: from the beginning, unless a paused replay is part-way through. */
export function replayStart(active: boolean, index: number, count: number): number {
  return !active || index >= count - 1 ? -1 : index;
}

export interface Replay {
  /** A replay is under way (playing or paused part-way). */
  active: boolean;
  playing: boolean;
  speed: ReplaySpeed;
  play: () => void;
  pause: () => void;
  stepPrev: () => void;
  stepNext: () => void;
  cycleSpeed: () => void;
  /** Ends the replay and shows the whole model again. */
  stop: () => void;
}

export function useReplay(o: {
  count: number;
  index: number;
  busy: boolean;
  locked: boolean;
  setIndex: (i: number) => void;
  /**
   * Optional async hook run once the step has finished rebuilding (e.g. voice
   * narration). When it returns a Promise, replay waits for it to finish
   * (plus a brief pause) before advancing; when it returns `false` or is
   * omitted, replay uses the standard timed hold.
   */
  onStepReady?: (index: number, signal: AbortSignal, speed: ReplaySpeed) => Promise<boolean> | false;
}): Replay {
  const { count, index, busy, locked } = o;
  const [active, setActive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<ReplaySpeed>(1);
  // The bar index the replay last asked for: any other index means someone moved the bar.
  const expected = useRef<number | null>(null);
  const setIndex = useRef(o.setIndex);
  setIndex.current = o.setIndex;
  const onStepReady = useRef(o.onStepReady);
  onStepReady.current = o.onStepReady;

  const end = () => {
    expected.current = null;
    setPlaying(false);
    setActive(false);
  };

  // Someone else moved the bar (a drag, Alt+↑/↓, Roll to end): pause where they left it.
  useEffect(() => {
    if (playing && expected.current != null && index !== expected.current) setPlaying(false);
  }, [index, playing]);
  // A sketch or a feature dialog opened: the bar is locked, so pause.
  useEffect(() => {
    if (locked && playing) setPlaying(false);
  }, [locked, playing]);
  // The history changed under the replay: its steps no longer mean what they did.
  const seenCount = useRef(count);
  useEffect(() => {
    if (seenCount.current === count) return;
    seenCount.current = count;
    end();
  }, [count]);

  // One step: once the model at this step has rebuilt, run optional narration, hold, then move on.
  useEffect(() => {
    if (!playing || busy) return;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleAdvance = (delayMs: number) => {
      if (ac.signal.aborted) return;
      timer = setTimeout(() => {
        if (ac.signal.aborted) return;
        const s = replayStep(index, count);
        if ("done" in s) return end();
        expected.current = s.next;
        setIndex.current(s.next);
      }, Math.max(180, Math.round(delayMs)));
    };

    const hook = onStepReady.current?.(index, ac.signal, speed);
    if (hook && typeof hook.then === "function") {
      void hook.then(
        (waited) => {
          if (ac.signal.aborted) return;
          const base = waited ? REPLAY_AFTER_SPEECH_MS : index < 0 ? REPLAY_START_MS : REPLAY_HOLD_MS;
          scheduleAdvance(base / speed);
        },
        () => {
          if (!ac.signal.aborted) scheduleAdvance((index < 0 ? REPLAY_START_MS : REPLAY_HOLD_MS) / speed);
        },
      );
    } else {
      scheduleAdvance((index < 0 ? REPLAY_START_MS : REPLAY_HOLD_MS) / speed);
    }

    return () => {
      ac.abort();
      if (timer != null) clearTimeout(timer);
    };
  }, [playing, busy, index, count, speed]);

  const jumpTo = (next: number) => {
    if (count < 1 || locked) return;
    const clamped = Math.max(-1, Math.min(count - 1, next));
    expected.current = clamped;
    setActive(true);
    setIndex.current(clamped);
  };

  return {
    active,
    playing,
    speed,
    play: () => {
      if (count < 1 || locked) return;
      const from = replayStart(active, index, count);
      expected.current = from;
      if (from !== index) setIndex.current(from);
      setActive(true);
      setPlaying(true);
    },
    pause: () => setPlaying(false),
    stepPrev: () => jumpTo(index - 1),
    stepNext: () => jumpTo(index + 1),
    cycleSpeed: () => setSpeed((s) => REPLAY_SPEEDS[(REPLAY_SPEEDS.indexOf(s) + 1) % REPLAY_SPEEDS.length]),
    stop: () => {
      end();
      setIndex.current(count - 1);
    },
  };
}
