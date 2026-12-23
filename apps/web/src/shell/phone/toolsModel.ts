/**
 * What the phone's Tools sheet lists (docs/design/mobile-chat.md §3.3), as
 * data so "no tool is lost" is a test. A Component follows the curated strip
 * (partstudio/strip.ts): the seven named tools, one section per cluster with
 * its headings and lists, then Check, then More tools: every other `feature`
 * command it registers, which the desktop's Find tool reaches. Other elements
 * list their own `feature` commands. Then this element's panels, the
 * document's and, on a phone, what can be added to it.
 */
import { matchTools, STRIP_CHECK, STRIP_CLUSTERS, STRIP_PRIMARY, stripCommands, type StripEntry } from "../../partstudio/strip";
import type { IconComponent } from "../../ui/icons/types";

/** A registered command as the sheet needs it, with why it can't run now. */
export interface ToolCommand {
  id: string;
  label: string;
  group: string;
  /** The registry scope that defines it ("tab", "document", …). */
  scope: string;
  icon?: IconComponent;
  keywords?: string[];
  description?: string;
  reason: string | null;
}

export interface ToolPanel {
  id: string;
  label: string;
  icon: IconComponent;
  group: "tab" | "document";
  description?: string;
}

export interface ToolItem {
  key: string;
  label: string;
  icon?: IconComponent;
  keywords?: string[];
  description?: string;
  /** Why it can't run now: a tap says so instead. */
  reason?: string | null;
  /** Runs this command, or opens this dock panel. */
  command?: string;
  panel?: string;
  /** A caption across the grid (a cluster's "Solid", "Form"…). */
  heading?: boolean;
  /** An expandable row: Sheet metal, Surface, Code. */
  items?: ToolItem[];
}

export interface ToolSection {
  id: string;
  title: string;
  items: ToolItem[];
  /** One line instead of items: why a view-only document has no tools. */
  note?: string;
}

export interface ToolsInput {
  /** The open element's kind (TabKind type). */
  kind: string | undefined;
  commands: readonly ToolCommand[];
  panels: readonly ToolPanel[];
  readOnly?: string;
  /** Feature kinds to leave out: those the kernel does not build. */
  hidden?: (kind: string) => boolean;
  /** A phone, not a tablet: its header has a switcher only with several elements, so what can be added stands here. */
  phone?: boolean;
}

// A caption with nothing under it before the next one is dropped (a cluster whose tools this tab lacks).
const trim = (items: ToolItem[]) => items.filter((it, i) => !it.heading || (items[i + 1] && !items[i + 1].heading));

export function toolSections({ kind, commands, panels, readOnly, hidden = () => false, phone }: ToolsInput): ToolSection[] {
  const byId = new Map(commands.map((c) => [c.id, c]));
  const cmd = (id: string, label?: string): ToolItem[] => {
    const c = byId.get(id);
    if (!c || (id.startsWith("feature.") && hidden(id.slice(8)))) return [];
    return [{ key: id, label: label ?? c.label, icon: c.icon, keywords: c.keywords, description: c.description, reason: c.reason, command: id }];
  };
  const panel = (p: ToolPanel): ToolItem => ({ key: `panel:${p.id}`, label: p.label, icon: p.icon, description: p.description, panel: p.id });
  const entries = (list: readonly StripEntry[]): ToolItem[] =>
    list.flatMap((e): ToolItem[] => {
      if (typeof e === "string") return cmd(`feature.${e}`);
      if ("command" in e) return cmd(e.command, e.label);
      if ("heading" in e) return [{ key: `h:${e.heading}`, label: e.heading, heading: true }];
      const items = entries(e.entries);
      return items.length ? [{ key: e.submenu, label: e.label, icon: items[0].icon, items }] : [];
    });
  const out: ToolSection[] = [];
  const add = (id: string, title: string, items: ToolItem[], note?: string) => {
    const kept = trim(items);
    if (kept.length || note) out.push({ id, title, items: kept, note });
  };
  const studio = kind === "part_studio";
  const tabTools = commands.filter((c) => c.group === "feature" && c.scope === "tab");
  if (readOnly) add("tools", "Tools", [], readOnly);
  else if (studio) {
    const named = new Set(STRIP_PRIMARY.map((k) => `feature.${k}`));
    add("primary", "Most used", STRIP_PRIMARY.flatMap((k) => cmd(`feature.${k}`)));
    // A cluster's named tools are in the row above; its section holds the rest of that intent.
    for (const c of STRIP_CLUSTERS) add(c.id, c.label, [...c.primary.flatMap((p) => (p.family ?? []).filter((id) => !named.has(id)).flatMap((id) => cmd(id))), ...entries(c.more)]);
  } else add("tools", "Tools", tabTools.flatMap((c) => cmd(c.id)));
  // Measuring and the studies only read the model, so a viewer keeps them.
  const checked = new Set<string>();
  if (studio)
    add("check", "Check", STRIP_CHECK.flatMap((id): ToolItem[] => {
      if (!id.startsWith("panel:")) return cmd(id);
      const p = panels.find((x) => x.id === id.slice(6));
      if (p) checked.add(p.id);
      return p ? [panel(p)] : [];
    }));
  if (studio && !readOnly) {
    const curated = new Set<string>([...stripCommands(), ...STRIP_CHECK]);
    add("more", "More tools", tabTools.filter((c) => !curated.has(c.id)).flatMap((c) => cmd(c.id)));
  }
  add("panels", "Panels", panels.filter((p) => p.group === "tab" && p.id !== "assistant" && !checked.has(p.id)).map(panel));
  add("document", phone ? "This design" : "Document", [
    ...panels.filter((p) => p.group === "document").map(panel),
    ...commands.filter((c) => c.group === "feature" && c.scope === "document" && !c.reason).flatMap((c) => cmd(c.id)),
  ]);
  if (phone && !readOnly) add("add", "Add to this design", commands.filter((c) => c.id.startsWith("tab.new.")).flatMap((c) => cmd(c.id, c.keywords?.at(-1)))); // Its last keyword is the kind alone: "Drawing", under a heading that says the rest.
  return out;
}

/** The filter box: every item of every section, lists opened, once each, ranked as Find tool ranks them. */
export function findTools(sections: readonly ToolSection[], q: string): ToolItem[] {
  const seen = new Set<string>();
  const flat: ToolItem[] = [];
  const walk = (items: readonly ToolItem[]) => {
    for (const it of items) {
      if (it.items) walk(it.items);
      else if (!it.heading && !seen.has(it.key)) {
        seen.add(it.key);
        flat.push(it);
      }
    }
  };
  for (const s of sections) walk(s.items);
  return matchTools(flat, q);
}
