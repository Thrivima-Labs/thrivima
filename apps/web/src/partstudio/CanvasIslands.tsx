/**
 * What floats over the Component canvas (plan W2 islands; §4.6 items 10
 * and 11; addendum UX-C and UX-E):
 * - ValueLabels: key values on the model while a dialog previews;
 * - FilterIsland: the selection filter, bottom centre (keys 1 to 5);
 * - MiniToolbar: the suggested actions for a fresh selection, near it;
 * - PickHint: why a pick did nothing, near the cursor, with a way forward;
 * - StartCard: the empty studio's first step; PhoneStart, its one-row
 *   phone form (docs/design/mobile-chat.md §4.5).
 *
 * Islands never take focus on their own, never move the camera and never
 * resize the canvas (plan §2.1).
 */
import { phrase } from "../i18n";
import { Lightbulb, MessageCircle, MoreHorizontal, Sparkles, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Button, disabledOf, IconButton, Kbd, Segmented, Tooltip, usePhone, type MenuActionItem } from "../ui";
import { Sketch } from "../ui/icons/cad/core";
import type { IconComponent } from "../ui/icons/types";
import type { OverlayContext } from "../viewport/types";
import { FILTERS, type SelectionFilter } from "./commands";
import { dragDelta, snapSigned, snapValue } from "./dragValue";
import type { ValueLabel } from "./previewLabels";

// ------------------------------------------------------------------ value labels

/**
 * Labels pinned to 3D points. Positions follow the camera through
 * `onCameraChange` by writing styles directly: nothing per frame goes
 * through React (plan §5.4).
 */
export function ValueLabels({ overlay, labels, onDrag }: {
  overlay: OverlayContext | null;
  labels: ValueLabel[];
  /**
   * A handle label was dragged to `mm` (one call per frame while dragging).
   * A handle with a flip parameter also says which way it now points.
   */
  onDrag?: (key: string, mm: number, flip?: { key: string; on: boolean }) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const place = useRef<() => void>(() => {});
  place.current = () => {
    const el = root.current;
    if (!el || !overlay) return;
    labels.forEach((l, i) => {
      const chip = el.querySelector<HTMLElement>(`[data-label="${i}"]`);
      const line = el.querySelector<SVGLineElement>(`[data-line="${i}"]`);
      const to = overlay.project(l.at);
      const ok = (q: { x: number; y: number; visible: boolean }) => q.visible && Number.isFinite(q.x) && Number.isFinite(q.y);
      if (chip) {
        if (ok(to)) chip.style.transform = `translate(${Math.round(to.x)}px, ${Math.round(to.y)}px) translate(8px, -50%)`;
        chip.style.visibility = ok(to) ? "visible" : "hidden";
      }
      if (line && l.from) {
        const from = overlay.project(l.from);
        const both = ok(to) && ok(from);
        if (both) {
          line.setAttribute("x1", String(from.x));
          line.setAttribute("y1", String(from.y));
          line.setAttribute("x2", String(to.x));
          line.setAttribute("y2", String(to.y));
        }
        line.style.visibility = both ? "visible" : "hidden";
      }
    });
  };
  useLayoutEffect(() => place.current());
  useEffect(() => (overlay ? overlay.onCameraChange(() => place.current()) : undefined), [overlay]);
  if (!labels.length) return null;
  return (
    <div ref={root} className="ps-labels" aria-hidden="true">
      <svg className="ps-labels-svg">
        <defs>
          <marker id="ps-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" className="ps-arrow-head" />
          </marker>
        </defs>
        {labels.map((l, i) => (l.from ? <line key={l.id} data-line={i} className="ps-arrow-line" markerEnd="url(#ps-arrow)" /> : null))}
      </svg>
      {labels.map((l, i) =>
        l.drag && onDrag && overlay ? (
          <DragChip key={l.id} index={i} label={l} overlay={overlay} onDrag={onDrag} />
        ) : (
          <span key={l.id} data-label={i} className="ps-value-chip num">
            {l.text}
          </span>
        ),
      )}
    </div>
  );
}

/**
 * A value label that is also a handle: drag it along its arrow (or sideways)
 * to change the value; Shift for 0.1 mm steps. A handle with a flip
 * parameter (the extrude depth) follows the pointer through its start plane
 * and reverses its direction there. The dialog's fields (depth, Opposite
 * direction) stay the keyboard path, so the handle itself is not a tab stop.
 */
function DragChip({ index, label, overlay, onDrag }: { index: number; label: ValueLabel; overlay: OverlayContext; onDrag: NonNullable<Parameters<typeof ValueLabels>[0]["onDrag"]> }) {
  const drag = label.drag!;
  // Everything the drag measures from is taken at pointer-down: the label re-renders every frame
  // (and its flip changes once the drag crosses the plane), so reading it mid-drag would compound.
  const start = useRef<{ x: number; y: number; value: number; flipOn: boolean; pxPerMm: { x: number; y: number } | null; mmPerPx: number; frame: number } | null>(null);
  const down = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    let pxPerMm: { x: number; y: number } | null = null;
    if (drag.dir) {
      const a = overlay.project(label.at);
      const b = overlay.project([label.at[0] + drag.dir[0], label.at[1] + drag.dir[1], label.at[2] + drag.dir[2]]);
      if (a.visible && b.visible) pxPerMm = { x: b.x - a.x, y: b.y - a.y };
    }
    start.current = { x: e.clientX, y: e.clientY, value: drag.value, flipOn: drag.flip?.on ?? false, pxPerMm, mmPerPx: overlay.worldPerPixel(), frame: 0 };
  };
  const move = (e: React.PointerEvent<HTMLSpanElement>) => {
    const s = start.current;
    if (!s) return;
    // Signed along the arrow as it was at pointer-down; the start values stay fixed for the whole drag.
    const raw = s.value + dragDelta(e.clientX - s.x, e.clientY - s.y, s.pxPerMm, s.mmPerPx);
    cancelAnimationFrame(s.frame);
    if (drag.flip) {
      const { mm, reversed } = snapSigned(raw, s.mmPerPx, e.shiftKey);
      const flip = { key: drag.flip.key, on: reversed !== s.flipOn };
      s.frame = requestAnimationFrame(() => onDrag(drag.key, mm, flip));
      return;
    }
    const mm = snapValue(raw, s.mmPerPx, e.shiftKey);
    s.frame = requestAnimationFrame(() => onDrag(drag.key, mm));
  };
  const up = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (!start.current) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    start.current = null;
  };
  return (
    <span data-label={index} className="ps-value-chip num is-handle" title={phrase("Drag to change; Shift for 0.1 mm steps")} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      {label.text}
    </span>
  );
}

