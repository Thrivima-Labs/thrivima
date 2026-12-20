/** Zero-dependency Canvas2D renderer + annotated PNG snapshot generator for the AI Assistant. */
import type { Document, Tab } from "../../doc/types";
import { buildCanvasGraph, type CanvasGraph } from "./graph";
import { canvasBounds, itemBounds, readCanvasTab, type CanvasBg, type CanvasColorToken, type CanvasItem, type CanvasSettings } from "./model";

export interface CanvasPalette {
  bg: string;
  paper: string;
  blueprint: string;
  blueprintGrid: string;
  grid: string;
  ink: string;
  inkOnBlueprint: string;
  blue: string;
  red: string;
  green: string;
  amber: string;
  violet: string;
  noteBg: string;
  noteBorder: string;
  badgeBg: string;
  badgeFg: string;
  select: string;
}

const css = (el: Element | null | undefined, name: string) =>
  typeof getComputedStyle === "function" && el ? getComputedStyle(el).getPropertyValue(name).trim() : "";

export function canvasPalette(el?: Element | null): CanvasPalette {
  const target = el ?? (typeof document !== "undefined" ? document.documentElement : null);
  const v = (n: string) => css(target, `--canvas-${n}`);
  return {
    bg: v("bg"),
    paper: v("paper"),
    blueprint: v("blueprint"),
    blueprintGrid: v("blueprint-grid"),
    grid: v("grid"),
    ink: v("ink"),
    inkOnBlueprint: v("ink-on-blueprint"),
    blue: v("blue"),
    red: v("red"),
    green: v("green"),
    amber: v("amber"),
    violet: v("violet"),
    noteBg: v("note-bg"),
    noteBorder: v("note-border"),
    badgeBg: v("badge-bg"),
    badgeFg: v("badge-fg"),
    select: v("select"),
  };
}

function strokeColor(pal: CanvasPalette, token: CanvasColorToken, bg: CanvasBg): string {
  if (token === "ink") return bg === "blueprint" ? pal.inkOnBlueprint : bg === "paper" ? pal.badgeFg : pal.ink;
  return pal[token];
}

export interface SceneState {
  width: number;
  height: number;
  panX: number;
  panY: number;
  zoom: number;
  settings: CanvasSettings;
  items: readonly CanvasItem[];
  selectedId?: string | null;
  draft?: CanvasItem | null;
  images?: Map<string, HTMLImageElement>;
  palette: CanvasPalette;
  /** Optional `#1`, `#2`, ... badges drawn for AI vision grounding. */
  aiTags?: Record<string, string>;
}

function drawGrid(ctx: CanvasRenderingContext2D, s: SceneState) {
  const { width, height, panX, panY, zoom, settings, palette } = s;
  ctx.fillStyle = settings.bg === "blueprint" ? palette.blueprint : settings.bg === "paper" ? palette.paper : palette.bg;
  ctx.fillRect(0, 0, width, height);
  if (settings.grid === "none") return;
  let step = settings.grid_mm * settings.scale_px_per_mm * zoom;
  if (step < 14) step *= Math.ceil(14 / Math.max(1, step));
  if (step > 180) return;

  const col = settings.bg === "blueprint" ? palette.blueprintGrid : palette.grid;
  const ox = ((panX % step) + step) % step;
  const oy = ((panY % step) + step) % step;

  ctx.save();
  if (settings.grid === "dots") {
    ctx.fillStyle = col;
    for (let x = ox; x < width; x += step) {
      for (let y = oy; y < height; y += step) {
        ctx.fillRect(x - 1, y - 1, 2, 2);
      }
    }
  } else if (settings.grid === "lines") {
    ctx.strokeStyle = col;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = ox; x < width; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = oy; y < height; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
  } else if (settings.grid === "iso") {
    ctx.strokeStyle = col;
    ctx.lineWidth = 1;
    const dx = step * Math.cos(Math.PI / 6);
    const dy = step * Math.sin(Math.PI / 6);
    ctx.beginPath();
    for (let x = ox - height * 2; x < width + height * 2; x += dx * 2) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x + (height / dy) * dx, height);
      ctx.moveTo(x, 0);
      ctx.lineTo(x - (height / dy) * dx, height);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawArrowHead(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, size: number) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - size * Math.cos(a - 0.42), y2 - size * Math.sin(a - 0.42));
  ctx.lineTo(x2 - size * Math.cos(a + 0.42), y2 - size * Math.sin(a + 0.42));
  ctx.closePath();
  ctx.fill();
}

