/**
 * The screen layout a person picks in Preferences → Layout: where the main
 * toolbar sits, which side the panels are on, how dense the bars are, and a
 * "My tools" bar of their own. It only arranges what is already there: every
 * tool, panel and shortcut works the same in every layout.
 *
 * Per browser (localStorage), like the theme. Read by StudioLayout (the
 * toolbar's place and the My tools bar), ResizableDock (which side a panel
 * docks to) and the toolbar (vertical or icons only). The page root carries
 * data-layout-* attributes so CSS can follow without React.
 */
import { useSyncExternalStore } from "react";

export type ToolbarPlace = "top" | "bottom" | "left" | "right";

export interface MyTools {
  show: boolean;
  /** Command ids, in the order shown. */
  ids: string[];
  /** Where the bar was dropped: share of the canvas (0..1) from its top-left; null until moved. */
  at: { x: number; y: number } | null;
  vertical: boolean;
}

export interface ScreenLayout {
  /** The template it came from; "custom" once a single setting was changed. */
  template: TemplateId | "custom";
  toolbar: ToolbarPlace;
  /** Features on the right, panels and their rail on the left. */
  mirrored: boolean;
  /** Tools without their names (a vertical toolbar is always so). */
  iconsOnly: boolean;
  /** A 32 px toolbar instead of 40. */
  compact: boolean;
  myTools: MyTools;
  /**
   * Where a document lists its elements: the navigator at the top of the left dock, or the classic strip of
   * tabs along the bottom edge (kept for one release while people move over).
   */
  elementTabs: "navigator" | "strip";
}

export type TemplateId = "standard" | "focus" | "side" | "bottom" | "lefthanded";

export interface LayoutTemplate {
  id: TemplateId;
  name: string;
  description: string;
  layout: Pick<ScreenLayout, "toolbar" | "mirrored" | "iconsOnly" | "compact">;
}

export const TEMPLATES: readonly LayoutTemplate[] = [
  { id: "bottom", name: "Bottom toolbar", description: "Named tools along the bottom edge; features left, panels right.", layout: { toolbar: "bottom", mirrored: false, iconsOnly: false, compact: false } },
  { id: "standard", name: "Top toolbar", description: "Named tools on top; features left, panels right.", layout: { toolbar: "top", mirrored: false, iconsOnly: false, compact: false } },
  { id: "focus", name: "Focus", description: "A slim icon toolbar: the most room for the model.", layout: { toolbar: "top", mirrored: false, iconsOnly: true, compact: true } },
  { id: "side", name: "Side toolbar", description: "Tools in a column on the left, as in desktop CAD apps.", layout: { toolbar: "left", mirrored: false, iconsOnly: true, compact: false } },
  { id: "lefthanded", name: "Left-handed", description: "Mirrored: features right, panels left, tools on the right.", layout: { toolbar: "right", mirrored: true, iconsOnly: true, compact: false } },
];

export const DEFAULT_LAYOUT: ScreenLayout = { template: "bottom", ...TEMPLATES[0].layout, myTools: { show: false, ids: [], at: null, vertical: false }, elementTabs: "navigator" };

const KEY = "graphicad.pref.layout";
const PLACES: readonly ToolbarPlace[] = ["top", "bottom", "left", "right"];

/** A stored layout made safe: unknown or missing fields fall back to the default. */
export function parseLayout(raw: unknown): ScreenLayout {
  if (!raw || typeof raw !== "object") return DEFAULT_LAYOUT;
  const v = raw as Partial<ScreenLayout> & { myTools?: Partial<MyTools> };
  const template = v.template === "custom" || TEMPLATES.some((t) => t.id === v.template) ? (v.template as ScreenLayout["template"]) : DEFAULT_LAYOUT.template;
  const m: Partial<MyTools> = v.myTools ?? {};
  const at = m.at && typeof m.at.x === "number" && typeof m.at.y === "number" ? { x: clamp01(m.at.x), y: clamp01(m.at.y) } : null;
  return {
    template,
    toolbar: PLACES.includes(v.toolbar as ToolbarPlace) ? (v.toolbar as ToolbarPlace) : DEFAULT_LAYOUT.toolbar,
    mirrored: v.mirrored === true,
    iconsOnly: v.iconsOnly === true,
    compact: v.compact === true,
    myTools: {
      show: m.show === true,
      ids: Array.isArray(m.ids) ? [...new Set((m.ids as unknown[]).filter((id): id is string => typeof id === "string" && !!id))].slice(0, 24) : [],
      at,
      vertical: m.vertical === true,
    },
    elementTabs: v.elementTabs === "strip" ? "strip" : "navigator",
  };
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

function read(): ScreenLayout {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? parseLayout(JSON.parse(raw)) : DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

let current: ScreenLayout = typeof localStorage === "undefined" ? DEFAULT_LAYOUT : read();
const listeners = new Set<() => void>();

export const getLayout = (): ScreenLayout => current;

export function subscribeLayout(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function setLayout(next: ScreenLayout | ((l: ScreenLayout) => ScreenLayout)): void {
  current = parseLayout(typeof next === "function" ? next(current) : next);
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* private mode: the layout still applies until the page closes */
  }
  applyLayoutToDocument(current);
  for (const fn of [...listeners]) fn();
}

/** Applies a template's settings; My tools stay as they are. */
export const applyTemplate = (id: TemplateId) => {
  const t = TEMPLATES.find((x) => x.id === id);
  if (t) setLayout((l) => ({ ...l, ...t.layout, template: id }));
};

/** Changes one setting: the layout is now the person's own. */
export const changeLayout = (patch: Partial<Pick<ScreenLayout, "toolbar" | "mirrored" | "iconsOnly" | "compact">>) =>
  setLayout((l) => {
    const next = { ...l, ...patch };
    // A template is still named when the result is exactly it (picking Top again after trying Left).
    const same = TEMPLATES.find((t) => (Object.keys(t.layout) as (keyof LayoutTemplate["layout"])[]).every((k) => t.layout[k] === next[k]));
    return { ...next, template: same?.id ?? "custom" };
  });

/** Not part of a template: switching templates keeps where the elements are listed. */
export const changeElementTabs = (elementTabs: ScreenLayout["elementTabs"]) => setLayout((l) => ({ ...l, elementTabs }));

export const changeMyTools = (patch: Partial<MyTools> | ((m: MyTools) => Partial<MyTools>)) =>
  setLayout((l) => ({ ...l, myTools: { ...l.myTools, ...(typeof patch === "function" ? patch(l.myTools) : patch) } }));

export function useScreenLayout(): ScreenLayout {
  return useSyncExternalStore(subscribeLayout, getLayout, () => DEFAULT_LAYOUT);
}

/** The toolbar runs down a side. */
export const isVertical = (p: ToolbarPlace) => p === "left" || p === "right";

/** data-layout-* on the page root: CSS arranges the shell and the docks from these. */
export function applyLayoutToDocument(l: ScreenLayout, root: HTMLElement | null = typeof document === "undefined" ? null : document.documentElement): void {
  if (!root) return;
  root.dataset.layoutToolbar = l.toolbar;
  root.dataset.layoutDensity = l.compact ? "compact" : "comfortable";
  root.dataset.layoutEtabs = l.elementTabs;
  if (l.mirrored) root.dataset.layoutMirrored = "";
  else delete root.dataset.layoutMirrored;
}

applyLayoutToDocument(current);
// Another tab changed it: follow.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    current = read();
    applyLayoutToDocument(current);
    for (const fn of [...listeners]) fn();
  });
}