// ------------------------------------------------------------------ selection filter

export function FilterIsland({ filter, onChange, picking, bottom }: {
  filter: SelectionFilter;
  onChange(f: SelectionFilter): void;
  /** While a dialog's selection field takes the picks: what it accepts, shown instead of the filter. */
  picking: { label: string; icon: IconComponent } | null;
  /** CSS px from the canvas's bottom: above a phone's bottom-docked dialog. */
  bottom?: number;
}) {
  if (picking) {
    const Icon = picking.icon;
    return (
      <div className="ps-island ps-filter is-picking" role="status" style={bottom ? { bottom } : undefined}>
        <Icon size={16} aria-hidden="true" />
        <span>{picking.label}</span>
      </div>
    );
  }
  // Keys 1 to 5 choose the same filters (commands select.filter.*).
  return (
    <div className="ps-island ps-filter">
      <Segmented
        aria-label={phrase("Selection filter")}
        size={28}
        value={filter}
        onValueChange={(v) => onChange(v as SelectionFilter)}
        options={FILTERS.map((f) => ({ value: f.id, label: f.label, icon: f.icon }))}
      />
    </div>
  );
}

// ------------------------------------------------------------------ selection mini-toolbar

/**
 * Suggested actions next to a fresh selection (UX-C); "More" opens the full context menu. On a phone they stand in a
 * row under Steps and View, in words: beside the pick they covered it, and icons there have no tooltip.
 */
export function MiniToolbar({ at, items, onMore, onDismiss, onAsk }: {
  /** Canvas-relative CSS px of the pick that made the selection. */
  at: { x: number; y: number };
  items: MenuActionItem[];
  onMore(at: { x: number; y: number }): void;
  onDismiss(): void;
  /** Phones: the chat is how most work starts, so the selection can go straight into it. */
  onAsk?(): void;
}) {
  const phone = usePhone();
  const ref = useRef<HTMLDivElement>(null);
  // Above-right of the pick, kept inside the canvas.
  useLayoutEffect(() => {
    if (phone) return;
    const el = ref.current;
    const box = el?.parentElement?.getBoundingClientRect();
    if (!el || !box) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const x = Math.min(Math.max(8, at.x + 16), box.width - w - 8);
    const y = Math.min(Math.max(8, at.y - h - 16), box.height - h - 8);
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  });
  if (!items.length) return null;
  if (phone)
    return (
      <div className="ps-phone-row" role="toolbar" aria-label={phrase("Suggested actions")}>
        {/* The words scroll; the way to everything else stands still beside them. */}
        <div className="ps-phone-words">
          {items.slice(0, 3).map((it) => (
            <Button key={it.id ?? it.label} variant="subtle" icon={it.icon} onClick={() => it.onSelect()}>{it.label}</Button>
          ))}
          {onAsk && <Button variant="subtle" icon={MessageCircle} onClick={onAsk}>Ask about this</Button>}
        </div>
        <IconButton
          variant="subtle"
          icon={MoreHorizontal}
          label="More actions"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMore({ x: r.left, y: r.bottom + 4 });
          }}
        />
      </div>
    );
  return (
    <div ref={ref} className="ps-island ps-mini" role="toolbar" aria-label={phrase("Suggested actions")}>
      {items.map((it) => (
        <IconButton
          key={it.id ?? it.label}
          size={28}
          icon={it.icon ?? Lightbulb}
          label={it.label}
          shortcut={it.shortcut}
          {...disabledOf(it)}
          onClick={() => it.onSelect()}
        />
      ))}
      {onAsk && <IconButton size={28} icon={Sparkles} label="Ask about this" onClick={onAsk} />}
      <span className="ps-mini-sep" aria-hidden="true" />
      <IconButton
        size={28}
        icon={MoreHorizontal}
        label="More actions"
        shortcut="Shift+F10"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onMore({ x: r.left, y: r.bottom + 4 });
        }}
      />
      <IconButton size={28} icon={X} label="Hide suggestions" onClick={onDismiss} />
    </div>
  );
}

