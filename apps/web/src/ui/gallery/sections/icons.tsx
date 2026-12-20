/**
 * Icons (plan section 2.4): every core CAD glyph at 16, 20 and 24 px, in two
 * tones and in the idle, hover, active and disabled colours, next to Lucide
 * icons for weight, plus a sample toolbar, element tabs, tree rows, the
 * feature-catalogue map and a keyline view. Switch themes with the header.
 */
import { Box, Ellipsis, Eye, LucideProvider, Redo2, Search, Trash2, Undo2 } from "lucide-react";
import { useState } from "react";
import { ToolbarButton } from "../../components/Toolbar";
import * as Core from "../../icons/cad/core";
import { ELEMENT_KIND_ICONS, FEATURE_KIND_ICONS, featureKindIcon } from "../../icons/cad/core";
import type { CadIcon } from "../../icons/createCadIcon";
import { GLYPH_REPLACEMENTS } from "../../icons/forbidden";
import { ICON_DEFAULTS, ICON_SIZES, Icon, type Glyph } from "../../icons/Icon";
// Inlined rather than imported for its side effect: production builds drop the
// dev-only gallery's JS, but would still ship a side-effect stylesheet.
import sectionCss from "./icons.css?inline";

export const title = "Icons";
export const order = 5;

interface Entry {
  name: string;
  icon: CadIcon;
  label: string;
  /** What the drawing shows: the glyph's JSDoc one-liner. */
  metaphor: string;
}

// The JSDoc one-liner above each glyph ("Label: what it shows.") is the single
// source for the names and descriptions shown here.
const SOURCES = import.meta.glob<string>("../../icons/cad/core/*.ts", { query: "?raw", import: "default", eager: true });
const GLYPHS = Core as unknown as Record<string, CadIcon>;
const isGlyph = (v: unknown) => typeof v === "object" && v !== null && (v as { $$typeof?: symbol }).$$typeof === Symbol.for("react.forward_ref");

const LAYOUT: [string, string[]][] = [
  ["Sketch and solid", ["Sketch", "Extrude", "ExtrudeCut", "Revolve", "Sweep", "Loft", "Fillet", "Chamfer", "ShellBody", "Draft", "Hole", "CosmeticThread"]],
  ["Pattern and body", ["LinearPattern", "CircularPattern", "Mirror", "BooleanUnion", "BooleanSubtract", "BooleanIntersect", "SplitBody", "Transform"]],
  ["Reference, code and part", ["ReferencePlane", "ReferenceAxis", "ReferencePoint", "MateConnector", "DefaultGeometry", "Part", "NewBody", "Configuration", "OpenScadFeature", "CustomFeature"]],
  ["Sheet metal and surface", ["SheetMetalBase", "EdgeFlange", "Hem", "SurfaceExtrude", "BoundarySurface", "Thicken"]],
  ["Element tabs", ["PartStudioTab", "AssemblyTab", "DrawingTab", "BomTab", "OpenScadTab"]],
];

// Built on first render, not at import: top-level work would count as a side
// effect and keep this dev-only module, and every glyph, in production bundles.
let groupsCache: { name: string; entries: Entry[] }[] | null = null;
function groups() {
  if (groupsCache) return groupsCache;
  const docs = new Map<string, { label: string; metaphor: string }>();
  for (const src of Object.values(SOURCES)) {
    for (const m of src.matchAll(/\/\*\* ([^:]+): (.+?)\s*\*\/\s*export const (\w+)/g)) docs.set(m[3], { label: m[1], metaphor: m[2] });
  }
  const entry = (n: string): Entry => {
    const doc = docs.get(n);
    return { name: n, icon: GLYPHS[n], label: doc?.label ?? n, metaphor: doc ? doc.metaphor[0].toUpperCase() + doc.metaphor.slice(1) : "" };
  };
  const out = LAYOUT.map(([name, names]) => ({ name, entries: names.map(entry) }));
  // A glyph added to the core set shows up even before someone files it into a group.
  const listed = new Set(LAYOUT.flatMap(([, names]) => names));
  const unlisted = Object.keys(GLYPHS).filter((n) => isGlyph(GLYPHS[n]) && !listed.has(n));
  if (unlisted.length) out.push({ name: "Not in a group yet", entries: unlisted.map(entry) });
  return (groupsCache = out);
}

