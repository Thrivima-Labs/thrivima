/**
 * What the Drawing tab draws over the kernel's sheet (DT-8): the selection,
 * the hovered view or annotation, the edge, circle or vertex a tool would
 * pick, the picks so far, a live preview of what the next click places, and
 * the views that leave the frame. Paper coordinates, y up, flipped here; all
 * strokes are screen-width, so they read the same at every zoom.
 */
import type { DisplayItem, P2 } from "./model";
import type { Highlight, HitBox } from "./picking";

export interface OverlayPreview {
  /** Display-list items of the annotation the click would place (dimensions). */
  items?: DisplayItem[];
  /** A cutting line, and whether it snapped. */
  line?: { a: P2; b: P2; snapped: boolean };
  /** A stepped or aligned cutting line, corner by corner (R6). */
  path?: { pts: P2[]; snapped: boolean };
  /** A detail view's circle. */
  circle?: { center: P2; r: number };
  /** Where a new view would land: a ghost of its parent's extent. */
  ghost?: HitBox["box"];
  /** The view the preview belongs to, outlined. */
  target?: HitBox["box"];
}

export interface SheetOverlayProps {
  width: number;
  height: number;
  selected: HitBox["box"][];
  /** The view or annotation under the pointer (Select tool). */
  hoverBox?: HitBox["box"] | null;
  /** The entity a tool would pick. */
  hover?: Highlight | null;
  picked: Highlight[];
  /** Points picked off any geometry (cutting-line ends, detail centre). */
  points: P2[];
  preview?: OverlayPreview | null;
  problems: HitBox["box"][];
  /** The selected annotation's drag handles: its body, leader points and arrow (annotationDrag.ts). */
  handles?: { at: P2; arrow: boolean; hot?: boolean }[];
  /** A handle's size in paper mm (a constant size on screen). */
  handleSize?: number;
}

export function SheetOverlay({ width: w, height: h, selected, hoverBox, hover, picked, points, preview, problems, handles = [], handleSize = 2 }: SheetOverlayProps) {
  const y = (v: number) => h - v;
  const rect = (b: HitBox["box"], className: string, key?: string | number) => (
    <rect key={key} x={b[0]} y={y(b[3])} width={b[2] - b[0]} height={b[3] - b[1]} className={className} />
  );
  const shape = (hl: Highlight, className: string, key?: string | number) => {
    if (hl.kind === "edge") {
      const list = hl.pieces ?? [hl.pts];
      if (list.length === 1) return <polyline key={key} points={list[0].map((p) => `${p[0]},${y(p[1])}`).join(" ")} className={className} />;
      return <g key={key}>{list.map((pts, i) => <polyline key={i} points={pts.map((p) => `${p[0]},${y(p[1])}`).join(" ")} className={className} />)}</g>;
    }
    if (hl.kind === "circle") return <circle key={key} cx={hl.center[0]} cy={y(hl.center[1])} r={hl.r} className={className} />;
    return <circle key={key} cx={hl.at[0]} cy={y(hl.at[1])} r={0.9} className={`${className} is-vertex`} />;
  };
  return (
    <svg className="sheet-overlay" width="100%" height="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      {problems.map((b, i) => rect(b, "dt-problem-box", `p${i}`))}
      {hoverBox && rect(hoverBox, "dt-hover-box")}
      {selected.map((b, i) => rect(b, "sel-box", `s${i}`))}
      {preview?.target && rect(preview.target, "dt-target-box")}
      {preview?.ghost && rect(preview.ghost, "dt-ghost-box")}
      {picked.map((p, i) => (
        <g key={`k${i}`}>
          {shape(p, "dt-pick-halo")}
          {shape(p, "dt-pick")}
        </g>
      ))}
      {hover && (
        <g>
          {shape(hover, "dt-hover-halo")}
          {shape(hover, "dt-hover")}
        </g>
      )}
      {points.map((p, i) => <circle key={`d${i}`} cx={p[0]} cy={y(p[1])} r={1.2} className="pick-dot" />)}
      {preview?.line && <line x1={preview.line.a[0]} y1={y(preview.line.a[1])} x2={preview.line.b[0]} y2={y(preview.line.b[1])} className={`pick-line ${preview.line.snapped ? "is-snapped" : ""}`} />}
      {preview?.path && <polyline points={preview.path.pts.map((p) => `${p[0]},${y(p[1])}`).join(" ")} className={`pick-line ${preview.path.snapped ? "is-snapped" : ""}`} fill="none" />}
      {preview?.circle && <circle cx={preview.circle.center[0]} cy={y(preview.circle.center[1])} r={preview.circle.r} className="pick-line" />}
      {preview?.items && <g className="dt-preview">{preview.items.map((it, i) => item(it, h, i))}</g>}
      {handles.map((hd, i) => {
        const r = handleSize / 2;
        const [cx, cy] = [hd.at[0], y(hd.at[1])];
        const cls = `dt-handle${hd.arrow ? " is-arrow" : ""}${hd.hot ? " is-hot" : ""}`;
        // Arrow tips are diamonds, everything else a square: the two kinds read apart at a glance.
        return hd.arrow
          ? <polygon key={`h${i}`} className={cls} points={`${cx},${cy - r * 1.3} ${cx + r * 1.3},${cy} ${cx},${cy + r * 1.3} ${cx - r * 1.3},${cy}`} />
          : <rect key={`h${i}`} className={cls} x={cx - r} y={cy - r} width={2 * r} height={2 * r} />;
      })}
    </svg>
  );
}