// ------------------------------------------------------------------ rejected picks

export interface Hint {
  /** Canvas-relative CSS px of the click. */
  x: number;
  y: number;
  text: string;
  action?: { label: string; icon?: IconComponent; run(): void };
}

/** Why the click did nothing, beside it (plan §2.6 rule 6). Goes away by itself, or with the next pick. */
export function PickHint({ hint, onClose }: { hint: Hint; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setTimeout(onClose, hint.action ? 8000 : 4000);
    return () => clearTimeout(t);
  }, [hint, onClose]);
  useLayoutEffect(() => {
    const el = ref.current;
    const box = el?.parentElement?.getBoundingClientRect();
    if (!el || !box) return;
    const x = Math.min(Math.max(8, hint.x + 14), box.width - el.offsetWidth - 8);
    const y = Math.min(Math.max(8, hint.y + 14), box.height - el.offsetHeight - 8);
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  });
  const Icon = hint.action?.icon;
  return (
    <div ref={ref} className="ps-island ps-hint" role="status">
      <span className="ps-hint-text">{hint.text}</span>
      {hint.action && (
        <Button size="sm" variant="secondary" icon={Icon} onClick={() => hint.action?.run()}>
          {hint.action.label}
        </Button>
      )}
      <IconButton size={24} icon={X} label="Dismiss" onClick={onClose} />
    </div>
  );
}

// ------------------------------------------------------------------ the empty Component

/**
 * `docked`: in the feature list, under the planes it asks you to pick (IA.md 5.3), where the list is docked. Over
 * the stage otherwise (a narrow window or a phone, where the list is closed and the stage is the only place left).
 */
export function StartCard({ local, readOnly, onSketch, onDismiss, docked }: { local: boolean; readOnly: boolean; onSketch(plane: "top" | "front" | "right"): void; onDismiss?(): void; docked?: boolean }) {
  return (
    <div className={`ps-start${docked ? " is-docked" : ""}`} role="region" aria-label={phrase("Start your part")}>
      <div className="ps-start-card">
        {onDismiss && (
          <span className="ps-start-close">
            <IconButton size={28} icon={X} label="Dismiss start card" onClick={onDismiss} />
          </span>
        )}
        <Sketch className="ps-start-icon" size={24} aria-hidden="true" />
        <h2 className="ps-start-title">{phrase("Start your part")}</h2>
        <p className="ps-start-text">
          {phrase(readOnly
            ? "This Component is empty. Someone with edit access can start it."
            : "Sketch a profile on a plane, then extrude it into a solid. Pick a plane, or double-click one in the feature list.")}
        </p>
        {!readOnly && (
          <div className="ps-start-actions">
            <Tooltip content="Sketch on the Top plane" shortcut="Shift+S">
              <Button variant="primary" icon={Sketch} onClick={() => onSketch("top")}>
                {phrase("Sketch on Top")}
              </Button>
            </Tooltip>
            <Button variant="secondary" onClick={() => onSketch("front")}>
              {phrase("Front")}
            </Button>
            <Button variant="secondary" onClick={() => onSketch("right")}>
              {phrase("Right")}
            </Button>
          </div>
        )}
        {local && !readOnly && (
          <p className="ps-start-note">
            {phrase("This document is local: sketches work here; solids need a Thrivima server. Press")} <Kbd shortcut="Mod+K" /> {phrase("and type a tool name to find anything.")}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * A phone's empty Component: one row under the canvas's top corners instead of the card, since the chat's example
 * prompts are the main way in there. Import is in it only where it can be used; Tools has it with its reason.
 */
export function PhoneStart({ onSketch, onImport, importReason }: { onSketch(plane: "top" | "front" | "right"): void; onImport(): void; importReason: string | null }) {
  return (
    <div className="ps-phone-row ps-phone-start" role="group" aria-label={phrase("Start your part")}>
      <span className="ps-phone-start-lead">{phrase("Sketch on")}</span>
      <Button variant="subtle" aria-label={phrase("Sketch on Top")} onClick={() => onSketch("top")}>Top</Button>
      <Button variant="subtle" aria-label={phrase("Sketch on Front")} onClick={() => onSketch("front")}>Front</Button>
      <Button variant="subtle" aria-label={phrase("Sketch on Right")} onClick={() => onSketch("right")}>Right</Button>
      {!importReason && <Button variant="subtle" onClick={onImport}>Import</Button>}
    </div>
  );
}
