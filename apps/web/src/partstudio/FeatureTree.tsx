/**
 * The feature list (plan W2, §4.6 item 7; PS-8, PS-20, PS-21, PS-22, RS-18,
 * AX-7): an ARIA tree with one Tab stop and roving focus. Origin and planes
 * (Origin, Top, Front, Right) starts expanded; features follow in rebuild
 * order with the rollback bar under the last one that rebuilds.
 *
 * Keys on a row: ↑/↓ move, Home/End jump, ←/→ fold Origin and planes, Shift+↑/↓
 * extend the selection, Space selects, Enter edits (a plane: sketch on it),
 * F2 renames, Delete deletes (with Undo), Alt+Shift+↑/↓ reorders and Shift+F10
 * or the Menu key opens the context menu. Rows can be dragged to reorder.
 * The bar is dragged, or focused and moved with ↑/↓ (Alt+↑/↓ from anywhere).
 *
 * Two views of the same list (docs/design/IA.md section 3), one toggle apart:
 * - Progress (stages.ts): the features under stage headers (Base, Additions,
 *   Cuts, Stiffening, Finishing…), each row with its step number, what it
 *   builds on and what builds on it, and runs of like steps gathered into one
 *   row. The rebuild order is unchanged; a stage is a way of looking at it.
 * - Build order: the rebuild list itself, with folders (ai-core
 *   featureFolders.ts, folderLayout.ts): a folder sits where its first member
 *   is; drop features on a folder to file them.
 * Stages, gathered runs and folders all open with ←/→ or a click on the
 * chevron, and a click on one selects its features. Every action on a feature
 * is the same in both views; dragging to reorder is for Build order, where a
 * row's place is its place in the rebuild (Alt+Shift+↑/↓ works in both).
 *
 * A failing feature says why and what would fix it; one that fails only
 * because another does says which, and the cause says what it holds up.
 *
 * Keeps the e2e contract: `ul.tree`, the "Origin" and plane rows, `.feat` on
 * feature rows and the "Rollback bar" separator (plan §4.3).
 */
import { Ban, ChevronRight, CircleAlert, CircleDashed, Eye, EyeOff, Folder as FolderIcon, FolderOpen, GripHorizontal, MoreHorizontal, Sparkles, TriangleAlert, Variable } from "lucide-react";
import { type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactElement, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FeatureFolder } from "@graphicad/ai-core";
import { colorName, rgbHex } from "@graphicad/ai-core/src/colorName";
import { askAssistant } from "../ai/ask";
import type { Feature } from "../doc/types";
import { useLabelPref } from "../shell/labelPrefs";
import { Badge, Button, ContextMenu, detectPlatform, effectiveShortcut, IconButton, InlineEdit, Kbd, Menu, registry, runCommand, Tooltip, type MenuItem } from "../ui";
import { lastInputWasKeyboard } from "../ui/components/inputModality";
import { DefaultGeometry, featureKindIcon, Part, ReferencePlane, ReferencePoint } from "../ui/icons/cad/core";
import { featureClass, featureClassInfo, featureClassName, featureFacts } from "../ui/icons/featureClass";
import { featureDef } from "./catalog";
import { why } from "./disabled";
import type { FeatureStatus } from "./regen";
import { SLOW_FEATURE_MS, slowFeatureTime } from "./regenTiming";
import { plainError } from "./suggestions";
import { Suppress } from "./icons";
import { barSpot, folderLayout, type Indexed } from "./folderLayout";
import { TreeTipTimer } from "./treeTip";
import { phrase, t as tr, tn } from "../i18n";
import { defaultsOf, featureTypeWord, nameSaysType, operationOf } from "./featureType";
import { bundleLabel, bundleRowKey, fixOf, nameList, relationsOf, stageBarSpot, stageKey, stageLayout, stagesOf, troubleOf, type StageGroup, type StageId, type StageItem } from "./stages";

export type SketchState = "under" | "full" | "over";

export interface FeatureTreeProps {
  features: Feature[];
  /** A feature's own colour (featureColors.ts): a swatch on its row. */
  featureColor?: (id: string) => readonly [number, number, number] | undefined;
  status: Record<string, FeatureStatus>;
  /** The configuration the model shows (R7-C): a feature it suppresses reads "Suppressed in <configuration>". */
  configuration?: string | null;
  /** Index of the last feature that rebuilds: features.length - 1 when nothing is rolled back, -1 above them all. */
  rollbackIndex: number;
  onRollback: (index: number) => void;
  /** Why the bar cannot move now (a dialog or sketch is open), or undefined. */
  rollbackLocked?: string;
  /** The feature open in a dialog or the sketcher. */
  editingId: string | null;
  /** Selected refs: "feature:<id>" and "plane:<x>". */
  selected: ReadonlySet<string>;
  readOnly: boolean;
  /** Whether a sketch is shown in the view; undefined for other features. */
  sketchShown: (f: Feature) => boolean | undefined;
  onToggleSketch: (f: Feature) => void;
  sketchState: (f: Feature) => SketchState | null;
  planesShown: boolean;
  onTogglePlanes: () => void;
  /** Whether Top, Front or Right is drawn: the eye on each plane row. */
  planeShown: (plane: string) => boolean;
  onTogglePlane: (plane: string) => void;
  /** A click (or Space) on a row: `extend` is Shift, `toggle` is Ctrl/Cmd. */
  onSelect: (ref: string, mods: { extend: boolean; toggle: boolean }) => void;
  /** Shift+click and Shift+arrows select the range between the anchor and this feature. */
  onSelectRange: (refs: string[]) => void;
  onHover: (ref: string | null) => void;
  onPlaneDoubleClick: (plane: string) => void;
  onEdit: (f: Feature) => void;
  onRename: (f: Feature, name: string) => void;
  onDelete: (ids: string[]) => void;
  onMove: (f: Feature, dir: -1 | 1) => void;
  onReorder: (id: string, toIndex: number) => void;
  /** The context menu for these refs (the right-clicked row, or the selection it belongs to). */
  menuFor: (refs: string[]) => MenuItem[];
  menuForBar: () => MenuItem[];
  /** The row being renamed in place (F2, the context menu or the Rename command), or null. */
  renaming: string | null;
  onRenamingChange: (id: string | null) => void;
  /** Feature folders by id, and feature id → its folder. */
  folders?: Record<string, FeatureFolder>;
  folderOf?: ReadonlyMap<string, string>;
  /** Features dropped on a folder row. */
  onFile?: (ids: string[], folder: string) => void;
  /** The eye on a folder: shows or hides every sketch (and plane) in it. */
  onShowFeatures?: (fs: Feature[], shown: boolean) => void;
  menuForFolder?: (id: string) => MenuItem[];
  /** The folder being renamed in place, or null. */
  renamingFolder?: string | null;
  onRenamingFolderChange?: (id: string | null) => void;
  onRenameFolder?: (id: string, name: string) => void;
  /** Where closed folders are remembered (per viewer). */
  persistKey?: string;
  /** "progress": under stage headers (stages.ts). "order", the default: the rebuild list, with folders. */
  view?: "progress" | "order";
  /** Ids of the parts the last rebuild made (a part's id is the feature that started it): they settle which features are a Base. */
  bodyIds?: ReadonlySet<string>;
  /** The part a feature started, named on its row. */
  partOf?: (featureId: string) => string | undefined;
  /** A rebuild is running: what the rows say is the last result's. */
  busy?: boolean;
  /** Bring this feature's row into view and focus it (Go to feature); `n` changes with every request. */
  reveal?: { id: string; n: number; with?: readonly string[] } | null;
  /** The variables a feature's values use: marked on its row. */
  variablesOf?: (f: Feature) => readonly string[];
  /** The panel shows its own first step under an empty list: leave the one-line hint out. */
  quietEmpty?: boolean;
}

