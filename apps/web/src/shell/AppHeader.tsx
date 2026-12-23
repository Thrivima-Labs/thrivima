/**
 * The 44 px header every page shares (plan W1 and W4): a start region
 * (brand, names, branch, save state, Undo and Redo), a centred search field
 * that opens the command palette, and an end region (people, Share, Export,
 * Help, account). Regions shrink with min-width: 0 and their contents
 * truncate, so nothing in the header wraps or pushes the page sideways.
 */
import { cloud } from "../cloud/registry";
import { phrase, tn } from "../i18n";
import { BookOpen, ChevronLeft, CircleHelp, Ellipsis, Files, GraduationCap, Keyboard, PartyPopper, Redo2, Search, Sparkles, Undo2, Users } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { commandBlockedReason } from "../learn/commandReady";
import { openHelp } from "../learn/help";
import { useUnreadCount } from "../collab/Notifications";
import { useBackCloses } from "./phone/back";
import { CoinButton } from "./phone/CoinButton";
import { type MoreRows, MoreSheet } from "./phone/MoreSheet";
import { ViewSwitch } from "./phone/ViewSwitch";
import { endGuest } from "./guest";
import { navigateHash } from "./router";
import {
  ariaKeyshortcuts,
  type Command,
  disabledOf,
  Icon,
  IconButton,
  type IconComponent,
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
  usePhone,
  useTablet,
} from "../ui";

export interface AppHeaderProps {
  start: ReactNode;
  /** Usually <HeaderSearch/>. */
  center?: ReactNode;
  end: ReactNode;
  /** Names the header landmark when a page has more than one ("Document"). */
  label?: string;
  /** Someone the server can count coins for is here: their balance shows, on servers that have coins. */
  coins?: boolean;
  /** A guest on a page that is not a design: a phone's bar has "Sign in" beside the coins, in words, as the simple view's has. */
  signIn?: boolean;
  /** What "Back to simple view" does besides, on a page that has no simple view of its own. */
  onSimple?: () => void;
  /** The phone's simple view: only `start`, the coins and ⋯ show, and ⋯ opens these rows. */
  simple?: MoreRows & { /** Guests at home: "Sign in" beside the coins. */ signIn?: boolean };
}

export function AppHeader(props: AppHeaderProps) {
  return props.simple ? <SimpleHeader {...props} simple={props.simple} /> : <FullHeader {...props} />;
}

/**
 * The header of the simple view (docs/design/mobile-chat.md §7): where you are at the left, and a right corner that is
 * the same on every screen, the coins and then ⋯.
 */
function SimpleHeader({ start, label, coins, simple: { signIn, ...rows } }: AppHeaderProps & { simple: NonNullable<AppHeaderProps["simple"]> }) {
  const Corner = rows.account ? AccountMore : SimpleMore;
  return (
    <header className="sh-header is-compact is-simple" aria-label={phrase(label)}>
      <div className="sh-header-start">{start}</div>
      {signIn && (
        <button type="button" className="sh-simple-signin" onClick={() => endGuest()}>
          {phrase("Sign in")}
        </button>
      )}
      {coins && <CoinButton />}
      <Corner {...rows} />
    </header>
  );
}

/** When a header went away with its Menu open. */
let leftOpen = -Infinity;
/** The next page's header is there in the same moment; anything later is another visit. */
const CARRY_MS = 1000;

/**
 * ⋯ and the Menu it opens. Unread notifications are a dot on it, and in its name. A page that is loading has it too, and
 * is soon replaced by the page itself, with a header of its own: a Menu opened by then stays open there.
 */
