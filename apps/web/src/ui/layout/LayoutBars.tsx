/**
 * The two movable bars of the screen layout (screenLayout.ts):
 *
 * - ToolbarGrip, at the start of a studio's main toolbar: drag it to an edge
 *   of the studio and the toolbar moves there; click it for the same choice
 *   as a menu (keyboard and touch).
 * - MyToolsBar: the person's own tools, floating over the model, dragged by
 *   its grip anywhere on the canvas. Each button runs the same command as the
 *   toolbar, palette and shortcut, so nothing works differently from it.
 */
import { phrase } from "../../i18n";
import { GripHorizontal, GripVertical, MoveHorizontal, MoveVertical, Settings2, X } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { isEnabled, registry, runCommand } from "../commands/registry";
import type { Command } from "../commands/types";
import { IconButton } from "../components/IconButton";
import { Menu } from "../components/Menu";
import { changeLayout, changeMyTools, isVertical, type ToolbarPlace, useScreenLayout } from "./screenLayout";
import "./layout.css";

const PLACE_NAMES: Record<ToolbarPlace, string> = { top: "Top", bottom: "Bottom", left: "Left side", right: "Right side" };

/** The studio edge nearest a point: where a dragged toolbar lands. */
export function nearestEdge(rect: { left: number; top: number; right: number; bottom: number }, x: number, y: number): ToolbarPlace {
  const d: [ToolbarPlace, number][] = [
    ["top", Math.abs(y - rect.top)],
    ["bottom", Math.abs(rect.bottom - y)],
    ["left", Math.abs(x - rect.left)],
    ["right", Math.abs(rect.right - x)],
  ];
  return d.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
}

/** Pointer movement under this many px is a click, not a drag. */
const DRAG_SLOP = 4;

export function ToolbarGrip() {
  const layout = useScreenLayout();
  const [target, setTarget] = useState<{ place: ToolbarPlace; studio: DOMRect } | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean; studio: HTMLElement } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const vertical = isVertical(layout.toolbar);

  const down = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const studio = e.currentTarget.closest<HTMLElement>(".ui-studio");
    if (!studio) return;
    // The menu opens on a click that did not move (pointer up), not on the press a drag starts with.
    e.preventDefault();
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, studio };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_SLOP) return;
    d.moved = true;
    const rect = d.studio.getBoundingClientRect();
    setTarget({ place: nearestEdge(rect, e.clientX, e.clientY), studio: rect });
  };
  const up = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.moved) {
      if (target) changeLayout({ toolbar: target.place });
      setTarget(null);
    } else setMenuOpen(true);
  };

  return (
    <>
      <Menu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        label="Toolbar position"
        align="start"
        items={() => [
          { kind: "label", label: "Move the toolbar to" },
          ...(Object.keys(PLACE_NAMES) as ToolbarPlace[]).map((p) => ({
            kind: "radio" as const,
            group: "place",
            value: p,
            label: PLACE_NAMES[p],
            checked: layout.toolbar === p,
            onSelect: () => changeLayout({ toolbar: p }),
          })),
          { kind: "separator" },
          { kind: "checkbox", label: "Icons only", checked: layout.iconsOnly || vertical, disabled: vertical, disabledReason: "A toolbar down a side always shows icons; names are in the tooltips.", onCheckedChange: (on: boolean) => changeLayout({ iconsOnly: on }) },
          { kind: "item", label: "Layout settings…", icon: Settings2, onSelect: () => runCommand("app.preferences") },
        ]}
        trigger={
          <IconButton
            size={24}
            icon={vertical ? GripHorizontal : GripVertical}
            label="Move the toolbar"
            description="Drag to an edge, or click to choose"
            className="ui-layout-grip"
            tooltipSide={vertical ? "right" : "bottom"}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={() => {
              drag.current = null;
              setTarget(null);
            }}
          />
        }
      />
      {target &&
        createPortal(
          <div
            className="ui-layout-drop"
            data-edge={target.place}
            aria-hidden="true"
            style={{ left: target.studio.left, top: target.studio.top, width: target.studio.width, height: target.studio.height }}
          >
            <span className="ui-layout-drop-zone" />
            <span className="ui-layout-drop-label">{phrase("Toolbar:")} {PLACE_NAMES[target.place]}</span>
          </div>,
          document.body,
        )}
    </>
  );
}

