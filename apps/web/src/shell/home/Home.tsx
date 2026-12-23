/**
 * The home page (plan W4, M2 task 7; SH-9, SH-11, SH-12, SH-15, SH-20): one
 * component set for local and server mode.
 *
 * - Navigation: Recent, Shared with me, Starred, Projects and Trash; a row
 *   across the top below 900 px, with Projects in a menu.
 * - A Start row of templates: a Component, an OpenSCAD script, both, the sample, the tour's desk organizer.
 * - Document cards with the model's picture or an illustration (DocCover), the name, one
 *   line of detail, a star and a "…" menu; right-click, Shift+F10 or the
 *   context-menu key opens the same menu (UX-B). F2 renames in place and
 *   Delete moves a card to the trash, with Undo.
 * - An empty state written for every view.
 *
 * Every action is also a command (C4, UX-D), so the palette and agents can
 * run it: `home.new.*`, `home.view.*` and `documents.*` with an id.
 */
import {
  ArrowUpRight,
  ChevronDown,
  CloudDownload,
  CloudUpload,
  Copy,
  CopyPlus,
  FilePlus2,
  FileUp,
  Files,
  FolderInput,
  FolderOpen,
  FolderPlus,
  History,
  LayoutGrid,
  Link,
  List,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  PencilRuler,
  Plus,
  RefreshCw,
  RotateCcw,
  Share2,
  Sparkles,
  Star,
  StarOff,
  Trash2,
  Users,
} from "lucide-react";
import { type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  absoluteTime,
  Avatar,
  Button,
  Card,
  confirmDialog,
  Dialog,
  EmptyState,
  Field,
  friendlyError,
  Icon,
  type IconComponent,
  IconButton,
  InlineEdit,
  Input,
  Menu,
  type MenuItem,
  contextMenuItems,
  Popover,
  relativeTime,
  Segmented,
  Select,
  Skeleton,
  toast,
  Tooltip,
  useCommands,
  useMediaQuery,
  usePersistentState,
  usePhone,
  useSimpleView,
} from "../../ui";
import { chatKeyOf, openChat } from "../../ai/agent/chats";
import { storeDraft } from "../../ai/agent/phoneStatus";
import { busyDocIds, stopRunsOf, subscribeRuns } from "../../ai/agent/runs";
import { askAssistant } from "../../ai/ask";
import { ApiError } from "../../api/http";
import { useDesignRoom } from "../../cloud/designRoom";
import { cloud } from "../../cloud/registry";
import { phrase, type MessageKey, t as tr, useI18n } from "../../i18n";
import { elementKindIcon } from "../../ui/icons/cad/core";
import type { ShellCommand } from "../commandMeta";
import { copyAndSay, openShellContextMenu } from "../contextMenu";
import { focusMainContentSoon } from "../focus";
import { DocCover } from "../DocCover";
import { IMPORT_ACCEPT, IMPORT_LOCAL_REASON, isCadFileName } from "../../import/bus";
import { type HomeDoc, type HomeProject, type HomeSource, type HomeView, sameView, type StartKind } from "./types";
import { startNameTypeahead, stopNameTypeahead } from "../nameTypeahead";
import { renewPage } from "../../ui/lib/parts";
import { copyName, docIdOf, HOME_DRAFT, nameFromPrompt, type SimpleExampleId } from "./make";
import { DeletedSheet } from "./DeletedSheet";
import { sayDeleted } from "./deletedToast";
import { deleteForGood } from "./deleteForGood";
import { warmExamples } from "./examples/data";
import { endOpening, openedAs, startOpening } from "./examples/opening";
import { MakeCard } from "./MakeCard";
import { SimpleHome } from "./SimpleHome";
import { beginMaking, endMaking, makingIn, makingNow, makingStopped, onDiscarded, painted, sendEarly } from "../phone/making";
import { ViewSwitch } from "../phone/ViewSwitch";
import { screenWillCome, warmDesign } from "../phone/warm";
import { DiscordMark, DISCORD_URL } from "../community";

export interface HomeProps {
  source: HomeSource;
  /** The page header (AppHeader with the mode's navigation and account). */
  header: ReactNode;
  go: (path: string) => void;
  /** Under the navigation: what this mode means ("stored in this browser"). */
  navNote?: ReactNode;
  /** Shown over the page: the welcome dialog on a first visit. */
  overlay?: ReactNode;
}

type Layout = "grid" | "list";
type Sort = "default" | "name";
const isLayout = (v: unknown): v is Layout => v === "grid" || v === "list";
const isSort = (v: unknown): v is Sort => v === "default" || v === "name";

type ListView = Exclude<HomeView["kind"], "project">;
/** A view's title in the interface language; read when drawn, so it follows a language change. */
const viewTitle = (kind: ListView) => tr(`home.view.${kind}`);
const VIEW_ICON: Record<Exclude<HomeView["kind"], "project">, IconComponent> = { recent: History, shared: Users, starred: Star, trash: Trash2 };

type StartCard = Exclude<StartKind, "document">;
const START: { kind: StartCard; icon: IconComponent }[] = [
  { kind: "part_studio", icon: elementKindIcon("part_studio") },
  { kind: "scad", icon: elementKindIcon("scad") },
  { kind: "part_studio_scad", icon: Files },
  { kind: "sample", icon: Sparkles },
  { kind: "organizer", icon: PencilRuler },
];
const startLabel = (k: StartCard) => tr(`home.start.${k}`);
const startDescription = (k: StartCard) => tr(`home.start.${k}.desc`);

interface DesktopDocSyncMenuSpec {
  label: string;
  icon?: "upload" | "download" | "sync";
  disabled?: boolean;
  disabledReason?: string;
  onSelect: () => void;
}

interface ThrivimaDesktopBridge {
  getDocSyncMenuItem?: (doc: { id: string; name: string; trashed: boolean }) => DesktopDocSyncMenuSpec | null;
}

const DESKTOP_SYNC_ICON: Record<NonNullable<DesktopDocSyncMenuSpec["icon"]>, IconComponent> = {
  upload: CloudUpload,
  download: CloudDownload,
  sync: RefreshCw,
};

