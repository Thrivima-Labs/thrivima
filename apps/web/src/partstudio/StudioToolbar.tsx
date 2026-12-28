/**
 * The Component tool strip (docs/design/IA.md section 2): the S0 Toolbar,
 * 40 px, never scrolled. Five clusters in a fixed order, named for intent
 * (strip.ts): Sketch, Create, Modify, Pattern, Insert, then Check. Seven
 * tools are named on it; the rest of each intent is one press away in that
 * cluster's list, and all of them are in Find tool. Every tool is a command
 * (commands.ts), so the strip, the palette and Find tool run the same thing.
 *
 * A tool's place comes from the table, not from the width: when the strip is
 * too narrow for the seven names they all give way to their glyphs at once,
 * in the same order, and only then do the lists fold into More.
 *
 * "Show every tool on the bar" (the feature list's View menu) brings back the
 * row of every tool as glyphs, for people who know it by position.
 *
 * Local mode (no kernel): tools that build solids carry a server mark and
 * say "Requires a GraphiCAD server"; their dialogs open to show the settings
 * but cannot add the feature. Viewers see a "View only" chip.
 */
import { Library, Lightbulb, Search, Sparkles, X } from "lucide-react";
import { type KeyboardEvent, type RefObject, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Badge, effectiveShortcut, Input, Kbd, Popover, runCommand, Toolbar, ToolbarButton, Tooltip, useCommandList, useDock, useDockStore, useKeymap, useMediaQuery, type MenuItem, type ToolbarGroup, type ToolbarItem } from "../ui";
import { isVertical, useScreenLayout } from "../ui/layout/screenLayout";
import { StudioRibbon, type CustomRibbonTool } from "./StudioRibbon";
import type { ToolbarItemOwnProps } from "../ui/components/Toolbar";
import { BooleanIntersect, BooleanSubtract, BooleanUnion, featureKindIcon } from "../ui/icons/cad/core";
import { featureClass, featureClassName } from "../ui/icons/featureClass";
import { useLabelPref } from "../shell/labelPrefs";
import { commandReason, needsKernel, type CommandIndex, type StudioCommand } from "./commands";
import { phrase, t } from "../i18n";
import { why } from "./disabled";
import { OFFLINE_MESSAGE } from "./regen";
import { matchTools, STRIP_CHECK, STRIP_CLUSTERS, type StripEntry, type StripHint } from "./strip";
import { WELD_KINDS } from "./weld/weldCommands";

/** What a kernel tool says in a local document: it opens to show its settings, and Done explains why it stays off. */
const serverHint = () => t("toolbar.serverHint", { needs: t("common.needsServer") });

interface Props {
  cmds: CommandIndex;
  local: boolean;
  readOnly: boolean;
  /** R7-I: inspection tools after the modelling groups (Manufacturability's split button). */
  inspect?: ToolbarItem[];
  /** Every tool as a glyph on the bar, as before the clusters (the View menu's "Show every tool on the bar"). */
  full?: boolean;
  /** The one next step the state of the feature list suggests, or null; `run` is the suggested command itself. */
  hint?: (StripHint & { run(): void; dismiss(): void; /** Mark the tool only: something else on screen already says it in words. */ quiet?: boolean }) | null;
  /** Pinned user Custom Tools surfaced in the Ribbon's Custom section and classic bar. */
  customTools?: readonly CustomRibbonTool[];
  /** Opens the Custom Tools Studio dock panel. */
  onOpenCustomTools?: () => void;
}

/** The Mate button's menu: the Assembly tab's common mate types (tabs/assembly/model.ts MATE_KINDS). */
const MATE_MENU: [string, string][] = [
  ["fastened", "Fastened"], ["revolute", "Revolute"], ["slider", "Slider"], ["cylindrical", "Cylindrical"], ["planar", "Planar"],
  ["ball", "Ball"], ["parallel", "Parallel"], ["pin_slot", "Pin slot"], ["concentric", "Concentric"], ["distance", "Distance"],
];