function drawItem(ctx: CanvasRenderingContext2D, it: CanvasItem, s: SceneState) {
  const bg = s.settings.bg;
  const pal = s.palette;
  ctx.save();
  if (it.kind === "stroke") {
    const pts = it.points;
    if (!pts.length) { ctx.restore(); return; }
    ctx.strokeStyle = strokeColor(pal, it.color, bg);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (it.highlighter) ctx.globalAlpha = 0.34;
    if (pts.length === 1) {
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.arc(pts[0][0], pts[0][1], Math.max(1, it.width * 0.5), 0, Math.PI * 2);
      ctx.fill();
    } else if (!it.highlighter && pts.some((p) => p[2] !== undefined && Math.abs((p[2] ?? 0.5) - 0.5) > 0.08)) {
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const pr = Math.max(0.25, Math.min(1.8, ((a[2] ?? 0.5) + (b[2] ?? 0.5))));
        ctx.lineWidth = it.width * pr;
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
      }
    } else {
      ctx.lineWidth = it.highlighter ? it.width * 4 : it.width;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i][0] + pts[i + 1][0]) * 0.5;
        const my = (pts[i][1] + pts[i + 1][1]) * 0.5;
        ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
      }
      ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
      if (it.closed) ctx.closePath();
      ctx.stroke();
    }
  } else if (it.kind === "shape") {
    const col = strokeColor(pal, it.color, bg);
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = it.width;
    const x = Math.min(it.x, it.x + it.w);
    const y = Math.min(it.y, it.y + it.h);
    const w = Math.abs(it.w);
    const h = Math.abs(it.h);
    if (it.shape === "rect") {
      if (it.fill) { ctx.globalAlpha = 0.12; ctx.fillRect(x, y, w, h); ctx.globalAlpha = 1; }
      ctx.strokeRect(x, y, w, h);
    } else if (it.shape === "circle" || it.shape === "ellipse") {
      ctx.beginPath();
      ctx.ellipse(x + w * 0.5, y + h * 0.5, w * 0.5, h * 0.5, 0, 0, Math.PI * 2);
      if (it.fill) { ctx.globalAlpha = 0.12; ctx.fill(); ctx.globalAlpha = 1; }
      ctx.stroke();
    } else if (it.shape === "line") {
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(it.x, it.y);
      ctx.lineTo(it.x + it.w, it.y + it.h);
      ctx.stroke();
    } else if (it.shape === "frame") {
      ctx.setLineDash([7, 5]);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
      if (it.label) {
        ctx.font = "600 12px system-ui, sans-serif";
        ctx.fillText(it.label, x + 6, y - 6);
      }
    }
  } else if (it.kind === "connector") {
    const col = strokeColor(pal, it.color, bg);
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(it.x1, it.y1);
    ctx.lineTo(it.x2, it.y2);
    ctx.stroke();
    drawArrowHead(ctx, it.x1, it.y1, it.x2, it.y2, 10);
    const mx = (it.x1 + it.x2) * 0.5;
    const my = (it.y1 + it.y2) * 0.5;
    if (it.style === "revolute") {
      ctx.fillStyle = bg === "blueprint" ? pal.blueprint : bg === "paper" ? pal.paper : pal.bg;
      ctx.beginPath(); ctx.arc(mx, my, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(mx, my, 3, 0, Math.PI * 2); ctx.fill();
    } else if (it.style === "slider") {
      ctx.fillStyle = bg === "blueprint" ? pal.blueprint : bg === "paper" ? pal.paper : pal.bg;
      ctx.fillRect(mx - 10, my - 7, 20, 14);
      ctx.strokeRect(mx - 10, my - 7, 20, 14);
      ctx.beginPath(); ctx.moveTo(mx - 6, my); ctx.lineTo(mx + 6, my); ctx.stroke();
    } else if (it.style === "fixed") {
      ctx.beginPath();
      ctx.moveTo(mx - 10, my); ctx.lineTo(mx + 10, my);
      for (let i = -8; i <= 8; i += 4) { ctx.moveTo(mx + i, my); ctx.lineTo(mx + i - 3, my + 6); }
      ctx.stroke();
    }
    if (it.label) {
      ctx.font = "600 11px system-ui, sans-serif";
      const tw = ctx.measureText(it.label).width;
      ctx.fillStyle = bg === "blueprint" ? pal.blueprint : pal.paper;
      ctx.fillRect(mx - tw * 0.5 - 3, my - 24, tw + 6, 15);
      ctx.fillStyle = col;
      ctx.fillText(it.label, mx - tw * 0.5, my - 13);
    }
  } else if (it.kind === "dimension") {
    const col = strokeColor(pal, it.color, bg);
    const dx = it.x2 - it.x1;
    const dy = it.y2 - it.y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const off = it.offset ?? 22;
    const ax = it.x1 + nx * off, ay = it.y1 + ny * off;
    const bx = it.x2 + nx * off, by = it.y2 + ny * off;
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(it.x1, it.y1); ctx.lineTo(ax + nx * 4, ay + ny * 4);
    ctx.moveTo(it.x2, it.y2); ctx.lineTo(bx + nx * 4, by + ny * 4);
    ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
    ctx.stroke();
    drawArrowHead(ctx, bx, by, ax, ay, 7);
    drawArrowHead(ctx, ax, ay, bx, by, 7);
    const label = it.unit && !it.value.toLowerCase().includes(it.unit.toLowerCase()) ? `${it.value} ${it.unit}` : it.value;
    const mx = (ax + bx) * 0.5;
    const my = (ay + by) * 0.5;
    ctx.font = "600 12px system-ui, sans-serif";
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = bg === "blueprint" ? pal.blueprint : bg === "paper" ? pal.paper : pal.bg;
    ctx.fillRect(mx - tw * 0.5 - 4, my - 9, tw + 8, 18);
    ctx.fillStyle = col;
    ctx.fillText(label, mx - tw * 0.5, my + 4);
  } else if (it.kind === "text") {
    const size = it.size ?? 14;
    const lines = it.text.split("\n");
    const b = itemBounds(it);
    if (it.style === "note") {
      ctx.fillStyle = pal.noteBg;
      ctx.strokeStyle = pal.noteBorder;
      ctx.lineWidth = 1;
      ctx.fillRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
      ctx.strokeRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
      ctx.fillStyle = pal.badgeFg;
    } else {
      ctx.fillStyle = strokeColor(pal, it.color, bg);
    }
    ctx.font = `${it.style === "note" ? 400 : 500} ${size}px system-ui, sans-serif`;
    lines.forEach((line, i) => {
      ctx.fillText(line, b.minX + (it.style === "note" ? 10 : 2), b.minY + size + (it.style === "note" ? 8 : 2) + i * size * 1.35);
    });
  } else if (it.kind === "image") {
    const img = s.images?.get(it.src);
    ctx.globalAlpha = it.opacity ?? 1;
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, it.x, it.y, it.w, it.h);
    } else {
      ctx.strokeStyle = pal.grid;
      ctx.strokeRect(it.x, it.y, it.w, it.h);
      ctx.fillStyle = pal.ink;
      ctx.font = "12px system-ui, sans-serif";
      ctx.fillText(it.name || "Image", it.x + 8, it.y + 20);
    }
  } else if (it.kind === "cad_ref") {
    const b = itemBounds(it);
    ctx.fillStyle = pal.blue;
    ctx.beginPath();
    ctx.roundRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY, 14);
    ctx.fill();
    ctx.fillStyle = pal.paper;
    ctx.font = "600 12px system-ui, sans-serif";
    ctx.fillText(`CAD: ${it.targetName}`, b.minX + 12, b.minY + 19);
  }
  ctx.restore();
}