const TOOLBAR: { id: string; label: string; icon: Glyph; text?: boolean }[][] = [
  [{ id: "sketch", label: "Sketch", icon: Core.Sketch, text: true }],
  [
    { id: "extrude", label: "Extrude", icon: Core.Extrude, text: true },
    { id: "revolve", label: "Revolve", icon: Core.Revolve, text: true },
    { id: "sweep", label: "Sweep", icon: Core.Sweep },
    { id: "loft", label: "Loft", icon: Core.Loft },
    { id: "thicken", label: "Thicken", icon: Core.Thicken },
  ],
  [
    { id: "fillet", label: "Fillet", icon: Core.Fillet, text: true },
    { id: "chamfer", label: "Chamfer", icon: Core.Chamfer, text: true },
    { id: "shell", label: "Shell", icon: Core.ShellBody },
    { id: "draft", label: "Draft", icon: Core.Draft },
    { id: "hole", label: "Hole", icon: Core.Hole, text: true },
    { id: "thread", label: "Cosmetic thread", icon: Core.CosmeticThread },
  ],
  [
    { id: "linear", label: "Linear pattern", icon: Core.LinearPattern },
    { id: "circular", label: "Circular pattern", icon: Core.CircularPattern },
    { id: "mirror", label: "Mirror", icon: Core.Mirror },
  ],
  [
    { id: "boolean", label: "Boolean", icon: Core.BooleanUnion },
    { id: "split", label: "Split", icon: Core.SplitBody },
    { id: "transform", label: "Transform", icon: Core.Transform },
  ],
  [
    { id: "plane", label: "Plane", icon: Core.ReferencePlane },
    { id: "mate", label: "Connector", icon: Core.MateConnector },
  ],
];

const TREE: { icon: Glyph; name: string; sub?: boolean }[] = [
  { icon: Core.DefaultGeometry, name: "Origin and planes" },
  { icon: Core.ReferencePoint, name: "Origin", sub: true },
  { icon: Core.ReferencePlane, name: "Top", sub: true },
  { icon: Core.ReferencePlane, name: "Front", sub: true },
  { icon: Core.ReferencePlane, name: "Right", sub: true },
  { icon: Core.Sketch, name: "Sketch 1" },
  { icon: Core.Extrude, name: "Extrude 1" },
  { icon: Core.Fillet, name: "Fillet 1" },
  { icon: Core.ExtrudeCut, name: "Extrude 2" },
  { icon: Core.CircularPattern, name: "Circular pattern 1" },
  { icon: Core.Part, name: "Part 1" },
];

const LUCIDE: { name: string; icon: Glyph }[] = [
  { name: "Undo2", icon: Undo2 },
  { name: "Redo2", icon: Redo2 },
  { name: "Search", icon: Search },
  { name: "Eye", icon: Eye },
  { name: "Trash2", icon: Trash2 },
  { name: "Box", icon: Box },
  { name: "Ellipsis", icon: Ellipsis },
];

const STATES = [
  { id: "idle", label: "Idle" },
  { id: "hover", label: "Hover" },
  { id: "active", label: "Active" },
  { id: "disabled", label: "Disabled" },
] as const;

