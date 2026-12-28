/**
 * The orientation gyro's frame and the row under it (DESIGN-SYSTEM.md
 * section 3; plan §3.10). The 3D gimbal sphere itself is drawn in the canvas
 * (orientationGyro.ts); this is its azimuth bezel (a dial that turns under a
 * fixed index mark and is a handle for orbiting), its readout, Home, Fit,
 * Section and Grid on its corners, the Views menu and the projection chip:
 * everything a keyboard and a screen reader use.
 */
import { phrase, t as tr } from "../i18n";
import { Box, Focus, Grid3x3, Layers, Link2, Maximize, Pin, PinOff, Rotate3d, RotateCcw, RotateCw, Slice, SlidersHorizontal, Sparkles, Square, Wand2 } from "lucide-react";
import { type KeyboardEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ariaKeyshortcuts, Button, disabledOf, effectiveShortcut, IconButton, Menu, runCommand, Tooltip, useCommandList, useCommands, useKeymap, type Command, type MenuItem } from "../ui";
import type { ViewName } from "./navigation";
import { publishLooking } from "./looking";
import { orientationOf, parseOrientationInput } from "./orientation";
import { aimOfAxes, type AxisTriple } from "./orientationGyro";
import type { DisplayMode, MateVisibility, ProjectionMode, SketchVisibility, StageMode } from "./types";
import { BUILT_IN_CUSTOM_SCENES, STAGE_MODES, type CustomSceneSpec } from "./showcaseStage";
import { listSavedScenes } from "./customScene";
import { featureKindIcon } from "../ui/icons/cad/core/catalog";

const SketchGlyph = featureKindIcon("sketch");

const SKETCH_MODES: { id: SketchVisibility; label: string; description: string }[] = [
  { id: "auto", label: "Hide used sketches", description: "A sketch hides once a feature uses it. The usual way to model." },
  { id: "all", label: "Show all sketches", description: "Every sketch shows, including the ones under the solids they made." },
  { id: "none", label: "Hide all sketches", description: "No sketch shows, except ones you show with their own eye." },
];

const MATE_MODES: { id: MateVisibility; label: string }[] = [
  { id: "all", label: "Show all mates" },
  { id: "selected", label: "Show the selected mate only" },
  { id: "none", label: "Hide all mates" },
];
import { useOrbitInertia } from "./inertia";
import { useAmbientOcclusionItem, useViewModeCommands } from "./viewMenuItems";

const VIEWS: { name: ViewName; label: string; shortcut: string }[] = [
  { name: "front", label: "Front", shortcut: "Shift+Digit1" },
  { name: "back", label: "Back", shortcut: "Shift+Digit2" },
  { name: "left", label: "Left", shortcut: "Shift+Digit3" },
  { name: "right", label: "Right", shortcut: "Shift+Digit4" },
  { name: "top", label: "Top", shortcut: "Shift+Digit5" },
  { name: "bottom", label: "Bottom", shortcut: "Shift+Digit6" },
  { name: "iso", label: "Isometric", shortcut: "Shift+Digit7" },
];

const PROJECTIONS: { id: ProjectionMode; label: string; chip: string; description: string }[] = [
  { id: "auto", label: "Perspective + ortho faces", chip: "Auto", description: "Perspective while you orbit. The six face views, and Normal to, switch to orthographic." },
  { id: "perspective", label: "Perspective", chip: "Persp", description: "Always perspective, including the face views." },
  { id: "orthographic", label: "Orthographic", chip: "Ortho", description: "No perspective foreshortening. Parallel edges stay parallel." },
];

const DISPLAY: { id: DisplayMode; label: string; description: string }[] = [
  { id: "shaded-edges", label: "Shaded with edges", description: "Shaded faces and the model edges. The usual way to model." },
  { id: "shaded", label: "Shaded", description: "Shaded faces only, with no edges." },
  { id: "wireframe", label: "Wireframe", description: "Edges only. Hidden edges are dimmed." },
  { id: "hidden-line", label: "Hidden line", description: "A drawing-like view: edges on a flat background." },
  { id: "xray", label: "X-ray", description: "Faces turn transparent so you can see through the part." },
];

