/**
 * Push to talk: across workspaces where Push to talk is active (Component,
 * Assembly, Simulation, Drawing, Manufacture when not playing, OpenSCAD),
 * holding a key (Space unless rebound) listens and letting go ends the
 * turn, so Gemini answers. What is said while the key is down is one turn,
 * taken as said, also in a session already listening hands-free. On by
 * default; Preferences, Keyboard turns it off (`graphicad.pref.pushToTalk`),
 * and the shortcut editor rebinds it as the pseudo-command "voice.pushToTalk"
 * in the user's keymap.
 *
 * Kept small and free of the voice code: VoiceLauncher (first load) reads
 * the keys here, and VoiceBar (lazy) drives the session with PushToTalkState.
 */
import { useSyncExternalStore } from "react";
import { isEditableTarget } from "../../ui/commands/dispatcher";
import { sharedTypingRun } from "../../ui/commands/typingRun";
import { getKeymap, overrideOf, subscribeKeymap, type Keymap } from "../../ui/commands/keymap";
import { formatShortcut, matchesShortcut, parseShortcut, type KeyLike, type Platform } from "../../ui/commands/keys";

export const PTT_ID = "voice.pushToTalk";
export const PTT_LABEL = "Push to talk (hold)";
export const PTT_DEFAULT = "Space";

// prefs.ts' scheme; the shell's prefs module is not imported so this stays light.
const PREF_KEY = "graphicad.pref.pushToTalk";
const EVENT = "graphicad:pushToTalk";
let memory: boolean | null = null;

export function readPushToTalk(): boolean {
  if (memory !== null) return memory;
  try {
    return localStorage.getItem(PREF_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setPushToTalk(on: boolean): void {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(on));
    memory = null;
  } catch {
    // Blocked storage: the choice lasts for this visit only.
    memory = on;
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribePref(l: () => void): () => void {
  window.addEventListener(EVENT, l);
  window.addEventListener("storage", l);
  return () => {
    window.removeEventListener(EVENT, l);
    window.removeEventListener("storage", l);
  };
}

/** The key that pushes to talk, or null when the user removed it. */
export function pttBinding(km: Keymap = getKeymap()): string | null {
  const o = overrideOf(PTT_ID, km);
  return o ? (o[0] ?? null) : PTT_DEFAULT;
}

export interface PushToTalkSetting {
  /** The toggle is on and the key is bound. */
  on: boolean;
  enabled: boolean;
  binding: string | null;
}

export function usePushToTalk(): PushToTalkSetting {
  const enabled = useSyncExternalStore(subscribePref, readPushToTalk, readPushToTalk);
  const km = useSyncExternalStore(subscribeKeymap, getKeymap, getKeymap);
  const binding = pttBinding(km);
  return { on: enabled && !!binding, enabled, binding };
}

/** "Hold Space to talk". */
export const holdToTalkText = (binding: string, platform?: Platform) => `Hold ${formatShortcut(binding, platform)} to talk`;

// How many Talk surfaces are open: push to talk then shares the keyboard with the tab's and sketch's keys.
let surfaces = 0;
export const talkSurfaceOpen = () => surfaces > 0;
export function openTalkSurface(): () => void {
  surfaces++;
  let open = true;
  return () => {
    if (open) surfaces--;
    open = false;
  };
}

// ---------------------------------------------------------------- keys (pure)

export interface PttKeyEvent extends KeyLike {
  repeat?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
}

/** hold: start listening; release: end the turn; swallow: ours, but nothing changes (a repeat while held). */
export type PttAction = "hold" | "release" | "swallow" | "ignore";

export interface PttKeyState {
  held: boolean;
  /** The toggle is on. */
  enabled: boolean;
  binding: string | null;
  platform: Platform;
  /** Typing in a field, or a dialog or menu is open; asked only when the key matches. */
  blocked: () => boolean;
}

const matches = (binding: string, e: KeyLike, platform: Platform) => {
  try {
    return matchesShortcut(binding, e, platform);
  } catch {
    return false;
  }
};

export function pttKeyDown(e: PttKeyEvent, s: PttKeyState): PttAction {
  if (!s.enabled || !s.binding || e.isComposing) return "ignore";
  if (!matches(s.binding, e, s.platform)) return "ignore";
  // Held already: the key's auto-repeat must not scroll the page or click the focused button.
  if (s.held) return "swallow";
  if (e.repeat || e.defaultPrevented || s.blocked()) return "ignore";
  return "hold";
}

/** Letting go of the key itself ends it, whatever the modifiers did meanwhile. */
export function pttKeyUp(e: KeyLike, s: Pick<PttKeyState, "held" | "binding">): PttAction {
  if (!s.held || !s.binding) return "ignore";
  let c;
  try {
    c = parseShortcut(s.binding);
  } catch {
    return "release";
  }
  if (c.code) return e.code === c.code ? "release" : "ignore";
  const k = c.key!;
  if (k === " ") return e.key === " " || e.code === "Space" ? "release" : "ignore";
  if (/^[a-z]$/i.test(k)) return e.key.toLowerCase() === k.toLowerCase() || e.code === `Key${k.toUpperCase()}` ? "release" : "ignore";
  return e.key.toLowerCase() === k.toLowerCase() ? "release" : "ignore";
}

const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="menubar"], [role="listbox"]';
const OPEN_OVERLAY = '.ui-dialog, [role="alertdialog"], [role="menu"], [role="dialog"][aria-modal="true"]';

/** Whether a key press aimed at `target` belongs to something else: a field, a dialog or an open menu. */
export function pttBlocked(target: EventTarget | null, doc: Pick<Document, "querySelector"> | null = typeof document === "undefined" ? null : document): boolean {
  if (isEditableTarget(target)) return true;
  // The space in "10, 20" typed where no field takes it is part of the typing, not a hold to talk.
  if (sharedTypingRun()?.active()) return true;
  const el = target as { closest?: (s: string) => unknown } | null;
  if (typeof el?.closest === "function" && el.closest(OVERLAY)) return true;
  return !!doc?.querySelector(OPEN_OVERLAY);
}

// ---------------------------------------------------------------- the session side (pure)

/** What PushToTalkState needs of a voice session. */
export interface PttSession {
  /**
   * Down: barge in and listen, whatever the microphone was. Up: what was said is one turn, and the
   * microphone goes back to how it was (VoiceSession.hold, RelayTalk.hold).
   */
  hold(held: boolean): void;
}

export interface PttTarget {
  session(): PttSession | null;
  /** Start a session for the key; a no-op where voice cannot start. It reads `held` when the session is made. */
  start(): void;
}

/**
 * The key's hold and release, for the running session. With none yet, a hold starts one; the starter
 * reads `held` when it makes the session, so a key let go before then opens voice muted and no
 * microphone stays open after the key is up.
 */
export class PushToTalkState {
  held = false;

  hold(t: PttTarget): void {
    this.held = true;
    const s = t.session();
    if (s) s.hold(true);
    else t.start();
  }

  release(t: PttTarget): void {
    this.held = false;
    t.session()?.hold(false);
  }
}