export function drawCanvasScene(ctx: CanvasRenderingContext2D, s: SceneState) {
  drawGrid(ctx, s);
  ctx.save();
  ctx.translate(s.panX, s.panY);
  ctx.scale(s.zoom, s.zoom);
  for (const it of s.items) drawItem(ctx, it, s);
  if (s.draft) drawItem(ctx, s.draft, s);

  if (s.selectedId) {
    const sel = s.items.find((x) => x.id === s.selectedId);
    if (sel) {
      const b = itemBounds(sel);
      ctx.save();
      ctx.strokeStyle = s.palette.select;
      ctx.lineWidth = 1.5 / s.zoom;
      ctx.setLineDash([5 / s.zoom, 4 / s.zoom]);
      ctx.strokeRect(b.minX - 4 / s.zoom, b.minY - 4 / s.zoom, b.maxX - b.minX + 8 / s.zoom, b.maxY - b.minY + 8 / s.zoom);
      ctx.restore();
    }
  }

  if (s.aiTags) {
    const inv = 1 / s.zoom;
    ctx.save();
    ctx.font = `700 ${11 * inv}px system-ui, sans-serif`;
    for (const it of s.items) {
      const tag = s.aiTags[it.id];
      if (!tag) continue;
      const b = itemBounds(it);
      const tw = ctx.measureText(tag).width + 8 * inv;
      const bh = 16 * inv;
      const bx = b.minX - 2 * inv;
      const by = b.minY - bh - 2 * inv;
      ctx.fillStyle = s.palette.badgeBg;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, bh, 4 * inv);
      ctx.fill();
      ctx.fillStyle = s.palette.badgeFg;
      ctx.fillText(tag, bx + 4 * inv, by + 12 * inv);
    }
    ctx.restore();
  }
  ctx.restore();
}