function SimpleMore({ unread = 0, onRead, ...rows }: MoreRows & { unread?: number; onRead?: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [carried, setCarried] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const isOpen = useRef(open);
  isOpen.current = open;
  useEffect(() => {
    if (performance.now() - leftOpen < CARRY_MS) {
      // The Menu gives focus back to what had it, and the button that did is gone.
      button.current?.focus({ preventScroll: true });
      setCarried(true);
      setOpen(true);
    }
    leftOpen = -Infinity;
    return () => {
      if (isOpen.current) leftOpen = performance.now();
    };
  }, []);
  const name = t("header.moreActions");
  return (
    <>
      <IconButton
        ref={button}
        className={unread > 0 ? "sh-header-more has-news" : "sh-header-more"}
        label={unread > 0 ? `${name}, ${tn("header.newNotifications", unread)}` : name}
        icon={Ellipsis}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (setCarried(false), setOpen(true))}
      />
      <MoreSheet {...rows} unread={unread} onRead={onRead} open={open} onOpenChange={setOpen} still={carried} />
    </>
  );
}

/** Only an account has notifications to count. */
function AccountMore(rows: MoreRows) {
  const { count, poll } = useUnreadCount();
  return <SimpleMore {...rows} unread={count} onRead={() => void poll()} />;
}

/** Where you are in the simple view: the way back to your designs, and the page's name. A design's name changes at a tap. */
export function SimplePlace({ name, note, onRename, children }: { name?: string; /** A second, quieter line ("View only"). */ note?: string; onRename?: () => void; children?: ReactNode }) {
  const words = (
    <>
      <span>{name}</span>
      {note && <span className="sh-simple-note">{phrase(note)}</span>}
    </>
  );
  return (
    <span className="sh-simple-doc">
      <a className="sh-simple-back" href="#/" aria-label={phrase("Your designs")}>
        <ChevronLeft size={24} aria-hidden="true" />
      </a>
      {name == null ? null : onRename ? (
        <button type="button" className="sh-simple-name" aria-description={phrase("Change name")} onClick={onRename}>
          {words}
        </button>
      ) : (
        <span className="sh-simple-name">{words}</span>
      )}
      {children}
    </span>
  );
}