/** What the viewport tells the block's frame without a render: the camera's angles each time it moves, and the facet under the pointer. */
export interface OrientationSink {
  camera(theta: number, phi: number): void;
  hover(axes: AxisTriple | null): void;
}

const STEP = Math.PI / 12;
const isSectionToggle = (c: Command) => c.id === "view.section";

export interface ViewControlsProps {
  /**
   * A phone (docs/design/mobile-chat.md §4.5): no block, one 44 px View button
   * at the top right with everything the frame and the Views menu hold.
   * The commands are the same.
   */
  phone?: boolean;
  /** The viewport calls these as the camera moves and the pointer crosses the block. */
  sink: MutableRefObject<OrientationSink>;
  /** Orbit by a pointer delta, CSS px (the bezel's drag). */
  onOrbit: (dx: number, dy: number, phase: "start" | "move" | "end") => void;
  /** Turn by an angle, radians: theta round the vertical, phi from the top (the arrow keys). */
  onTurn: (dTheta: number, dPhi: number) => void;
  /** Go to the standard view the camera is nearest (Enter). */
  onSnap: () => void;
  /** A view is pinned as Home for this tab. */
  homePinned: boolean;
  onPinHome: () => void;
  onResetHome: () => void;
  /** A section cut is on. */
  section: boolean;
  insets?: { top: number; right: number; bottom: number; left: number };
  projection: ProjectionMode;
  displayMode: DisplayMode;
  stageMode: StageMode;
  customScene?: CustomSceneSpec | null;
  autoSceneBusy?: boolean;
  grid: boolean;
  /** When set, Views includes Origin planes. Checked means at least one of Top, Front and Right is shown. */
  originPlanes?: boolean;
  onOriginPlanes?: (on: boolean) => void;
  /** When set with onSketchVisibility: the Show sketches toggle, and Sketches in the Views menu. */
  sketchVisibility?: SketchVisibility;
  onSketchVisibility?: (v: SketchVisibility) => void;
  /** When set with onMateVisibility: the Show mates toggle, and Mates in the Views menu (assemblies). */
  mateVisibility?: MateVisibility;
  onMateVisibility?: (v: MateVisibility) => void;
  /** Top or bottom view: the roll arrows are shown. */
  showRoll: boolean;
  canNormalTo: boolean;
  onView: (v: ViewName) => void;
  onFit: () => void;
  onZoomSelection: () => void;
  onNormalTo: () => void;
  onHome: () => void;
  onProjection: (p: ProjectionMode) => void;
  onDisplayMode: (m: DisplayMode) => void;
  onStageMode: (m: StageMode) => void;
  onSelectCustomScene?: (spec: CustomSceneSpec) => void;
  onAutoScene?: () => void;
  onOpenSceneDialog?: () => void;
  onGrid: (on: boolean) => void;
  onRoll: (dir: 1 | -1) => void;
}

const viewId = (name: ViewName) => `view.${name === "iso" ? "isometric" : name}`;