export default function IconsSection() {
  const [pressed, setPressed] = useState("extrude");
  const sections = groups();
  const all = sections.flatMap((g) => g.entries);
  return (
    <LucideProvider {...ICON_DEFAULTS}>
      <style>{sectionCss}</style>
      <div className="ui-icons">
        <p className="ui-icons-note">
          Lucide icons and CAD glyphs share one grid: 24 px viewBox, 1.75 px stroke at every size (absoluteStrokeWidth), round caps
          and joins, currentColor. Two-tone rule: neutral strokes are existing geometry, accent stroke with a 20 % fill is what the
          tool creates, dashed accent is removed material. Accent parts follow <code>--icon-accent</code>; <code>.ui-icon-mono</code>,
          disabled controls and forced colours paint them in the icon colour.
        </p>

        <h3 className="ui-icons-h">Sample toolbar (20 px)</h3>
        <p className="ui-icons-note">
          Toolbar buttons and tree rows draw glyphs in one colour at rest; the second tone comes in on hover, when pressed or open, and on the
          selected row, so the accent still means active. Menus, the feature catalogue and empty states keep both tones.
        </p>
        <div className="ui-icons-toolbar" role="toolbar" aria-label="Component tools (sample)">
          {TOOLBAR.map((group, gi) => (
            <div className="ui-icons-tgroup" key={gi}>
              {group.map((t) => (
                <ToolbarButton key={t.id} label={t.label} icon={t.icon} compact={!t.text} pressed={pressed === t.id} onClick={() => setPressed(t.id)} />
              ))}
            </div>
          ))}
          <div className="ui-icons-tgroup">
            <ToolbarButton label="Sheet metal" icon={Core.SheetMetalBase} caret disabled disabledReason="Select a sketch region first" />
          </div>
        </div>

        <h3 className="ui-icons-h">States</h3>
        <div className="ui-icons-states">
          {STATES.map((s) => (
            <div key={s.id} className="ui-icons-staterow">
              <span className="ui-icons-statelabel">{s.label}</span>
              {[Core.Extrude, Core.ExtrudeCut, Core.Fillet, Core.Hole, Core.BooleanSubtract, Core.LinearPattern, Core.Sketch, Core.Mirror].map((g, i) => (
                <span key={i} className={`ui-icons-chip is-${s.id}`} aria-disabled={s.id === "disabled" || undefined}>
                  <Icon icon={g} size={20} />
                </span>
              ))}
              {[Undo2, Trash2, Search].map((g, i) => (
                <span key={`l${i}`} className={`ui-icons-chip is-${s.id}`} aria-disabled={s.id === "disabled" || undefined}>
                  <Icon icon={g} size={20} />
                </span>
              ))}
            </div>
          ))}
        </div>

        <h3 className="ui-icons-h">Core CAD glyphs</h3>
        <p className="ui-icons-note">Each row: 16, 20 and 24 px two-tone, then 16 px mono, then the import name and what it shows.</p>
        {sections.map((g) => (
          <div key={g.name} className="ui-icons-group">
            <h4 className="ui-caption">{g.name}</h4>
            <ul className="ui-icons-grid">
              {g.entries.map((e) => (
                <li key={e.name} className="ui-icons-cell" data-glyph={e.name}>
                  <span className="ui-icons-sizes">
                    {ICON_SIZES.map((s) => (
                      <Icon key={s} icon={e.icon} size={s} />
                    ))}
                    <Icon icon={e.icon} size={16} tone="mono" />
                  </span>
                  <span className="ui-icons-meta">
                    <span className="ui-icons-name">{e.label}</span>
                    <code className="ui-icons-code">{e.name}</code>
                    <span className="ui-icons-metaphor">{e.metaphor}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}

        <h3 className="ui-icons-h">Next to Lucide (16 and 20 px)</h3>
        <div className="ui-icons-mix">
          {[16, 20].map((s) => (
            <div key={s} className="ui-icons-mixrow">
              {LUCIDE.map((l) => (
                <Icon key={l.name} icon={l.icon} size={s as 16 | 20} />
              ))}
              {[Core.Part, Core.Extrude, Core.Fillet, Core.Hole, Core.ReferencePlane, Core.Sketch, Core.Transform].map((g, i) => (
                <Icon key={i} icon={g} size={s as 16 | 20} />
              ))}
            </div>
          ))}
        </div>

        <h3 className="ui-icons-h">Element tabs (16 px)</h3>
        <div className="ui-icons-tabs" role="tablist" aria-label="Element tabs (sample)">
          {(Object.keys(ELEMENT_KIND_ICONS) as (keyof typeof ELEMENT_KIND_ICONS)[]).map((k, i) => (
            <span key={k} role="tab" aria-selected={i === 0} className="ui-icons-tab">
              <Icon icon={ELEMENT_KIND_ICONS[k]} size={16} />
              {{ part_studio: "Component 1", assembly: "Assembly 1", drawing: "Drawing 1", bom: "BOM", scad: "main.scad", cam: "Manufacture 1", sim: "Simulation 1", canvas: "Canvas 1" }[k]}
            </span>
          ))}
        </div>

        <h3 className="ui-icons-h">Tree rows (16 px): one colour at rest, two-tone when selected; then all mono</h3>
        <div className="ui-icons-trees">
          {(["duo", "mono"] as const).map((tone) => (
            <ul key={tone} className={`ui-icons-tree${tone === "mono" ? " ui-icon-mono" : ""}`}>
              {TREE.map((r, i) => (
                <li key={i} className={`ui-row ui-row--flat${r.sub ? " is-sub" : ""}${i === 7 ? " is-selected" : ""}`}>
                  <Icon icon={r.icon} size={16} />
                  <span>{r.name}</span>
                </li>
              ))}
            </ul>
          ))}
        </div>

        <h3 className="ui-icons-h">Feature catalogue map</h3>
        <p className="ui-icons-note">
          <code>featureKindIcon(kind, operation?)</code>: extrude with operation remove shows Extrude cut; boolean follows its operation.
        </p>
        <ul className="ui-icons-catalog">
          {(Object.keys(FEATURE_KIND_ICONS) as (keyof typeof FEATURE_KIND_ICONS)[]).map((k) => (
            <li key={k}>
              <Icon icon={featureKindIcon(k)} size={16} />
              <code>{k}</code>
            </li>
          ))}
          <li>
            <Icon icon={featureKindIcon("extrude", "remove")} size={16} />
            <code>extrude, remove</code>
          </li>
          <li>
            <Icon icon={featureKindIcon("boolean", "subtract")} size={16} />
            <code>boolean, subtract</code>
          </li>
          <li>
            <Icon icon={featureKindIcon("boolean", "intersect")} size={16} />
            <code>boolean, intersect</code>
          </li>
        </ul>

        <h3 className="ui-icons-h">Glyph characters and their replacements</h3>
        <p className="ui-icons-note">
          <code>FORBIDDEN_GLYPHS</code> (ui/icons/forbidden.ts) for the check-ui guardrail: never use these as icons.
        </p>
        <ul className="ui-icons-forbidden">
          {Object.entries(GLYPH_REPLACEMENTS).map(([char, use]) => (
            <li key={char}>
              <span className="ui-icons-char" aria-hidden="true">{char}</span>
              <span>{use}</span>
            </li>
          ))}
        </ul>

        <h3 className="ui-icons-h">Keylines (96 px with the 16 px stroke weight, 24-unit grid)</h3>
        <ul className="ui-icons-zoom">
          {all.map((e) => (
            <li key={e.name} data-glyph={e.name}>
              <span className="ui-icons-keyline">
                <e.icon size={96} strokeWidth={(ICON_DEFAULTS.strokeWidth * 24) / 16} absoluteStrokeWidth={false} />
              </span>
              <code>{e.name}</code>
            </li>
          ))}
        </ul>
      </div>
    </LucideProvider>
  );
}
