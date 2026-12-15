/**
 * Image region annotations for "Capture window as context" and attached images.
 *
 * Every annotation lives in normalized image coordinates (0..1 on both axes),
 * so live preview, high-DPI PNG burn-in, and 3D viewport `markPick` grounding
 * stay exact at any zoom or canvas aspect ratio.
 */
import type { MarkPick, ScreenPoint } from "../../viewport/strokeSelect";

export type AnnotationTool = "rect" | "freehand" | "ellipse" | "arrow" | "pin";

export type AnnotationColorId = "red" | "amber" | "cyan" | "green";

export interface AnnotationColor {
  id: AnnotationColorId;
  label: string;
  stroke: string;
  fill: string;
  badgeText: string;
}

export const ANNOTATION_COLORS: readonly AnnotationColor[] = [
  // check-ui-allow raw-hex: fixed high-contrast PNG burn-in annotation palette
  { id: "red", label: "Red", stroke: "#ef4444", fill: "rgba(239, 68, 68, 0.16)", badgeText: "#ffffff" },
  // check-ui-allow raw-hex: fixed high-contrast PNG burn-in annotation palette
  { id: "amber", label: "Amber", stroke: "#f59e0b", fill: "rgba(245, 158, 11, 0.18)", badgeText: "#111827" },
  // check-ui-allow raw-hex: fixed high-contrast PNG burn-in annotation palette
  { id: "cyan", label: "Cyan", stroke: "#06b6d4", fill: "rgba(6, 182, 212, 0.16)", badgeText: "#042f2e" },
  // check-ui-allow raw-hex: fixed high-contrast PNG burn-in annotation palette
  { id: "green", label: "Green", stroke: "#22c55e", fill: "rgba(34, 197, 94, 0.16)", badgeText: "#052e16" },
] as const;

export const COLOR_BY_ID: Record<AnnotationColorId, AnnotationColor> = {
  red: ANNOTATION_COLORS[0],
  amber: ANNOTATION_COLORS[1],
  cyan: ANNOTATION_COLORS[2],
  green: ANNOTATION_COLORS[3],
};

export type StrokeWeight = "thin" | "medium" | "bold";

export const STROKE_SCALE: Record<StrokeWeight, number> = {
  thin: 0.72,
  medium: 1,
  bold: 1.45,
};

/** Normalized [x, y] in [0, 1] relative to the image width and height. */
export type NormPoint = readonly [number, number];

/** Grounded 3D CAD geometry found under an annotation on a live viewport capture. */
export interface AnnotationGrounding {
  face?: string;
  faces?: string[];
  edges?: string[];
  corners?: string[];
  selected?: string[];
  spotMm?: readonly [number, number, number];
  sizeMm?: number;
}

export interface AnnotationItem {
  id: string;
  tool: AnnotationTool;
  color: AnnotationColorId;
  weight: StrokeWeight;
  /**
   * - rect / ellipse: [start, end] opposite corners
   * - arrow: [tail, tip]
   * - pin: [point]
   * - freehand: polyline points (>= 2)
   */
  points: NormPoint[];
  /** Optional short user callout note shown on the image & sent in context. */
  note?: string;
  /** Optional 3D B-rep match from the live viewport at capture time. */
  cad?: AnnotationGrounding;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const round1 = (v: number) => Math.round(v * 10) / 10;
const roundPct = (v: number) => Math.round(clamp01(v) * 100);

/** Bounding box of an annotation in normalized [0..1] coordinates. */
export function annotationBounds(item: Pick<AnnotationItem, "points">): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const [x, y] of item.points) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  if (!item.points.length) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  return { x0: clamp01(x0), y0: clamp01(y0), x1: clamp01(x1), y1: clamp01(y1) };
}

/** True when a freehand stroke's ends are close enough to behave like a closed loop region. */
export function isClosedFreehand(points: readonly NormPoint[]): boolean {
  if (points.length < 5) return false;
  const b = annotationBounds({ points: points as NormPoint[] });
  const diag = Math.hypot(b.x1 - b.x0, b.y1 - b.y0);
  if (diag < 0.025) return false;
  const first = points[0];
  const last = points[points.length - 1];
  return Math.hypot(last[0] - first[0], last[1] - first[1]) <= Math.max(0.045, diag * 0.38);
}

/**
 * Downsample a dense freehand polyline (normalized 0..1) while keeping corners
 * and overall shape crisp.
 */