function desktopSyncMenuItem(d: HomeDoc): MenuItem | null {
  const bridge = (window as Window & { __thrivimaDesktop?: ThrivimaDesktopBridge }).__thrivimaDesktop;
  const spec = bridge?.getDocSyncMenuItem?.({ id: d.id, name: d.name, trashed: d.trashed });
  if (!spec) return null;
  const icon = DESKTOP_SYNC_ICON[spec.icon ?? "upload"];
  return spec.disabled
    ? { label: spec.label, icon, disabled: true, disabledReason: spec.disabledReason ?? "Sync is currently running", onSelect: () => {} }
    : { label: spec.label, icon, onSelect: spec.onSelect };
}

export function Home({ source, header, go, navNote, overlay }: HomeProps) {
  const { t, tn, language } = useI18n();
  const narrow = useMediaQuery("(max-width: 900px)");
  const phone = usePhone();
  const simple = useSimpleView();
  const [view, setView] = useState<HomeView>({ kind: "recent" });
  const [docs, setDocs] = useState<HomeDoc[] | null>(null);
  const [projects, setProjects] = useState<HomeProject[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Back in the simple view from another list (Trash, a project): it shows recent designs.
  useEffect(() => {
    if (simple) setView((v) => (v.kind === "recent" ? v : { kind: "recent" }));
  }, [simple]);
  const [layout, setLayout] = usePersistentState<Layout>("home.layout", "grid", isLayout);
  const [sort, setSort] = usePersistentState<Sort>("home.sort", "default", isSort);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creating, setCreating] = useState<StartKind | "prompt" | "example" | null>(null);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const [renamingProject, setRenamingProject] = useState<HomeProject | null>(null);
  const server = source.mode === "server";
  const room = useDesignRoom(simple && server);

  useEffect(() => {
    let current = true;
    setError(null);
    (simple && source.mine ? source.mine() : source.list(view))
      .then((d) => current && setDocs(d))
      .catch((e) => {
        if (!current) return;
        setDocs([]);
        setError(friendlyError(e));
      });
    return () => {
      current = false;
    };
  }, [source, view, reload, simple]);
  useEffect(() => {
    let current = true;
    source
      .projects()
      .then((p) => current && setProjects(p))
      .catch(() => current && setProjects([]));
    return () => {
      current = false;
    };
  }, [source, reload]);

  // A request goes on after its design was left, and what it made changes the design's name, time and tile.
  const busyDocs = useSyncExternalStore(subscribeRuns, busyDocIds, busyDocIds);
  const wasBusy = useRef(busyDocs);
  useEffect(() => {
    if (busyDocs === wasBusy.current) return;
    wasBusy.current = busyDocs;
    if (simple) refresh();
  }, [busyDocs, simple, refresh]);
  // The way to Deleted designs shows only when there are some.
  const [hasDeleted, setHasDeleted] = useState(false);
  useEffect(() => {
    if (!simple) return;
    let current = true;
    source.list({ kind: "trash" }).then((d) => current && setHasDeleted(d.length > 0), () => undefined);
    return () => {
      current = false;
    };
  }, [source, reload, simple]);

  const project = view.kind === "project" ? projects.find((p) => p.id === view.id) : undefined;
  const title = view.kind === "project" ? (project?.name ?? t("home.view.project")) : viewTitle(view.kind);
  const shown = useMemo(() => {
    const list = docs ?? [];
    return sort === "name" ? [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })) : list;
  }, [docs, sort]);

  // The simple home leads to a design and nowhere else: its screen is made ready meanwhile.
  useEffect(() => {
    if (simple) void warmDesign(server).then(warmExamples);
  }, [simple, server]);
  useEffect(() => onDiscarded(refresh), [refresh]);

  // ---------------------------------------------------------------- actions

  const failed = (what: MessageKey, e: unknown) => {
    // No room on the plan: the plans' own dialog says so (api/http.ts PLAN_REQUIRED_EVENT), and once is enough.
    if (e instanceof ApiError && e.status === 402 && cloud.PlanRequiredModal) return;
    toast({ tone: "danger", title: t(what), description: friendlyError(e) });
  };
  const create = async (kind: StartKind) => {
    if (creating) return;
    setCreating(kind);
    // The new name can be typed at once: keys are kept until the name field opens (book survey).
    if (kind !== "sample" && kind !== "organizer") startNameTypeahead();
    try {
      const made = await source.create(kind, view.kind === "project" ? view.id : undefined);
      if (!made.editName) stopNameTypeahead();
      go(made.path);
    } catch (e) {
      stopNameTypeahead();
      failed(kind === "sample" || kind === "organizer" ? "home.err.openSample" : "home.err.create", e);
      setCreating(null);
    }
  };
  // The phone's "Make it": a document named after the request, whose chat sends it once open.
  /** False only where the internet went before it was made: the simple view then waits for it (SimpleHome.tsx). */
  const make = async (prompt: string, name = nameFromPrompt(prompt, { short: simple })): Promise<boolean> => {
    if (creating) return true;
    setCreating("prompt");
    // A phone shows what was asked at once, over every page on the way, and sends it before the design is open (phone/making.ts).
    if (simple) {
      beginMaking(prompt, name);
      await painted();
      if (!(await screenWillCome())) {
        // Back here after the reload, with the words in the box.
        try {
          sessionStorage.setItem(HOME_DRAFT, prompt);
        } catch {
          /* storage off: then the page does not reload itself either */
        }
        if (renewPage("new")) return true;
      }
      // Stopped while it waited for the internet: the words are in the box again (makingStop.ts).
      if (!makingNow()) return setCreating(null), true;
    }
    try {
      const made = await source.create("document", undefined, name);
      const docId = docIdOf(made.path);
      if (simple && docId) {
        const discard = () => (source.deleteForever ? deleteForGood(source, { id: docId } as HomeDoc) : source.trash({ id: docId } as HomeDoc));
        // Stopped while the server was making it.
        if (!makingNow()) {
          setCreating(null);
          await discard().catch(() => undefined);
          return true;
        }
        makingIn(docId, discard);
      }
      // Queued only now that the document exists, and for it alone, so a failed create
      // leaves no request behind for some other document's chat to send.
      if (docId) {
        // The words are in the design's own box as well until its chat has sent them: left or cut off before that, it still has them.
        if (simple) {
          const item = `doc:${docId}`;
          storeDraft(chatKeyOf(item, openChat(item)), prompt);
        }
        askAssistant({ prompt, send: true, target: { docId }, waits: () => makingNow()?.docId === docId });
        const started = makingNow()?.started;
        if (simple && started) {
          const sent = sendEarly({ docId, words: prompt, branch: server ? "main" : null, started });
          // It goes out before the document's page takes the processor for a second, unless it takes long itself.
          await Promise.race([sent, new Promise((f) => setTimeout(f, 700))]);
          if (makingStopped(docId)) return setCreating(null), true;
        }
      }
      go(made.path);
    } catch (e) {
      endMaking();
      setCreating(null);
      if (simple && !navigator.onLine) return false;
      failed("home.err.create", e);
    }
    return true;
  };
  // The simple view's examples: finished designs, so there is nothing to ask the Assistant for and nothing to pay.
  const openExample = async (id: SimpleExampleId) => {
    if (creating || !startOpening(id)) return;
    setCreating("example");
    try {
      const { path } = await source.example(id, docs ?? []);
      openedAs(docIdOf(path)!);
      go(path);
    } catch (e) {
      endOpening();
      setCreating(null);
      // No room on the plan: the plans' own dialog says so (api/http.ts PLAN_REQUIRED_EVENT).
      if (e instanceof ApiError && e.status === 402) return;
      toast({ tone: "danger", title: phrase(navigator.onLine ? "That didn't open. Try again." : "You're offline. Try again when you're connected.") });
    }
  };
  const importInput = useRef<HTMLInputElement>(null);
  const importReason = source.importFile ? null : IMPORT_LOCAL_REASON;
  const importFile = async (file: File) => {
    if (creating || !source.importFile) return;
    if (!isCadFileName(file.name)) {
      toast({ tone: "warning", title: t("home.cantImport", { name: file.name }), description: t("home.cantImportHint") });
      return;
    }
    setCreating("document");
    try {
      const made = await source.importFile(file, view.kind === "project" ? view.id : undefined);
      go(made.path);
    } catch (e) {
      failed("home.err.import", e);
      setCreating(null);
    }
  };
  const open = (d: HomeDoc) => go(d.path);
  const openInNewTab = (d: HomeDoc) => window.open(`${location.pathname}${location.search}#/${d.path}`, "_blank", "noopener");
  const copyLink = async (d: HomeDoc) => {
    const link = `${location.origin}${location.pathname}#/${d.path}`;
    try {
      await navigator.clipboard.writeText(link);
      toast({ tone: "success", title: t("home.linkCopied"), description: server ? t("home.linkCopiedServer") : t("home.linkCopiedLocal") });
    } catch {
      toast({ tone: "warning", title: t("home.linkCopyFailed"), description: link });
    }
  };
  const rename = async (d: HomeDoc, name: string) => {
    const before = docs;
    setDocs((list) => list?.map((x) => (x.id === d.id ? { ...x, name } : x)) ?? list);
    try {
      await source.rename(d, name);
    } catch (e) {
      setDocs(before);
      failed("home.err.rename", e);
    }
  };
  const duplicate = async (d: HomeDoc) => {
    try {
      const path = await source.duplicate(d, simple ? copyName(d.name, (docs ?? []).map((x) => x.name)) : undefined);
      refresh();
      // The simple view shows the copy itself, first in the list.
      if (!simple) toast({ tone: "success", title: t("home.madeCopy", { name: d.name }), action: { label: t("common.open"), run: () => go(path) } });
    } catch (e) {
      failed("home.err.copy", e);
    }
  };
  const move = async (d: HomeDoc, p: HomeProject) => {
    try {
      await source.move(d, p.id);
      refresh();
      toast({ title: t("home.moved", { name: d.name, project: p.name }) });
    } catch (e) {
      failed("home.err.move", e);
    }
  };
  // Trash can be undone, so it happens at once with an Undo toast (plan section 2.6).
  const trash = async (d: HomeDoc) => {
    try {
      // What is still being made in it ends first: it would write the design again, and use coins for it.
      stopRunsOf(d.id);
      const undo = await source.trash(d);
      setDocs((list) => list?.filter((x) => x.id !== d.id) ?? list);
      setHasDeleted(true);
      sayDeleted(d.id, {
        // The simple view has no word "trash": it says Deleted, and keeps it under Deleted designs.
        title: t(simple ? "home.deleted" : "home.trashed", { name: d.name }),
        action: { label: t("common.undo"), run: () => void undo().then(refresh, (e) => failed("home.err.restore", e)) },
      });
    } catch (e) {
      failed("home.err.trash", e);
    }
  };
  const restore = async (d: HomeDoc) => {
    try {
      await source.restore(d);
      setDocs((list) => list?.filter((x) => x.id !== d.id) ?? list);
      toast({ tone: "success", title: t("home.restored", { name: d.name }), action: { label: t("common.open"), run: () => go(d.path) } });
    } catch (e) {
      failed("home.err.restore", e);
    }
  };
  const deleteForever = async (d: HomeDoc) => {
    if (!source.deleteForever) return;
    const undo = await deleteForGood(source, d);
    setDocs((list) => list?.filter((x) => x.id !== d.id) ?? list);
    toast({ title: t("home.deleted", { name: d.name }), action: { label: t("common.undo"), run: () => (undo(), refresh()) } });
  };
  const star = async (d: HomeDoc) => {
    const on = !d.starred;
    setDocs((list) => (view.kind === "starred" && !on ? list?.filter((x) => x.id !== d.id) : list?.map((x) => (x.id === d.id ? { ...x, starred: on } : x))) ?? list);
    try {
      await source.star(d, on);
    } catch (e) {
      refresh();
      failed(on ? "home.err.star" : "home.err.unstar", e);
    }
  };
  const share = (d: HomeDoc) => {
    source.share?.(d);
    go(d.path);
  };

  const menuFor = (d: HomeDoc): MenuItem[] => {
    const reason = (r: string | null) => (r ? { disabled: true as const, disabledReason: r } : {});
    if (d.trashed) {
      return [
        { label: t("doc.restore"), icon: RotateCcw, ...reason(d.can.trash), onSelect: () => void restore(d) },
        ...(source.deleteForever ? [{ kind: "separator" as const }, { label: t("doc.deleteForever"), icon: Trash2, danger: true, onSelect: () => void deleteForever(d) }] : []),
      ];
    }
    const others = projects.filter((p) => p.id !== d.project?.id);
    const desktopSync = desktopSyncMenuItem(d);
    // UX-B order: the document's own actions, then Rename and Copy name, then the destructive one.
    return contextMenuItems({
      actions: [
        { label: t("common.open"), icon: FolderOpen, shortcut: "Enter", onSelect: () => open(d) },
        { label: t("doc.openNewTab"), icon: ArrowUpRight, onSelect: () => openInNewTab(d) },
        ...(desktopSync ? [desktopSync] : []),
        { label: t("doc.duplicate"), icon: CopyPlus, ...reason(d.can.duplicate), onSelect: () => void duplicate(d) },
        server && others.length && !d.can.move
          ? { kind: "submenu", label: t("doc.moveToProject"), icon: FolderInput, items: others.map((p): MenuItem => ({ id: p.id, label: p.name, icon: FolderOpen, onSelect: () => void move(d, p) })) }
          : { label: t("doc.moveToProject"), icon: FolderInput, ...reason(d.can.move ?? t("doc.noOtherProject")), onSelect: () => {} },
        { label: d.starred ? t("doc.unstar") : t("doc.star"), icon: d.starred ? StarOff : Star, onSelect: () => void star(d) },
        { label: t("doc.share"), icon: Share2, ...reason(d.can.share), onSelect: () => share(d) },
        { label: t("doc.copyLink"), icon: Link, onSelect: () => void copyLink(d) },
      ],
      standard: [
        { label: t("common.rename"), icon: Pencil, shortcut: "F2", ...reason(d.can.rename), onSelect: () => setTimeout(() => setRenaming(d.id), 0) },
        { label: t("doc.copyName"), icon: Copy, onSelect: () => void copyAndSay(d.name, t("home.nameCopied")) },
        { kind: "separator" },
        { label: t("doc.moveToTrash"), icon: Trash2, shortcut: "Delete", danger: true, ...reason(d.can.trash), onSelect: () => void trash(d) },
      ],
    });
  };

  const onCardKey = (e: KeyboardEvent<HTMLElement>, d: HomeDoc) => {
    if (e.target !== e.currentTarget.querySelector(".ui-card-link, .sh-row-link")) return;
    if (e.key === "F2" && !d.can.rename && !d.trashed) {
      e.preventDefault();
      setRenaming(d.id);
    } else if ((e.key === "Delete" || e.key === "Backspace") && !d.trashed && !d.can.trash) {
      e.preventDefault();
      void trash(d);
    }
  };
  const onCardMenu = (e: MouseEvent<HTMLElement>, d: HomeDoc) => {
    if ((e.target as HTMLElement).closest("input")) return;
    openShellContextMenu(e, menuFor(d), d.name);
  };

  // ---------------------------------------------------------------- commands (C4, UX-D)

  const byId = (args: unknown) => {
    const id = (args as { id?: unknown } | undefined)?.id;
    return typeof id === "string" ? (docs ?? []).find((d) => d.id === id) : undefined;
  };
  const idParam = { type: "object" as const, properties: { id: { type: "string" as const, description: "The document's id, as listed on the home page." } }, required: ["id"] };
  const viewCommand = (kind: Exclude<HomeView["kind"], "project">, keywords: string[]): ShellCommand => ({
    id: `home.view.${kind}`,
    label: tr(`cmd.homeView.${kind}`),
    group: "navigate",
    icon: VIEW_ICON[kind],
    keywords: ["home", "documents", ...keywords],
    description: kind === "trash" ? "Documents in the trash, which you can restore." : kind === "shared" ? "Documents other people shared with you." : kind === "starred" ? "The documents you starred." : "The documents you opened last.",
    enabled: () => kind !== "shared" || server,
    disabledReason: () => "Requires a Thrivima server",
    run: () => setView({ kind }),
  });
  const commands: ShellCommand[] = [
    {
      id: "home.import", label: "Import file…", group: "navigate", icon: FileUp, keywords: ["step", "stp", "iges", "igs", "cad", "upload", "open"],
      description: "Make a new document from a STEP, IGES or STL file: its parts, mesh, or the whole assembly.",
      enabled: () => !importReason, disabledReason: () => importReason, run: () => importInput.current?.click(),
    },
    { id: "home.new.document", label: "New document", group: "navigate", icon: FilePlus2, keywords: ["create", "blank", "untitled"], description: "Make an untitled document with a Component. Add an OpenSCAD file from the + beside the tabs.", run: () => void create("document") },
    ...START.map(
      (s): ShellCommand => ({ id: `home.new.${s.kind}`, label: startLabel(s.kind), group: "navigate", icon: s.icon, keywords: ["create", "template", "start"], description: `${startDescription(s.kind)}.`, run: () => void create(s.kind) }),
    ),
    viewCommand("recent", ["recent", "last opened"]),
    viewCommand("shared", ["shared", "others"]),
    viewCommand("starred", ["favourites", "favorites", "starred"]),
    viewCommand("trash", ["deleted", "bin", "restore"]),
    ...projects.map(
      (p): ShellCommand => ({ id: `home.project.${p.id}`, label: `Project: ${p.name}`, group: "navigate", icon: FolderOpen, keywords: ["project", "folder"], description: `The ${p.count} document${p.count === 1 ? "" : "s"} in this project.`, run: () => setView({ kind: "project", id: p.id }) }),
    ),
    {
      id: "home.layout.toggle",
      label: layout === "grid" ? "Show documents as a list" : "Show documents as cards",
      group: "view",
      icon: layout === "grid" ? List : LayoutGrid,
      keywords: ["grid", "list", "cards", "layout"],
      description: "Switch the home page between cards and a list.",
      run: () => setLayout(layout === "grid" ? "list" : "grid"),
    },
    { id: "documents.open", label: "Open a document", group: "navigate", icon: FolderOpen, description: "Open a document by its id.", params: idParam, run: (a) => byId(a) && open(byId(a)!) },
    {
      id: "documents.rename",
      label: "Rename a document",
      group: "navigate",
      icon: Pencil,
      description: "Give a document on the home page a new name.",
      params: { type: "object", properties: { id: idParam.properties.id, name: { type: "string", description: "The new name." } }, required: ["id", "name"] },
      run: (a) => {
        const d = byId(a);
        const name = (a as { name?: unknown } | undefined)?.name;
        if (d && typeof name === "string" && name.trim() && !d.can.rename) void rename(d, name.trim());
      },
    },
    { id: "documents.duplicate", label: "Duplicate a document", group: "navigate", icon: CopyPlus, description: "Copy a document's current state into a new one.", params: idParam, run: (a) => byId(a) && void duplicate(byId(a)!) },
    { id: "documents.star", label: "Star or unstar a document", group: "navigate", icon: Star, description: "Toggle a document's star.", params: idParam, run: (a) => byId(a) && void star(byId(a)!) },
    { id: "documents.trash", label: "Move a document to the trash", group: "navigate", icon: Trash2, danger: true, description: "Move a document to the trash; it can be restored.", params: idParam, run: (a) => byId(a) && void trash(byId(a)!) },
    { id: "documents.restore", label: "Restore a document", group: "navigate", icon: RotateCcw, description: "Bring a document back from the trash.", params: idParam, run: (a) => byId(a) && void restore(byId(a)!) },
    {
      id: "community.discord",
      label: "Join Discord community",
      group: "help",
      icon: MessageCircle,
      keywords: ["discord", "community", "chat", "support", "server", "help"],
      description: "Open the Thrivima Discord community server in a new tab.",
      run: () => {
        window.open(DISCORD_URL, "_blank", "noopener,noreferrer");
      },
    },
  ];
  useCommands("app", commands, [layout, projects.map((p) => `${p.id}:${p.name}:${p.count}`).join("|"), server, docs, language]);

  // After a view change the list is new: keyboard users start at its top.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    focusMainContentSoon({ onlyIfLost: true });
  }, [view]);

  // ---------------------------------------------------------------- layout

  // A phone leaves out what a guest can't open: a grey tab there says nothing when it is tapped.
  const navItems = (["recent", "shared", "starred"] as const).filter((k) => k !== "shared" || server || !phone).map((k) => (
    <NavItem
      key={k}
      icon={VIEW_ICON[k]}
      label={phone && k === "shared" ? t("home.view.sharedShort") : viewTitle(k)}
      current={view.kind === k}
      disabledReason={k === "shared" && !server ? t("common.needsServer") : undefined}
      onSelect={() => setView({ kind: k })}
    />
  ));
  const trashItem = <NavItem icon={Trash2} label={viewTitle("trash")} current={view.kind === "trash"} onSelect={() => setView({ kind: "trash" })} />;
  const hasCloudPlans = server && Boolean(cloud.openBilling);
  const startCards = (
    <section className="sh-home-start" aria-label={t("home.startSomething")}>
      {(phone ? START.filter((s) => s.kind !== "part_studio") : START).map((s) => {
        const isSample = s.kind === "sample" || s.kind === "organizer";
        const sampleTitle = isSample
          ? hasCloudPlans
            ? "Opens a new editable copy in your documents. Built-in samples don't count toward the free document limit."
            : "Opens a new editable copy in your documents."
          : undefined;
        return (
          <button key={s.kind} type="button" className="sh-start" title={sampleTitle} onClick={() => void create(s.kind)} disabled={!!creating} aria-busy={creating === s.kind || undefined}>
            <span className="sh-start-icon">
              <Icon icon={s.icon} size={20} tone="duo" />
            </span>
            <span className="sh-start-text">
              <span className="sh-start-head">
                <span className="sh-start-label">{startLabel(s.kind)}</span>
                {isSample && <span className="sh-start-tag">{phrase(hasCloudPlans ? "Free sample" : "Sample")}</span>}
              </span>
              <span className="sh-start-desc">{startDescription(s.kind)}</span>
            </span>
          </button>
        );
      })}
    </section>
  );

  /** A phone's own row: a part by hand, and a file where one can be brought in. New document stays the desktop's word for it. */
  const newRow = (
    <div className="sh-home-new">
      <Button variant="subtle" icon={Plus} loading={creating === "document"} onClick={() => void create("document")}>
        {t("home.newPart")}
      </Button>
      {!importReason && (
        <Button variant="subtle" icon={FileUp} onClick={() => importInput.current?.click()}>
          {t("common.import")}
        </Button>
      )}
    </div>
  );

  const rowFor = (d: HomeDoc) => (
    <DocRow
      key={d.id}
      doc={d}
      server={server}
      renaming={renaming === d.id}
      onRename={(name) => void rename(d, name)}
      onRenameEnd={() => setRenaming(null)}
      onStar={() => void star(d)}
      menu={() => menuFor(d)}
      onKeyDown={(e) => onCardKey(e, d)}
      onContextMenu={(e) => onCardMenu(e, d)}
    />
  );

  // A phone's simple view lists recent designs only; the welcome and the other views belong to the expert view.
  if (simple) {
    return (
      <>
      <SimpleHome
        header={header}
        busy={creating === "prompt"}
        onMake={make}
        room={room}
        onPlans={room?.plans && cloud.openBilling ? () => cloud.openBilling?.(go) : undefined}
        onExample={(id) => void openExample(id)}
        designs={docs}
        onRename={(d, name) => void rename(d, name)}
        onCopy={(d) => void duplicate(d)}
        onDelete={(d) => void trash(d)}
        hasDeleted={hasDeleted}
        failed={!!error}
        onRetry={refresh}
      />
      <DeletedSheet source={source} onChange={refresh} />
      </>
    );
  }

  return (
    <div className="dashboard sh-dashboard">
      {header}
      <div className="sh-home">
        <nav className="sh-home-nav" aria-label={t("home.documentsNav")}>
          {navItems}
          {narrow ? (
            server && <ProjectsMenu projects={projects} current={view.kind === "project" ? view.id : null} onOpen={(p) => setView({ kind: "project", id: p.id })} />
          ) : (
            <>
              <div className="sh-home-navhead">
                <span>{t("home.projects")}</span>
                {source.newProject && <NewProject source={source} onCreated={(p) => (refresh(), setView({ kind: "project", id: p.id }))} />}
              </div>
              {server ? (
                projects.map((p) => (
                  <NavItem
                    key={p.id}
                    icon={FolderOpen}
                    label={p.name}
                    count={p.count}
                    current={view.kind === "project" && view.id === p.id}
                    onSelect={() => setView({ kind: "project", id: p.id })}
                    onContextMenu={(e) => projectMenu(e, p)}
                  />
                ))
              ) : (
                <p className="sh-home-navnote">{t("home.projectsNote")}</p>
              )}
            </>
          )}
          {narrow ? (
            <>
              {trashItem}
              <a
                className="sh-home-navitem sh-home-discord-inline"
                href={DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t("home.discord")}
              >
                <DiscordMark size={16} className="sh-home-navicon" />
                <span className="sh-home-navlabel">Discord</span>
              </a>
            </>
          ) : (
            <div className="sh-home-navend">
              {trashItem}
              <a
                className="sh-home-discord"
                href={DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span className="sh-home-discord-icon">
                  <DiscordMark size={16} />
                </span>
                <span className="sh-home-discord-text">
                  <span className="sh-home-discord-title">
                    <span>{t("home.discord")}</span>
                    <Icon icon={ArrowUpRight} size={16} className="sh-home-discord-ext" />
                  </span>
                  <span className="sh-home-discord-desc">{t("home.discordDesc")}</span>
                </span>
              </a>
            </div>
          )}
          {navNote && !narrow && <div className="sh-home-navinfo">{navNote}</div>}
        </nav>
        <main className="sh-home-main" tabIndex={-1} data-sh-main="" aria-labelledby="sh-home-title">
          {/* A phone in the expert view: the way back, in words, before anything else. */}
          <ViewSwitch />
          {/* Phones (mobile-chat §4.8): making by describing comes first; with documents to reopen, the Start cards fold away. */}
          {phone && view.kind === "recent" && (
            <>
              <MakeCard busy={creating === "prompt"} blocked={!!creating && creating !== "prompt"} onMake={(p) => void make(p)} />
              {newRow}
              <details className="sh-start-more">
                <summary>
                  {t("home.moreWays")}
                  <Icon icon={ChevronDown} size={16} />
                </summary>
                {startCards}
              </details>
            </>
          )}
          {phone && (view.kind === "starred" || view.kind === "project") && newRow}
          <div className="sh-home-head">
            <h1 id="sh-home-title" className="sh-home-title">
              {title}
            </h1>
            <div className="sh-home-tools">
              {/* A phone sorts and re-lays only a list long enough to look through. */}
              {(!phone || (docs?.length ?? 0) > 4) && <><Segmented
                aria-label={t("home.layout")}
                iconOnly
                size={28}
                value={layout}
                onValueChange={(v) => setLayout(v as Layout)}
                options={[
                  { value: "grid", label: t("home.layoutCards"), icon: LayoutGrid },
                  { value: "list", label: t("home.layoutList"), icon: List },
                ]}
              />
              <Select
                aria-label={t("home.sort")}
                size={28}
                value={sort}
                onValueChange={(v) => setSort(v as Sort)}
                options={[
                  { value: "default", label: view.kind === "recent" && server ? t("home.sortOpened") : t("home.sortEdited") },
                  { value: "name", label: t("home.sortName") },
                ]}
                className="sh-home-sort"
              /></>}
              {!phone && view.kind !== "trash" && view.kind !== "shared" && (
                <Tooltip
                  content={t("home.newDocument")}
                  description={server ? t("home.newDocumentHintServer") : t("home.newDocumentHintLocal")}
                >
                  <Button variant="primary" icon={FilePlus2} loading={creating === "document"} onClick={() => void create("document")}>
                    {t("home.newDocument")}
                  </Button>
                </Tooltip>
              )}
              {!phone && view.kind !== "trash" && view.kind !== "shared" && (
                <Tooltip content={t("common.import")} description={importReason ?? t("home.importHint")}>
                  <Button variant="secondary" icon={FileUp} disabled={!!importReason} disabledReason={importReason ?? ""} onClick={() => importInput.current?.click()}>
                    {t("common.import")}
                  </Button>
                </Tooltip>
              )}
              <input ref={importInput} type="file" accept={IMPORT_ACCEPT} hidden aria-hidden="true" tabIndex={-1} onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (f) void importFile(f);
              }} />
            </div>
          </div>
          {view.kind === "recent" && !phone && startCards}
          {/* On a phone the heading above says it already. */}
          {view.kind === "recent" && !phone && <h2 className="sh-home-subtitle">{server ? t("home.sortOpened") : t("home.yourDocuments")}</h2>}
          {error && (
            <p className="sh-home-error" role="alert">
              {error}
            </p>
          )}
          {docs == null ? (
            <ul className={layout === "grid" ? "sh-home-grid" : "sh-home-list"} aria-busy="true" aria-label={t("home.loading")}>
              {[0, 1, 2, 3].map((i) => (
                <li key={i} className="sh-card-skeleton">
                  <Skeleton height={layout === "grid" ? 132 : 40} />
                </li>
              ))}
            </ul>
          ) : shown.length === 0 ? (
            <Empty view={view} server={server} phone={phone} onNew={() => void create("document")} onRecent={() => setView({ kind: "recent" })} />
          ) : (
            <ul className={layout === "grid" ? "sh-home-grid" : "sh-home-list"} aria-label={tn("home.listLabel", shown.length, { title })}>
              {shown.map((d) =>
                layout === "grid" ? (
                  <DocCard
                    key={d.id}
                    doc={d}
                    server={server}
                    renaming={renaming === d.id}
                    onRename={(name) => void rename(d, name)}
                    onRenameEnd={() => setRenaming(null)}
                    onStar={() => void star(d)}
                    menu={() => menuFor(d)}
                    onKeyDown={(e) => onCardKey(e, d)}
                    onContextMenu={(e) => onCardMenu(e, d)}
                  />
                ) : (
                  rowFor(d)
                ),
              )}
            </ul>
          )}
        </main>
      </div>
      {source.renameProject && (
        <RenameProject
          project={renamingProject}
          onClose={() => setRenamingProject(null)}
          onRename={async (p, name) => {
            await source.renameProject!(p, name);
            refresh();
          }}
        />
      )}
      {overlay}
    </div>
  );

  // A project's own menu (UX-B): open it, start a document in it, rename or delete it.
  function projectMenu(e: MouseEvent<HTMLElement>, p: HomeProject) {
    const reason = (x: string | null) => (x ? { disabled: true as const, disabledReason: x } : {});
    openShellContextMenu(
      e,
      contextMenuItems({
        actions: [
          { label: t("project.open"), icon: FolderOpen, onSelect: () => setView({ kind: "project", id: p.id }) },
          {
            label: t("project.newDocHere"),
            icon: FilePlus2,
            onSelect: () => {
              startNameTypeahead();
              void source.create("document", p.id).then(
                (m) => go(m.path),
                (err) => {
                  stopNameTypeahead();
                  failed("home.err.create", err);
                },
              );
            },
          },
        ],
        standard: [
          { label: t("project.rename"), icon: Pencil, ...reason(p.rename), onSelect: () => setRenamingProject(p) },
          { label: t("doc.copyName"), icon: Copy, onSelect: () => void copyAndSay(p.name, t("home.nameCopied")) },
          { kind: "separator" },
          { label: t("project.delete"), icon: Trash2, danger: true, ...reason(p.remove), onSelect: () => void deleteProject(p) },
        ],
      }),
      p.name,
    );
  }


  async function deleteProject(p: HomeProject) {
    // Deleting a project cannot be undone (plan 2.6.4), so it asks first.
    const ok = await confirmDialog({ title: t("project.deleteConfirm", { name: p.name }), description: t("project.deleteConfirmHint"), confirmLabel: t("project.delete"), destructive: true });
    if (!ok || !source.deleteProject) return;
    try {
      await source.deleteProject(p);
      if (view.kind === "project" && view.id === p.id) setView({ kind: "recent" });
      refresh();
    } catch (err) {
      failed("home.err.deleteProject", err);
    }
  }
}

