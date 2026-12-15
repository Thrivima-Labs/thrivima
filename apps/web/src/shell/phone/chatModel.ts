/** Pure helpers of the phone chat bar (PhoneChatBar.tsx), kept apart so they run under vitest. */
import type { PhoneChatRect } from "../../ai/phoneChat";

/** Downward/upward release faster than this (px/ms) counts as a flick (M3 / iOS feel). */
export const CHAT_FLICK_VELOCITY = 0.35;
/** A decisive fast downward flick (px/ms) collapses straight from full height to the bar. */
export const CHAT_DISMISS_FLICK = 1.05;

/** The smallest box holding every non-empty box, or null. */
export function unionRect(boxes: readonly PhoneChatRect[]): PhoneChatRect | null {
  let u: PhoneChatRect | null = null;
  for (const b of boxes) {
    if (b.right <= b.left || b.bottom <= b.top) continue;
    u = u ? { left: Math.min(u.left, b.left), top: Math.min(u.top, b.top), right: Math.max(u.right, b.right), bottom: Math.max(u.bottom, b.bottom) } : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  }
  return u;
}

/** How many whole pixels the non-empty boxes reach above `top`; 0 when none does. */
export function reachAbove(boxes: readonly PhoneChatRect[], top: number): number {
  let reach = 0;
  for (const b of boxes) if (b.right > b.left && b.bottom > b.top) reach = Math.max(reach, top - b.top);
  return Number.isFinite(reach) ? Math.round(reach) : 0;
}

/**
 * Where a vertical drag of the expanded mobile Assistant ends:
 * - Fast downward flicks collapse smoothly (or step full -> half for moderate flicks).
 * - Deliberate downward drags past ~22% of the starting height (max 96 px from half) collapse cleanly.
 * - Upward flicks or drags past 78% of available height snap to full.
 */
export function dragSnap(
  height: number,
  velocity: number,
  avail: number,
  start?: { height: number; snap: "half" | "full" },
): "half" | "full" | "bar" {
  const room = Math.max(300, avail);
  if (start) {
    const drop = start.height - height;
    if (velocity > CHAT_FLICK_VELOCITY) {
      if (start.snap === "full" && velocity < CHAT_DISMISS_FLICK && height > room * 0.45) return "half";
      return "bar";
    }
    if (velocity < -CHAT_FLICK_VELOCITY) return "full";

    if (start.snap === "half") {
      const dismissThreshold = Math.min(96, Math.max(64, start.height * 0.22));
      if (drop >= dismissThreshold || height < room * 0.42) return "bar";
      if (-drop >= 80 || height > room * 0.78) return "full";
      return "half";
    }
    // Starting from "full"
    if (height < room * 0.42) return "bar";
    if (drop >= 96) return "half";
    return "full";
  }

  if (velocity > CHAT_FLICK_VELOCITY) return height > room * 0.72 && velocity < CHAT_DISMISS_FLICK ? "half" : "bar";
  if (velocity < -CHAT_FLICK_VELOCITY) return "full";
  if (height < room * 0.38) return "bar";
  if (height > room * 0.78) return "full";
  return "half";
}

/** Whether a horizontal swipe on a floating right-side drawer (landscape phone / tablet) should dismiss it. */
export function drawerSwipeDismiss(dx: number, velocityX: number, width: number): boolean {
  if (dx <= 0) return false;
  if (velocityX > CHAT_FLICK_VELOCITY && dx > 20) return true;
  return dx >= Math.min(110, Math.max(72, width * 0.28));
}

/**
 * The Component an element without an Assistant (a Drawing, BOM, CAM setup)
 * sends people to: the one it is made from, also through an assembly it
 * shows; else the last Component open in this document; else the first.
 */
export function askTarget(activeId: string | undefined, tabs: readonly { id: string; kind: string }[], uses: (id: string) => readonly string[], last: string | null): string | null {
  const studio = (id: string | null | undefined): id is string => !!id && tabs.some((t) => t.id === id && t.kind === "part_studio");
  const direct = activeId ? uses(activeId) : [];
  return direct.find(studio) ?? direct.flatMap(uses).find(studio) ?? (studio(last) ? last : null) ?? tabs.find((t) => t.kind === "part_studio")?.id ?? null;
}