/** Toolbar priority per feature kind: 1 never overflows; 4 goes into More first. */
const PRIORITY: Record<string, 1 | 2 | 3 | 4> = {
  sketch: 1, extrude: 1, revolve: 1, fillet: 1, chamfer: 1, hole: 1,
  sweep: 2, loft: 2, shell: 2, draft: 2, linear_pattern: 2, mirror: 2,
  thicken: 3, thread: 3, boolean: 3, transform: 3, plane: 3, mate: 2,
  sheet_metal: 4, surface_extrude: 4, scad: 4, import: 3,
  // R6: multi-part, curves and frames.
  pipe: 3, split: 3, derived: 3, sketch3d: 3, frame: 3,
  // R7-D: direct editing and dome.
  dome: 3,
  deform: 3,
  rib: 3, wrap: 3, coil: 3, spring: 3, // R7-E
};

export function StudioToolbar({ cmds, local, readOnly, inspect, full, hint, customTools, onOpenCustomTools }: Props) {
  const layout = useScreenLayout();
  // Off: labels drop by priority as the row narrows (the S0 default). On: every tool keeps its name; groups move into More first.
  const [allLabels] = useLabelPref("toolbar");
  // Tooltips show the user's own keys (Preferences, Keyboard shortcuts).
  useKeymap();
  const allToolsForFind = useMemo(() => [...cmds.values()].filter((c) => c.group === "feature"), [cmds]);
  const wide = useMediaQuery("(min-width: 1280px)");
  const tool = (kind: string, over: Partial<ToolbarItemOwnProps> = {}): ToolbarItem => {
    const c = cmds.get(`feature.${kind}`);
    const server = local && needsKernel(kind);
    // The glyph wears its feature class's colour (featureClass.ts), as in the tree.
    const fc = featureClassName(featureClass(kind));
    return {
      id: kind,
      label: c?.label ?? kind,
      icon: featureKindIcon(kind),
      shortcut: c && effectiveShortcut(c.id, c.shortcut),
      priority: PRIORITY[kind] ?? 3,
      keepLabel: allLabels || undefined,
      description: server ? serverHint() : c?.description,
      className: server ? `ps-tool-server ${fc}` : fc,
      onClick: () => c?.run(),
      ...why(c ? commandReason(c) : null),
      ...over,
    };
  };
  const entry = (id: string, args?: unknown, label?: string, icon?: StudioCommand["icon"]): MenuItem => {
    const c = cmds.get(id);
    return { id: `${id}:${label ?? ""}`, label: label ?? c?.label ?? id, icon: icon ?? c?.icon, shortcut: c && effectiveShortcut(c.id, c.shortcut), ...why(c ? commandReason(c, args) : null), onSelect: () => c?.run(args) };
  };
  const menu = (id: string, label: string, kinds: string[], priority: 1 | 2 | 3 | 4): ToolbarItem => ({
    id, label, kind: "menu", priority, icon: featureKindIcon(kinds[0]),
    keepLabel: allLabels || undefined,
    description: kinds.map((k) => cmds.get(`feature.${k}`)?.label).join(", "),
    className: `${local ? "ps-tool-server " : ""}${featureClassName(featureClass(kinds[0]))}`,
    items: kinds.map((k) => entry(`feature.${k}`)),
  });

  const booleanItems = (): MenuItem[] => [
    entry("feature.boolean", { params: { operation: "union" } }, "Union", BooleanUnion),
    entry("feature.boolean", { params: { operation: "subtract" } }, "Subtract", BooleanSubtract),
    entry("feature.boolean", { params: { operation: "intersect" } }, "Intersect", BooleanIntersect),
  ];
  const mateItems = (): MenuItem[] => MATE_MENU.map(([type, label]) => entry("feature.mate", { params: { type } }, label, featureKindIcon("mate", type)));

  // ------------------------------------------------ the clusters (strip.ts)
  /** A cluster list's rows. Boolean and Mate keep the lists they had as buttons; a kind this kernel lacks is left out. */
  const rows = (entries: readonly StripEntry[]): MenuItem[] => {
    const out: MenuItem[] = [];
    for (const e of entries) {
      if (typeof e === "string") {
        const c = cmds.get(`feature.${e}`);
        if (!c) continue;
        if (e === "boolean") out.push({ kind: "submenu", id: "boolean", label: c.label, icon: c.icon, items: booleanItems() });
        else if (e === "mate") out.push({ kind: "submenu", id: "mate", label: c.label, icon: c.icon, items: [entry("feature.mate"), { kind: "separator" }, ...mateItems()] });
        else out.push(entry(`feature.${e}`));
      } else if ("command" in e) {
        if (cmds.has(e.command)) out.push(entry(e.command, undefined, e.label));
      } else if ("heading" in e) {
        if (out.length) out.push({ kind: "separator" });
        out.push({ kind: "label", label: e.heading });
      } else {
        const items = rows(e.entries);
        const first = e.entries.find((x): x is string => typeof x === "string");
        if (items.length) out.push({ kind: "submenu", id: e.submenu, label: e.label, icon: first ? featureKindIcon(first) : undefined, items });
      }
    }
    return out;
  };
  // The questions a model can be asked: the panels the rail shows as glyphs, by name, with Measure and the two studies.
  const dock = useDockStore();
  // Subscribes: panels register after the strip is first drawn.
  useDock();
  const appCmds = useCommandList((c) => (STRIP_CHECK as readonly string[]).includes(c.id));
  const checkItems = (): MenuItem[] =>
    STRIP_CHECK.flatMap((id): MenuItem[] => {
      if (id.startsWith("panel:")) {
        const p = dock?.list().find((x) => x.id === id.slice(6));
        return p ? [{ id, label: p.label, icon: p.icon, onSelect: () => dock?.open(p.id) }] : [];
      }
      if (cmds.has(id)) return [entry(id)];
      const c = appCmds.find((x) => x.id === id);
      return c ? [{ id, label: c.label.replace(/…$/, ""), icon: c.icon, shortcut: effectiveShortcut(c.id, c.shortcut), ...why(c.enabled?.() === false ? (c.disabledReason?.() ?? phrase("Not available right now.")) : null), onSelect: () => void runCommand(id) }] : [];
    });
  const listButton = (id: string, label: string, items: MenuItem[], priority: 2 | 3): ToolbarItem => ({
    // Words only: a list has no one glyph, and its word is how a person knows what is in it.
    id, label, kind: "menu", priority, items, description: t("toolbar.everyOther", { name: phrase(label).toLowerCase() }),
  });
  const clusters: ToolbarGroup[] = [
    ...STRIP_CLUSTERS.map((c): ToolbarGroup => {
      const named = c.primary.map((p) =>
        tool(p.kind, {
          priority: 1,
          keepLabel: p.kind === "sketch" || allLabels || undefined,
          className: [cmds.get(`feature.${p.kind}`) && local && needsKernel(p.kind) ? "ps-tool-server" : "", featureClassName(featureClass(p.kind)), hint?.tool === p.kind ? "is-next" : ""].filter(Boolean).join(" "),
          // The main half always reads the tool's own name: a name that changed with the last pick would move every tool after it.
          ...(p.family ? { kind: "split" as const, remember: false, menuLabel: t("toolbar.options", { name: cmds.get(`feature.${p.kind}`)?.label ?? p.kind }), items: p.family.filter((id) => cmds.has(id)).map((id) => entry(id)) } : {}),
        }),
      );
      const more = rows(c.more);
      return { id: c.id, label: c.label, priority: named.length ? 1 : 3, items: more.length ? [...named, listButton(`${c.id}-more`, c.label, more, named.length ? 2 : 3)] : named };
    }),
    { id: "check", label: "Check", priority: 2, items: [{ ...listButton("check", "Check", checkItems(), 2), description: "Measure, weigh, cut open and test the model" }] },
  ];

  const everyTool: ToolbarGroup[] = [
    { id: "sketch", label: "Sketch", items: [tool("sketch", { keepLabel: true })] },
    {
      id: "create", label: "Create",
      items: [
        // The main half always reads "Extrude": e2e and muscle memory find it by that name (plan §4.3).
        tool("extrude", { kind: "split", remember: false, menuLabel: "Extrude options", items: [entry("feature.extrude"), entry("feature.extrude_cut")] }),
        tool("revolve"), tool("sweep"), tool("loft"), tool("pipe"), tool("thicken"),
      ],
    },
    { id: "modify", label: "Modify", items: [tool("fillet"), tool("chamfer"), tool("shell"), tool("draft"), tool("hole"), tool("thread")] },
    {
      id: "pattern", label: "Pattern",
      items: [tool("linear_pattern", { kind: "split", menuLabel: "Pattern options", items: [entry("feature.linear_pattern"), entry("feature.circular_pattern"), entry("feature.curve_pattern")] }), tool("mirror")],
    },
    {
      id: "body", label: "Body",
      items: [
        { ...tool("boolean"), kind: "menu", items: booleanItems() },
        tool("transform"),
        // Mates as in the Assembly tab, placing a part as a feature; the menu starts one with its type chosen.
        tool("mate", { kind: "split", remember: false, menuLabel: "Mate types", items: mateItems() }),
        tool("split"),
      ],
    },
    // R6: 3D sketch, helix and spiral, composite curve (paths for Sweep, Pipe and Frame).
    { id: "curve", label: "Curve", priority: 3, items: [menu("curve", "Curve", ["sketch3d", "helix", "composite_curve"], 3)] },
    // R7-E: rib, wrap / emboss, coil and spring.
    { id: "form", label: "Form", priority: 4, items: [menu("form", "Form", ["rib", "wrap", "coil", "spring"], 3)] },
    // R7-C: the weldment tools and the profile library sit with Frame (SolidWorks' Weldments toolbar).
    { id: "frame", label: "Frame", priority: 4, items: [tool("frame", { kind: "split", remember: false, menuLabel: "Frame options", items: [entry("feature.frame"), ...WELD_KINDS.map((k) => entry(`feature.${k}`)), { kind: "separator" }, entry("weld.profiles", undefined, "Profiles…"), entry("frame.cutList")] })] },
    // R7-D: direct editing (Delete/Move/Offset/Replace face, Fusion's Press pull) and Dome.
    { id: "direct", label: "Direct edit", priority: 4, items: [menu("direct", "Direct edit", ["offset_face", "move_face", "delete_face", "replace_face"], 3), tool("dome"), tool("deform")] },
    // R7-G: reference geometry & images: Plane (with Tangent plane on its menu) and Canvas (with Trace and Decal).
    { id: "reference", label: "Reference", items: [tool("plane", { kind: "split", remember: false, menuLabel: "Plane options", items: [entry("feature.plane"), entry("feature.tangent_plane")] }), tool("canvas", { kind: "split", remember: false, menuLabel: "Canvas options", items: [entry("feature.canvas"), entry("canvas.trace"), entry("feature.decal")] })] },
    // R7-B: every sheet-metal tool, then the Flat pattern panel and the rules.
    (() => {
      const m = menu("sheet-metal", "Sheet metal", ["sheet_metal", "convert_sheet_metal", "flange", "hem", "sketched_bend", "jog", "sheet_form", "unfold", "fold"], 4);
      return { id: "sheet-metal", label: "Sheet metal", priority: 4, items: [{ ...m, items: [...((m.kind === "menu" ? m.items : undefined) ?? []), entry("sheet.flatPattern"), entry("sheet.rules")] } as ToolbarItem] };
    })(),
    // R7-A: the surface tools in SolidWorks' Surfaces-tab order.
    { id: "surface", label: "Surface", priority: 4, items: [menu("surface", "Surface", ["surface_extrude", "surface_loft", "boundary_surface", "fill", "offset_surface", "knit", "trim", "extend_surface", "surface_fillet", "match_surface", "blend_surface", "fair_surface", "untrim", "unstitch", "reverse_normal"], 4)] },
    { id: "code", label: "Code", priority: 4, items: [menu("code", "Code", ["scad", "script"], 4)] },
    // Its command carries the local-mode reason itself (bus.ts), so no "needs a server" styling here.
    {
      // Import and Standard part start most documents, so Insert stays on the bar
      // and the specialist groups (Form, Frame, Direct edit, Sheet metal, Surface,
      // Code: priority 4) go into More first at 1440 px and below.
      id: "insert", label: "Insert", priority: 2,
      items: [
        tool("import", { className: undefined, description: cmds.get("feature.import")?.description }),
        tool("derived"),
        // Local mode previews library parts and adds them as OpenSCAD tabs, so no "needs a server" styling either.
        tool("library", { className: undefined, icon: Library, description: cmds.get("feature.library")?.description }),
      ],
    },
  ];

  // The tables above are written in English; the strip shows them in the interface language.
  const groups = localizeGroups(full ? everyTool : clusters);
  const nextRef = useRef<HTMLSpanElement>(null);
  const showHint = !!hint && !hint.quiet;
  const room = useRoomAtEnd(nextRef, showHint);
  // The hint takes only what the tools leave (IA.md 2.2, stable positions): whole, cut short, its glyph, or nothing.
  const hintFit = room == null ? (wide ? "full" : "glyph") : room >= HINT_FULL ? "full" : room >= HINT_GLYPH ? "glyph" : "none";
  const tools = allToolsForFind;
  if (layout.toolbarStyle === "ribbon" && !isVertical(layout.toolbar)) {
    return (
      <StudioRibbon
        cmds={cmds}
        local={local}
        readOnly={readOnly}
        inspect={inspect}
        hint={hint}
        customTools={customTools}
        onOpenCustomTools={onOpenCustomTools}
        trailing={<FindTool tools={tools} compact={!wide || !!inspect?.length} />}
      />
    );
  }
  return (
    <Toolbar
      aria-label={phrase("Component tools")}
      persistKey="partstudio"
      className="ps-toolbar"
      groups={groups}
      trailing={
        <>
          {onOpenCustomTools && (
            <ToolbarButton
              label={customTools?.length ? `Custom (${customTools.length})` : "Custom tools"}
              icon={Sparkles}
              stopKey="custom-tools"
              compact={!wide}
              description="Open Custom Tools Studio to run or author your own parametric & face-selection tools"
              onClick={onOpenCustomTools}
            />
          )}
          {readOnly && (
            <Tooltip content={phrase("View only")} description={phrase("You can look, measure and comment. Editing needs editor access.")}>
              <span className="ps-chip" tabIndex={0}>
                <Badge tone="neutral">{phrase("View only")}</Badge>
              </span>
            </Tooltip>
          )}
          {local && !readOnly && (
            <Tooltip content={phrase("Sketches only")} description={phrase(OFFLINE_MESSAGE)}>
              <span className="ps-chip" tabIndex={0}>
                <Badge tone="warning">{phrase("Sketches only")}</Badge>
              </span>
            </Tooltip>
          )}
          {/* R7-I: inspection (Fusion's Inspect, SolidWorks' Evaluate tab): Manufacturability with its badge,
              always on the bar beside Find tool, which gives up its label for it so no tool group moves to More. */}
          {hint && showHint && (
            <span ref={nextRef} className="ps-next" data-next-tool={hint.tool ?? undefined} data-fit={hintFit} hidden={hintFit === "none"}
              style={room == null ? undefined : { maxWidth: Math.max(0, room) }}>
              <ToolbarButton label={hint.label} icon={Lightbulb} stopKey="next-step" description={hint.reason} compact={hintFit !== "full"} onClick={hint.run} />
              <ToolbarButton label={phrase("Hide next-step hints")} icon={X} stopKey="next-step-hide" compact description={phrase("Bring them back from the feature list's View menu")} className="ps-next-hide" onClick={hint.dismiss} />
            </span>
          )}
          {inspect?.map((i) => <span key={i.id} className="ps-inspect">{i.render ? i.render(true) : null}</span>)}
          <FindTool tools={tools} compact={!wide || !!inspect?.length} />
        </>
      }
    />
  );
}

