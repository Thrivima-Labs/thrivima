/**
 * Drawing tab: sheets of hidden-line views, dimensions and notes.
 *
 * The drawing lives in the document as entity collections (`settings.main`,
 * `sheets.<id>`), so it is versioned, merged and co-edited like everything
 * else. View geometry (exact HLR) comes from the server; layout, rendering
 * and export run locally in the lazily loaded drawing WASM.
 */
import { phrase } from "../i18n";
import {
  AlignVerticalSpaceAround, ArrowDown, ClipboardCheck, ArrowLeft, ArrowRight, ArrowUp, Check, ClipboardCopy, Copy, Eye, FilePlus2, Hash, ListOrdered, Maximize, Pencil, Plus, Redo2, RotateCcw, RulerDimensionLine, Scan,
  StickyNote, Trash2, TriangleAlert, Undo2, X, ZoomIn, ZoomOut, Crop, Scissors, SlidersHorizontal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DocSession } from "../doc/session";
import { orderedTabs, type Op, type PartStudio } from "../doc/types";
import { local } from "../kernel/local";
import { AssemblyTab } from "../ui/icons/cad/core";
import { partsMap } from "../partstudio/partProps";
import type { RegenResult } from "../partstudio/regen";
import { buildBom, partProperties, type Bom } from "../tabs/bomData";
import { CUT_LIST_ID, cutListReason, cutListTable } from "./cutListTable";
import { download, safeFileName, useExportCommands } from "../tabs/exports";
import { useUndoToast } from "../tabs/undoToast";
import { openHelp } from "../learn/help";
import { isMenuKey, menuPointFor } from "../tabs/menus";
import { offWhen } from "../tabs/offWhen";
import {
  Button, contextMenuItems, EmptyState, friendlyError, IconButton, InlineEdit, openContextMenuAt, Panel, plural, ResizableDock, StatusBar, StatusItem, StudioLayout, standardItems,
  toast, useCommands, usePhone, type Command, type MenuItem,
} from "../ui";
import { assemblyPartOf, balloonNumber, baseSourceOf, partKey, partOfTarget, type AsmInstanceLite, type BalloonNumber } from "./balloons";
import { closesOutline, outlineOf } from "./outline";
import { dimensionAnnotation } from "./dimension";
import { DrawingToolbar, TOOL_ICONS, TOOLS } from "./DrawingToolbar";
import { viewProblems } from "./frame";
import { alignedComplete, alignedCorner, stepCorner, steppedComplete } from "./cutLine";
import { AlignedSection, Balloon, DatumSymbol, DetailView, GdtFrame, HoleCallout, ProjectedView, SectionView, StandardViews, SteppedSection, SurfaceFinish } from "./icons";
import { localDrawingViews, localRegenFor } from "./localViews";
import { drawingApi, loadDrawingKernel, type DrawingApi } from "./kernel";
import {
  angDiff, annotationName, bakeSheetPropsForExport, DIRS, duplicateSheet, nextDatum, remapSheetViewIds, SCALES, SIZES, restoreInOrder, sizeLabel, sizeMm, scaleText, uid, viewScale, viewTitle,
  bendTableAnnotation, type BendTableRow,
  type Annotation, type DisplayItem, type DisplayList, type Drawing, type HoleGroup, type P2, type Pick, type Sel, type Settings, type Sheet, type SourceRef,
  type Tool, type View, type ViewGeometry, type ViewHatch, type ViewsProvider,
} from "./model";
import { bodyPoint, handleAt, handlesOf, moveHandle, nudgeAnnotation, resolveAttachAnchor, type Handle } from "./annotationDrag";
import { NewDrawing } from "./NewDrawing";
import { NoteEditor } from "./NoteEditor";
import { describePick, effectiveViewGeom, highlightOf, inBox, itemsBox, itemsDistance, nearestView, pickOnSheet, samePick, smallestHit, toLocal, toSheet as viewToSheet, type HitBox, type PickKind } from "./picking";
import { AnnotationProps, SheetProps, ViewProps, type AssemblyInfo } from "./PropsPanel";
import { ReviewPanel, type Finding } from "./ReviewPanel";
import { SectionPlaneDialog, type PlaneChoice } from "./SectionPlaneDialog";
import { characteristics, drawingTools, holeTableAnnotations, inspectionBalloons, inspectionCsv, viewBounds, type ToolResult } from "@graphicad/ai-core";
import { sectionParent, snapSectionLine } from "./sectionLine";
import { SheetCanvas, useSheetView } from "./SheetCanvas";
import { publishVerdictBand, type VerdictCell } from "../shell/verdictBandState";
import { useAgentSurfacePanel } from "../ai/AssistantPanel";
import { drawingSurface, type DrawingSurfaceHost } from "../ai/agent/drawing/surface";
import { VoiceLauncher } from "../ai/voice/VoiceLauncher";
import { SheetOverlay, type OverlayPreview } from "./SheetOverlay";
import { sheetProps } from "./titleProps";

export type { Drawing, Sheet, SourceRef, ViewGeometry, ViewsProvider } from "./model";

const READ_ONLY = "You can view this drawing but not change it.";

export interface DrawingTabProps {
  session: DocSession;
  tabId: string;
  docId: string;
  views: ViewsProvider | null;
  regenFor: (tab: string) => Promise<RegenResult>;
  /** Local mode (R6): views are approximate hidden lines from OpenSCAD tabs' meshes (localViews.ts). */
  local?: boolean;
}

/** Tools that pick an edge, circle or vertex first, and which kinds each takes. */
const GEOMETRY_TOOLS: Partial<Record<Tool, readonly PickKind[]>> = {
  dimension: ["vertex", "circle", "edge"],
  auxiliary: ["edge"],
  balloon: ["circle", "edge"],
  gdt: ["circle", "edge"],
  datum: ["edge", "circle"],
  finish: ["edge", "circle"],
};
/** A new note, or an existing one, open in the in-place editor. */
type NoteEdit = { id: string | null; at: P2; text: string };
type Hover = { p: P2; alt: boolean };
type Solids = Record<string, { id: string; name?: string; volume?: number }[] | undefined>;

