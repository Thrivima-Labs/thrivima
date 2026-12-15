/**
 * Mate markers: a small glyph for each mate at its connector, drawn as HTML
 * over the canvas (C1 `OverlayContext.project`), so a mate can be found,
 * hovered, selected, edited and right-clicked in the view as well as in the
 * list (UX-F step 8, UX-B). Positions follow the camera without a React render.
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import type { IconComponent } from "../../ui";
import type { OverlayContext } from "../../viewport/types";
import { isMenuKey, menuPointFor } from "../menus";
import type { MateKind, Vec3 } from "./model";
import { jointArrow, jointArrowPaths, type AxisFrame } from "./jointDirection";

export interface MarkerSpec {
  id: string;
  at: Vec3;
  icon: IconComponent;
  label: string;
  state: "normal" | "hover" | "selected" | "error" | "suppressed";
  /** A joint's kind, flip and connector A in world space: its positive direction is drawn round or along its axis (R5F-29). */
  joint?: { kind: MateKind; flip: boolean; frame: AxisFrame };
}

export function MateMarkers({ overlay, markers, onSelect, onHover, onEdit, onMenu }: {
  overlay: OverlayContext | null;
  markers: MarkerSpec[];
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  onEdit: (id: string) => void;
  onMenu: (id: string, at: { x: number; y: number }) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const specs = useRef(markers);
  specs.current = markers;

  const place = () => {
    const el = host.current;
    if (!el || !overlay) return;
    // By id once: this runs on every frame of an orbit, and a scan per marker is the square of a few hundred joints.
    const byId = new Map(specs.current.map((s) => [s.id, s]));
    for (const b of el.querySelectorAll<HTMLElement>("[data-marker]")) {
      const m = byId.get(b.dataset.marker ?? "");
      const p = m ? overlay.project(m.at) : null;
      const shown = !!p && p.visible && p.x >= 0 && p.y >= 0 && p.x <= overlay.dom.clientWidth && p.y <= overlay.dom.clientHeight;
      b.style.visibility = shown ? "" : "hidden";
      if (p) b.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`;
    }
    for (const g of el.querySelectorAll<SVGSVGElement>("[data-joint-arrow]")) placeArrow(g, byId.get(g.dataset.jointArrow ?? ""), overlay);
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  useLayoutEffect(() => placeRef.current());
  useEffect(() => (overlay ? overlay.onCameraChange(() => placeRef.current()) : undefined), [overlay]);

  return (
    <div ref={host} className="dt-mate-markers">
      {markers.filter((m) => m.joint && jointArrow(m.joint.kind, m.joint.frame, m.joint.flip) && m.state !== "suppressed").map((m) => (
        // Drawn under the markers and never hit: the arrow only says which way is positive.
        <svg key={`dir-${m.id}`} data-joint-arrow={m.id} data-state={m.state} className="dt-joint-arrow" width="0" height="0" aria-hidden="true" focusable="false">
          <path className="dt-joint-arrow-halo" />
          <path className="dt-joint-arrow-line" />
        </svg>
      ))}
      {markers.map((m) => {
        const Icon = m.icon;
        return (
          <button
            key={m.id}
            type="button"
            data-marker={m.id}
            data-state={m.state}
            className="dt-mate-marker"
            aria-label={`${m.label} mate`}
            aria-pressed={m.state === "selected"}
            onClick={() => onSelect(m.id)}
            onDoubleClick={() => onEdit(m.id)}
            onMouseEnter={() => onHover(m.id)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(m.id)}
            onBlur={() => onHover(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              onMenu(m.id, { x: e.clientX, y: e.clientY });
            }}
            onKeyDown={(e) => {
              if (!isMenuKey(e)) return;
              e.preventDefault();
              onMenu(m.id, menuPointFor(e.currentTarget));
            }}
          >
            <Icon size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

/** Puts a joint's arrow at its projected origin, in pixels, whatever the zoom. */
function placeArrow(g: SVGSVGElement, m: MarkerSpec | undefined, overlay: OverlayContext) {
  const spec = m?.joint && jointArrow(m.joint.kind, m.joint.frame, m.joint.flip);
  const paths = spec ? jointArrowPaths((p) => {
    const q = overlay.project(p);
    return q.visible ? q : null;
  }, spec) : null;
  const o = m ? overlay.project(m.at) : null;
  const d = paths ? `${paths.arc ?? ""}${paths.line ?? ""}` : "";
  g.style.visibility = d && o?.visible ? "" : "hidden";
  if (o) g.style.transform = `translate(${Math.round(o.x)}px, ${Math.round(o.y)}px)`;
  for (const path of g.querySelectorAll("path")) path.setAttribute("d", d);
}