/** Narrowest room for the hint in words (it is cut short with an ellipsis above this), and for its glyph and ×. */
const HINT_FULL = 140;
const HINT_GLYPH = 76;

/**
 * The free width at the end of the tool row, measured from the drawn tools, or null where the hint stays in the
 * row's flow (a strip down the side of the window). The hint sits over that free end instead of in the trailing
 * slot, because the slot's width is taken from the tools: a hint that came and went with the selection used to
 * turn the seven named tools into glyphs and back, and move every tool after Sketch.
 */
function useRoomAtEnd(anchor: RefObject<HTMLElement | null>, on: boolean): number | null {
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = anchor.current;
    const bar = el?.closest<HTMLElement>(".ui-toolbar");
    const main = bar?.querySelector<HTMLElement>(":scope > .ui-tb-main");
    if (!on || !el || !bar || !main || bar.classList.contains("is-vertical") || typeof ResizeObserver === "undefined") {
      setRoom(null);
      return;
    }
    // 8 px between the last tool and the hint.
    const read = () => {
      const last = main.lastElementChild?.getBoundingClientRect().right ?? main.getBoundingClientRect().left;
      setRoom(Math.floor(main.getBoundingClientRect().right - last - 8));
    };
    const ro = new ResizeObserver(read);
    const watch = () => {
      ro.disconnect();
      ro.observe(main);
      for (const c of main.children) ro.observe(c);
      read();
    };
    // The tools change form (a name to a glyph, a group into More) without the row changing size.
    const mo = new MutationObserver(watch);
    mo.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-compact", "class"] });
    watch();
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [anchor, on]);
  return room;
}

