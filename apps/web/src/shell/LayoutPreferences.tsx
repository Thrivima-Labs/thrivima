/**
 * Preferences → Layout: ready-made CAD Workspaces and Classic Layouts, the
 * toolbar presentation and label placement settings behind them, ribbon
 * section visibility toggles, and the My tools bar (which tools, in what
 * order). Changes apply at once, like the theme. Nothing here changes what a
 * tool does: it only arranges the bars (screenLayout.ts).
 */
import { ArrowDown, ArrowUp, GripVertical, Plus, Search, X } from "lucide-react";
import { type DragEvent, useMemo, useState } from "react";
import { phrase } from "../i18n";
import { type Command, Field, IconButton, Input, RadioCards, Segmented, Toggle, useCommandList } from "../ui";
import { type Density, setDensity, useDensity } from "../ui/layout/density";
import {
  ALL_RIBBON_SECTIONS,
  applyTemplate,
  changeElementTabs,
  changeLabelStyle,
  changeLayout,
  changeMyTools,
  changeToolbarStyle,
  isVertical,
  TEMPLATES,
  toggleRibbonSection,
  type LabelStyle,
  type RibbonSectionId,
  type TemplateId,
  type ToolbarPlace,
  type ToolbarStyle,
  useScreenLayout,
} from "../ui/layout/screenLayout";
import { RIBBON_SECTION_META } from "../ui/layout/workspaceRibbon";

const RIBBON_TEMPLATE_IDS = new Set<TemplateId>(["atelier", "solidcraft", "fusion", "surface", "maker"]);

/** A tiny schematic drawing of the layout: optional section tabs, toolbar, features, model, panels. */
function Thumb({ id }: { id: TemplateId }) {
  const hasTabs = RIBBON_TEMPLATE_IDS.has(id);
  return (
    <span className="sh-layout-thumb" data-t={id} aria-hidden="true">
      {hasTabs && (
        <span className="t-tabs">
          <i />
          <i />
          <i />
        </span>
      )}
      <span className="t-bar" />
      <span className="t-tree" />
      <span className="t-view" />
      <span className="t-dock" />
    </span>
  );
}

const PLACES: { value: ToolbarPlace; label: string }[] = [
  { value: "top", label: "Top" },
  { value: "bottom", label: "Bottom" },
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
];

const TOOLBAR_STYLES: { value: ToolbarStyle; label: string }[] = [
  { value: "bar", label: "Intent Bar" },
  { value: "ribbon", label: "Section Ribbon" },
  { value: "pill", label: "Floating Pill" },
];

const LABEL_STYLES: { value: LabelStyle; label: string }[] = [
  { value: "beside", label: "Beside icon" },
  { value: "under", label: "Under icon" },
  { value: "none", label: "Icons only" },
];

const WORKSPACE_TEMPLATES = TEMPLATES.filter((t) => t.category === "workspace");
const CLASSIC_TEMPLATES = TEMPLATES.filter((t) => t.category === "classic");

/** Tools that can sit on a bar: they have a glyph and do something in the model. */
const isTool = (c: Command) => !!c.icon && !["settings", "help"].includes(c.group) && !c.params;

