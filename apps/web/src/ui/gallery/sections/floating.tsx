/**
 * FloatingPanel and RefField (plan D-9, W2): an Extrude dialog floating in a
 * stand-in canvas, built from the design system's own fields (Field,
 * Segmented, Select, NumberInput, Checkbox) as S2 and S3 will build theirs,
 * with a selection field you can fill with simulated picks, and a Fillet
 * dialog after a commit attempt (the only time a field turns red). Below, the
 * RefField states side by side. Drag a dialog by its header; double-click the
 * header to put it back. Enter means Done, Esc means Cancel.
 */
import { MousePointerClick } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { Field } from "../../components/Field";
import { FloatingPanel } from "../../components/FloatingPanel";
import { NumberInput } from "../../components/NumberInput";
import { RefField } from "../../components/RefField";
import { Segmented, type SegmentedOption } from "../../components/Segmented";
import { Select, type SelectOption } from "../../components/Select";
import { BooleanIntersect, BooleanSubtract, BooleanUnion, Extrude, Fillet, NewBody } from "../../icons/cad/core";
import demoCss from "../layout-demo/demo.css?inline";
import sectionCss from "./floating.css?inline";

export const title = "Floating panel and selection field";
export const order = 72;

interface Ref {
  ref: string;
  label: string;
}

const REGIONS: Ref[] = [
  { ref: "region:sk1:1", label: "Sketch 1 · region 1" },
  { ref: "region:sk1:2", label: "Sketch 1 · region 2" },
  { ref: "region:sk1:3", label: "Sketch 1 · region 3" },
  { ref: "face:ex1:top", label: "Top face · Extrude 1" },
];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const OPERATIONS: SegmentedOption[] = [
  { value: "new", label: "New", icon: NewBody },
  { value: "add", label: "Add", icon: BooleanUnion },
  { value: "remove", label: "Remove", icon: BooleanSubtract },
  { value: "intersect", label: "Intersect", icon: BooleanIntersect },
];

const END_TYPES: SelectOption[] = [
  { value: "blind", label: "Blind" },
  { value: "symmetric", label: "Symmetric" },
  { value: "all", label: "Through all" },
  { value: "face", label: "Up to face" },
];

function ExtrudeDemo() {
  const [open, setOpen] = useState(true);
  const [name, setName] = useState("Extrude 1");
  const [active, setActive] = useState<string | null>("regions");
  const [regions, setRegions] = useState<Ref[]>(REGIONS.slice(0, 2));
  const [upTo, setUpTo] = useState<Ref[]>([]);
  const [op, setOp] = useState("new");
  const [end, setEnd] = useState("blind");
  const [depth, setDepth] = useState<number | string>(10);
  const [opposite, setOpposite] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [last, setLast] = useState<string>("none yet");

  const pick = () => {
    const next = REGIONS.find((r) => !regions.some((x) => x.ref === r.ref) && !upTo.some((x) => x.ref === r.ref));
    if (!next) return;
    if (active === "regions") setRegions((rs) => [...rs, next]);
    if (active === "upto") setUpTo([next]);
  };

  return (
    <>
      <p className="ui-lgx-log" role="status">
        Last action: <strong>{last}</strong>
        {hover && <> · pre-highlight <strong>{hover}</strong></>}
      </p>
      <div className="ui-lgx-canvas ui-lgx-floatcanvas">
        {open ? (
          <FloatingPanel
            title={name}
            icon={Extrude}
            name={name}
            nameLabel="Feature name"
            onNameChange={(n) => {
              setName(n);
              setLast(`renamed to "${n}"`);
            }}
            typeLabel="Extrude"
            persistKey="gallery.extrude"
            onDone={() => {
              setLast("Done");
              setOpen(false);
            }}
            onCancel={() => {
              setLast("Cancel");
              setOpen(false);
            }}
            onHelp={() => setLast("Help")}
          >
            <RefField
              id="fp-entities"
              label="Regions or faces"
              required
              active={active === "regions"}
              refs={regions}
              count={plural(regions.length, "region", "regions")}
              prompt="Select regions or faces"
              onActivate={() => setActive("regions")}
              onRemove={(r) => setRegions((rs) => rs.filter((x) => x.ref !== r))}
              onChipHover={setHover}
            />
            <Field label="Operation">
              <Segmented aria-label="Operation" fullWidth value={op} onValueChange={setOp} options={OPERATIONS} />
            </Field>
            <Field label="End type">
              <Select value={end} onValueChange={setEnd} options={END_TYPES} />
            </Field>
            {end === "face" ? (
              <RefField
                label="Up to face"
                required
                active={active === "upto"}
                refs={upTo}
                prompt="Select a face"
                onActivate={() => setActive("upto")}
                onRemove={() => setUpTo([])}
                onChipHover={setHover}
              />
            ) : (
              <Field label="Depth" required>
                <NumberInput value={depth} unit="mm" min={0} onChange={(t, n) => setDepth(n ?? t)} onCommit={(t) => setLast(`depth ${t}`)} />
              </Field>
            )}
            <Checkbox label="Opposite direction" checked={opposite} onCheckedChange={setOpposite} />
          </FloatingPanel>
        ) : null}
        <div className="ui-lgx-island" role="group" aria-label="Simulated canvas">
          <Button size="sm" onClick={() => setOpen(true)}>
            Open the Extrude dialog
          </Button>
          <Button size="sm" icon={MousePointerClick} onClick={pick} disabled={!open || !active} disabledReason={open ? "Activate a selection field first" : "Open the dialog first"}>
            Pick in the canvas
          </Button>
          <span className="ui-lgx-meta">{active ? `Picks go to "${active === "regions" ? "Regions or faces" : "Up to face"}"` : "No active field"}</span>
        </div>
      </div>
    </>
  );
}

