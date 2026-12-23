import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";

/**
 * The chat-first phone layout (docs/design/mobile-chat.md). On phones the
 * shell's PhoneChatBar renders the tab's one AgentPanel at the bottom of the
 * screen instead of in a dock sheet, and wraps it in this context so the panel
 * lays itself out as a composer bar (collapsed) or a sheet over the canvas
 * (expanded). Null everywhere else, so desktop and tablet render as before.
 *
 * Kept tiny and free of agent imports: the shell loads it at first paint,
 * while AgentPanel stays in its lazy chunk. shell/phone/* and shell/home/*
 * may import only this file, ai/ask.ts and ai/agent/runs.ts from ai/.
 */
export interface PhoneChatLayout {
  /** The chat shows its toolbar and log as a sheet over the canvas, not just the composer bar. */
  expanded: boolean;
  /**
   * Opens the chat sheet: dock.open("assistant"), the same as every other way to open the Assistant.
   * "user" (the default) is a press of the person's: the host may move focus into the chat. "auto" is the panel
   * opening itself (a question at the end of a run, setup asked for by Send): focus stays where the person is,
   * and while the bar is suppressed the host keeps it closed and opens it when the suppression ends.
   */
  expand(how?: "user" | "auto"): void;
  /** Back to the composer bar so the canvas shows the work. A no-op unless the chat is the open panel. */
  collapse(): void;
  /**
   * A sketch, a floating dialog or the numeric keypad has the bottom of the
   * screen: the host has hidden the bar (it stays mounted). AgentPanel shows
   * only its voice pill then, if Talk is on.
   */
  suppressed: boolean;
  /**
   * The phone's simple view (docs/design/mobile-chat.md §7): the message box, the model and plain words. The panel
   * leaves out what only someone setting the Assistant up needs (models, keys, settings, context).
   */
  simple: boolean;
  /** The Tools button, which the host renders and AgentPanel places at the start of the composer row. */
  lead?: ReactNode;
}

export const PhoneChatContext = createContext<PhoneChatLayout | null>(null);

/** The phone layout around this AgentPanel, or null on desktops and tablets. */
export const usePhoneChat = (): PhoneChatLayout | null => useContext(PhoneChatContext);

/** A box in viewport CSS pixels. */
export interface PhoneChatRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// The part of the screen the chat draws over the canvas: the status line and
// extra message-box rows that grow upward from the bar, or the expanded sheet
// (at the bottom in portrait, at the right in landscape). Null when nothing
// overlaps. The host measures it; the viewport turns it into an inset against
// its own canvas rect so Fit and the Assistant's first body frame above it.
// The bar's own in-flow row is never part of it: the canvas already ends there.
let cover: PhoneChatRect | null = null;
const listeners = new Set<() => void>();

const same = (a: PhoneChatRect | null, b: PhoneChatRect | null): boolean =>
  a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom);

export function setPhoneChatCover(rect: PhoneChatRect | null): void {
  const next = rect && rect.right > rect.left && rect.bottom > rect.top
    ? { left: Math.round(rect.left), top: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom) }
    : null;
  if (same(next, cover)) return;
  cover = next;
  for (const l of [...listeners]) l();
}

export function phoneChatCover(): PhoneChatRect | null {
  return cover;
}

export function subscribePhoneChatCover(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

export function usePhoneChatCover(): PhoneChatRect | null {
  return useSyncExternalStore(subscribePhoneChatCover, phoneChatCover, () => null);
}

/**
 * Marks an element that takes the bottom of a phone screen for itself, such as
 * a sketch's tool host or a plane-pick prompt: while one is in the document,
 * the chat bar hides (and stays mounted). Open `.ui-floating` panels and the
 * numeric keypad count without the mark.
 */
export const PHONE_CHAT_HIDE_ATTR = "data-phone-chat-hide";

// ------------------------------------------------------------------ the design, for the simple view

/** How giving the print file away ended. "closed": the share sheet was closed again, which is a change of mind and no failure. */
export type FileSent = "shared" | "saved" | "closed" | "failed";

/**
 * What the simple view's chat may do with the design on the canvas (docs/design/mobile-chat.md §7). The canvas there
 * has no buttons: Save, Undo and Redo stand by the thumb, over the message box, so the Component offers them
 * and AgentPanel shows them.
 */
export interface PhoneDesign {
  /** "none": nothing made yet. "opening": made, and not drawn yet. "failed": it could not be drawn. */
  state: "none" | "opening" | "ready" | "failed";
  /** Whether this person may keep a file of it. */
  canSave: boolean;
  /** The file for a 3D printer (always a 3MF), through the phone's share sheet where it takes files, else into the downloads. */
  saveFile(): Promise<FileSent>;
  /** Whether saveFile starts with the share sheet. */
  sharesFile: boolean;
  /** Whether it worked. */
  savePicture(): Promise<boolean>;
  /** The picture through the phone's own share sheet; null where the browser has none for pictures. */
  sharePicture: (() => Promise<boolean>) | null;
  undo(): void;
  redo(): void;
  canRedo: boolean;
  /** Draws it again after "failed". */
  again(): void;
}

const designs = new Map<string, PhoneDesign>();
const designListeners = new Set<() => void>();

/** The Component in tab `tabId` offers its design; returns how to take the offer back. */
export function offerPhoneDesign(tabId: string, design: PhoneDesign): () => void {
  designs.set(tabId, design);
  for (const l of [...designListeners]) l();
  return () => {
    if (designs.get(tabId) !== design) return;
    designs.delete(tabId);
    for (const l of [...designListeners]) l();
  };
}

const subscribeDesigns = (onChange: () => void): (() => void) => {
  designListeners.add(onChange);
  return () => void designListeners.delete(onChange);
};

/** The design in tab `tabId`, or null outside a Component in the simple view. */
export const usePhoneDesign = (tabId: string | undefined): PhoneDesign | null => useSyncExternalStore(subscribeDesigns, () => (tabId ? designs.get(tabId) ?? null : null), () => null);

const turnListeners = new Set<() => void>();
/** The person began to turn or zoom the design: what was said about it can leave the screen. */
export const notePhoneDesignTurned = (): void => {
  for (const l of [...turnListeners]) l();
};
export const onPhoneDesignTurned = (f: () => void): (() => void) => {
  turnListeners.add(f);
  return () => void turnListeners.delete(f);
};