/** Renaming a project: it has no inline place to type, so a small form in a dialog. */
function RenameProject({ project, onClose, onRename }: { project: HomeProject | null; onClose: () => void; onRename: (p: HomeProject, name: string) => Promise<void> }) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setName(project?.name ?? "");
    setError(null);
  }, [project]);
  return (
    <Dialog
      open={!!project}
      onOpenChange={(o) => !o && onClose()}
      title={t("project.renameTitle")}
      size={400}
      onSubmit={async () => {
        if (!project) return;
        if (!name.trim()) return setError(t("project.needsName"));
        setBusy(true);
        try {
          await onRename(project, name.trim());
          onClose();
        } catch (e) {
          setError(friendlyError(e));
        } finally {
          setBusy(false);
        }
      }}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" loading={busy}>
            {t("common.rename")}
          </Button>
        </>
      }
    >
      <Field label={t("project.name")} error={error ?? undefined}>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
      </Field>
    </Dialog>
  );
}

// ---------------------------------------------------------------- navigation

function NavItem({
  icon,
  label,
  count,
  current,
  disabledReason,
  onSelect,
  onContextMenu,
}: {
  icon: IconComponent;
  label: string;
  count?: number;
  current: boolean;
  disabledReason?: string;
  onSelect: () => void;
  onContextMenu?: (e: MouseEvent<HTMLElement>) => void;
}) {
  const button = (
    <button
      type="button"
      className="sh-home-navitem"
      aria-current={current ? "page" : undefined}
      aria-disabled={disabledReason ? true : undefined}
      onClick={disabledReason ? undefined : onSelect}
      onContextMenu={onContextMenu}
    >
      <Icon icon={icon} size={16} className="sh-home-navicon" />
      <span className="sh-home-navlabel">{label}</span>
      {count != null && <span className="sh-home-navcount num">{count}</span>}
    </button>
  );
  return disabledReason ? (
    <Tooltip content={disabledReason} side="right">
      {button}
    </Tooltip>
  ) : (
    button
  );
}

