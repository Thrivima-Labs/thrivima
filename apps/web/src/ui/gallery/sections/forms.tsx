/**
 * Forms (plan section 2.5): Field, Input, Textarea, NumberInput, Select,
 * Segmented, Checkbox, Toggle, Slider and InlineEdit. The state matrix forces
 * hover, focus and pressed with ForceState so one screenshot shows them all;
 * everything else is live, so try the keyboard. Switch themes in the header.
 */
import { LayoutGrid, List, Monitor, Moon, Search, Sun, SwatchBook } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Checkbox } from "../../components/Checkbox";
import { Field } from "../../components/Field";
import { FloatingPanel } from "../../components/FloatingPanel";
import { InlineEdit } from "../../components/InlineEdit";
import { Input } from "../../components/Input";
import { Kbd } from "../../components/Kbd";
import { NumberInput } from "../../components/NumberInput";
import { RadioCards } from "../../components/RadioCards";
import { Segmented, type SegmentedOption } from "../../components/Segmented";
import { Select, type SelectOption } from "../../components/Select";
import { Slider } from "../../components/Slider";
import { Textarea } from "../../components/Textarea";
import { Toggle } from "../../components/Toggle";
import { BooleanIntersect, BooleanSubtract, BooleanUnion, CircularPattern, Extrude, LinearPattern, Mirror, NewBody } from "../../icons/cad/core";
import { ForceState } from "../ForceState";
// Inlined, not imported for its side effect: production builds drop the gallery's JS but would keep a side-effect stylesheet.
import sectionCss from "./forms.css?inline";

export const title = "Forms";
export const order = 30;

type Cell = "default" | "hover" | "focus" | "active" | "disabled" | "invalid";
const CELLS: { id: Cell; label: string }[] = [
  { id: "default", label: "Default" },
  { id: "hover", label: "Hover" },
  { id: "focus", label: "Focus" },
  { id: "active", label: "Pressed" },
  { id: "disabled", label: "Disabled" },
  { id: "invalid", label: "Error" },
];

const END_TYPES: SelectOption[] = [
  { value: "blind", label: "Blind" },
  { value: "symmetric", label: "Symmetric" },
  { value: "next", label: "Up to next" },
  { value: "face", label: "Up to face" },
  { value: "all", label: "Through all" },
  { value: "vertex", label: "Up to vertex", disabled: true },
];

// A swatch means a material; the cube is kept for parts (plan 2.4: one meaning per glyph).
const MATERIALS: SelectOption[] = [
  { value: "al", label: "Aluminium 6061", icon: SwatchBook },
  { value: "steel", label: "Steel, mild", icon: SwatchBook },
  { value: "pla", label: "PLA", icon: SwatchBook },
  { value: "abs", label: "ABS", icon: SwatchBook },
];

const OPERATIONS: SegmentedOption[] = [
  { value: "new", label: "New", icon: NewBody },
  { value: "add", label: "Add", icon: BooleanUnion },
  { value: "remove", label: "Remove", icon: BooleanSubtract },
  { value: "intersect", label: "Intersect", icon: BooleanIntersect },
];

const THEMES: SegmentedOption[] = [
  { value: "system", label: "System", icon: Monitor },
  { value: "dark", label: "Graphite", icon: Moon },
  { value: "light", label: "Paper", icon: Sun },
];

const UNITS: SegmentedOption[] = [
  { value: "mm", label: "Millimetres" },
  { value: "cm", label: "Centimetres" },
  { value: "in", label: "Inches" },
];

/** Wraps a cell in ForceState for the hover, focus and pressed columns. */
function cell(c: Cell, node: ReactNode, target?: string): ReactNode {
  return c === "hover" || c === "focus" || c === "active" ? (
    <ForceState state={c} target={target}>
      {node}
    </ForceState>
  ) : (
    node
  );
}

function DemoInput({ c, ...props }: { c: Cell; placeholder?: string; defaultValue?: string; prefix?: ReactNode; label: string }) {
  return (
    <Input
      aria-label={props.label}
      placeholder={props.placeholder}
      defaultValue={props.defaultValue}
      prefix={props.prefix}
      disabled={c === "disabled"}
      invalid={c === "invalid"}
    />
  );
}