export function ViewControls(p: ViewControlsProps) {
  // The menu and the projection tooltip show the user's own keys (Preferences, Keyboard shortcuts).
  useKeymap();
  const projectionKey = effectiveShortcut("view.projection", "O");
  const aoItem = useAmbientOcclusionItem();
  const [inertia, setInertia] = useOrbitInertia();
  useViewModeCommands(p);
  const proj = PROJECTIONS.find((x) => x.id === p.projection) ?? PROJECTIONS[0];
  const stage =
    p.stageMode === "custom" && p.customScene
      ? { id: "custom" as const, label: p.customScene.name, chip: p.customScene.name.slice(0, 14), description: p.customScene.description ?? "Custom showcase scene." }
      : (STAGE_MODES.find((x) => x.id === p.stageMode) ?? STAGE_MODES[0]);
  const savedScenes = listSavedScenes();
  // useCommands keeps the latest closures; the deps only refresh menus.
  useCommands("tab", [...viewCommands(p), inertiaCommand(inertia, setInertia)], [p.projection, p.displayMode, p.stageMode, p.grid, p.originPlanes, p.sketchVisibility, p.canNormalTo, inertia, p.homePinned]);
  // Only studios with a section view register the command; the frame shows the control where it would do something.
  const [sectionCommand] = useCommandList(isSectionToggle);

  // The camera writes the dial, the readout and the block's name straight to the DOM: nothing per frame goes through React.
  const root = useRef<HTMLDivElement>(null);
  /** The open sketch's canvas: after Fit or Views, typed values and their Enter go back to the sketch. */
  const sketchCanvas = () => root.current?.closest(".viewport-frame")?.querySelector<HTMLElement>(".sk-overlay") ?? null;
  const card = useRef<SVGGElement>(null);
  const mark = useRef<SVGGElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  const spoken = useRef<HTMLOutputElement>(null);
  const block = useRef<HTMLButtonElement>(null);
  // The last camera the viewport reported: it outlives the effect, so a block mounted later starts from it.
  const camera = useRef({ theta: 0, phi: 1, seen: false });
  const [editingAngle, setEditingAngle] = useState(false);
  const [angleDraft, setAngleDraft] = useState("");
  // Keep the readout populated when returning from typed angle input (the span remounts empty otherwise).
  useLayoutEffect(() => {
    if (!editingAngle && readout.current) {
      readout.current.textContent = orientationOf(camera.current.theta, camera.current.phi).readout;
    }
  }, [editingAngle]);
  useEffect(() => {
    // The caches say what this DOM shows. A window crossing PHONE_QUERY (p.phone) swaps the View button for a new
    // block that shows nothing yet, so they start empty with it.
    const now = { text: "", words: "", hover: null as AxisTriple | null };
    const paint = () => {
      const o = orientationOf(camera.current.theta, camera.current.phi);
      card.current?.setAttribute("transform", `rotate(${-o.azimuth})`);
      const aim = now.hover && aimOfAxes(now.hover);
      const to = aim ? orientationOf(aim.theta, aim.phi) : null;
      if (mark.current) {
        mark.current.style.display = to ? "" : "none";
        if (to) mark.current.setAttribute("transform", `rotate(${to.azimuth - o.azimuth})`);
      }
      const text = (to ?? o).readout;
      if (readout.current && text !== now.text) {
        now.text = text;
        readout.current.textContent = text;
      }
      readout.current?.classList.toggle("is-preview", !!to);
      if (o.words !== now.words) {
        now.words = o.words;
        root.current?.setAttribute("data-looking", o.words);
        if (spoken.current) spoken.current.textContent = `Looking at: ${o.words}`;
        publishLooking(o.words);
      }
      block.current?.setAttribute("aria-label", `Orientation: looking at ${o.words}, elevation ${o.elevation}°, azimuth ${o.azimuth}°. Arrow keys orbit, Enter snaps to the nearest standard view.`);
    };
    p.sink.current.camera = (theta, phi) => {
      const c = camera.current;
      c.theta = theta;
      c.phi = phi;
      c.seen = true;
      paint();
    };
    p.sink.current.hover = (axes) => {
      now.hover = axes;
      paint();
    };
    // The camera reports only when it moves: without this, a block mounted on a still camera would keep its
    // data-looking and live region empty, and the status strip would lose its words, until the next orbit.
    if (camera.current.seen) paint();
    return () => {
      p.sink.current.camera = () => {};
      p.sink.current.hover = () => {};
      publishLooking(null);
    };
  }, [p.sink, p.phone]);

  // The bezel is a handle: drag it to orbit, for anyone who would rather not aim at a small block.
  const drag = useRef<{ x: number; y: number } | null>(null);
  const bezelDown = (e: ReactPointerEvent<SVGCircleElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY };
    p.onOrbit(0, 0, "start");
  };
  const bezelMove = (e: ReactPointerEvent<SVGCircleElement>) => {
    const d = drag.current;
    if (!d) return;
    p.onOrbit(e.clientX - d.x, e.clientY - d.y, "move");
    d.x = e.clientX;
    d.y = e.clientY;
  };
  const bezelUp = (e: ReactPointerEvent<SVGCircleElement>) => {
    if (!drag.current) return;
    drag.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
    p.onOrbit(0, 0, "end");
  };
  const blockKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.shiftKey ? STEP * 3 : STEP;
    const turn: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (turn[e.key]) p.onTurn(...turn[e.key]);
    else if (e.key === "Enter" || e.key === " ") p.onSnap();
    else if (e.key === "Home") p.onHome();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const fit: MenuItem = { label: "Fit", icon: Maximize, shortcut: effectiveShortcut("view.fit", "F"), onSelect: p.onFit };
  const projection: MenuItem = {
    kind: "submenu",
    label: "Projection",
    icon: Box,
    items: PROJECTIONS.map((m) => ({
      kind: "radio" as const,
      label: m.label,
      group: "projection",
      value: m.id,
      checked: p.projection === m.id,
      onSelect: () => p.onProjection(m.id),
    })),
  };
  const display: MenuItem = {
    kind: "submenu",
    label: "Display",
    icon: Layers,
    items: DISPLAY.map((m) => ({
      kind: "radio" as const,
      label: m.label,
      group: "display",
      value: m.id,
      checked: p.displayMode === m.id,
      onSelect: () => p.onDisplayMode(m.id),
    })),
  };
  const stageMenuItems: MenuItem[] = [
    ...STAGE_MODES.map((m) => ({
      kind: "radio" as const,
      label: m.label,
      group: "stage",
      value: m.id,
      checked: p.stageMode === m.id,
      onSelect: () => p.onStageMode(m.id),
    })),
    { kind: "separator" as const },
    ...(p.onAutoScene
      ? [{
          kind: "item" as const,
          label: p.autoSceneBusy ? "Matching scene to model…" : "Auto-create best scene for model",
          icon: Wand2,
          ...disabledOf({ disabled: !!p.autoSceneBusy, disabledReason: "Creating scene…" }),
          onSelect: () => p.onAutoScene?.(),
        }]
      : []),
    ...(p.onSelectCustomScene
      ? [{
          kind: "submenu" as const,
          label: "Curated scenes",
          icon: Sparkles,
          items: BUILT_IN_CUSTOM_SCENES.map((s) => ({
            kind: "radio" as const,
            label: s.name,
            group: "custom-scene",
            value: s.id,
            checked: p.stageMode === "custom" && p.customScene?.id === s.id,
            onSelect: () => p.onSelectCustomScene?.(s),
          })),
        }]
      : []),
    ...(p.onSelectCustomScene && savedScenes.length > 0
      ? [{
          kind: "submenu" as const,
          label: "My saved scenes",
          items: savedScenes.map((s) => ({
            kind: "radio" as const,
            label: s.name,
            group: "saved-scene",
            value: s.id,
            checked: p.stageMode === "custom" && p.customScene?.id === s.id,
            onSelect: () => p.onSelectCustomScene?.(s),
          })),
        }]
      : []),
    ...(p.onOpenSceneDialog
      ? [{
          kind: "item" as const,
          label: "Create / customize scene…",
          icon: SlidersHorizontal,
          onSelect: () => p.onOpenSceneDialog?.(),
        }]
      : []),
  ];
  const stageMenu: MenuItem = {
    kind: "submenu",
    label: "Showcase stage",
    icon: Sparkles,
    items: stageMenuItems,
  };
  const grid: MenuItem = { kind: "checkbox", label: "Grid", checked: p.grid, onCheckedChange: p.onGrid };
  /** Orbit inertia, and what only some studios draw: origin planes, sketches, mates. */
  const drawn: MenuItem[] = [
    { kind: "checkbox" as const, label: "Orbit inertia", checked: inertia, onCheckedChange: setInertia },
    ...(p.onOriginPlanes
      ? [{ kind: "checkbox" as const, label: "Origin planes", checked: !!p.originPlanes, onCheckedChange: p.onOriginPlanes }]
      : []),
    ...(p.onSketchVisibility && p.sketchVisibility
      ? [{
          kind: "submenu" as const,
          label: "Sketches",
          icon: SketchGlyph,
          items: SKETCH_MODES.map((m) => ({
            kind: "radio" as const,
            label: m.label,
            group: "sketches",
            value: m.id,
            checked: p.sketchVisibility === m.id,
            onSelect: () => p.onSketchVisibility!(m.id),
          })),
        }]
      : []),
    ...(p.onMateVisibility && p.mateVisibility
      ? [{
          kind: "submenu" as const,
          label: "Mates",
          icon: Link2,
          items: MATE_MODES.map((m) => ({
            kind: "radio" as const,
            label: m.label,
            group: "mates",
            value: m.id,
            checked: p.mateVisibility === m.id,
            onSelect: () => p.onMateVisibility!(m.id),
          })),
        }]
      : []),
  ];
  const items = (): MenuItem[] => [
    ...VIEWS.map((v) => ({ label: v.label, icon: Box, shortcut: effectiveShortcut(viewId(v.name), v.shortcut), onSelect: () => p.onView(v.name) })),
    { kind: "separator" as const },
    { label: "Pin this view as Home", icon: Pin, onSelect: p.onPinHome },
    { label: "Reset Home to isometric", icon: PinOff, disabled: !p.homePinned, disabledReason: "Home is already the isometric view", onSelect: p.onResetHome },
    { kind: "separator" as const },
    fit,
    { label: "Zoom to selection", icon: Focus, shortcut: effectiveShortcut("view.zoomSelection", "Shift+Z"), onSelect: p.onZoomSelection },
    {
      label: "Normal to",
      icon: Square,
      shortcut: effectiveShortcut("view.normalTo", "N"),
      disabled: !p.canNormalTo,
      disabledReason: "Select a face or plane first",
      onSelect: p.onNormalTo,
    },
    { kind: "separator" as const },
    projection,
    display,
    stageMenu,
    { kind: "separator" as const },
    aoItem,
    grid,
    ...drawn,
  ];
  /**
   * A phone's View: what is used every minute, short enough to stand over the chat's bar, in groups with a name; the
   * rest one tap further. A row that can't do anything now is left out: a finger gets no tooltip to say why.
   */
  const phoneItems = (): MenuItem[] => {
    const turn = (name: ViewName, label?: string): MenuItem => ({ label: label ?? VIEWS.find((v) => v.name === name)!.label, onSelect: () => p.onView(name) });
    return [
      { label: "Fit", onSelect: p.onFit },
      { kind: "separator" },
      { kind: "label", label: "Look from" },
      turn("iso", "3D view"),
      turn("front"),
      turn("top"),
      turn("right"),
      { kind: "separator" },
      { kind: "label", label: "Show" },
      ...(sectionCommand ? [{ kind: "checkbox" as const, label: "Section view", checked: p.section, onCheckedChange: () => void runCommand("view.section") }] : []),
      grid,
      { kind: "separator" },
      {
        kind: "submenu",
        id: "more-views",
        label: "More",
        items: [
          { kind: "label", label: "Look from" },
          turn("back"),
          turn("left"),
          turn("bottom"),
          ...(p.showRoll ? [{ label: "Rotate view left", onSelect: () => p.onRoll(-1) }, { label: "Rotate view right", onSelect: () => p.onRoll(1) }] : []),
          ...(p.canNormalTo ? [{ label: "Look straight at the selection", onSelect: p.onNormalTo }] : []),
          { label: "Zoom to selection", onSelect: p.onZoomSelection },
          { kind: "separator" },
          { kind: "label", label: "Home" },
          { label: "Home view", onSelect: p.onHome },
          { label: "Pin this view as Home", onSelect: p.onPinHome },
          ...(p.homePinned ? [{ label: "Reset Home to isometric", onSelect: p.onResetHome }] : []),
          { kind: "separator" },
          { kind: "label", label: "Show" },
          { ...display, icon: undefined },
          { ...stageMenu, icon: undefined },
          { ...projection, icon: undefined },
          ...drawn.map((i) => ("icon" in i ? { ...i, icon: undefined } : i)),
          ...("disabled" in aoItem && aoItem.disabled ? [] : [aoItem]),
        ],
      },
    ];
  };

  const cycle = () => {
    const i = PROJECTIONS.findIndex((m) => m.id === p.projection);
    p.onProjection(PROJECTIONS[(i + 1) % PROJECTIONS.length].id);
  };
  const top = 12 + (p.insets?.top ?? 0);
  const right = 12 + (p.insets?.right ?? 0);

  if (p.phone) {
    // Fit and the long-press menu stay what they are; this is the one view control on the canvas.
    return (
      <div className="vp-phone-view" data-island-avoid>
        <Menu align="end" side="bottom" label="View" items={phoneItems} trigger={<Button variant="secondary" icon={Box}>{phrase("View")}</Button>} />
      </div>
    );
  }

  return (
    <div className="vp-controls" style={{ paddingTop: top, paddingRight: right }}>
      <div ref={root} className="vp-ob" data-orientation-gyro data-orientation-block data-island-avoid role="group" aria-label={phrase("Orientation gyro. Click an axis pole, ring node or octant to align the view. Drag the gyro or its outer ring to orbit.")}>
        <svg className="vp-ob-bezel" viewBox="-72 -72 144 144" aria-hidden="true">
          <circle className="vp-ob-band" r="62" onPointerDown={bezelDown} onPointerMove={bezelMove} onPointerUp={bezelUp} onPointerCancel={bezelUp} />
          <circle className="vp-ob-rim" r="67" />
          <circle className="vp-ob-rim" r="57" />
          <g ref={card} className="vp-ob-card">
            {TICKS.map((t) => <line key={t.deg} className={t.cls} x1="0" y1={-t.from} x2="0" y2="-66" transform={`rotate(${t.deg})`} />)}
            {/* Where the front is: the one mark on the card that is not a tick. */}
            <circle className="vp-ob-front" cx="0" cy="-62" r="2.75" />
          </g>
          <g ref={mark} className="vp-ob-mark" style={{ display: "none" }}>
            <path d="M0 -67.5 4 -62 0 -56.5 -4 -62Z" />
          </g>
          <path className="vp-ob-index" d="M0 -62 4.5 -71 -4.5 -71Z" />
        </svg>
        <button ref={block} type="button" className="vp-ob-block vp-gyro-slot vp-cube-slot" data-orientation-gyro-slot aria-label={phrase("Orientation gyro")} onKeyDown={blockKey} />
        <IconButton className="vp-ob-btn vp-home" label="Home view" icon={Pin} size={24} tooltipSide="left" description={p.homePinned ? "The view pinned as Home, fitted to the model" : "Isometric, fitted to the model"} onClick={p.onHome} />
        <IconButton className="vp-ob-btn vp-fit" label="Fit" icon={Maximize} size={24} tooltipSide="left" shortcut={effectiveShortcut("view.fit", "F")} description="Frame everything without turning the view" onClick={() => {
          p.onFit();
          sketchCanvas()?.focus({ preventScroll: true });
        }} />
        {sectionCommand && (
          <IconButton className="vp-ob-btn vp-section" label={p.section ? "Section view: on" : "Section view: off"} icon={Slice} size={24} tooltipSide="left" pressed={p.section} description={sectionCommand.description} onClick={() => void runCommand("view.section")} />
        )}
        <IconButton className="vp-ob-btn vp-grid" label={p.grid ? "Grid: on" : "Grid: off"} icon={Grid3x3} size={24} tooltipSide="left" pressed={p.grid} description="The ground grid under the model" onClick={() => p.onGrid(!p.grid)} />
      </div>
      <div className="vp-ob-read" data-island-avoid>
        {p.showRoll && <IconButton className="vp-roll vp-roll-ccw" label="Rotate view left" icon={RotateCcw} size={24} tooltipSide="left" description="Turn the view 90° while staying on this face" onClick={() => p.onRoll(-1)} />}
        {editingAngle ? (
          <input
            type="text"
            autoFocus
            className="vp-ob-readout-input ui-num"
            aria-label={phrase("Elevation and azimuth in degrees, for example 35 / 45")}
            value={angleDraft}
            onChange={(e) => setAngleDraft(e.target.value)}
            onBlur={() => setEditingAngle(false)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                const parsed = parseOrientationInput(angleDraft);
                if (parsed) {
                  p.onTurn(parsed.theta - camera.current.theta, parsed.phi - camera.current.phi);
                }
                setEditingAngle(false);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setEditingAngle(false);
              }
              e.stopPropagation();
            }}
          />
        ) : (
          <button
            type="button"
            className="vp-ob-readout-btn"
            title={phrase("Click to type exact elevation / azimuth angles")}
            onClick={() => {
              const cur = orientationOf(camera.current.theta, camera.current.phi);
              setAngleDraft(`${cur.elevation} / ${cur.azimuth}`);
              setEditingAngle(true);
            }}
          >
            <span ref={readout} className="vp-ob-readout ui-num" aria-hidden="true" />
          </button>
        )}
        <output ref={spoken} className="ui-sr-only" aria-live="polite" />
        {p.showRoll && <IconButton className="vp-roll vp-roll-cw" label="Rotate view right" icon={RotateCw} size={24} tooltipSide="left" description="Turn the view 90° while staying on this face" onClick={() => p.onRoll(1)} />}
      </div>
      <div className="vp-view-row" data-island-avoid>
        {p.onSketchVisibility && p.sketchVisibility && (
          <IconButton
            className="vp-sketches"
            label="Show sketches"
            icon={SketchGlyph}
            size={28}
            pressed={p.sketchVisibility === "all"}
            tooltipSide="bottom"
            description={p.sketchVisibility === "all" ? "Every sketch shows. Turn off to hide sketches a feature used." : "Show every sketch, including the ones under the solids they made."}
            onClick={() => p.onSketchVisibility!(p.sketchVisibility === "all" ? "auto" : "all")}
          />
        )}
        {p.onMateVisibility && p.mateVisibility && (
          <IconButton
            className="vp-mates"
            label="Show mates"
            icon={Link2}
            size={28}
            pressed={p.mateVisibility !== "none"}
            tooltipSide="bottom"
            description={p.mateVisibility === "none" ? "Show every mate's connectors, labels and markers in the view." : "Hide every mate's connectors, labels and markers in the view."}
            onClick={() => p.onMateVisibility!(p.mateVisibility === "none" ? "all" : "none")}
          />
        )}
        <Menu
          align="end"
          side="bottom"
          label="Showcase stage"
          items={stageMenuItems}
          returnFocusTo={sketchCanvas}
          trigger={
            <Button
              size="sm"
              variant={p.stageMode === "cad" ? "subtle" : "secondary"}
              icon={Sparkles}
              loading={!!p.autoSceneBusy}
              aria-pressed={p.stageMode !== "cad"}
              title={`Stage: ${stage.label} — pick Studio, Desk, AI Auto-Scene, or build a custom scene`}
            >
              {stage.chip}
            </Button>
          }
        />
        <Menu
          align="end"
          side="bottom"
          label="Views"
          items={items}
          // In a sketch, back to its canvas: focus left on Views made the next typed value's Enter reopen the menu.
          returnFocusTo={sketchCanvas}
          trigger={<Button size="sm" variant="subtle" icon={Box}>{phrase("Views")}</Button>}
        />
        <Tooltip content={tr("cmd.projection", { name: phrase(proj.label) })} shortcut={projectionKey} description={proj.description}>
          <Button size="sm" variant="subtle" aria-keyshortcuts={projectionKey && ariaKeyshortcuts(projectionKey)} onClick={cycle}>
            {proj.chip}
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