const NO_FOLDERS: Record<string, FeatureFolder> = {};
const NO_FILING: ReadonlyMap<string, string> = new Map();
const FEATURE_DRAG = "application/x-graphicad-feature";

function readClosed(key: string | undefined): Set<string> {
  if (!key) return new Set();
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

const PLANES = [
  ["plane:top", "Top"],
  ["plane:front", "Front"],
  ["plane:right", "Right"],
] as const;

const GEOMETRY = "group:default";
const ORIGIN = "origin";

/** Opens a row's context menu from the keyboard, where a right-click would. */
function openMenuAt(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new globalThis.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + Math.min(48, r.width / 2), clientY: r.bottom - 4, button: 2, buttons: 2 }));
}

const isMenuKey = (e: KeyboardEvent) => e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");

const TIP_ID = "ps-tree-tip";
/** Kinds that carry others (stages.ts): a row of one says who uses it, a row built on one says where from. */
const SUPPORT_KINDS = new Set(["sketch", "sketch3d", "helix", "composite_curve", "plane", "canvas"]);

export function FeatureTree(p: FeatureTreeProps) {
  const { features } = p;
  const last = features.length - 1;
  const list = useRef<HTMLUListElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const [drag, setDragState] = useState<{ pointer: number; index: number } | null>(null);
  // Pointer events can arrive before React re-renders; the ref is the current drag.
  const dragRef = useRef(drag);
  const setDrag = (d: typeof drag) => {
    dragRef.current = d;
    setDragState(d);
  };
  const [open, setOpen] = useState(true);
  const [focusKey, setFocusKey] = useState<string>(GEOMETRY);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; index: number; after: boolean } | null>(null);
  const folders = p.folders ?? NO_FOLDERS;
  const folderOf = p.folderOf ?? NO_FILING;
  const items = folderLayout(features, folders, folderOf);
  const [closed, setClosed] = useState<Set<string>>(() => readClosed(p.persistKey));
  useEffect(() => setClosed(readClosed(p.persistKey)), [p.persistKey]);
  const setFolderOpen = (id: string, on: boolean) => {
    setClosed((prev) => {
      const next = new Set(prev);
      if (on) next.delete(id);
      else next.add(id);
      try {
        if (p.persistKey) localStorage.setItem(p.persistKey, JSON.stringify([...next]));
      } catch {
        // Storage can be off (private windows); folders then open each visit.
      }
      return next;
    });
  };
  const isOpen = (id: string) => !closed.has(id);

  // ------------------------------------------------ progress view (stages.ts)
  const progress = p.view === "progress";
  const rel = useMemo(() => relationsOf(features), [features]);
  const stageMap = useMemo(() => stagesOf(features, { relations: rel, bodyIds: p.bodyIds }), [features, rel, p.bodyIds]);
  const groups = useMemo(() => (progress ? stageLayout(features, stageMap) : []), [progress, features, stageMap]);
  const trouble = useMemo(() => troubleOf(features, (id) => p.status[id]?.status === "error", rel), [features, p.status, rel]);
  const byId = useMemo(() => new Map(features.map((f) => [f.id, f])), [features]);
  const nameOf = (id: string) => byId.get(id)?.name ?? "a feature";
  const typeOf = (f: Feature) => featureTypeWord(f, featureDef(f.kind));
  const failing = (f: Feature) => p.status[f.id]?.status === "error";
  // A gathered run is closed when the document opens and stays open while it is being made: a row a person just
  // added must not vanish into a group because it was the third of its kind.
  const known = useRef<Set<string> | null>(null);
  if (!known.current && features.length) known.current = new Set(features.map((f) => f.id));
  const [bundleChoice, setBundleChoice] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  useEffect(() => {
    known.current = null;
    setBundleChoice(new Map());
  }, [p.persistKey]);
  const bundleOpen = (it: Extract<StageItem, { type: "bundle" }>) =>
    bundleChoice.get(it.id) ?? it.members.some((m) => !known.current?.has(m.f.id) || failing(m.f) || p.editingId === m.f.id);
  const bundles = groups.flatMap((g) => g.items.filter((it): it is Extract<StageItem, { type: "bundle" }> => it.type === "bundle"));
  const bundleOf = (key: string) => bundles.find((b) => bundleRowKey(b.id) === key);
  const stageIsOpen = (id: StageId) => isOpen(stageKey(id));
  const [folderDrop, setFolderDrop] = useState<string | null>(null);
  const [showTypes] = useLabelPref("tree");
  // The hover card: which row, and whether keyboard focus opened it.
  const [tipKey, setTipKey] = useState<string | null>(null);
  const [hoveredFeatId, setHoveredFeatId] = useState<string | null>(null);
  const tipTimer = useRef<TreeTipTimer | null>(null);
  tipTimer.current ??= new TreeTipTimer((k) => setTipKey(k));
  useEffect(() => () => tipTimer.current?.dismiss(), []);
  const refocus = useRef(false);
  const at = drag ? drag.index : p.rollbackIndex;
  /**
   * Double-click or Enter on a row. A Plane feature that rebuilt starts a sketch on it, as Top, Front and Right
   * do: planes are made to be sketched on (book survey 3d-b-12: six exercises double-clicked one and got its
   * dialog). Editing it stays one right-click away; a failing or suppressed plane opens to be fixed.
   */
  const openRow = (f: Feature) => {
    if (sketchesOnOpen(f, p.status[f.id]?.status !== "error") && features.indexOf(f) <= p.rollbackIndex) p.onPlaneDoubleClick(`feature:${f.id}`);
    else p.onEdit(f);
  };
  const rolledBack = at < last;

  // The bar's element is re-created when it moves; keyboard users keep their place on it.
  useLayoutEffect(() => {
    if (refocus.current) {
      refocus.current = false;
      handle.current?.focus();
    }
  });

  // ------------------------------------------------ rollback bar
  const moveTo = (index: number) => {
    const i = Math.max(-1, Math.min(last, index));
    if (i !== p.rollbackIndex) p.onRollback(i);
  };
  /** The feature row the bar should follow for a pointer at `y`: the last one whose middle is above it. */
  const indexAt = (y: number) => {
    let index = -1;
    // Rows in drawing order: with folders the rebuild index is not monotonic, so this is the row just above the pointer.
    for (const row of list.current?.querySelectorAll<HTMLElement>("[data-fi]") ?? []) {
      const r = row.getBoundingClientRect();
      if (y > r.top + r.height / 2) index = Number(row.dataset.fi);
    }
    return index;
  };
  const startDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !features.length || p.rollbackLocked) return;
    e.preventDefault();
    handle.current?.focus({ preventScroll: true });
    // The list holds the capture: the bar itself moves between rows while dragging.
    list.current?.setPointerCapture(e.pointerId);
    setDrag({ pointer: e.pointerId, index: p.rollbackIndex });
  };
  const onDragMove = (e: PointerEvent<HTMLUListElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointer) return;
    const index = indexAt(e.clientY);
    if (index !== d.index) {
      refocus.current = true;
      setDrag({ ...d, index });
    }
  };
  const endDrag = (e: PointerEvent<HTMLUListElement>, commit: boolean) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointer) return;
    setDrag(null);
    refocus.current = true;
    if (commit) moveTo(d.index);
  };
  const onBarKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isMenuKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      openMenuAt(e.currentTarget);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.shiftKey || p.rollbackLocked) return;
    const next = e.key === "ArrowUp" ? at - 1 : e.key === "ArrowDown" ? at + 1 : e.key === "Home" ? -1 : e.key === "End" ? last : null;
    if (next == null) return;
    // Handled here, so the Component's Alt+↑/↓ commands do not move it a second step.
    e.preventDefault();
    e.stopPropagation();
    refocus.current = true;
    moveTo(next);
  };

  const bar = (level: number) => (
    // A tree holds only treeitems and groups (ARIA), so the bar's row is a treeitem that names where
    // the bar is; the separator inside it stays the control (Tab, Alt+↑/↓).
    <li key="rollback-bar" role="treeitem" aria-level={level} aria-label={`Rollback bar, ${!rolledBack ? "after the last feature" : at < 0 ? "before the first feature" : `after ${features[at].name}`}`} className={`ps-rollback rollback-bar${rolledBack ? " is-rolled-back" : ""}${drag ? " is-dragging" : ""}`}>
      <ContextMenu items={p.menuForBar}>
        <div
          ref={handle}
          className="ps-rollback-handle"
          role="separator"
          aria-orientation="horizontal"
          aria-label={phrase("Rollback bar")}
          aria-valuemin={0}
          aria-valuemax={features.length}
          aria-valuenow={at + 1}
          aria-valuetext={!rolledBack ? "After the last feature" : at < 0 ? "Before the first feature" : `After ${features[at].name}`}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          aria-disabled={p.rollbackLocked ? true : undefined}
          tabIndex={0}
          title={p.rollbackLocked ?? "Drag to roll the model back to an earlier feature (Alt+↑, Alt+↓)"}
          onPointerDown={startDrag}
          onKeyDown={onBarKey}
        >
          <span className="ps-rollback-line" aria-hidden="true" />
          <GripHorizontal className="ps-rollback-grip" size={16} aria-hidden="true" />
          {rolledBack && <span className="ps-rollback-label">{phrase("Rolled back")}</span>}
          <span className="ps-rollback-line" aria-hidden="true" />
        </div>
      </ContextMenu>
      {rolledBack && !drag && (
        <Button size="sm" variant="ghost" className="ps-rollback-end" {...why(p.rollbackLocked)} onClick={() => moveTo(last)}>
          {phrase("Roll to end")}
        </Button>
      )}
    </li>
  );

  // ------------------------------------------------ rows and keys
  const featureKey = (f: Feature) => `feature:${f.id}`;
  /** Rows a keyboard user walks through, top to bottom. */
  const folderKey = (id: string) => `folder:${id}`;
  const keys = [
    GEOMETRY,
    ...(open ? [ORIGIN, ...PLANES.map(([r]) => r)] : []),
    ...(progress
      ? groups.flatMap((g) => [
          stageKey(g.id),
          ...(stageIsOpen(g.id) ? g.items.flatMap((it) => (it.type === "feature" ? [featureKey(it.f)] : [bundleRowKey(it.id), ...(bundleOpen(it) ? it.members.map((m) => featureKey(m.f)) : [])])) : []),
        ])
      : items.flatMap((it) => (it.type === "feature" ? [featureKey(it.f)] : [folderKey(it.id), ...(isOpen(it.id) ? it.members.map((m) => featureKey(m.f)) : [])]))),
  ];
  const membersOf = (id: string): Indexed[] => {
    const it = items.find((x) => x.type === "folder" && x.id === id);
    return it?.type === "folder" ? it.members : [];
  };
  // A folder, a stage and a gathered run are all rows that hold features: one set of rules for keys and clicks.
  const isGroup = (key: string) => key.startsWith("folder:") || key.startsWith("stage:") || key.startsWith("bundle:");
  const groupMembers = (key: string): Indexed[] =>
    key.startsWith("folder:") ? membersOf(key.slice(7)) : key.startsWith("stage:") ? groups.find((g) => stageKey(g.id) === key)?.members ?? [] : bundleOf(key)?.members ?? [];
  const groupOpen = (key: string) => (key.startsWith("folder:") ? isOpen(key.slice(7)) : key.startsWith("stage:") ? isOpen(key) : !!bundleOf(key) && bundleOpen(bundleOf(key)!));
  const setGroupOpen = (key: string, on: boolean) => {
    if (key.startsWith("folder:")) setFolderOpen(key.slice(7), on);
    else if (key.startsWith("stage:")) setFolderOpen(key, on);
    else setBundleChoice((m) => new Map(m).set(key.slice(7), on));
  };
  /** The row a feature's row sits under, as shown now. */
  const parentKey = (f: Feature): string | null => {
    if (!progress) return folderOf.has(f.id) && folders[folderOf.get(f.id)!] ? folderKey(folderOf.get(f.id)!) : null;
    const b = bundles.find((x) => x.members.some((m) => m.f.id === f.id));
    if (b && bundleOpen(b)) return bundleRowKey(b.id);
    const g = groups.find((x) => x.members.some((m) => m.f.id === f.id));
    return g ? stageKey(g.id) : null;
  };
  /** What a row is called, for type-ahead. */
  const rowName = (key: string): string =>
    key.startsWith("feature:") ? byId.get(key.slice(8))?.name ?? ""
    : key.startsWith("stage:") ? groups.find((g) => stageKey(g.id) === key)?.info.label ?? ""
    : key.startsWith("bundle:") ? (bundleOf(key) ? bundleLabel(bundleOf(key)!.members, typeOf) : "")
    : key.startsWith("folder:") ? folders[key.slice(7)]?.name ?? ""
    : key === GEOMETRY ? "Origin and planes" : key === ORIGIN ? "Origin" : PLANES.find(([r]) => r === key)?.[1] ?? "";
  const typed = useRef({ text: "", at: 0 });
  const focusRow = (key: string) => {
    setFocusKey(key);
    // Focus at once when the row is there, so fast keys never act on a stale row while frames are slow;
    // a row that only appears with this render (a group just opened) gets it on the next frame.
    const find = () => list.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
    const el = find();
    if (el) el.focus();
    else requestAnimationFrame(() => find()?.focus());
  };
  const rangeTo = (key: string) => {
    const from = keys.indexOf(anchor ?? key);
    const to = keys.indexOf(key);
    if (from < 0 || to < 0) return [key];
    return keys.slice(Math.min(from, to), Math.max(from, to) + 1).filter((k) => k.startsWith("feature:"));
  };
  const select = (key: string, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    if (key === GEOMETRY || key === ORIGIN) return;
    if (isGroup(key)) {
      // A folder, a stage or a gathered run selects its features: the canvas shows them and the list's commands act on them.
      const refs = groupMembers(key).map((m) => featureKey(m.f));
      const keep = e.ctrlKey || e.metaKey || e.shiftKey ? [...p.selected].filter((r) => r.startsWith("feature:")) : [];
      p.onSelectRange([...new Set([...keep, ...refs])]);
      return;
    }
    if (e.shiftKey && key.startsWith("feature:") && anchor?.startsWith("feature:")) {
      p.onSelectRange(rangeTo(key));
      return;
    }
    setAnchor(key);
    p.onSelect(key, { extend: e.shiftKey, toggle: e.ctrlKey || e.metaKey });
  };
  /** The refs a context menu on `key` acts on: the whole selection when the row is in it. */
  const menuRefs = (key: string) => (p.selected.has(key) ? [...p.selected].filter((r) => r.startsWith("feature:") || r === key) : [key]);

  const onRowKey = (e: KeyboardEvent<HTMLElement>, key: string, f?: Feature) => {
    if (e.target !== e.currentTarget) return;
    const i = keys.indexOf(key);
    const go = (k: string | undefined) => {
      if (!k) return;
      e.preventDefault();
      focusRow(k);
      if (e.shiftKey && k.startsWith("feature:")) p.onSelectRange(rangeTo(k));
    };
    if (isMenuKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (!p.selected.has(key) && key !== GEOMETRY && key !== ORIGIN) select(key, { shiftKey: false, ctrlKey: false, metaKey: false });
      openMenuAt(e.currentTarget);
      return;
    }
    if (e.altKey && e.shiftKey && f && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      e.stopPropagation();
      p.onMove(f, e.key === "ArrowUp" ? -1 : 1);
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    // Type-ahead: a letter or digit jumps to the next row whose name starts with what was typed. A key that runs a
    // command (F fits the view, 1 to 5 set the selection filter) keeps doing that, unless a word is already under way.
    if (e.key.length === 1 && e.key !== " ") {
      const now = Date.now();
      const going = now - typed.current.at < 700 && typed.current.text.length > 0;
      if (!going && registry.match(e.nativeEvent, detectPlatform(), false)) return;
      const text = (going ? typed.current.text : "") + e.key.toLowerCase();
      typed.current = { text, at: now };
      // The row in focus stays while it still matches a longer word; a first letter moves on to the next match.
      const from = going ? i : i + 1;
      const hit = [...keys.slice(from), ...keys.slice(0, from)].find((k) => rowName(k).toLowerCase().startsWith(text));
      e.preventDefault();
      e.stopPropagation();
      if (hit) focusRow(hit);
      return;
    }
    switch (e.key) {
      case "ArrowDown": return go(keys[i + 1]);
      case "ArrowUp": return go(keys[i - 1]);
      case "Home": return go(keys[0]);
      case "End": return go(keys.at(-1));
      case "ArrowRight":
        if (key === GEOMETRY) {
          e.preventDefault();
          if (!open) setOpen(true);
          else focusRow(ORIGIN);
        } else if (isGroup(key)) {
          e.preventDefault();
          if (!groupOpen(key)) setGroupOpen(key, true);
          else if (keys[i + 1] && !keys[i + 1].startsWith("stage:")) focusRow(keys[i + 1]);
        }
        return;
      case "ArrowLeft":
        if (key === GEOMETRY && open) {
          e.preventDefault();
          setOpen(false);
        } else if (isGroup(key) && groupOpen(key) && groupMembers(key).length) {
          e.preventDefault();
          setGroupOpen(key, false);
        } else if (key === ORIGIN || key.startsWith("plane:")) go(GEOMETRY);
        else if (f && parentKey(f)) go(parentKey(f)!);
        else if (key.startsWith("bundle:")) go(stageKey(groups.find((g) => g.items.some((it) => it.type === "bundle" && bundleRowKey(it.id) === key))?.id ?? "base"));
        return;
      case " ":
        e.preventDefault();
        select(key, e);
        return;
      case "Enter":
        e.preventDefault();
        e.stopPropagation();
        if (f) openRow(f);
        else if (isGroup(key)) setGroupOpen(key, !groupOpen(key));
        else if (key.startsWith("plane:")) p.onPlaneDoubleClick(key);
        else if (key === GEOMETRY) setOpen(!open);
        return;
      case "F2":
        if (key.startsWith("folder:") && !p.readOnly) {
          e.preventDefault();
          e.stopPropagation();
          p.onRenamingFolderChange?.(key.slice(7));
        } else if (f && !p.readOnly) {
          e.preventDefault();
          e.stopPropagation();
          p.onRenamingChange(f.id);
        }
        return;
      case "Delete":
      case "Backspace":
        if (f && !p.readOnly) {
          e.preventDefault();
          e.stopPropagation();
          const ids = menuRefs(key).filter((r) => r.startsWith("feature:")).map((r) => r.slice(8));
          p.onDelete(ids.length ? ids : [f.id]);
          // Focus stays in the list, on the row that takes the deleted one's place.
          focusRow(keys[i + 1] ?? keys[i - 1] ?? GEOMETRY);
        }
        return;
    }
  };

  const groupSelected = (key: string) => {
    const m = groupMembers(key);
    return m.length > 0 && m.every((x) => p.selected.has(featureKey(x.f)));
  };
  const folderSelected = (id: string) => groupSelected(folderKey(id));

  /** True when the event happened on this row, not on a row nested in it (Origin and planes holds the planes). */
  const own = (e: { target: EventTarget; currentTarget: EventTarget }) => (e.target as Element).closest?.("[role=treeitem]") === e.currentTarget;

  /** Props every tree row shares: roving focus, keys, selection and the context menu. */
  const rowProps = (key: string, level: number, f?: Feature) => ({
    "data-key": key,
    role: "treeitem",
    "aria-level": level,
    "aria-selected": key === GEOMETRY || key === ORIGIN ? undefined : isGroup(key) ? groupSelected(key) : p.selected.has(key),
    tabIndex: focusKey === key ? 0 : -1,
    onFocus: (e: { target: EventTarget; currentTarget: EventTarget }) => {
      if (e.target !== e.currentTarget) return;
      setFocusKey(key);
      // Keyboard users get the same card hover gives, at once; a click's focus does not pop it.
      if (f && lastInputWasKeyboard()) tipTimer.current?.focus(key);
    },
    onBlur: (e: { target: EventTarget; currentTarget: EventTarget }) => {
      if (f && e.target === e.currentTarget) tipTimer.current?.blur(key);
    },
    onPointerDown: () => tipTimer.current?.dismiss(),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.key === "Escape" && tipTimer.current?.current) tipTimer.current.dismiss();
      onRowKey(e, key, f);
    },
    onClick: (e: MouseEvent<HTMLElement>) => {
      if (!own(e)) return;
      setFocusKey(key);
      if (key === GEOMETRY) setOpen(!open);
      else if (isGroup(key) && (e.target as Element).closest?.(".ps-chevron-hit")) setGroupOpen(key, !groupOpen(key));
      else select(key, e);
    },
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      if (!own(e)) return;
      setFocusKey(key);
      // CAD convention: a right-click on an unselected row selects it first; on a selected row it keeps the selection.
      if (isGroup(key)) {
        if (!groupSelected(key)) select(key, { shiftKey: false, ctrlKey: false, metaKey: false });
      } else if (!p.selected.has(key) && key !== GEOMETRY && key !== ORIGIN) select(key, { shiftKey: false, ctrlKey: false, metaKey: false });
    },
    onMouseEnter: () => {
      p.onHover(key.startsWith("feature:") || key.startsWith("plane:") ? key : null);
      if (f) {
        tipTimer.current?.enter(key);
        setHoveredFeatId(f.id);
      }
    },
    onMouseLeave: () => {
      p.onHover(null);
      if (f) {
        tipTimer.current?.leave(key);
        setHoveredFeatId((cur) => (cur === f.id ? null : cur));
      }
    },
  });

  // Go to feature (the palette's list, the verdict band): open whatever hides the row, then focus it.
  const revealN = p.reveal?.n;
  useEffect(() => {
    const f = p.reveal ? byId.get(p.reveal.id) : undefined;
    if (!f) return;
    // The others selected with it (a variable's users) must be visible too, not only the row that gets focus.
    for (const id of new Set([f.id, ...(p.reveal?.with ?? [])])) {
      if (progress) {
        const g = groups.find((x) => x.members.some((m) => m.f.id === id));
        if (g && !stageIsOpen(g.id)) setFolderOpen(stageKey(g.id), true);
        const b = bundles.find((x) => x.members.some((m) => m.f.id === id));
        if (b && !bundleOpen(b)) setBundleChoice((m) => new Map(m).set(b.id, true));
      } else {
        const folder = folderOf.get(id);
        if (folder && !isOpen(folder)) setFolderOpen(folder, true);
      }
    }
    const key = featureKey(f);
    // After the render that opens its group.
    requestAnimationFrame(() => {
      focusRow(key);
      list.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealN]);

  // ------------------------------------------------ drag to reorder
  const dragProps = (f: Feature, i: number) =>
    // Under stage headers a row's place is not its place in the rebuild, so a drop there would not mean what it shows.
    p.readOnly || p.renaming === f.id || progress
      ? {}
      : {
          draggable: true,
          onDragStart: (e: DragEvent<HTMLLIElement>) => {
            tipTimer.current?.dismiss();
            e.dataTransfer.setData(FEATURE_DRAG, f.id);
            e.dataTransfer.effectAllowed = "move";
          },
          onDragOver: (e: DragEvent<HTMLLIElement>) => {
            if (!e.dataTransfer.types.includes(FEATURE_DRAG)) return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            const after = e.clientY >= r.top + r.height / 2;
            const index = after ? i + 1 : i;
            if (drop?.index !== index || drop.id !== f.id) setDrop({ id: f.id, index, after });
          },
          onDragLeave: (e: DragEvent<HTMLLIElement>) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setDrop(null);
          },
          onDrop: (e: DragEvent<HTMLLIElement>) => {
            const id = e.dataTransfer.getData(FEATURE_DRAG);
            e.preventDefault();
            const index = drop?.index ?? i;
            setDrop(null);
            if (id) p.onReorder(id, index);
          },
          onDragEnd: () => setDrop(null),
        };

  const depFocusId = useMemo(() => {
    if (hoveredFeatId) return hoveredFeatId;
    if (p.selected.size === 1) {
      const only = [...p.selected][0];
      if (only?.startsWith("feature:")) return only.slice(8);
    }
    return null;
  }, [hoveredFeatId, p.selected]);
  const depUpstream = useMemo(() => new Set(depFocusId ? (rel.uses.get(depFocusId) ?? []) : []), [depFocusId, rel]);
  const depDownstream = useMemo(() => new Set(depFocusId ? (rel.usedBy.get(depFocusId) ?? []) : []), [depFocusId, rel]);

  /** `near`: the rows drawn directly above and below in the same group, for the line that joins a sketch to what it feeds. */
  const featureRow = (f: Feature, i: number, level: number, near: { prev?: Feature; next?: Feature } = {}): ReactElement => {
    const key = featureKey(f);
    const st = p.status[f.id];
    const def = featureDef(f.kind);
    // A mate shows its type's glyph (hinge, slider...), as in the Assembly tab.
    const op = operationOf(f);
    const Glyph = featureKindIcon(f.kind, op);
    const cls = featureClass(f.kind, op);
    const type = featureTypeWord(f, def);
    const typeShown = showTypes && !nameSaysType(f.name, type);
    const shown = p.sketchShown(f);
    const error = st?.status === "error";
    // Suppressed by the shown configuration's design table, not in the model itself (R7-C).
    const cfgOff = !f.suppressed && !!p.configuration && st?.message === "suppressed";
    const sk = f.kind === "sketch" ? p.sketchState(f) : null;
    const slow = error ? null : slowFeatureTime(st?.ms);
    const tint = p.featureColor?.(f.id);
    const dropCls = drop?.id === f.id ? (drop.after ? " drop-after" : " drop-before") : "";
    // Cause or consequence (stages.ts troubleOf): a feature held up by another names it instead of repeating the kernel's words.
    const t = error ? trouble.get(f.id) : undefined;
    const heldUp = t?.blockedBy.length ? nameList(t.blockedBy.map(nameOf)) : "";
    const holdsUp = t?.blocks.length ? nameList(t.blocks.map(nameOf)) : "";
    const reason = error ? (heldUp ? tr("tree.heldUpBy", { names: heldUp }) : [plainError(st?.message).short, fixOf(st?.message)].filter(Boolean).join(". ")) : "";
    // Not rebuilt: it has no result though others do, and nothing explains that (not suppressed, not rolled back).
    const stale = !st && !f.suppressed && i <= at && (!!p.busy || Object.keys(p.status).length > 0);
    // What it builds on and what builds on it, in words only where the rows themselves do not show it.
    const users = progress ? rel.usedBy.get(f.id) ?? [] : [];
    const sources = progress ? (rel.uses.get(f.id) ?? []).filter((id) => SUPPORT_KINDS.has(byId.get(id)?.kind ?? "")) : [];
    const fed = !!near.prev && sources.includes(near.prev.id);
    const feedsNext = !!near.next && users.includes(near.next.id);
    const supports = SUPPORT_KINDS.has(f.kind);
    const relation = !progress ? "" : supports && users.length && !(users.length === 1 && feedsNext) ? tr("tree.usedBy", { names: nameList(users.map(nameOf), 3) }) : !supports && sources.length && !fed ? tr("tree.from", { names: nameList(sources.map(nameOf), 3) }) : "";
    const part = progress ? p.partOf?.(f.id) : undefined;
    const vars = p.variablesOf?.(f) ?? [];
    const isUpstream = depUpstream.has(f.id);
    const isDownstream = depDownstream.has(f.id);
    const row = (
      <li
        key={f.id}
        data-fi={i}
        {...rowProps(key, level, f)}
        {...dragProps(f, i)}
        className={["ui-row", "ui-row--flat", "feat", "ps-feat", featureClassName(cls), (p.selected.has(key) || p.editingId === f.id) && "is-selected", (f.suppressed || cfgOff) && "suppressed", cfgOff && "is-config-off", error && "has-error", heldUp && "is-held-up", fed && "is-fed", stale && "is-stale", isUpstream && "is-dep-upstream", isDownstream && "is-dep-downstream", i > at && "rolled-back"].filter(Boolean).join(" ") + dropCls}
        onDoubleClick={() => p.renaming !== f.id && openRow(f)}
        // Everything the row shows in words is in its name, in the order it is shown (WCAG 2.5.3, label in name):
        // a voice user reads "4 Gusset line Sketch". What only a glyph shows follows.
        aria-label={[
          `${level > 1 ? `${i + 1} ` : ""}${f.name}`, typeShown && phrase(type), relation, error && reason, holdsUp && tr("tree.holdsUp", { names: holdsUp }), vars.length > 0 && tn("tree.usesVariables", vars.length, { names: vars.join(", ") }), slow && tr("tree.rebuildsIn", { time: slow }), part,
          tint && `${colorName(tint)} faces`, f.suppressed ? "suppressed" : cfgOff && `suppressed in ${p.configuration}`, error && !heldUp && "fails to rebuild", stale && "not rebuilt yet", sk === "under" && "under-defined",
        ].filter(Boolean).join(", ")}
        aria-describedby={tipKey === key ? TIP_ID : undefined}
        data-type={type}
      >
        {level > 1 && (
          <span className="ps-feat-step num" title={`Step ${i + 1} of the rebuild`} aria-hidden="true">
            {i + 1}
          </span>
        )}
        {level > 1 && " "}
        <Glyph className="ps-feat-icon fc-glyph" size={16} aria-hidden="true" />
        <span className="ps-feat-main">
          {p.renaming === f.id ? (
            <span className="ps-feat-rename" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <InlineEdit value={f.name} ariaLabel="Feature name" editing onEditingChange={(on) => !on && p.onRenamingChange(null)} onCommit={(name) => p.onRename(f, name)} />
            </span>
          ) : (
            <span className="ps-feat-line">
            <span className="ps-feat-name">
              {f.name}
              {tint && <span className="ps-swatch ps-feat-swatch" style={{ background: rgbHex(tint) }} title={`Its faces are ${colorName(tint)}`} aria-hidden="true" />}
              {cfgOff && (
                <Tooltip content={`Suppressed in ${p.configuration}`} description="The shown configuration switches this feature off; Default and the other configurations keep it. Change it in the design table.">
                  <span className="ps-feat-mark ps-feat-cfgoff" aria-hidden="true"><Suppress size={14} /></span>
                </Tooltip>
              )}
              {vars.length > 0 && (
                <Tooltip content={`Uses ${nameList([...vars], 4)}`} description="Its values follow these variables. Change them in Variables.">
                  <span className="ps-feat-mark ps-feat-vars" aria-hidden="true"><Variable size={14} /></span>
                </Tooltip>
              )}
              {sk === "under" && (
                <Tooltip content="Under-defined sketch" description="Some of it can still move. Add dimensions or constraints to fix it in place.">
                  <span className="ps-feat-mark" aria-hidden="true">(−)</span>
                </Tooltip>
              )}
            </span>
            {/* The card on hover and focus names the type in full; this is the at-a-glance word. */}
            {/* The space is for assistive technology and axe: without it the row's text reads "Bracket profileSketch". */}
            {typeShown && " "}
            {typeShown && <span className="ps-feat-type fc-label" aria-hidden="true">{phrase(type)}</span>}
            </span>
          )}
          {relation && " "}
          {relation && <span className="ps-feat-rel" aria-hidden="true">{relation}</span>}
          {error && " "}
          {error && (
            <span className="ps-feat-why">
              <span className="ps-feat-msg" id={`ps-err-${f.id}`} title={plainError(st?.message).full}>
                {reason}
              </span>
              <span className="ps-feat-foot">
                {holdsUp && <span className="ps-feat-blocks" aria-hidden="true">{phrase("holds up")} {holdsUp}</span>}
                <span className="ps-feat-slot">
                  <Button size="sm" variant="ghost" tabIndex={-1} className="ps-feat-fix" onClick={(e) => { e.stopPropagation(); p.onEdit(f); }}>
                    {phrase("Edit")}
                  </Button>
                  {!heldUp && (
                    <Tooltip content="Fix with AI" description="Ask the Assistant to diagnose and fix this failing feature">
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={Sparkles}
                        tabIndex={-1}
                        className="ps-feat-fix"
                        onClick={(e) => {
                          e.stopPropagation();
                          void runCommand("panel.assistant");
                          askAssistant({ prompt: `Diagnose and fix the failing feature "${f.name}" (${f.kind}): ${plainError(st?.message).full}`, send: true });
                        }}
                      >
                        {/* Repair, not "hold in place" as Fix means everywhere else. */}
                        {tr("tree.fixFailing")}
                      </Button>
                    </Tooltip>
                  )}
                </span>
              </span>
            </span>
          )}
        </span>
        {slow && (
          <Tooltip content={`Rebuilds in ${slow}`} description={`Shown for features that take ${SLOW_FEATURE_MS} ms or more. Suppress it or roll back above it to skip it while you work.`}>
            <span className="ps-feat-time num" aria-hidden="true">{slow}</span>
          </Tooltip>
        )}
        {part && " "}
        {part && (
          <span className="ps-feat-part" title={`Makes ${part}`} aria-hidden="true">
            <Part size={14} />
            <span className="ps-feat-part-name">{part}</span>
          </span>
        )}
        {stale && (
          <Tooltip content="Not rebuilt yet" description={p.busy ? "The rebuild has not reached it." : "The last rebuild has no result for it."}>
            <CircleDashed className="ps-feat-stale" size={16} role="img" aria-label={phrase("Not rebuilt yet")} />
          </Tooltip>
        )}
        {error && (heldUp
          ? <Ban className="ps-feat-error ps-feat-heldup" size={16} role="img" aria-label={phrase("Held up by another feature")} />
          : <CircleAlert className="ps-feat-error" size={16} role="img" aria-label={phrase("Fails to rebuild")} />)}
        {sk === "over" && <TriangleAlert className="ps-feat-warn" size={16} role="img" aria-label={phrase("Over-defined sketch")} />}
        {shown !== undefined && (
          <IconButton
            className={`ps-eye${shown ? " is-shown" : ""}`}
            size={24}
            tabIndex={-1}
            label={`${shown ? "Hide" : "Show"} ${f.name}`}
            icon={shown ? Eye : EyeOff}
            pressed={shown}
            onClick={(e) => {
              e.stopPropagation();
              p.onToggleSketch(f);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          />
        )}
        <span className="ps-feat-menu" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          <Menu align="end" label={`${f.name} actions`} items={() => p.menuFor(menuRefs(key))} trigger={<IconButton size={24} tabIndex={-1} label={`Actions for ${f.name}`} icon={MoreHorizontal} />} />
        </span>
      </li>
    );
    return <ContextMenu key={f.id} items={() => p.menuFor(menuRefs(key))}>{row}</ContextMenu>;
  };

  /** Features dragged from the list onto a folder: the dragged one, or the whole selection it is part of. */
  const folderDropProps = (id: string) =>
    p.readOnly || !p.onFile
      ? {}
      : {
          onDragOver: (e: DragEvent<HTMLElement>) => {
            if (!e.dataTransfer.types.includes(FEATURE_DRAG)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (folderDrop !== id) setFolderDrop(id);
          },
          onDragLeave: (e: DragEvent<HTMLElement>) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setFolderDrop(null);
          },
          onDrop: (e: DragEvent<HTMLElement>) => {
            const dragged = e.dataTransfer.getData(FEATURE_DRAG);
            e.preventDefault();
            setFolderDrop(null);
            setDrop(null);
            if (!dragged) return;
            const ids = p.selected.has(`feature:${dragged}`) ? [...p.selected].filter((r) => r.startsWith("feature:")).map((r) => r.slice(8)) : [dragged];
            p.onFile?.(ids, id);
          },
        };

  const spot = barSpot(items, at, last, isOpen);
  const folderRow = (id: string, folder: FeatureFolder, members: Indexed[]): ReactElement => {
    const key = folderKey(id);
    const isOn = isOpen(id) && members.length > 0;
    const fs = members.map((m) => m.f);
    const suppressedN = fs.filter((f) => f.suppressed || (!!p.configuration && p.status[f.id]?.message === "suppressed")).length;
    const allOff = fs.length > 0 && suppressedN === fs.length;
    const errors = fs.filter((f) => p.status[f.id]?.status === "error").length;
    const allBack = fs.length > 0 && members.every((m) => m.i > at);
    const withEye = fs.filter((f) => p.sketchShown(f) !== undefined);
    const anyShown = withEye.some((f) => p.sketchShown(f));
    const kindLabel = folder.kind ? phrase(featureDef(folder.kind)?.label ?? folder.kind) : null;
    const Icon = isOn ? FolderOpen : FolderIcon;
    const label = `Folder ${folder.name}, ${fs.length} ${fs.length === 1 ? "feature" : "features"}${allOff ? ", suppressed" : suppressedN ? `, ${suppressedN} suppressed` : ""}${errors ? `, ${errors} fail to rebuild` : ""}`;
    const groupId = `ps-folder-${id}`;
    const inner: ReactElement[] = [];
    if (isOn) {
      for (const m of members) {
        inner.push(featureRow(m.f, m.i, 2));
        if (spot.at === "in" && spot.folder === id && spot.after === featureKey(m.f)) inner.push(bar(2));
      }
    }
    return (
      <li key={key} role="none" className="ps-group ps-folder">
        <ContextMenu items={() => p.menuForFolder?.(id) ?? []}>
          <div
            {...rowProps(key, 1)}
            {...folderDropProps(id)}
            data-fi={!isOn && members.length ? members[members.length - 1].i : undefined}
            aria-expanded={members.length ? isOn : undefined}
            aria-label={label}
            aria-owns={isOn ? groupId : undefined}
            className={["ui-row", "ui-row--flat", "ps-group-row", "ps-folder-row", folderSelected(id) && "is-selected", allOff && "suppressed", allBack && "rolled-back", folderDrop === id && "is-drop-target"].filter(Boolean).join(" ")}
            onDoubleClick={() => p.renamingFolder !== id && members.length && setFolderOpen(id, !isOpen(id))}
          >
            <span className="ps-chevron-hit" aria-hidden="true">
              <ChevronRight className={`ps-chevron${isOn ? " is-open" : ""}${members.length ? "" : " is-empty"}`} size={16} />
            </span>
            <Icon className="ps-feat-icon" size={16} aria-hidden="true" />
            <span className="ps-feat-main">
              {p.renamingFolder === id ? (
                <span className="ps-feat-rename" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                  <InlineEdit value={folder.name} ariaLabel="Folder name" editing onEditingChange={(on) => !on && p.onRenamingFolderChange?.(null)} onCommit={(name) => p.onRenameFolder?.(id, name)} />
                </span>
              ) : (
                <span className="ps-feat-name" title={kindLabel ? tr("tree.collects", { name: kindLabel.toLowerCase() }) : tr("tree.dropHere")}>
                  {folder.name}
                  {suppressedN > 0 && !allOff && (
                    <Tooltip content={`${suppressedN} of ${fs.length} suppressed`}>
                      <span className="ps-feat-mark" aria-hidden="true"><Suppress size={14} /></span>
                    </Tooltip>
                  )}
                </span>
              )}
            </span>
            <Badge size="sm" tone="neutral">{fs.length}</Badge>
            {errors > 0 && <CircleAlert className="ps-feat-error" size={16} role="img" aria-label={`${errors} ${errors === 1 ? "feature fails" : "features fail"} to rebuild`} />}
            {withEye.length > 0 && p.onShowFeatures && (
              <IconButton
                className={`ps-eye${anyShown ? " is-shown" : ""}`}
                size={24}
                tabIndex={-1}
                label={`${anyShown ? "Hide" : "Show"} the sketches in ${folder.name}`}
                icon={anyShown ? Eye : EyeOff}
                pressed={anyShown}
                onClick={(e) => {
                  e.stopPropagation();
                  p.onShowFeatures?.(withEye, !anyShown);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              />
            )}
            <span className="ps-feat-menu" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              <Menu align="end" label={`${folder.name} actions`} items={() => p.menuForFolder?.(id) ?? []} trigger={<IconButton size={24} tabIndex={-1} label={`Actions for folder ${folder.name}`} icon={MoreHorizontal} />} />
            </span>
          </div>
        </ContextMenu>
        {isOn && (
          <ul role="group" id={groupId} className="ps-group-items ps-folder-items" aria-label={folder.name}>
            {inner}
          </ul>
        )}
      </li>
    );
  };

  // ------------------------------------------------ progress: stage headers, gathered runs
  const stageSpot = progress ? stageBarSpot(groups, at, last, stageIsOpen, (id) => { const b = bundles.find((x) => x.id === id); return !!b && bundleOpen(b); }) : null;
  const barAfter = (key: string) => stageSpot?.at === "after" && stageSpot.key === key;

  /** What a row that holds features says about them: how many, and the worst thing among them. */
  const summary = (members: readonly Indexed[]) => {
    const fs = members.map((m) => m.f);
    const causes = fs.filter((f) => failing(f) && !trouble.get(f.id)?.blockedBy.length).length;
    const held = fs.filter((f) => failing(f) && !!trouble.get(f.id)?.blockedBy.length).length;
    const off = fs.filter((f) => f.suppressed || (!!p.configuration && p.status[f.id]?.message === "suppressed")).length;
    const back = members.length > 0 && members.every((m) => m.i > at);
    const words = [causes && (causes === 1 ? "1 fails" : `${causes} fail`), held && `${held} held up`, off === fs.length && fs.length ? "suppressed" : off && `${off} suppressed`, back && "rolled back"].filter((w): w is string => !!w);
    return { causes, held, off, allOff: fs.length > 0 && off === fs.length, back, words };
  };
  /** How many of `summary().words` the state mark shows: its first, unless the only word is "rolled back". */
  const marked = (sum: ReturnType<typeof summary>) => (sum.causes || sum.held || sum.off ? 1 : 0);
  const stateMark = (sum: ReturnType<typeof summary>) =>
    sum.causes ? <span className="ps-stage-state is-bad"><CircleAlert size={14} aria-hidden="true" />{sum.causes === 1 ? "1 fails" : `${sum.causes} fail`}</span>
    : sum.held ? <span className="ps-stage-state is-held"><Ban size={14} aria-hidden="true" />{sum.held} held up</span>
    : sum.allOff ? <span className="ps-stage-state"><Suppress size={14} aria-hidden="true" />{phrase("suppressed")}</span>
    : sum.off ? <span className="ps-stage-state"><Suppress size={14} aria-hidden="true" />{sum.off} suppressed</span>
    : null;

  const bundleRow = (it: Extract<StageItem, { type: "bundle" }>, level: number): ReactElement => {
    const key = bundleRowKey(it.id);
    const isOn = bundleOpen(it);
    const sum = summary(it.members);
    const name = bundleLabel(it.members, typeOf);
    const groupId = `ps-bundle-${it.id}`;
    const cls = featureClass(it.members[0].f.kind, operationOf(it.members[0].f));
    const Glyph = featureKindIcon(it.members[0].f.kind, operationOf(it.members[0].f));
    const inner: ReactElement[] = [];
    if (isOn) {
      it.members.forEach((m, k) => {
        inner.push(featureRow(m.f, m.i, level + 1, { prev: it.members[k - 1]?.f, next: it.members[k + 1]?.f }));
        if (barAfter(featureKey(m.f))) inner.push(bar(level + 1));
      });
    }
    return (
      <li key={key} role="none" className="ps-group ps-bundle">
        <ContextMenu items={() => p.menuFor(it.members.map((m) => featureKey(m.f)))}>
          <div
            {...rowProps(key, level)}
            data-fi={!isOn ? it.members[it.members.length - 1].i : undefined}
            aria-expanded={isOn}
            aria-label={`${name}, ${it.members.length} features${sum.words.length ? `, ${sum.words.join(", ")}` : ""}`}
            aria-owns={isOn ? groupId : undefined}
            className={["ui-row", "ui-row--flat", "ps-group-row", "ps-bundle-row", featureClassName(cls), groupSelected(key) && "is-selected", sum.allOff && "suppressed", sum.back && "rolled-back"].filter(Boolean).join(" ")}
            onDoubleClick={() => setGroupOpen(key, !isOn)}
          >
            <span className="ps-chevron-hit" aria-hidden="true">
              <ChevronRight className={`ps-chevron${isOn ? " is-open" : ""}`} size={16} />
            </span>
            <Glyph className="ps-feat-icon fc-glyph" size={16} aria-hidden="true" />
            <span className="ps-feat-main">
              <span className="ps-feat-line">
                <span className="ps-feat-name">{name}</span>{" "}
                <span className="ps-bundle-count" aria-hidden="true">· {it.members.length} features</span>
              </span>
            </span>{" "}
            {stateMark(sum)}
          </div>
        </ContextMenu>
        {isOn && (
          <ul role="group" id={groupId} className="ps-group-items ps-bundle-items" aria-label={name}>
            {inner}
          </ul>
        )}
      </li>
    );
  };

  const stageRow = (g: StageGroup): ReactElement => {
    const key = stageKey(g.id);
    const isOn = stageIsOpen(g.id);
    const sum = summary(g.members);
    const n = g.members.length;
    const groupId = `ps-stage-${g.id}`;
    const inner: ReactElement[] = [];
    if (isOn) {
      g.items.forEach((it, k) => {
        const beside = (x: StageItem | undefined) => (x?.type === "feature" ? x.f : undefined);
        if (it.type === "feature") {
          inner.push(featureRow(it.f, it.i, 2, { prev: beside(g.items[k - 1]), next: beside(g.items[k + 1]) }));
          if (barAfter(featureKey(it.f))) inner.push(bar(2));
        } else {
          inner.push(bundleRow(it, 2));
          if (barAfter(bundleRowKey(it.id))) inner.push(bar(2));
        }
      });
    }
    return (
      <li key={key} role="none" className="ps-group ps-stage" data-stage={g.id}>
        <div
          {...rowProps(key, 1)}
          data-fi={!isOn ? g.members[n - 1].i : undefined}
          aria-expanded={isOn}
          // In the order the row shows it: the stage, its state in words, how many (WCAG 2.5.3, label in name).
          aria-label={[g.info.label, ...sum.words.slice(0, marked(sum)), `${n} ${n === 1 ? "feature" : "features"}`, ...sum.words.slice(marked(sum))].join(", ")}
          aria-owns={isOn ? groupId : undefined}
          title={g.info.hint}
          className={["ui-row", "ui-row--flat", "ps-group-row", "ps-stage-row", groupSelected(key) && "is-selected", sum.back && "rolled-back"].filter(Boolean).join(" ")}
          onDoubleClick={() => setGroupOpen(key, !isOn)}
        >
          <span className="ps-chevron-hit" aria-hidden="true">
            <ChevronRight className={`ps-chevron${isOn ? " is-open" : ""}`} size={16} />
          </span>
          <span className="ps-feat-main"><span className="ps-stage-name">{g.info.label}</span></span>{" "}
          {stateMark(sum)}{" "}
          <span className="ps-stage-count ui-num" aria-hidden="true">{n}</span>
        </div>
        {isOn && (
          <ul role="group" id={groupId} className="ps-group-items ps-stage-items" aria-label={g.info.label}>
            {inner}
          </ul>
        )}
      </li>
    );
  };

  const rows: ReactElement[] = [];
  if (progress) {
    if (stageSpot?.at === "top") rows.push(bar(1));
    for (const g of groups) {
      rows.push(stageRow(g));
      if (barAfter(stageKey(g.id))) rows.push(bar(1));
    }
    if (stageSpot?.at === "end" && features.length) rows.push(bar(1));
  } else {
    if (spot.at === "top") rows.push(bar(1));
    for (const it of items) {
      if (it.type === "feature") {
        rows.push(featureRow(it.f, it.i, 1));
        if (spot.at === "after" && spot.key === featureKey(it.f)) rows.push(bar(1));
      } else {
        rows.push(folderRow(it.id, it.folder, it.members));
        if (spot.at === "after" && spot.key === folderKey(it.id)) rows.push(bar(1));
      }
    }
    if (spot.at === "end" && features.length) rows.push(bar(1));
  }

  const plane = ([ref, english]: (typeof PLANES)[number]): ReactNode => {
    const shown = p.planeShown(ref);
    const label = phrase(english);
    return (
      <ContextMenu key={ref} items={() => p.menuFor([ref])}>
        <li
          {...rowProps(ref, 2)}
          className={`ui-row ui-row--flat ps-plane${p.selected.has(ref) ? " is-selected" : ""}${shown ? "" : " is-hidden"}`}
          onDoubleClick={() => p.onPlaneDoubleClick(ref)}
          title={phrase("Double-click to sketch on this plane")}
        >
          <ReferencePlane className="ps-feat-icon" size={16} aria-hidden="true" />
          <span className="ps-feat-main"><span className="ps-feat-name">{label}</span></span>
          <IconButton
            className={`ps-eye${shown ? " is-shown" : ""}`}
            size={24}
            tabIndex={-1}
            label={`${shown ? "Hide" : "Show"} ${label}`}
            icon={shown ? Eye : EyeOff}
            pressed={shown}
            onClick={(e) => {
              e.stopPropagation();
              p.onTogglePlane(ref);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          />
        </li>
      </ContextMenu>
    );
  };

  const tipFeature = tipKey?.startsWith("feature:") ? features.find((f) => featureKey(f) === tipKey) : undefined;
  const tip = tipFeature && !drag ? <FeatureTip f={tipFeature} status={p.status[tipFeature.id]} list={list.current} rowKey={tipKey!} /> : null;

  return (
    <>
    {tip}
    <ul
      ref={list}
      role="tree"
      aria-label={phrase("Features")}
      aria-multiselectable="true"
      className={`list tree ps-tree${progress ? " is-progress" : ""}${drag ? " is-dragging" : ""}`}
      data-view={progress ? "progress" : "order"}
      aria-busy={p.busy || undefined}
      onPointerMove={onDragMove}
      onPointerUp={(e) => endDrag(e, true)}
      onPointerCancel={(e) => endDrag(e, false)}
    >
      {/* The treeitem is the row and owns its group (aria-owns), so its name is the row's words
          alone, not the planes under it too (WCAG 2.5.3, label in name). */}
      <li role="none" className="ps-group">
        <div {...rowProps(GEOMETRY, 1)} aria-expanded={open} aria-label={phrase("Origin and planes")} aria-owns={open ? "ps-geometry-items" : undefined} className="ui-row ui-row--flat ps-group-row">
          <ChevronRight className={`ps-chevron${open ? " is-open" : ""}`} size={16} aria-hidden="true" />
          <DefaultGeometry className="ps-feat-icon" size={16} aria-hidden="true" />
          <span className="ps-feat-main"><span className="ps-feat-name">{phrase("Origin and planes")}</span></span>
          <IconButton
            className={`ps-eye${p.planesShown ? " is-shown" : ""}`}
            size={24}
            tabIndex={-1}
            label={p.planesShown ? "Hide origin planes" : "Show origin planes"}
            icon={p.planesShown ? Eye : EyeOff}
            pressed={p.planesShown}
            onClick={(e) => {
              e.stopPropagation();
              p.onTogglePlanes();
            }}
          />
        </div>
        {open && (
          <ul role="group" id="ps-geometry-items" className="ps-group-items">
            <li {...rowProps(ORIGIN, 2)} aria-selected={undefined} className="ui-row ui-row--flat ps-origin">
              <ReferencePoint className="ps-feat-icon" size={16} aria-hidden="true" />
              <span className="ps-feat-main"><span className="ps-feat-name">{phrase("Origin")}</span></span>
            </li>
            {PLANES.map(plane)}
          </ul>
        )}
      </li>
      {rows}
      {!features.length && !p.quietEmpty && (
        <li role="none" className="ps-tree-empty">
          {phrase("Double-click a plane, or press Sketch, to start.")}
        </li>
      )}
    </ul>
    </>
  );
}

/**
 * The tree's hover and focus card (treeTip.ts decides when): the name, the
 * class, the key parameters and the shortcut, beside the row and outside
 * the list so it never covers the row's own controls. Read by screen readers
 * through the row's aria-describedby.
 */
/** Whether opening the row sketches on it rather than editing it. */
const sketchesOnOpen = (f: Feature, rebuilt: boolean) => f.kind === "plane" && !f.suppressed && rebuilt;

function FeatureTip({ f, status, list, rowKey }: { f: Feature; status: FeatureStatus | undefined; list: HTMLElement | null; rowKey: string }) {
  const def = featureDef(f.kind);
  const tipKey = effectiveShortcut(`feature.${f.kind}`, def?.shortcut);
  const op = operationOf(f);
  const cls = featureClass(f.kind, op);
  const info = featureClassInfo(cls);
  const facts = featureFacts(f, { defaults: defaultsOf(def), instances: status?.data?.instances });
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const row = list?.querySelector<HTMLElement>(`[data-key="${CSS.escape(rowKey)}"]`);
    if (!row || !list) return setAt(null);
    const r = row.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    // Beside the list, level with the row; kept inside the window.
    setAt({ top: Math.max(8, Math.min(r.top, window.innerHeight - 120)), left: Math.min(l.right + 8, window.innerWidth - 288) });
  }, [list, rowKey]);
  if (!at) return null;
  const Glyph = featureKindIcon(f.kind, op);
  return createPortal(
    <div id={TIP_ID} role="tooltip" className={`ui-tooltip ps-tree-tip ${featureClassName(cls)}`} style={{ top: at.top, left: at.left }}>
      <span className="ui-tooltip-row">
        <Glyph className="fc-glyph" size={16} aria-hidden="true" />
        <span className="ui-tooltip-label ps-tree-tip-name">{f.name}</span>
        {tipKey && <Kbd shortcut={tipKey} className="ui-tooltip-kbd" />}
      </span>
      <span className="ps-tree-tip-class">
        <span className="fc-label">{featureTypeWord(f, def)}</span>
        <span aria-hidden="true"> · </span>
        <span>{info.label}</span>
      </span>
      {facts.length > 0 && <span className="ps-tree-tip-facts num">{facts.join(" · ")}</span>}
      <span className="ui-tooltip-desc">{sketchesOnOpen(f, status?.status !== "error") ? "Double-click to sketch on it. Right-click → Edit to change it." : "Double-click to edit."}</span>
    </div>,
    document.body,
  );
}
