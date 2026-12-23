/**
 * OpenSCAD tab: the objects and uploaded files on the left, the model in the
 * middle with the console drawer under it, and the code and Customizer on the
 * right, one at a time or both in Split mode. Both side panes are docks: the
 * left one folds to a rail below 1280 px (or while a document panel is open),
 * the right one can be resized and folded, and floats over the model below
 * 900 px, so the model keeps its room and no command is lost at tablet width
 * (Round 1 design finding). The console drawer resizes from its top edge.
 *
 * Objects are named after the module or colour that makes them, with a
 * swatch (DT-11), and hovering one in the view or the list pre-highlights it
 * in both (REN-7). Customizer values outlive a visit to another tab, and
 * Apply to code writes them into the source (D-24).
 *
 * Right-click works everywhere (UX-B): objects, files, the empty view, the
 * code ("Show geometry for this line" renders that statement alone,
 * highlighted over the faded model), console lines and each Customizer
 * parameter ("Reset to default", "Apply this value to the code").
 */
import { phrase } from "../../i18n";
import {
  ChevronDown, ChevronUp, CircleHelp, ClipboardCopy, ClipboardList, Copy, Eraser, Eye, EyeOff, FileBox, FileCheck2, FileCode2, Focus, Info, ListFilter, MessageSquareCode,
  RotateCcw, Rows2, Scan, SlidersHorizontal, SquareTerminal, TextSelect, Upload, X,
} from "lucide-react";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import type { CustomizerParam, Part } from "@graphicad/geometry";
import type { DocSession } from "../../doc/session";
import { ScadEditor, type ScadEditorHandle } from "../../editor/ScadEditor";
import { KernelClient } from "../../kernel/client";
import type { EvaluateResult } from "../../kernel/protocol";
import { openHelp } from "../../learn/help";
import { useBackCloses } from "../../shell/phone/back";
import { ConsolePanel, CustomizerPanel, paramLabel, timingText } from "../../panels/Panels";
import {
  Button, IconButton, openContextMenuAt, Panel, plural, ResizableDock, Segmented, StatusBar, StatusItem, StudioLayout, toast, Toolbar,
  useCommands, useDock, useMediaQuery, usePersistentState, usePhone, type Command, type MenuItem, type ResizableDockHandle, type ToolbarGroup,
} from "../../ui";
import { Part as PartGlyph, Sketch as SketchGlyph } from "../../ui/icons/cad/core";
import { StudioNavContext } from "../../ui/dock";
import { Viewport, type ViewBody, type ViewportHandle } from "../../viewport/Viewport";
import { useDfmMeshPanel } from "../../partstudio/dfm/useDfmMeshPanel";
import type { PickHit } from "../../viewport/types";
import type { NavPreset } from "../../viewport/navigation";
import { download, MIME, safeFileName, useExportCommands } from "../exports";
import { copyText, isMenuKey, menuPointFor, sectionedMenu } from "../menus";
import { zip3mf } from "../meshFiles";
import { offWhen } from "../offWhen";
import { useUndoToast } from "../undoToast";
import { consoleLines, consoleText, type ConsoleFilter, type ConsoleLine } from "./consoleLines";
import { applyOverrides, valueTexts, writeValueTexts } from "./customizerSource";
import { geometryLine, isolateLine } from "./lines";
import { browserColour, nameObjects, swatchCss } from "./objectNames";
import { clampSize, ResizeHandle } from "./ResizeHandle";
import { readTabState, readTabUploads, writeTabState, writeTabUploads } from "./tabState";
import { useAgentSurfacePanel } from "../../ai/AssistantPanel";
import { aiPreviewKey, peekAiPreview, setAiPreview, useActiveBranch, useAiPreview } from "../../ai/agent/previewStore";
import { scadSurface, type ScadSurfaceHost } from "../../ai/agent/scad/surface";
import { VoiceLauncher } from "../../ai/voice/VoiceLauncher";
import "./scad.css";

let sharedKernel: KernelClient | null = null;
const scadKernel = () => (sharedKernel ??= new KernelClient());
/** Which uploaded bytes the shared worker already holds, by name, and which tab/source/overrides it last built. */
const kernelFiles = new Map<string, Uint8Array>();
let lastWorkerEvalKey: string | null = null;
// The assistant renders its edits in a worker of its own: the tab's is latest-wins, so the two would cancel each other's renders.
let sharedAgentKernel: KernelClient | null = null;
/** The uploads the assistant's worker already has, by name (the bytes given, to notice a re-upload). */
const agentFiles = new Map<string, Uint8Array>();

async function agentEvaluate(source: string, overrides: Record<string, unknown>, uploads: ReadonlyMap<string, Uint8Array>): Promise<EvaluateResult> {
  const k = (sharedAgentKernel ??= new KernelClient());
  for (const [name, bytes] of uploads) {
    if (agentFiles.get(name) === bytes) continue;
    // addFile hands the buffer to the worker; the tab keeps its own copy.
    await k.addFile(name, bytes.slice());
    agentFiles.set(name, bytes);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await k.evaluate(source, overrides);
    } catch (e) {
      // Another tab's assistant rendered at the same moment; render again.
      if ((e as Error).message !== "superseded" || attempt >= 3) throw e;
    }
  }
}