function FilletErrorDemo() {
  const [attempted, setAttempted] = useState(true);
  const [edges, setEdges] = useState<Ref[]>([]);
  const [active, setActive] = useState(false);
  const [radius, setRadius] = useState<number | string>(2);
  return (
    <div className="ui-lgx-canvas ui-lgx-floatcanvas is-short">
      <FloatingPanel
        title="Fillet 1"
        icon={Fillet}
        name="Fillet 1"
        typeLabel="Fillet"
        persistKey="gallery.fillet"
        autoFocus={false}
        onDone={() => setAttempted(true)}
        onCancel={() => {
          setAttempted(false);
          setEdges([]);
        }}
      >
        <RefField
          label="Edges or faces"
          required
          active={active}
          refs={edges}
          prompt="Select edges or faces"
          error={attempted && edges.length === 0 ? "Select at least one edge or face to fillet." : undefined}
          onActivate={() => setActive(true)}
          onRemove={(r) => setEdges((es) => es.filter((e) => e.ref !== r))}
        />
        <Field label="Radius">
          <NumberInput value={radius} unit="mm" min={0} onChange={(t, n) => setRadius(n ?? t)} />
        </Field>
      </FloatingPanel>
    </div>
  );
}

function States() {
  const two = REGIONS.slice(0, 2);
  const noop = () => {};
  return (
    <div className="ui-lgx-refstates">
      <div>
        <p className="ui-lgx-caption"><strong>Empty</strong></p>
        <RefField label="Regions or faces" required active={false} refs={[]} prompt="Select regions or faces" onActivate={noop} onRemove={noop} />
      </div>
      <div>
        <p className="ui-lgx-caption"><strong>Active, empty</strong></p>
        <RefField label="Regions or faces" required active refs={[]} prompt="Select regions or faces" onActivate={noop} onRemove={noop} />
      </div>
      <div>
        <p className="ui-lgx-caption"><strong>Filled</strong></p>
        <RefField label="Regions or faces" active={false} refs={two} count="2 regions" prompt="Select regions or faces" onActivate={noop} onRemove={noop} />
      </div>
      <div>
        <p className="ui-lgx-caption"><strong>Active, filled</strong></p>
        <RefField label="Edges" active refs={[{ ref: "edge:1", label: "Edge of Extrude 1" }, { ref: "edge:2", label: "Edge of Extrude 1" }, { ref: "edge:3", label: "Edge of Fillet 1" }]} count="3 edges" prompt="Select edges" onActivate={noop} onRemove={noop} />
      </div>
      <div>
        <p className="ui-lgx-caption"><strong>After a commit attempt</strong></p>
        <RefField label="Edges" required active={false} refs={[]} prompt="Select edges" error="Select at least one edge." onActivate={noop} onRemove={noop} />
      </div>
      <div>
        <p className="ui-lgx-caption"><strong>Read only</strong></p>
        <RefField label="Regions or faces" active={false} refs={two} count="2 regions" prompt="Select regions or faces" disabled onActivate={noop} onRemove={noop} />
      </div>
    </div>
  );
}

export default function FloatingSection() {
  return (
    <div className="ui-lgx ui-lgx-floating">
      <style>{demoCss + sectionCss}</style>
      <p className="ui-lgx-lead">
        The feature dialog floats 12 px from the canvas's top-left and never resizes it (D-9). Its header holds the icon, the name (edited in place),
        the type, Help, Done and Cancel. The active selection field (accent) takes the picks; hover a chip to pre-highlight it in the viewport.
      </p>
      <ExtrudeDemo />
      <h3 className="ui-lgx-h">After a commit attempt</h3>
      <p className="ui-lgx-lead">A selection field is neutral until the user tries to commit; only then does it say what is missing, in red with an icon.</p>
      <FilletErrorDemo />
      <h3 className="ui-lgx-h">Selection field states</h3>
      <States />
    </div>
  );
}