function FullHeader({ start, center, end, label, coins, signIn, onSimple }: AppHeaderProps) {
  const ref = useRef<HTMLElement>(null);
  const compact = useCompact();
  const tablet = useTablet();
  useWindowCentred(ref, compact);
  if (compact) return <CompactHeader start={start} center={center} end={end} label={label} coins={coins} signIn={signIn} onSimple={onSimple} tablet={tablet} />;
  return (
    <header ref={ref} className="sh-header" aria-label={phrase(label)}>
      <div className="sh-header-start">{start}</div>
      <div className="sh-header-center">{center}</div>
      <div className="sh-header-end">
        {coins && <CoinButton short />}
        {end}
      </div>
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
 * The phone header (mobile pass): the start (Back, the name, Undo) stays in
 * the bar; the search and the end move into a "More actions" panel under it,
 * where every row has its words (a tablet keeps the primary action, Share, in
 * the bar). The same
 * elements, not copies, so their menus, names and e2e hooks are unchanged.
 * Outside presses and Esc close it; presses in the menus it opens do not.
 */
function CompactHeader({ start, center, end, label, coins, signIn, onSimple, tablet }: AppHeaderProps & { tablet?: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = `sh-header-more-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  useBackCloses(open && !tablet, () => setOpen(false));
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
    <header className={["sh-header", "is-compact", tablet && "is-tablet"].filter(Boolean).join(" ")} aria-label={phrase(label)}>
      <div className="sh-header-start">{start}</div>
      <div
        id={panelId}
        ref={panelRef}
        className={["sh-header-end", "sh-header-overflow", open && "is-open"].filter(Boolean).join(" ")}
        // What opens over the page or changes it (the simple view, Export, a new name, the search) leaves no panel behind it.
        onClick={(e) => (e.target as Element).closest?.(".sh-view-switch, .sh-export:not([aria-haspopup=menu]), .sh-panel-go, .sh-nav-panel a") && setOpen(false)}
      >
        <ViewSwitch onSimple={onSimple} />
        {center}
        {end}
      </div>
      {signIn && !tablet && (
        <button type="button" className="sh-simple-signin" onClick={() => endGuest()}>
          {phrase("Sign in")}
        </button>
      )}
      {coins && <CoinButton short={tablet} />}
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
export function ShellNav({ items, children }: { items: { label: string; href: string; current?: boolean }[]; children?: ReactNode }) {
  const { t } = useI18n();
  return (
    <nav className="sh-nav" aria-label={t("header.mainNav")}>
      {items.map((i) => (
        <a key={i.href} className="sh-nav-link" href={i.href} aria-current={i.current ? "page" : undefined}>
          {i.label}
        </a>
      ))}
      {children}
    </nav>
  );
}

const PAGE_ICON: Record<string, IconComponent> = { "#/": Files, "#/learn": GraduationCap, "#/team": Users };

/** The same links as rows of a phone's ⋯ panel in the expert view, where the coins have their room in the bar (styles/shell.css). The page you are on is not one of them. */
export function PanelNav({ items }: Parameters<typeof ShellNav>[0]) {
  if (!usePhone()) return null;
  return (
    <div className="sh-nav-panel">
      {items.filter((i) => !i.current).map((i) => (
        <a key={i.href} href={i.href}>
          <Icon icon={PAGE_ICON[i.href] ?? Files} size={20} />
          {i.label}
        </a>
      ))}
    </div>
  );
}

/** At 1280 px and wider a search field; narrower, an icon (plan section 2.2, responsive rules). */
export function HeaderSearch({ onOpen, placeholder, compact = false }: { onOpen: () => void; /** Defaults to "Search commands…" in the interface language. */ placeholder?: string; /** Always the icon: the verdict band has the centre. */ compact?: boolean }) {
  const { t } = useI18n();
  const wide = useMediaQuery("(min-width: 1280px)");
  const phone = usePhone();
  if (!wide || compact) return <IconButton label={phone ? phrase("Search") : t("header.searchCommands")} icon={Search} shortcut="Mod+K" className={phone ? "sh-panel-go" : undefined} onClick={onOpen} />;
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
export function ConnChip({ status, unsaved = [], quiet = false }: { status: ConnStatus; /** Work open on screen that the document does not hold yet ("Sketch 1"): the chip must not say "Saved" (F1). */ unsaved?: readonly string[]; /** A phone's header: only what needs a person is seen, and in words; the rest is said to screen readers. */ quiet?: boolean }) {
  const { t, tn } = useI18n();
  const c = CONN[status];
  // Saving is still a live connection: e2e waits for `.conn.live`.
  const cls = status === "saving" ? "live saving" : status;
  if (unsaved.length && status !== "offline" && status !== "connecting") {
    const what = unsaved.length === 1 ? unsaved[0] : tn("conn.sketches", unsaved.length);
    return (
      <Tooltip content={t("conn.unsavedTip", { what })}>
        <span className={`conn ${cls} sh-conn is-unsaved${quiet ? " is-worded" : ""}`}>
          <StatusDot tone="warning" label={quiet ? phrase("Not saved") : t("conn.unsaved")} />
        </span>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={t(`conn.${status}Tip`)}>
      <span className={`conn ${cls} sh-conn${quiet ? (status === "offline" ? " is-worded" : " ui-sr-only") : ""}`}>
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
  const phone = usePhone();
  const items = (): MenuItem[] => {
    // A phone has no F1 and no Ctrl K, its search is a row of the same panel, and the chat is on the page: what is left is Learn.
    if (phone)
      return [
        { label: t("help.basics"), icon: BookOpen, onSelect: () => openHelp("guide:basics") },
        { label: t("help.learn"), icon: GraduationCap, onSelect: () => openHelp("") },
        ...(onReplayWelcome ? [{ label: t("help.welcome"), icon: PartyPopper, onSelect: onReplayWelcome }] : []),
      ];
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