export function DrawingStudio({ session, tabId, docId, views: serverViews, regenFor: serverRegenFor, local: localMode = false }: DrawingTabProps) {
  const localViews = useMemo(() => (localMode ? { views: localDrawingViews(session), regenFor: localRegenFor(session) } : null), [localMode, session]);
  const provider = serverViews ?? localViews?.views ?? null;
  const regenFor = localViews?.regenFor ?? serverRegenFor;
  const [, force] = useState(0);
  useEffect(() => session.subscribe(() => force((n) => n + 1)), [session]);
  const doc = session.doc();
  const tab = doc.tabs[tabId];
  const data = (tab?.kind as { collections?: Record<string, Record<string, unknown>> })?.collections ?? {};
  const settings = (data.settings?.main ?? {}) as Settings;
  const sheets = Object.values((data.sheets ?? {}) as Record<string, Sheet>).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : 1));
  const drawing: Drawing = useMemo(() => ({ ...settings, sheets }), [JSON.stringify(settings), JSON.stringify(sheets)]); // eslint-disable-line react-hooks/exhaustive-deps
  const readOnly = session.role() === "viewer" || session.role() === "commenter";

  const [api, setApi] = useState<DrawingApi | null>(null);
  const [kernelError, setKernelError] = useState<unknown>(null);
  useEffect(() => {
    loadDrawingKernel().then((m) => setApi(drawingApi(m)), (e) => setKernelError(e ?? new Error("load failed")));
  }, []);

  const [sheetId, setSheetId] = useState<string | null>(null);
  const sheet = sheets.find((s) => s.id === sheetId) ?? sheets[0];
  const [geom, setGeom] = useState<Record<string, ViewGeometry>>({});
  const [holes, setHoles] = useState<Record<string, HoleGroup[]>>({});
  // R8-A: cosmetic threads' notes per view (gc-features views.rs view_thread_notes).
  const [threadNotes, setThreadNotes] = useState<Record<string, { text: string; at: [number, number] }[]>>({});
  const [bendTables, setBendTables] = useState<Record<string, BendTableRow[]>>({}); // R7-B
  const [geomState, setGeomState] = useState<{ loading: boolean; error?: unknown }>({ loading: false });
  const [sel, setSel] = useState<Sel>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [picks, setPicks] = useState<(Pick | P2)[]>([]);
  // A stepped or aligned cutting line is drawn; the next click places its view.
  const [cutDone, setCutDone] = useState(false);
  useEffect(() => {
    if (!picks.length) setCutDone(false);
  }, [picks.length]);
  // The view the Projected tool unfolds from: it stays while the tool is armed, so one base view gets several projections.
  const [projectFrom, setProjectFrom] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ view: string; from: P2; orig: P2; now: P2 } | null>(null);
  // An annotation, or one point of it (a leader point, its arrow), being dragged (annotationDrag.ts).
  const [annDrag, setAnnDrag] = useState<{ id: string; handle: Handle; from: P2; orig: P2; now: P2; pick: Pick | null } | null>(null);
  /** The last render's hit boxes, for the drag preview (which itself makes the next render's boxes). */
  const boxesRef = useRef<HitBox[]>([]);
  const [hover, setHover] = useState<Hover | null>(null);
  const [editingSheet, setEditingSheet] = useState<string | null>(null);
  const [noteEdit, setNoteEdit] = useState<NoteEdit | null>(null);
  // Check drawing (ReviewPanel): the checker's findings over the properties.
  const [reviewing, setReviewing] = useState(false);
  // Phones show the Properties sheet only while it is about something (§4.7): with nothing selected, the sheet's own
  // properties (size, projection, title block…) are asked for here, from Tools or the sheet's long-press menu.
  const phone = usePhone();
  const [sheetPropsOpen, setSheetPropsOpen] = useState(false);
  const openSheetProps = () => {
    setSel(null);
    setSheetPropsOpen(true);
  };
  // A selection takes the sheet over; once it is cleared the sheet goes, as with nothing asked for.
  useEffect(() => {
    if (sel) setSheetPropsOpen(false);
  }, [sel]);
  // Section on a model plane (SectionPlaneDialog): open for this parent view.
  const [planeFor, setPlaneFor] = useState<string | null>(null);
  const [planeBusy, setPlaneBusy] = useState(false);
  const [planeError, setPlaneError] = useState<string | null>(null);
  // A broken-out's depth taken from a point on another view: the next click on the sheet picks it.
  const [depthPick, setDepthPick] = useState<{ view: string; index: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const undoToast = useUndoToast();

  const putSheet = useCallback((s: Sheet) => !readOnly && session.apply({ op: "set_entry", tab: tabId, collection: "sheets", id: s.id, value: s as never } as Op), [session, tabId, readOnly]);
  const putSettings = (patch: Settings) => !readOnly && session.apply({ op: "set_entry", tab: tabId, collection: "settings", id: "main", value: { ...settings, ...patch } as never } as Op);

  const activeSheetId = sheet?.id ?? null;
  const prevSheetId = useRef<string | null>(activeSheetId);
  const clearSheetTransient = useCallback((clearMeta: boolean) => {
    setPicks([]);
    setCutDone(false);
    setProjectFrom(null);
    setNoteEdit(null);
    setPlaneFor(null);
    setDepthPick(null);
    setDrag(null);
    setAnnDrag(null);
    if (clearMeta) {
      setGeom({});
      setHoles({});
      setThreadNotes({});
      setBendTables({});
    }
  }, []);
  const selectSheet = useCallback((id: string | null) => {
    setSel(null);
    if (id !== prevSheetId.current) {
      prevSheetId.current = id;
      clearSheetTransient(true);
    }
    setSheetId(id);
  }, [clearSheetTransient]);
  useEffect(() => {
    if (prevSheetId.current === activeSheetId) return;
    prevSheetId.current = activeSheetId;
    setSel(null);
    clearSheetTransient(true);
  }, [activeSheetId, clearSheetTransient]);

  // ---------------------------------------------------------------- view geometry from the server
  // Only things that change the projection are in the key: moving or
  // rescaling a view re-renders locally without a round trip.
  const geomKey = useMemo(() => {
    if (!sheet) return "";
    const kinds = sheet.views.map((v) => [v.id, v.kind, v.show_hidden, v.show_tangent, v.show_threads, !!v.shaded, v.exploded ?? null, v.broken_out ?? null]);
    // An assembly view changes with its instances and with the Components they place.
    const tabs = drawnTabs(doc, sheet.views.flatMap((v) => (v.kind.type === "base" ? [v.kind.source.tab] : [])));
    // Document variables drive Components too (F18).
    return JSON.stringify([sheet.id, sheet.projection, kinds, tabs.map((t) => doc.tabs[t]?.kind), doc.variables]);
  }, [sheet, doc]);
  useEffect(() => {
    if (!sheet || !provider || !sheet.views.length) {
      setGeom({});
      setHoles({});
      setThreadNotes({});
      setBendTables({});
      setGeomState({ loading: false });
      return;
    }
    let alive = true;
    setGeomState({ loading: true });
    const t = setTimeout(() => {
      provider(drawing, sheet.id, [])
        .then((r) => alive && (setGeom(r.views), setHoles(r.holes ?? {}), setThreadNotes(r.thread_notes ?? {}), setBendTables(r.bend_tables ?? {}), setGeomState({ loading: false })))
        .catch((e) => alive && setGeomState({ loading: false, error: e }));
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geomKey, provider]);

  // ---------------------------------------------------------------- the parts the views show
  // Computed per document change, not per render (hover re-renders the tab).
  const partsVersion = useMemo(() => JSON.stringify([orderedTabs(doc).filter((t) => t.kind.type === "part_studio" || t.kind.type === "scad").map((t) => [t.id, t.kind]), doc.variables]), [doc]);
  const sourceTabs = useMemo(
    () => [...new Set(drawing.sheets.flatMap((s) => s.views.flatMap((v) => (v.kind.type === "base" && doc.tabs[v.kind.source.tab]?.kind.type !== "assembly" ? [v.kind.source.tab] : []))))].sort().join("\u0001"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drawing],
  );
  // Each Component's solid parts (ids and names): balloons tell parts apart by them, and the title block reads their properties.
  const [solids, setSolids] = useState<Solids>({});
  // R7-C: each source studio's rebuild, for its weldment cut list.
  const [regens, setRegens] = useState<Record<string, RegenResult>>({});
  useEffect(() => {
    let alive = true;
    for (const t of sourceTabs ? sourceTabs.split("\u0001") : []) {
      regenFor(t).then(
        (r) => alive && (setSolids((m) => ({ ...m, [t]: r.bodies.filter((b) => b.kind !== "surface").map((b) => ({ id: b.id, name: b.name, volume: b.mass?.volume })) })), setRegens((m) => ({ ...m, [t]: r }))),
        () => undefined,
      );
    }
    return () => {
      alive = false;
    };
  }, [sourceTabs, partsVersion, regenFor]);

  // ---------------------------------------------------------------- properties for {{field}} substitution
  const propsForSheet = useCallback((s: Sheet | undefined) => {
    const b = s?.views.find((v) => v.kind.type === "base");
    const src = b && b.kind.type === "base" ? b.kind.source : null;
    if (!src) return sheetProps(null, [], "", doc.name);
    const bomProps = partProperties(doc);
    const studio = doc.tabs[src.tab];
    const own = studio?.kind.type === "part_studio" ? partsMap(studio.kind as PartStudio) : {};
    const list = solids[src.tab] ?? (src.part ? [{ id: src.part }] : []);
    const parts = list.map((p) => ({ id: p.id, name: p.name, bom: bomProps[partKey(src.tab, p.id)], material: own[p.id]?.material, density: own[p.id]?.density, volume: "volume" in p ? p.volume : undefined }));
    return sheetProps(src, parts, studio?.name ?? "", doc.name);
  }, [doc, solids]);
  const props = useMemo(() => propsForSheet(sheet), [propsForSheet, sheet]);

  // Effective (cropped and broken) view geometry for picking, highlights, anchors, auto-balloons and drag anchors.
  const effectiveGeoms = useMemo(() => {
    if (!sheet) return geom;
    const out: Record<string, ViewGeometry> = {};
    for (const v of sheet.views) {
      const g = effectiveViewGeom(v, geom[v.id]);
      if (g) out[v.id] = g;
    }
    return out;
  }, [sheet, geom]);

  // ---------------------------------------------------------------- render
  const shown: Drawing = useMemo(() => {
    if (annDrag && sheet) {
      // The annotation drawn where the pointer has it; saved once, on release (one undo step).
      const annotations = sheet.annotations.map((a) => (a.id === annDrag.id ? moveHandle(a, annDrag.handle, annDrag.now, { sheet, boxes: boxesRef.current, pick: annDrag.pick, geoms: effectiveGeoms, orig: annDrag.orig }) : a));
      return { ...drawing, sheets: drawing.sheets.map((x) => (x.id === sheet.id ? { ...x, annotations } : x)) };
    }
    if (!drag || !api || !sheet) return drawing;
    try {
      return api.moveView<Drawing>(drawing, sheet.id, drag.view, drag.now[0], drag.now[1]);
    } catch {
      return drawing;
    }
  }, [drawing, drag, annDrag, api, sheet, effectiveGeoms]);
  const rendered = useMemo(() => {
    if (!api || !sheet) return null;
    try {
      const svg = api.svg(shown, sheet.id, geom, props);
      const dl = api.displayList<{ display_list: DisplayList; size: [number, number] }>(shown, sheet.id, geom, props);
      return { svg, dl: dl.display_list, size: dl.size, error: null as unknown };
    } catch (e) {
      return { svg: "", dl: null, size: sizeMm(sheet), error: e as unknown };
    }
  }, [api, shown, sheet, geom, props]);
  const [w, h] = rendered?.size ?? (sheet ? sizeMm(sheet) : [420, 297]);
  // The paper scales with its box: zooming resizes the box and never re-parses the SVG.
  const svgHtml = useMemo(() => fluidSvg(rendered?.svg ?? ""), [rendered]);
  const sheetView = useSheetView(w, h, sheet ? `${sheet.id}:${sizeLabel(sheet.size)}:${sheet.landscape !== false}` : "none");

  // Hit boxes per view/annotation group, for selection, and each group's items for exact hits on annotations.
  const { boxes, itemsOf } = useMemo(() => {
    const out: HitBox[] = [];
    const items = new Map<string, DisplayItem[]>();
    if (!rendered?.dl) return { boxes: out, itemsOf: items };
    for (const g of rendered.dl.groups) {
      if (g.id === "frame") continue;
      const its = rendered.dl.items.slice(g.start, g.end);
      items.set(g.id, its);
      const b = itemsBox(its);
      if (b) out.push({ id: g.id, box: [b[0] - 1, b[1] - 1, b[2] + 1, b[3] + 1] });
    }
    return { boxes: out, itemsOf: items };
  }, [rendered]);
  boxesRef.current = boxes;
  const viewIds = useMemo(() => new Set(sheet?.views.map((v) => v.id) ?? []), [sheet]);
  const problems = useMemo(() => (sheet ? viewProblems(sheet, drawing.standard, boxes) : []), [sheet, drawing.standard, boxes]);

  const toSheet = (e: { clientX: number; clientY: number }): P2 | null => {
    const svg = wrap.current?.querySelector("svg");
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return [((e.clientX - r.left) / r.width) * w, h - ((e.clientY - r.top) / r.height) * h];
  };
  const viewById = (id: string | null | undefined) => (id ? sheet?.views.find((v) => v.id === id) ?? null : null);
  const viewAt = (p: P2) => viewById(smallestHit(boxes, p, viewIds)?.id);
  /**
   * The annotation drawn under `p` (within 5 screen px of its strokes, or in
   * its text; the smallest of those equally near), else the smallest view whose box holds it. Annotations are hit
   * where they are drawn: a dimension's extension lines span its view, and
   * clicking inside the view must still pick the view.
   */
  const hitAt = (p: P2): Sel => {
    if (!sheet) return null;
    const tol = 5 / (sheetView.view?.zoom ?? 1);
    let best: { id: string; d: number; area: number } | null = null;
    for (const a of sheet.annotations) {
      const b = boxes.find((x) => x.id === a.id);
      if (!b || !inBox(p, b.box, tol)) continue;
      const d = itemsDistance(itemsOf.get(a.id) ?? [], p);
      const area = (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]);
      // On a tie (the point is in two annotations' text or on both their strokes) the smaller one wins: a datum
      // or a balloon sitting on a long dimension stays reachable however cluttered the sheet is.
      if (d <= tol && (!best || d < best.d - 1e-6 || (d <= best.d + 1e-6 && area < best.area))) best = { id: a.id, d, area };
    }
    if (best) return { kind: "annotation", id: best.id };
    // A section's cutting line (or a detail's circle) on its parent selects that view (its own group since R6).
    for (const v of sheet.views) {
      const its = itemsOf.get(`${v.id}:cut`);
      if (its && itemsDistance(its, p) <= tol) return { kind: "view", id: v.id };
    }
    const v = smallestHit(boxes, p, viewIds);
    return v ? { kind: "view", id: v.id } : null;
  };
  /** The edge, circle or vertex a tool would pick at `p`, in whichever view near it holds the nearest one. */
  const pickGeom = (p: P2, kinds?: readonly PickKind[]): Pick | null => (sheet ? pickOnSheet(sheet, effectiveGeoms, boxes, p, { kinds }) : null);

  // ---------------------------------------------------------------- balloons: one number per part, from the BOM
  // Every BOM tab's bill, then the first assembly's: a part takes its number from the first that lists it.
  const boms = useMemo(() => {
    const ids = orderedTabs(doc).filter((t) => t.kind.type === "bom").map((t) => t.id);
    return [...ids, undefined].map((id) => buildBom(doc, id)).filter((b): b is Bom => !!b && !("error" in b));
  }, [doc]);
  const bom = useMemo(() => buildBom(doc), [doc]);
  const bomLines: Bom | null = boms[0] ?? null;
  const instancesOf = (t: string) => (doc.tabs[t]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections?.instances as Record<string, AsmInstanceLite> | undefined;
  /** Instance names of the parts assembly views show, by BOM key (a balloon's status names its part). */
  const asmPartNames = useMemo(() => {
    const out = new Map<string, string>();
    for (const t of orderedTabs(doc).filter((x) => x.kind.type === "assembly")) {
      for (const i of Object.values(instancesOf(t.id) ?? {})) {
        const hit = assemblyPartOf(instancesOf, t.id, { edge: `${i.id}/x` });
        if (hit && !out.has(hit.key)) out.set(hit.key, hit.name);
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);
  /** The bill that lists part `key`, else the first one. */
  const bomFor = (key: string | null): Bom | null => (key && boms.find((b) => b.lines.some((l) => l.kind === "part" && (l.key === key || l.key.startsWith(`${key}@`))))) || bomLines;
  const partAt = (viewId: string, target: Record<string, unknown>): string | null => {
    if (!sheet) return null;
    const src = baseSourceOf(sheet, viewId);
    // An assembly view's names carry the instance path: its part is the BOM's key.
    if (src && doc.tabs[src.tab]?.kind.type === "assembly") return assemblyPartOf(instancesOf, src.tab, target)?.key ?? null;
    const part = src ? partOfTarget(src, target, solids[src.tab]?.map((b) => b.id)) : null;
    return src && part ? partKey(src.tab, part) : null;
  };
  const balloonPart = (a: Annotation) => {
    const att = a.attach as { view?: string; target?: Record<string, unknown> } | undefined;
    return att?.view && att.target ? partAt(att.view, att.target) : null;
  };
  const balloonFor = (pick: Pick, s: Sheet): BalloonNumber & { part: string | null } => {
    const part = partAt(pick.view, pick.target as Record<string, unknown>);
    return { ...balloonNumber(part, bomFor(part), s, balloonPart), part };
  };
  const partLabel = (key: string | null) => {
    if (!key) return null;
    const [t, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    return solids[t]?.find((b) => b.id === id)?.name ?? asmPartNames.get(key) ?? null;
  };
  /**
   * Auto balloons: one balloon per part the view shows that has none yet, numbered as a picked balloon would be (the
   * BOM's item, else the sheet's next), on the part's outermost edge with the balloon pushed out beyond the view.
   */
  const autoBalloons = (viewId: string) => {
    const v = sheet?.views.find((x) => x.id === viewId);
    const g = effectiveGeoms[viewId];
    if (!sheet || !v || !g?.edges?.length || readOnly) return;
    const sc = viewScale(v);
    const vb = viewBounds(g as never);
    if (!vb) return;
    const c: P2 = [(vb[0][0] + vb[1][0]) / 2, (vb[0][1] + vb[1][1]) / 2];
    const reach = Math.hypot(vb[1][0] - vb[0][0], vb[1][1] - vb[0][1]) / 2;
    // The outermost edge of each part: its leader is short and its balloon lands clear of the view.
    const best = new Map<string, { edge: string; mid: P2; d: number }>();
    for (const [edge, pts] of g.edges) {
      if (!pts.length) continue;
      const key = partAt(viewId, { edge });
      if (!key) continue;
      const mid: P2 = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
      const d = Math.hypot(mid[0] - c[0], mid[1] - c[1]);
      if ((best.get(key)?.d ?? -1) < d) best.set(key, { edge, mid, d });
    }
    const already = new Set(sheet.annotations.filter((a) => a.type === "balloon").map(balloonPart).filter(Boolean));
    let s = sheet;
    const added: string[] = [];
    for (const [key, b] of [...best.entries()].filter(([k]) => !already.has(k)).sort((x, y) => Math.atan2(x[1].mid[1] - c[1], x[1].mid[0] - c[0]) - Math.atan2(y[1].mid[1] - c[1], y[1].mid[0] - c[0]))) {
      const n = balloonNumber(key, bomFor(key), s, balloonPart);
      const dir: P2 = b.d > 1e-6 ? [(b.mid[0] - c[0]) / b.d, (b.mid[1] - c[1]) / b.d] : [1, 0];
      const out: P2 = [c[0] + dir[0] * (reach + 12 / sc), c[1] + dir[1] * (reach + 12 / sc)];
      const id = uid("b");
      s = { ...s, annotations: [...s.annotations, { type: "balloon", id, item: n.item, position: [v.position[0] + sc * out[0], v.position[1] + sc * out[1]], attach: { view: viewId, target: { edge: b.edge } } }] };
      added.push(id);
    }
    if (!added.length) {
      toast({ title: best.size ? "Every part here already has a balloon" : "No parts to balloon in this view" });
      return;
    }
    const before = sheet;
    putSheet(s);
    undoToast(`Added ${plural(added.length, "balloon", "balloons")}`, () => putSheet(before), bomLines ? undefined : "Numbered in order: add a BOM tab to number them by its items.");
  };
  /** Renumbers balloons from the BOM: those whose part it lists take its item number. */
  const renumberBalloons = (ids?: ReadonlySet<string>) => {
    if (!sheet || readOnly) return;
    let changed = 0;
    updateSheet((s) => ({
      ...s,
      annotations: s.annotations.map((a) => {
        if (a.type !== "balloon" || (ids && !ids.has(a.id))) return a;
        const part = balloonPart(a);
        const n = balloonNumber(part, bomFor(part), { ...s, annotations: [] }, () => null);
        if (n.from !== "bom" || n.item === String(a.item)) return a;
        changed++;
        return { ...a, item: n.item };
      }),
    }));
    toast({ title: changed ? `Renumbered ${plural(changed, "balloon", "balloons")} from the BOM` : "Balloons already match the BOM", description: bomLines ? undefined : "Add a BOM tab to number balloons by its items." });
  };

  // ---------------------------------------------------------------- editing helpers
  const updateSheet = (fn: (s: Sheet) => Sheet) => sheet && putSheet(fn(structuredClone(sheet)));
  const nextLabel = () => {
    const used = new Set(sheet?.views.map((v) => (v.kind.type === "section" || v.kind.type === "detail" ? v.kind.label : "")));
    for (const c of "ABCDEFGHJKLMNPRSTUVWXYZ") if (!used.has(c)) return c;
    return "Z";
  };
  /** The sheet as the document holds it now, not as this render saw it. */
  const sheetNow = (id: string) =>
    (session.doc().tabs[tabId]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections?.sheets?.[id] as Sheet | undefined;
  /** Adds an annotation and selects it (plan section 2.6: what you make is what you have selected). */
  const addAnnotation = (a: Annotation) => {
    updateSheet((s) => ({ ...s, annotations: [...s.annotations, a] }));
    setSel({ kind: "annotation", id: a.id });
  };
  /**
   * Deletes views and annotations at once (plan section 2.6, rule 4). The
   * toast's Undo puts back exactly those, where they were, on the sheet as it
   * is by then: writing back the whole earlier sheet would also revert what
   * anyone changed on it in the meantime.
   */
  const deleteWithUndo = (title: string, views: ReadonlySet<string>, annotations: ReadonlySet<string>) => {
    if (!sheet) return;
    const before = sheet;
    updateSheet((s) => ({ ...s, views: s.views.filter((x) => !views.has(x.id)), annotations: s.annotations.filter((x) => !annotations.has(x.id)) }));
    undoToast(title, () => {
      const now = sheetNow(before.id);
      if (now) putSheet({ ...now, views: restoreInOrder(before.views, now.views, views), annotations: restoreInOrder(before.annotations, now.annotations, annotations) });
    });
  };
  const removeView = (id: string) => {
    if (!sheet) return;
    const v = sheet.views.find((x) => x.id === id);
    // Views projected, cut or enlarged from it go too, with every annotation on any of them.
    const gone = new Set([id]);
    for (let changed = true; changed;) {
      changed = false;
      for (const x of sheet.views) if (!gone.has(x.id) && "parent" in x.kind && gone.has(x.kind.parent)) (gone.add(x.id), (changed = true));
    }
    const onGone = new RegExp(`"view":"(${[...gone].join("|")})"`);
    const annotations = new Set(sheet.annotations.filter((a) => onGone.test(JSON.stringify(a))).map((a) => a.id));
    if (projectFrom && gone.has(projectFrom)) setProjectFrom(null);
    deleteWithUndo(`Deleted ${v ? viewTitle(v, sheet) : "the view"}`, gone, annotations);
  };
  const removeAnnotation = (id: string) => {
    if (!sheet) return;
    const a = sheet.annotations.find((x) => x.id === id);
    deleteWithUndo(`Deleted ${a ? annotationName(a).toLowerCase() : "the annotation"}`, new Set(), new Set([id]));
  };
  const removeSelected = () => {
    if (!sel || readOnly) return;
    if (sel.kind === "view") removeView(sel.id);
    else removeAnnotation(sel.id);
    setSel(null);
  };
  const deleteSheet = (s: Sheet) => {
    if (readOnly) return;
    session.apply({ op: "set_entry", tab: tabId, collection: "sheets", id: s.id, value: null } as Op);
    if (s.id === sheet?.id) selectSheet(null);
    undoToast(`Deleted ${s.name}`, () => putSheet(s));
  };
  /** Moves the selected view or annotation by `d` mm on the paper (arrow keys). */
  const nudge = (d: P2) => {
    if (!sheet || !sel || readOnly) return;
    if (sel.kind === "view") {
      const v = sheet.views.find((x) => x.id === sel.id);
      if (!v || !api) return;
      try {
        const nd = api.moveView<Drawing>(drawing, sheet.id, v.id, v.position[0] + d[0], v.position[1] + d[1]);
        const ns = nd.sheets.find((x) => x.id === sheet.id);
        if (ns) putSheet({ ...ns, order: sheet.order });
      } catch {
        /* a view that cannot move stays */
      }
      return;
    }
    updateSheet((s) => ({
      ...s,
      annotations: s.annotations.map((a) => (a.id === sel.id ? nudgeAnnotation(a, d) : a)),
    }));
  };

  const addSheet = (base?: Partial<Sheet>) => {
    const id = uid("s");
    const last = sheets.at(-1);
    const s: Sheet = {
      id, name: `Sheet ${sheets.length + 1}`, order: local.orderKeyBetween(last?.order ?? null, null), size: last?.size ?? "a3", landscape: true,
      projection: last?.projection ?? (settings.standard === "ansi" ? "third_angle" : "first_angle"),
      title_block: { ...(last?.title_block ?? {}), sheet: "" }, views: [], annotations: [], ...base,
    };
    putSheet(s);
    selectSheet(id);
    return s;
  };

  /**
   * Standard views of `source`. They go on `target`, else on the open sheet
   * when it has no views yet, else on a new sheet: running Standard views
   * again never stacks a second set on top of the first (Round 1 usability
   * finding). The new views are selected, and the toast says where they went
   * and offers Undo.
   */
  const standardViews = async (source: SourceRef, target?: Sheet, label?: string, standard?: Settings["standard"]) => {
    if (!api || !provider || readOnly) return;
    const before = target ?? sheet;
    const fresh = !before || before.views.length > 0;
    const s = !fresh && before ? before : target ?? addSheet();
    const d: Drawing = { ...drawing, ...(standard ? { standard } : {}), sheets: [...drawing.sheets.filter((x) => x.id !== s.id), s] };
    const partName = label ?? (source.part ? "the part" : "all parts");
    try {
      const { bboxes } = await provider(d, null, [source]);
      if (!bboxes[0]) throw new Error("That part has no solid geometry yet. Model a solid in the Component first.");
      const r = api.autoLayout<{ drawing: Drawing }>(d, s.id, source, bboxes[0], null);
      const ns = r.drawing.sheets.find((x) => x.id === s.id);
      if (!ns) return;
      putSheet({ ...ns, order: s.order });
      const added = ns.views.filter((v) => !s.views.some((o) => o.id === v.id));
      // From the toolbar, the new views are selected; a new drawing opens on its sheet's properties.
      if (added[0] && !target) setSel({ kind: "view", id: added[0].id });
      const moved = fresh && !target && before && before.id !== s.id;
      undoToast(
        `Added standard views of ${partName}`,
        () => (moved ? deleteSheetQuietly(s.id) : putSheet(s)),
        moved ? `${before.name} already has views, so they are on a new sheet, ${s.name}.` : undefined,
      );
    } catch (e) {
      if (fresh && !target && before && s.id !== before.id) deleteSheetQuietly(s.id);
      toast({ tone: "danger", title: "Standard views were not added", description: friendlyError(e) });
    }
  };
  /** Removes a sheet this tab just made, and goes back to the one that was open. */
  const deleteSheetQuietly = (id: string) => {
    if (readOnly) return;
    session.apply({ op: "set_entry", tab: tabId, collection: "sheets", id, value: null } as Op);
    selectSheet(null);
  };

  // One action gives sizes (one per distinct hole size), locations, centre marks and, for Hole
  // features seen end-on, their callouts: the kernel lays them out off the part (autodim.rs).
  const autoDimension = (viewId: string, calloutsOnly = false) => {
    if (!api || !sheet || readOnly) return;
    try {
      const r = api.autoDimension<{ drawing: Drawing; added: string[] }>(drawing, sheet.id, viewId, geom, { holes: holes[viewId] ?? [], callouts_only: calloutsOnly, thread_notes: calloutsOnly ? [] : threadNotes[viewId] ?? [] });
      const ns = r.drawing.sheets.find((x) => x.id === sheet.id);
      if (ns) putSheet({ ...ns, order: sheet.order });
    } catch (e) {
      toast({ tone: "danger", title: calloutsOnly ? "Hole callouts failed" : "Auto-dimension failed", description: friendlyError(e) });
    }
  };

  const holeCallouts = (viewId: string) => {
    if (!sheet?.views.some((x) => x.id === viewId) || !holes[viewId]?.length) {
      toast({ title: "No holes face this view", description: "Hole callouts go on the view that looks down the hole axis." });
      return;
    }
    autoDimension(viewId, true);
  };

  /** The part a view shows: its own source, or its parent's, up to the base view. */
  const sourceOfView = (s: Sheet, id: string): SourceRef | null => {
    for (let v = s.views.find((x) => x.id === id), n = 0; v && n < 16; n++) {
      if (v.kind.type === "base") return v.kind.source;
      const parent = (v.kind as { parent?: string }).parent;
      v = s.views.find((x) => x.id === parent);
    }
    return null;
  };
  /** Datum letters the part's 3D annotations define (PMI), for sections on datum planes. */
  const datumsOf = (src: SourceRef | null): string[] => {
    const pmi = src ? ((doc.tabs[src.tab]?.kind as { collections?: Record<string, Record<string, { type?: string; letter?: string }>> } | undefined)?.collections?.pmi ?? {}) : {};
    return [...new Set(Object.values(pmi).filter((i) => i.type === "datum" && i.letter).map((i) => i.letter!))].sort();
  };
  /** Adds a section cut on a model plane, drawn by the server first: a plane the parent does not see edge-on is refused and nothing is kept. */
  const addPlaneSection = async (choice: PlaneChoice, hatch: NonNullable<ViewHatch["pattern"]>) => {
    const parent = sheet?.views.find((v) => v.id === planeFor);
    if (!sheet || !parent || !provider || readOnly) return;
    const src = sourceOfView(sheet, parent.id);
    if (!src) return setPlaneError("This view does not show a part.");
    setPlaneBusy(true);
    setPlaneError(null);
    try {
      let plane: { point?: number[]; normal?: number[]; datum?: string };
      if (choice.kind === "datum") plane = { datum: choice.letter };
      else {
        const box = (await provider(drawing, null, [src])).bboxes[0];
        if (!box) throw new Error("The part has no solid geometry to cut.");
        const k = { x: 0, y: 1, z: 2 }[choice.axis];
        const point = [0, 1, 2].map((i) => (box[0][i] + box[1][i]) / 2 + (i === k ? choice.offset : 0));
        plane = { point, normal: [0, 1, 2].map((i) => (i === k ? 1 : 0)) };
      }
      const id = uid("v");
      const sc = parent.scale ?? 1;
      const view: View = { id, position: [parent.position[0] + 130 * sc, parent.position[1]], scale: parent.scale, kind: { type: "section", parent: parent.id, line: [[0, -1], [0, 1]], label: nextLabel(), depth: null, plane, hatches: { "*": { pattern: hatch } } } };
      const next = { ...sheet, views: [...sheet.views, view] };
      const r = await provider({ ...drawing, sheets: drawing.sheets.map((s) => (s.id === sheet.id ? next : s)) }, sheet.id, []);
      const g = r.views[id] as { hatch?: unknown[] } | undefined;
      if (!g?.hatch?.length) throw new Error("That plane does not cut the part: nothing would be hatched.");
      putSheet(next);
      setSel({ kind: "view", id });
      setPlaneFor(null);
    } catch (e) {
      setPlaneError(friendlyError(e, { fallback: "The section could not be drawn." }));
    } finally {
      setPlaneBusy(false);
    }
  };

  /** One of the agents' drawing tools (ai-core drawingTools.ts) run on this tab, as one undo step. */
  const runDrawingTool = (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    const tool = drawingTools({
      doc: () => session.doc() as never,
      drawingTab: () => ({ tab: tab as never, drawing: drawing as never }),
      drawingViews: provider ? (d, s, src) => provider(d as Drawing, s, src as SourceRef[]) as never : undefined,
      commit: async (op, label, extra = {}) => (session.apply(op as Op) ? { ok: true, summary: label, ...extra } : { ok: false, error: "The change was not applied" }),
      newId: (p) => uid(p),
      titleProps: async () => props,
    }).find((t) => t.name === name)!;
    return tool.run(args);
  };
  const pmiItems = (() => {
    const b = sheet?.views.find((v) => v.kind.type === "base");
    const k = b && b.kind.type === "base" ? doc.tabs[b.kind.source.tab]?.kind : undefined;
    return Object.keys((k as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections?.pmi ?? {}).length;
  })();
  /** The part's 3D annotations onto the sheet (pmi_to_drawing). */
  const fromPmi = async () => {
    if (!sheet || readOnly) return;
    const r = (await runDrawingTool("pmi_to_drawing", { sheet: sheet.id })) as ToolResult & { placed?: unknown[]; unplaced?: { item: string; reason: string }[] };
    if (!r.ok) return toast({ tone: "danger", title: "No 3D annotations placed", description: String(r.error ?? "") });
    const missed = r.unplaced ?? [];
    undoToast(`Placed ${plural(r.placed?.length ?? 0, "3D annotation", "3D annotations")}`, () => session.undo(), missed.length ? `${missed.length} need another view: ${missed.slice(0, 3).map((m) => m.item).join(", ")}${missed.length > 3 ? "…" : ""}. Add a projected or section view that shows their faces.` : undefined);
  };

  /** Inspection balloons (ai-core inspection.ts): every dimension, callout, frame and finish numbered in reading order, replacing earlier ones. */
  const inspect = () => {
    if (!sheet || !rendered?.dl || readOnly) return;
    const clean = { ...sheet, annotations: sheet.annotations.filter((a) => !a.id.startsWith("ib_")) };
    const chars = characteristics(clean, rendered.dl);
    if (!chars.length) {
      toast({ title: "Nothing to inspect yet", description: "Dimension the views first: the balloons number dimensions, hole callouts, GD&T frames and surface finish." });
      return;
    }
    const before = sheet;
    putSheet({ ...clean, annotations: [...clean.annotations, ...(inspectionBalloons(clean, chars) as Annotation[])] });
    undoToast(`Numbered ${plural(chars.length, "characteristic", "characteristics")} for inspection`, () => putSheet(before), "Export the inspection report (CSV) from the Export menu.");
  };
  /** The inspection report for the sheet's numbered characteristics, as CSV. */
  const inspectionReport = () => {
    if (!sheet || !rendered?.dl) return;
    const chars = characteristics({ ...sheet, annotations: sheet.annotations.filter((a) => !a.id.startsWith("ib_")) }, rendered.dl);
    const csv = inspectionCsv(chars, { part: props.name, drawing: tab?.name, sheet: sheet.name || sheet.id });
    download(new Blob([csv], { type: "text/csv" }), `${safeFileName(`${tab?.name ?? "drawing"}-${sheet.name || sheet.id}-inspection`)}.csv`);
  };

  /** A hole table for the view (ai-core holeTableAnnotations, as add_hole_table makes it): tags beside the holes, the table at the top left. */
  const holeTable = (viewId: string) => {
    const v = sheet?.views.find((x) => x.id === viewId);
    if (!sheet || !v || readOnly || !holes[viewId]?.length) {
      toast({ title: "No holes face this view", description: "A hole table goes on the view that looks down the hole axes." });
      return;
    }
    const made = holeTableAnnotations(v, holes[viewId], viewBounds(geom[viewId] as never), { at: [20, sizeMm(sheet)[1] - 20] });
    if (!made) return;
    const keep = sheet.annotations.filter((a) => a.id !== made.table.id && !a.id.startsWith(`${made.table.id}_`));
    const before = sheet;
    putSheet({ ...sheet, annotations: [...keep, made.table as unknown as Annotation, ...(made.tags as unknown as Annotation[])] });
    setSel({ kind: "annotation", id: made.table.id });
    undoToast(`Added a hole table of ${plural(made.rows.length, "hole", "holes")}`, () => putSheet(before));
  };

  // The layout pass (crates/gc-drawing/src/arrange.rs): what overlaps moves to the nearest clear spot, in one undoable change.
  const arrange = () => {
    if (!api || !sheet || readOnly) return;
    try {
      const r = api.arrange<{ drawing: Drawing; moved: string[]; crowded: string[] }>(drawing, sheet.id, geom, props);
      const crowded = r.crowded.length ? `${plural(r.crowded.length, "annotation has", "annotations have")} no clear spot nearby; move ${r.crowded.length === 1 ? "it" : "them"} by hand or use a larger sheet.` : undefined;
      if (!r.moved.length) {
        toast({ title: crowded ? "Nothing could move" : "Nothing overlaps", description: crowded ?? "Every annotation is clear of the others, the views and the title block." });
        return;
      }
      const before = sheet;
      const ns = r.drawing.sheets.find((x) => x.id === sheet.id);
      if (ns) putSheet({ ...ns, order: sheet.order });
      undoToast(`Moved ${plural(r.moved.length, "annotation", "annotations")} clear`, () => putSheet(before), crowded);
    } catch (e) {
      toast({ tone: "danger", title: "Arrange annotations failed", description: friendlyError(e) });
    }
  };

  const bomTableReason = readOnly ? READ_ONLY : !bom ? "Add an Assembly tab first: the BOM table is generated from it." : "error" in bom ? friendlyError(new Error(bom.error)) : null;
  const insertBom = () => {
    if (!bom || "error" in bom || !sheet) return;
    const keys = ["item", "part_number", "name", "qty", "material"];
    const idx = keys.map((k) => bom.columns.findIndex((c) => c.key === k));
    const widths: Record<string, number> = { item: 12, part_number: 30, name: 50, qty: 12, material: 36 };
    const [sw, sh] = sizeMm(sheet);
    const id = uid("bom");
    updateSheet((s) => {
      s.annotations = s.annotations.filter((a) => a.type !== "bom_table" || a.id === CUT_LIST_ID);
      s.annotations.push({
        type: "bom_table", id, position: [sw - 10, sh - 10], anchor: "top_right",
        columns: keys.map((k, i) => ({ key: k, header: (bom.columns[idx[i]]?.label ?? k).toUpperCase(), width: widths[k] })),
        rows: bom.lines.filter((l) => l.kind === "part").map((l) => idx.map((i) => (i >= 0 && l.cells[i] != null ? String(l.cells[i]) : ""))),
      });
      return s;
    });
    setSel({ kind: "annotation", id });
  };

  // R7-C: the weldment cut list of the Component the sheet shows, as add_cut_list_table makes it.
  const cutSource = (() => {
    const b = sheet?.views.find((v) => v.kind.type === "base");
    const tab = b && b.kind.type === "base" ? b.kind.source.tab : null;
    return tab ? { tab, regen: regens[tab] } : null;
  })();
  const cutReason = cutListReason(doc, cutSource, { readOnly: readOnly ? READ_ONLY : null, local: localMode });
  const insertCutList = () => {
    if (cutReason || !cutSource || !sheet) return;
    const table = cutListTable(doc, cutSource, sizeMm(sheet), sheet.annotations);
    updateSheet((s) => {
      s.annotations = [...s.annotations.filter((a) => a.id !== CUT_LIST_ID), table as never];
      return s;
    });
    setSel({ kind: "annotation", id: CUT_LIST_ID });
  };

  // ---------------------------------------------------------------- notes, edited where they sit
  const editNote = (a: Annotation) => {
    if (readOnly || a.type !== "note") return;
    const at = bodyPoint(a, { sheet, geoms: effectiveGeoms, items: itemsOf.get(a.id) });
    if (!at) return;
    setSel({ kind: "annotation", id: a.id });
    setNoteEdit({ id: a.id, at, text: String(a.text ?? "") });
  };
  /** The note editor's textarea goes away: the sheet takes focus back, so Esc puts the tool down (else focus falls to the page). */
  // At once, not on the next frame: a key pressed right after Enter must already land on the sheet.
  const sheetFocus = () => wrap.current?.closest<HTMLElement>(".dt-canvas")?.focus({ preventScroll: true });
  const commitNote = (text: string) => {
    const ed = noteEdit;
    setNoteEdit(null);
    sheetFocus();
    if (!ed || readOnly) return;
    if (ed.id) {
      const id = ed.id;
      updateSheet((s) => ({ ...s, annotations: s.annotations.map((a) => (a.id === id ? { ...a, text } : a)) }));
    } else addAnnotation({ type: "note", id: uid("n"), text, position: ed.at, leader: [] });
  };

  // ---------------------------------------------------------------- pointer
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !sheet) return;
    const p = toSheet(e);
    if (!p) return;
    // A note being typed is placed before the click does anything else (tool clicks keep focus where it is).
    if (noteEdit && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (depthPick) {
      e.preventDefault();
      pickDepthPoint(p);
      return;
    }
    if (tool === "select") {
      // A selected annotation's own handles first: its leader points and arrow sit on top of other things.
      const grab = !readOnly ? handleUnder(p) : null;
      if (grab) {
        setAnnDrag({ id: grab.id, handle: grab.h.handle, from: p, orig: grab.h.at, now: grab.h.at, pick: null });
        e.currentTarget.setPointerCapture?.(e.pointerId);
        return;
      }
      const hit = hitAt(p);
      setSel(hit);
      if (hit?.kind === "annotation" && !readOnly) {
        const a = sheet.annotations.find((x) => x.id === hit.id);
        const body = a ? handlesOf(a, itemsOf.get(a.id) ?? [], { sheet, geoms: effectiveGeoms }).find((x) => x.handle.kind === "body") : undefined;
        if (a && body) {
          setAnnDrag({ id: a.id, handle: body.handle, from: p, orig: body.at, now: body.at, pick: null });
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }
        return;
      }
      if (hit?.kind === "view" && !readOnly) {
        const v = sheet.views.find((x) => x.id === hit.id)!;
        setDrag({ view: v.id, from: p, orig: v.position, now: v.position });
        // On the wrapper, not the SVG element hit: the sheet's SVG is replaced as the view moves, and a
        // capture on a removed element is lost, so a drag released off the paper never ended.
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      return;
    }
    if (readOnly) return;
    // No focus change from the click: the note editor a click opens keeps the focus it takes.
    e.preventDefault();
    onToolClick(p, e.altKey);
  };
  const onMove = (e: React.PointerEvent) => {
    const p = toSheet(e);
    setHover(p ? { p, alt: e.altKey } : null);
    if (drag && p) setDrag({ ...drag, now: [drag.orig[0] + p[0] - drag.from[0], drag.orig[1] + p[1] - drag.from[1]] });
    if (annDrag && p) {
      const now: P2 = [annDrag.orig[0] + p[0] - annDrag.from[0], annDrag.orig[1] + p[1] - annDrag.from[1]];
      // An arrow on model geometry snaps to the edge or vertex under it (Alt: leave it on the spot).
      const pick = annDrag.handle.kind === "attach" && !e.altKey ? pickGeom(now, ["vertex", "circle", "edge"]) : null;
      setAnnDrag({ ...annDrag, now, pick });
    }
  };
  /** A handle of the selected annotation under `p` (within 6 screen px). */
  const handleUnder = (p: P2) => {
    if (sel?.kind !== "annotation" || !sheet) return null;
    const a = sheet.annotations.find((x) => x.id === sel.id);
    if (!a) return null;
    const h = handleAt(handlesOf(a, itemsOf.get(a.id) ?? [], { sheet, geoms: effectiveGeoms }), p, 6 / (sheetView.view?.zoom ?? 1));
    return h ? { id: a.id, h } : null;
  };
  const onUp = () => {
    if (annDrag) {
      const d = annDrag;
      setAnnDrag(null);
      const moved = Math.hypot(d.now[0] - d.orig[0], d.now[1] - d.orig[1]) > 0.2;
      if (moved && sheet && !readOnly) {
        updateSheet((s) => ({ ...s, annotations: s.annotations.map((a) => (a.id === d.id ? moveHandle(a, d.handle, d.now, { sheet: s, boxes, pick: d.pick, geoms: effectiveGeoms, orig: d.orig }) : a)) }));
      }
      return;
    }
    if (!drag || !api || !sheet) return setDrag(null);
    const moved = Math.hypot(drag.now[0] - drag.orig[0], drag.now[1] - drag.orig[1]) > 0.2;
    if (moved) {
      try {
        const d = api.moveView<Drawing>(drawing, sheet.id, drag.view, drag.now[0], drag.now[1]);
        const ns = d.sheets.find((x) => x.id === sheet.id);
        if (ns) putSheet({ ...ns, order: sheet.order });
      } catch {
        /* keep the old position */
      }
    }
    setDrag(null);
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    if (tool !== "select" || readOnly || !sheet) return;
    const p = toSheet(e);
    const hit = p ? hitAt(p) : null;
    const a = hit?.kind === "annotation" ? sheet.annotations.find((x) => x.id === hit.id) : undefined;
    if (a?.type === "note") editNote(a);
    else if (a) focusProps();
  };

  /** Where the Projected tool would put a view of `from` for a click at `p`: snapped beside it, or diagonally for an isometric. */
  const projectedAt = (from: View, p: P2): { dir: string; pos: P2 } => {
    const ang = (Math.atan2(p[1] - from.position[1], p[0] - from.position[0]) * 180) / Math.PI;
    const dir = DIRS.reduce((b, d) => (Math.abs(angDiff(d[1], ang)) < Math.abs(angDiff(b[1], ang)) ? d : b))[0];
    const pos: P2 = dir === "left" || dir === "right" ? [p[0], from.position[1]] : dir === "up" || dir === "down" ? [from.position[0], p[1]] : p;
    return { dir, pos };
  };
  /** Hole centres and vertices of `v` on the sheet: a cutting line snaps through them. */
  const anchorsOf = (v: View | null): P2[] => {
    const g = v ? effectiveGeoms[v.id] : undefined;
    if (!v || !g) return [];
    return [...(g.circles ?? []).map((c) => viewToSheet(v, c[1])), ...(g.vertices ?? []).map((c) => viewToSheet(v, c[1]))];
  };
  /** The cutting line from the first pick to `p`, snapped, and the view it cuts. */
  const sectionLine = (p: P2, free: boolean) => {
    const a = (picks[0] as Pick).at;
    const near = viewById(sectionParent(a, p, boxes, viewIds));
    const snap = snapSectionLine(a, p, { anchors: anchorsOf(near), free });
    const parent = viewById(sectionParent(snap.line[0], snap.line[1], boxes, viewIds));
    return { ...snap, parent };
  };

  /** The next corner of a stepped or aligned line for the cursor at `p`, snapped. */
  const cutCorner = (corners: P2[], p: P2, free: boolean) => {
    const start = corners[0] ?? p;
    const near = viewById(sectionParent(start, corners[1] ?? p, boxes, viewIds)) ?? viewAt(p);
    const opts = { anchors: anchorsOf(near), free };
    return tool === "aligned_section" ? alignedCorner(corners, p, opts) : stepCorner(corners, p, opts);
  };
  /** A drawn stepped or aligned line's section view, placed at `p`. */
  const placeCutView = (corners: P2[], p: P2) => {
    const parent = viewById(sectionParent(corners[0], corners[1], boxes, viewIds));
    if (!parent || corners.length < 3) return setPicks([]);
    const path = corners.map((q) => toLocal(parent, q));
    const id = uid("v");
    const kind = { type: "section" as const, parent: parent.id, line: [path[0], path[1]] as [P2, P2], label: nextLabel(), path, aligned: tool === "aligned_section" };
    updateSheet((s) => ({ ...s, views: [...s.views, { id, position: p, scale: parent.scale, kind }] }));
    setPicks([]);
    setSel({ kind: "view", id });
  };
  /** Finishes a stepped line drawn so far, or a crop or broken-out outline (Enter, Finish). */
  const finishCut = () => {
    if (tool === "crop" || tool === "broken_out") return closeOutline((picks as Pick[]).map((x) => x.at));
    if (tool === "stepped_section" && steppedComplete((picks as Pick[]).map((x) => x.at))) setCutDone(true);
  };
  /**
   * A closed outline on a view (sheet points): Crop keeps what is inside it; Broken-out cuts it into the part half way
   * through (the properties set the depth, or take it from a point on another view).
   */
  const closeOutline = (corners: P2[]) => {
    const v = viewById((picks[0] as Pick | undefined)?.view);
    const shape = outlineOf(corners);
    if (!v || !shape) return;
    const local = shape.map((q) => toLocal(v, q));
    if (tool === "crop") {
      setView(v.id, { crop: local });
      undoToast(`Cropped ${viewTitle(v, sheet!)}`, () => setView(v.id, { crop: v.crop }));
    } else {
      setView(v.id, { broken_out: [...(v.broken_out ?? []), { region: local, depth: 0 }] });
      toast({ title: `Broken-out section on ${viewTitle(v, sheet!)}`, description: "Cut half way through the part. Set its depth in the properties, or take it from a point on another view." });
    }
    setPicks([]);
    setSel({ kind: "view", id: v.id });
  };
  /** The point a broken-out's depth runs to: a hole centre, vertex or edge on another view. */
  const pickDepthPoint = (p: P2) => {
    const dp = depthPick;
    setDepthPick(null);
    if (!dp || !sheet) return;
    const g = pickGeom(p, ["circle", "vertex", "edge"]);
    const other = g && g.view !== dp.view ? g : null;
    const v = viewAt(p);
    const to = other ? { view: other.view, target: other.target as Record<string, unknown> } : v && v.id !== dp.view ? { view: v.id, target: { point: toLocal(v, p) } } : null;
    if (!to) return toast({ title: "Pick the depth on another view", description: "Click a hole, edge or point on a view that sees the cut from the side." });
    updateSheet((s) => ({ ...s, views: s.views.map((x) => (x.id === dp.view ? { ...x, broken_out: (x.broken_out ?? []).map((b, i) => (i === dp.index ? { ...b, to } : b)) } : x)) }));
  };

  const onToolClick = (p: P2, alt = false) => {
    if (!sheet) return;
    const kinds = GEOMETRY_TOOLS[tool];
    switch (tool) {
      case "note": {
        // The note is made once it has text; the tool stays armed for the next one.
        setNoteEdit({ id: null, at: p, text: "" });
        return;
      }
      case "gdt":
      case "datum":
      case "finish": {
        const g = pickGeom(p, kinds);
        if (!picks.length) {
          if (g) setPicks([g]);
          return;
        }
        const first = picks[0] as Pick;
        const attach = { view: first.view, target: first.target };
        const gdtAnchor = tool === "gdt"
          ? resolveAttachAnchor(sheet, effectiveGeoms, first.view, first.target as Record<string, unknown>) ?? first.at
          : first.at;
        const gdtOffset: P2 = [
          Math.round((p[0] - gdtAnchor[0]) * 100) / 100,
          Math.round((p[1] - gdtAnchor[1]) * 100) / 100,
        ];
        const ann: Annotation =
          tool === "gdt"
            ? {
                type: "gdt",
                id: uid("g"),
                position: p,
                attach: { ...attach, offset: gdtOffset },
                frames: [{ symbol: first.circle ? "position" : "flatness", diameter_zone: !!first.circle, tolerance: first.circle ? 0.1 : 0.05, material_modifier: "none", modifiers: [], datums: first.circle ? [{ letter: "A", modifier: "none" }] : [] }],
              }
            : tool === "datum"
              ? { type: "datum", id: uid("da"), letter: nextDatum(sheet), position: p, attach }
              : { type: "surface_finish", id: uid("sf"), ra: 1.6, process: "required", lay: "", position: p, attach };
        addAnnotation(ann);
        setPicks([]);
        return;
      }
      case "balloon": {
        const g = pickGeom(p, kinds);
        if (!picks.length) {
          if (g) setPicks([g]);
          return;
        }
        const first = picks[0] as Pick;
        // Numbered from the BOM: the part's item number, so drawing and parts list agree.
        const n = balloonFor(first, sheet);
        addAnnotation({ type: "balloon", id: uid("b"), item: n.item, position: p, attach: { view: first.view, target: first.target } });
        setPicks([]);
        return;
      }
      case "dimension": {
        const g = pickGeom(p, kinds);
        const ps = picks as Pick[];
        if (g && ps.length < 2 && !(ps.length === 1 && ps[0].circle)) {
          // Clicking the same entity twice means "place now".
          if (!(ps.length === 1 && samePick(ps[0], g))) {
            setPicks([...ps, g]);
            return;
          }
        }
        const ann = dimensionAnnotation(uid("d"), ps, p);
        if (!ann) return;
        addAnnotation(ann);
        setPicks([]);
        return;
      }
      case "auxiliary": {
        // First the edge the slanted face shows as (a line in its parent), then where the new view goes.
        const ps = picks as Pick[];
        if (!ps.length) {
          const g = pickGeom(p, kinds);
          if (g && "edge" in g.target && !g.circle) setPicks([g]);
          return;
        }
        const edge = (ps[0].target as { edge: string }).edge;
        const parent = viewById(ps[0].view);
        if (!parent) return setPicks([]);
        const id = uid("v");
        updateSheet((s) => ({ ...s, views: [...s.views, { id, position: p, scale: parent.scale, kind: { type: "auxiliary", parent: parent.id, edge } }] }));
        setSel({ kind: "view", id });
        setPicks([]);
        return;
      }
      case "projected": {
        // The first click picks the view to project from when none is chosen yet.
        const from = viewById(projectFrom);
        if (!from) {
          const v = viewAt(p);
          if (v) {
            setProjectFrom(v.id);
            setSel({ kind: "view", id: v.id });
          }
          return;
        }
        const { dir, pos } = projectedAt(from, p);
        const id = uid("v");
        updateSheet((s) => ({ ...s, views: [...s.views, { id, position: pos, scale: from.scale, kind: { type: "projected", parent: from.id, direction: dir } }] }));
        setSel({ kind: "view", id });
        return;
      }
      case "section": {
        // The line may start and end outside the view: it belongs to the view it crosses.
        if (picks.length === 0) return setPicks([{ view: "", target: { point: p }, at: p }]);
        if (picks.length === 1) {
          const { line, parent } = sectionLine(p, alt);
          if (!parent) return;
          return setPicks(line.map((q) => ({ view: parent.id, target: { point: toLocal(parent, q) }, at: q })));
        }
        const parent = viewById((picks[1] as Pick).view);
        if (!parent) return setPicks([]);
        const [a, b] = (picks as Pick[]).map((x) => (x.target as { point: P2 }).point);
        const id = uid("v");
        updateSheet((s) => ({ ...s, views: [...s.views, { id, position: p, scale: parent.scale, kind: { type: "section", parent: parent.id, line: [a, b], label: nextLabel() } }] }));
        setPicks([]);
        setSel({ kind: "view", id });
        return;
      }
      case "stepped_section":
      case "aligned_section": {
        const corners = (picks as Pick[]).map((x) => x.at);
        if (cutDone) return placeCutView(corners, p);
        const snap = cutCorner(corners, p, alt);
        // Clicking the last corner again (a double-click) finishes a stepped line.
        const last = corners.at(-1);
        if (tool === "stepped_section" && last && Math.hypot(snap.point[0] - last[0], snap.point[1] - last[1]) < 0.5) {
          if (steppedComplete(corners)) setCutDone(true);
          return;
        }
        const next = [...snap.path, snap.point];
        if (tool === "aligned_section") {
          if (next.length === 2 && Math.hypot(next[1][0] - next[0][0], next[1][1] - next[0][1]) < 1e-6) return;
          if (next.length >= 3 && !alignedComplete(next)) {
            toast({
              title: "Second arm must be angled",
              description: "Click at an angle to the first arm (more than 2° from straight), or use Section view for a straight cut.",
            });
            return;
          }
        }
        setPicks(next.map((q) => ({ view: "", target: { point: q }, at: q })));
        if (tool === "aligned_section" && alignedComplete(next)) setCutDone(true);
        return;
      }
      case "crop":
      case "broken_out": {
        const corners = (picks as Pick[]).map((x) => x.at);
        const v = corners.length ? viewById((picks[0] as Pick).view) : viewAt(p);
        if (!v) return;
        if (closesOutline(corners, p, 6 / pxPerMmNow())) return closeOutline(corners);
        setPicks([...(picks as Pick[]), { view: v.id, target: { point: toLocal(v, p) }, at: p }]);
        return;
      }
      case "detail": {
        const parentId = (picks[0] as Pick | undefined)?.view ?? (viewAt(p) ?? nearestView(sheet, boxes, p, 10))?.id;
        const parent = viewById(parentId);
        if (!parent) return;
        if (picks.length < 2) return setPicks([...picks, { view: parent.id, target: { point: toLocal(parent, p) }, at: p }]);
        const [c, r] = (picks as Pick[]).map((x) => (x.target as { point: P2 }).point);
        const id = uid("v");
        const scale = (parent.scale ?? 1) * 2;
        updateSheet((s) => ({ ...s, views: [...s.views, { id, position: p, scale, kind: { type: "detail", parent: parent.id, center: c, radius: Math.max(1, Math.hypot(r[0] - c[0], r[1] - c[1])), scale, label: nextLabel() } }] }));
        setPicks([]);
        setSel({ kind: "view", id });
        return;
      }
    }
  };

  const pxPerMmNow = () => sheetView.view?.zoom ?? 1;
  /** Arms a tool (or disarms it when it is the one armed). Projected starts from the selected view. */
  const chooseTool = (t: Tool) => {
    setTool(t);
    setPicks([]);
    setNoteEdit(null);
    setProjectFrom(t === "projected" && sel?.kind === "view" ? sel.id : null);
  };
  /** Done: the one way out of a tool, besides Esc (plan section 2.6). */
  const doneTool = () => chooseTool("select");
  /** Esc backs out one level: the tool's picks, then the tool, then the selection (plan section 2.6). */
  const escape = () => {
    if (depthPick) setDepthPick(null);
    else if (picks.length) setPicks([]);
    else if (tool !== "select") doneTool();
    else setSel(null);
  };
  const focusProps = () =>
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".props-panel textarea, .props-panel input, .props-panel [role=combobox]")?.focus());

  // ---------------------------------------------------------------- hover and live preview (DT-8)
  const hp = hover?.p ?? null;
  const geometryKinds = GEOMETRY_TOOLS[tool];
  const pickPhaseDone = (tool === "dimension" && (picks.length >= 2 || (picks.length === 1 && (picks[0] as Pick).circle))) || ((tool === "gdt" || tool === "datum" || tool === "finish" || tool === "balloon") && picks.length === 1);
  const hoverPick = hp && geometryKinds && !pickPhaseDone && !drag && !annDrag && !noteEdit ? pickGeom(hp, geometryKinds) : null;
  const sectionPreview = tool === "section" && picks.length === 1 && hp ? sectionLine(hp, !!hover?.alt) : null;
  const sectionHover = tool === "section" && picks.length < 2 && hp ? pickGeom(hp, ["circle", "vertex"]) : null;
  // A dimension as it would be placed here, drawn by the kernel itself so the preview is exactly what the click makes.
  const dimPreview = useMemo((): DisplayItem[] | null => {
    if (tool !== "dimension" || !api || !sheet || !hp || !picks.length) return null;
    const ps = picks as Pick[];
    if (hoverPick && ps.length === 1 && !ps[0].circle && !samePick(ps[0], hoverPick)) return null;
    const ann = dimensionAnnotation("__preview", ps, hp);
    if (!ann) return null;
    const ids = new Set(ps.map((x) => x.view));
    const only: Sheet = { ...sheet, views: sheet.views.filter((v) => ids.has(v.id)), annotations: [ann] };
    const g = Object.fromEntries([...ids].filter((id) => geom[id]).map((id) => [id, geom[id]]));
    try {
      const r = api.displayList<{ display_list: DisplayList }>({ ...drawing, sheets: [only] }, sheet.id, g, props);
      const grp = r.display_list.groups.find((x) => x.id === "__preview");
      return grp ? r.display_list.items.slice(grp.start, grp.end) : null;
    } catch {
      return null;
    }
    // hoverPick is derived from hp; only whether it is a different entity matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, api, sheet, hp?.[0], hp?.[1], picks, geom, drawing, props, !!hoverPick && !samePick((picks[0] as Pick | undefined) ?? hoverPick, hoverPick)]);

  const preview: OverlayPreview | null = (() => {
    if (!sheet || !hp) return null;
    if (dimPreview) return { items: dimPreview };
    if (sectionPreview) {
      const b = boxes.find((x) => x.id === sectionPreview.parent?.id)?.box;
      return { line: { a: sectionPreview.line[0], b: sectionPreview.line[1], snapped: sectionPreview.snapped.length > 0 }, target: b };
    }
    if (tool === "section" && picks.length === 2) {
      // Where the section view lands: about its parent's size, centred on the cursor.
      const [a, b] = (picks as Pick[]).map((x) => x.at);
      const pb = boxes.find((x) => x.id === (picks[1] as Pick).view)?.box;
      const ghost: HitBox["box"] | undefined = pb ? [hp[0] - (pb[2] - pb[0]) / 2, hp[1] - (pb[3] - pb[1]) / 2, hp[0] + (pb[2] - pb[0]) / 2, hp[1] + (pb[3] - pb[1]) / 2] : undefined;
      // The line is placed: drawn solid, like a snapped one.
      return { line: { a, b, snapped: true }, target: pb, ghost };
    }
    if ((tool === "stepped_section" || tool === "aligned_section") && picks.length) {
      const corners = (picks as Pick[]).map((x) => x.at);
      const pb = boxes.find((x) => x.id === sectionParent(corners[0], corners[1] ?? hp, boxes, viewIds))?.box;
      if (cutDone) {
        const ghost: HitBox["box"] | undefined = pb ? [hp[0] - (pb[2] - pb[0]) / 2, hp[1] - (pb[3] - pb[1]) / 2, hp[0] + (pb[2] - pb[0]) / 2, hp[1] + (pb[3] - pb[1]) / 2] : undefined;
        return { path: { pts: corners, snapped: true }, target: pb, ghost };
      }
      const next = cutCorner(corners, hp, !!hover?.alt);
      return { path: { pts: [...next.path, next.point], snapped: next.snapped.length > 0 }, target: pb };
    }
    if ((tool === "crop" || tool === "broken_out") && picks.length) {
      const corners = [...(picks as Pick[]).map((x) => x.at), hp];
      const closed = corners.length === 2 ? outlineOf(corners) : null;
      const pts = closed ?? corners;
      return { path: { pts: [...pts, ...(closed || corners.length > 2 ? [pts[0]] : [])], snapped: false }, target: boxes.find((x) => x.id === (picks[0] as Pick).view)?.box };
    }
    if (tool === "detail" && picks.length >= 1) {
      const c = (picks[0] as Pick).at;
      const r = picks.length === 1 ? Math.hypot(hp[0] - c[0], hp[1] - c[1]) : Math.hypot((picks[1] as Pick).at[0] - c[0], (picks[1] as Pick).at[1] - c[1]);
      // The detail view is twice the parent's scale: a square twice the circle's size.
      const ghost: HitBox["box"] | undefined = picks.length === 2 ? [hp[0] - 2 * r, hp[1] - 2 * r, hp[0] + 2 * r, hp[1] + 2 * r] : undefined;
      return { circle: { center: c, r }, target: boxes.find((x) => x.id === (picks[0] as Pick).view)?.box, ghost };
    }
    if (tool === "projected") {
      const from = viewById(projectFrom);
      const fb = from ? boxes.find((x) => x.id === from.id)?.box : undefined;
      if (!from || !fb) return null;
      const { pos } = projectedAt(from, hp);
      const [hw, hh] = [(fb[2] - fb[0]) / 2, (fb[3] - fb[1]) / 2];
      return { ghost: [pos[0] - hw, pos[1] - hh, pos[0] + hw, pos[1] + hh], target: fb };
    }
    return null;
  })();
  const hoverHandle = tool === "select" && hp && !drag && !annDrag && !readOnly ? handleUnder(hp) : null;
  const hoverHit = tool === "select" && hp && !drag && !annDrag && !hoverHandle ? hitAt(hp) : null;
  /** The selected annotation's handles, drawn over it (annotationDrag.ts). */
  const selHandles = (() => {
    if (readOnly || tool !== "select" || sel?.kind !== "annotation" || !sheet) return [];
    const shownSheet = shown.sheets.find((x) => x.id === sheet.id);
    const a = shownSheet?.annotations.find((x) => x.id === sel.id);
    return a ? handlesOf(a, itemsOf.get(a.id) ?? [], { sheet: shownSheet, geoms: effectiveGeoms }) : [];
  })();
  const highlight = (pk: Pick) => {
    const v = viewById(pk.view);
    return v ? highlightOf(v, effectiveGeoms[v.id], pk) : null;
  };

  // ---------------------------------------------------------------- export (C6)
  const exportAs = async (fmt: "svg" | "dxf" | "pdf") => {
    if (!api || !sheet) throw new Error("Open a drawing sheet first.");
    const name = safeFileName(tab?.name ?? "Drawing", "Drawing");
    if (fmt === "svg") return download(new Blob([api.svg(drawing, sheet.id, geom, props)], { type: "image/svg+xml" }), `${name} - ${safeFileName(sheet.name)}.svg`);
    if (fmt === "dxf") return download(new Blob([api.dxf(drawing, sheet.id, geom, props)], { type: "image/vnd.dxf" }), `${name} - ${safeFileName(sheet.name)}.dxf`);
    // PDF: every sheet, with deduplicated view ids (guards legacy duplicates too) and per-sheet title-block properties.
    const all: Record<string, ViewGeometry> = {};
    const seenViewIds = new Set<string>();
    const exportSheets: Sheet[] = [];
    const multi = sheets.length > 1;
    for (const s of sheets) {
      const sv = s.id === sheet.id
        ? geom
        : provider && s.views.length
          ? (await provider(drawing, s.id, [])).views
          : {};
      let outSheet = s;
      if (s.views.some((v) => seenViewIds.has(v.id))) {
        const { sheet: remapped, idMap } = remapSheetViewIds(s, seenViewIds);
        outSheet = remapped;
        for (const [oldId, newId] of idMap) {
          seenViewIds.add(newId);
          if (sv[oldId]) all[newId] = sv[oldId];
        }
      } else {
        for (const v of s.views) seenViewIds.add(v.id);
        Object.assign(all, sv);
      }
      exportSheets.push(multi ? bakeSheetPropsForExport(outSheet, propsForSheet(s)) : outSheet);
    }
    const exportDrawing: Drawing = { ...drawing, sheets: exportSheets };
    const bytes = api.pdf(exportDrawing, [], all, multi ? {} : props);
    download(new Blob([bytes as BlobPart], { type: "application/pdf" }), `${name}.pdf`);
  };
  /** One sheet as a PNG at `dpi`: rasterised in the browser from the sheet's SVG, by a module loaded only now. */
  const exportPng = async (dpi: number) => {
    if (!api || !sheet) throw new Error("Open a drawing sheet first.");
    const { sheetPng } = await import("./pngExport");
    const r = await sheetPng(api.svg(drawing, sheet.id, geom, props), dpi);
    download(r.blob, `${safeFileName(tab?.name ?? "Drawing", "Drawing")} - ${safeFileName(sheet.name)} ${Math.round(r.dpi)} dpi.png`);
    if (Math.round(r.dpi) < dpi) toast({ tone: "warning", title: `Exported at ${Math.round(r.dpi)} dpi`, description: `At ${dpi} dpi the image would be bigger than the browser can draw (${r.width} × ${r.height} px is the most).` });
  };
  const exportReason = kernelError
    ? "The drawing engine did not load. Reload the page."
    : !api ? "The drawing engine is still loading."
      : !provider ? "Drawings need a Thrivima server."
        : !sheet ? "Create the drawing first."
          : geomState.loading ? "Wait for the hidden-line views to finish."
            : null;
  useExportCommands([
    { id: "export.pdf", label: "PDF (all sheets)", keywords: ["print"], disabledReason: exportReason, run: () => exportAs("pdf") },
    { id: "export.svg", label: "SVG (this sheet)", disabledReason: exportReason, run: () => exportAs("svg") },
    { id: "export.png", label: "PNG image, 300 dpi (this sheet)", keywords: ["raster", "image", "picture"], disabledReason: exportReason, run: () => exportPng(300) },
    { id: "export.png150", label: "PNG image, 150 dpi (this sheet)", keywords: ["raster", "image", "picture", "screen"], disabledReason: exportReason, run: () => exportPng(150) },
    { id: "export.png600", label: "PNG image, 600 dpi (this sheet)", keywords: ["raster", "image", "picture", "print"], disabledReason: exportReason, run: () => exportPng(600) },
    { id: "export.dxf", label: "DXF R12", keywords: ["dwg", "autocad"], disabledReason: exportReason, run: () => exportAs("dxf") },
    { id: "export.inspection", label: "Inspection report (CSV)", keywords: ["fai", "as9102", "quality", "inspection", "balloon"], disabledReason: exportReason ?? (sheet?.annotations.some((a) => a.type === "dimension" || a.type === "gdt" || a.type === "hole_callout") ? null : "Dimension the views first"), run: inspectionReport },
  ]);

  // ---------------------------------------------------------------- commands (C4, tab scope)
  const editingReason = readOnly ? READ_ONLY : !sheet ? "Create the drawing first." : null;
  const viewsReason = editingReason ?? (sheet?.views.length ? null : "Insert standard views first");
  const toolReason = (t: Tool) => (t === "projected" || t === "auxiliary" || t === "section" || t === "stepped_section" || t === "aligned_section" || t === "detail" || t === "crop" || t === "broken_out" ? viewsReason : editingReason);
  const arrangeReason = editingReason ?? (geomState.loading ? "Wait for the hidden-line views to finish." : !sheet?.annotations.length ? "The sheet has no annotations yet" : null);
  const outlineTool = tool === "crop" || tool === "broken_out";
  const finishReason = outlineTool
    ? (outlineOf((picks as Pick[]).map((x) => x.at)) ? null : "Click two opposite corners, or three or more around the region")
    : tool !== "stepped_section" ? "Only a stepped cutting line is finished this way" : cutDone ? "The line is finished: click where the view goes" : steppedComplete((picks as Pick[]).map((x) => x.at)) ? null : "End the line on a cut, after at least one jog";
  const selAnnotation = sel?.kind === "annotation" ? sheet?.annotations.find((a) => a.id === sel.id) : undefined;
  const moveReason = readOnly ? READ_ONLY : sel ? null : "Select a view or an annotation first";
  const nudgeCommand = (id: string, label: string, icon: Command["icon"], key: string, d: P2): Command[] => [
    {
      id: `drawing.nudge.${id}`, label: `Move ${label}`, group: "edit", icon, shortcut: key, description: `Moves the selection 1 mm ${label} on the paper`,
      enabled: () => moveReason == null, disabledReason: () => moveReason, run: () => nudge(d),
    },
    {
      id: `drawing.nudge.${id}.far`, label: `Move ${label} 10 mm`, group: "edit", icon, shortcut: `Shift+${key}`, description: `Moves the selection 10 mm ${label} on the paper`,
      enabled: () => moveReason == null, disabledReason: () => moveReason, run: () => nudge([d[0] * 10, d[1] * 10]),
    },
  ];
  useCommands("tab", [
    { id: "edit.undo", label: "Undo", group: "edit", icon: Undo2, description: "Undoes the last change to the document", shortcut: "Mod+Z", enabled: () => !readOnly && session.canUndo(), run: () => session.undo() },
    { id: "edit.redo", label: "Redo", group: "edit", icon: Redo2, description: "Redoes the change Undo took back", shortcut: "Mod+Shift+Z", keys: ["Mod+Y"], enabled: () => !readOnly && session.canRedo(), run: () => session.redo() },
    {
      id: "edit.delete", label: "Delete selection", group: "edit", icon: Trash2, description: "Deletes the selected view or annotation; a toast offers Undo", shortcut: "Delete", keys: ["Backspace"], danger: true,
      enabled: () => !!sel && !readOnly, disabledReason: () => (readOnly ? READ_ONLY : sel ? null : "Select a view or an annotation first"), run: removeSelected,
    },
    {
      id: "select.clear", label: picks.length ? "Clear the picks" : tool !== "select" ? "Done" : "Clear selection", group: "select", icon: picks.length ? RotateCcw : tool !== "select" ? Check : X,
      description: "Backs out one step: the tool's picks, then the tool, then the selection", shortcut: "Escape",
      enabled: () => picks.length > 0 || tool !== "select" || !!sel, run: escape,
    },
    {
      id: "drawing.editText", label: "Edit the note's text", group: "edit", icon: Pencil, description: "Edits the selected note where it sits on the sheet", shortcut: "F2",
      enabled: () => !readOnly && selAnnotation?.type === "note", disabledReason: () => (readOnly ? READ_ONLY : selAnnotation?.type === "note" ? null : "Select a note first"),
      run: () => selAnnotation && editNote(selAnnotation),
    },
    ...nudgeCommand("left", "left", ArrowLeft, "ArrowLeft", [-1, 0]),
    ...nudgeCommand("right", "right", ArrowRight, "ArrowRight", [1, 0]),
    ...nudgeCommand("up", "up", ArrowUp, "ArrowUp", [0, 1]),
    ...nudgeCommand("down", "down", ArrowDown, "ArrowDown", [0, -1]),
    { id: "view.fit", label: "Fit sheet", group: "view", icon: Scan, description: "Shows the whole sheet", shortcut: "F", keywords: ["zoom", "whole sheet"], enabled: () => !!sheet, run: () => sheetView.fit() },
    { id: "view.zoomIn", label: "Zoom in", group: "view", icon: ZoomIn, description: "Zooms in on the centre of the sheet", shortcut: "Plus", keys: ["="], enabled: () => !!sheet, run: () => sheetView.zoomBy(1.25) },
    { id: "view.zoomOut", label: "Zoom out", group: "view", icon: ZoomOut, description: "Zooms out from the centre of the sheet", shortcut: "Minus", enabled: () => !!sheet, run: () => sheetView.zoomBy(1 / 1.25) },
    {
      id: "drawing.check", label: "Check drawing", group: "view", icon: ClipboardCheck, description: "Checks the sheet against ISO 128, 129-1, 5455, 7200 and ASME Y14.5 and lists what to fix, with one-click fixes",
      keywords: ["review", "checker", "release", "standards", "iso", "asme", "audit"], enabled: () => !!sheet?.views.length, disabledReason: () => (sheet?.views.length ? null : "Insert standard views first"),
      run: () => setReviewing((r) => !r),
    },
    { id: "drawing.addSheet", label: "Add sheet", group: "edit", icon: FilePlus2, description: "Adds an empty sheet after the last one", keywords: ["drawing", "page"], enabled: () => !readOnly && !!sheet, run: () => addSheet() },
    {
      id: "drawing.renumberBalloons", label: "Number balloons from the BOM", group: "edit", icon: ListOrdered, description: "Gives every balloon its part's item number from the bill of materials",
      keywords: ["balloon", "item", "bom"], enabled: () => !readOnly && !!sheet?.annotations.some((a) => a.type === "balloon") && !!bomLines,
      disabledReason: () => (readOnly ? READ_ONLY : !sheet?.annotations.some((a) => a.type === "balloon") ? "The sheet has no balloons" : !bomLines ? "Add a BOM tab first" : null),
      run: () => renumberBalloons(),
    },
    {
      id: "drawing.cutList", label: "Insert cut list table", group: "edit", icon: ListOrdered, description: "Puts the weldment cut list of the Component this sheet shows on the sheet: item, quantity, profile, length and end angles",
      keywords: ["weldment", "frame", "cut list", "members", "table", "bom"], enabled: () => cutReason == null, disabledReason: () => cutReason, run: insertCutList,
    },
    {
      id: "drawing.arrange", label: "Arrange annotations", group: "edit", icon: AlignVerticalSpaceAround, description: "Moves annotations that overlap each other, a view or the title block to the nearest clear spot",
      keywords: ["layout", "overlap", "tidy", "declutter", "space"], enabled: () => arrangeReason == null, disabledReason: () => arrangeReason, run: arrange,
    },
    {
      id: "drawing.finishLine", label: outlineTool ? "Finish the outline" : "Finish the cutting line", group: "edit", icon: Check,
      description: outlineTool ? "Closes the crop or broken-out outline: two corners make a rectangle" : "Ends a stepped cutting line at its last corner; the next click places the section view",
      shortcut: "Enter", enabled: () => finishReason == null, disabledReason: () => finishReason, run: finishCut,
    },
    ...TOOLS.map((t): Command => ({
      id: `drawing.tool.${t.tool}`, label: t.label, group: "feature", icon: TOOL_ICONS[t.tool], description: t.description, shortcut: t.shortcut, keywords: ["drawing", t.description],
      enabled: () => toolReason(t.tool) == null, disabledReason: () => toolReason(t.tool), run: () => chooseTool(t.tool),
    })),
    // A "feature" command so the phone's Tools sheet lists it; a desktop keeps the panel beside the sheet instead.
    ...(phone ? [{
      id: "drawing.sheetProperties", label: "Sheet properties", group: "feature", icon: SlidersHorizontal,
      description: "Shows the sheet's size, orientation, projection, standard, units and title block",
      keywords: ["drawing", "paper size", "orientation", "projection", "title block", "units", "settings"],
      enabled: () => !!sheet, disabledReason: () => (sheet ? null : "Create the drawing first"), run: openSheetProps,
    } satisfies Command] : []),
  ], [phone, readOnly, !!sel, sel?.id, selAnnotation?.type, tool, picks.length > 0, sheet?.id, sheet?.views.length ?? 0, !!bomLines, sheet?.annotations.some((a) => a.type === "balloon"), arrangeReason, finishReason, api, geom, props, drawing, cutReason, regens]);

  // ---------------------------------------------------------------- context menus (UX-B, UX-C)
  const viewGlyph = (v: View) =>
    v.kind.type === "section" && v.kind.aligned ? AlignedSection : v.kind.type === "section" && (v.kind.path?.length ?? 0) > 2 ? SteppedSection
      : ({ base: StandardViews, projected: ProjectedView, section: SectionView, detail: DetailView, auxiliary: ProjectedView }[v.kind.type] ?? StandardViews);
  const annGlyph = (a: Annotation) =>
    ({ note: StickyNote, dimension: RulerDimensionLine, balloon: Balloon, gdt: GdtFrame, datum: DatumSymbol, surface_finish: SurfaceFinish, hole_callout: HoleCallout, bolt_circle: AlignedSection }[a.type] ?? Pencil);
  const onView = (a: Annotation, viewId: string) => JSON.stringify(a).includes(`"view":"${viewId}"`);
  /** A tool that works from a view: select the view, then arm the tool (Projected, Section, Detail). */
  const fromView = (viewId: string, t: Tool) => {
    setSel({ kind: "view", id: viewId });
    setTool(t);
    setPicks([]);
    setNoteEdit(null);
    setProjectFrom(t === "projected" ? viewId : null);
  };
  const setView = (id: string, patch: Partial<View>) => updateSheet((s) => ({ ...s, views: s.views.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  const setAnn = (id: string, patch: Record<string, unknown>) => updateSheet((s) => ({ ...s, annotations: s.annotations.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  const viewMenu = (v: View): MenuItem[] => {
    if (!sheet) return [];
    const dims = sheet.annotations.filter((a) => a.type === "dimension" && onView(a, v.id)).length;
    const hs = holes[v.id]?.length ?? 0;
    const problem = problems.find((p) => p.id === v.id);
    const suggested: MenuItem[] = [];
    // A view with no dimensions is the next thing to dimension (UX-C).
    if (!dims) suggested.push({ label: "Add dimensions", icon: RulerDimensionLine, onSelect: () => autoDimension(v.id), ...offWhen(editingReason) });
    if (hs && !sheet.annotations.some((a) => a.type === "hole_callout" && onView(a, v.id))) suggested.push({ label: `Add hole callouts (${hs})`, icon: HoleCallout, onSelect: () => holeCallouts(v.id), ...offWhen(editingReason) });
    if (v.kind.type === "base" && !sheet.views.some((x) => "parent" in x.kind && x.kind.parent === v.id)) suggested.push({ label: "Projected view", icon: ProjectedView, onSelect: () => fromView(v.id, "projected"), ...offWhen(editingReason) });
    const G = viewGlyph(v);
    const smaller = SCALES.find((sc) => sc < viewScale(v));
    return contextMenuItems({
      actions: [
        { kind: "header", title: viewTitle(v, sheet), subtitle: problem ? problem.message : dims ? plural(dims, "dimension", "dimensions") : "No dimensions yet", leading: <G size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" /> },
        ...(problem && smaller != null
          ? [{ kind: "label" as const, label: "Suggested" }, { label: `Scale down to ${scaleText(smaller)}`, icon: Maximize, onSelect: () => setView(v.id, v.kind.type === "detail" ? { scale: smaller, kind: { ...v.kind, scale: smaller } } : { scale: smaller }), ...offWhen(editingReason) }, { kind: "separator" as const }]
          : suggested.length ? [{ kind: "label" as const, label: "Suggested" }, ...suggested.slice(0, 3), { kind: "separator" as const }] : []),
        dims ? { label: "Auto-dimension again", icon: RulerDimensionLine, onSelect: () => autoDimension(v.id), ...offWhen(editingReason) } : null,
        suggested.some((x) => "label" in x && x.label === "Projected view") && !problem ? null : { label: "Projected view", icon: ProjectedView, onSelect: () => fromView(v.id, "projected"), ...offWhen(editingReason) },
        { label: "Section view", icon: SectionView, onSelect: () => fromView(v.id, "section"), ...offWhen(editingReason) },
        { label: "Stepped section", icon: SteppedSection, onSelect: () => fromView(v.id, "stepped_section"), ...offWhen(editingReason) },
        { label: "Aligned section", icon: AlignedSection, onSelect: () => fromView(v.id, "aligned_section"), ...offWhen(editingReason) },
        { label: "Detail view", icon: DetailView, onSelect: () => fromView(v.id, "detail"), ...offWhen(editingReason) },
        v.crop?.length
          ? { label: "Remove the crop", icon: Crop, onSelect: () => setView(v.id, { crop: undefined }), ...offWhen(editingReason) }
          : { label: "Crop view", icon: Crop, onSelect: () => fromView(v.id, "crop"), ...offWhen(editingReason) },
        v.kind.type === "base" || v.kind.type === "projected" || v.kind.type === "auxiliary"
          ? { label: "Broken-out section", icon: Scissors, onSelect: () => fromView(v.id, "broken_out"), ...offWhen(editingReason) }
          : null,
        { kind: "separator" },
        {
          kind: "submenu", label: "Scale", icon: Maximize,
          items: SCALES.map((sc) => ({ kind: "radio" as const, group: "scale", value: String(sc), label: scaleText(sc), checked: viewScale(v) === sc, ...offWhen(editingReason),
            onSelect: () => setView(v.id, v.kind.type === "detail" ? { scale: sc, kind: { ...v.kind, scale: sc } } : { scale: sc }) })),
        },
        { kind: "checkbox", label: "Hidden lines", checked: !!v.show_hidden, ...offWhen(editingReason), onCheckedChange: (on) => setView(v.id, { show_hidden: on }) },
        { kind: "checkbox", label: "Tangent edges", checked: !!v.show_tangent, ...offWhen(editingReason), onCheckedChange: (on) => setView(v.id, { show_tangent: on }) },
        v.kind.type === "base" || v.kind.type === "projected" || v.kind.type === "auxiliary"
          ? { kind: "checkbox", label: "Shaded in colour", checked: !!v.shaded, ...offWhen(editingReason), onCheckedChange: (on) => setView(v.id, { shaded: on || undefined }) }
          : null,
        { label: "Fit sheet", icon: Scan, shortcut: "F", onSelect: () => sheetView.fit() },
      ],
      standard: standardItems({ copyName: viewTitle(v, sheet), help: () => openHelp("tool:drawing-views"), remove: () => removeView(v.id), readOnlyReason: editingReason }),
    });
  };
  const dimensionItems = (a: Annotation): (MenuItem | null)[] => {
    const tol = (a.tolerance ?? { type: "none" }) as { type: string };
    const kind = (a.kind ?? {}) as { type?: string; orientation?: string };
    const precision = a.precision == null ? "default" : String(a.precision);
    const tolerances: [string, string, Record<string, unknown>][] = [
      ["none", "None", { type: "none" }], ["symmetric", "± Symmetric", { type: "symmetric", value: 0.1 }], ["deviation", "Deviation", { type: "deviation", upper: 0.1, lower: -0.1 }],
      ["limits", "Limits", { type: "limits", upper: 0.1, lower: -0.1 }], ["fit", "Fit (H7)", { type: "fit", fit: "H7" }], ["basic", "Basic", { type: "basic" }], ["reference", "Reference", { type: "reference" }],
    ];
    return [
      { label: "Edit text", icon: Pencil, onSelect: () => { setSel({ kind: "annotation", id: a.id }); focusProps(); }, ...offWhen(editingReason) },
      kind.type === "linear"
        ? {
            kind: "submenu", label: "Measure", icon: RulerDimensionLine,
            items: [["horizontal", "Horizontal"], ["vertical", "Vertical"], ["aligned", "Aligned"]].map(([o, label]) => ({
              kind: "radio" as const, group: "orientation", value: o, label, checked: kind.orientation === o, ...offWhen(editingReason),
              onSelect: () => setAnn(a.id, { kind: { ...kind, orientation: o } }),
            })),
          }
        : null,
      {
        kind: "submenu", label: "Tolerance", icon: Hash,
        items: tolerances.map(([t, label, value]) => ({ kind: "radio" as const, group: "tolerance", value: t, label, checked: tol.type === t, ...offWhen(editingReason), onSelect: () => setAnn(a.id, { tolerance: value }) })),
      },
      {
        kind: "submenu", label: "Decimals", icon: Hash,
        items: [["default", "Sheet default"], ["0", "0"], ["1", "0.0"], ["2", "0.00"], ["3", "0.000"], ["4", "0.0000"]].map(([v, label]) => ({
          kind: "radio" as const, group: "precision", value: v, label, checked: precision === v, ...offWhen(editingReason),
          onSelect: () => setAnn(a.id, { precision: v === "default" ? null : Number(v) }),
        })),
      },
    ];
  };
  const balloonItems = (a: Annotation): (MenuItem | null)[] => {
    const part = balloonPart(a);
    const n = balloonNumber(part, bomFor(part), { ...sheet!, annotations: [] }, () => null);
    const name = partLabel(part);
    const differs = n.from === "bom" && n.item !== String(a.item);
    return [
      differs ? { kind: "label" as const, label: "Suggested" } : null,
      {
        label: n.from === "bom" ? `Number from the BOM (${n.item})` : "Number from the BOM", icon: ListOrdered, onSelect: () => renumberBalloons(new Set([a.id])),
        ...offWhen(editingReason ?? (!bomLines ? "Add a BOM tab first" : n.from !== "bom" ? `${name ?? "This part"} is not in the BOM` : n.item === String(a.item) ? "It already has the BOM's number" : null)),
      },
      differs ? { kind: "separator" as const } : null,
      { label: "Edit the item number", icon: Pencil, onSelect: () => { setSel({ kind: "annotation", id: a.id }); focusProps(); }, ...offWhen(editingReason) },
    ];
  };
  const annotationMenu = (a: Annotation): MenuItem[] => {
    const text = typeof a.text === "string" ? a.text : null;
    const viewId = typeof a.view === "string" ? a.view : typeof (a.attach as { view?: unknown } | undefined)?.view === "string" ? (a.attach as { view: string }).view : null;
    const G = annGlyph(a);
    const part = a.type === "balloon" ? partLabel(balloonPart(a)) : null;
    const subtitle = a.type === "balloon" ? `Item ${String(a.item ?? "")}${part ? ` · ${part}` : ""}` : text ?? undefined;
    return contextMenuItems({
      actions: [
        { kind: "header", title: annotationName(a), subtitle, leading: <G size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" /> },
        ...(a.type === "dimension" ? dimensionItems(a) : a.type === "balloon" ? balloonItems(a) : []),
        a.type === "note" ? { label: "Edit text", icon: Pencil, shortcut: "F2", onSelect: () => editNote(a), ...offWhen(editingReason) } : null,
        a.type !== "note" && a.type !== "dimension" && a.type !== "balloon"
          ? { label: "Edit in the properties", icon: Pencil, onSelect: () => { setSel({ kind: "annotation", id: a.id }); focusProps(); }, ...offWhen(editingReason) }
          : null,
        text != null ? { label: "Copy text", icon: ClipboardCopy, onSelect: () => void navigator.clipboard?.writeText(text).catch(() => undefined) } : null,
        viewId ? { label: "Select its view", icon: StandardViews, onSelect: () => setSel({ kind: "view", id: viewId }) } : null,
      ],
      standard: standardItems({ copyName: annotationName(a), help: () => openHelp(`tool:drawing-${a.type}`), remove: () => removeAnnotation(a.id), readOnlyReason: editingReason }),
    });
  };
  const sheetMenu = (at: P2 | null): MenuItem[] => {
    if (!sheet) return [];
    const empty = !sheet.views.length;
    const partStudios = partTabs;
    const standardViewsItems: MenuItem[] = partStudios.length || assemblyTabs.length
      ? [
          ...partStudios.map((t) => ({ label: `All parts of ${t.name}`, icon: StandardViews, onSelect: () => void standardViews({ document: docId, tab: t.id, part: null }, undefined, `all parts of ${t.name}`), ...offWhen(editingReason) })),
          ...assemblyTabs.map((t) => ({ label: `Assembly ${t.name}`, icon: AssemblyTab, onSelect: () => void standardViews({ document: docId, tab: t.id, part: null }, undefined, `the assembly ${t.name}`), ...offWhen(editingReason ?? (t.parts ? null : "The assembly has no parts yet")) })),
        ]
      : [{ label: "No Component yet", icon: StandardViews, disabled: true, disabledReason: "Add a Component and model a part first.", onSelect: () => {} }];
    const addNote = () => {
      if (!at || editingReason) return;
      setNoteEdit({ id: null, at, text: "" });
    };
    return contextMenuItems({
      actions: [
        ...(empty ? [{ kind: "label" as const, label: "Suggested" }, { kind: "submenu" as const, label: "Standard views", icon: StandardViews, items: standardViewsItems }, { kind: "separator" as const }] : []),
        empty ? null : { kind: "submenu", label: "Standard views", icon: StandardViews, items: standardViewsItems },
        { label: "Add a note here", icon: StickyNote, onSelect: addNote, ...offWhen(editingReason ?? (at ? null : "Right-click on the paper to place it")) },
        { label: "Add sheet", icon: FilePlus2, onSelect: () => addSheet(), ...offWhen(editingReason) },
        { label: "Arrange annotations", icon: AlignVerticalSpaceAround, onSelect: arrange, ...offWhen(arrangeReason) },
        sheet.annotations.some((a) => a.type === "balloon")
          ? { label: "Number balloons from the BOM", icon: ListOrdered, onSelect: () => renumberBalloons(), ...offWhen(editingReason ?? (bomLines ? null : "Add a BOM tab first")) }
          : null,
        { kind: "separator" },
        { label: "Fit sheet", icon: Scan, shortcut: "F", onSelect: () => sheetView.fit() },
        {
          kind: "submenu", label: "Paper size", icon: Maximize,
          items: SIZES.map((z) => ({ kind: "radio" as const, group: "size", value: z, label: sizeLabel(z), checked: sheet.size === z, ...offWhen(editingReason), onSelect: () => putSheet({ ...sheet, size: z }) })),
        },
        phone ? { label: "Sheet properties", icon: SlidersHorizontal, onSelect: openSheetProps } : null,
      ],
      standard: standardItems({ help: () => openHelp("tool:drawing") }),
    });
  };
  /** While a tool is armed, right-click offers Done (plan section 2.6: one way out of every tool). */
  const toolMenu = (): MenuItem[] => {
    const t = TOOLS.find((x) => x.tool === tool);
    const G = t ? TOOL_ICONS[t.tool] : Pencil;
    return contextMenuItems({
      actions: [
        { kind: "header", title: t?.label ?? "Tool", subtitle: hint[tool], leading: <G size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" /> },
        tool === "stepped_section" || outlineTool ? { label: outlineTool ? "Finish the outline" : "Finish the cutting line", icon: Check, shortcut: "Enter", onSelect: finishCut, ...offWhen(finishReason) } : null,
        { label: "Done", icon: Check, shortcut: "Escape", onSelect: doneTool },
        picks.length ? { label: "Clear the picks", icon: RotateCcw, onSelect: () => setPicks([]) } : null,
        tool === "projected" && projectFrom ? { label: "Project from another view", icon: ProjectedView, onSelect: () => setProjectFrom(null) } : null,
      ],
      standard: standardItems({ help: () => openHelp(`tool:drawing-${tool}`) }),
    });
  };
  const sheetRowMenu = (s: Sheet): MenuItem[] =>
    contextMenuItems({
      actions: [
        { label: "Open", icon: Eye, onSelect: () => selectSheet(s.id), ...offWhen(s.id === sheet?.id ? "This sheet is open" : null) },
        { label: "Duplicate sheet", icon: Copy, onSelect: () => {
          const id = uid("s");
          const usedViewIds = new Set(sheets.flatMap((x) => x.views.map((v) => v.id)));
          const copy = duplicateSheet(s, {
            id,
            name: `${s.name} copy`,
            order: local.orderKeyBetween(sheets.at(-1)?.order ?? null, null),
            usedViewIds,
          });
          putSheet(copy);
          selectSheet(id);
        }, ...offWhen(editingReason) },
        { label: "Add sheet", icon: FilePlus2, onSelect: () => addSheet(), ...offWhen(editingReason) },
      ],
      standard: standardItems({
        rename: () => setEditingSheet(s.id), copyName: s.name, help: () => openHelp("tool:drawing"),
        remove: sheets.length > 1 ? () => deleteSheet(s) : undefined, readOnlyReason: editingReason,
      }),
    });
  const onSheetContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (!sheet) return;
    if (tool !== "select") {
      openContextMenuAt(e.clientX, e.clientY, toolMenu());
      return;
    }
    const p = toSheet(e);
    const hit = p ? hitAt(p) : null;
    // A right-click on an unselected object selects it first (UX-B).
    if (hit && sel?.id !== hit.id) setSel(hit);
    const v = hit?.kind === "view" ? sheet.views.find((x) => x.id === hit.id) : undefined;
    const a = hit?.kind === "annotation" ? sheet.annotations.find((x) => x.id === hit.id) : undefined;
    openContextMenuAt(e.clientX, e.clientY, v ? viewMenu(v) : a ? annotationMenu(a) : sheetMenu(p));
  };

  // ---------------------------------------------------------------- UI
  // Local mode draws OpenSCAD tabs too (localViews.ts); a Component there says it needs a server.
  const partTabs = orderedTabs(doc).filter((t) => t.kind.type === "part_studio" || (localMode && t.kind.type === "scad"));
  // Assembly views come from the server's kernel, which places each instance; local mode has no assembly geometry.
  const assemblyTabs = localMode ? [] : orderedTabs(doc).filter((t) => t.kind.type === "assembly").map((t) => ({ id: t.id, name: t.name, parts: Object.keys(instancesOf(t.id) ?? {}).length }));
  const hint: Record<Tool, string> = {
    select: "Click to select · drag a view or an annotation to move it · drag a selected annotation's arrow or leader points · arrows nudge · double-click a note to edit it · Delete removes",
    dimension: picks.length ? "Click a second edge or vertex, or click the paper to place the dimension" : "Click an edge, circle or vertex",
    note: "Click where the note goes, then type",
    balloon: picks.length ? "Click where the balloon goes" : "Click the part edge the balloon points to",
    gdt: picks.length ? "Click where the feature control frame goes" : "Click the feature (edge or hole) it controls",
    datum: picks.length ? "Click where the datum symbol goes" : "Click the datum feature edge",
    finish: picks.length ? "Click where the symbol goes" : "Click the surface edge",
    auxiliary: picks.length ? "Click where the auxiliary view goes: it looks square onto the face that edge shows" : "Click the edge of a slanted face (it shows as a line in this view)",
    projected: projectFrom ? `Click beside ${(() => { const v = viewById(projectFrom); return v && sheet ? viewTitle(v, sheet) : "the view"; })()}: left, right, up, down, or diagonally for an isometric` : "Click the view to project from",
    section: picks.length === 0 ? "Click where the cutting line starts; it may start outside the view" : picks.length === 1 ? "Click where it ends · it snaps level, plumb and through centres; hold Alt to place it freely" : "Click where the section view goes",
    stepped_section: cutDone ? "Click where the section view goes"
      : picks.length === 0 ? "Click where the cutting line starts; it may start outside the view"
        : picks.length === 1 ? "Click the end of the first cut · it snaps level, plumb and through centres"
          : steppedComplete((picks as Pick[]).map((x) => x.at)) ? "Click the next corner, or press Enter (or click the last corner again) to finish the line"
            : "Click the next corner: across the cut for a jog (it snaps onto hole centres), along it for the next cut",
    aligned_section: cutDone ? "Click where the section view goes"
      : picks.length === 0 ? "Click where the first arm starts"
        : picks.length === 1 ? "Click the centre the arms turn about · it snaps onto hole centres"
          : "Click where the second arm ends · it turns to pass through a hole centre; hold Alt to place it freely",
    detail: picks.length === 0 ? "Click the centre of the detail circle" : picks.length === 1 ? "Click to set the radius" : "Click where the detail view goes",
    crop: picks.length === 0 ? "Click a corner of the region to keep, on the view to crop" : picks.length === 1 ? "Click the opposite corner and press Enter for a rectangle, or keep clicking corners of an outline" : "Click the first corner again, or press Enter, to crop the view",
    broken_out: picks.length === 0 ? "Click a corner of the region to cut away, on the view" : picks.length === 1 ? "Click the opposite corner and press Enter for a rectangle, or keep clicking corners of an outline" : "Click the first corner again, or press Enter, to cut the region",
  };
  const viewCount = sheet?.views.length ?? 0;
  const annCount = sheet?.annotations.length ?? 0;
  const drawingReady = !kernelError && !!api && !!provider && !!sheet;
  const drawingBandKey = [drawingReady ? 1 : 0, sheets.length, viewCount, annCount, geomState.loading ? 1 : 0, geomState.error ?? "", reviewing ? 1 : 0, settings.standard ?? ""].join("|");
  useEffect(() => {
    if (!drawingReady) {
      publishVerdictBand(null);
      return;
    }
    const cells: VerdictCell[] = [
      geomState.loading
        ? { id: "views", topic: "Drawing", words: "Updating views…", numbers: `${sheets.length} ${sheets.length === 1 ? "sheet" : "sheets"}`, tone: "busy", rank: 1 }
        : geomState.error
          ? { id: "views", topic: "Drawing", words: "View error", numbers: String(geomState.error), tone: "bad", rank: 1 }
          : {
              id: "views",
              topic: "Drawing",
              words: viewCount === 0 ? "No views yet" : `${viewCount} ${viewCount === 1 ? "view" : "views"}`,
              numbers: `${sheets.length} ${sheets.length === 1 ? "sheet" : "sheets"} · ${annCount} ${annCount === 1 ? "annotation" : "annotations"}`,
              tone: viewCount === 0 ? "none" : "ok",
              rank: 2,
            },
    ];
    if (viewCount > 0) {
      cells.push({
        id: "review",
        topic: "Check",
        words: reviewing ? "Reviewing drawing" : "Check drawing",
        numbers: settings.standard === "ansi" ? "ASME" : "ISO",
        tone: reviewing ? "ok" : "none",
        act: !reviewing,
        rank: 1,
        hint: "Open the drawing checker",
        open: () => setReviewing((r) => !r),
      });
    }
    publishVerdictBand({ mode: "Drawing", cells });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawingBandKey]);
  useEffect(() => () => publishVerdictBand(null), []);

  // AI Assistant surface for Drawing tabs (kept above early returns so hook count never changes).
  const drwLive = useRef({
    doc,
    tab,
    sheets,
    sheet,
    sel,
    readOnly,
    provider,
    regenFor,
    localMode,
    session,
    selectSheet,
    setSel,
    setReviewing,
  });
  drwLive.current = {
    doc,
    tab,
    sheets,
    sheet,
    sel,
    readOnly,
    provider,
    regenFor,
    localMode,
    session,
    selectSheet,
    setSel,
    setReviewing,
  };
  const drwSurface = useMemo(() => {
    const h: DrawingSurfaceHost = {
      tabId,
      tabName: () => drwLive.current.tab?.name ?? "Drawing",
      doc: () => drwLive.current.doc,
      apply: (op, label) => drwLive.current.session.apply(op, label ? { label } : undefined),
      undo: () => drwLive.current.session.undo(),
      readOnlyReason: () => (drwLive.current.readOnly ? READ_ONLY : null),
      kernelReason: () => (drwLive.current.provider ? null : "Drawings need a Thrivima server."),
      regenTab: (t) => drwLive.current.regenFor(t),
      drawingViews: drwLive.current.provider
        ? (d, s, src) => drwLive.current.provider!(d as Drawing, s, src as SourceRef[]) as unknown as Promise<Record<string, unknown>>
        : undefined,
      activeSheetId: () => drwLive.current.sheet?.id ?? null,
      selection: () => {
        const s = drwLive.current.sel;
        if (!s) return [];
        return [s.kind === "view" ? `view:${s.id}` : s.kind === "annotation" ? `ann:${s.id}` : `sheet:${drwLive.current.sheet?.id ?? ""}`];
      },
      nextId: () => uid(""),
      onSelectSheet: (id) => drwLive.current.selectSheet(id),
      selectSheet: (id) => drwLive.current.selectSheet(id),
      selectView: (id) => drwLive.current.setSel({ kind: "view", id }),
      onReviewToggle: () => drwLive.current.setReviewing((r) => !r),
      mentions: () => {
        const cur = drwLive.current;
        const out: { ref: string; label: string; kind: string; group: string; detail?: string }[] = [];
        for (const s of cur.sheets) {
          out.push({ ref: `sheet:${s.id}`, label: s.name, kind: "Sheet", group: "Sheets", detail: `${s.views.length} views` });
          for (const v of s.views) {
            out.push({ ref: `view:${v.id}`, label: viewTitle(v, s), kind: "View", group: "Views", detail: s.name });
          }
        }
        return out;
      },
      stats: () => ({
        sheets: drwLive.current.sheets.length,
        views: drwLive.current.sheets.reduce((n, s) => n + s.views.length, 0),
        annotations: drwLive.current.sheets.reduce((n, s) => n + s.annotations.length, 0),
      }),
    };
    return drawingSurface(h);
    // Recompute summary badge when sheet/view/annotation counts or readOnly change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, sheets.length, viewCount, annCount, readOnly, !!provider]);
  useAgentSurfacePanel(drwSurface, [tabId, sheets.length, viewCount, annCount, readOnly], {
    description: "Open the Drawing Assistant: add views, sections, details, auto-dimension, add GD&T, hole tables, BOM tables, or review the sheet",
  });

  if (kernelError) {
    return <EmptyState icon={StandardViews} title={phrase("The drawing engine did not load")} description={`${friendlyError(kernelError)} Reload the page to try again.`} className="dt-empty" />;
  }
  if (!api) return <EmptyState icon={StandardViews} title={phrase("Loading the drawing engine…")} className="dt-empty" />;
  if (!provider) {
    return <EmptyState icon={StandardViews} title={phrase("Drawings need a Thrivima server")} description="Exact hidden-line views come from the server's geometry kernel. Open this document from a server to create drawings." className="dt-empty" />;
  }
  if (!sheet) {
    return <NewDrawing docId={docId} partTabs={partTabs} assemblyTabs={assemblyTabs} partsVersion={partsVersion} regenFor={regenFor} readOnly={readOnly}
      onCreate={(source, size, standard) => {
        putSettings({ standard });
        const s = addSheet({ size, projection: standard === "ansi" ? "third_angle" : "first_angle" });
        if (source) void standardViews(source, s, undefined, standard);
      }} />;
  }

  const selView = sel?.kind === "view" ? sheet.views.find((v) => v.id === sel.id) : undefined;
  const selAnn = selAnnotation;
  const firstSource = (() => {
    const b = sheet.views.find((v) => v.kind.type === "base");
    return b && b.kind.type === "base" ? b.kind.source : null;
  })();
  const problem = geomState.error ?? rendered?.error;
  const warnings = [...problems.map((p) => p.message), ...(rendered?.dl?.warnings ?? [])];
  const holeReason = editingReason ?? (!selView ? "Select a view first" : !holes[selView.id]?.length ? "No holes face this view" : null);
  const pickWords = hoverPick ? describePick(sheet, geom[hoverPick.view], hoverPick) : sectionHover ? describePick(sheet, geom[sectionHover.view], sectionHover) : null;
  const balloonWords = (() => {
    if (tool !== "balloon") return null;
    const pk = (picks[0] as Pick | undefined) ?? hoverPick;
    if (!pk) return null;
    const n = balloonFor(pk, sheet);
    const name = partLabel(n.part);
    return `Balloon ${n.item}${name ? ` · ${name}` : ""}${n.from === "bom" ? " (from the BOM)" : ""}`;
  })();
  const pxPerMm = sheetView.view?.zoom ?? 1;
  const problemIds = new Set(problems.map((p) => p.id));
  const toolPicked = (picks as (Pick | P2)[]).filter((p): p is Pick => !Array.isArray(p) && !("point" in p.target));
  const toolPoints = (picks as (Pick | P2)[]).map((p) => (Array.isArray(p) ? p : "point" in p.target ? p.at : null)).filter((p): p is P2 => !!p);

  /** What Check drawing's Fix does for a finding here: each is one undo step. */
  const fixFor = (f: Finding): { label: string; run(): void } | null => {
    const today = new Date().toISOString().slice(0, 10);
    const setTitle = (fields: Record<string, string>, row?: { rev: string; description: string }) =>
      updateSheet((s) => ({ ...s, title_block: { ...(s.title_block ?? {}), ...fields }, revision_table: row ? [...(s.revision_table ?? []), { ...row, date: today, author: "" }] : s.revision_table }));
    switch (f.code) {
      case "view_undimensioned":
      case "hole_unspecified":
        return f.view && sheet.views.some((v) => v.id === f.view) ? { label: "Auto-dimension", run: () => autoDimension(f.view!) } : null;
      case "no_general_tolerance": {
        const general = settings.standard === "ansi" ? "UNLESS OTHERWISE SPECIFIED: .X ±.1  .XX ±.01  .XXX ±.005  ANGLES ±0.5°" : "ISO 2768-mK";
        return { label: settings.standard === "ansi" ? "Add ASME defaults" : "Use ISO 2768-mK", run: () => setTitle({ general_tolerances: general }) };
      }
      case "no_revision":
        return { label: "Add revision A", run: () => setTitle({ revision: "A" }, { rev: "A", description: "Initial release" }) };
      case "title_block_incomplete":
        return {
          label: "Fill in",
          run: () => {
            if (!sheet.title_block?.date) setTitle({ date: today });
            setSel(null);
            requestAnimationFrame(() => document.querySelector<HTMLElement>(".dt-props .props-panel:not(.dt-review) input")?.focus());
          },
        };
      case "dimension_duplicate":
      case "dimension_dangling":
      case "annotation_dangling":
        return f.annotation ? { label: "Delete it", run: () => removeAnnotation(f.annotation!) } : null;
      default:
        return null;
    }
  };
  /**
   * Fix all: every finding this tab can fix by itself, applied together as one undo step (auto-dimension the views and
   * holes that need it, the general tolerance, today's date, revision A). Part number, material and drawn-by stay for
   * the user: nobody should invent them.
   */
  const fixAll = (findings: readonly Finding[]) => {
    if (!api || !sheet || readOnly) return;
    let d: Drawing = drawing;
    const done: string[] = [];
    const views = [...new Set(findings.filter((f) => (f.code === "view_undimensioned" || f.code === "hole_unspecified") && f.view).map((f) => f.view!))];
    for (const v of views) {
      if (!sheet.views.some((x) => x.id === v)) continue;
      try {
        d = api.autoDimension<{ drawing: Drawing }>(d, sheet.id, v, geom, { holes: holes[v] ?? [], thread_notes: threadNotes[v] ?? [] }).drawing;
        done.push(`dimensioned ${v}`);
      } catch {
        // That view stays on the list; the others are still fixed.
      }
    }
    let s = d.sheets.find((x) => x.id === sheet.id) ?? sheet;
    const today = new Date().toISOString().slice(0, 10);
    const tb = { ...(s.title_block ?? {}) } as Record<string, string>;
    if (findings.some((f) => f.code === "no_general_tolerance")) (tb.general_tolerances = settings.standard === "ansi" ? "UNLESS OTHERWISE SPECIFIED: .X ±.1  .XX ±.01  .XXX ±.005  ANGLES ±0.5°" : "ISO 2768-mK"), done.push("general tolerance");
    if (findings.some((f) => f.code === "title_block_incomplete") && !tb.date) (tb.date = today), done.push("date");
    let rows = s.revision_table;
    if (findings.some((f) => f.code === "no_revision")) (rows = [...(rows ?? []), { rev: "A", description: "Initial release", date: today, author: "" }]), (tb.revision = "A"), done.push("revision A");
    const dupes = new Set(findings.filter((f) => f.code === "dimension_duplicate" && f.annotation).map((f) => f.annotation!));
    if (dupes.size) done.push(`${dupes.size} duplicate${dupes.size === 1 ? "" : "s"} removed`);
    s = { ...s, title_block: tb as Sheet["title_block"], revision_table: rows, annotations: s.annotations.filter((a) => !dupes.has(a.id)), order: sheet.order };
    if (!done.length) return toast({ title: "Nothing here can be fixed automatically", description: "Fill in the title block and place what is left by hand." });
    const before = sheet;
    putSheet(s);
    undoToast(`Fixed: ${done.join(", ")}`, () => putSheet(before), findings.some((f) => f.code === "title_block_incomplete") ? "Part number, material and drawn by are yours to fill in." : undefined);
  };
  const showFinding = (f: Finding) => {
    if (f.annotation && sheet.annotations.some((a) => a.id === f.annotation)) setSel({ kind: "annotation", id: f.annotation });
    else if (f.view && sheet.views.some((v) => v.id === f.view)) setSel({ kind: "view", id: f.view });
  };

  return (
    <StudioLayout
      className="drawing-tab dt-drawing"
      // Phones: the Properties sheet only while it is about something (a selection, a section plane, the check),
      // or asked for (Sheet properties).
      phoneSheet={sheetPropsOpen ? "open" : !!(sel || planeFor || reviewing)}
      onPhoneSheetAway={() => setSheetPropsOpen(false)}
      toolbar={
        <DrawingToolbar
          tool={tool}
          onTool={chooseTool}
          readOnlyReason={editingReason}
          hasViews={sheet.views.length > 0}
          autoDimensionReason={editingReason ?? (selView ? null : "Select a view first")}
          holeCalloutReason={holeReason}
          bomTableReason={bomTableReason}
          onAutoDimension={() => selView && autoDimension(selView.id)}
          onHoleCallouts={() => selView && holeCallouts(selView.id)}
          onHoleTable={() => selView && holeTable(selView.id)}
          inspectionReason={editingReason ?? (sheet.annotations.some((a) => a.type === "dimension" || a.type === "gdt" || a.type === "hole_callout") ? null : "Dimension the views first")}
          onInspection={inspect}
          pmiReason={editingReason ?? (!provider || localMode ? "Needs a Thrivima server" : !pmiItems ? "The part has no 3D annotations: add them in the Component (3D annotations panel)" : null)}
          onPmi={() => void fromPmi()}
          autoBalloonReason={editingReason ?? (!selView ? "Select a view first" : !effectiveGeoms[selView.id]?.edges?.length ? "Wait for the view to be drawn" : null)}
          onAutoBalloons={() => selView && autoBalloons(selView.id)}
          sectionPlaneReason={editingReason ?? (!selView ? "Select a view first" : !provider || localMode ? "Sections on model planes need a Thrivima server" : null)}
          onSectionPlane={() => selView && (setPlaneError(null), setPlaneFor(selView.id))}
          onBomTable={insertBom}
          cutListReason={cutReason}
          onCutList={insertCutList}
          arrangeReason={arrangeReason}
          onArrange={arrange}
          checking={reviewing}
          onCheck={() => setReviewing((r) => !r)}
          partTabs={partTabs}
          assemblyTabs={assemblyTabs}
          partsVersion={partsVersion}
          docId={docId}
          regenFor={regenFor}
          onStandardViews={(src, label) => void standardViews(src, undefined, label)}
          zoom={sheetView}
        />
      }
      left={
        <ResizableDock side="left" label="Sheets and views" phoneLabel="Sheets" persistKey="drawing.left" collapsible defaultWidth={240} minWidth={200}>
          <Panel title={phrase("Sheets")} count={sheets.length} className="dt-sheets"
            actions={<IconButton label="Add sheet" icon={Plus} size={28} disabled={readOnly} disabledReason={READ_ONLY} onClick={() => addSheet()} />}>
            <ul className="list dt-list" aria-label={phrase("Sheets")}>
              {sheets.map((s) => (
                <li key={s.id} className={`list-row dt-row ${s.id === sheet.id ? "is-selected" : ""}`}
                  onClick={() => selectSheet(s.id)}
                  onDoubleClick={() => !readOnly && setEditingSheet(s.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openContextMenuAt(e.clientX, e.clientY, sheetRowMenu(s));
                  }}>
                  {editingSheet === s.id ? (
                    <InlineEdit value={s.name} ariaLabel="Sheet name" editing onEditingChange={(e) => !e && setEditingSheet(null)}
                      onCommit={(name) => putSheet({ ...s, name })} className="dt-row-edit" />
                  ) : (
                    <button type="button" className="dt-row-main" aria-current={s.id === sheet.id ? "true" : undefined}
                      onKeyDown={(e) => {
                        if (e.key === "F2" && !readOnly) setEditingSheet(s.id);
                        if (isMenuKey(e)) {
                          e.preventDefault();
                          const at = menuPointFor(e.currentTarget);
                          openContextMenuAt(at.x, at.y, sheetRowMenu(s));
                        }
                      }}>
                      <FilePlus2 size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph dt-sheet-glyph" />
                      <span className="ui-truncate">{s.name}</span>
                    </button>
                  )}
                  <span className="dt-meta">{sizeLabel(s.size)}</span>
                  {!readOnly && sheets.length > 1 && (
                    <IconButton className="dt-row-action" label={`Delete ${s.name}`} icon={Trash2} size={24} onClick={(e) => { e.stopPropagation(); deleteSheet(s); }} />
                  )}
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title={phrase("Views")} count={sheet.views.length} grow className="dt-views">
            {sheet.views.length ? (
              <ul className="list dt-list" aria-label={phrase("Views")}>
                {sheet.views.map((v) => {
                  const pr = problems.find((x) => x.id === v.id);
                  return (
                    <li key={v.id} className={`list-row dt-row ${sel?.id === v.id ? "is-selected" : ""}`} onClick={() => setSel({ kind: "view", id: v.id })}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setSel({ kind: "view", id: v.id });
                        openContextMenuAt(e.clientX, e.clientY, viewMenu(v));
                      }}>
                      <button type="button" className="dt-row-main" aria-current={sel?.id === v.id ? "true" : undefined}
                        aria-description={pr?.message}
                        onKeyDown={(e) => {
                          if (!isMenuKey(e)) return;
                          e.preventDefault();
                          const at = menuPointFor(e.currentTarget);
                          openContextMenuAt(at.x, at.y, viewMenu(v));
                        }}>
                        {(() => {
                          const G = viewGlyph(v);
                          return <G size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />;
                        })()}
                        <span className="ui-truncate">{viewTitle(v, sheet)}</span>
                      </button>
                      {pr && (
                        <span className="dt-row-warning" title={pr.message}>
                          <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
                          <span className="ui-sr-only">{pr.message}</span>
                        </span>
                      )}
                      <span className="dt-meta num">{scaleText(viewScale(v))}</span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState size="sm" icon={StandardViews} title={phrase("No views yet")} description="Insert standard views of a part from the toolbar." className="dt-views-empty" />
            )}
          </Panel>
        </ResizableDock>
      }
      canvas={
        <>
        <SheetCanvas api={sheetView} width={w} height={h} label={`${sheet.name}, ${sizeLabel(sheet.size)} sheet`}
          overlay={tool !== "select" ? <ToolChip tool={tool} picks={picks.length} onDone={doneTool} onClear={() => setPicks([])} onFinish={(tool === "stepped_section" || outlineTool) && finishReason == null ? finishCut : undefined} /> : null}>
          <div ref={wrap} className={`sheet-wrap tool-${tool} ${hoverPick || hoverHit ? "is-over" : ""} ${hoverHandle || annDrag ? "is-on-handle" : ""}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
            onPointerCancel={() => (setDrag(null), setAnnDrag(null))} onPointerLeave={() => !drag && !annDrag && setHover(null)}
            onDoubleClick={onDoubleClick} onContextMenu={onSheetContextMenu}>
            <div className="sheet-svg" dangerouslySetInnerHTML={{ __html: svgHtml }} />
            <SheetOverlay
              width={w}
              height={h}
              selected={boxes.filter((b) => b.id === sel?.id).map((b) => b.box)}
              hoverBox={hoverHit && hoverHit.id !== sel?.id ? boxes.find((b) => b.id === hoverHit.id)?.box : null}
              hover={annDrag?.pick ? highlight(annDrag.pick) : hoverPick ? highlight(hoverPick) : sectionHover ? highlight(sectionHover) : null}
              handles={selHandles.map((x) => ({ at: x.at, arrow: x.arrow, hot: !!hoverHandle && Math.hypot(hoverHandle.h.at[0] - x.at[0], hoverHandle.h.at[1] - x.at[1]) < 1e-6 }))}
              handleSize={7 / pxPerMm}
              picked={toolPicked.map(highlight).filter((x): x is NonNullable<typeof x> => !!x)}
              points={toolPoints}
              preview={preview}
              problems={boxes.filter((b) => problemIds.has(b.id)).map((b) => b.box)}
            />
            {noteEdit && (
              <NoteEditor key={noteEdit.id ?? `new:${noteEdit.at.join(",")}`} at={noteEdit.at} text={noteEdit.text} sheetHeight={h} pxPerMm={pxPerMm}
                capHeight={drawing.font_height ?? 3.5} fresh={!noteEdit.id} onCommit={commitNote} onCancel={() => (setNoteEdit(null), sheetFocus())} />
            )}
          </div>
        </SheetCanvas>
        <VoiceLauncher drawing={false} />
        </>
      }
      right={
        <aside className="studio-props dt-props" aria-label={phrase("Properties")}>
          {planeFor && (
            <SectionPlaneDialog open parentTitle={(() => { const v = sheet.views.find((x) => x.id === planeFor); return v ? viewTitle(v, sheet) : "the view"; })()}
              datums={datumsOf(sourceOfView(sheet, planeFor))} busy={planeBusy} error={planeError}
              onCancel={() => setPlaneFor(null)} onCreate={(c, h) => void addPlaneSection(c, h)} />
          )}
          {reviewing && (
            <ReviewPanel sheet={sheet} geom={geom} holes={holes} props={props} tabName={tab?.name ?? "Drawing"} loading={geomState.loading} readOnly={readOnly}
              fixFor={fixFor} onFixAll={fixAll} onShow={showFinding} onClose={() => setReviewing(false)} />
          )}
          {selView ? (
            <ViewProps view={selView} sheet={sheet} readOnly={readOnly} problem={problems.find((x) => x.id === selView.id)?.message}
              assembly={selView.kind.type === "base" ? assemblyInfo(doc, selView.kind.source.tab) : null}
              onDepthPick={(index) => { setTool("select"); setDepthPick({ view: selView.id, index }); }}
              depthPicking={depthPick?.view === selView.id ? depthPick.index : null}
              extent={viewBounds(geom[selView.id] as never)}
              onChange={(v) => updateSheet((s) => ({ ...s, views: s.views.map((x) => (x.id === v.id ? v : x)) }))}
              onDelete={() => { removeView(selView.id); setSel(null); }} onAutoDim={() => autoDimension(selView.id)}
              onBendTable={{
                reason: bendTables[selView.id]?.length ? null : "This flat pattern has no bends to list",
                run: () => {
                  const rows = bendTables[selView.id];
                  if (!rows?.length) return;
                  const id = uid("bt");
                  updateSheet((s) => ({ ...s, annotations: [...s.annotations, bendTableAnnotation(id, [25, sizeMm(s)[1] - 25], rows)] }));
                  setSel({ kind: "annotation", id });
                },
              }} />
          ) : selAnn ? (
            <AnnotationProps key={selAnn.id} ann={selAnn} readOnly={readOnly}
              balloon={selAnn.type === "balloon" ? (() => {
                const part = balloonPart(selAnn);
                const n = balloonNumber(part, bomFor(part), { ...sheet, annotations: [] }, () => null);
                return { part: partLabel(part), bomItem: n.from === "bom" ? n.item : null, onRenumber: () => renumberBalloons(new Set([selAnn.id])) };
              })() : undefined}
              onChange={(a) => updateSheet((s) => ({ ...s, annotations: s.annotations.map((x) => (x.id === a.id ? a : x)) }))}
              onDelete={() => { removeAnnotation(selAnn.id); setSel(null); }} />
          ) : (
            <SheetProps sheet={sheet} settings={settings} readOnly={readOnly} props={props} source={firstSource}
              onChange={putSheet} onSettings={putSettings} />
          )}
        </aside>
      }
      status={
        <StatusBar
          aria-label={phrase("Drawing status")}
          left={
            <StatusItem live tone={problem ? "danger" : geomState.loading ? "busy" : "success"}>
              {problem ? friendlyError(problem, { fallback: "The sheet could not be drawn. Undo the last change, or reload the page." }) : geomState.loading ? "Computing hidden-line views…" : depthPick ? "Click the point the cut reaches on another view: a hole centre, an edge or a vertex · Esc cancels" : hint[tool]}
            </StatusItem>
          }
          center={
            balloonWords || pickWords ? (
              <StatusItem>{balloonWords ?? pickWords}</StatusItem>
            ) : warnings.length ? (
              <StatusItem tone="warning" title={warnings.join("\n")}>
                {warnings.length === 1 ? warnings[0] : `${warnings[0]} and ${plural(warnings.length - 1, "more warning", "more warnings")}`}
              </StatusItem>
            ) : null
          }
          right={
            <>
              {localMode && (
                <StatusItem muted title={phrase("Without a server, hidden lines come from the OpenSCAD mesh, so curved faces show their facets. Open the document on a Thrivima server for exact views.")}>
                  {phrase("Mesh views")}
                </StatusItem>
              )}
              {hp && <StatusItem muted numeric>{`${hp[0].toFixed(1)}, ${hp[1].toFixed(1)} mm`}</StatusItem>}
              <StatusItem muted numeric>{`${sizeLabel(sheet.size)} · ${sheetView.percent}%`}</StatusItem>
            </>
          }
        />
      }
    />
  );
}

/**
 * The armed tool, floating at the canvas's top left: what is armed and the
 * way out of it (plan section 2.6: a tool stays armed until Done or Esc).
 */
type DocState = ReturnType<DocSession["doc"]>;
type Collections = Record<string, Record<string, unknown>>;
const collectionsOf = (doc: DocState, tab: string): Collections | undefined => (doc.tabs[tab]?.kind as { collections?: Collections } | undefined)?.collections;

/**
 * The tabs whose geometry the views show: the base views' tabs and, for an
 * assembly, the Components (and sub-assemblies) its instances place, so an
 * edit in any of them redraws the sheet.
 */
function drawnTabs(doc: DocState, roots: string[]): string[] {
  const out = new Set<string>();
  const walk = (tab: string, depth: number) => {
    if (out.has(tab) || depth > 8) return;
    out.add(tab);
    for (const i of Object.values((collectionsOf(doc, tab)?.instances ?? {}) as Record<string, AsmInstanceLite>)) {
      if (i.source?.tab && doc.tabs[i.source.tab]) walk(i.source.tab, depth + 1);
    }
  };
  for (const t of roots) walk(t, 0);
  return [...out].sort();
}

/** Explode steps in their play order and display states, for an assembly view's properties. */
function assemblyInfo(doc: DocState, tab: string): AssemblyInfo | null {
  if (doc.tabs[tab]?.kind.type !== "assembly") return null;
  const c = collectionsOf(doc, tab) ?? {};
  const steps = Object.values((c.explode_steps ?? {}) as Record<string, { id?: string; order?: string; instances?: string[] }>)
    .filter((st): st is { id: string; order?: string; instances?: string[] } => !!st.id)
    .sort((a, b) => ((a.order ?? "") < (b.order ?? "") ? -1 : (a.order ?? "") > (b.order ?? "") ? 1 : a.id < b.id ? -1 : 1));
  const inst = (c.instances ?? {}) as Record<string, AsmInstanceLite>;
  return {
    steps: steps.map((st) => ({ id: st.id, label: (st.instances ?? []).map((i) => inst[i]?.name ?? i).join(", ") || "no parts" })),
    states: Object.values((c.display_states ?? {}) as Record<string, { id?: string; name?: string }>).filter((d): d is { id: string; name?: string } => !!d.id).map((d) => ({ id: d.id, name: d.name ?? d.id })),
  };
}

function ToolChip({ tool, picks, onDone, onClear, onFinish }: { tool: Tool; picks: number; onDone: () => void; onClear: () => void; onFinish?: () => void }) {
  const t = TOOLS.find((x) => x.tool === tool);
  if (!t) return null;
  const G = TOOL_ICONS[t.tool];
  return (
    <div className="dt-tool-chip" role="group" aria-label={`${t.label} tool`}>
      <G size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-tool-chip-glyph" />
      <span className="dt-tool-chip-label">{t.label}</span>
      {picks > 0 && (
        <Button size="sm" variant="ghost" icon={RotateCcw} onClick={onClear}>
          {phrase("Clear picks")}
        </Button>
      )}
      {onFinish && (
        <Button size="sm" variant="secondary" icon={Check} onClick={onFinish} shortcut="Enter">
          {phrase("Finish line")}
        </Button>
      )}
      <Button size="sm" variant="secondary" icon={Check} onClick={onDone} shortcut="Escape">
        {phrase("Done")}
      </Button>
    </div>
  );
}

/** The kernel's SVG at 100 % of its box: it carries a viewBox, so it scales without a re-render. */
function fluidSvg(svg: string) {
  return svg.replace(/<svg\b[^>]*>/, (tag) => tag.replace(/\swidth="[^"]*"/, ' width="100%"').replace(/\sheight="[^"]*"/, ' height="100%"'));
}