/**
 * Render an offscreen high-contrast PNG snapshot (<= 1280px) with `#1..#N` badges,
 * `+X/+Y` axes, and a mm scale bar so the AI Assistant visually grounds every tag.
 */
export function renderCanvasForAi(
  tab: Tab | undefined,
  doc?: Document | null,
  graph?: CanvasGraph,
  images?: Map<string, HTMLImageElement>,
): { media_type: "image/png"; data: string } | null {
  if (typeof document === "undefined") return null;
  const { settings, items } = readCanvasTab(tab);
  if (!items.length) return null;
  const g = graph ?? buildCanvasGraph(tab, doc);
  const b = canvasBounds(items);
  if (!b) return null;

  const pad = 56;
  const worldW = Math.max(80, b.maxX - b.minX + pad * 2);
  const worldH = Math.max(80, b.maxY - b.minY + pad * 2);
  const maxSide = 1280;
  const zoom = Math.min(2, maxSide / Math.max(worldW, worldH));
  const width = Math.max(240, Math.round(worldW * zoom));
  const height = Math.max(180, Math.round(worldH * zoom));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const palette = canvasPalette();
  const panX = (pad - b.minX) * zoom;
  const panY = (pad - b.minY) * zoom;

  drawCanvasScene(ctx, {
    width,
    height,
    panX,
    panY,
    zoom,
    settings: { ...settings, bg: "paper", grid: settings.grid === "none" ? "dots" : settings.grid },
    items,
    images,
    palette,
    aiTags: g.tagById,
  });

  // Origin axes (+X right, +Y up) & mm scale bar overlay
  ctx.save();
  ctx.font = "600 11px system-ui, sans-serif";
  ctx.fillStyle = palette.badgeBg;
  ctx.fillRect(10, 10, 180, 22);
  ctx.fillStyle = palette.badgeFg;
  ctx.fillText(`Plane: ${settings.view_plane} · 1mm=${g.scale.px_per_mm}px`, 16, 25);

  const barMm = g.bounds_mm[0] > 400 ? 100 : g.bounds_mm[0] > 120 ? 50 : 20;
  const barPx = Math.max(36, Math.min(200, barMm * g.scale.px_per_mm * zoom));
  const bx = 14;
  const by = height - 16;
  ctx.strokeStyle = palette.badgeFg;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(bx, by - 4); ctx.lineTo(bx, by); ctx.lineTo(bx + barPx, by); ctx.lineTo(bx + barPx, by - 4);
  ctx.stroke();
  ctx.fillStyle = palette.badgeFg;
  ctx.fillText(`${barMm} mm`, bx, by - 8);
  ctx.restore();

  const url = canvas.toDataURL("image/png");
  const idx = url.indexOf(",");
  return idx >= 0 ? { media_type: "image/png", data: url.slice(idx + 1) } : null;
}
