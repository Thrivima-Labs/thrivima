import { useEffect, useRef, useState } from "react";
import { lerpPose, sameTransform, type M16 } from "./model";

/** About 200 ms (UX-F step 5): long enough to see which part moves, short enough to never wait for it. */
export const PREVIEW_MS = 200;

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = (t: number) => 1 - (1 - t) ** 3;

/**
 * Poses that glide to `target` (instance id → transform) from wherever they
 * are shown now, and back to `base` when the target goes away. Instant under
 * reduced motion. Returns the overrides to draw, or null when nothing is
 * overridden any more.
 */
export function usePoseAnimation(target: Record<string, M16> | null, base: (id: string) => M16 | undefined): Record<string, M16> | null {
  const [shown, setShown] = useState<Record<string, M16> | null>(null);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const baseRef = useRef(base);
  baseRef.current = base;
  const key = target ? JSON.stringify(Object.entries(target).map(([k, m]) => [k, m.map((v) => Math.round(v * 1e5))])) : "";

  useEffect(() => {
    const from = shownRef.current ?? {};
    const ids = new Set([...Object.keys(from), ...Object.keys(target ?? {})]);
    const start: Record<string, M16> = {};
    const end: Record<string, M16> = {};
    for (const id of ids) {
      const b = baseRef.current(id);
      const s = from[id] ?? b;
      const e = target?.[id] ?? b;
      if (!s || !e) continue;
      start[id] = s;
      end[id] = e;
    }
    const moving = Object.keys(end).some((id) => !sameTransform(start[id], end[id], 1e-6));
    if (!moving || reducedMotion()) {
      setShown(target);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / PREVIEW_MS);
      if (t >= 1) {
        setShown(target);
        return;
      }
      const k = ease(t);
      const frame: Record<string, M16> = {};
      for (const id of Object.keys(end)) frame[id] = lerpPose(start[id], end[id], k);
      setShown(frame);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return shown;
}
