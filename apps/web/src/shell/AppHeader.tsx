/**
 * The 44 px header every page shares (plan W1 and W4): a start region
 * (brand, names, branch, save state, Undo and Redo), a centred search field
 * that opens the command palette, and an end region (people, Share, Export,
 * Help, account). Regions shrink with min-width: 0 and their contents
 * truncate, so nothing in the header wraps or pushes the page sideways.
 */
import { cloud } from "../cloud/registry";
import { phrase } from "../i18n";
import { BookOpen, CircleHelp, Ellipsis, GraduationCap, Keyboard, PartyPopper, Redo2, Search, Sparkles, Undo2 } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { commandBlockedReason } from "../learn/commandReady";
import { openHelp } from "../learn/help";
import { navigateHash } from "./router";
import {
  ariaKeyshortcuts,
  type Command,
  disabledOf,
  IconButton,
  Kbd,
  Logo,
  Menu,
  type MenuItem,
  registry,
  runCommand,
  StatusDot,
  type StatusDotTone,
  Tooltip,
  useCommandEnabled,
  useCommandList,
  useCompact,
  useMediaQuery,
  useTablet,
} from "../ui";

export interface AppHeaderProps {
  start: ReactNode;
  /** Usually <HeaderSearch/>. */
  center?: ReactNode;
  end: ReactNode;
  /** Names the header landmark when a page has more than one ("Document"). */
  label?: string;
}

export function AppHeader({ start, center, end, label }: AppHeaderProps) {
  const ref = useRef<HTMLElement>(null);
  const compact = useCompact();
  const tablet = useTablet();
  useWindowCentred(ref, compact);
  if (compact) return <CompactHeader start={start} center={center} end={end} label={label} tablet={tablet} />;
  return (
    <header ref={ref} className="sh-header" aria-label={label}>
      <div className="sh-header-start">{start}</div>
      <div className="sh-header-center">{center}</div>
      <div className="sh-header-end">{end}</div>
    </header>
  );
}

/**
 * W1 centres the search on the window. Flexbox can only centre it in the gap
 * between the two sides, which are rarely the same width, so this moves it to
 * the window's centre when the gap allows, and as near as it allows when not.
 * It writes a CSS variable, never React state: resizing re-renders nothing.
 */
function useWindowCentred(ref: RefObject<HTMLElement | null>, off = false) {
  useLayoutEffect(() => {
    if (off) return;
    const header = ref.current;
    const center = header?.querySelector<HTMLElement>(":scope > .sh-header-center");
    if (!header || !center) return;
    const update = () => {
      const item = center.firstElementChild as HTMLElement | null;
      if (!item) return;
      const h = header.getBoundingClientRect();
      const c = center.getBoundingClientRect();
      const w = item.offsetWidth;
      const pad = getComputedStyle(center);
      const lo = c.left + parseFloat(pad.paddingLeft);
      const hi = c.right - parseFloat(pad.paddingRight) - w;
      const natural = c.left + (c.width - w) / 2;
      const wanted = h.left + h.width / 2 - w / 2;
      const shift = hi < lo ? 0 : Math.min(Math.max(wanted, lo), hi) - natural;
      center.style.setProperty("--sh-center-shift", `${Math.round(shift)}px`);
    };
    // The sides change width with names, branches and people; the search with the breakpoint.
    const ro = new ResizeObserver(update);
    ro.observe(header);
    for (const el of header.children) ro.observe(el);
    if (center.firstElementChild) ro.observe(center.firstElementChild);
    update();
    return () => ro.disconnect();
  }, [ref, off]);
}

/**
 * The phone header (mobile pass): the start (brand, name, branch, save state)
 * and the end's primary action (Share) stay in the bar; the search and the
 * rest of the end move into a "More actions" panel under it. The same
 * elements, not copies, so their menus, names and e2e hooks are unchanged.
 * Outside presses and Esc close it; presses in the menus it opens do not.
 */
