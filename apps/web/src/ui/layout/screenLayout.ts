/**
 * The screen layout a person picks in Preferences → Layout: where the main
 * toolbar sits, its visual style (Intent Bar, Section Ribbon, or Floating Pill),
 * how labels sit beside or under glyphs, which side the panels are on, how
 * dense the bars are, and a "My tools" bar of their own. It only arranges what
 * is already there: every tool, panel and shortcut works the same in every
 * layout.
 *
 * Per browser (localStorage), like the theme. Read by StudioLayout (the
 * toolbar's place and the My tools bar), ResizableDock (which side a panel
 * docks to), StudioToolbar / StudioRibbon (bar vs section ribbon, label style),
 * and the page root (`data-layout-*` attributes so CSS can follow without React).
 */
import { useSyncExternalStore } from "react";

export type ToolbarPlace = "top" | "bottom" | "left" | "right";

/** How the main Part Studio toolbar presents itself. */
export type ToolbarStyle = "bar" | "ribbon" | "pill";

/** Where tool names sit relative to their icons. */
export type LabelStyle = "beside" | "under" | "none";

/** Familiar CAD workspace vocabulary & ordering presets for the Section Ribbon. */
export type RibbonPresetId = "atelier" | "solidcraft" | "fusion" | "surface" | "maker";

/** Named sections in the Part Studio ribbon. */
export type RibbonSectionId = "model" | "sketch" | "surface" | "print3d" | "sheet" | "frame" | "inspect" | "custom";

export const ALL_RIBBON_SECTIONS: readonly RibbonSectionId[] = [
  "model",
  "sketch",
  "surface",
  "print3d",
  "sheet",
  "frame",
  "inspect",
  "custom",
] as const;

export const RIBBON_PRESETS: readonly RibbonPresetId[] = ["atelier", "solidcraft", "fusion", "surface", "maker"] as const;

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
  /** Intent bar, tabbed Section Ribbon, or translucent Floating Pill. */
  toolbarStyle: ToolbarStyle;
  /** Tool label placement: beside the icon, under the icon (classic CAD tile), or hidden. */
  labelStyle: LabelStyle;
  /** Vocabulary and section order when using the Section Ribbon. */
  ribbonPreset: RibbonPresetId;
  /** Currently open ribbon section. */
  activeSection: RibbonSectionId;
  /** Ribbon sections shown in the section pill bar (at least one). */
  visibleSections: RibbonSectionId[];
  myTools: MyTools;
  /**
   * Where a document lists its elements: the navigator at the top of the left dock, or the classic strip of
   * tabs along the bottom edge (kept for one release while people move over).
   */
  elementTabs: "navigator" | "strip";
}

export type TemplateCategory = "workspace" | "classic";

export type TemplateId =
  | "bottom"
  | "standard"
  | "focus"
  | "side"
  | "lefthanded"
  | "atelier"
  | "solidcraft"
  | "fusion"
  | "surface"
  | "maker";

export interface LayoutTemplate {
  id: TemplateId;
  category: TemplateCategory;
  name: string;
  description: string;
  layout: Pick<ScreenLayout, "toolbar" | "mirrored" | "iconsOnly" | "compact" | "toolbarStyle" | "labelStyle"> &
    Partial<Pick<ScreenLayout, "ribbonPreset" | "activeSection">>;
}