export function LayoutPreferences() {
  const layout = useScreenLayout();
  const density = useDensity();
  const vertical = isVertical(layout.toolbar);
  const selectedTemplate = layout.template === "custom" ? null : layout.template;
  const effectiveLabelStyle: LabelStyle = vertical ? "none" : layout.labelStyle;

  return (
    <section className="sh-prefs-section" aria-labelledby="sh-prefs-layout">
      <h3 id="sh-prefs-layout" className="sh-prefs-title">
        {phrase("Layout")}
      </h3>

      <div className="sh-layout-group">
        <h4 className="sh-layout-group-title">{phrase("CAD Workspaces")}</h4>
        <RadioCards
          label="CAD Workspaces"
          hideLabel
          name="sh-screen-layout"
          className="sh-layout-cards"
          value={selectedTemplate}
          onValueChange={(v) => applyTemplate(v as TemplateId)}
          options={WORKSPACE_TEMPLATES.map((t) => ({
            value: t.id,
            label: t.name,
            description: t.description,
            meta: <Thumb id={t.id} />,
          }))}
        />
      </div>

      <div className="sh-layout-group">
        <h4 className="sh-layout-group-title">{phrase("Classic Layouts")}</h4>
        <RadioCards
          label="Classic Layouts"
          hideLabel
          name="sh-screen-layout"
          className="sh-layout-cards"
          value={selectedTemplate}
          onValueChange={(v) => applyTemplate(v as TemplateId)}
          options={CLASSIC_TEMPLATES.map((t) => ({
            value: t.id,
            label: t.name,
            description: t.description,
            meta: <Thumb id={t.id} />,
          }))}
        />
      </div>

      <p className="sh-prefs-note" role="status">
        {layout.template === "custom"
          ? "Your own layout. Pick a workspace or classic template above to start again from it."
          : "Every template uses the exact same CAD commands; fine-tune the presentation below."}{" "}
        Drag the grip at the start of the toolbar to move it to any edge.
      </p>

      <Field label="Toolbar style" hint="Section Ribbon groups tools under familiar tabs; Floating Pill maximizes viewport space.">
        <Segmented
          aria-label={phrase("Toolbar style")}
          value={layout.toolbarStyle}
          onValueChange={(v) => changeToolbarStyle(v as ToolbarStyle)}
          options={TOOLBAR_STYLES}
        />
      </Field>

      <Field
        label="Tool labels"
        hint={
          vertical
            ? "A toolbar down a side always shows icons; every name is in its tooltip."
            : "Place names beside icons, under icons like classic CAD tiles, or hide them for a pure icon bar."
        }
      >
        <Segmented
          aria-label={phrase("Tool labels")}
          value={effectiveLabelStyle}
          disabled={vertical}
          onValueChange={(v) => changeLabelStyle(v as LabelStyle)}
          options={LABEL_STYLES}
        />
      </Field>

      {layout.toolbarStyle === "ribbon" && (
        <Field label="Ribbon sections" hint="Choose which tabs appear in your Section Ribbon (at least one stays visible).">
          <div className="sh-ribbon-sections" role="group" aria-label={phrase("Visible ribbon sections")}>
            {ALL_RIBBON_SECTIONS.map((secId: RibbonSectionId) => {
              const active = layout.visibleSections.includes(secId);
              const onlyOne = active && layout.visibleSections.length <= 1;
              const meta = RIBBON_SECTION_META[secId];
              return (
                <button
                  key={secId}
                  type="button"
                  className="sh-section-pill"
                  aria-pressed={active}
                  disabled={onlyOne}
                  title={phrase(meta.description)}
                  onClick={() => toggleRibbonSection(secId)}
                >
                  {phrase(meta.label)}
                </button>
              );
            })}
          </div>
        </Field>
      )}

      <Field label="Density" hint="Compact gives every bar and row back 4 to 8 px: for a laptop, or a long feature list.">
        <Segmented
          aria-label={phrase("Density")}
          value={density}
          onValueChange={(v) => setDensity(v as Density)}
          options={[
            { value: "comfortable", label: "Comfortable" },
            { value: "compact", label: "Compact" },
          ]}
        />
      </Field>

      <Field label="Toolbar">
        <Segmented
          aria-label={phrase("Toolbar position")}
          value={layout.toolbar}
          onValueChange={(v) => changeLayout({ toolbar: v as ToolbarPlace })}
          options={PLACES}
        />
      </Field>

      <Field label="Panels">
        <Segmented
          aria-label={phrase("Panel sides")}
          value={layout.mirrored ? "mirrored" : "standard"}
          onValueChange={(v) => changeLayout({ mirrored: v === "mirrored" })}
          options={[
            { value: "standard", label: "Features left, panels right" },
            { value: "mirrored", label: "Features right, panels left" },
          ]}
        />
      </Field>

      <Toggle
        checked={layout.compact}
        onCheckedChange={(on) => changeLayout({ compact: on })}
        label="Compact toolbar"
        description="A slimmer toolbar on desktop screens."
        labelPosition="start"
      />
      <Toggle
        checked={layout.elementTabs === "strip"}
        onCheckedChange={(on) => changeElementTabs(on ? "strip" : "navigator")}
        label="Element tabs along the bottom"
        description="The classic strip of tabs under the model, in place of the Document list in the left panel."
        labelPosition="start"
      />
      <MyToolsEditor />
    </section>
  );
}

