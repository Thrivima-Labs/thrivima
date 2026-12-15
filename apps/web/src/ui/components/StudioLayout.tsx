/**
 * StudioLayout (plan section 2.5, W2): the frame of a modelling tab. A 40 px
 * toolbar row, a body with an optional left dock, the canvas and an optional
 * right side (DockHost and DockRail), and a 24 px status row.
 *
 * Emits the e2e classes .studio, .studio-toolbar, .studio-body, .studio-tree,
 * .studio-view and .studio-status. The canvas slot is position: relative, so
 * FloatingPanel and canvas islands position themselves inside it.
 */
import { phrase } from "../../i18n";
import { ChevronDown, ChevronUp, SlidersHorizontal } from "lucide-react";
import { isValidElement, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePhoneChatCover } from "../../ai/phoneChat";
import { coverLift } from "../../viewport/phoneFraming";
import { DockTopContext, StudioNavContext } from "../dock/DockTop";
import { ResizableDock } from "../dock/ResizableDock";
import { announceSheet, onOtherSheet } from "../dock/sheets";
import { useCompact, usePhone } from "../lib/media";
import { BottomSheet, openingSnap, type SheetSnap } from "./BottomSheet";
import { IconButton } from "./IconButton";
import { MyToolsBar, ToolbarGrip } from "../layout/LayoutBars";
import { isVertical, useScreenLayout } from "../layout/screenLayout";
import { ToolbarModeContext } from "./Toolbar";
import "./StudioLayout.css";

export interface StudioLayoutProps {
  toolbar: ReactNode;
  /** The left dock (usually a ResizableDock with the feature tree). */
  left?: ReactNode;
  canvas: ReactNode;
  /** Right of the canvas: DockHost and DockRail. */
  right?: ReactNode;
  status: ReactNode;
  /** Under the toolbar's bottom edge: a 2 px rebuild bar (ProgressBar). */
  progress?: ReactNode;
  className?: string;
  /**
   * Phones only (docs/design/mobile-chat.md §4.5). "rows" (the default) keeps
   * the tool row and the status row. "chip" drops the tool row and the
   * progress bar and floats the status over the canvas's bottom-left corner
   * as a chip (still `.studio-status`), above the phone chat's cover.
   */
  phoneChrome?: "rows" | "chip";
  /**
   * Phones only, for a plain right panel: false leaves its sheet out (a Drawing with nothing selected); "open"
   * shows it raised, for a command that asks for it (the Drawing's Sheet properties).
   */
  phoneSheet?: boolean | "open";
  /**
   * Phones only: the "open" request is over, so the owner clears it and asking again raises the sheet. Called when
   * the sheet drops to peek (dragged, tapped or under a dialog; it stays there), is pulled away past peek, or
   * another phone sheet takes its place (it goes, unless something else is selected).
   */
  onPhoneSheetAway?: () => void;
  /**
   * Compact screens (phones & tablets): keeps the toolbar pinned and non-collapsible
   * (e.g., while a sketch is open so sketch tools stay in view).
   */
  toolbarPinned?: boolean;
}

/** The chip's left edge, CSS px: clear of the corner triad (viewport/triad.ts, 72 px at 4 px). Kept in step with partstudio/phone.css. */
const CHIP_LEFT = 84;