export function simplifyPoints(points: readonly NormPoint[], minStep = 0.004): NormPoint[] {
  if (points.length <= 2) return points.map(([x, y]) => [clamp01(x), clamp01(y)]);
  const out: NormPoint[] = [[clamp01(points[0][0]), clamp01(points[0][1])]];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = out[out.length - 1];
    const cur = points[i];
    if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) >= minStep) {
      out.push([clamp01(cur[0]), clamp01(cur[1])]);
    }
  }
  const last = points[points.length - 1];
  out.push([clamp01(last[0]), clamp01(last[1])]);
  return out;
}

/**
 * Convert a normalized annotation into CSS-pixel stroke points in the source
 * 3D viewport so `ViewportHandle.markPick(stroke)` can resolve the underlying
 * B-rep faces, edges, corners, and 3D mm coordinates.
 */
export function sampleViewportStroke(
  item: Pick<AnnotationItem, "tool" | "points">,
  viewportW: number,
  viewportH: number,
): ScreenPoint[] {
  if (viewportW < 1 || viewportH < 1 || !item.points.length) return [];
  const px = (p: NormPoint): ScreenPoint => [clamp01(p[0]) * viewportW, clamp01(p[1]) * viewportH];

  if (item.tool === "pin") {
    return [px(item.points[0])];
  }
  if (item.tool === "arrow") {
    // Arrow points AT the tip (points[1]); pick right on the tip so markPick targets that exact face/edge/corner.
    const tip = item.points[1] ?? item.points[0];
    return [px(tip)];
  }
  if (item.tool === "rect") {
    const b = annotationBounds(item);
    const x0 = b.x0 * viewportW, y0 = b.y0 * viewportH;
    const x1 = b.x1 * viewportW, y1 = b.y1 * viewportH;
    if (Math.hypot(x1 - x0, y1 - y0) < 4) return [[(x0 + x1) / 2, (y0 + y1) / 2]];
    // Closed perimeter loop (4 steps per edge) so strokeSelect uses loop/window semantics cleanly.
    const pts: ScreenPoint[] = [];
    const N = 4;
    for (let i = 0; i < N; i++) pts.push([x0 + ((x1 - x0) * i) / N, y0]);
    for (let i = 0; i < N; i++) pts.push([x1, y0 + ((y1 - y0) * i) / N]);
    for (let i = 0; i < N; i++) pts.push([x1 - ((x1 - x0) * i) / N, y1]);
    for (let i = 0; i < N; i++) pts.push([x0, y1 - ((y1 - y0) * i) / N]);
    pts.push([x0, y0]);
    return pts;
  }
  if (item.tool === "ellipse") {
    const b = annotationBounds(item);
    const cx = ((b.x0 + b.x1) / 2) * viewportW;
    const cy = ((b.y0 + b.y1) / 2) * viewportH;
    const rx = ((b.x1 - b.x0) / 2) * viewportW;
    const ry = ((b.y1 - b.y0) / 2) * viewportH;
    if (Math.hypot(rx, ry) < 3) return [[cx, cy]];
    const steps = 20;
    const pts: ScreenPoint[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
    }
    return pts;
  }
  // Freehand: map points directly.
  return item.points.map(px);
}

/** Distill a full `MarkPick` into compact, high-signal 3D grounding metadata. */
export function summarizeMarkPick(pick: MarkPick | null | undefined): AnnotationGrounding | undefined {
  if (!pick) return undefined;
  const faces = pick.faces.slice(0, 3).map((f) => f.ref);
  const edges = pick.edges.slice(0, 4).map((e) => e.ref);
  const corners = pick.corners.filter((c) => c.enclosed || c.gap < 14).slice(0, 3).map((c) => c.ref);
  const selected = pick.selected.slice(0, 6);
  const spotMm = pick.spot?.point
    ? ([round1(pick.spot.point[0]), round1(pick.spot.point[1]), round1(pick.spot.point[2])] as const)
    : undefined;
  const sizeMm = pick.spot?.size != null && Number.isFinite(pick.spot.size) ? round1(pick.spot.size) : undefined;
  const face = pick.spot?.face ?? faces[0];
  if (!face && !faces.length && !edges.length && !corners.length && !selected.length && !spotMm) {
    return undefined;
  }
  return {
    ...(face ? { face } : {}),
    ...(faces.length > 1 ? { faces } : {}),
    ...(edges.length ? { edges } : {}),
    ...(corners.length ? { corners } : {}),
    ...(selected.length ? { selected } : {}),
    ...(spotMm ? { spotMm } : {}),
    ...(sizeMm != null ? { sizeMm } : {}),
  };
}

