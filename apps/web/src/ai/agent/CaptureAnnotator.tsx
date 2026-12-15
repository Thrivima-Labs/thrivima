/**
 * Interactive image region annotator for "Capture window as context" and
 * pending image attachments. Lets the user draw numbered regions (box,
 * freehand lasso, circle, arrow, pin) with optional callout notes, burns crisp
 * overlays into the exported PNG, and—when annotating a live 3D viewport
 * capture—grounds each region to its underlying B-rep faces/edges/mm spot via
 * `ViewportHandle.markPick`.
 */
import { phrase } from "../../i18n";
import {
  ArrowUpRight,
  Circle,
  Crosshair,
  Lasso,
  Redo2,
  Square,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type PointerEvent as ReactPointerEvent } from "react";
import { Button, Dialog, IconButton, Spinner } from "../../ui";
import { ICON_STROKE } from "../../ui/components/cx";
import { coalescedEvents } from "../../ui/lib/stylus";
import type { MarkPick, ScreenPoint } from "../../viewport/strokeSelect";
import {
  ANNOTATION_COLORS,
  annotatedFileName,
  describeGrounding,
  exportAnnotatedBlob,
  renderAnnotationsToCanvas,
  sampleViewportStroke,
  simplifyPoints,
  summarizeMarkPick,
  type AnnotationColorId,
  type AnnotationItem,
  type AnnotationTool,
  type NormPoint,
  type StrokeWeight,
} from "./annotations";

export interface CaptureAnnotatorResult {
  blob: Blob;
  fileName: string;
  width: number;
  height: number;
  annotations: AnnotationItem[];
  /** True when the user chose "Attach original" (or left zero annotations). */
  unannotated: boolean;
}

export interface CaptureAnnotatorProps {
  /** Clean un-burned image blob to annotate. */
  sourceBlob: Blob;
  /** Original file name (e.g. "View · Component 1 · 14:05.png"). */
  fileName: string;
  /** Previously drawn annotations (when re-editing a pending chip). */
  initialAnnotations?: AnnotationItem[];
  /**
   * Optional 3D viewport hit-tester from the capture moment: maps viewport CSS
   * pixel strokes back to exact B-rep faces, edges, corners, and 3D mm coords.
   */
  grounder?: {
    viewportW: number;
    viewportH: number;
    markPick: (stroke: readonly ScreenPoint[]) => MarkPick;
  } | null;
  /** True when editing an already-attached pending chip (changes button wording). */
  editing?: boolean;
  onCancel(): void;
  onApply(result: CaptureAnnotatorResult): void;
}

const TOOLS: { id: AnnotationTool; label: string; key: string; icon: ComponentType<{ size?: number; "aria-hidden"?: boolean }> }[] = [
  { id: "rect", label: "Box region", key: "1", icon: Square },
  { id: "freehand", label: "Freehand / Lasso", key: "2", icon: Lasso },
  { id: "ellipse", label: "Circle / Oval", key: "3", icon: Circle },
  { id: "arrow", label: "Arrow pointer", key: "4", icon: ArrowUpRight },
  { id: "pin", label: "Target pin", key: "5", icon: Crosshair },
];

const WEIGHTS: { id: StrokeWeight; label: string }[] = [
  { id: "thin", label: "Thin" },
  { id: "medium", label: "Med" },
  { id: "bold", label: "Bold" },
];

let annotSeq = 0;