const fontSize = (capHeight: number) => capHeight / 0.718;

/** The baseline point of a text item after its vertical anchor (crates/gc-drawing/src/svg.rs `baseline`). */
function baseline(pos: P2, height: number, rotation: number, anchor: string): P2 {
  const r = (rotation * Math.PI) / 180;
  const up: P2 = [-Math.sin(r), Math.cos(r)];
  const off = anchor.startsWith("middle_") ? height / 2 : anchor.startsWith("top_") ? height : 0;
  return [pos[0] - up[0] * off, pos[1] - up[1] * off];
}

/** One display-list item, as the kernel's SVG writer draws it. */
function item(it: DisplayItem, h: number, key: number) {
  const y = (v: number) => h - v;
  switch (it.type) {
    case "line":
      return it.a && it.b ? <line key={key} x1={it.a[0]} y1={y(it.a[1])} x2={it.b[0]} y2={y(it.b[1])} /> : null;
    case "polyline": {
      const pts = (it.pts ?? []).map((p) => `${p[0]},${y(p[1])}`).join(" ");
      return it.closed ? <polygon key={key} points={pts} /> : <polyline key={key} points={pts} />;
    }
    case "filled_polygon":
      return <polygon key={key} className="is-filled" points={(it.pts ?? []).map((p) => `${p[0]},${y(p[1])}`).join(" ")} />;
    case "circle":
      return it.center ? <circle key={key} cx={it.center[0]} cy={y(it.center[1])} r={it.radius ?? 0} /> : null;
    case "arc": {
      if (!it.center || it.radius == null || it.start == null || it.end == null) return null;
      const r = it.radius;
      const at = (deg: number): P2 => [it.center![0] + r * Math.cos((deg * Math.PI) / 180), it.center![1] + r * Math.sin((deg * Math.PI) / 180)];
      const [p0, p1] = [at(it.start), at(it.end)];
      const sweep = (((it.end - it.start) % 360) + 360) % 360;
      return <path key={key} d={`M${p0[0]} ${y(p0[1])}A${r} ${r} 0 ${sweep > 180 ? 1 : 0} 0 ${p1[0]} ${y(p1[1])}`} />;
    }
    case "text": {
      if (!it.pos || it.text == null) return null;
      const height = it.height ?? 3.5;
      const rotation = it.rotation ?? 0;
      const anchor = it.anchor ?? "bottom_left";
      const b = baseline(it.pos, height, rotation, anchor);
      const ta = anchor.endsWith("_center") ? "middle" : anchor.endsWith("_right") ? "end" : "start";
      return (
        <text key={key} x={b[0]} y={y(b[1])} fontSize={fontSize(height)} textAnchor={ta} transform={rotation ? `rotate(${-rotation} ${b[0]} ${y(b[1])})` : undefined}>
          {it.text}
        </text>
      );
    }
    default:
      return null;
  }
}