export function StudioLayout({ toolbar, left, canvas, right, status, progress, className, phoneChrome = "rows", phoneSheet = true, onPhoneSheetAway, toolbarPinned = false }: StudioLayoutProps) {
  const phone = usePhone();
  const compact = useCompact();
  const chip = phone && phoneChrome === "chip";
  // Phone chip mode: toolbar slides down as an overlay drawer on demand; stays retracted at rest so the canvas has max height.
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Tablet / phone-rows mode: toolbar starts visible and can slide up out of the way for extra canvas real estate.
  const [toolbarCollapsed, setToolbarCollapsed] = useState(false);
  const canCollapseRow = compact && !chip && !toolbarPinned;
  const rowCollapsed = canCollapseRow && toolbarCollapsed;
  useEffect(() => {
    if (!chip) setDrawerOpen(false);
  }, [chip]);
  useEffect(() => {
    if (toolbarPinned) setToolbarCollapsed(false);
  }, [toolbarPinned]);
  useEffect(() => (drawerOpen ? onOtherSheet("ui-studio-drawer", () => setDrawerOpen(false)) : undefined), [drawerOpen]);
  useEffect(() => {
    if (drawerOpen) announceSheet("ui-studio-drawer", "sheet");
  }, [drawerOpen]);

  // Swipe gesture on the pull-down pill or drawer handle.
  const swipeY = useRef<number | null>(null);
  const onPullDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button === 0) swipeY.current = e.clientY;
  };
  const onPullUp = (e: ReactPointerEvent<HTMLButtonElement>, want: "open" | "close") => {
    const start = swipeY.current;
    swipeY.current = null;
    if (start == null) return;
    const dy = e.clientY - start;
    if (want === "open" && dy > 20) {
      if (chip) setDrawerOpen(true);
      else setToolbarCollapsed(false);
    } else if (want === "close" && dy < -20) {
      setDrawerOpen(false);
    }
  };
  const onDrawerClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const btn = (e.target as HTMLElement).closest("button");
    if (!btn || btn.classList.contains("ui-studio-drawer-close")) return;
    // Buttons that open a menu/popover stay open while the user picks from the menu; direct tool clicks retract the drawer.
    if (btn.getAttribute("aria-haspopup")) return;
    if (btn.getAttribute("aria-disabled") === "true") return;
    requestAnimationFrame(() => setDrawerOpen(false));
  };
  const onDrawerKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      setDrawerOpen(false);
    }
  };

  // A dock (a component) handles phones itself; a plain element is a fixed side panel.
  const plain = phone && isValidElement(right) && typeof right.type === "string";
  // A requested sheet that dropped to peek stays there after its request ends; anything asked for later replaces this.
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (phoneSheet !== false || !plain) setHeld(false);
  }, [phoneSheet, plain]);
  const sheet = plain && (phoneSheet !== false || held);
  // The chip stands on the chat's status line or half sheet where they cover its corner; written straight to the DOM.
  const cover = usePhoneChatCover();
  const view = useRef<HTMLElement>(null);
  const chipRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const v = view.current;
    if (chip && v) chipRef.current?.style.setProperty("--studio-chip-lift", `${coverLift(v.getBoundingClientRect(), cover, CHIP_LEFT, CHIP_LEFT + 1)}px`);
  }, [chip, cover]);
  // The person's layout (Preferences → Layout); phones and tablets keep the top layout that fits them.
  const layout = useScreenLayout();
  const place = compact ? "top" : layout.toolbar;
  const vertical = isVertical(place);
  const iconsOnly = !compact && (layout.iconsOnly || vertical);
  const mode = useMemo(() => ({ vertical, iconsOnly, scrollable: compact }), [vertical, iconsOnly, compact]);
  // In a document, the navigator tops the left dock; a studio with no dock of its own (a BOM) gets one for it.
  const nav = useContext(StudioNavContext);
  const leftDock = nav != null ? (left ?? <ResizableDock side="left" label="Document" persistKey="doc.nav" collapsible defaultWidth={240} minWidth={200}>{null}</ResizableDock>) : left;
  return (
    <div className={["studio", "ui-studio", className].filter(Boolean).join(" ")} data-toolbar={place} data-drawer-open={drawerOpen ? "" : undefined}>
      {!chip && (
        <div className={`studio-toolbar ui-studio-toolbar${rowCollapsed ? " is-collapsed" : ""}`} hidden={rowCollapsed || undefined}>
          {!compact && <ToolbarGrip />}
          <ToolbarModeContext.Provider value={mode}>{toolbar}</ToolbarModeContext.Provider>
          {canCollapseRow && (
            <IconButton
              className="ui-studio-tb-toggle"
              label="Hide toolbar"
              icon={ChevronUp}
              onClick={() => setToolbarCollapsed(true)}
            />
          )}
          {progress != null && <div className="ui-studio-progress">{progress}</div>}
        </div>
      )}
      <div className="studio-body ui-studio-body">
        {leftDock != null && (
          <div className="studio-tree ui-studio-left">
            <DockTopContext.Provider value={nav}>{leftDock}</DockTopContext.Provider>
          </div>
        )}
        <main ref={view} className="studio-view ui-studio-view">
          {canvas}
          {!compact && <MyToolsBar />}
          {((chip && !drawerOpen) || rowCollapsed) && (
            <button
              type="button"
              className="ui-studio-pull"
              aria-label={phrase("Show toolbar")}
              aria-expanded={false}
              data-island-avoid=""
              onPointerDown={onPullDown}
              onPointerUp={(e) => onPullUp(e, "open")}
              onClick={() => (chip ? setDrawerOpen(true) : setToolbarCollapsed(false))}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span>{phrase("Toolbar")}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          )}
          {chip && drawerOpen && (
            <div className="ui-studio-drawer" role="region" aria-label={phrase("Quick toolbar")} onClick={onDrawerClick} onKeyDown={onDrawerKey}>
              <div className="ui-studio-drawer-row">
                <ToolbarModeContext.Provider value={mode}>{toolbar}</ToolbarModeContext.Provider>
              </div>
              <button
                type="button"
                className="ui-studio-drawer-close"
                aria-label={phrase("Hide toolbar")}
                onPointerDown={onPullDown}
                onPointerUp={(e) => onPullUp(e, "close")}
                onClick={() => setDrawerOpen(false)}
              >
                <span className="ui-studio-drawer-grip" aria-hidden="true" />
              </button>
            </div>
          )}
          {chip && <div ref={chipRef} className="studio-status ui-studio-status is-chip">{status}</div>}
        </main>
        {right != null && !plain && <div className="ui-studio-right">{right}</div>}
        {sheet && (
          <SidePanelSheet
            open={phoneSheet === "open"}
            onPeek={() => {
              setHeld(true);
              onPhoneSheetAway?.();
            }}
            onAway={() => {
              setHeld(false);
              onPhoneSheetAway?.();
            }}
          >
            {right}
          </SidePanelSheet>
        )}
      </div>
      {!chip && <div className="studio-status ui-studio-status">{status}</div>}
    </div>
  );
}