/** Below 900 px the projects fold into one menu in the navigation row. */
function ProjectsMenu({ projects, current, onOpen }: { projects: HomeProject[]; current: string | null; onOpen: (p: HomeProject) => void }) {
  const { t } = useI18n();
  const open = projects.find((p) => p.id === current);
  return (
    <Menu
      trigger={
        <Button variant="ghost" icon={FolderOpen} trailingIcon={ChevronDown} className={`sh-home-navmenu${open ? " is-current" : ""}`} aria-current={open ? "page" : undefined}>
          {open ? open.name : t("home.projects")}
        </Button>
      }
      items={() =>
        projects.length
          ? projects.map((p): MenuItem => ({ id: p.id, label: `${p.name} (${p.count})`, icon: FolderOpen, onSelect: () => onOpen(p) }))
          : [{ label: t("project.none"), icon: FolderOpen, disabled: true, disabledReason: t("project.noneHint"), onSelect: () => {} }]
      }
      label={t("home.projects")}
    />
  );
}

/** "+" beside Projects: a name field in a popover instead of a native prompt. */
function NewProject({ source, onCreated }: { source: HomeSource; onCreated: (p: HomeProject) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError(t("project.needsName"));
    setBusy(true);
    try {
      const p = await source.newProject!(name.trim());
      setOpen(false);
      setName("");
      setError(null);
      onCreated(p);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setError(null);
      }}
      label={t("project.new")}
      trigger={<IconButton label={t("project.new")} icon={FolderPlus} size={24} />}
    >
      <form className="sh-popover-form" onSubmit={submit}>
        <Field label={t("project.name")} error={error ?? undefined}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("project.placeholder")} autoFocus />
        </Field>
        <Button type="submit" variant="primary" loading={busy}>
          {t("project.create")}
        </Button>
      </form>
    </Popover>
  );
}