/** Human-readable 1-line summary of 3D CAD grounding for the annotator list. */
export function describeGrounding(cad: AnnotationGrounding | undefined): string {
  if (!cad) return "";
  const parts: string[] = [];
  if (cad.selected?.length) {
    parts.push(`${cad.selected.length} ref${cad.selected.length === 1 ? "" : "s"} (${cad.selected[0]})`);
  } else if (cad.face) {
    parts.push(cad.face);
  } else if (cad.edges?.length) {
    parts.push(cad.edges[0]);
  }
  if (cad.spotMm) {
    parts.push(`[${cad.spotMm.join(", ")}] mm`);
  }
  if (cad.sizeMm != null && cad.sizeMm > 0) {
    parts.push(`≈${cad.sizeMm} mm`);
  }
  return parts.join(" · ");
}

/** Anchor position (in pixels) for the numbered badge `#1`, `#2`, … */
function badgeAnchorPx(item: AnnotationItem, w: number, h: number): [number, number] {
  if (!item.points.length) return [0, 0];
  if (item.tool === "pin") return [item.points[0][0] * w, item.points[0][1] * h];
  if (item.tool === "arrow") return [item.points[0][0] * w, item.points[0][1] * h];
  if (item.tool === "rect" || item.tool === "ellipse") {
    const b = annotationBounds(item);
    return [b.x0 * w, b.y0 * h];
  }
  // Freehand: top-most point so the badge doesn't cover the middle of the enclosed region.
  let best = item.points[0];
  for (const p of item.points) {
    if (p[1] < best[1]) best = p;
  }
  return [best[0] * w, best[1] * h];
}

function drawRoundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/**
 * Render all annotations onto a 2D canvas context of size `width × height`.
 * Uses crisp dark-halo + bright-ink double-stroking so marks stand out clearly
 * on both dark and light 3D viewport themes and technical drawings.
 */
