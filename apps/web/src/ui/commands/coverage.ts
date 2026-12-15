/**
 * Icon coverage (UX-A, UX-D): remembers every command registered while the
 * page is open, so the gallery's "Icon coverage" page can list the whole
 * app's commands after a walk through its areas, flagging any without an
 * icon or a description and any glyph two different commands share.
 *
 * Dev builds only: UiProvider installs it behind `import.meta.env.DEV`, so it
 * never reaches production. The gallery is a hash route of the same page, so
 * what was recorded in a document is still here when the gallery opens; a
 * summary (no icon components) also survives reloads in sessionStorage.
 */
import { cadGlyphName } from "../icons/createCadIcon";
import type { IconComponent } from "../icons/types";
import { iconName, normalizeParams } from "./catalog";
import { registry as appRegistry, type CommandRegistry } from "./registry";
import type { CommandGroup, Scope } from "./types";

export interface SeenCommand {
  /** `${scope}:${id}`: one id may be registered in several scopes with different labels (Undo in a sketch). */
  key: string;
  id: string;
  label: string;
  group: CommandGroup;
  scope: Scope;
  /** The component, while this page has it; recorded entries restored from storage only have `iconName`. */
  icon?: IconComponent;
  iconName?: string;
  /** The CAD glyph's name when the icon is one (a tool's meaning), not a generic Lucide icon. */
  cadGlyph?: string;
  description?: string;
  shortcut?: string;
  /** How many arguments `params` describes; null when it has no `params`. */
  params: number | null;
  /** Where it was first seen: the window title without the app name ("Bracket – Component 1"), else the route. */
  where: string;
  /** The hash route it was first seen on. */
  route: string;
  /** Whether it is registered right now. */
  live: boolean;
}

const STORAGE_KEY = "graphicad.dev.commandCoverage";
const seen = new Map<string, SeenCommand>();
const listeners = new Set<() => void>();
let version = 0;
let installed: (() => void) | null = null;

const route = () => (typeof location === "undefined" ? "" : location.hash.split("?")[0]);

/** The page's own name for where the user is: the window title without the app name, else the route. */
function where(): string {
  const title = typeof document === "undefined" ? "" : document.title.replace(/\s*[–-]?\s*Thrivima\s*$/, "").trim();
  return title || route() || "Start page";
}

/**
 * Pages name the window after their commands register (the title follows the
 * document load), so entries first seen under a bare route get the title a
 * moment later, while the route is still the same.
 */
let nameTimer: ReturnType<typeof setTimeout> | null = null;
function nameLater() {
  if (nameTimer) clearTimeout(nameTimer);
  const at = route();
  nameTimer = setTimeout(() => {
    nameTimer = null;
    if (route() !== at) return;
    const name = where();
    let changed = false;
    for (const [key, e] of seen) {
      if (e.route === at && e.where !== name && (e.where === at || e.where === "Start page")) {
        seen.set(key, { ...e, where: name });
        changed = true;
      }
    }
    if (changed) {
      version++;
      for (const l of [...listeners]) l();
      save();
    }
  }, 1500);
}

function restore() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    for (const e of JSON.parse(raw) as Omit<SeenCommand, "icon" | "live">[]) if (!seen.has(e.key)) seen.set(e.key, { ...e, live: false });
  } catch {
    // Storage blocked or a stale shape: start empty.
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...seen.values()].map(({ icon: _icon, live: _live, ...rest }) => rest)));
    } catch {
      // Private mode or quota: the in-memory record still works.
    }
  }, 500);
}

/** Records what `reg` holds now; returns whether anything changed. */
export function recordCommands(reg: CommandRegistry = appRegistry): boolean {
  let changed = false;
  const liveKeys = new Set<string>();
  for (const { command: c, scope } of reg.all()) {
    const key = `${scope}:${c.id}`;
    liveKeys.add(key);
    const prev = seen.get(key);
    const params = normalizeParams(c.params);
    const next: SeenCommand = {
      key,
      id: c.id,
      label: c.label,
      group: c.group,
      scope,
      icon: c.icon ?? prev?.icon,
      iconName: iconName(c.icon) ?? prev?.iconName,
      cadGlyph: cadGlyphName(c.icon) ?? prev?.cadGlyph,
      description: c.description ?? prev?.description,
      shortcut: c.shortcut ?? prev?.shortcut,
      params: params ? Object.keys(params.properties).length : (prev?.params ?? null),
      where: prev?.where ?? where(),
      route: prev?.route ?? route(),
      live: true,
    };
    if (!prev || prev.label !== next.label || prev.icon !== next.icon || prev.description !== next.description || !prev.live || prev.params !== next.params) {
      seen.set(key, next);
      changed = true;
    }
  }
  for (const [key, e] of seen) {
    if (e.live && !liveKeys.has(key)) {
      seen.set(key, { ...e, live: false });
      changed = true;
    }
  }
  if (changed) {
    version++;
    for (const l of [...listeners]) l();
    save();
    nameLater();
  }
  return changed;
}

/** Starts recording; returns a function that stops it. Safe to call twice. */
export function installCoverageRecorder(reg: CommandRegistry = appRegistry): () => void {
  if (installed) return installed;
  restore();
  recordCommands(reg);
  const off = reg.subscribe(() => recordCommands(reg));
  installed = () => {
    off();
    installed = null;
  };
  return installed;
}

/** Everything recorded so far, live commands first, then by label. */
export function seenCommands(): SeenCommand[] {
  return [...seen.values()].sort((a, b) => Number(b.live) - Number(a.live) || a.label.localeCompare(b.label) || a.scope.localeCompare(b.scope));
}

export function clearSeenCommands(reg: CommandRegistry = appRegistry): void {
  seen.clear();
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored.
  }
  recordCommands(reg);
  version++;
  for (const l of [...listeners]) l();
}

export const coverageStore = {
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
  getVersion: () => version,
};

export interface CoverageIssue {
  kind: "no-icon" | "no-description" | "shared-glyph";
  /** For a shared glyph: the other commands (by label) drawn with it. */
  with?: string[];
}

/**
 * What the page flags (UX-A): no icon; no description (agents and the
 * palette read it, UX-D); a CAD glyph that commands with different labels
 * share ("one meaning per glyph"). Generic Lucide icons (Trash2 for every
 * Delete) may repeat, and one command registered in several scopes under one
 * label is not a clash. A shared glyph is for the designer to judge: "Sketch
 * on Top" and "Sketch on face" are one tool.
 */
export function coverageIssues(list: readonly SeenCommand[]): Map<string, CoverageIssue[]> {
  const byGlyph = new Map<unknown, Set<string>>();
  for (const e of list) {
    const glyph = e.cadGlyph;
    if (!glyph) continue;
    const labels = byGlyph.get(glyph) ?? new Set<string>();
    labels.add(e.label);
    byGlyph.set(glyph, labels);
  }
  const out = new Map<string, CoverageIssue[]>();
  for (const e of list) {
    const issues: CoverageIssue[] = [];
    if (!e.icon && !e.iconName) issues.push({ kind: "no-icon" });
    if (!e.description) issues.push({ kind: "no-description" });
    const others = e.cadGlyph ? [...(byGlyph.get(e.cadGlyph) ?? [])].filter((l) => l !== e.label) : [];
    if (others.length) issues.push({ kind: "shared-glyph", with: others });
    out.set(e.key, issues);
  }
  return out;
}