export default function CaptureAnnotator({
  sourceBlob,
  fileName,
  initialAnnotations = [],
  grounder = null,
  editing = false,
  onCancel,
  onApply,
}: CaptureAnnotatorProps) {
  const [tool, setTool] = useState<AnnotationTool>("rect");
  const [color, setColor] = useState<AnnotationColorId>("red");
  const [weight, setWeight] = useState<StrokeWeight>("medium");
  const [items, setItems] = useState<AnnotationItem[]>(() => initialAnnotations);
  const [undoStack, setUndoStack] = useState<AnnotationItem[][]>([]);
  const [redoStack, setRedoStack] = useState<AnnotationItem[][]>([]);
  const [draft, setDraft] = useState<AnnotationItem | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef<{ pointerId: number; rect: DOMRect; item: AnnotationItem } | null>(null);
  const noteInputRefs = useRef(new Map<string, HTMLInputElement>());

  const imgUrl = useMemo(() => URL.createObjectURL(sourceBlob), [sourceBlob]);
  useEffect(() => () => URL.revokeObjectURL(imgUrl), [imgUrl]);

  const commit = useCallback((next: AnnotationItem[]) => {
    setItems((prev) => {
      setUndoStack((u) => [...u.slice(-29), prev]);
      setRedoStack([]);
      return next;
    });
  }, []);

  const undo = useCallback(() => {
    setUndoStack((u) => {
      if (!u.length) return u;
      const prev = u[u.length - 1];
      setItems((cur) => {
        setRedoStack((r) => [...r.slice(-29), cur]);
        return prev;
      });
      return u.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setRedoStack((r) => {
      if (!r.length) return r;
      const next = r[r.length - 1];
      setItems((cur) => {
        setUndoStack((u) => [...u.slice(-29), cur]);
        return next;
      });
      return r.slice(0, -1);
    });
  }, []);

  const clearAll = useCallback(() => {
    if (!items.length) return;
    commit([]);
    setActiveId(null);
  }, [items.length, commit]);

  // Keyboard shortcuts (1–5 for tools, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z redo) when not typing in a note input.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !inInput) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y" && !inInput) {
        e.preventDefault();
        redo();
        return;
      }
      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;
      const match = TOOLS.find((t) => t.key === e.key);
      if (match) {
        e.preventDefault();
        setTool(match.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  // Keep the overlay canvas sized to the displayed image and re-render annotations cleanly.
  const redraw = useCallback(() => {
    const canvas = overlayRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    const w = img.clientWidth;
    const h = img.clientHeight;
    if (w < 1 || h < 1) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const all = draft ? [...items, draft] : items;
    renderAnnotationsToCanvas(ctx, w, h, all, { activeId });
  }, [items, draft, activeId]);

  useEffect(() => {
    redraw();
  }, [redraw, imgSize]);

  useEffect(() => {
    const img = imgRef.current;
    if (!img || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => redraw());
    ro.observe(img);
    return () => ro.disconnect();
  }, [redraw]);

  const toNorm = (clientX: number, clientY: number, rect: DOMRect): NormPoint => [
    Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width))),
    Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height))),
  ];

  const groundItem = useCallback(
    (item: AnnotationItem): AnnotationItem => {
      if (!grounder) return item;
      try {
        const stroke = sampleViewportStroke(item, grounder.viewportW, grounder.viewportH);
        if (!stroke.length) return item;
        const pick = grounder.markPick(stroke);
        const cad = summarizeMarkPick(pick);
        return cad ? { ...item, cad } : item;
      } catch {
        return item;
      }
    },
    [grounder],
  );

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const canvas = overlayRef.current;
    if (!canvas) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    const p = toNorm(e.clientX, e.clientY, rect);
    const id = `ann_${++annotSeq}`;
    if (tool === "pin") {
      const created = groundItem({ id, tool: "pin", color, weight, points: [p] });
      commit([...items, created]);
      setActiveId(id);
      return;
    }
    const item: AnnotationItem = {
      id,
      tool,
      color,
      weight,
      points: tool === "freehand" ? [p] : [p, p],
    };
    drawingRef.current = { pointerId: e.pointerId, rect, item };
    setDraft(item);
    setActiveId(id);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drawingRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.preventDefault();
    if (d.item.tool === "freehand") {
      const samples = coalescedEvents(e.nativeEvent).map((ev) => toNorm(ev.clientX, ev.clientY, d.rect));
      d.item = { ...d.item, points: [...d.item.points, ...samples] };
    } else {
      const p = toNorm(e.clientX, e.clientY, d.rect);
      d.item = { ...d.item, points: [d.item.points[0], p] };
    }
    setDraft(d.item);
  };

  const finishStroke = (e: ReactPointerEvent<HTMLCanvasElement>, cancelled = false) => {
    const d = drawingRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drawingRef.current = null;
    setDraft(null);
    if (cancelled) return;

    let finalItem = d.item;
    if (finalItem.tool === "freehand") {
      const simplified = simplifyPoints(finalItem.points);
      if (simplified.length < 2) return;
      finalItem = { ...finalItem, points: simplified };
    } else {
      const [a, b] = finalItem.points;
      // Ignore tiny accidental clicks (< 1% drag) for box/circle/arrow.
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.012) return;
    }

    const grounded = groundItem(finalItem);
    commit([...items, grounded]);
    setActiveId(grounded.id);
  };

  const updateNote = (id: string, note: string) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, note } : it)));
  };

  const removeItem = (id: string) => {
    commit(items.filter((it) => it.id !== id));
    if (activeId === id) setActiveId(null);
  };

  const handleApply = async (attachOriginal: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (attachOriginal || !items.length) {
        const w = imgSize?.w ?? imgRef.current?.naturalWidth ?? 1;
        const h = imgSize?.h ?? imgRef.current?.naturalHeight ?? 1;
        onApply({
          blob: sourceBlob,
          fileName: fileName.replace(/\s+\(annotated\)(\.[^.]+)$/i, "$1"),
          width: w,
          height: h,
          annotations: [],
          unannotated: true,
        });
        return;
      }
      const out = await exportAnnotatedBlob(sourceBlob, items);
      onApply({
        blob: out.blob,
        fileName: annotatedFileName(fileName),
        width: out.width,
        height: out.height,
        annotations: items,
        unannotated: false,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onCancel()}
      title={phrase("Annotate capture for Assistant")}
      description={
        grounder
          ? "Draw boxes, loops, circles, arrows, or pins over regions you want the model to focus on — numbered marks are burned into the image and matched to 3D faces/edges automatically."
          : "Draw boxes, loops, circles, arrows, or pins over regions you want the model to focus on — numbered marks and notes are burned into the image and sent as context."
      }
      className="ai-annot-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={busy} disabledReason="Saving the annotated image…">{phrase("Cancel")}</Button>
          {!editing && items.length > 0 && (
            <Button variant="secondary" onClick={() => void handleApply(true)} disabled={busy} disabledReason="Saving the annotated image…">
              {phrase("Attach original")}
            </Button>
          )}
          <Button
            variant="primary"
            onClick={() => void handleApply(false)}
            disabled={busy}
            disabledReason="Saving the annotated image…"
          >
            {busy ? (
              <><Spinner size={12} label="Rendering" /> {phrase("Saving…")}</>
            ) : items.length > 0 ? (
              editing
                ? `Update image (${items.length} region${items.length === 1 ? "" : "s"})`
                : `Attach annotated (${items.length} region${items.length === 1 ? "" : "s"})`
            ) : (
              editing ? "Clear annotations" : "Attach view"
            )}
          </Button>
        </>
      }
    >
      <div className="ai-annot-toolbar" role="toolbar" aria-label={phrase("Annotation tools")}>
        <div className="ai-annot-group" role="group" aria-label={phrase("Shape tool")}>
          {TOOLS.map((t) => {
            const Icon = t.icon;
            const active = tool === t.id;
            return (
              <button
                key={t.id}
                type="button"
                className={`ai-annot-tool${active ? " is-active" : ""}`}
                aria-pressed={active}
                title={`${t.label} (${t.key})`}
                onClick={() => setTool(t.id)}
              >
                <Icon size={15} {...ICON_STROKE} aria-hidden />
                <span className="ai-annot-tool-label">{t.label.split(" ")[0]}</span>
              </button>
            );
          })}
        </div>

        <div className="ai-annot-sep" aria-hidden="true" />

        <div className="ai-annot-group" role="group" aria-label={phrase("Color")}>
          {ANNOTATION_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`ai-annot-swatch${color === c.id ? " is-active" : ""}`}
              style={{ ["--swatch" as string]: c.stroke }}
              aria-label={c.label}
              aria-pressed={color === c.id}
              title={c.label}
              onClick={() => setColor(c.id)}
            />
          ))}
        </div>

        <div className="ai-annot-sep" aria-hidden="true" />

        <div className="ai-annot-group" role="group" aria-label={phrase("Stroke width")}>
          {WEIGHTS.map((w) => (
            <button
              key={w.id}
              type="button"
              className={`ai-annot-weight${weight === w.id ? " is-active" : ""}`}
              aria-pressed={weight === w.id}
              onClick={() => setWeight(w.id)}
            >
              {w.label}
            </button>
          ))}
        </div>

        <div className="ai-annot-spacer" />

        <div className="ai-annot-group" role="group" aria-label={phrase("History")}>
          <IconButton size={24} icon={Undo2} label="Undo annotation (Ctrl+Z)" onClick={undo} disabled={!undoStack.length} disabledReason="Nothing to undo." />
          <IconButton size={24} icon={Redo2} label="Redo annotation (Ctrl+Shift+Z)" onClick={redo} disabled={!redoStack.length} disabledReason="Nothing to redo." />
          <IconButton size={24} icon={Trash2} label="Clear all annotations" onClick={clearAll} disabled={!items.length} disabledReason="No annotations to clear." />
        </div>
      </div>

      {error && <p className="ai-note ai-note--danger" role="alert">{error}</p>}

      <div className="ai-annot-stage">
        <div className="ai-annot-canvas-wrap">
          <img
            ref={imgRef}
            className="ai-annot-img"
            src={imgUrl}
            alt={fileName}
            draggable={false}
            onLoad={(e) => {
              const el = e.currentTarget;
              setImgSize({ w: el.naturalWidth, h: el.naturalHeight });
              requestAnimationFrame(redraw);
            }}
          />
          <canvas
            ref={overlayRef}
            className={`ai-annot-canvas tool-${tool}`}
            aria-label={phrase("Draw region annotations on the captured image")}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(e) => finishStroke(e, false)}
            onPointerCancel={(e) => finishStroke(e, true)}
          />
        </div>
      </div>

      <div className="ai-annot-list-wrap">
        {!items.length ? (
          <p className="ai-annot-empty">
            Drag directly on the image to highlight a region. Add multiple numbered regions (<strong>#1</strong>, <strong>#2</strong>, …) and optionally label each one so the model knows exactly what to change where.
          </p>
        ) : (
          <ul className="ai-annot-list" aria-label={phrase("Drawn regions")}>
            {items.map((it, idx) => {
              const col = ANNOTATION_COLORS.find((c) => c.id === it.color) ?? ANNOTATION_COLORS[0];
              const cadLabel = describeGrounding(it.cad);
              return (
                <li
                  key={it.id}
                  className={`ai-annot-row${activeId === it.id ? " is-active" : ""}`}
                  onMouseEnter={() => setActiveId(it.id)}
                  onMouseLeave={() => setActiveId((cur) => (cur === it.id ? null : cur))}
                >
                  <span
                    className="ai-annot-badge"
                    style={{ background: col.stroke, color: col.badgeText }}
                    aria-hidden="true"
                  >
                    {idx + 1}
                  </span>
                  <span className="ai-annot-kind">{it.tool}</span>
                  <input
                    ref={(el) => {
                      if (el) noteInputRefs.current.set(it.id, el);
                      else noteInputRefs.current.delete(it.id);
                    }}
                    type="text"
                    className="ai-annot-note"
                    value={it.note ?? ""}
                    maxLength={80}
                    placeholder={`Optional note for #${idx + 1} (e.g. "add M4 hole here", "increase fillet")`}
                    aria-label={`Note for region #${idx + 1}`}
                    onFocus={() => setActiveId(it.id)}
                    onChange={(e) => updateNote(it.id, e.target.value)}
                  />
                  {cadLabel && (
                    <span className="ai-annot-cad" title={`Matched 3D geometry: ${cadLabel}`}>
                      {cadLabel}
                    </span>
                  )}
                  <IconButton
                    size={24}
                    icon={X}
                    label={`Remove region #${idx + 1}`}
                    onClick={() => removeItem(it.id)}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
