/**
 * The command palette's open state and context, outside React: any page,
 * header button or command opens it, and the palette itself loads lazily
 * (it is not part of the first screen).
 */
import { useSyncExternalStore } from "react";

export interface PaletteState {
  open: boolean;
  /** Text the palette opens with ("" for none). */
  query: string;
  /** Changes on every open, so a reopened palette starts fresh. */
  seq: number;
}

let state: PaletteState = { open: false, query: "", seq: 0 };
const listeners = new Set<() => void>();
const set = (next: PaletteState) => {
  state = next;
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const snapshot = () => state;

/** One row of the palette's "Go to feature" list: a feature of the open Component. */
export interface PaletteFeature {
  id: string;
  name: string;
  /** "Extrude cut · step 7 · Cuts": what it is, where it is in the rebuild, its stage. */
  detail: string;
  kind: string;
  operation?: string;
  go: () => void;
}
let features: readonly PaletteFeature[] = [];
/** The open Component's features, in rebuild order; an empty list when no Component is open. */
export function setPaletteFeatures(list: readonly PaletteFeature[]): void {
  features = list;
}
export const paletteFeatures = (): readonly PaletteFeature[] => features;

export function openPalette(query = ""): void {
  void preloadPalette();
  startTypeahead();
  set({ open: true, query, seq: state.seq + 1 });
}

export function closePalette(): void {
  stopTypeahead();
  if (state.open) set({ ...state, open: false });
}

// Ctrl+K then typing at once: until the palette's field has focus (its code may
// still be arriving, or the dialog mounting), keys typed go into a buffer the
// field takes when it focuses, instead of being lost or reaching the page's
// shortcuts ("N" would turn the view). Capture on window runs before the
// command dispatcher.
let typed = "";
let typeahead: ((e: KeyboardEvent) => void) | null = null;
function startTypeahead() {
  typed = "";
  if (typeahead || typeof window === "undefined") return;
  typeahead = (e) => {
    if (!state.open) return stopTypeahead();
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if ((e.target as Element | null)?.closest?.(".sh-palette-input")) return;
    if (e.key.length === 1) typed += e.key;
    else if (e.key === "Backspace") typed = typed.slice(0, -1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("keydown", typeahead, { capture: true });
  // A palette that never mounts (its code failed to load) must not keep the keyboard.
  const mine = typeahead;
  window.setTimeout(() => {
    if (typeahead === mine) stopTypeahead();
  }, 3000);
}
function stopTypeahead() {
  if (typeahead) window.removeEventListener("keydown", typeahead, { capture: true });
  typeahead = null;
}

/** What was typed before the palette's field took focus; the field calls this as it focuses. */
export function takeTypeahead(): string {
  stopTypeahead();
  const t = typed;
  typed = "";
  return t;
}

export function togglePalette(): void {
  if (state.open) closePalette();
  else openPalette();
}

export function usePaletteState(): PaletteState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

let loading: Promise<unknown> | null = null;
/** Fetches the palette's code ahead of the first Ctrl+K (idle time, or a pointer on the search field). */
export function preloadPalette(): Promise<unknown> {
  loading ??= import("./CommandPalette").catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

// ---------------------------------------------------------------- documents

/** A document the palette can open: from this browser's list (local mode) or the server's search. */
export interface PaletteDocument {
  id: string;
  name: string;
  /** One line under the name: project, last edit. */
  detail?: string;
  open: () => void;
}

export type DocumentSearch = (query: string) => PaletteDocument[] | Promise<PaletteDocument[]>;

let documentSearch: DocumentSearch | null = null;
/** Set by the app once it knows where documents live (and, in server mode, that someone is signed in). */
export function setPaletteDocumentSearch(search: DocumentSearch | null): void {
  documentSearch = search;
}
export function paletteDocumentSearch(): DocumentSearch | null {
  return documentSearch;
}

// ---------------------------------------------------------------- context for suggestions (UX-C)

/**
 * What the user has selected in the open tab, as C1 refs ("face:…", "edge:…").
 * The document page reports it; the palette offers a Suggested section first
 * when it opens with a selection.
 */
let selection: readonly string[] = [];
export function setPaletteSelection(refs: readonly string[]): void {
  selection = refs;
}
export function paletteSelection(): readonly string[] {
  return selection;
}
