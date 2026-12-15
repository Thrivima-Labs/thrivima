/**
 * The link between the Talk button on the 3D view (VoiceLauncher.tsx) and
 * the voice bar in the Assistant panel, which is loaded lazily: a request to
 * start waits here until the panel is up, and the bar reports its state
 * back so the button can show it. Small on purpose: this is in the Part
 * Studio's first load, the voice code is not.
 */
import type { VoiceStatus } from "./voiceSession";

type Wish = "start" | "stop";
const wishers = new Set<(w: Wish) => void>();
let pendingStart = false;

/** Ask for voice to start; kept until the Assistant panel has mounted. */
export function requestVoice(): void {
  if (!wishers.size) {
    pendingStart = true;
    return;
  }
  for (const fn of [...wishers]) fn("start");
}

export function requestVoiceStop(): void {
  pendingStart = false;
  for (const fn of [...wishers]) fn("stop");
}

export function onVoiceWish(fn: (w: Wish) => void): () => void {
  wishers.add(fn);
  if (pendingStart) {
    pendingStart = false;
    fn("start");
  }
  return () => void wishers.delete(fn);
}

let status: VoiceStatus = "closed";
const watchers = new Set<() => void>();

export const voiceStatus = (): VoiceStatus => status;

export function setVoiceStatus(s: VoiceStatus): void {
  if (s === status) return;
  status = s;
  for (const fn of [...watchers]) fn();
}

export function subscribeVoiceStatus(fn: () => void): () => void {
  watchers.add(fn);
  return () => void watchers.delete(fn);
}

export const voiceIsOn = (s: VoiceStatus) => s !== "closed" && s !== "error";

// Push to talk (pushToTalk.ts): the held key's hold and release, for the voice bar. A hold made before the
// bar has mounted waits for it while the key is down; letting go first drops it, so a tap starts nothing.
type Push = "hold" | "release";
const pushers = new Set<(p: Push) => void>();
let holdWaiting = false;

export function requestPushToTalk(p: Push): void {
  if (!pushers.size) {
    holdWaiting = p === "hold";
    return;
  }
  for (const fn of [...pushers]) fn(p);
}

export function onPushToTalk(fn: (p: Push) => void): () => void {
  pushers.add(fn);
  if (holdWaiting) {
    holdWaiting = false;
    fn("hold");
  }
  return () => void pushers.delete(fn);
}