export const TEMPLATES: readonly LayoutTemplate[] = [
  // Classic layouts (original 5 preserved first for 100% backwards compatibility; Bottom toolbar remains default).
  {
    id: "bottom",
    category: "classic",
    name: "Bottom toolbar",
    description: "Named tools along the bottom edge; features left, panels right.",
    layout: { toolbar: "bottom", mirrored: false, iconsOnly: false, compact: false, toolbarStyle: "bar", labelStyle: "beside" },
  },
  {
    id: "standard",
    category: "classic",
    name: "Top toolbar",
    description: "Named tools on top; features left, panels right.",
    layout: { toolbar: "top", mirrored: false, iconsOnly: false, compact: false, toolbarStyle: "bar", labelStyle: "beside" },
  },
  {
    id: "focus",
    category: "classic",
    name: "Pure Canvas (Focus)",
    description: "A translucent floating icon pill: the most room for the model.",
    layout: { toolbar: "top", mirrored: false, iconsOnly: true, compact: true, toolbarStyle: "pill", labelStyle: "none" },
  },
  {
    id: "side",
    category: "classic",
    name: "Side toolbar",
    description: "Tools in a column on the left, as in desktop CAD apps.",
    layout: { toolbar: "left", mirrored: false, iconsOnly: true, compact: false, toolbarStyle: "bar", labelStyle: "none" },
  },
  {
    id: "lefthanded",
    category: "classic",
    name: "Left-handed",
    description: "Mirrored: features right, panels left, tools on the right.",
    layout: { toolbar: "right", mirrored: true, iconsOnly: true, compact: false, toolbarStyle: "bar", labelStyle: "none" },
  },
  // CAD Workspaces (Section Ribbon presets).
  {
    id: "atelier",
    category: "workspace",
    name: "Atelier Ribbon",
    description: "Calm frosted section ribbon with labels beside crisp icons and generous space.",
    layout: {
      toolbar: "top",
      mirrored: false,
      iconsOnly: false,
      compact: false,
      toolbarStyle: "ribbon",
      labelStyle: "beside",
      ribbonPreset: "atelier",
      activeSection: "model",
    },
  },
  {
    id: "solidcraft",
    category: "workspace",
    name: "SolidCraft / Inventor",
    description: "Familiar tabbed desktop CAD ribbon with tactile icon-above-label tiles.",
    layout: {
      toolbar: "top",
      mirrored: false,
      iconsOnly: false,
      compact: false,
      toolbarStyle: "ribbon",
      labelStyle: "under",
      ribbonPreset: "solidcraft",
      activeSection: "model",
    },
  },
  {
    id: "fusion",
    category: "workspace",
    name: "Fusion Workspace",
    description: "Compact workspace pill strip: Solid, Surface, Sheet Metal, 3D Print, and Inspect.",
    layout: {
      toolbar: "top",
      mirrored: false,
      iconsOnly: false,
      compact: true,
      toolbarStyle: "ribbon",
      labelStyle: "beside",
      ribbonPreset: "fusion",
      activeSection: "model",
    },
  },
  {
    id: "surface",
    category: "workspace",
    name: "Sculpt & Surface",
    description: "Industrial surfacing workspace opening to Loft, Boundary, Blend, Fair, and Sculpt.",
    layout: {
      toolbar: "top",
      mirrored: false,
      iconsOnly: false,
      compact: false,
      toolbarStyle: "ribbon",
      labelStyle: "under",
      ribbonPreset: "surface",
      activeSection: "surface",
    },
  },
  {
    id: "maker",
    category: "workspace",
    name: "Maker & 3D Print",
    description: "Opens to 3D Print with Snap Fit, Hinges, Vents, Split w/ Pins, and Print Check.",
    layout: {
      toolbar: "top",
      mirrored: false,
      iconsOnly: false,
      compact: false,
      toolbarStyle: "ribbon",
      labelStyle: "under",
      ribbonPreset: "maker",
      activeSection: "print3d",
    },
  },
];

export const DEFAULT_LAYOUT: ScreenLayout = {
  template: "bottom",
  ...TEMPLATES[0].layout,
  ribbonPreset: "atelier",
  activeSection: "model",
  visibleSections: [...ALL_RIBBON_SECTIONS],
  myTools: { show: false, ids: [], at: null, vertical: false },
  elementTabs: "navigator",
};

const KEY = "graphicad.pref.layout";
const PLACES: readonly ToolbarPlace[] = ["top", "bottom", "left", "right"];
const STYLES: readonly ToolbarStyle[] = ["bar", "ribbon", "pill"];
const LABELS: readonly LabelStyle[] = ["beside", "under", "none"];