function DemoNumber({ c }: { c: Cell }) {
  const [v, setV] = useState<number | string>(c === "invalid" ? "12..5" : 10);
  return <NumberInput aria-label="Depth" value={v} unit="mm" onChange={(t, n) => setV(n ?? t)} disabled={c === "disabled"} invalid={c === "invalid"} />;
}

function DemoSelect({ c }: { c: Cell }) {
  const [v, setV] = useState(c === "invalid" ? "" : "blind");
  return <Select aria-label="End type" value={v} onValueChange={setV} options={END_TYPES} placeholder="Choose an end" disabled={c === "disabled"} invalid={c === "invalid"} />;
}

const SHORT_UNITS: SegmentedOption[] = [
  { value: "mm", label: "mm" },
  { value: "cm", label: "cm" },
  { value: "in", label: "in" },
];

function DemoSegmented({ c }: { c: Cell }) {
  const [v, setV] = useState("cm");
  return <Segmented aria-label="Units" value={v} onValueChange={setV} options={SHORT_UNITS} disabled={c === "disabled"} />;
}

function DemoChecks({ c }: { c: Cell }) {
  const [a, setA] = useState(false);
  const [b, setB] = useState(true);
  const invalid = c === "invalid";
  return (
    <div className="ui-gx-stack">
      <Checkbox label="Merge result" checked={a} onCheckedChange={setA} disabled={c === "disabled"} invalid={invalid} />
      <Checkbox label="Opposite" checked={b} onCheckedChange={setB} disabled={c === "disabled"} />
      {c === "default" && <Checkbox label="Some parts" checked="mixed" onCheckedChange={() => undefined} />}
    </div>
  );
}

function DemoToggles({ c }: { c: Cell }) {
  const [a, setA] = useState(false);
  const [b, setB] = useState(true);
  return (
    <div className="ui-gx-stack">
      <Toggle label="Grid" checked={a} onCheckedChange={setA} disabled={c === "disabled"} />
      <Toggle label="Edges" checked={b} onCheckedChange={setB} disabled={c === "disabled"} />
    </div>
  );
}

function DemoSlider({ c }: { c: Cell }) {
  const [v, setV] = useState(40);
  return <Slider aria-label="Opacity" value={v} onValueChange={setV} showValue formatValue={(n) => `${n} %`} disabled={c === "disabled"} />;
}