/** Which tools the My tools bar holds, in order: add from a search, drag (or arrow buttons) to reorder, remove. */
function MyToolsEditor() {
  const { myTools } = useScreenLayout();
  const all = useCommandList(isTool);
  const [q, setQ] = useState("");
  const [dragging, setDragging] = useState<number | null>(null);
  const byId = useMemo(() => new Map(all.map((c) => [c.id, c])), [all]);
  const ids = myTools.ids;
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length
    ? all.filter((c) => !ids.includes(c.id) && words.every((w) => `${c.label} ${(c.keywords ?? []).join(" ")}`.toLowerCase().includes(w))).slice(0, 8)
    : [];
  const move = (from: number, to: number) => {
    if (to < 0 || to >= ids.length || from === to) return;
    const next = [...ids];
    const [it] = next.splice(from, 1);
    next.splice(to, 0, it);
    changeMyTools({ ids: next });
  };
  const add = (id: string) => {
    changeMyTools({ ids: [...ids, id], show: true });
    setQ("");
  };
  return (
    <div className="sh-mytools">
      <Toggle
        checked={myTools.show}
        onCheckedChange={(on) => changeMyTools({ show: on })}
        label="My tools bar"
        description="Your own bar of the tools you use most, floating over the model. Drag it by its grip."
        labelPosition="start"
      />
      {ids.length > 0 && (
        <ol className="sh-mytools-list" aria-label={phrase("My tools, in order")}>
          {ids.map((id, i) => {
            const c = byId.get(id);
            const Icon = c?.icon;
            return (
              <li
                key={id}
                className={`sh-mytools-row${dragging === i ? " is-dragging" : ""}`}
                draggable
                onDragStart={(e: DragEvent) => {
                  setDragging(i);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragging != null && dragging !== i) {
                    move(dragging, i);
                    setDragging(i);
                  }
                }}
                onDragEnd={() => setDragging(null)}
              >
                <GripVertical size={14} className="sh-mytools-grip" aria-hidden="true" />
                {Icon ? <Icon size={16} aria-hidden="true" /> : <span className="sh-mytools-noicon" />}
                {/* A tool of another mode (Sketch, Drawing) is kept and shows when that mode is open. */}
                <span className="sh-mytools-label">{c?.label ?? id}</span>
                {!c && <span className="sh-mytools-away">{phrase("in another mode")}</span>}
                <IconButton size={24} icon={ArrowUp} label={`Move ${c?.label ?? id} up`} disabled={i === 0} disabledReason="Already first." onClick={() => move(i, i - 1)} />
                <IconButton size={24} icon={ArrowDown} label={`Move ${c?.label ?? id} down`} disabled={i === ids.length - 1} disabledReason="Already last." onClick={() => move(i, i + 1)} />
                <IconButton size={24} icon={X} label={`Remove ${c?.label ?? id}`} onClick={() => changeMyTools({ ids: ids.filter((x) => x !== id) })} />
              </li>
            );
          })}
        </ol>
      )}
      <Field label="Add a tool" hint={ids.length >= 24 ? "The bar holds 24 tools." : "Tools of the tab that is open: open a sketch or a drawing to add their tools."}>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={phrase("Search tools: fillet, hole, measure…")} prefix={<Search size={16} aria-hidden="true" />} disabled={ids.length >= 24} />
      </Field>
      {found.length > 0 && (
        <ul className="sh-mytools-found" aria-label={phrase("Matching tools")}>
          {found.map((c) => {
            const Icon = c.icon!;
            return (
              <li key={c.id}>
                <button type="button" className="sh-mytools-add" onClick={() => add(c.id)}>
                  <Icon size={16} aria-hidden="true" />
                  <span>{c.label}</span>
                  <Plus size={14} aria-hidden="true" className="sh-mytools-plus" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {words.length > 0 && !found.length && <p className="sh-prefs-note">No tool here matches "{q}".</p>}
    </div>
  );
}
