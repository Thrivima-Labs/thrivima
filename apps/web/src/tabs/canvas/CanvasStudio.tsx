/** Infinite free-space Canvas studio: stylus/mouse ink, shapes, joints, dimensions, notes, images & distraction-free fullscreen. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Circle,
  Download,
  Eraser,
  Frame,
  Highlighter,
  ImagePlus,
  Maximize2,
  Minimize2,
  Minus,
  MousePointer2,
  Pen,
  Ruler,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Type,
  ZoomIn,
} from "lucide-react";
import { useAgentSurfacePanel } from "../../ai/AssistantPanel";
import { canvasSurface, type CanvasSurfaceHost } from "../../ai/agent/canvas/surface";
import { runCommand } from "../../ui/commands";
import type { Document, Op } from "../../doc/types";
import type { DocSession } from "../../doc/session";
import type { RegenResult } from "../../partstudio/regen";
import { buildCanvasGraph, classifyStroke } from "./graph";
import {
  CANVAS_COLORS,
  deleteCanvasItemOp,
  hitTestItem,
  newCanvasId,
  nextZ,
  readCanvasTab,
  setCanvasItemOp,
  setCanvasSettingsOp,
  translateItem,
  canvasBounds,
  type CanvasBg,
  type CanvasColorToken,
  type CanvasConnectorStyle,
  type CanvasGrid,
  type CanvasItem,
  type CanvasSettings,
  type CanvasStroke,
  type CanvasViewPlane,
} from "./model";
import { canvasPalette, drawCanvasScene, renderCanvasForAi } from "./render";
import "./canvas.css";

export interface CanvasTabProps {
  session: DocSession;
  tabId: string;
  docId: string;
  mode: "local" | "server";
  regenFor: (tab: string, configuration?: string | null, preview?: Op[], signal?: AbortSignal) => Promise<RegenResult>;
  onOpenTab?: (tabId: string) => void;
  /** Optional server upload hook (returns `{ src, hash }`); falls back to resized local data URL. */
  uploadImage?: (file: File) => Promise<{ src: string; hash?: string } | null>;
}

type ToolId = "select" | "pen" | "highlighter" | "line" | "rect" | "circle" | "frame" | "connector" | "dimension" | "text" | "note" | "eraser";

interface InlineEdit {
  x: number;
  y: number;
  sx: number;
  sy: number;
  value: string;
  commit: (text: string) => void;
}

const TOOL_BUTTONS: { id: ToolId; label: string; key: string; icon: typeof Pen }[] = [
  { id: "select", label: "Select", key: "V", icon: MousePointer2 },
  { id: "pen", label: "Pen", key: "P", icon: Pen },
  { id: "highlighter", label: "Highlighter", key: "H", icon: Highlighter },
  { id: "line", label: "Line", key: "L", icon: Minus },
  { id: "rect", label: "Rectangle", key: "R", icon: Square },
  { id: "circle", label: "Circle", key: "O", icon: Circle },
  { id: "frame", label: "Frame", key: "F", icon: Frame },
  { id: "connector", label: "Arrow / Joint", key: "A", icon: ArrowUpRight },
  { id: "dimension", label: "Dimension", key: "D", icon: Ruler },
  { id: "text", label: "Text", key: "T", icon: Type },
  { id: "note", label: "Sticky note", key: "N", icon: StickyNote },
  { id: "eraser", label: "Eraser", key: "E", icon: Eraser },
];

async function fileToDataUrl(file: File): Promise<string> {
  const url = await new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error);
    r.readAsDataURL(file);
  });
  return new Promise<string>((res) => {
    const img = new Image();
    img.onload = () => {
      const max = 1400;
      const k = Math.min(1, max / Math.max(img.width, img.height));
      if (k >= 1) { res(url); return; }
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k);
      c.height = Math.round(img.height * k);
      c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
      res(c.toDataURL("image/jpeg", 0.86));
    };
    img.onerror = () => res(url);
    img.src = url;
  });
}