/**
 * The right side panel as a phone sheet: it never closes, it goes back to peek, and peeks when a dialog or another
 * sheet opens (sheets.ts). `open` raises it, from where it rests or as it appears. `onPeek` says a raised request
 * came down to peek; `onAway` says it was pulled away or another sheet took over.
 */
function SidePanelSheet({ open, onPeek, onAway, children }: { open: boolean; onPeek: () => void; onAway: () => void; children: ReactNode }) {
  const [snap, setSnap] = useState<SheetSnap>(() => (open ? openingSnap() : "peek"));
  // The bus listener is added once; it reads the latest props through here.
  const latest = useRef({ open, onPeek, onAway });
  latest.current = { open, onPeek, onAway };
  const id = "ui-studio-side-sheet";
  useEffect(() => {
    if (open) setSnap((s) => (s === "peek" ? openingSnap() : s));
  }, [open]);
  useEffect(() => {
    if (snap !== "peek") announceSheet(id);
  }, [snap]);
  // A request left standing at peek would make asking again change nothing: it ends here, and the sheet stays.
  const toSnap = (s: SheetSnap) => {
    setSnap(s);
    if (s === "peek" && latest.current.open) latest.current.onPeek();
  };
  const putAway = () => {
    setSnap("peek");
    latest.current.onAway();
  };
  // A dialog only drops the sheet to peek, so the dialog and the model stay in view; another sheet takes its place.
  useEffect(() => onOtherSheet(id, (kind) => (kind === "dialog" ? toSnap("peek") : putAway())), []);
  return (
    <BottomSheet label="Properties" className="ui-studio-sheet" snap={snap} onSnapChange={toSnap} onDismiss={putAway}>
      {children}
    </BottomSheet>
  );
}
