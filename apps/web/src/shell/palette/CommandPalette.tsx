/**
 * The command palette (plan 4.8 M2 task 5, D-11): the human face of the C4
 * command registry (UX-D). It lists every registered command from every
 * scope, with its glyph, description and shortcut chip (UX-A), plus matching
 * documents and help topics.
 *
 * - Empty: Suggested (when something is selected, UX-C), Recent, then one
 *   section per command group: Tools, Edit, View, Panels, Export, Navigate,
 *   Help, Settings.
 * - Typing ranks labels first ("fil" gives Fillet), then keywords and
 *   descriptions; the section holding the best match comes first and its
 *   first row is selected, so Enter runs the best match.
 * - Enter runs, Shift+Enter opens the help for a tool, Esc or Mod+K closes.
 *
 * Loaded lazily: it is not part of the first screen.
 */
import { catalogPhrase, phrase, t as t_, tn } from "../../i18n";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Command as Cmdk } from "cmdk";
import {
  ArrowRight,
  BookOpen,
  CircleHelp,
  Download,
  Eye,
  FileText,
  GraduationCap,
  MousePointer2,
  PanelRight,
  Pencil,
  PenTool,
  Search,
  Settings2,
  Shapes,
  Sparkles,
  X,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { GUIDES } from "../../learn/content";
import { LESSON_INDEX } from "../../learn/lessons/index";
import { askAssistant } from "../../ai/ask";
import { openHelp } from "../../learn/help";
import { catalog } from "../../partstudio/catalog";
import { type Command, type CommandGroup, detectPlatform, getSuggestions, Icon, IconButton, type IconComponent, Kbd, readPersisted, runSuggestion, useCommandList, usePhone, writePersisted } from "../../ui";
import { featureKindIcon } from "../../ui/icons/cad/core";
import { descriptionOf, needsArguments } from "../commandMeta";
import { focusIsLost, focusMainContent } from "../focus";
import { queryWords, rank } from "./rank";
import { closePalette, paletteDocumentSearch, paletteFeatures, paletteSelection, type PaletteDocument, type PaletteFeature, takeTypeahead, usePaletteState } from "./state";

type SectionId = "ai" | "suggested" | "recent" | "tools" | "edit" | "view" | "panels" | "export" | "navigate" | "features" | "documents" | "help" | "settings";

const SECTION_TITLE: Record<SectionId, string> = {
  ai: "Ask Thrivima AI",
  suggested: "Suggested",
  recent: "Recent",
  tools: "Tools",
  edit: "Edit",
  view: "View",
  panels: "Panels",
  export: "Export",
  navigate: "Navigate",
  features: "Go to feature",
  documents: "Documents",
  help: "Help",
  settings: "Settings",
};

/** Section order with nothing typed. */
const ORDER: SectionId[] = ["suggested", "recent", "tools", "edit", "view", "panels", "export", "navigate", "features", "documents", "help", "settings"];

const GROUP_SECTION: Record<CommandGroup, SectionId> = {
  feature: "tools",
  sketch: "tools",
  edit: "edit",
  view: "view",
  select: "view",
  panel: "panels",
  export: "export",
  navigate: "navigate",
  help: "help",
  settings: "settings",
};

/** A glyph for a command that brings none, so every row has one (UX-A); the icon-coverage page lists them for their owners. */
const GROUP_ICON: Record<CommandGroup, IconComponent> = {
  feature: Shapes,
  sketch: PenTool,
  edit: Pencil,
  view: Eye,
  select: MousePointer2,
  panel: PanelRight,
  export: Download,
  navigate: ArrowRight,
  help: CircleHelp,
  settings: Settings2,
};

interface Entry {
  /** cmdk's value: unique in the list. */
  key: string;
  section: SectionId;
  label: string;
  description?: string;
  keywords?: readonly string[];
  icon: IconComponent;
  shortcut?: string;
  /** Set when the row cannot run now; shown in place of the description. */
  disabledReason?: string;
  /** The Learn topic Shift+Enter opens. */
  help?: string;
  /** Command id, for Recent. */
  commandId?: string;
  /** Added to the match score: recents up, help topics down. */
  boost?: number;
  run: () => void;
}

const RECENT_KEY = "palette.recent";
const RECENT_MAX = 8;
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Commands that never belong in the list: the palette itself, and forms only an agent can fill in (an id to act on). */
const listed = (c: Command) => c.id !== "app.palette" && !needsArguments(c);

function helpTopicFor(c: Command): string | undefined {
  const m = /^feature\.(.+)$/.exec(c.id);
  return m ? `tool:${m[1]}` : undefined;
}

function iconFor(c: Command): IconComponent {
  if (c.icon) return c.icon;
  const m = /^feature\.(.+)$/.exec(c.id);
  const glyph = m ? featureKindIcon(m[1]) : undefined;
  return glyph ?? GROUP_ICON[c.group] ?? ArrowRight;
}

function commandEntry(c: Command, section: SectionId, keyPrefix = ""): Entry {
  const enabled = isEnabledCommand(c);
  return {
    key: `${keyPrefix}${c.id}`,
    section,
    label: c.label,
    description: descriptionOf(c),
    keywords: c.keywords,
    icon: iconFor(c),
    shortcut: c.shortcut,
    disabledReason: enabled ? undefined : (safe(() => c.disabledReason?.()) ?? "Not available right now"),
    help: helpTopicFor(c),
    commandId: c.id,
    run: () => {
      if (isEnabledCommand(c)) c.run();
    },
  };
}

function safe<T>(f: () => T): T | undefined {
  try {
    return f();
  } catch {
    return undefined;
  }
}

/** Another stream's `enabled` that throws counts as off, rather than breaking the palette. */
const isEnabledCommand = (c: Command) => safe(() => (c.enabled ? c.enabled() : true)) ?? false;

/**
 * What to suggest for a selection until the tabs' own `suggest` predicates
 * land (UX-C): the standard C4 feature ids that usually come next, offered
 * only when the open tab registers them and they can run.
 */
const FALLBACK_SUGGESTIONS: [RegExp, string[]][] = [
  [/^edge:/, ["feature.fillet", "feature.chamfer"]],
  [/^(region|sline|spoint):/, ["feature.extrude", "feature.revolve"]],
  [/^face:/, ["feature.sketch", "feature.extrude", "feature.hole", "feature.shell"]],
  [/^body:/, ["feature.mirror", "feature.linear_pattern", "feature.transform"]],
  [/^(plane):/, ["feature.sketch"]],
];

/** C1 ref prefixes as the kinds commands' `when` and `suggest` read (UX-C CommandContext). */
const REF_KIND: Record<string, string> = {
  face: "face",
  edge: "edge",
  vertex: "vertex",
  body: "body",
  plane: "plane",
  region: "sketch-region",
  spoint: "sketch-point",
  sline: "sketch-curve",
};

/** What is selected, in the shape S0's CommandContext gives `when` and `suggest`. */
function selectionContext(refs: readonly string[]) {
  return { selection: refs.map((ref) => ({ kind: REF_KIND[ref.slice(0, ref.indexOf(":"))] ?? "unknown", ref })) };
}

/**
 * The Suggested section (UX-C): the commands that score themselves highest
 * for the selection (C4 `suggest`, S0's getSuggestions over every scope), in
 * their own wording and with their arguments. Until the tabs' commands carry
 * `suggest`, the standard feature ids that usually come next stand in.
 */
function suggestions(commands: readonly Command[], selection: readonly string[]): Entry[] {
  if (!selection.length) return [];
  const ctx = selectionContext(selection);
  const ranked = safe(() => getSuggestions("sketch", ctx, 3)) ?? [];
  if (ranked.length) {
    return ranked.map((r) => ({
      ...commandEntry(r.command, "suggested", "suggested:"),
      label: r.label,
      description: r.reason ?? descriptionOf(r.command),
      run: () => void runSuggestion(r),
    }));
  }
  const byId = new Map(commands.map((c) => [c.id, c]));
  const out: Command[] = [];
  for (const [re, ids] of FALLBACK_SUGGESTIONS) {
    if (!selection.some((r) => re.test(r))) continue;
    for (const id of ids) {
      const c = byId.get(id);
      if (c && isEnabledCommand(c) && !out.includes(c)) out.push(c);
    }
  }
  return out.slice(0, 3).map((c) => commandEntry(c, "suggested", "suggested:"));
}

/** Help topics from Learn: one per tool page, guide and lesson. */
function helpEntries(): Entry[] {
  const tools = safe(() => catalog()) ?? [];
  return [
    ...tools.map(
      (t): Entry => ({
        key: `help:tool:${t.kind}`,
        section: "help",
        label: t_("palette.toolHelp", { name: catalogPhrase(t.label) }),
        description: catalogPhrase(t.summary),
        keywords: [t.label, t.category, "help", "how"],
        icon: featureKindIcon(t.kind) ?? CircleHelp,
        help: `tool:${t.kind}`,
        boost: -25,
        run: () => openHelp(`tool:${t.kind}`),
      }),
    ),
    ...GUIDES.map(
      (g): Entry => ({
        key: `help:guide:${g.id}`,
        section: "help",
        label: phrase(g.title),
        description: t_("palette.guideSub", { minutes: g.minutes }),
        keywords: ["guide", "help", g.title],
        icon: BookOpen,
        help: `guide:${g.id}`,
        boost: -25,
        run: () => openHelp(`guide:${g.id}`),
      }),
    ),
    ...LESSON_INDEX.map(
      (l): Entry => ({
        key: `help:lesson:${l.id}`,
        section: "help",
        label: phrase(l.title),
        description: t_("palette.lessonSub", { minutes: l.minutes }),
        keywords: ["lesson", "tutorial", "learn", l.title],
        icon: GraduationCap,
        help: `lesson:${l.id}`,
        boost: -25,
        run: () => openHelp(`lesson:${l.id}`),
      }),
    ),
  ];
}

function documentEntry(d: PaletteDocument): Entry {
  return { key: `doc:${d.id}`, section: "documents", label: d.name, description: d.detail, keywords: ["document", "open"], icon: FileText, boost: -10, run: d.open };
}

/** A feature of the open Component: choosing it selects its row in the feature list (IA.md 3.6). */
function featureEntry(f: PaletteFeature): Entry {
  return { key: `goto:${f.id}`, section: "features", label: f.name, description: f.detail, keywords: ["go to", "feature", "jump"], icon: featureKindIcon(f.kind, f.operation) ?? ArrowRight, boost: -5, run: f.go };
}

/** Documents matching `q`, from the page's search (local storage or the server), at most 8. */
function useDocumentResults(q: string): PaletteDocument[] {
  const [docs, setDocs] = useState<PaletteDocument[]>([]);
  useEffect(() => {
    const search = paletteDocumentSearch();
    if (!search || !q.trim()) {
      setDocs([]);
      return;
    }
    let current = true;
    const t = setTimeout(() => {
      Promise.resolve(search(q.trim()))
        .then((d) => current && setDocs(d.slice(0, 8)))
        .catch(() => current && setDocs([]));
    }, 120);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [q]);
  return docs;
}

export default function CommandPalette() {
  const state = usePaletteState();
  return state.open ? <Palette key={state.seq} initialQuery={state.query} /> : null;
}

function Palette({ initialQuery }: { initialQuery: string }) {
  const phone = usePhone();
  const [q, setQ] = useState(initialQuery);
  const commands = useCommandList(listed);
  const [recent, setRecent] = useState<string[]>(() => readPersisted(RECENT_KEY, [] as string[], isStringArray));
  // What was selected when the palette opened: Suggested reflects that moment.
  const [selection] = useState(paletteSelection);
  const help = useMemo(helpEntries, []);
  const docs = useDocumentResults(q);
  // As the list stood when the palette opened.
  const [goTo] = useState(() => paletteFeatures().map(featureEntry));
  const typed = queryWords(q).length > 0;

  const sections = useMemo(() => {
    const base = commands.map((c) => commandEntry(c, GROUP_SECTION[c.group] ?? "navigate"));
    if (!typed) {
      // Browsing lists what can run now; a search also finds the rest, dimmed, with why they can't.
      const byId = new Map(commands.map((c) => [c.id, c]));
      const suggested = suggestions(commands, selection);
      const recents = recent
        .map((id) => byId.get(id))
        .filter((c): c is Command => !!c)
        .slice(0, 5)
        .map((c) => commandEntry(c, "recent", "recent:"));
      const all = [...suggested, ...recents, ...base.filter((e) => !e.disabledReason), ...goTo];
      return ORDER.map((id) => ({ id, entries: all.filter((e) => e.section === id) })).filter((s) => s.entries.length);
    }
    const recency = new Map(recent.map((id, i) => [id, 8 - i]));
    const pool = [...base, ...goTo, ...docs.map(documentEntry), ...help];
    // A tool with a keyboard shortcut is an everyday one: on an otherwise even match it goes first ("fil": Fillet before Fill).
    const ranked = rank(pool, q, (e) => e, (e) => (e.boost ?? 0) + (e.commandId ? (recency.get(e.commandId) ?? 0) : 0) - (e.disabledReason ? 15 : 0) + (e.shortcut ? 1 : 0));
    const groups = new Map<SectionId, Entry[]>();
    for (const { item } of ranked) {
      const list = groups.get(item.section) ?? [];
      list.push(item);
      groups.set(item.section, list);
    }
    // Sections in the order of their best match, so the first row is the best one.
    const out = [...groups.entries()].map(([id, entries]) => ({ id, entries }));
    const assistantCmd = commands.find((c) => c.id === "panel.assistant");
    const trimmed = q.trim();
    if (assistantCmd && isEnabledCommand(assistantCmd) && trimmed.length >= 2) {
      const explicitAi = /^(?:\?|ai\s+|ask\s+)/i.test(trimmed);
      const prompt = explicitAi ? trimmed.replace(/^(?:\?|ai\s+|ask\s+)/i, "").trim() : trimmed;
      if (prompt) {
        const aiEntry: Entry = {
          key: `ai:${prompt}`,
          section: "ai",
          label: `Ask AI: “${prompt}”`,
          description: selection.length > 0
            ? `Send to Assistant with ${selection.length === 1 ? "selected item" : `${selection.length} selected items`}`
            : "Send to Assistant to build, edit, or inspect the model",
          icon: Sparkles,
          run: () => {
            if (!isEnabledCommand(assistantCmd)) return;
            assistantCmd.run();
            askAssistant({ prompt, send: true });
          },
        };
        if (explicitAi || out.length === 0) out.unshift({ id: "ai", entries: [aiEntry] });
        else if (queryWords(prompt).length >= 2) out.push({ id: "ai", entries: [aiEntry] });
      }
    }
    return out;
  }, [commands, typed, q, recent, selection, docs, help, goTo]);

  const first = sections[0]?.entries[0]?.key ?? "";
  const [value, setValue] = useState(first);
  // A new query selects its best match.
  const lastFirst = useRef(first);
  useEffect(() => {
    if (lastFirst.current === first) return;
    lastFirst.current = first;
    setValue(first);
  }, [first]);

  const entries = useMemo(() => new Map(sections.flatMap((s) => s.entries.map((e) => [e.key, e] as const))), [sections]);

  const choose = (e: Entry) => {
    if (e.disabledReason) return;
    if (e.commandId) {
      const next = [e.commandId, ...recent.filter((id) => id !== e.commandId)].slice(0, RECENT_MAX);
      setRecent(next);
      writePersisted(RECENT_KEY, next);
    }
    closePalette();
    // After the palette has closed and handed focus back: the command may move focus itself (a dialog, a field).
    setTimeout(() => {
      e.run();
      requestAnimationFrame(() => requestAnimationFrame(() => focusIsLost() && focusMainContent()));
    }, 0);
  };

  const onKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    const mod = detectPlatform() === "mac" ? ev.metaKey : ev.ctrlKey;
    if (mod && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      closePalette();
    } else if (ev.key === "Enter" && ev.shiftKey && !ev.nativeEvent.isComposing) {
      const e = entries.get(value);
      ev.preventDefault();
      if (e?.help) {
        closePalette();
        const topic = e.help;
        setTimeout(() => openHelp(topic), 0);
      }
    }
    // Keys typed here belong to the palette, not to the page's shortcuts (the C4 dispatcher on window).
    ev.stopPropagation();
  };

  const selected = entries.get(value);
  return (
    <DialogPrimitive.Root open onOpenChange={(o) => !o && closePalette()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="sh-palette-overlay" />
        <DialogPrimitive.Content className="sh-palette" aria-describedby={undefined} onKeyDown={onKeyDown}>
          <DialogPrimitive.Title className="ui-sr-only">{phrase("Command palette")}</DialogPrimitive.Title>
          <Cmdk label="Command palette" shouldFilter={false} value={value} onValueChange={setValue} loop vimBindings={false} className="sh-palette-cmdk">
            <div className="sh-palette-search">
              <Search size={16} className="sh-palette-search-icon" aria-hidden="true" />
              <Cmdk.Input
                autoFocus
                value={q}
                onValueChange={setQ}
                onFocus={() => {
                  const early = takeTypeahead();
                  if (early) setQ((v) => v + early);
                }}
                placeholder={phrase("Type a command or ask AI…")}
                className="sh-palette-input"
                aria-describedby="sh-palette-hint"
              />
              {phone && <IconButton label="Close" icon={X} onClick={closePalette} />}
            </div>
            <Cmdk.List className="sh-palette-list" label="Commands">
              {sections.length === 0 && (
                <div className="sh-palette-empty" role="status">
                  <p className="sh-palette-empty-title">Nothing matches “{q.trim()}”</p>
                  <p className="sh-palette-empty-hint">{phrase("Try a tool (“fillet”), a panel (“history”), a document's name or a topic (“sketch”).")}</p>
                </div>
              )}
              {sections.map((s) => (
                <Cmdk.Group key={s.id} heading={s.id === "suggested" ? <SuggestedHeading count={selection.length} /> : phrase(SECTION_TITLE[s.id])} className="sh-palette-group">
                  {s.entries.map((e) => (
                    <Row key={e.key} entry={e} onChoose={choose} />
                  ))}
                </Cmdk.Group>
              ))}
            </Cmdk.List>
            <div className="sh-palette-footer" id="sh-palette-hint">
              <span>
                <Kbd shortcut="Enter" /> {phrase("Run")}
              </span>
              {selected?.help && (
                <span>
                  <Kbd shortcut="Shift+Enter" /> {phrase("Help")}
                </span>
              )}
              <span>
                <Kbd shortcut="Escape" /> {phrase("Close")}
              </span>
            </div>
          </Cmdk>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function SuggestedHeading({ count }: { count: number }) {
  return (
    <span className="sh-palette-suggested">
      <Sparkles size={12} aria-hidden="true" />
      {phrase("Suggested for")} {count === 1 ? phrase("the selection") : tn("palette.selectedItems", count)}
    </span>
  );
}

function Row({ entry: e, onChoose }: { entry: Entry; onChoose: (e: Entry) => void }) {
  const detail = e.disabledReason ?? e.description;
  return (
    <Cmdk.Item value={e.key} disabled={!!e.disabledReason} onSelect={() => onChoose(e)} className="sh-palette-item" data-section={e.section}>
      <Icon icon={e.icon} size={16} className="sh-palette-item-icon" />
      <span className="sh-palette-item-text">
        <span className="sh-palette-item-label">{e.label}</span>
        {detail && <span className="sh-palette-item-desc">{detail}</span>}
      </span>
      {e.shortcut && <Kbd shortcut={e.shortcut} className="sh-palette-item-kbd" />}
    </Cmdk.Item>
  );
}
