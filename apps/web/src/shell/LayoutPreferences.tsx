/**
 * Preferences → Layout: five ready-made screen layouts, the settings behind
 * them for a layout of one's own, and the My tools bar (which tools, in what
 * order). Changes apply at once, like the theme. Nothing here changes what a
 * tool does: it only moves the bars (screenLayout.ts).
 */
import { phrase } from "../i18n";
import { ArrowDown, ArrowUp, GripVertical, Plus, Search, X } from "lucide-react";
import { type DragEvent, useMemo, useState } from "react";
import { type Command, Field, IconButton, Input, RadioCards, Segmented, Toggle, useCommandList } from "../ui";
import {
  applyTemplate,
  changeElementTabs,
  changeLayout,
  changeMyTools,
  isVertical,
  TEMPLATES,
  type TemplateId,
  type ToolbarPlace,
  useScreenLayout,
} from "../ui/layout/screenLayout";
import { type Density, setDensity, useDensity } from "../ui/layout/density";

/** A tiny drawing of the layout: toolbar, features, model, panels. */
function Thumb({ id }: { id: TemplateId }) {
  return (
    <span className="sh-layout-thumb" data-t={id} aria-hidden="true">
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

/** Tools that can sit on a bar: they have a glyph and do something in the model. */
const isTool = (c: Command) => !!c.icon && !["settings", "help"].includes(c.group) && !c.params;

export function LayoutPreferences() {
  const layout = useScreenLayout();
  const density = useDensity();
  const vertical = isVertical(layout.toolbar);
  return (
    <section className="sh-prefs-section" aria-labelledby="sh-prefs-layout">
      <h3 id="sh-prefs-layout" className="sh-prefs-title">
        {phrase("Layout")}
      </h3>
      <RadioCards
        label="Screen layout"
        className="sh-layout-cards"
        value={layout.template === "custom" ? null : layout.template}
        onValueChange={(v) => applyTemplate(v as TemplateId)}
        options={TEMPLATES.map((t) => ({ value: t.id, label: t.name, description: t.description, meta: <Thumb id={t.id} /> }))}
      />
      <p className="sh-prefs-note" role="status">
        {layout.template === "custom" ? "Your own layout. Pick a template above to start again from it." : "Fine-tune it below; a change makes it your own layout."} Drag the grip at the start of the toolbar to move it to any edge.
      </p>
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
        <Segmented aria-label={phrase("Toolbar position")} value={layout.toolbar} onValueChange={(v) => changeLayout({ toolbar: v as ToolbarPlace })} options={PLACES} />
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
        checked={layout.iconsOnly || vertical}
        disabled={vertical}
        onCheckedChange={(on) => changeLayout({ iconsOnly: on })}
        label="Icons only"
        description={vertical ? "A toolbar down a side always shows icons; every name is in its tooltip." : "Tools without their names; every name is in its tooltip."}
        labelPosition="start"
      />
      <Toggle checked={layout.compact} onCheckedChange={(on) => changeLayout({ compact: on })} label="Compact toolbar" description="A slimmer toolbar on desktop screens." labelPosition="start" />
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