/** The person's own tools, floating over the canvas. Only tools that exist in this tab are shown. */
export function MyToolsBar() {
  const { myTools } = useScreenLayout();
  useSyncExternalStore(registry.subscribe, registry.getVersion);
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; dx: number; dy: number } | null>(null);
  const [live, setLive] = useState<{ x: number; y: number } | null>(null);
  if (!myTools.show) return null;
  const tools = myTools.ids.map((id) => registry.resolve(id)).filter((c): c is Command & { icon: NonNullable<Command["icon"]> } => !!c && !!c.icon);
  if (!tools.length) return null;
  const at = live ?? myTools.at ?? { x: 0.5, y: 0.02 };

  const place = (clientX: number, clientY: number) => {
    const el = bar.current;
    const host = el?.parentElement;
    if (!el || !host || !drag.current) return null;
    const h = host.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    // The bar's left/top edge as a share of the room it can move in, so it stays on screen when the canvas resizes.
    const x = (clientX - drag.current.dx - h.left) / Math.max(1, h.width - b.width);
    const y = (clientY - drag.current.dy - h.top) / Math.max(1, h.height - b.height);
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  };

  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={phrase("My tools")}
      aria-orientation={myTools.vertical ? "vertical" : "horizontal"}
      className={`ui-mytools${myTools.vertical ? " is-vertical" : ""}${live ? " is-dragging" : ""}`}
      // 0 puts the bar against the left/top edge and 1 against the right/bottom one, at any canvas size.
      style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%`, transform: `translate(${-at.x * 100}%, ${-at.y * 100}%)` }}
    >
      <button
        type="button"
        className="ui-mytools-grip"
        aria-label={phrase("Move My tools (drag)")}
        title={phrase("Drag to move")}
        onPointerDown={(e) => {
          if (e.button !== 0 || !bar.current) return;
          const b = bar.current.getBoundingClientRect();
          drag.current = { id: e.pointerId, dx: e.clientX - b.left, dy: e.clientY - b.top };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (drag.current?.id !== e.pointerId) return;
          const p = place(e.clientX, e.clientY);
          if (p) setLive(p);
        }}
        onPointerUp={(e) => {
          if (drag.current?.id !== e.pointerId) return;
          const p = place(e.clientX, e.clientY);
          drag.current = null;
          setLive(null);
          if (p) changeMyTools({ at: p });
        }}
        onKeyDown={(e) => {
          // Arrow keys move it too: 2 % a press, 10 % with Shift.
          const step = e.shiftKey ? 0.1 : 0.02;
          const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
          if (!d) return;
          e.preventDefault();
          changeMyTools((m) => ({ at: { x: Math.min(1, Math.max(0, (m.at?.x ?? 0.5) + d[0])), y: Math.min(1, Math.max(0, (m.at?.y ?? 0.02) + d[1])) } }));
        }}
      >
        {myTools.vertical ? <GripHorizontal size={14} aria-hidden="true" /> : <GripVertical size={14} aria-hidden="true" />}
      </button>
      {tools.map((c) => {
        const off = !isEnabled(c);
        return (
          <IconButton
            key={c.id}
            size={28}
            icon={c.icon}
            label={c.label}
            shortcut={c.shortcut}
            description={c.description}
            tooltipSide={myTools.vertical ? "right" : "bottom"}
            disabled={off}
            disabledReason={off ? (c.disabledReason?.() ?? "Not available right now.") : ""}
            onClick={() => void runCommand(c.id)}
          />
        );
      })}
      <Menu
        label="My tools"
        align="end"
        items={() => [
          { kind: "item", label: myTools.vertical ? "Lay out in a row" : "Lay out in a column", icon: myTools.vertical ? MoveHorizontal : MoveVertical, onSelect: () => changeMyTools({ vertical: !myTools.vertical }) },
          { kind: "item", label: "Choose tools…", icon: Settings2, onSelect: () => runCommand("app.preferences") },
          { kind: "separator" },
          { kind: "item", label: "Hide My tools", icon: X, onSelect: () => changeMyTools({ show: false }) },
        ]}
        trigger={<IconButton size={24} icon={Settings2} label="My tools options" tooltipSide={myTools.vertical ? "right" : "bottom"} className="ui-mytools-menu" />}
      />
    </div>
  );
}