function CompactHeader({ start, center, end, label, tablet }: AppHeaderProps & { tablet?: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = `sh-header-more-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || panelRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
      // A menu, popover or dialog opened from the panel is portalled outside it.
      if (t.closest?.('[role="menu"], [role="dialog"], [role="listbox"], [data-radix-popper-content-wrapper], .ui-popover, .ui-menu')) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (!panelRef.current?.contains(document.activeElement) && document.activeElement !== buttonRef.current) return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <header className={["sh-header", "is-compact", tablet && "is-tablet"].filter(Boolean).join(" ")} aria-label={label}>
      <div className="sh-header-start">{start}</div>
      <div id={panelId} ref={panelRef} className={["sh-header-end", "sh-header-overflow", open && "is-open"].filter(Boolean).join(" ")}>
        {center}
        {end}
      </div>
      <IconButton ref={buttonRef} className="sh-header-more" label={t("header.moreActions")} icon={Ellipsis} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)} />
    </header>
  );
}

/** The logo, a link to the documents list; `wordmark` adds the product name (dashboards). */
export function Brand({ wordmark = false }: { wordmark?: boolean }) {
  const { t } = useI18n();
  return (
    <Tooltip content={t("header.allDocuments")}>
      <a
        className="sh-brand"
        href="#/"
        aria-label={wordmark ? undefined : t("header.allDocuments")}
        onClick={(e) => {
          if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          if (cloud.isBillingReturnPath?.(window.location.pathname)) {
            e.preventDefault();
            navigateHash("");
          }
        }}
      >
        <Logo />
        {wordmark && <span className="sh-brand-word">{phrase("Thrivima")}</span>}
      </a>
    </Tooltip>
  );
}

/** The page links of the dashboard and Learn header (plan W4); the current page is marked, not just tinted. */
export function ShellNav({ items }: { items: { label: string; href: string; current?: boolean }[] }) {
  const { t } = useI18n();
  return (
    <nav className="sh-nav" aria-label={t("header.mainNav")}>
      {items.map((i) => (
        <a key={i.href} className="sh-nav-link" href={i.href} aria-current={i.current ? "page" : undefined}>
          {i.label}
        </a>
      ))}
    </nav>
  );
}

/** At 1280 px and wider a search field; narrower, an icon (plan section 2.2, responsive rules). */
export function HeaderSearch({ onOpen, placeholder, compact = false }: { onOpen: () => void; /** Defaults to "Search commands…" in the interface language. */ placeholder?: string; /** Always the icon: the verdict band has the centre. */ compact?: boolean }) {
  const { t } = useI18n();
  const wide = useMediaQuery("(min-width: 1280px)");
  if (!wide || compact) return <IconButton label={t("header.searchCommands")} icon={Search} shortcut="Mod+K" onClick={onOpen} />;
  return (
    // Named by the words it shows (WCAG 2.5.3, label in name): an aria-label would differ from what a voice user reads out.
    <button type="button" className="sh-search" aria-keyshortcuts={ariaKeyshortcuts("Mod+K")} onClick={onOpen}>
      <Search className="sh-search-icon" size={16} aria-hidden="true" />
      <span className="sh-search-text">{placeholder ?? t("header.searchPlaceholder")}</span>
      <span aria-hidden="true">
        <Kbd shortcut="Mod+K" className="sh-search-kbd" />
      </span>
    </button>
  );
}

export type ConnStatus = "local" | "connecting" | "live" | "offline" | "saving";

const CONN: Record<ConnStatus, { tone: StatusDotTone; pulse?: boolean }> = {
  live: { tone: "success" },
  saving: { tone: "accent", pulse: true },
  connecting: { tone: "accent", pulse: true },
  offline: { tone: "warning" },
  local: { tone: "neutral" },
};

/**
 * Save and connection state in one chip. It keeps the e2e classes
 * `conn live|connecting|offline|local` (plan section 4.3).
 */
export function ConnChip({ status, unsaved = [] }: { status: ConnStatus; /** Work open on screen that the document does not hold yet ("Sketch 1"): the chip must not say "Saved" (F1). */ unsaved?: readonly string[] }) {
  const { t, tn } = useI18n();
  const c = CONN[status];
  // Saving is still a live connection: e2e waits for `.conn.live`.
  const cls = status === "saving" ? "live saving" : status;
  if (unsaved.length && status !== "offline" && status !== "connecting") {
    const what = unsaved.length === 1 ? unsaved[0] : tn("conn.sketches", unsaved.length);
    return (
      <Tooltip content={t("conn.unsavedTip", { what })}>
        <span className={`conn ${cls} sh-conn is-unsaved`}>
          <StatusDot tone="warning" label={t("conn.unsaved")} />
        </span>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={t(`conn.${status}Tip`)}>
      <span className={`conn ${cls} sh-conn`}>
        <StatusDot tone={c.tone} label={t(`conn.${status}`)} pulse={c.pulse} />
      </span>
    </Tooltip>
  );
}

// Module-level so useCommandList's memo keeps them.
const isUndo = (c: Command) => c.id === "edit.undo";
const isRedo = (c: Command) => c.id === "edit.redo";

/**
 * Undo and Redo act on the innermost scope (D-19): a sketch step while a
 * sketch is open, else the dialog, the tab, then the document. When that
 * scope says what it will undo ("Undo: Fillet radius"), the tooltip shows it.
 * `only` draws one of them: a phone keeps Undo in its bar and Redo under More.
 */
export function UndoRedo({ only }: { only?: "undo" | "redo" } = {}) {
  const { t, phrase } = useI18n();
  const [undo] = useCommandList(isUndo);
  const [redo] = useCommandList(isRedo);
  const canUndo = useCommandEnabled("edit.undo");
  const canRedo = useCommandEnabled("edit.redo");
  // The command's label is "Undo" unless the scope names the step ("Undo: Fillet radius").
  const detail = (c: Command | undefined, plain: string) => (c && c.label !== plain && c.label !== phrase(plain) ? c.label : undefined);
  return (
    <span className="sh-undo-redo">
      {only !== "redo" && <IconButton label={t("edit.undo")} icon={Undo2} shortcut="Mod+Z" description={detail(undo, "Undo")} disabled={!canUndo} disabledReason={t("edit.nothingToUndo")} onClick={() => runCommand("edit.undo")} />}
      {only !== "undo" && <IconButton label={t("edit.redo")} icon={Redo2} shortcut="Mod+Shift+Z" description={detail(redo, "Redo")} disabled={!canRedo} disabledReason={t("edit.nothingToRedo")} onClick={() => runCommand("edit.redo")} />}
    </span>
  );
}

/**
 * Help: the active tool's help (F1, whichever scope defines it), the
 * assistant, the shortcuts sheet, the palette and Learn. Each entry runs a
 * registered command (C4), so this menu works on every page and an entry
 * that can't run here says why. In a document, Learn's pages open in the
 * Help panel beside the work.
 */
export function HelpMenu({ onReplayWelcome }: { onReplayWelcome?: () => void } = {}) {
  const { t } = useI18n();
  const items = (): MenuItem[] => {
    const help = registry.resolve("app.help");
    const assistant = commandBlockedReason("panel.assistant", t("help.assistantNeedsDoc"));
    return [
      // A tool's own help ("Help: Fillet") keeps its command label; the plain entry is translated.
      { label: help && help.label !== "Help" ? help.label : t("help.help"), icon: CircleHelp, shortcut: "F1", onSelect: () => (runCommand("app.help") ? undefined : openHelp("")) },
      { label: t("help.assistant"), icon: Sparkles, onSelect: () => void runCommand("panel.assistant"), ...disabledOf({ disabled: !!assistant, disabledReason: assistant ?? undefined }) },
      { label: t("help.shortcuts"), icon: Keyboard, shortcut: "?", onSelect: () => void runCommand("app.shortcuts") },
      { label: t("help.findCommand"), icon: Search, shortcut: "Mod+K", onSelect: () => void runCommand("app.palette") },
      { kind: "separator" },
      { label: t("help.learn"), icon: GraduationCap, onSelect: () => openHelp("") },
      { label: t("help.basics"), icon: BookOpen, onSelect: () => openHelp("guide:basics") },
      ...(onReplayWelcome ? [{ label: t("help.welcome"), icon: PartyPopper, onSelect: onReplayWelcome }] : []),
    ];
  };
  return <Menu trigger={<IconButton label={t("help.help")} icon={CircleHelp} />} items={items} align="end" label={t("help.help")} />;
}