// ---------------------------------------------------------------- cards and rows

interface ItemProps {
  doc: HomeDoc;
  server: boolean;
  renaming: boolean;
  onRename: (name: string) => void;
  onRenameEnd: () => void;
  onStar: () => void;
  menu: () => MenuItem[];
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
}

/** "My designs · 2 min ago", or who shared it: one line that truncates, never a dangling separator. */
function Meta({ doc, server }: { doc: HomeDoc; server: boolean }) {
  const { t } = useI18n();
  const parts = [doc.trashed ? t("doc.inTrash") : null, server && !doc.owner ? doc.project?.name : null, doc.access ?? null].filter(Boolean);
  return (
    <span className="ui-card-meta sh-card-meta">
      {doc.owner && <Avatar name={doc.owner} size={20} title={t("doc.sharedBy", { name: doc.owner })} />}
      <span className="sh-card-meta-text">
        {doc.owner && <span>{doc.owner}</span>}
        {parts.map((p) => (
          <span key={p}>{p}</span>
        ))}
        <Tooltip content={absoluteTime(doc.updated)}>
          <span>{relativeTime(doc.updated)}</span>
        </Tooltip>
      </span>
    </span>
  );
}

function Name({ doc, renaming, onRename, onRenameEnd, className }: Pick<ItemProps, "doc" | "renaming" | "onRename" | "onRenameEnd"> & { className: string }) {
  const { t } = useI18n();
  if (renaming) {
    return (
      <InlineEdit
        className="sh-card-rename"
        value={doc.name}
        ariaLabel={t("doc.name")}
        editing
        maxLength={120}
        onCommit={(v) => v !== doc.name && onRename(v)}
        onEditingChange={(editing) => {
          if (editing) return;
          onRenameEnd();
          // Back on the card the rename started from.
          requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-doc-id="${CSS.escape(doc.id)}"] .${className}`)?.focus());
        }}
      />
    );
  }
  return (
    <a className={className} href={`#/${doc.path}`} draggable={false}>
      {doc.name}
    </a>
  );
}

function Actions({ doc, onStar, menu }: Pick<ItemProps, "doc" | "onStar" | "menu">) {
  const { t } = useI18n();
  // On a phone Star is in the menu, with its word; a starred design keeps its mark here.
  const phone = usePhone();
  return (
    <div className="sh-card-actions" data-starred={doc.starred ? "" : undefined}>
      {!doc.trashed && (!phone || doc.starred) && (
        <IconButton
          label={doc.starred ? t("doc.unstar") : t("doc.star")}
          description={doc.starred ? t("doc.unstarHint") : t("doc.starHint")}
          icon={Star}
          size={24}
          pressed={doc.starred}
          onClick={onStar}
          className="sh-card-star"
        />
      )}
      <Menu trigger={<IconButton label={t("doc.actionsFor", { name: doc.name })} icon={MoreHorizontal} size={24} />} items={menu} align="end" label={doc.name} />
    </div>
  );
}

function DocCard(p: ItemProps) {
  const { doc } = p;
  return (
    <Card as="li" padding="none" interactive className={`sh-card${doc.trashed ? " is-trashed" : ""}`} data-doc-id={doc.id} onKeyDown={p.onKeyDown} onContextMenu={p.onContextMenu}>
      <div className="ui-card-media sh-card-media">
        <DocCover thumbKey={doc.thumbKey} thumbUrl={doc.thumbUrl} thumbUpdatedAt={doc.thumbUpdatedAt} kinds={doc.kinds} />
      </div>
      <div className="ui-card-body sh-card-body">
        <Name doc={doc} renaming={p.renaming} onRename={p.onRename} onRenameEnd={p.onRenameEnd} className="ui-card-link ui-card-title sh-card-title" />
        <Meta doc={doc} server={p.server} />
      </div>
      <Actions doc={doc} onStar={p.onStar} menu={p.menu} />
    </Card>
  );
}

function DocRow(p: ItemProps) {
  const { doc } = p;
  return (
    <li className={`sh-row${doc.trashed ? " is-trashed" : ""}`} data-doc-id={doc.id} onKeyDown={p.onKeyDown} onContextMenu={p.onContextMenu}>
      <span className="sh-row-thumb">
        <DocCover thumbKey={doc.thumbKey} thumbUrl={doc.thumbUrl} thumbUpdatedAt={doc.thumbUpdatedAt} kinds={doc.kinds} compact />
      </span>
      <span className="sh-row-main">
        <Name doc={doc} renaming={p.renaming} onRename={p.onRename} onRenameEnd={p.onRenameEnd} className="sh-row-link" />
        <Meta doc={doc} server={p.server} />
      </span>
      <Actions doc={doc} onStar={p.onStar} menu={p.menu} />
    </li>
  );
}

// ---------------------------------------------------------------- empty states (SH-12)

function Empty({ view, server, phone, onNew, onRecent }: { view: HomeView; server: boolean; phone: boolean; onNew: () => void; onRecent: () => void }) {
  const { t } = useI18n();
  switch (view.kind) {
    case "recent":
      return (
        <EmptyState
          icon={FilePlus2}
          title={t(phone ? "empty.recentPhone" : "empty.recent")}
          description={t(phone ? "empty.recentPhoneHint" : server ? "empty.recentServer" : "empty.recentLocal")}
          className="sh-home-empty"
        />
      );
    case "shared":
      return <EmptyState icon={Users} title={t("empty.shared")} description={t("empty.sharedHint")} primary={{ label: t("empty.backToRecent"), icon: History, onClick: onRecent }} className="sh-home-empty" />;
    case "starred":
      return <EmptyState icon={Star} title={t("empty.starred")} description={t(phone ? "empty.starredPhoneHint" : "empty.starredHint")} primary={{ label: t("empty.backToRecent"), icon: History, onClick: onRecent }} className="sh-home-empty" />;
    case "trash":
      return <EmptyState icon={Trash2} title={t("empty.trash")} description={server ? t("empty.trashServer") : t("empty.trashLocal")} className="sh-home-empty" />;
    case "project":
      return <EmptyState icon={FolderOpen} title={t("empty.project")} description={t("empty.projectHint")} primary={{ label: t("home.newDocument"), icon: FilePlus2, onClick: onNew }} className="sh-home-empty" />;
  }
}

export { sameView };