function DemoInlineEdit({ c }: { c: Cell }) {
  const [v, setV] = useState("Extrude 1");
  const ref = useRef<HTMLSpanElement>(null);
  // Types a duplicate name into the open editor, so the inline error shows without stealing focus on load.
  // On the next frame: the editor's input appears only after the render that opens it.
  useEffect(() => {
    if (c !== "invalid") return;
    const frame = requestAnimationFrame(() => {
      const input = ref.current?.querySelector("input");
      if (!input) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "Fillet 1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return () => cancelAnimationFrame(frame);
  }, [c]);
  if (c === "disabled") return <InlineEdit ariaLabel="Feature name" value={v} onCommit={setV} readOnly readOnlyReason="You have view access" />;
  if (c === "invalid") {
    return (
      <span ref={ref}>
        <InlineEdit ariaLabel="Feature name" value={v} onCommit={setV} editing autoFocus={false} validate={(x) => (x === "Fillet 1" ? "A feature named Fillet 1 already exists" : null)} />
      </span>
    );
  }
  return <InlineEdit ariaLabel="Feature name" value={v} onCommit={setV} />;
}

interface Row {
  name: string;
  note?: string;
  render: (c: Cell) => ReactNode | null;
}

const ROWS: Row[] = [
  { name: "Input", render: (c) => (c === "active" ? null : cell(c, <DemoInput c={c} label="Name" placeholder="Part name" defaultValue={c === "invalid" ? "Bracket/2" : undefined} />)) },
  {
    name: "Input, prefix",
    render: (c) => (c === "active" ? null : cell(c, <DemoInput c={c} label="Search features" placeholder="Search features" prefix={<Search aria-hidden />} />)),
  },
  { name: "NumberInput", note: "unit suffix", render: (c) => (c === "active" ? null : cell(c, <DemoNumber c={c} />)) },
  {
    name: "Textarea",
    render: (c) =>
      c === "active"
        ? null
        : cell(c, <Textarea aria-label="Comment" rows={2} placeholder="Add a comment" disabled={c === "disabled"} invalid={c === "invalid"} defaultValue={c === "invalid" ? "@nobody" : undefined} />),
  },
  { name: "Select", render: (c) => cell(c, <DemoSelect c={c} />) },
  { name: "Segmented", note: "hover and press: in", render: (c) => (c === "invalid" ? null : cell(c, <DemoSegmented c={c} />, c === "focus" ? '[data-value="cm"]' : '[data-value="in"]')) },
  { name: "Checkbox", render: (c) => cell(c, <DemoChecks c={c} />) },
  { name: "Toggle", render: (c) => (c === "invalid" ? null : cell(c, <DemoToggles c={c} />)) },
  { name: "Slider", render: (c) => (c === "invalid" ? null : cell(c, <DemoSlider c={c} />)) },
  { name: "InlineEdit", note: "disabled: read-only", render: (c) => (c === "active" ? null : cell(c, <DemoInlineEdit c={c} />)) },
];

function StateMatrix() {
  return (
    <div className="ui-gx-matrix" role="table" aria-label="Form controls by state">
      <div role="row" className="ui-gx-mrow ui-gx-mhead">
        <span role="columnheader" />
        {CELLS.map((c) => (
          <span role="columnheader" key={c.id}>
            {c.label}
          </span>
        ))}
      </div>
      {ROWS.map((r) => (
        <div role="row" className="ui-gx-mrow" key={r.name}>
          <span role="rowheader" className="ui-gx-mname">
            {r.name}
            {r.note && <small>{r.note}</small>}
          </span>
          {CELLS.map((c) => {
            const node = r.render(c.id);
            return (
              <span role="cell" key={c.id} className="ui-gx-mcell">
                {node ?? <span className="ui-gx-na" aria-label="Not applicable">–</span>}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function Sizes() {
  const [n, setN] = useState<number | string>(12.5);
  const [s, setS] = useState("blind");
  const [seg, setSeg] = useState("mm");
  return (
    <div className="ui-gx-sizes">
      {([24, 28, 32] as const).map((size) => (
        <div key={size} className="ui-gx-sizerow">
          <span className="ui-gx-label">{size} px</span>
          <Input size={size} aria-label={`Name, ${size}`} placeholder="Name" />
          <NumberInput size={size} aria-label={`Length, ${size}`} value={n} unit="mm" onChange={(t, v) => setN(v ?? t)} />
          <Select size={size} aria-label={`End type, ${size}`} value={s} onValueChange={setS} options={END_TYPES} />
          <Segmented size={size} aria-label={`Units, ${size}`} value={seg} onValueChange={setSeg} options={[{ value: "mm", label: "mm" }, { value: "in", label: "in" }]} />
        </div>
      ))}
    </div>
  );
}

function FieldExamples() {
  const [email, setEmail] = useState("hello@");
  const [material, setMaterial] = useState("al");
  const [units, setUnits] = useState("mm");
  const [notes, setNotes] = useState("");
  const emailError = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? undefined : "Enter an email address such as name@example.com";
  return (
    <div className="ui-gx-fields">
      <Field label="Document name" hint="Shown in the header and in the documents list.">
        <Input defaultValue="Bracket" />
      </Field>
      <Field label="Email" required error={emailError}>
        <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label="Part number" disabled hint="Only release managers can change part numbers.">
        <Input defaultValue="PRT-0042" />
      </Field>
      <Field label="Material" aside="Density 2.70 g/cm³">
        <Select value={material} onValueChange={setMaterial} options={MATERIALS} />
      </Field>
      <Field label="Units" hint="Lengths you type without a unit use this.">
        <Segmented aria-label="Units" fullWidth value={units} onValueChange={setUnits} options={UNITS} />
      </Field>
      <Field label="Release notes" hint={`${notes.length} / 500 · grows as you type`}>
        <Textarea autoGrow maxRows={6} rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What changed in this release?" />
      </Field>
    </div>
  );
}

function DialogExample() {
  const [op, setOp] = useState("new");
  const [end, setEnd] = useState("blind");
  const [depth, setDepth] = useState<string>("10 mm");
  const [draft, setDraft] = useState<number | string>(0);
  const [opposite, setOpposite] = useState(false);
  const [preview, setPreview] = useState(true);
  const [committed, setCommitted] = useState("10 mm");
  const [log, setLog] = useState("none yet");
  const depthEmpty = depth.trim() === "";
  return (
    <div className="ui-gx-dialog-row">
      {/* The real feature dialog: a FloatingPanel in a stand-in canvas, as in the Floating panel section. */}
      <div className="ui-gx-dialog-canvas">
        <FloatingPanel
          title="Extrude 1"
          icon={Extrude}
          typeLabel="Extrude"
          persistKey="gallery.forms-extrude"
          autoFocus={false}
          className="ui-gx-dialog"
          onDone={() => setLog("Done")}
          onCancel={() => setLog("Cancel")}
          onHelp={() => setLog("Help")}
        >
          <Field label="Operation" orientation="horizontal">
            <Segmented aria-label="Operation" fullWidth value={op} onValueChange={setOp} options={OPERATIONS} />
          </Field>
          <Field label="End type" orientation="horizontal">
            <Select value={end} onValueChange={setEnd} options={END_TYPES} />
          </Field>
          <Field label="Depth" orientation="horizontal" required error={depthEmpty ? "Enter a depth, such as 10 mm" : undefined}>
            <NumberInput value={depth} unit="mm" min={0} onChange={(t) => setDepth(t)} onCommit={(t) => setCommitted(t)} />
          </Field>
          <Field label="Draft angle" orientation="horizontal" hint="Alt+↑ steps by 0.1°">
            <NumberInput value={draft} unit="°" step={1} min={-89} max={89} onChange={(t, n) => setDraft(n ?? t)} />
          </Field>
          <div className="ui-gx-dialog-checks">
            <Checkbox label="Opposite direction" checked={opposite} onCheckedChange={setOpposite} />
            <Toggle label="Live preview" checked={preview} onCheckedChange={setPreview} size="sm" />
          </div>
        </FloatingPanel>
      </div>
      <dl className="ui-gx-readout">
        <div><dt>Operation</dt><dd>{op}</dd></div>
        <div><dt>End type</dt><dd>{end}</dd></div>
        <div><dt>Depth (typed)</dt><dd className="num">{depth || "–"}</dd></div>
        <div><dt>Depth (committed)</dt><dd className="num">{committed || "–"}</dd></div>
        <div><dt>Draft angle</dt><dd className="num">{String(draft)}</dd></div>
        <div><dt>Opposite</dt><dd>{opposite ? "yes" : "no"}</dd></div>
        <div><dt>Last action</dt><dd>{log}</dd></div>
        <p className="ui-gx-note">
          In Depth: <Kbd shortcut="ArrowUp" />/<Kbd shortcut="ArrowDown" /> ±1, <Kbd shortcut="Shift" /> ±10, <Kbd shortcut="Alt" /> ±0.1,{" "}
          <Kbd shortcut="PageUp" />/<Kbd shortcut="PageDown" /> ±10. <Kbd shortcut="Escape" /> reverts a changed field; <Kbd shortcut="Enter" /> or
          leaving it commits. Expressions such as <code>width / 2</code> are kept as typed.
        </p>
      </dl>
    </div>
  );
}

function SegmentedCollapse() {
  const [op, setOp] = useState("add");
  const [units, setUnits] = useState("mm");
  const [view, setView] = useState("grid");
  const [theme, setTheme] = useState("dark");
  return (
    <div className="ui-gx-collapse">
      {[340, 200, 128].map((w) => (
        <div key={w} className="ui-gx-collapse-col">
          <span className="ui-gx-label">{w} px wide</span>
          <div className="ui-gx-frame" style={{ width: w }}>
            <Segmented aria-label="Operation" fullWidth value={op} onValueChange={setOp} options={OPERATIONS} />
          </div>
          <div className="ui-gx-frame" style={{ width: w }}>
            <Segmented aria-label="Units" fullWidth value={units} onValueChange={setUnits} options={UNITS} />
          </div>
        </div>
      ))}
      <div className="ui-gx-collapse-col">
        <span className="ui-gx-label">Icon only, inline</span>
        <div className="ui-gx-inline">
          <Segmented aria-label="Layout" iconOnly value={view} onValueChange={setView} options={[{ value: "grid", label: "Grid", icon: LayoutGrid }, { value: "list", label: "List", icon: List }]} />
          <Segmented aria-label="Theme" iconOnly size={24} value={theme} onValueChange={setTheme} options={THEMES} />
          <Segmented aria-label="Theme" value={theme} onValueChange={setTheme} options={THEMES} />
        </div>
      </div>
    </div>
  );
}

function InlineEditExamples() {
  const [doc, setDoc] = useState("Bracket, rev B");
  const [feature, setFeature] = useState("Fillet 2");
  const [tab, setTab] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const taken = new Set(["Fillet 1", "Extrude 1", "Sketch 1"]);
  const commit = (what: string, set: (v: string) => void) => (v: string) => {
    set(v);
    setLog((l) => [`${what} renamed to “${v}”`, ...l].slice(0, 3));
  };
  return (
    <div className="ui-gx-inline-edits">
      <div className="ui-gx-ie-row">
        <span className="ui-gx-label">Document title, 14/600</span>
        <span className="ui-gx-doc-title">
          <InlineEdit ariaLabel="Document name" value={doc} onCommit={commit("Document", setDoc)} maxLength={120} />
        </span>
      </div>
      <div className="ui-gx-ie-row">
        <span className="ui-gx-label">Tree row, 12 px, unique</span>
        <span className="ui-gx-tree-row">
          <InlineEdit ariaLabel="Feature name" value={feature} onCommit={commit("Feature", setFeature)} validate={(v) => (taken.has(v) ? `A feature named ${v} already exists` : null)} />
        </span>
      </div>
      <div className="ui-gx-ie-row">
        <span className="ui-gx-label">Empty, with placeholder</span>
        <span>
          <InlineEdit ariaLabel="Tab name" value={tab} placeholder="Name this tab" allowEmpty onCommit={commit("Tab", setTab)} />
        </span>
      </div>
      <p className="ui-gx-note" aria-live="polite">
        {log.length ? log.join(" · ") : "Click a name, or Tab to it and press F2 or Enter. Enter or leaving commits; Esc reverts."}
      </p>
    </div>
  );
}

function RadioCardsExamples() {
  const [keep, setKeep] = useState<string | null>("branch");
  const [pattern, setPattern] = useState<string | null>("linear");
  return (
    <div className="ui-gx-radio">
      <div className="ui-gx-panel">
        <RadioCards
          label="Keep which depth? Extrude 1 · Component 1"
          value={keep}
          onValueChange={setKeep}
          options={[
            { value: "main", label: "Main's value", description: "Changed by Ada Lovelace · 2 hours ago", meta: "10 mm" },
            { value: "branch", label: "This branch's value", description: "Changed by you · 5 min ago", meta: "12 mm" },
            { value: "original", label: "The original value", description: "Before either change", meta: "8 mm" },
            { value: "both", label: "Keep both as a configuration", disabled: true, disabledReason: "Configurations can't hold a sketch dimension yet", meta: "—" },
          ]}
        />
      </div>
      <div className="ui-gx-panel">
        <RadioCards
          label="Pattern type"
          layout="grid"
          columns={3}
          value={pattern}
          onValueChange={setPattern}
          options={[
            { value: "linear", label: "Linear", description: "Copies along a direction", icon: LinearPattern },
            { value: "circular", label: "Circular", description: "Copies round an axis", icon: CircularPattern },
            { value: "mirror", label: "Mirror", description: "One copy across a plane", icon: Mirror },
          ]}
        />
        <p className="ui-gx-note">One Tab stop; arrow keys move and choose. The chosen card is outlined, tinted and its mark filled, so the state never rests on colour.</p>
      </div>
    </div>
  );
}

export default function FormsSection() {
  return (
    <div className="ui-gx">
      <style>{sectionCss}</style>
      <p className="ui-gx-intro">
        Every control is live. The Hover, Focus and Pressed columns are forced so one screenshot holds every state; disabled controls
        explain themselves in their Field hint or tooltip.
      </p>
      <h3 className="ui-gx-h">States</h3>
      <StateMatrix />
      <h3 className="ui-gx-h">Sizes: 24, 28 (default) and 32 px</h3>
      <Sizes />
      <h3 className="ui-gx-h">Field: label, hint, error, required, disabled</h3>
      <FieldExamples />
      <h3 className="ui-gx-h">Horizontal fields, as in the feature dialog</h3>
      <DialogExample />
      <h3 className="ui-gx-h">Segmented: never wraps; drops the icons beside labels, then shows icons alone, then falls back to a Select</h3>
      <SegmentedCollapse />
      <h3 className="ui-gx-h">InlineEdit</h3>
      <InlineEditExamples />
      <h3 className="ui-gx-h">RadioCards: choices with a description or a value (conflicts, mate types)</h3>
      <RadioCardsExamples />
    </div>
  );
}