async function blobBase64(b: Blob): Promise<string> {
  const bytes = new Uint8Array(await b.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export interface ScadTabProps {
  session: DocSession;
  tabId: string;
  theme: "dark" | "light";
  navPreset: NavPreset;
}

type PaneMode = "code" | "customizer" | "split";
const isPaneMode = (v: unknown): v is PaneMode => v === "code" || v === "customizer" || v === "split";
const PANE_LABEL: Record<PaneMode, string> = { code: "Code", customizer: "Customizer", split: "Split" };

const READ_ONLY = "You can view this file but not change it.";
const BODY_PICKS = new Set(["body"] as const);
/** The console's height when open, and the model's least height above it. */
const CONSOLE_DEFAULT = 200, CONSOLE_MIN = 96, MODEL_MIN = 160;
/** The code's share of the pane in Split mode, in percent. */
const SPLIT_DEFAULT = 55, SPLIT_MIN = 20, SPLIT_MAX = 80;
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const help = (): MenuItem => ({ label: "How this tool works", icon: CircleHelp, onSelect: () => openHelp("tool:openscad") });
/** What a file upload is used through: `import()` reads meshes, `surface()` height maps. */
const usageOf = (file: string) => (/\.dat$/i.test(file) ? `surface(file = "${file}");` : `import("${file}");`);

export function ScadStudio({ session, tabId, theme, navPreset }: ScadTabProps) {
  const [, force] = useState(0);
  useEffect(() => session.subscribe(() => force((n) => n + 1)), [session]);
  const tab = session.doc().tabs[tabId];
  const remoteSource = tab?.kind.type === "scad" ? tab.kind.source : "";
  const readOnly = session.role() === "viewer" || session.role() === "commenter";
  const kernel = useMemo(scadKernel, []);
  const viewport = useRef<ViewportHandle>(null);
  const editor = useRef<ScadEditorHandle>(null);
  const rightDock = useRef<ResizableDockHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const panesRef = useRef<HTMLDivElement>(null);
  const undoToast = useUndoToast();

  // Local editing buffer, pushed to the document after a short pause.
  const [source, setSource] = useState(remoteSource);
  const lastPushed = useRef(remoteSource);
  const latestSource = useRef(source);
  latestSource.current = source;
  const latestReadOnly = useRef(readOnly);
  latestReadOnly.current = readOnly;
  useEffect(() => {
    if (remoteSource !== lastPushed.current) {
      lastPushed.current = remoteSource;
      setSource(remoteSource);
    }
  }, [remoteSource]);
  useEffect(() => {
    if (source === lastPushed.current || readOnly) return;
    const t = setTimeout(() => {
      lastPushed.current = source;
      session.apply({ op: "set_scad_source", tab: tabId, source });
    }, 700);
    return () => clearTimeout(t);
  }, [source, session, tabId, readOnly]);
  // Flush any edit still inside the debounce window before switching tabs or unmounting.
  useEffect(() => {
    return () => {
      if (!latestReadOnly.current && latestSource.current !== lastPushed.current) {
        const next = latestSource.current;
        lastPushed.current = next;
        session.apply({ op: "set_scad_source", tab: tabId, source: next });
      }
    };
  }, [session, tabId]);
  /** Writes `next` to the document now, as one step (Apply to code and its Undo). */
  const pushSource = (next: string) => {
    lastPushed.current = next;
    setSource(next);
    session.apply({ op: "set_scad_source", tab: tabId, source: next });
  };

  // The Customizer's values and the hidden objects outlive a visit to another tab (D-24).
  const [overrides, setOverrides] = useState<Record<string, unknown>>(() => readTabState(session, tabId).overrides);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set(readTabState(session, tabId).hidden));
  useEffect(() => writeTabState(session, tabId, { overrides, hidden: [...hidden] }), [session, tabId, overrides, hidden]);

  const [result, setResult] = useState<EvaluateResult | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [parts, setParts] = useState<Part[]>([]);
  /** The code the shown parts were built from: their names come from it. */
  const [builtSource, setBuiltSource] = useState(source);
  const [busy, setBusy] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<string | null>(null);
  const [paneMode, setPaneMode] = usePersistentState<PaneMode>("scad.pane", "code", isPaneMode);
  const [split, setSplit] = usePersistentState<number>("scad.split", SPLIT_DEFAULT, isNumber);
  const [consoleOpen, setConsoleOpen] = usePersistentState<boolean>("scad.console", false, (v): v is boolean => typeof v === "boolean");
  useBackCloses(usePhone() && consoleOpen, () => setConsoleOpen(false));
  const [consoleHeight, setConsoleHeight] = usePersistentState<number>("scad.console.height", CONSOLE_DEFAULT, isNumber);
  const [consoleFilter, setConsoleFilter] = useState<ConsoleFilter>("all");
  const [consoleQuery, setConsoleQuery] = useState("");
  const [cleared, setCleared] = useState<EvaluateResult | null>(null);
  const uploadBytes = useRef<Map<string, Uint8Array>>(readTabUploads(session, tabId));
  const [files, setFiles] = useState<string[]>(() => [...uploadBytes.current.keys()]);
  const [rev, setRev] = useState(0);
  const [canvasHeight, setCanvasHeight] = useState(0);
  /** "Show geometry for this line": that statement alone, drawn over the faded model. */
  const [focusLine, setFocusLine] = useState<{ line: number; text: string; parts: Part[] } | null>(null);
  /**
   * The assistant's work in progress, drawn instead of the tab's render until the tab has rendered the same code.
   * It lives outside this component: a request carries on when its tab is left (previewStore.ts).
   */
  const activeBranch = useActiveBranch(session.doc().id);
  const aiKey = aiPreviewKey(session.doc().id, activeBranch, tabId);
  const aiPreview = useAiPreview<{ source: string; parts: Part[] }>(aiKey);

  const syncKernelFiles = async () => {
    for (const [name, bytes] of uploadBytes.current) {
      if (kernelFiles.get(name) === bytes) continue;
      await kernel.addFile(name, bytes.slice());
      kernelFiles.set(name, bytes);
    }
  };

  const upload = async (list: FileList | null) => {
    const names: string[] = [];
    for (const f of Array.from(list ?? [])) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      // Keep an immutable copy per tab; addFile transfers a slice to the worker.
      uploadBytes.current.set(f.name, bytes);
      await kernel.addFile(f.name, bytes.slice());
      kernelFiles.set(f.name, bytes);
      names.push(f.name);
    }
    if (!names.length) return;
    writeTabUploads(session, tabId, uploadBytes.current);
    setFiles((x) => [...new Set([...x, ...names])]);
    setRev((r) => r + 1);
    toast({
      title: names.length === 1 ? `Uploaded ${names[0]}` : `Uploaded ${plural(names.length, "file", "files")}`,
      description: `Use it with ${usageOf(names[0]).replace(/;$/, "")}. Uploads are kept for this session only, not saved with the document.`,
    });
  };

  useEffect(() => {
    let alive = true;
    setBusy(true);
    const built = source;
    const evalKey = JSON.stringify([tabId, built, overrides, rev]);
    void syncKernelFiles()
      .then(() => kernel.evaluate(built, overrides))
      .then((r) => {
        if (!alive) return;
        lastWorkerEvalKey = evalKey;
        setEvalError(null);
        setResult(r);
        if (r.ok) {
          setParts(r.parts);
          setBuiltSource(built);
        }
        // The assistant's preview of this very code has served its purpose.
        if (peekAiPreview<{ source: string }>(aiKey)?.value.source === built) setAiPreview(aiKey, null);
        setBusy(false);
        // A failed build opens the console, where the errors are.
        if (!r.ok || r.diagnostics.some((d) => d.severity === "error")) setConsoleOpen(true);
      })
      .catch((e: Error) => {
        if (e.message !== "superseded" && alive) {
          const msg = e.message || String(e);
          lastWorkerEvalKey = null;
          setEvalError(msg);
          setBusy(false);
          toast({ tone: "danger", title: "OpenSCAD rebuild failed", description: msg });
        }
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, overrides, kernel, rev]);

  // An edit ends "Show geometry for this line": the line may not mean the same any more.
  useEffect(() => setFocusLine(null), [source, overrides]);

  const resolveColour = useMemo(browserColour, []);
  const shownParts = aiPreview?.parts ?? parts;
  const shownSource = aiPreview?.source ?? builtSource;
  const objects = useMemo(() => {
    const names = nameObjects(shownParts, shownSource, resolveColour);
    return shownParts.map((p, i) => ({ id: `obj${i}`, ...names[i], part: p }));
  }, [shownParts, shownSource, resolveColour]);
  const objectIds = useMemo(() => new Set(objects.map((o) => o.id)), [objects]);
  const bodies: ViewBody[] = useMemo(() => {
    const model: ViewBody[] = objects.map(({ id, name, part: p }) => ({ id, name, positions: p.positions, indices: p.indices, color: p.color, ...(focusLine ? { role: "context" as const } : {}) }));
    if (!focusLine) return model;
    return model.concat(focusLine.parts.map((p, i) => ({ id: `line${i}`, name: `Line ${focusLine.line}`, positions: p.positions, indices: p.indices, color: p.color })));
  }, [objects, focusLine]);
  // R7-I: print checks (build volume, overhangs) on these meshes; the panel loads on first use.
  useDfmMeshPanel({ doc: session.doc(), tabId, bodies, viewport, theme });
  const highlights = useMemo(() => (focusLine ? [{ refs: focusLine.parts.map((_, i) => `body:line${i}`), style: "select" as const }] : []), [focusLine]);
  // A rebuild can drop the hovered object.
  const hovered = hover && objectIds.has(hover) && !hidden.has(hover) ? hover : null;

  // ---------------------------------------------------------------- the view keeps the model framed while the user has not moved it
  const userMoved = useRef(false);
  const hasBodies = useRef(false);
  hasBodies.current = bodies.length > 0;
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const moved = () => (userMoved.current = true);
    el.addEventListener("pointerdown", moved, true);
    el.addEventListener("wheel", moved, { capture: true, passive: true });
    let t = 0;
    let last = { w: el.clientWidth, h: el.clientHeight };
    setCanvasHeight(el.clientHeight);
    const ro = new ResizeObserver(() => {
      const now = { w: el.clientWidth, h: el.clientHeight };
      if (Math.abs(now.w - last.w) < 2 && Math.abs(now.h - last.h) < 2) return;
      last = now;
      setCanvasHeight(now.h);
      clearTimeout(t);
      // Nothing to frame yet: a fit now would also stop the view framing the model when it arrives.
      t = window.setTimeout(() => !userMoved.current && hasBodies.current && viewport.current?.fit(), 150);
    });
    ro.observe(el);
    return () => {
      clearTimeout(t);
      ro.disconnect();
      el.removeEventListener("pointerdown", moved, true);
      el.removeEventListener("wheel", moved, { capture: true });
    };
  }, []);
  const fit = () => {
    userMoved.current = false;
    viewport.current?.fit();
  };

  // ---------------------------------------------------------------- objects
  const showAll = () => setHidden(new Set());
  const hideAll = () => setHidden(new Set(objects.map((b) => b.id)));
  const isolate = (ids: Set<string>) => setHidden(new Set(objects.map((b) => b.id).filter((id) => !ids.has(id))));
  const toggleHidden = (id: string) =>
    setHidden((h) => {
      const n = new Set(h);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const hiddenCount = objects.filter((o) => hidden.has(o.id)).length;
  const showAllReason = !objects.length ? "The model has no objects yet" : hiddenCount ? null : "Every object is shown";
  const hideAllReason = !objects.length ? "The model has no objects yet" : hiddenCount < objects.length ? null : "Every object is hidden";
  const isolateReason = selected.size ? null : "Select an object first";

  // ---------------------------------------------------------------- panes
  const showPane = (m: PaneMode) => {
    setPaneMode(m);
    rightDock.current?.expand();
  };
  /** Shows a line of the code: in Split mode the code is already there. */
  const revealLine = (line: number) => {
    if (paneMode === "customizer") setPaneMode("code");
    rightDock.current?.expand();
    requestAnimationFrame(() => editor.current?.revealLine(line));
  };

  // ---------------------------------------------------------------- the assistant: reads, edits and renders the code; one undo step per request
  const latest = useRef({ source, overrides, objects, selected, readOnly, tabName: tab?.name ?? "OpenSCAD", revealLine });
  latest.current = { source, overrides, objects, selected, readOnly, tabName: tab?.name ?? "OpenSCAD", revealLine };
  const agentHost = useMemo<ScadSurfaceHost>(() => {
    const frames = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    return {
      tabId,
      tabName: () => latest.current.tabName,
      source: () => latest.current.source,
      readOnlyReason: () => (latest.current.readOnly ? "This document is view only." : null),
      evaluate: (src) => agentEvaluate(src, latest.current.overrides, uploadBytes.current),
      commit: (next, label) => {
        if (latest.current.readOnly) return false;
        lastPushed.current = next;
        setSource(next);
        latest.current.source = next;
        return session.apply({ op: "set_scad_source", tab: tabId, source: next }, { label });
      },
      showPreview: (p) => setAiPreview(aiKey, p ? { source: p.source, parts: p.result.parts } : null),
      nameParts: (ps, src) => nameObjects([...ps], src, resolveColour).map((n) => n.name),
      selection: () => latest.current.objects.filter((o) => latest.current.selected.has(o.id)).map((o) => o.name),
      overrides: () => latest.current.overrides,
      files: () => [...uploadBytes.current.keys()],
      viewImage: async () => {
        const v = viewport.current;
        if (!v) return null;
        // The preview the last edit set has to be drawn first, then framed.
        await frames();
        userMoved.current = false;
        v.fit();
        await frames();
        const blob = await v.captureThumbnail(800, 600);
        return { media_type: blob.type || "image/png", data: await blobBase64(blob) };
      },
      conversationKey: () => `${session.doc().id}:${tabId}`,
      docId: () => session.doc().id,
      doc: () => session.doc(),
      undo: () => session.undo(),
      revealLine: (line) => latest.current.revealLine(line),
      stats: () => {
        const l = latest.current;
        return { lines: l.source.trim() ? l.source.split("\n").length : 0, objects: l.objects.length, selected: l.objects.filter((o) => l.selected.has(o.id)).length };
      },
    };
  }, [session, tabId, resolveColour]);
  const lineCount = source.trim() ? source.split("\n").length : 0;
  const surface = useMemo(() => scadSurface(agentHost), [agentHost, lineCount, objects.length, selected.size, readOnly]);
  useAgentSurfacePanel(surface);

  // ---------------------------------------------------------------- show geometry for one line
  const showLine = async (line: number) => {
    const text = source.split("\n")[line - 1] ?? "";
    const modified = isolateLine(source, line);
    if (!modified) return;
    lastWorkerEvalKey = null;
    try {
      await syncKernelFiles();
      const r = await kernel.evaluate(modified, overrides);
      const geo = r.ok ? r.parts : [];
      if (!geo.length) {
        toast({ tone: "warning", title: `Line ${line} makes no geometry here`, description: "It may sit in a module that the model does not use, or in a branch that is off." });
      } else {
        setFocusLine({ line, text: text.trim(), parts: geo });
      }
    } catch (e) {
      if ((e as Error).message !== "superseded") toast({ tone: "danger", title: `Line ${line} could not be shown`, description: String((e as Error).message ?? e) });
    } finally {
      // The worker keeps the last model it built, which the exports use: build the whole model again.
      setRev((n) => n + 1);
    }
  };

  // ---------------------------------------------------------------- Customizer: apply to code (D-24)
  const changedCount = Object.keys(overrides).length;
  const applyReason = readOnly ? READ_ONLY : changedCount ? null : "Change a value first: the code already holds these";
  const resetReason = changedCount ? null : "Every value is at its default";
  const applyToCode = (only?: string) => {
    if (readOnly) return;
    const chosen = only ? { [only]: overrides[only] } : overrides;
    const r = applyOverrides(source, chosen);
    if (!r.applied.length) {
      toast({ tone: "warning", title: "Nothing was written", description: `${r.missing.map(paramLabel).join(", ")} ${r.missing.length === 1 ? "has" : "have"} no top-level assignment in the code to write to.` });
      return;
    }
    const before = valueTexts(source, r.applied);
    const kept = overrides;
    pushSource(r.source);
    setOverrides((o) => Object.fromEntries(Object.entries(o).filter(([k]) => !r.applied.includes(k))));
    const names = r.applied.map(paramLabel).join(", ");
    undoToast(
      r.applied.length === 1 ? `Wrote ${names} into the code` : `Wrote ${plural(r.applied.length, "value", "values")} into the code`,
      () => {
        // Puts back only those values, keeping any edit made since.
        pushSource(writeValueTexts(latest.current.source, before));
        setOverrides((o) => ({ ...o, ...Object.fromEntries(r.applied.map((k) => [k, kept[k]])) }));
      },
      r.applied.length === 1 ? undefined : names,
    );
  };
  const resetCustomizer = () => setOverrides({});

  // ---------------------------------------------------------------- console
  const allLines = useMemo(() => (result && cleared !== result ? consoleLines(result) : []), [result, cleared]);
  const clearConsole = () => setCleared(result);
  const clearReason = allLines.length ? null : "The console is empty";
  const consoleMax = Math.max(CONSOLE_MIN, canvasHeight - MODEL_MIN);
  const shownHeight = clampSize(consoleHeight, CONSOLE_MIN, consoleMax);

  // ---------------------------------------------------------------- export (C6)
  const baseName = safeFileName((tab?.name ?? "model").replace(/\.scad$/i, ""), "model");
  const meshReason = busy
    ? "The model is still rebuilding."
    : focusLine
      ? "Exit line focus mode (Show the whole model) before exporting."
      : evalError
        ? "Fix the rebuild failure before exporting."
        : !result
          ? "The model is still building."
          : !result.ok
            ? "Fix the errors in the code first: the export uses the model as it builds now."
            : !parts.some((p) => !p.is2d)
              ? "The model has no 3D objects to export."
              : null;
  const exportMesh = async (format: "stl" | "3mf") => {
    const evalKey = JSON.stringify([tabId, source, overrides, rev]);
    if (lastWorkerEvalKey !== evalKey) {
      await syncKernelFiles();
      const r = await kernel.evaluate(source, overrides);
      if (!r.ok) {
        toast({ tone: "danger", title: "Export failed", description: "Fix the errors in the code first." });
        return;
      }
      lastWorkerEvalKey = evalKey;
    }
    const { bytes } = await kernel.export(format);
    if (format === "stl") {
      download(new Blob([bytes as BlobPart], { type: MIME.stl }), `${baseName}.stl`);
    } else {
      // The worker writes the model XML; a 3MF file is that XML zipped with its package parts.
      download(new Blob([zip3mf(bytes) as BlobPart], { type: MIME.threeMf }), `${baseName}.3mf`);
    }
  };
  // Listed by the header Export menu (C6, D-17).
  useExportCommands([
    {
      id: "export.stl", label: "STL", keywords: ["mesh", "print"], disabledReason: meshReason,
      run: () => exportMesh("stl"),
    },
    {
      id: "export.3mf", label: "3MF", keywords: ["mesh", "print", "slicer"], disabledReason: meshReason,
      run: () => exportMesh("3mf"),
    },
    {
      id: "export.scad", label: "OpenSCAD source (.scad)", keywords: ["code", "source", "script"], disabledReason: null,
      run: () => download(new Blob([source], { type: MIME.scad }), `${baseName}.scad`),
    },
  ]);

  // ---------------------------------------------------------------- commands (C4, tab scope; UX-A, UX-D)
  const commands: Command[] = [
    { id: "scad.showAll", label: "Show all objects", group: "view", icon: Eye, description: "Shows every object of the model", enabled: () => !showAllReason, disabledReason: () => showAllReason, run: showAll },
    { id: "scad.hideAll", label: "Hide all objects", group: "view", icon: EyeOff, description: "Hides every object of the model", enabled: () => !hideAllReason, disabledReason: () => hideAllReason, run: hideAll },
    {
      id: "scad.isolate", label: "Isolate the selected objects", group: "view", icon: Focus, description: "Hides every object but the selected ones",
      enabled: () => selected.size > 0, disabledReason: () => isolateReason, run: () => isolate(selected),
    },
    {
      id: "scad.upload", label: "Upload a file for import()", group: "feature", icon: Upload, keywords: ["stl", "off", "dat", "surface", "import"],
      description: "Adds STL, OFF or .dat files that import() and surface() can read, for this session only", run: () => fileInput.current?.click(),
    },
    {
      id: "scad.showLine", label: "Show geometry for a line", group: "view", icon: TextSelect, description: "Draws what one statement of the code makes, over the faded model",
      params: { line: { type: "integer", description: "Line number in the code, from 1", minimum: 1 } },
      run: (args) => {
        const line = Number((args as { line?: unknown })?.line);
        if (Number.isInteger(line) && line > 0) void showLine(line);
      },
    },
    { id: "panel.code", label: "Show the code", group: "panel", icon: FileCode2, description: "Shows the code pane alone", run: () => showPane("code") },
    { id: "panel.customizer", label: "Show the Customizer", group: "panel", icon: SlidersHorizontal, description: "Shows the Customizer pane alone", run: () => showPane("customizer") },
    { id: "panel.split", label: "Show the code and the Customizer", group: "panel", icon: Rows2, keywords: ["split", "both"], description: "Shows the code above the Customizer, in one pane", run: () => showPane("split") },
    {
      id: "scad.console", label: consoleOpen ? "Hide the console" : "Show the console", group: "panel", icon: SquareTerminal, keywords: ["messages", "errors", "echo"],
      description: "Opens or closes the console drawer under the model", run: () => setConsoleOpen(!consoleOpen),
    },
    {
      id: "scad.clearConsole", label: "Clear the console", group: "panel", icon: Eraser, description: "Hides this build's messages until the next build",
      enabled: () => !clearReason, disabledReason: () => clearReason, run: clearConsole,
    },
    {
      id: "scad.applyCustomizer", label: "Apply the Customizer to the code", group: "edit", icon: FileCheck2, keywords: ["write", "save", "parameters"],
      description: "Writes the changed Customizer values into the code, where every user sees them",
      enabled: () => !applyReason, disabledReason: () => applyReason, run: () => applyToCode(),
    },
    {
      id: "scad.resetCustomizer", label: "Reset the Customizer", group: "edit", icon: RotateCcw, description: "Puts every Customizer value back to the one in the code",
      enabled: () => !resetReason, disabledReason: () => resetReason, run: resetCustomizer,
    },
    {
      id: "select.clear", label: focusLine ? "Show the whole model" : "Clear selection", group: "select", icon: X, shortcut: "Escape",
      description: focusLine ? "Ends the view of one line and shows the whole model" : "Deselects every object",
      enabled: () => !!focusLine || selected.size > 0, run: () => (focusLine ? setFocusLine(null) : setSelected(new Set())),
    },
    { id: "view.fit", label: "Fit view", group: "view", icon: Scan, shortcut: "F", description: "Frames the whole model", run: fit },
  ];
  useCommands("tab", commands, [selected.size, consoleOpen, changedCount, !!focusLine, source, objects.length, hiddenCount, allLines.length, readOnly, paneMode]);

  // ---------------------------------------------------------------- context menus (UX-B)
  const canvasMenu = (): MenuItem[] =>
    sectionedMenu(
      hiddenCount ? [{ label: "Show all objects", icon: Eye, onSelect: showAll }] : [],
      [
        { label: "Fit view", icon: Scan, shortcut: "F", onSelect: fit },
        { label: "Hide all objects", icon: EyeOff, onSelect: hideAll, ...offWhen(hideAllReason) },
        { label: "Upload a file for import()", icon: Upload, onSelect: () => fileInput.current?.click() },
        { label: "Show the code", icon: FileCode2, onSelect: () => showPane("code") },
        { label: "Show the Customizer", icon: SlidersHorizontal, onSelect: () => showPane("customizer") },
        { label: "Show both (Split)", icon: Rows2, onSelect: () => showPane("split") },
      ],
      [help()],
    );
  const objectMenu = (id: string): MenuItem[] => {
    const o = objects.find((b) => b.id === id);
    if (!o) return canvasMenu();
    if (!selected.has(id)) setSelected(new Set([id]));
    const isHidden = hidden.has(id);
    const suggested: MenuItem[] = isHidden ? [{ label: "Show", icon: Eye, onSelect: () => toggleHidden(id) }] : [{ label: "Isolate", icon: Focus, onSelect: () => isolate(new Set([id])) }];
    const own: MenuItem[] = [
      { label: "Show in the code", icon: FileCode2, onSelect: () => o.line && revealLine(o.line), ...offWhen(o.line ? null : "The code that makes it could not be told apart") },
      { label: "Zoom to", icon: Scan, onSelect: () => viewport.current?.zoomToSelection(), ...offWhen(isHidden ? "Show it first" : null) },
      { label: "Show all objects", icon: Eye, onSelect: showAll, ...offWhen(showAllReason) },
      { label: "Hide all objects", icon: EyeOff, onSelect: hideAll, ...offWhen(hideAllReason) },
    ];
    const generic: MenuItem[] = [
      { label: "Copy name", icon: Copy, onSelect: () => copyText(o.name) },
      { label: isHidden ? "Show" : "Hide", icon: isHidden ? Eye : EyeOff, onSelect: () => toggleHidden(id) },
      help(),
    ];
    return sectionedMenu(suggested, own, generic);
  };
  const onCanvasMenu = (hit: PickHit | null, at: { x: number; y: number }) => {
    const id = hit?.body && objectIds.has(hit.body) ? hit.body : null;
    openContextMenuAt(at.x, at.y, id ? objectMenu(id) : canvasMenu());
  };
  const editorMenu = (e: { line: number; text: string; selection: string; at: { x: number; y: number } }) => {
    const geometry = geometryLine(e.text);
    openContextMenuAt(e.at.x, e.at.y, sectionedMenu(
      [{ label: `Show geometry for line ${e.line}`, icon: TextSelect, onSelect: () => void showLine(e.line), ...offWhen(geometry ? null : "This line makes no geometry: it is not a module call, for, if or let") }],
      [
        { label: "Toggle comment", icon: MessageSquareCode, shortcut: "Mod+/", onSelect: () => editor.current?.toggleComment(), ...offWhen(readOnly ? READ_ONLY : null) },
        { label: "Copy", icon: ClipboardCopy, shortcut: "Mod+C", onSelect: () => copyText(e.selection), ...offWhen(e.selection ? null : "Select some code first") },
        { label: "Select all", icon: TextSelect, shortcut: "Mod+A", onSelect: () => editor.current?.selectAll() },
      ],
      [help()],
    ));
  };
  const revealVariable = (name: string) => {
    const k = source.split("\n").findIndex((l) => new RegExp(`^\\s*${name.replace(/[$]/g, "\\$")}\\s*=`).test(l));
    if (k >= 0) revealLine(k + 1);
    else showPane(paneMode === "customizer" ? "code" : paneMode);
  };
  const paramMenu = (p: CustomizerParam, at: { x: number; y: number }) => {
    const changed = p.name in overrides;
    const atDefault = `${paramLabel(p.name)} is at its default`;
    openContextMenuAt(at.x, at.y, sectionedMenu(
      [
        {
          label: "Reset to default", icon: RotateCcw, ...offWhen(changed ? null : atDefault),
          onSelect: () => setOverrides((o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== p.name))),
        },
        { label: "Apply this value to the code", icon: FileCheck2, onSelect: () => applyToCode(p.name), ...offWhen(readOnly ? READ_ONLY : changed ? null : atDefault) },
      ],
      [
        { label: "Copy value", icon: ClipboardCopy, onSelect: () => copyText(JSON.stringify(overrides[p.name] ?? p.default)) },
        { label: "Show in the code", icon: FileCode2, onSelect: () => revealVariable(p.name) },
      ],
      [{ label: "Copy name", icon: Copy, onSelect: () => copyText(p.name) }, help()],
    ));
  };
  const consoleMenu = (line: ConsoleLine | null, at: { x: number; y: number }) => {
    const filterItems: MenuItem[] = (["all", "error", "warning", "echo"] as const).map((f) => ({
      kind: "radio", group: "console-filter", value: f, label: { all: "All messages", error: "Errors", warning: "Warnings", echo: "Echo" }[f],
      checked: consoleFilter === f, onSelect: () => setConsoleFilter(f),
    }));
    const own: MenuItem[] = [
      { label: "Copy all messages", icon: ClipboardList, onSelect: () => copyText(allLines.map(consoleText).join("\n")), ...offWhen(allLines.length ? null : "The console is empty") },
      { label: "Clear the console", icon: Eraser, onSelect: clearConsole, ...offWhen(clearReason) },
      { kind: "submenu", label: "Show", icon: ListFilter, items: filterItems },
      { label: consoleOpen ? "Hide console" : "Show console", icon: consoleOpen ? ChevronDown : ChevronUp, onSelect: () => setConsoleOpen(!consoleOpen) },
    ];
    openContextMenuAt(at.x, at.y, sectionedMenu(
      line
        ? [
            ...(line.line ? [{ label: `Show line ${line.line} in the code`, icon: FileCode2, onSelect: () => revealLine(line.line!) }] : []),
            { label: "Copy message", icon: ClipboardCopy, onSelect: () => copyText(consoleText(line)) },
          ]
        : [],
      own,
      [help()],
    ));
  };
  const fileMenu = (f: string): MenuItem[] =>
    sectionedMenu(
      [{ label: `Copy ${usageOf(f).replace(/\(.*$/, "()")} line`, icon: ClipboardCopy, onSelect: () => copyFileUsage(f) }],
      [],
      [{ label: "Copy name", icon: Copy, onSelect: () => copyText(f) }, help()],
    );
  const copyFileUsage = (f: string) => {
    copyText(usageOf(f));
    toast({ title: "Copied to the clipboard", description: usageOf(f) });
  };

  // ---------------------------------------------------------------- toolbar
  const groups: ToolbarGroup[] = [
    {
      id: "objects",
      label: "Objects",
      items: [
        { id: "show-all", label: "Show all", icon: Eye, priority: 1, description: "Show every object", ...offWhen(showAllReason), onClick: showAll },
        { id: "hide-all", label: "Hide all", icon: EyeOff, priority: 1, description: "Hide every object", ...offWhen(hideAllReason), onClick: hideAll },
        { id: "isolate", label: "Isolate", icon: Focus, priority: 2, description: "Hide every object but the selected ones", ...offWhen(isolateReason), onClick: () => isolate(selected) },
      ],
    },
    {
      id: "customizer",
      label: "Customizer",
      items: [
        { id: "apply", label: "Apply to code", icon: FileCheck2, priority: 2, description: "Write the changed Customizer values into the code", ...offWhen(applyReason), onClick: () => applyToCode() },
        { id: "reset", label: "Reset values", icon: RotateCcw, priority: 3, description: "Put every Customizer value back to the one in the code", ...offWhen(resetReason), onClick: resetCustomizer },
      ],
    },
    {
      id: "files",
      label: "Files",
      items: [{ id: "upload", label: "Upload", icon: Upload, priority: 2, description: "STL, OFF or .dat files for import() and surface(), kept for this session only", onClick: () => fileInput.current?.click() }],
    },
    {
      id: "panes",
      label: "Panes",
      items: [
        { id: "code", label: "Code", icon: FileCode2, priority: 1, pressed: paneMode === "code", description: "Show the code pane alone", onClick: () => showPane("code") },
        { id: "customizer", label: "Customizer", icon: SlidersHorizontal, priority: 2, pressed: paneMode === "customizer", description: "Show the Customizer pane alone", onClick: () => showPane("customizer") },
        { id: "split", label: "Split", icon: Rows2, priority: 2, pressed: paneMode === "split", description: "Show the code above the Customizer", onClick: () => showPane("split") },
        { id: "console", label: "Console", icon: SquareTerminal, priority: 2, pressed: consoleOpen, description: "Show or hide the console drawer", onClick: () => setConsoleOpen(!consoleOpen) },
      ],
    },
  ];

  // ---------------------------------------------------------------- status and layout
  const errors = result?.diagnostics.filter((d) => d.severity === "error").length ?? 0;
  const statusText = busy ? "Rebuilding…" : evalError ? `Rebuild failed: ${evalError}` : !result ? "Building…" : errors ? `${plural(errors, "error", "errors")}: see the console` : "Up to date";
  const tone = busy ? "accent" : evalError || errors ? "danger" : "neutral";
  const one = selected.size === 1 ? objects.find((b) => selected.has(b.id)) : hovered ? objects.find((b) => b.id === hovered) : undefined;
  const size = one ? one.part.bbox.max.map((v, k) => v - one.part.bbox.min[k]) : null;

  const dockOpen = !!useDock().active;
  const roomy = useMediaQuery("(min-width: 900px)");
  const [leftFolded, setLeftFolded] = usePersistentState<boolean>("scad.left.folded", false, (v): v is boolean => typeof v === "boolean");
  // A document panel (history, comments) takes the room the objects had; they come back when it closes.
  // Not when the dock also holds the Document navigator: folding it would hide every way to another element.
  const holdsNav = useContext(StudioNavContext) != null;
  const [yieldToDock, setYieldToDock] = useState(dockOpen && !holdsNav);
  useEffect(() => setYieldToDock(dockOpen && !holdsNav), [dockOpen, holdsNav]);

  const customizer = (
    <CustomizerPanel params={result?.params ?? []} values={overrides} readOnly={readOnly} onParamMenu={paramMenu}
      onChange={(n, v) => setOverrides((o) => ({ ...o, [n]: v }))} onReset={resetCustomizer} onApply={() => applyToCode()} applyReason={readOnly ? READ_ONLY : null} />
  );
  const paneHead = (icon: typeof FileCode2, label: string) => {
    const Glyph = icon;
    return (
      <h2 className="dt-scad-pane-head">
        <Glyph size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
        <span>{label}</span>
      </h2>
    );
  };

  return (
    <StudioLayout
      className="scad-tab dt-scad"
      toolbar={<Toolbar aria-label={phrase("OpenSCAD tools")} persistKey="scad" groups={groups} />}
      left={
        <ResizableDock side="left" label="Objects and files" phoneLabel="Objects" persistKey="scad.left" collapsible defaultWidth={240} minWidth={200} className="left dt-scad-left"
          collapsed={leftFolded || yieldToDock}
          onCollapsedChange={(c) => {
            setLeftFolded(c);
            if (!c) setYieldToDock(false);
          }}>
          <Panel title={phrase("Objects")} count={objects.length} className="dt-scad-objects"
            actions={
              <>
                <IconButton size={24} icon={Eye} label="Show all objects" onClick={showAll} {...offWhen(showAllReason)} />
                <IconButton size={24} icon={EyeOff} label="Hide all objects" onClick={hideAll} {...offWhen(hideAllReason)} />
              </>
            }>
            <ul className="list dt-list" aria-label={phrase("Objects")} onMouseLeave={() => setHover(null)}>
              {objects.map((b) => {
                const isHidden = hidden.has(b.id);
                const isSel = selected.has(b.id);
                const Glyph = b.part.is2d ? SketchGlyph : PartGlyph;
                const swatch = swatchCss(b.part.color);
                return (
                  <li key={b.id} className={`list-row dt-row${isSel ? " is-selected" : ""}${hovered === b.id ? " is-hovered" : ""}${isHidden ? " is-hidden" : ""}`}
                    data-object={b.name}
                    onMouseEnter={() => setHover(b.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openContextMenuAt(e.clientX, e.clientY, objectMenu(b.id));
                    }}>
                    <IconButton className={`eye ${isHidden ? "off" : ""}`} size={24} icon={isHidden ? EyeOff : Eye} label={`${isHidden ? "Show" : "Hide"} ${b.name}`} onClick={() => toggleHidden(b.id)} />
                    <button type="button" className="dt-row-main" aria-current={isSel ? "true" : undefined} onClick={() => setSelected(new Set([b.id]))}
                      aria-label={b.line ? `${b.name}, made on line ${b.line}` : undefined}
                      onFocus={() => setHover(b.id)} onBlur={() => setHover(null)}
                      onDoubleClick={() => b.line && revealLine(b.line)}
                      onKeyDown={(e) => {
                        if (!isMenuKey(e)) return;
                        e.preventDefault();
                        const p = menuPointFor(e.currentTarget);
                        openContextMenuAt(p.x, p.y, objectMenu(b.id));
                      }}>
                      <span className={`dt-scad-swatch${swatch ? "" : " is-default"}`} style={swatch ? { background: swatch } : undefined} aria-hidden="true">
                        <Glyph size={12} strokeWidth={2} absoluteStrokeWidth />
                      </span>
                      <span className="ui-truncate">{b.name}</span>
                    </button>
                    <span className="dt-meta num">{b.part.is2d ? "2D" : `${(b.part.volume / 1000).toFixed(1)} cm³`}</span>
                  </li>
                );
              })}
            </ul>
            {!objects.length && <p className="dt-scad-note">{busy ? "Building the model…" : "The code makes no objects yet."}</p>}
          </Panel>
          <Panel title={phrase("Files")} count={files.length} grow className="dt-scad-files"
            actions={<Button size="sm" variant="ghost" icon={Upload} onClick={() => fileInput.current?.click()}>{phrase("Upload")}</Button>}>
            <input ref={fileInput} type="file" multiple accept=".stl,.off,.dat" hidden
              onChange={(e) => {
                void upload(e.target.files);
                e.target.value = "";
              }} />
            {files.length > 0 && (
              <ul className="list dt-list" aria-label={phrase("Uploaded files")}>
                {files.map((f) => (
                  <li key={f} className="list-row dt-row"
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openContextMenuAt(e.clientX, e.clientY, fileMenu(f));
                    }}>
                    <button type="button" className="dt-row-main" aria-label={`${f}: copy ${usageOf(f)}`} onClick={() => copyFileUsage(f)}
                      onKeyDown={(e) => {
                        if (!isMenuKey(e)) return;
                        e.preventDefault();
                        const p = menuPointFor(e.currentTarget);
                        openContextMenuAt(p.x, p.y, fileMenu(f));
                      }}>
                      <FileBox size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
                      <span className="ui-truncate">{f}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="dt-scad-note">{phrase("Upload STL, OFF or .dat files to use with")} <code>import()</code> and <code>surface()</code>.</p>
            <p className="dt-scad-session" role="note">
              <Info size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
              <span>{phrase("Uploads are kept for this session only. They are not saved with the document: upload them again after you reload or reopen it.")}</span>
            </p>
          </Panel>
        </ResizableDock>
      }
      canvas={
        <div ref={canvasRef} className="center dt-scad-canvas">
          <div className="dt-scad-view" data-hover={hovered ?? ""}>
            <Viewport
              ref={viewport}
              bodies={bodies}
              hidden={hidden}
              selected={selected}
              hover={hovered ? `body:${hovered}` : null}
              highlights={highlights}
              pickFilter={BODY_PICKS}
              onPick={(h) => setSelected(h?.body && objectIds.has(h.body) ? new Set([h.body]) : new Set())}
              onHover={(h) => setHover(h?.body && objectIds.has(h.body) ? h.body : null)}
              onContextMenu={onCanvasMenu}
              navPreset={navPreset}
              theme={theme}
              showViewControls
            />
            <VoiceLauncher drawing={false} />
            {focusLine && (
              <div className="dt-scad-focus" role="status">
                <TextSelect size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
                <span className="ui-truncate">{phrase("Line")} {focusLine.line}: <code>{focusLine.text}</code></span>
                <Button size="sm" variant="ghost" icon={X} onClick={() => setFocusLine(null)}>{phrase("Show the whole model")}</Button>
              </div>
            )}
          </div>
          <ConsolePanel lines={allLines} timings={result?.timings ?? null} busy={busy} open={consoleOpen} onToggle={() => setConsoleOpen(!consoleOpen)}
            onClear={clearConsole} cleared={!!result && cleared === result} onJump={revealLine} onLineMenu={consoleMenu}
            filter={consoleFilter} onFilter={setConsoleFilter} query={consoleQuery} onQuery={setConsoleQuery}
            height={shownHeight}
            resize={
              <ResizeHandle label="Console height" edge="top" value={shownHeight} min={CONSOLE_MIN} max={consoleMax} defaultValue={CONSOLE_DEFAULT} step={16}
                unitsPerPx={() => 1} valueText={`${Math.round(shownHeight)} px`} onChange={setConsoleHeight} className="dt-console-resize" />
            } />
        </div>
      }
      right={
        <ResizableDock ref={rightDock} side="right" label="Code and Customizer" phoneLabel="Code" phoneIcon={FileCode2} persistKey="scad.right" collapsible defaultWidth={380} minWidth={300} maxWidth={760}
          mode={roomy ? "push" : "overlay"} className="right dt-scad-right">
          <div className="dt-scad-panes-bar">
            <Segmented aria-label={phrase("Code and Customizer")} fullWidth size={28} value={paneMode} onValueChange={(v) => isPaneMode(v) && setPaneMode(v)}
              options={(["code", "customizer", "split"] as const).map((m) => ({ value: m, label: PANE_LABEL[m], icon: m === "code" ? FileCode2 : m === "customizer" ? SlidersHorizontal : Rows2 }))} />
          </div>
          <div ref={panesRef} className={`dt-scad-panes is-${paneMode}`}>
            <section className="right-body dt-scad-code" aria-label={phrase("Code")} style={paneMode === "split" ? { flexBasis: `${split}%` } : undefined}>
              {paneMode === "split" && paneHead(FileCode2, "Code")}
              <ScadEditor ref={editor} value={source} onChange={setSource} diagnostics={result?.diagnostics ?? []} readOnly={readOnly} onContextMenu={editorMenu} />
            </section>
            {paneMode === "split" && (
              <ResizeHandle label="Code and Customizer split" edge="bottom" value={split} min={SPLIT_MIN} max={SPLIT_MAX} defaultValue={SPLIT_DEFAULT} step={5}
                unitsPerPx={() => 100 / Math.max(1, panesRef.current?.clientHeight ?? 1)} valueText={`Code ${Math.round(split)} %`} onChange={setSplit} className="dt-scad-split-resize" />
            )}
            <section className="right-body dt-scad-customizer" aria-label={phrase("Customizer")}>
              {paneMode === "split" && paneHead(SlidersHorizontal, "Customizer")}
              <div className="dt-scad-customizer-scroll scroll">{customizer}</div>
            </section>
          </div>
        </ResizableDock>
      }
      status={
        <StatusBar
          aria-label={phrase("OpenSCAD status")}
          left={<StatusItem live tone={tone}>{phrase(statusText)}</StatusItem>}
          // check-ui-allow glyph-icon: the multiplication sign between dimensions, not an icon
          center={one && size ? <StatusItem title={`Overall size of ${one.name}`}>{one.name} · <span className="num">{size.map((v) => v.toFixed(1)).join(" × ")} mm</span></StatusItem> : null}
          right={result?.timings ? <StatusItem title={timingText(result.timings)}>{plural(objects.length, "object", "objects")}{hiddenCount ? ` · ${hiddenCount} hidden` : ""}</StatusItem> : null}
        />
      }
    />
  );
}