export function CanvasStudio({ session, tabId, docId, regenFor, onOpenTab, uploadImage }: CanvasTabProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const imgCache = useRef(new Map<string, HTMLImageElement>());

  const [doc, setDoc] = useState<Document>(() => session.doc());
  useEffect(() => session.subscribe(() => setDoc(session.doc())), [session]);

  const tab = doc.tabs[tabId];
  const { settings, items } = useMemo(() => readCanvasTab(tab), [tab]);
  const readOnly = session.role() === "viewer" || session.role() === "commenter";
  const editReason = readOnly ? "You can view this canvas but not change it." : null;

  const [tool, setTool] = useState<ToolId>("pen");
  const [color, setColor] = useState<CanvasColorToken>("ink");
  const [width, setWidth] = useState(2.5);
  const [connectorStyle, setConnectorStyle] = useState<CanvasConnectorStyle>("revolute");
  const [autoSnap, setAutoSnap] = useState(false);
  const [penOnly, setPenOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [editor, setEditor] = useState<InlineEdit | null>(null);
  const [view, setView] = useState({ panX: 0, panY: 0, zoom: 1 });
  const [draft, setDraft] = useState<CanvasItem | null>(null);
  const [spacePan, setSpacePan] = useState(false);
  const [imgTick, setImgTick] = useState(0);

  const viewRef = useRef(view);
  viewRef.current = view;
  const dragRef = useRef<
    | null
    | { mode: "pan"; x: number; y: number; px: number; py: number }
    | { mode: "draw"; draft: CanvasItem }
    | { mode: "move"; id: string; orig: CanvasItem; sx: number; sy: number }
    | { mode: "erase" }
  >(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number; cx: number; cy: number; zoom: number; panX: number; panY: number } | null>(null);

  const applyOp = useCallback((op: Op, label?: string) => {
    if (readOnly) return false;
    return session.apply(op, label ? { label } : undefined);
  }, [session, readOnly]);

  const updateSettings = useCallback((patch: Partial<CanvasSettings>) => {
    applyOp(setCanvasSettingsOp(tabId, { ...settings, ...patch }), "Updated canvas settings");
  }, [applyOp, tabId, settings]);

  const toWorld = useCallback((clientX: number, clientY: number): [number, number] => {
    const r = stageRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return [(clientX - r.left - v.panX) / v.zoom, (clientY - r.top - v.panY) / v.zoom];
  }, []);

  const toScreen = useCallback((wx: number, wy: number): [number, number] => {
    const v = viewRef.current;
    return [wx * v.zoom + v.panX, wy * v.zoom + v.panY];
  }, []);

  const fitContent = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const b = canvasBounds(items);
    if (!b) { setView({ panX: el.clientWidth * 0.5, panY: el.clientHeight * 0.5, zoom: 1 }); return; }
    const pad = 64;
    const w = Math.max(80, b.maxX - b.minX);
    const h = Math.max(80, b.maxY - b.minY);
    const zoom = Math.max(0.15, Math.min(3, Math.min((el.clientWidth - pad * 2) / w, (el.clientHeight - pad * 2) / h)));
    setView({
      zoom,
      panX: el.clientWidth * 0.5 - ((b.minX + b.maxX) * 0.5) * zoom,
      panY: el.clientHeight * 0.5 - ((b.minY + b.maxY) * 0.5) * zoom,
    });
  }, [items]);

  // Center initial empty view once
  useEffect(() => {
    const el = stageRef.current;
    if (el && viewRef.current.panX === 0 && viewRef.current.panY === 0) fitContent();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Preload image items
  useEffect(() => {
    for (const it of items) {
      if (it.kind !== "image" || imgCache.current.has(it.src)) continue;
      const img = new Image();
      img.onload = () => setImgTick((t) => t + 1);
      img.src = it.src;
      imgCache.current.set(it.src, img);
    }
  }, [items]);

  // Render scene on HiDPI canvas
  const redraw = useCallback(() => {
    const c = canvasRef.current;
    const stage = stageRef.current;
    if (!c || !stage) return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (w <= 0 || h <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawCanvasScene(ctx, {
      width: w,
      height: h,
      panX: view.panX,
      panY: view.panY,
      zoom: view.zoom,
      settings,
      items,
      selectedId,
      draft,
      images: imgCache.current,
      palette: canvasPalette(rootRef.current),
    });
  }, [view, settings, items, selectedId, draft, imgTick]);

  useEffect(() => { redraw(); }, [redraw]);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => redraw());
    ro.observe(stage);
    return () => ro.disconnect();
  }, [redraw]);

  // Sync native fullscreen exits (e.g. browser Esc)
  useEffect(() => {
    const onFs = () => {
      if (!document.fullscreenElement) setFullscreen(false);
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const toggleFullscreen = useCallback(() => {
    setFullscreen((prev) => {
      const next = !prev;
      if (next) {
        void rootRef.current?.requestFullscreen?.().catch(() => {});
      } else if (document.fullscreenElement) {
        void document.exitFullscreen?.().catch(() => {});
      }
      return next;
    });
  }, []);

  const insertImageFile = useCallback(async (file: File, worldPos?: [number, number]) => {
    if (readOnly || !file.type.startsWith("image/")) return;
    let src = "";
    let hash: string | undefined;
    try {
      const uploaded = uploadImage ? await uploadImage(file) : null;
      if (uploaded) { src = uploaded.src; hash = uploaded.hash; }
      else src = await fileToDataUrl(file);
    } catch {
      src = await fileToDataUrl(file);
    }
    const img = new Image();
    img.onload = () => {
      const maxW = 360;
      const k = Math.min(1, maxW / Math.max(1, img.width));
      const w = Math.max(40, Math.round(img.width * k));
      const h = Math.max(40, Math.round(img.height * k));
      const [wx, wy] = worldPos ?? toWorld(stageRef.current!.getBoundingClientRect().left + stageRef.current!.clientWidth * 0.5, stageRef.current!.getBoundingClientRect().top + stageRef.current!.clientHeight * 0.5);
      imgCache.current.set(src, img);
      const item: CanvasItem = { id: newCanvasId("img"), kind: "image", x: wx - w * 0.5, y: wy - h * 0.5, w, h, src, hash, name: file.name, z: nextZ(items) };
      applyOp(setCanvasItemOp(tabId, item), `Imported ${file.name}`);
      setSelectedId(item.id);
    };
    img.src = src;
  }, [readOnly, uploadImage, toWorld, items, applyOp, tabId]);

  // Clipboard image paste
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = Array.from(e.clipboardData?.files ?? []).find((x) => x.type.startsWith("image/"));
      if (f) { e.preventDefault(); void insertImageFile(f); }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [insertImageFile]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === " ") { setSpacePan(true); return; }
      if (e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); toggleFullscreen(); return; }
      if (e.key === "Escape" && fullscreen && !editor) { toggleFullscreen(); return; }
      if ((e.key === "Delete" || e.key === "Backspace") && selectedId && !readOnly) {
        applyOp(deleteCanvasItemOp(tabId, selectedId), "Deleted canvas item");
        setSelectedId(null);
        return;
      }
      if (e.key === "0") { fitContent(); return; }
      const hit = TOOL_BUTTONS.find((b) => b.key.toLowerCase() === e.key.toLowerCase());
      if (hit && !e.metaKey && !e.ctrlKey && !e.altKey) setTool(hit.id);
    };
    const onUp = (e: KeyboardEvent) => { if (e.key === " ") setSpacePan(false); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onUp);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("keyup", onUp); };
  }, [toggleFullscreen, fullscreen, editor, selectedId, readOnly, applyOp, tabId, fitContent]);

  const openEditor = useCallback((wx: number, wy: number, initial: string, commit: (text: string) => void) => {
    const [sx, sy] = toScreen(wx, wy);
    setEditor({ x: wx, y: wy, sx, sy, value: initial, commit });
  }, [toScreen]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (editor) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Two-finger pinch zoom / pan
    if (pointers.current.size === 2) {
      const [a, b] = Array.from(pointers.current.values());
      pinchRef.current = {
        dist: Math.max(10, Math.hypot(b.x - a.x, b.y - a.y)),
        cx: (a.x + b.x) * 0.5,
        cy: (a.y + b.y) * 0.5,
        zoom: viewRef.current.zoom,
        panX: viewRef.current.panX,
        panY: viewRef.current.panY,
      };
      dragRef.current = null;
      setDraft(null);
      return;
    }

    const palmPan = penOnly && e.pointerType === "touch";
    if (e.button === 1 || spacePan || palmPan) {
      dragRef.current = { mode: "pan", x: e.clientX, y: e.clientY, px: viewRef.current.panX, py: viewRef.current.panY };
      return;
    }
    const [wx, wy] = toWorld(e.clientX, e.clientY);

    if (tool === "select") {
      const hit = hitTestItem(items, wx, wy, 10 / viewRef.current.zoom);
      setSelectedId(hit?.id ?? null);
      if (hit?.kind === "cad_ref" && onOpenTab && e.detail === 2) {
        onOpenTab(hit.targetTabId);
        return;
      }
      if (hit && e.detail === 2 && (hit.kind === "text" || hit.kind === "dimension" || hit.kind === "connector" || (hit.kind === "shape" && hit.shape === "frame"))) {
        const cur = hit.kind === "text" ? hit.text : hit.kind === "dimension" ? hit.value : hit.label ?? "";
        openEditor(wx, wy, cur, (val) => {
          if (!val.trim()) return;
          const next = hit.kind === "text" ? { ...hit, text: val } : hit.kind === "dimension" ? { ...hit, value: val } : { ...hit, label: val };
          applyOp(setCanvasItemOp(tabId, next), "Edited canvas label");
        });
        return;
      }
      if (hit && !readOnly && !(hit.kind === "image" && hit.locked)) {
        dragRef.current = { mode: "move", id: hit.id, orig: hit, sx: wx, sy: wy };
      } else {
        dragRef.current = { mode: "pan", x: e.clientX, y: e.clientY, px: viewRef.current.panX, py: viewRef.current.panY };
      }
      return;
    }
    if (readOnly) return;

    if (tool === "eraser") {
      dragRef.current = { mode: "erase" };
      const hit = hitTestItem(items, wx, wy, 12 / viewRef.current.zoom);
      if (hit) applyOp(deleteCanvasItemOp(tabId, hit.id), "Erased item");
      return;
    }
    if (tool === "text" || tool === "note") {
      const style: "label" | "note" = tool === "note" ? "note" : "label";
      openEditor(wx, wy, "", (val) => {
        if (!val.trim()) return;
        const item: CanvasItem = { id: newCanvasId("txt"), kind: "text", style, x: wx, y: wy, text: val, color, z: nextZ(items) };
        applyOp(setCanvasItemOp(tabId, item), `Added ${style}`);
      });
      return;
    }

    const z = nextZ(items);
    let d: CanvasItem;
    if (tool === "pen" || tool === "highlighter") {
      d = { id: newCanvasId("str"), kind: "stroke", points: [[wx, wy, e.pointerType === "pen" ? e.pressure : 0.5]], color, width, highlighter: tool === "highlighter" || undefined, z };
    } else if (tool === "connector") {
      d = { id: newCanvasId("con"), kind: "connector", style: connectorStyle, x1: wx, y1: wy, x2: wx, y2: wy, color, z };
    } else if (tool === "dimension") {
      d = { id: newCanvasId("dim"), kind: "dimension", x1: wx, y1: wy, x2: wx, y2: wy, value: "", color, z };
    } else {
      d = { id: newCanvasId("shp"), kind: "shape", shape: tool, x: wx, y: wy, w: 0, h: 0, color, width, z };
    }
    dragRef.current = { mode: "draw", draft: d };
    setDraft(d);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinchRef.current && pointers.current.size === 2) {
      const [a, b] = Array.from(pointers.current.values());
      const dist = Math.max(10, Math.hypot(b.x - a.x, b.y - a.y));
      const cx = (a.x + b.x) * 0.5;
      const cy = (a.y + b.y) * 0.5;
      const p = pinchRef.current;
      const nextZoom = Math.max(0.15, Math.min(4, p.zoom * (dist / p.dist)));
      setView({
        zoom: nextZoom,
        panX: cx - ((p.cx - p.panX) / p.zoom) * nextZoom,
        panY: cy - ((p.cy - p.panY) / p.zoom) * nextZoom,
      });
      return;
    }

    const drag = dragRef.current;
    if (!drag) return;
    if (drag.mode === "pan") {
      setView((v) => ({ ...v, panX: drag.px + (e.clientX - drag.x), panY: drag.py + (e.clientY - drag.y) }));
      return;
    }
    const [wx, wy] = toWorld(e.clientX, e.clientY);
    if (drag.mode === "erase") {
      const hit = hitTestItem(items, wx, wy, 12 / viewRef.current.zoom);
      if (hit) applyOp(deleteCanvasItemOp(tabId, hit.id), "Erased item");
      return;
    }
    if (drag.mode === "move") {
      const moved = translateItem(drag.orig, wx - drag.sx, wy - drag.sy);
      setDraft(moved);
      return;
    }
    if (drag.mode === "draw") {
      const cur = drag.draft;
      let next: CanvasItem = cur;
      if (cur.kind === "stroke") {
        const events = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [e.nativeEvent];
        const pts = [...cur.points];
        for (const ev of events) {
          const [ex, ey] = toWorld(ev.clientX, ev.clientY);
          const last = pts[pts.length - 1];
          if (!last || Math.hypot(ex - last[0], ey - last[1]) >= 1.5 / viewRef.current.zoom) {
            pts.push([ex, ey, ev.pointerType === "pen" ? ev.pressure : 0.5]);
          }
        }
        next = { ...cur, points: pts };
      } else if (cur.kind === "connector" || cur.kind === "dimension") {
        next = { ...cur, x2: wx, y2: wy };
      } else if (cur.kind === "shape") {
        next = { ...cur, w: wx - cur.x, h: wy - cur.y };
      }
      drag.draft = next;
      setDraft(next);
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchRef.current = null;
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (drag.mode === "move" && draft) {
      applyOp(setCanvasItemOp(tabId, draft), "Moved canvas item");
      setDraft(null);
      return;
    }
    if (drag.mode === "draw") {
      let fin = drag.draft;
      setDraft(null);
      if (fin.kind === "stroke" && autoSnap && !fin.highlighter) {
        const rec = classifyStroke(fin as CanvasStroke);
        if (rec.recognized === "straight_segment" && rec.start && rec.end) {
          fin = { id: fin.id, kind: "shape", shape: "line", x: rec.start[0], y: rec.start[1], w: rec.end[0] - rec.start[0], h: rec.end[1] - rec.start[1], color: fin.color, width: fin.width, z: fin.z };
        } else if (rec.recognized === "circle" && rec.center && rec.radius) {
          fin = { id: fin.id, kind: "shape", shape: "circle", x: rec.center[0] - rec.radius, y: rec.center[1] - rec.radius, w: rec.radius * 2, h: rec.radius * 2, color: fin.color, width: fin.width, z: fin.z };
        } else if (rec.recognized === "rectangle" && rec.center && rec.width && rec.height) {
          fin = { id: fin.id, kind: "shape", shape: "rect", x: rec.center[0] - rec.width * 0.5, y: rec.center[1] - rec.height * 0.5, w: rec.width, h: rec.height, color: fin.color, width: fin.width, z: fin.z };
        }
      }
      if (fin.kind === "dimension") {
        const px = Math.hypot(fin.x2 - fin.x1, fin.y2 - fin.y1);
        if (px < 8) return;
        const estMm = Math.round(px / settings.scale_px_per_mm);
        openEditor((fin.x1 + fin.x2) * 0.5, (fin.y1 + fin.y2) * 0.5, `${estMm} mm`, (val) => {
          if (!val.trim()) return;
          applyOp(setCanvasItemOp(tabId, { ...fin, value: val.trim() }), "Added dimension");
        });
        return;
      }
      if (fin.kind === "shape" && fin.shape === "frame") {
        if (Math.abs(fin.w) < 20 || Math.abs(fin.h) < 20) return;
        openEditor(fin.x, fin.y, "", (val) => {
          applyOp(setCanvasItemOp(tabId, { ...fin, ...(val.trim() ? { label: val.trim() } : {}) }), "Added frame");
        });
        return;
      }
      if (fin.kind === "connector" && Math.hypot(fin.x2 - fin.x1, fin.y2 - fin.y1) < 10) return;
      if (fin.kind === "shape" && Math.hypot(fin.w, fin.h) < 4) return;
      applyOp(setCanvasItemOp(tabId, fin), "Drew on canvas");
    }
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const r = stageRef.current!.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    setView((v) => {
      const next = Math.max(0.15, Math.min(4, v.zoom * factor));
      return { zoom: next, panX: mx - ((mx - v.panX) / v.zoom) * next, panY: my - ((my - v.panY) / v.zoom) * next };
    });
  };

  const exportPng = () => {
    const snap = renderCanvasForAi(tab, doc, buildCanvasGraph(tab, doc), imgCache.current);
    if (!snap) return;
    const a = document.createElement("a");
    a.href = `data:image/png;base64,${snap.data}`;
    a.download = `${(tab?.name || "canvas").replace(/[^a-z0-9_-]+/gi, "_")}.png`;
    a.click();
  };

  // Register AI Assistant surface so the right-hand Assistant panel translates this Canvas to CAD
  const host = useMemo<CanvasSurfaceHost>(
    () => ({
      tabId,
      tabName: () => session.doc().tabs[tabId]?.name ?? "Canvas",
      doc: () => session.doc(),
      apply: (op, label) => session.apply(op, label ? { label } : undefined),
      undo: () => session.undo(),
      readOnlyReason: () => editReason,
      regenFor: (t, cfg) => regenFor(t, cfg),
      regenPreviewFor: (t, cfg, ops, signal) => regenFor(t, cfg, ops, signal),
      nextId: () => newCanvasId("ai"),
      onOpenTab,
      itemCount: () => items.length,
      renderSnapshot: (t, d) => renderCanvasForAi(t, d, buildCanvasGraph(t, d), imgCache.current),
    }),
    [session, tabId, editReason, regenFor, onOpenTab, items.length],
  );
  const surface = useMemo(() => canvasSurface(host), [host]);
  useAgentSurfacePanel(surface, [items.length, readOnly], {
    description: "Sketch-to-CAD Assistant: translate your Canvas drawing into Components and Assemblies",
  });

  const designInCad = () => {
    if (fullscreen) toggleFullscreen();
    void runCommand("panel.assistant");
  };

  return (
    <div ref={rootRef} className={`cv-root${fullscreen ? " is-fullscreen" : ""}`} data-doc={docId}>
      <div
        ref={stageRef}
        className={`cv-stage${spacePan ? " is-panning" : ""}`}
        data-tool={tool}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = Array.from(e.dataTransfer.files).find((x) => x.type.startsWith("image/"));
          if (f) void insertImageFile(f, toWorld(e.clientX, e.clientY));
        }}
      >
        <canvas
          ref={canvasRef}
          className="cv-canvas"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onWheel={onWheel}
        />

        {!items.length && !draft && (
          <div className="cv-empty">
            <div>Free-space ideation board — sketch with stylus or mouse, drop images, add dimensions &amp; notes, then click <strong>Design in CAD</strong>.</div>
          </div>
        )}

        {editor && (
          <textarea
            className="cv-editor"
            autoFocus
            rows={2}
            style={{ left: Math.max(8, editor.sx), top: Math.max(8, editor.sy) }}
            value={editor.value}
            onChange={(e) => setEditor({ ...editor, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape") { setEditor(null); return; }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                editor.commit(editor.value);
                setEditor(null);
              }
            }}
            onBlur={() => { editor.commit(editor.value); setEditor(null); }}
          />
        )}

        {/* Top bar */}
        <div className="cv-top">
          <div className="cv-pill">
            {CANVAS_COLORS.map((c) => (
              <button key={c} className={`cv-swatch${color === c ? " is-on" : ""}`} data-c={c} title={c} aria-label={c} onClick={() => setColor(c)} />
            ))}
            <span className="cv-sep" />
            {[1.5, 2.5, 5].map((w, i) => (
              <button key={w} className={`cv-btn${width === w ? " is-on" : ""}`} title={`Stroke ${["S", "M", "L"][i]}`} onClick={() => setWidth(w)}>
                {["S", "M", "L"][i]}
              </button>
            ))}
            {tool === "connector" && (
              <>
                <span className="cv-sep" />
                <select className="cv-select" aria-label="Connector style" value={connectorStyle} onChange={(e) => setConnectorStyle(e.target.value as CanvasConnectorStyle)}>
                  <option value="revolute">Revolute</option>
                  <option value="slider">Slider</option>
                  <option value="fixed">Fixed</option>
                  <option value="arrow">Arrow</option>
                  <option value="callout">Callout</option>
                </select>
              </>
            )}
            <span className="cv-sep" />
            <button className={`cv-btn${autoSnap ? " is-on" : ""}`} title="Auto-snap rough hand strokes to lines, circles & rectangles" onClick={() => setAutoSnap((v) => !v)}>Snap</button>
            <button className={`cv-btn${penOnly ? " is-on" : ""}`} title="Stylus-only drawing (touch pans & pinch-zooms)" onClick={() => setPenOnly((v) => !v)}>Pen only</button>
          </div>

          <div className="cv-pill">
            {!fullscreen && (
              <>
                <select className="cv-select" aria-label="Grid" value={settings.grid} onChange={(e) => updateSettings({ grid: e.target.value as CanvasGrid })}>
                  <option value="dots">Dots</option>
                  <option value="lines">Lines</option>
                  <option value="iso">Iso</option>
                  <option value="none">No grid</option>
                </select>
                <select className="cv-select" aria-label="Background" value={settings.bg} onChange={(e) => updateSettings({ bg: e.target.value as CanvasBg })}>
                  <option value="theme">Theme</option>
                  <option value="paper">Paper</option>
                  <option value="blueprint">Blueprint</option>
                </select>
                <select className="cv-select" aria-label="CAD plane" value={settings.view_plane} onChange={(e) => updateSettings({ view_plane: e.target.value as CanvasViewPlane })}>
                  <option value="front">Front</option>
                  <option value="top">Top</option>
                  <option value="right">Right</option>
                  <option value="iso">Iso</option>
                  <option value="free">Free</option>
                </select>
                <button className="cv-btn" title="Fit to content (0)" onClick={fitContent}><ZoomIn size={14} /></button>
                <button className="cv-btn" title="Export annotated PNG" onClick={exportPng}><Download size={14} /></button>
                {selectedId && !readOnly && (
                  <button className="cv-btn" title="Delete selected" onClick={() => { applyOp(deleteCanvasItemOp(tabId, selectedId), "Deleted item"); setSelectedId(null); }}>
                    <Trash2 size={14} />
                  </button>
                )}
              </>
            )}
            <button className="cv-btn is-primary" title="Open Assistant to design this sketch in CAD" onClick={designInCad}>
              <Sparkles size={14} /> Design in CAD
            </button>
            <button className="cv-btn" title={fullscreen ? "Exit fullscreen (Esc / Shift+F)" : "Distraction-free fullscreen (Shift+F)"} onClick={toggleFullscreen}>
              {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          </div>
        </div>

        {/* Floating bottom tool dock */}
        <div className="cv-pill cv-dock" role="toolbar" aria-label="Canvas tools">
          {TOOL_BUTTONS.map(({ id, label, key, icon: Icon }) => (
            <button
              key={id}
              className={`cv-btn${tool === id ? " is-on" : ""}`}
              title={`${label} (${key})`}
              aria-label={label}
              aria-pressed={tool === id}
              onClick={() => setTool(id)}
            >
              <Icon size={15} />
            </button>
          ))}
          <span className="cv-sep" />
          <button className="cv-btn" title="Import image (I)" aria-label="Import image" disabled={readOnly} onClick={() => fileRef.current?.click()}>
            <ImagePlus size={15} />
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void insertImageFile(f);
              e.target.value = "";
            }}
          />
        </div>
      </div>
    </div>
  );
}