export function renderAnnotationsToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  items: readonly AnnotationItem[],
  opts: { activeId?: string | null } = {},
): void {
  if (width < 1 || height < 1) return;
  const baseUnit = Math.max(1, Math.min(width, height) / 300);

  items.forEach((item, idx) => {
    if (!item.points.length) return;
    const col = COLOR_BY_ID[item.color] ?? ANNOTATION_COLORS[0];
    const scale = STROKE_SCALE[item.weight] ?? 1;
    const lw = Math.max(2, baseUnit * 1.45 * scale);
    const halo = lw + Math.max(2, baseUnit * 1.1);
    const isActive = opts.activeId === item.id;

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const strokeWithHalo = (drawPath: () => void, fill = false) => {
      if (fill) {
        drawPath();
        ctx.fillStyle = col.fill;
        ctx.fill();
      }
      drawPath();
      ctx.strokeStyle = isActive ? "rgba(255,255,255,0.95)" : "rgba(12, 16, 23, 0.72)";
      ctx.lineWidth = isActive ? halo + 1.5 : halo;
      ctx.stroke();

      drawPath();
      ctx.strokeStyle = col.stroke;
      ctx.lineWidth = lw;
      ctx.stroke();
    };

    if (item.tool === "rect" && item.points.length >= 2) {
      const b = annotationBounds(item);
      const x = b.x0 * width, y = b.y0 * height;
      const rw = Math.max(1, (b.x1 - b.x0) * width);
      const rh = Math.max(1, (b.y1 - b.y0) * height);
      strokeWithHalo(() => drawRoundedRectPath(ctx, x, y, rw, rh, Math.min(10 * baseUnit, rw * 0.15, rh * 0.15)), true);
    } else if (item.tool === "ellipse" && item.points.length >= 2) {
      const b = annotationBounds(item);
      const cx = ((b.x0 + b.x1) / 2) * width;
      const cy = ((b.y0 + b.y1) / 2) * height;
      const rx = Math.max(1, ((b.x1 - b.x0) / 2) * width);
      const ry = Math.max(1, ((b.y1 - b.y0) / 2) * height);
      strokeWithHalo(() => {
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      }, true);
    } else if (item.tool === "freehand") {
      if (item.points.length === 1) {
        const [x, y] = [item.points[0][0] * width, item.points[0][1] * height];
        strokeWithHalo(() => {
          ctx.beginPath();
          ctx.arc(x, y, lw * 1.4, 0, Math.PI * 2);
        }, true);
      } else {
        const closed = isClosedFreehand(item.points);
        strokeWithHalo(() => {
          ctx.beginPath();
          ctx.moveTo(item.points[0][0] * width, item.points[0][1] * height);
          for (let i = 1; i < item.points.length; i++) {
            ctx.lineTo(item.points[i][0] * width, item.points[i][1] * height);
          }
          if (closed) ctx.closePath();
        }, closed);
      }
    } else if (item.tool === "arrow" && item.points.length >= 2) {
      const x0 = item.points[0][0] * width, y0 = item.points[0][1] * height;
      const x1 = item.points[1][0] * width, y1 = item.points[1][1] * height;
      const angle = Math.atan2(y1 - y0, x1 - x0);
      const headLen = Math.max(12, baseUnit * 6.5 * scale);
      const headSpread = Math.PI / 6.5;
      const shaftEndX = x1 - Math.cos(angle) * (headLen * 0.65);
      const shaftEndY = y1 - Math.sin(angle) * (headLen * 0.65);

      strokeWithHalo(() => {
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(shaftEndX, shaftEndY);
      }, false);

      // Filled triangular arrowhead with contrast outline.
      const drawHead = () => {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 - headLen * Math.cos(angle - headSpread), y1 - headLen * Math.sin(angle - headSpread));
        ctx.lineTo(x1 - headLen * Math.cos(angle + headSpread), y1 - headLen * Math.sin(angle + headSpread));
        ctx.closePath();
      };
      drawHead();
      ctx.strokeStyle = "rgba(12, 16, 23, 0.78)";
      ctx.lineWidth = Math.max(2, lw * 0.9);
      ctx.stroke();
      ctx.fillStyle = col.stroke;
      ctx.fill();
    } else if (item.tool === "pin") {
      const x = item.points[0][0] * width;
      const y = item.points[0][1] * height;
      const r = Math.max(8, baseUnit * 4.5);
      // Outer crosshair ring around the target spot.
      strokeWithHalo(() => {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }, true);
    }

    // Numbered badge (#1, #2, ...) + optional crisp callout label pill.
    const num = String(idx + 1);
    const badgeR = Math.max(10, Math.round(baseUnit * 4.6));
    let [bx, by] = badgeAnchorPx(item, width, height);
    if (item.tool === "pin") {
      by -= badgeR * 1.45;
    }
    bx = Math.max(badgeR + 4, Math.min(width - badgeR - 4, bx));
    by = Math.max(badgeR + 4, Math.min(height - badgeR - 4, by));

    ctx.beginPath();
    ctx.arc(bx, by, badgeR, 0, Math.PI * 2);
    ctx.fillStyle = col.stroke;
    ctx.fill();
    ctx.lineWidth = Math.max(1.75, baseUnit * 0.9);
    // check-ui-allow raw-hex: PNG burn-in canvas active ring
    ctx.strokeStyle = isActive ? "#ffffff" : "rgba(12, 16, 23, 0.85)";
    ctx.stroke();

    const fontSize = Math.max(11, Math.round(badgeR * 1.1));
    ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = col.badgeText;
    ctx.fillText(num, bx, by + 0.5);

    const note = item.note?.trim();
    if (note) {
      const labelFont = Math.max(11, Math.round(baseUnit * 4.6));
      ctx.font = `600 ${labelFont}px system-ui, -apple-system, sans-serif`;
      const trimmed = note.length > 48 ? `${note.slice(0, 47)}…` : note;
      const padX = Math.round(labelFont * 0.55);
      const pillH = Math.round(labelFont * 1.65);
      const textW = ctx.measureText(trimmed).width;
      const pillW = Math.ceil(textW + padX * 2);
      const gap = Math.round(badgeR + 6);
      let px = bx + gap;
      if (px + pillW > width - 6) px = Math.max(6, bx - gap - pillW);
      const py = Math.max(6, Math.min(height - pillH - 6, by - pillH / 2));

      drawRoundedRectPath(ctx, px, py, pillW, pillH, Math.round(pillH / 2));
      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.fill();
      ctx.lineWidth = Math.max(1.25, baseUnit * 0.65);
      ctx.strokeStyle = col.stroke;
      ctx.stroke();

      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      // check-ui-allow raw-hex: PNG burn-in canvas label ink on dark pill
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(trimmed, px + padX, py + pillH / 2 + 0.5);
    }

    ctx.restore();
  });
}

/**
 * Burn annotations onto the original image blob and return a crisp PNG Blob.
 */