/** The dial's card: a tick every 15°, a longer one every 45°, the longest every 90°. */
const TICKS = Array.from({ length: 24 }, (_, i) => {
  const deg = i * 15;
  return deg === 0 ? { deg, from: 66, cls: "vp-ob-tick" } : deg % 90 === 0 ? { deg, from: 58, cls: "vp-ob-tick is-major" } : deg % 45 === 0 ? { deg, from: 60, cls: "vp-ob-tick is-mid" } : { deg, from: 63, cls: "vp-ob-tick" };
});

/** The orbit inertia preference as a command (C4): the palette finds it, the Views menu shows it checked. */
function inertiaCommand(on: boolean, set: (on: boolean) => void) {
  return {
    id: "view.orbitInertia",
    label: on ? "Turn orbit inertia off" : "Turn orbit inertia on",
    group: "view" as const,
    icon: Rotate3d,
    keywords: ["inertia", "momentum", "spin", "orbit", "trackball"],
    description: "A flicked orbit keeps turning and slows to a stop. Off when the system asks for reduced motion.",
    run: () => set(!on),
  };
}

function viewCommands(p: ViewControlsProps) {
  const proj = PROJECTIONS.find((x) => x.id === p.projection) ?? PROJECTIONS[0];
  const display = DISPLAY.find((x) => x.id === p.displayMode) ?? DISPLAY[0];
  return [
    ...VIEWS.map((v) => ({
      id: viewId(v.name),
      label: v.label,
      group: "view" as const,
      icon: Box,
      shortcut: v.shortcut,
      description: tr("cmd.lookFrom", { view: phrase(v.label).toLowerCase() }),
      run: () => p.onView(v.name),
    })),
    ...STAGE_MODES.map((m) => ({
      id: `view.stage.${m.id}`,
      label: `Stage: ${m.label}`,
      group: "view" as const,
      icon: Sparkles,
      keywords: ["stage", "showcase", "studio", "desk", "presentation", "try it", m.id],
      description: m.description,
      run: () => p.onStageMode(m.id),
    })),
    {
      id: "view.fit",
      label: "Fit",
      group: "view" as const,
      icon: Maximize,
      shortcut: "F",
      description: "Frame everything in the view.",
      run: p.onFit,
    },
    {
      id: "view.zoomSelection",
      label: "Zoom to selection",
      group: "view" as const,
      icon: Focus,
      shortcut: "Shift+Z",
      description: "Frame what is selected. Fits the whole model when nothing is selected.",
      run: p.onZoomSelection,
    },
    {
      id: "view.normalTo",
      label: "Normal to",
      group: "view" as const,
      icon: Square,
      shortcut: "N",
      description: "Look straight at the selected face or plane.",
      enabled: () => p.canNormalTo,
      disabledReason: () => (p.canNormalTo ? null : "Select a face or plane first"),
      run: p.onNormalTo,
    },
    {
      id: "view.home",
      label: "Home view",
      group: "view" as const,
      icon: Pin,
      description: p.homePinned ? "The view pinned as Home, fitted to the model." : "Isometric, fitted to the model.",
      run: p.onHome,
    },
    {
      id: "view.pinHome",
      label: "Pin this view as Home",
      group: "view" as const,
      icon: Pin,
      keywords: ["home", "pin", "save view", "remember view"],
      description: "Home returns to the direction you are looking in now, in this tab and this browser.",
      run: p.onPinHome,
    },
    {
      id: "view.resetHome",
      label: "Reset Home to isometric",
      group: "view" as const,
      icon: PinOff,
      keywords: ["home", "unpin", "isometric"],
      description: "Home goes back to the fitted isometric view.",
      enabled: () => p.homePinned,
      disabledReason: () => (p.homePinned ? null : "Home is already the isometric view"),
      run: p.onResetHome,
    },
    {
      id: "view.projection",
      label: tr("cmd.projection", { name: phrase(proj.chip) }),
      group: "view" as const,
      icon: Box,
      shortcut: "O",
      description: proj.description,
      run: () => {
        const i = PROJECTIONS.findIndex((m) => m.id === p.projection);
        p.onProjection(PROJECTIONS[(i + 1) % PROJECTIONS.length].id);
      },
    },
    {
      id: "view.display",
      label: tr("cmd.display", { name: phrase(display.label) }),
      group: "view" as const,
      icon: Layers,
      description: display.description,
      run: () => {
        const i = DISPLAY.findIndex((m) => m.id === p.displayMode);
        p.onDisplayMode(DISPLAY[(i + 1) % DISPLAY.length].id);
      },
    },
    {
      id: "view.grid",
      label: p.grid ? "Hide grid" : "Show grid",
      group: "view" as const,
      icon: Grid3x3,
      description: "The ground grid under the model.",
      run: () => p.onGrid(!p.grid),
    },
    ...(p.onSketchVisibility && p.sketchVisibility
      ? [{
          id: "view.sketches",
          label: p.sketchVisibility === "all" ? "Hide used sketches" : "Show all sketches",
          group: "view" as const,
          icon: SketchGlyph,
          keywords: ["sketch", "sketches", "show", "hide", "visibility", "profiles"],
          description: "Sketches a feature used hide under the solid by default. Show them all to select or edit one.",
          run: () => p.onSketchVisibility!(p.sketchVisibility === "all" ? "auto" : "all"),
        }]
      : []),
    ...(p.onOriginPlanes
      ? [{
          id: "view.originPlanes",
          label: p.originPlanes ? "Hide origin planes" : "Show origin planes",
          group: "view" as const,
          icon: Square,
          description: "The Top, Front and Right planes through the origin.",
          run: () => p.onOriginPlanes!(!p.originPlanes),
        }]
      : []),
  ];
}