function parseVisibleSections(raw: unknown): RibbonSectionId[] {
  if (!Array.isArray(raw)) return [...ALL_RIBBON_SECTIONS];
  const valid = new Set(ALL_RIBBON_SECTIONS);
  const picked = [...new Set(raw.filter((s): s is RibbonSectionId => typeof s === "string" && valid.has(s as RibbonSectionId)))];
  return picked.length ? picked : [...ALL_RIBBON_SECTIONS];
}

/** A stored layout made safe: unknown or missing fields fall back to the default. */
export function parseLayout(raw: unknown): ScreenLayout {
  if (!raw || typeof raw !== "object") return DEFAULT_LAYOUT;
  const v = raw as Partial<ScreenLayout> & { myTools?: Partial<MyTools> };
  const template = v.template === "custom" || TEMPLATES.some((t) => t.id === v.template) ? (v.template as ScreenLayout["template"]) : DEFAULT_LAYOUT.template;
  const m: Partial<MyTools> = v.myTools ?? {};
  const at = m.at && typeof m.at.x === "number" && typeof m.at.y === "number" ? { x: clamp01(m.at.x), y: clamp01(m.at.y) } : null;
  const rawLabelValid = LABELS.includes(v.labelStyle as LabelStyle);
  const labelStyle: LabelStyle = rawLabelValid
    ? (v.labelStyle as LabelStyle)
    : v.iconsOnly === true
      ? "none"
      : DEFAULT_LAYOUT.labelStyle;
  const iconsOnly = rawLabelValid ? labelStyle === "none" : v.iconsOnly === true;
  const toolbarStyle: ToolbarStyle = STYLES.includes(v.toolbarStyle as ToolbarStyle) ? (v.toolbarStyle as ToolbarStyle) : DEFAULT_LAYOUT.toolbarStyle;
  const ribbonPreset: RibbonPresetId = RIBBON_PRESETS.includes(v.ribbonPreset as RibbonPresetId) ? (v.ribbonPreset as RibbonPresetId) : DEFAULT_LAYOUT.ribbonPreset;
  const visibleSections = parseVisibleSections(v.visibleSections);
  const rawSection = ALL_RIBBON_SECTIONS.includes(v.activeSection as RibbonSectionId) ? (v.activeSection as RibbonSectionId) : DEFAULT_LAYOUT.activeSection;
  const activeSection = visibleSections.includes(rawSection) ? rawSection : visibleSections[0];
  return {
    template,
    toolbar: PLACES.includes(v.toolbar as ToolbarPlace) ? (v.toolbar as ToolbarPlace) : DEFAULT_LAYOUT.toolbar,
    mirrored: v.mirrored === true,
    iconsOnly,
    compact: v.compact === true,
    toolbarStyle,
    labelStyle,
    ribbonPreset,
    activeSection,
    visibleSections,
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

function matchTemplate(next: ScreenLayout): TemplateId | "custom" {
  const same = TEMPLATES.find((t) => {
    const keys = Object.keys(t.layout) as (keyof LayoutTemplate["layout"])[];
    // Switching section tabs during normal CAD work keeps the chosen template name.
    return keys.every((k) => (k === "activeSection" ? true : t.layout[k] === next[k]));
  });
  return same?.id ?? "custom";
}

function ensureSectionVisible(visible: readonly RibbonSectionId[], section?: RibbonSectionId): RibbonSectionId[] {
  if (!section || visible.includes(section)) return [...visible];
  const next = new Set([...visible, section]);
  return ALL_RIBBON_SECTIONS.filter((s) => next.has(s));
}

/** Applies a template's settings; My tools stay as they are. */
export const applyTemplate = (id: TemplateId) => {
  const t = TEMPLATES.find((x) => x.id === id);
  if (t) {
    setLayout((l) => ({
      ...l,
      ...t.layout,
      visibleSections: ensureSectionVisible(l.visibleSections, t.layout.activeSection),
      template: id,
    }));
  }
};

export type LayoutPatch = Partial<
  Pick<ScreenLayout, "toolbar" | "mirrored" | "iconsOnly" | "compact" | "toolbarStyle" | "labelStyle" | "ribbonPreset">
>;

/** Changes one or more layout settings; matching a template names it again, otherwise "custom". */
export const changeLayout = (patch: LayoutPatch) =>
  setLayout((l) => {
    const normalized: LayoutPatch = { ...patch };
    // Keep iconsOnly and labelStyle synchronized when only one is specified.
    if (normalized.labelStyle !== undefined && normalized.iconsOnly === undefined) {
      normalized.iconsOnly = normalized.labelStyle === "none";
    } else if (normalized.iconsOnly !== undefined && normalized.labelStyle === undefined) {
      if (normalized.iconsOnly) normalized.labelStyle = "none";
      else if (l.labelStyle === "none") normalized.labelStyle = "beside";
    }
    const next: ScreenLayout = { ...l, ...normalized };
    return { ...next, template: matchTemplate(next) };
  });

/** Switches the active ribbon section without turning a workspace template into "custom". */
export const changeActiveSection = (section: RibbonSectionId) =>
  setLayout((l) => {
    if (!ALL_RIBBON_SECTIONS.includes(section)) return l;
    return {
      ...l,
      activeSection: section,
      visibleSections: ensureSectionVisible(l.visibleSections, section),
    };
  });

/** Shows or hides a section in the ribbon pill bar, keeping at least one section visible. */
export const toggleRibbonSection = (section: RibbonSectionId) =>
  setLayout((l) => {
    if (!ALL_RIBBON_SECTIONS.includes(section)) return l;
    const has = l.visibleSections.includes(section);
    if (has) {
      if (l.visibleSections.length <= 1) return l;
      const visibleSections = l.visibleSections.filter((s) => s !== section);
      const activeSection = l.activeSection === section ? visibleSections[0] : l.activeSection;
      return { ...l, visibleSections, activeSection };
    }
    const set = new Set([...l.visibleSections, section]);
    const visibleSections = ALL_RIBBON_SECTIONS.filter((s) => set.has(s));
    return { ...l, visibleSections };
  });

/** Switches toolbar presentation between Intent Bar, Section Ribbon, and Floating Pill. */
export const changeToolbarStyle = (toolbarStyle: ToolbarStyle) =>
  changeLayout(toolbarStyle === "ribbon" && isVertical(current.toolbar) ? { toolbarStyle, toolbar: "top" } : { toolbarStyle });

/** Changes where tool names appear relative to icons (beside, under, or icons only). */
export const changeLabelStyle = (labelStyle: LabelStyle) =>
  changeLayout({ labelStyle, iconsOnly: labelStyle === "none" });

/** Picks the CAD vocabulary & section ordering preset for the Section Ribbon. */
export const changeRibbonPreset = (ribbonPreset: RibbonPresetId) =>
  changeLayout({ ribbonPreset });

/** Not part of a template: switching templates keeps where the elements are listed. */
export const changeElementTabs = (elementTabs: ScreenLayout["elementTabs"]) => setLayout((l) => ({ ...l, elementTabs }));

export const changeMyTools = (patch: Partial<MyTools> | ((m: MyTools) => Partial<MyTools>)) =>
  setLayout((l) => ({ ...l, myTools: { ...l.myTools, ...(typeof patch === "function" ? patch(l.myTools) : patch) } }));

export function useScreenLayout(): ScreenLayout {
  return useSyncExternalStore(subscribeLayout, getLayout, getLayout);
}

/** The toolbar runs down a side. */
export const isVertical = (p: ToolbarPlace) => p === "left" || p === "right";

/** data-layout-* on the page root: CSS arranges the shell and the docks from these. */
export function applyLayoutToDocument(l: ScreenLayout, root: HTMLElement | null = typeof document === "undefined" ? null : document.documentElement): void {
  if (!root) return;
  root.dataset.layoutToolbar = l.toolbar;
  root.dataset.layoutDensity = l.compact ? "compact" : "comfortable";
  root.dataset.layoutEtabs = l.elementTabs;
  root.dataset.layoutStyle = l.toolbarStyle;
  root.dataset.layoutLabels = l.labelStyle;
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