export async function exportAnnotatedBlob(source: Blob, items: readonly AnnotationItem[]): Promise<{ blob: Blob; width: number; height: number }> {
  const bm = await createImageBitmap(source);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bm.width;
    canvas.height = bm.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser cannot draw annotations.");
    ctx.drawImage(bm, 0, 0);
    renderAnnotationsToCanvas(ctx, canvas.width, canvas.height, items);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("The annotated image could not be encoded.");
    return { blob, width: canvas.width, height: canvas.height };
  } finally {
    bm.close();
  }
}

export interface FormattedAnnotationsContext {
  text: string;
  tokens: number;
  count: number;
}

/**
 * Serialize annotations into a compact `<annotated_regions>` block for the AI
 * model, carrying numbered region IDs matching the image badges (`#1`, `#2`, …),
 * normalized percent coordinates, optional user notes, and any 3D B-rep matches.
 */
export function formatAnnotationsContext(
  items: readonly AnnotationItem[],
  imageName: string,
  size?: { width: number; height: number },
): FormattedAnnotationsContext | null {
  if (!items.length) return null;
  const regions = items.map((item, i) => {
    const b = annotationBounds(item);
    const base: Record<string, unknown> = {
      id: i + 1,
      tool: item.tool,
      color: item.color,
    };
    if (item.tool === "arrow" && item.points.length >= 2) {
      base.from_pct = [roundPct(item.points[0][0]), roundPct(item.points[0][1])];
      base.points_to_pct = [roundPct(item.points[1][0]), roundPct(item.points[1][1])];
    } else if (item.tool === "pin") {
      base.at_pct = [roundPct(item.points[0][0]), roundPct(item.points[0][1])];
    } else {
      base.box_pct = [roundPct(b.x0), roundPct(b.y0), roundPct(b.x1), roundPct(b.y1)];
      base.center_pct = [roundPct((b.x0 + b.x1) / 2), roundPct((b.y0 + b.y1) / 2)];
    }
    const note = item.note?.trim();
    if (note) base.note = note;
    if (item.cad) {
      base.cad = {
        ...(item.cad.face ? { face: item.cad.face } : {}),
        ...(item.cad.faces ? { faces: item.cad.faces } : {}),
        ...(item.cad.edges ? { edges: item.cad.edges } : {}),
        ...(item.cad.corners ? { corners: item.cad.corners } : {}),
        ...(item.cad.selected ? { selected: item.cad.selected } : {}),
        ...(item.cad.spotMm ? { spot_mm: item.cad.spotMm } : {}),
        ...(item.cad.sizeMm != null ? { size_mm: item.cad.sizeMm } : {}),
      };
    }
    return base;
  });

  const payload = {
    image: imageName,
    ...(size ? { size_px: [size.width, size.height] } : {}),
    regions,
  };
  const text = `<annotated_regions>\n${JSON.stringify(payload)}\n</annotated_regions>`;
  return { text, tokens: Math.ceil(text.length / 4), count: regions.length };
}

/**
 * Merge (or replace) an `<annotated_regions>` block inside a composer `ctxChip`
 * without clobbering `<model_context>`.
 */
export function mergeAnnotationsIntoContext(
  existing: { label: string; text: string; tokens: number } | null,
  annot: FormattedAnnotationsContext | null,
): { label: string; text: string; tokens: number } | null {
  const stripBlock = (t: string) => t.replace(/\n*<annotated_regions>[\s\S]*?<\/annotated_regions>\s*/g, "").trim();
  const stripLabel = (l: string) => l.replace(/\s*\+\s*\d+\s+annotated\s+regions?/i, "").trim();

  const baseText = existing ? stripBlock(existing.text) : "";
  const baseLabel = existing ? stripLabel(existing.label) : "";

  if (!annot) {
    if (!baseText) return null;
    return { label: baseLabel || "Model context", text: baseText, tokens: Math.ceil(baseText.length / 4) };
  }
  const suffix = `${annot.count} annotated region${annot.count === 1 ? "" : "s"}`;
  if (!baseText) {
    return { label: `Annotated view (${suffix})`, text: annot.text, tokens: annot.tokens };
  }
  const mergedText = `${baseText}\n\n${annot.text}`;
  return {
    label: `${baseLabel || "Model context"} + ${suffix}`,
    text: mergedText,
    tokens: Math.ceil(mergedText.length / 4),
  };
}

/** Name an annotated capture cleanly so it stays distinct and readable. */
export function annotatedFileName(original: string): string {
  if (/\(annotated\)\.[^.]+$/i.test(original)) return original;
  const dot = original.lastIndexOf(".");
  if (dot > 0) return `${original.slice(0, dot)} (annotated).png`;
  return `${original} (annotated).png`;
}