/** Find tool: every Component tool by name, keywords or category (W2's "[q Find tool]"). */
function FindTool({ tools, compact }: { tools: StudioCommand[]; compact: boolean }) {
  useKeymap();
  const keyOf = (c: StudioCommand) => effectiveShortcut(c.id, c.shortcut);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  // Ranked so typing a tool's name and pressing Enter runs that tool (strip.ts matchTools).
  const matches = matchTools(tools, q);
  const cur = Math.min(at, Math.max(0, matches.length - 1));
  const run = (c: StudioCommand | undefined) => {
    if (!c || c.enabled?.() === false) return;
    setOpen(false);
    setQ("");
    // After the popover hands focus back, so the dialog the tool opens can take it.
    requestAnimationFrame(() => c.run());
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setAt((cur + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % Math.max(1, matches.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(matches[cur]);
    }
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQ("");
        setAt(0);
      }}
      label={phrase("Find tool")}
      align="end"
      className="ps-find"
      trigger={<ToolbarButton label={phrase("Find tool")} icon={Search} compact={compact} stopKey="find-tool" description={phrase("Search every Component tool by name")} />}
    >
      <Input
        autoFocus
        size={32}
        value={q}
        placeholder={phrase("Find a tool")}
        aria-label={phrase("Find a tool")}
        role="combobox"
        aria-expanded
        aria-controls={`${id}-list`}
        aria-activedescendant={matches.length ? `${id}-${cur}` : undefined}
        prefix={<Search size={16} aria-hidden="true" />}
        onChange={(e) => {
          setQ(e.target.value);
          setAt(0);
        }}
        onKeyDown={onKey}
      />
      <ul className="ps-find-list" role="listbox" id={`${id}-list`} aria-label={phrase("Tools")}>
        {matches.map((c, i) => {
          const reason = c.enabled?.() === false ? (c.disabledReason?.() ?? phrase("Not available right now.")) : null;
          const Icon = c.icon;
          return (
            <li
              key={c.id}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === cur}
              aria-disabled={reason ? true : undefined}
              className={`ps-find-row${i === cur ? " is-active" : ""}`}
              onPointerMove={() => setAt(i)}
              onClick={() => run(c)}
            >
              <Icon size={16} aria-hidden="true" />
              <span className="ps-find-label">{c.label}</span>
              {reason ? <span className="ps-find-why">{reason}</span> : keyOf(c) ? <Kbd shortcut={keyOf(c)!} /> : null}
            </li>
          );
        })}
        {!matches.length && <li className="ps-find-none">No tool matches "{q}"</li>}
      </ul>
    </Popover>
  );
}

/** Every label, description and list row of the strip in the interface language (i18n phrasebook). */
function localizeGroups(groups: ToolbarGroup[]): ToolbarGroup[] {
  const item = <T extends { label?: string; description?: string; menuLabel?: string; items?: unknown }>(x: T): T => {
    const out = { ...x } as T & { items?: unknown };
    if (typeof x.label === "string") out.label = phrase(x.label);
    if (typeof x.description === "string") out.description = phrase(x.description);
    if (typeof x.menuLabel === "string") out.menuLabel = phrase(x.menuLabel);
    if (Array.isArray(x.items)) out.items = (x.items as { label?: string }[]).map(item);
    return out;
  };
  return groups.map((g) => ({ ...item(g), items: g.items.map((i) => item(i as ToolbarItem & { menuLabel?: string })) }));
}
