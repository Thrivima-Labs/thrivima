/**
 * The document page, the same in local and server mode (plan W1; SH-1, SH-3,
 * SH-15, AX-2, AX-18): a 44 px header, the open tab's content, the right
 * dock with its rail (C5), and the document's elements: the Document
 * navigator at the top of each studio's left dock and the switcher after the
 * document's name (Alt+0), or the classic strip along the bottom when the
 * layout preference asks for it (docs/design/IA.md section 4).
 *
 * The page supplies the session, the open tab's content and what only its
 * mode has (branch, people, Share, today's exports); the shell owns layout,
 * the header, the tabs and their edits, and the document's commands (C4):
 * rename, new, open, duplicate and delete tabs, and the document-level Undo.
 * Nothing in it scrolls sideways: the root clips and every region may shrink.
 */
import { phrase, phraseWith, t as tr } from "../i18n";
import { ArrowLeft, ArrowRight, ChevronDown, CopyPlus, FileCog, FileUp, Library, ListFilter, LogIn, Pencil, Redo2, Search, Trash2, Undo2 } from "lucide-react";
import { Children, isValidElement, type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../api/http";
import type { DocSession } from "../doc/session";
import { orderedTabs } from "../doc/types";
import { isLibraryTab } from "./tabGroups";
import { isImportedTab, navGroups } from "./navGroups";
import { searchEntries } from "./navSearch";
import { DocumentNavigator, type NavSearchState } from "./DocumentNavigator";
import { useScreenLayout } from "../ui/layout/screenLayout";
import { IMPORT_LOCAL_REASON, requestImport } from "../import/bus";
import { ImportHost } from "../import/ImportHost";
import { requestLibrary } from "../library/bus";
import { LibraryHost } from "../library/LibraryHost";
import { ManufactureHost } from "../tabs/manufacture/ManufactureHost";
import { GenerativeHost } from "../tabs/generative/GenerativeHost";
import { AssemblyTab } from "../tabs/AssemblyTab";
import { local } from "../kernel/local";
import { Button, dismissToast, DockHost, DockProvider, DockRail, effectiveShortcut, Icon, IconButton, InlineEdit, type MenuItem, StudioNavContext, toast, Tooltip, useCommands, useCompact, useDock, useKeymap, usePhone, useSimpleView } from "../ui";
import { NumericKeypadHost } from "../ui/components/NumericKeypad";
import { ResponsiveTablesHost } from "../ui/components/ResponsiveTables";
import { elementKindIcon } from "../ui/icons/cad/core";
import { AccountMenu, type AccountUser } from "./AccountMenu";
import { AppHeader, Brand, ConnChip, type ConnStatus, HeaderSearch, HelpMenu, SimplePlace, UndoRedo } from "./AppHeader";
import { endGuest, useGuestSession } from "./guest";
import { sayDeleted } from "./home/deletedToast";
import { localDocName, markLocalDoc } from "./local/localDocs";
import { VerdictBand } from "./VerdictBand";
import { useVerdictBand } from "./verdictBandState";
import { useUnsavedWork } from "./unsavedWork";
import type { ShellCommand } from "./commandMeta";
import { DockRailMenus } from "./DockRailMenus";
import { AddTabMenu, type AddTabOption, ElementFinder, ElementTabs } from "./ElementTabs";
import { elementFacts, elementReport, elementStates, useElementReports } from "./elementState";
import { busyTabIds, documentLeft, documentOpened, onOpenRunTab, stopRunsOf, subscribeRuns } from "../ai/agent/runs";
import { setActiveBranch } from "../ai/agent/previewStore";
import { ExportMenu } from "./ExportMenu";
import { focusMainContent, focusMainContentSoon } from "./focus";
import { HelpDock } from "./HelpDock";
import { DocVariablesDock } from "../docvars/DocVariablesDock";
import { RelationsHost } from "../relations/RelationsHost";
import { openPalette, setPaletteSelection } from "./palette/state";
import type { AppPrefs } from "./prefs";
import { duplicateTab, moveOrderKey, neighbourTab, newTab, type TabKindType } from "./tabs";
import { useThumbnailCapture, type ThumbnailUploadTarget } from "./thumbnails";
import { documentUndoLabel, hasUndone } from "./undoLabel";
import { registerActiveDocTitle } from "./docTitle";
import { stopNameTypeahead, takeNameTypeahead } from "./nameTypeahead";
import { askTarget } from "./phone/chatModel";
import { PhoneChatBar } from "./phone/PhoneChatBar";
import { RenameDialog } from "./phone/RenameDialog";

export interface DocumentShellProps {
  mode: "local" | "server";
  session: DocSession;
  /** The document's name; `onRename` saves a new one, and without it the name is read-only. */
  name: string;
  onRename?: (name: string) => void;
  renameReadOnlyReason?: string;
  /** Server mode: whether this person may delete the document. Without it, whoever may rename it is offered to, and the server decides. */
  canDelete?: boolean;
  /** Opens the name for editing once: a document that was just made (D-14). */
  editNameOnOpen?: boolean;
  /** Server mode: the project, shown before the name. */
  projectName?: string;
  /** The open tab; the shell falls back to the first. */
  activeTabId: string | null;
  /** The route of a tab, for `go`. */
  tabPath: (tabId: string) => string;
  go: (path: string) => void;
  prefs: AppPrefs;
  user: AccountUser | null;
  /** Server mode: whose edits the document-level Undo reverts (the server keeps one stack per user). */
  userId?: string;
  onTeam?: () => void;
  onSignOut?: () => void;
  /** Why tabs cannot be added, renamed, moved or deleted (view-only access). */
  readOnlyReason?: string;
  /** Today's export actions for the open tab, shown while it registers no `export` commands (C6). */
  exportFallback: () => MenuItem[];
  /** After the name: the branch chip and access level. On phones they move under More. */
  headerStart?: ReactNode;
  /** The access level in words ("View only", "Can comment") for the phone's switcher caption; without it, a read-only document says "View only". */
  accessLabel?: string;
  /** Before Export: people, notifications and Share. */
  headerEnd?: ReactNode;
  /** Dock panel registrations such as <CollabPanels/>; rendered inside the dock's provider. */
  panels?: ReactNode;
  /** Commands only this page knows (lessons, Share), registered in the document scope. */
  commands?: ShellCommand[];
  /** Where thumbnails of this document are kept ("local:<id>" or the server id); none when absent. */
  thumbnailKey?: string;
  /** Optional server upload target for persisting captured thumbnails across browsers/devices. */
  thumbnailUpload?: ThumbnailUploadTarget;
  /** Server mode: where imported files are uploaded. Without it, import commands explain they need a server. */
  importServer?: { docId: string; branch: string };
  /** The open tab's content. */
  children: ReactNode;
}

const KINDS: { kind: TabKindType; label: string; description: string; server?: boolean }[] = [
  { kind: "part_studio", label: "Component", description: "Model parts with sketches and features" },
  { kind: "assembly", label: "Assembly", description: "Position parts and connect them with mates", server: true },
  { kind: "drawing", label: "Drawing", description: "Sheets with views, dimensions and notes" },
  { kind: "bom", label: "Bill of materials", description: "Parts list with quantities and materials", server: true },
  { kind: "scad", label: "OpenSCAD file", description: "A parametric model written as code" },
  { kind: "cam", label: "Manufacture", description: "CNC toolpaths, simulation and G-code for a part" },
  { kind: "sim", label: "Simulation", description: "Interactive MuJoCo physics, contacts and actuators" },
  { kind: "canvas", label: "Canvas", description: "Free-space sketching, notes, images & Sketch-to-CAD" },
];

/** What "Add tab" offers: everything, with server-only kinds disabled in local mode (plan section 5.5). */
export function addTabOptions(mode: "local" | "server"): AddTabOption[] {
  return KINDS.map(({ kind, label, description, server }) => ({
    kind,
    label,
    description,
    disabledReason: server && mode === "local" ? "Requires a Thrivima server" : undefined,
  }));
}

/** The chip's state: "Saving…" while edits wait for the server, else the connection. */
function connStatus(session: DocSession): ConnStatus {
  const st = session.status();
  if (st !== "live") return st;
  return session.saving() ? "saving" : "live";
}

/** One dock per document (C5): its rail, the open panel and the palette's panel commands share it. */
export function DocumentShell(props: DocumentShellProps) {
  return (
    <DockProvider>
      <Shell {...props} />
    </DockProvider>
  );
}

function Shell(p: DocumentShellProps) {
  const { session, go, prefs } = p;
  const unsaved = useUnsavedWork();
  const doc = session.doc();
  const tabs = useMemo(() => orderedTabs(doc), [doc]);
  const active = tabs.find((t) => t.id === p.activeTabId) ?? tabs[0];
  const [editingName, setEditingName] = useState(!!p.editNameOnOpen);
  // The request may become valid after mount (once the user's access is known); it opens the editor once.
  useEffect(() => {
    if (p.editNameOnOpen) setEditingName(true);
  }, [p.editNameOnOpen]);
  // Keys kept for a name (nameTypeahead.ts) are given back when this document won't ask for one.
  useEffect(() => {
    if (p.editNameOnOpen) return;
    const t = setTimeout(stopNameTypeahead, 1500);
    return () => clearTimeout(t);
  }, [p.editNameOnOpen]);
  const phone = usePhone();
  const simpleView = useSimpleView();
  const compact = useCompact();
  // Phones & tablets: the document is renamed in a dialog (the compact header keeps the switcher clean).
  const [renaming, setRenaming] = useState(false);
  // The last Component open here: where a Drawing's "Ask the assistant in …" goes when it names none.
  const lastStudio = useRef<string | null>(null);
  if (active?.kind.type === "part_studio") lastStudio.current = active.id;
  // What the open studio says its model amounts to; with it, the header's centre is the verdict band.
  const band = useVerdictBand();
  const panelId = `sh-tab-panel-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const importOff = !p.importServer ? IMPORT_LOCAL_REASON : p.readOnlyReason;
  const addOptions: AddTabOption[] = [
    ...addTabOptions(p.mode),
    {
      kind: "part_studio",
      id: "import",
      icon: FileUp,
      label: "Import file…",
      description: "Parts or a whole assembly from a STEP, IGES or STL file",
      disabledReason: importOff,
      onSelect: () => requestImport({ target: { kind: "new" } }),
    },
    {
      kind: "part_studio",
      id: "library",
      icon: Library,
      label: "Standard part…",
      description: "A motor, bearing, screw, pulley or extrusion, made to size",
      disabledReason: p.readOnlyReason,
      onSelect: () => requestLibrary({ target: { kind: "auto" } }),
    },
  ];

  // Undo toasts act on this document's session; they go when the document does.
  const toasts = useRef(new Set<number>());
  useEffect(() => {
    const ids = toasts.current;
    return () => ids.forEach(dismissToast);
  }, []);

  // AX-11: the window title says where you are.
  useEffect(() => {
    document.title = [p.name, active?.name, "Thrivima"].filter(Boolean).join(" – ");
    return () => {
      document.title = "Thrivima";
    };
  }, [p.name, active?.name]);

  // Focus follows navigation (usability R1): opening the document or a tab puts focus in its content,
  // unless something there already has it; a tab added from the menu always gets it.
  const focusNewTab = useRef(false);
  useEffect(() => {
    if (focusNewTab.current) {
      focusNewTab.current = false;
      focusMainContentSoon();
    } else if (!editingName) focusMainContentSoon({ onlyIfLost: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);

  // Nothing is selected in a document that is not open.
  useEffect(() => () => setPaletteSelection([]), []);
  // Track the open branch so studios and AI runs/previews stay scoped per (docId, branch),
  // and tools that act on the page (run_command) know which document it shows.
  const branch = p.importServer?.branch ?? null;
  useLayoutEffect(() => {
    setActiveBranch(doc.id, branch);
  }, [doc.id, branch]);
  useLayoutEffect(() => documentOpened(doc.id), [doc.id]);
  // On a server a running request keeps its connection and carries on (server/heldSessions.ts). A document kept in
  // this browser has none on desktop (on a phone's simple view, shell/heldSessions.ts keeps it).
  useEffect(() => (p.importServer ? undefined : () => documentLeft(doc.id, branch)), [doc.id, branch, !p.importServer]);
  // "Open" on the notice of a request that ended in another tab: that tab, with its chat.
  const dock = useDock();
  const openRunTab = useRef((_: string) => {});
  openRunTab.current = (id: string) => {
    if (!session.doc().tabs[id]) return;
    if (id !== active?.id) openTab(id);
    dock.open("assistant");
  };
  useEffect(() => onOpenRunTab((id) => openRunTab.current(id)), []);

  // The home page's picture of this document (thumbnails.ts): after opening, edits, geometry updates and tab switches.
  useThumbnailCapture(p.thumbnailKey ?? null, doc, active?.id, p.thumbnailUpload);

  // ---------------------------------------------------------------- tab edits

  const between = local.orderKeyBetween;
  const failed = (what: string) => toast({ tone: "danger", title: phrase(`Couldn't ${what}`), description: "Nothing was changed. Try again in a moment." });
  const openTab = (id: string) => go(p.tabPath(id));
  const addTab = (kind: TabKindType) => {
    const tab = newTab(kind, tabs, between);
    if (session.apply({ op: "create_tab", tab })) {
      focusNewTab.current = true;
      openTab(tab.id);
    } else failed("add the tab");
  };
  const renameTab = (id: string, name: string) => {
    if (doc.tabs[id]?.name !== name && !session.apply({ op: "rename_tab", tab: id, name })) failed("rename the tab");
  };
  const duplicate = (id: string) => {
    const tab = doc.tabs[id];
    if (!tab) return;
    const copy = duplicateTab(tab, tabs, between);
    if (session.apply({ op: "create_tab", tab: copy })) openTab(copy.id);
    else failed("duplicate the tab");
  };
  const remove = (id: string) => {
    const tab = doc.tabs[id];
    if (!tab || tabs.length <= 1) return;
    const next = neighbourTab(tabs, id);
    if (!session.apply({ op: "delete_tab", tab: id })) return failed("delete the tab");
    if (active?.id === id && next) openTab(next.id);
    // The deleted tab, content and all, is the exact inverse (plan section 2.6: Undo toast, no confirmation).
    const t = toast({
      title: phraseWith("Deleted “{name}”", { name: tab.name }),
      action: {
        label: "Undo",
        run: () => {
          if (session.apply({ op: "create_tab", tab })) openTab(tab.id);
          else failed("restore the tab");
        },
      },
    });
    toasts.current.add(t);
  };
  const moveTo = (id: string, index: number) => {
    try {
      const order = moveOrderKey(tabs, id, index, between);
      if (order != null && !session.apply({ op: "move_tab", tab: id, order })) failed("move the tab");
    } catch {
      // Two tabs with the same order key (made at once by two people) have no key between them.
      failed("move the tab");
    }
  };
  const [renameRequest, setRenameRequest] = useState(0);
  const [findRequest, setFindRequest] = useState(0);
  const [searchRequest, setSearchRequest] = useState(0);
  const [navSearch, setNavSearch] = useState<NavSearchState>({ q: "", open: false });
  // Where the elements are listed (Preferences, Layout): the navigator in the left dock, or the classic strip.
  const strip = useScreenLayout().elementTabs === "strip";
  // The strip's map (elementState.ts): each tab's contents and links from the document, and what open tabs reported.
  const reported = useElementReports();
  // The keys in the tabs' tooltips follow the person's own (Preferences, Keyboard shortcuts).
  useKeymap();
  const facts = useMemo(() => elementFacts(doc), [doc]);
  // Tabs the Assistant is working on, open or not (ai/agent/runs.ts).
  const assistantBusy = useSyncExternalStore(subscribeRuns, busyTabIds, busyTabIds);
  const states = useMemo(() => elementStates(doc, (id) => elementReport(`${doc.id}:${id}`), facts, assistantBusy), [doc, facts, reported, assistantBusy]);
  const stepTab = (by: 1 | -1) => {
    const i = tabs.findIndex((t) => t.id === active?.id);
    const next = tabs[(i + by + tabs.length) % tabs.length];
    if (next && next.id !== active?.id) openTab(next.id);
  };

  // ---------------------------------------------------------------- commands (C4, UX-D)

  const readOnly = p.readOnlyReason;
  const docNameRef = useRef(p.name);
  docNameRef.current = p.name;
  const onDocRenameRef = useRef(p.onRename);
  onDocRenameRef.current = p.onRename;
  const canRenameDoc = !!p.onRename;
  useEffect(() => {
    if (!canRenameDoc) return;
    return registerActiveDocTitle({
      docId: doc.id,
      getName: () => docNameRef.current,
      rename: (next) => onDocRenameRef.current?.(next),
    });
  }, [doc.id, canRenameDoc]);
  // Tab commands act on the open tab, or on the tab an agent names by id (UX-D).
  const tabArg = { type: "string" as const, format: "id", description: "The tab's id; without it, the open tab." };
  const target = (args: unknown) => {
    const id = (args as { id?: unknown } | undefined)?.id;
    return typeof id === "string" ? tabs.find((t) => t.id === id) : active;
  };
  const undoLabel = documentUndoLabel(session, p.userId);
  const tabKey = useMemo(() => tabs.map((t) => `${t.id}:${t.name}`).join("\n"), [tabs]);
  const pageKey = (p.commands ?? []).map((c) => `${c.id}:${c.label}`).join("\n");
  const commands: ShellCommand[] = [
    // Tabs, sketches and dialogs bind their own Undo; this is the document's, for tabs without one (D-19).
    { id: "edit.undo", label: undoLabel, group: "edit", icon: Undo2, shortcut: "Mod+Z", description: "Revert your last change to this document.", enabled: () => !readOnly && session.canUndo(), disabledReason: () => readOnly ?? "Nothing to undo", run: () => !readOnly && session.undo() },
    { id: "edit.redo", label: "Redo", group: "edit", icon: Redo2, shortcut: "Mod+Shift+Z", keys: ["Mod+Y"], description: "Apply again the change you last undid.", enabled: () => !readOnly && session.canRedo(), disabledReason: () => readOnly ?? "Nothing to redo", run: () => !readOnly && session.redo() },
    {
      id: "doc.rename",
      label: "Rename document",
      group: "navigate",
      icon: Pencil,
      keywords: ["name", "title"],
      description: "Give this document a new name.",
      params: { type: "object", properties: { name: { type: "string", description: "The new name. Without it, the name opens for typing." } } },
      enabled: () => !!p.onRename,
      disabledReason: () => p.renameReadOnlyReason ?? "You can't rename this document",
      run: (args) => {
        const name = (args as { name?: unknown } | undefined)?.name;
        if (typeof name === "string" && name.trim()) p.onRename?.(name.trim());
        else if (compact) setRenaming(true);
        else setEditingName(true);
      },
    },
    {
      id: "doc.import",
      label: "Import file…",
      group: "navigate",
      icon: FileUp,
      keywords: ["step", "stp", "iges", "igs", "cad", "upload", "open", "assembly"],
      description: "Bring parts or a whole assembly in from a STEP, IGES or STL file.",
      enabled: () => !importOff,
      disabledReason: () => importOff ?? null,
      run: () => requestImport({ target: { kind: "new" } }),
    },
    ...addOptions.filter((o) => !o.id).map(
      (o): ShellCommand => ({
        id: `tab.new.${o.kind}`,
        label: tr("cmd.newTab", { kind: phrase(o.label) }),
        group: "navigate",
        icon: elementKindIcon(o.kind),
        keywords: ["add tab", "new tab", "element", o.label],
        description: tr("cmd.newTabHint", { what: phrase(o.description).toLowerCase() }),
        enabled: () => !readOnly && !o.disabledReason,
        disabledReason: () => readOnly ?? o.disabledReason ?? null,
        run: () => addTab(o.kind),
      }),
    ),
    {
      id: "tab.next",
      label: "Next tab",
      group: "navigate",
      icon: ArrowRight,
      // A browser keeps Ctrl+Tab for its own tabs; it reaches the app only where the app has its own window.
      shortcut: "Alt+PageDown",
      keys: ["Ctrl+Tab"],
      keywords: ["tab", "switch", "cycle", "element"],
      description: "Open the tab to the right; after the last one, the first.",
      enabled: () => tabs.length > 1,
      disabledReason: () => "This document has one tab",
      run: () => stepTab(1),
    },
    {
      id: "tab.previous",
      label: "Previous tab",
      group: "navigate",
      icon: ArrowLeft,
      shortcut: "Alt+PageUp",
      keys: ["Ctrl+Shift+Tab"],
      keywords: ["tab", "switch", "cycle", "element"],
      description: "Open the tab to the left; before the first one, the last.",
      enabled: () => tabs.length > 1,
      disabledReason: () => "This document has one tab",
      run: () => stepTab(-1),
    },
    {
      id: "tab.find",
      label: "Find tab…",
      group: "navigate",
      icon: ListFilter,
      shortcut: "Alt+Digit0",
      keywords: ["tab", "all tabs", "list", "search", "element", "navigator"],
      description: "List every tab with its kind, what is in it and its state, and filter by name.",
      // A phone has the switcher, where the list opens, only with a second tab.
      enabled: () => !phone || tabs.length > 1,
      disabledReason: () => "This document has one tab",
      run: () => setFindRequest((n) => n + 1),
    },
    {
      id: "tab.search",
      label: "Search the document…",
      group: "navigate",
      icon: Search,
      shortcut: "Mod+Shift+F",
      keywords: ["search", "find", "feature", "instance", "sheet", "module", "element", "navigator"],
      description: "Search element names and what is inside them (features, instances, sheets, modules) in the Document list.",
      enabled: () => !phone || tabs.length > 1,
      disabledReason: () => "This document has one tab",
      run: () => {
        // The list is out of sight when the left dock is folded, overlaid or a phone sheet: the switcher then searches names.
        const nav = document.querySelector<HTMLElement>(".sh-docnav");
        if (strip || !nav || nav.getClientRects().length === 0) setFindRequest((n) => n + 1);
        else setSearchRequest((n) => n + 1);
      },
    },
    ...tabs.map(
      (t, i): ShellCommand => ({
        id: `tab.open.${t.id}`,
        label: t.name,
        group: "navigate",
        // The first nine tabs open with Alt and their place in the strip.
        shortcut: i < 9 ? `Alt+Digit${i + 1}` : undefined,
        icon: elementKindIcon(t.kind.type),
        keywords: ["tab", "open", t.kind.type.replace("_", " ")],
        description: t.id === active?.id ? "The open tab." : "Open this tab.",
        run: () => openTab(t.id),
      }),
    ),
    {
      id: "tab.rename",
      label: "Rename tab",
      group: "navigate",
      icon: FileCog,
      keywords: ["tab", "name"],
      description: "Rename the open tab in place.",
      params: { type: "object", properties: { id: tabArg, name: { type: "string", description: "The new name. Without it, the open tab's name opens for typing in the tab strip." } } },
      enabled: () => !readOnly && !!active,
      disabledReason: () => readOnly ?? "No tab is open",
      run: (args) => {
        const t = target(args);
        if (!t) return;
        const name = (args as { name?: unknown } | undefined)?.name;
        if (typeof name === "string" && name.trim()) renameTab(t.id, name.trim());
        else if (phone && tabs.length < 2) toast({ title: "This is the only tab", description: "Change name, under the three dots, names the whole design." });
        else if (t.id === active?.id) setRenameRequest((n) => n + 1);
      },
    },
    {
      id: "tab.duplicate",
      label: "Duplicate tab",
      group: "navigate",
      icon: CopyPlus,
      keywords: ["tab", "copy"],
      description: "Copy the open tab, contents and all, and open the copy.",
      params: { type: "object", properties: { id: tabArg } },
      enabled: () => !readOnly && !!active,
      disabledReason: () => readOnly ?? "No tab is open",
      run: (args) => {
        const t = target(args);
        if (t) duplicate(t.id);
      },
    },
    ...([-1, 1] as const).map(
      (by): ShellCommand => ({
        id: by < 0 ? "tab.moveLeft" : "tab.moveRight",
        label: by < 0 ? "Move tab left" : "Move tab right",
        group: "navigate",
        icon: by < 0 ? ArrowLeft : ArrowRight,
        keywords: ["tab", "reorder", "order"],
        description: by < 0 ? "Move the open tab one place to the left." : "Move the open tab one place to the right.",
        params: { type: "object", properties: { id: tabArg } },
        enabled: () => {
          const i = active ? tabs.findIndex((t) => t.id === active.id) : -1;
          return !readOnly && i >= 0 && i + by >= 0 && i + by < tabs.length;
        },
        disabledReason: () => readOnly ?? (by < 0 ? "This is the first tab" : "This is the last tab"),
        run: (args) => {
          const t = target(args);
          const i = t ? tabs.findIndex((x) => x.id === t.id) : -1;
          if (t && i >= 0 && i + by >= 0 && i + by < tabs.length) moveTo(t.id, i + by);
        },
      }),
    ),
    {
      id: "tab.delete",
      label: "Delete tab",
      group: "navigate",
      icon: Trash2,
      keywords: ["tab", "remove"],
      description: "Delete the open tab. Undo brings it back.",
      params: { type: "object", properties: { id: tabArg } },
      danger: true,
      enabled: () => !readOnly && tabs.length > 1,
      disabledReason: () => readOnly ?? "A document needs at least one tab",
      run: (args) => {
        const t = target(args);
        if (t) remove(t.id);
      },
    },
    ...(p.commands ?? []),
  ];
  useCommands("document", commands, [session, undoLabel, tabKey, active?.id, readOnly, !!p.onRename, pageKey, importOff, strip, phone, compact]);

  // ---------------------------------------------------------------- layout

  const elementTabs = useMemo(
    () =>
      tabs.map((t, i) => ({
        id: t.id,
        name: t.name,
        kind: t.kind.type,
        state: states.get(t.id),
        shortcut: i < 9 ? effectiveShortcut(`tab.open.${t.id}`, `Alt+Digit${i + 1}`) : undefined,
        library: isLibraryTab(t),
        imported: isImportedTab(t),
        entries: () => searchEntries(t),
      })),
    [tabs, states],
  );
  // A phone lists the elements only when there are several to go between; what can be added is in Tools.
  const one = phone && tabs.length < 2;
  const navigator = strip || one ? null : (
    <DocumentNavigator
      tabs={elementTabs}
      activeId={active?.id ?? null}
      onOpen={openTab}
      readOnlyReason={p.readOnlyReason}
      addOptions={addOptions}
      onAdd={addTab}
      onRename={renameTab}
      onDuplicate={duplicate}
      onDelete={remove}
      onMove={moveTo}
      renameRequest={renameRequest}
      searchRequest={searchRequest}
      search={navSearch}
      onSearch={setNavSearch}
      docKey={doc.id}
    />
  );

  // The simple view is for making one thing by describing it: it covers Components, whose Assistant does the work.
  // Any other element keeps its own bars, or there would be no way to use it. Several elements keep the switcher.
  // Until the server has sent the design there is no element to ask: the expert header showed for that moment, and took an open Menu with it.
  const simple = simpleView && (active ? active.kind.type === "part_studio" : session.status() === "connecting");
  const guest = useGuestSession();
  // "Back to simple view" on an element without one: the design's Component has it, and so has the home. A design somebody
  // else shared stays open, or its link would be lost.
  const toSimple = () => {
    const component = tabs.find((t) => t.id === lastStudio.current) ?? tabs.find((t) => t.kind.type === "part_studio");
    if (component) return openTab(component.id);
    if (!p.readOnlyReason) go("");
    toast({ title: "This design has no simple view", description: "It always opens with all the tools." });
  };
  const canDelete = p.mode === "local" ? localDocName(doc.id) != null : (p.canDelete ?? !!p.onRename);
  // From the Menu, which has asked once. Undo opens the design again: that is where the person was.
  const deleteDesign = async () => {
    const [id, server, here] = [doc.id, p.mode === "server", p.tabPath(active?.id ?? "")];
    const set = async (gone: boolean) => {
      if (!server) return markLocalDoc(id, { trashed: gone ? Date.now() : null });
      await (gone ? api("DELETE", `/documents/${id}`) : api("POST", `/documents/${id}/restore`));
    };
    try {
      await set(true);
    } catch {
      toast({ tone: "danger", title: "This design was not deleted", description: "Only the person who made it can delete it. If that is you, try again in a minute." });
      return;
    }
    // Leaving lets a request finish on the simple view; a deleted design has no use for it.
    stopRunsOf(id);
    go("");
    sayDeleted(id, {
      title: "Deleted",
      action: {
        label: "Undo",
        run: () => void set(false).then(() => go(here), () => toast({ tone: "danger", title: "This design did not come back", description: "Try again in a minute." })),
      },
    });
  };

  // Phones & tablets: the switcher is the title, with the document, branch and access on a line above the element.
  const caption = [p.name, p.importServer && p.importServer.branch !== "main" ? p.importServer.branch : null, p.accessLabel ?? (p.readOnlyReason ? "View only" : null)].filter(Boolean).join(" · ");
  const title = (
    <span className="sh-doc-title">
      {!compact && p.projectName && (
        <>
          <Tooltip content={`Project: ${p.projectName}`}>
            <span className="sh-doc-project">{p.projectName}</span>
          </Tooltip>
          <span className="sh-doc-sep" aria-hidden="true">
            /
          </span>
        </>
      )}
      {!compact && <InlineEdit
        className="sh-doc-name"
        value={p.name}
        ariaLabel="Document name"
        onCommit={(v) => p.onRename?.(v)}
        readOnly={!p.onRename}
        readOnlyReason={p.renameReadOnlyReason}
        editing={editingName}
        typedAhead={takeNameTypeahead}
        onEditingChange={(editing) => {
          setEditingName(editing);
          // Done naming: the work starts in the tab below, and the name's tooltip stays shut (R1).
          if (!editing) focusMainContentSoon();
        }}
        maxLength={120}
      />}
      {active && (
        <>
          {!compact && <span className="sh-doc-sep" aria-hidden="true">
            /
          </span>}
          {/* The element switcher: the same list as the navigator, searchable, from the header (Alt+0). */}
          <ElementFinder
            tabs={strip ? elementTabs : navGroups(elementTabs).flatMap((g) => g.items)}
            activeId={active.id}
            onOpen={openTab}
            request={strip ? 0 : findRequest}
            side="bottom"
            align="start"
            label="Switch element"
            noun="element"
            footer={strip ? undefined : (close) => <AddTabMenu options={addOptions} onAdd={addTab} disabledReason={p.readOnlyReason} side="bottom" label="Add element" className="sh-tabnav-add" withText onPicked={close} />}
            trigger={
              <button type="button" className="sh-doc-element" aria-label={`${active.name}, switch element`} aria-description={compact ? caption : undefined}>
                {compact && <span className="sh-doc-caption" aria-hidden="true">{caption}</span>}
                <Icon icon={elementKindIcon(active.kind.type)} size={16} tone="duo" />
                <span className="sh-doc-element-name">{active.name}</span>
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            }
          />
        </>
      )}
    </span>
  );

  // The real assembly studio (server, published and shared pages) brings its Assistant; a local document's placeholder has none.
  const assemblyHere = compact && (p.mode === "server" || Children.toArray(p.children).some((c) => isValidElement(c) && c.type === AssemblyTab));
  const askTo = compact ? askTarget(active?.id, tabs.map((t) => ({ id: t.id, kind: t.kind.type })), (id) => facts.get(id)?.uses ?? [], lastStudio.current) : null;

  return (
    <ImportHost server={p.importServer} session={session} readOnlyReason={p.readOnlyReason} openTab={openTab}>
    <div className="sh-doc" data-simple={simple ? "" : undefined}>
      {/* The first Tab stop: past the header, straight to the open tab's content. */}
      <button type="button" className="sh-skip" onClick={() => focusMainContent()}>
        {phrase("Skip to content")}
      </button>
      {simple ? <AppHeader
        label="Design"
        start={
          <SimplePlace
            name={tabs.length > 1 ? undefined : p.name}
            note={p.readOnlyReason ? (p.accessLabel ?? "View only") : undefined}
            onRename={p.onRename && (() => setRenaming(true))}
          >
            {tabs.length > 1 && title}
          </SimplePlace>
        }
        end={null}
        coins={guest || !!p.user}
        simple={{
          guest,
          account: p.user && { name: p.user.name, email: p.user.email, signOut: p.onSignOut },
          // A server's session cannot tell whether there is anything to put back, and says it always could.
          design: { rename: p.onRename && (() => setRenaming(true)), undone: session.kind === "local" || hasUndone(session.history(), p.userId), remove: canDelete ? () => void deleteDesign() : undefined },
        }}
      /> : <AppHeader
        label="Document"
        coins={guest || !!p.user}
        onSimple={active?.kind.type === "part_studio" ? undefined : toSimple}
        start={
          <>
            {phone ? (
              // As in the simple view: the way back, and the design's name, which changes at a tap.
              <SimplePlace name={one ? p.name : undefined} note={one && p.readOnlyReason ? (p.accessLabel ?? "View only") : undefined} onRename={p.onRename && (() => setRenaming(true))}>
                {!one && title}
              </SimplePlace>
            ) : (
              <>
                <Brand />
                {title}
              </>
            )}
            {!compact && p.headerStart}
            {band?.mode && !compact && <span className="sh-mode" title={phrase("What the open tab is doing")}>{phrase(band.mode)}</span>}
            <ConnChip status={connStatus(session)} unsaved={unsaved} quiet={phone} />
            {/* Phones: Undo in one tap (Redo under More); tablets & desktops keep Undo + Redo in the bar. */}
            <UndoRedo only={phone ? "undo" : undefined} />
          </>
        }
        // A phone's panel is a list of things to do: the checks the band reports are under Check in Tools.
        center={phone ? null : band && band.cells.length > 0 ? <VerdictBand state={band} /> : <HeaderSearch onOpen={() => openPalette()} />}
        end={phone ? (
          <>
            {guest && <Button variant="ghost" icon={LogIn} className="sh-panel-go sh-panel-signin" onClick={() => endGuest()}>Sign in</Button>}
            {p.headerEnd}
            <ExportMenu fallback={p.exportFallback} />
            {p.onRename && <Button variant="ghost" icon={Pencil} className="sh-panel-go" onClick={() => setRenaming(true)}>Change name</Button>}
            {p.headerStart}
            <UndoRedo only="redo" />
            <HeaderSearch onOpen={() => openPalette()} />
            <HelpMenu />
            <AccountMenu prefs={prefs} user={p.user} onTeam={p.onTeam} onSignOut={p.onSignOut} />
          </>
        ) : (
          <>
            {compact && (
              <>
                <IconButton label="Rename document" icon={Pencil} disabled={!p.onRename} disabledReason={p.renameReadOnlyReason ?? "You can't rename this document"} onClick={() => setRenaming(true)} />
                {p.headerStart}
              </>
            )}
            {/* The band took the centre: the command field is its icon here (Ctrl K is unchanged). */}
            {band && band.cells.length > 0 && <HeaderSearch compact onOpen={() => openPalette()} />}
            {p.headerEnd}
            <ExportMenu fallback={p.exportFallback} />
            <HelpMenu />
            <AccountMenu prefs={prefs} user={p.user} onTeam={p.onTeam} onSignOut={p.onSignOut} />
          </>
        )}
      />}
      <div className="sh-doc-body">
        <div className="sh-doc-main" id={panelId} role={strip ? "tabpanel" : undefined} aria-labelledby={strip && active ? `etab-${active.id}` : undefined} data-sh-main="">
          <StudioNavContext.Provider value={navigator}>{p.children}</StudioNavContext.Provider>
        </div>
        {p.panels}
        <DockHost />
        {compact && (
          <PhoneChatBar
            kind={active?.kind.type}
            ask={askTo ? { id: askTo, name: doc.tabs[askTo]?.name ?? "Component" } : null}
            onAsk={(id) => {
              if (id !== active?.id) openTab(id);
              dock.open("assistant");
            }}
            // Every studio tab now registers its own Assistant as it loads (Assemblies & BOM need a server).
            pending={
              !!active &&
              (active.kind.type === "part_studio" ||
                active.kind.type === "scad" ||
                active.kind.type === "drawing" ||
                active.kind.type === "cam" ||
                active.kind.type === "sim" ||
                active.kind.type === "canvas" ||
                ((active.kind.type === "assembly" || active.kind.type === "bom") && assemblyHere))
            }
            readOnlyReason={p.readOnlyReason}
            simple={simple}
          />
        )}
        <NumericKeypadHost />
        <ResponsiveTablesHost />
        <DockRailMenus>
          <DockRail />
        </DockRailMenus>
        <HelpDock mode={p.mode} tabKind={active?.kind.type} go={go} mainId={panelId} />
        <DocVariablesDock session={session} readOnlyReason={p.readOnlyReason} />
        <RelationsHost session={session} server={p.importServer} readOnlyReason={p.readOnlyReason} activeTab={active?.id ?? null} openTab={openTab} />
        <ManufactureHost session={session} server={p.importServer} />
        <GenerativeHost server={p.importServer} activeTab={active ? { id: active.id, kind: active.kind.type } : null} openTab={openTab} readOnlyReason={p.readOnlyReason} />
        <LibraryHost session={session} server={p.mode === "server"} activeTab={active ? { id: active.id, kind: active.kind.type } : null} readOnlyReason={p.readOnlyReason} openTab={openTab} />
      </div>
      {compact && <RenameDialog open={renaming} name={p.name} onClose={() => setRenaming(false)} onRename={(n) => p.onRename?.(n)} />}
      {strip && <ElementTabs
        tabs={elementTabs.map(({ library, imported: _imported, ...t }) => ({ ...t, ...(library ? { group: "Standard parts" } : {}) }))}
        activeId={active?.id ?? null}
        panelId={panelId}
        onOpen={openTab}
        readOnlyReason={p.readOnlyReason}
        addOptions={addOptions}
        onAdd={addTab}
        onRename={renameTab}
        onDuplicate={duplicate}
        onDelete={remove}
        onMove={moveTo}
        renameRequest={renameRequest}
        findRequest={findRequest}
      />}
    </div>
    </ImportHost>
  );
}
