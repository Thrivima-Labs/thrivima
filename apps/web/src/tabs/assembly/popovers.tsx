/**
 * The assembly toolbar's small panels: Insert (search, part glyphs and sizes;
 * plan 4.9 task 8, UX-E), Relation and Explode step. Cancel and Esc create
 * nothing (DT-7).
 */
import { phrase } from "../../i18n";
import { instanceBaseName } from "@graphicad/ai-core";
import { Activity, Boxes, Egg, FileUp, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RegenResult } from "../../partstudio/regen";
import { Button, Checkbox, Field, Input, NumberInput, Popover, Segmented, Select, ToolbarButton, type IconComponent } from "../../ui";
import { Part } from "../../ui/icons/cad/core";
import { ExplodeStep, InsertPart, RelationBelt, RelationGear, RelationLinear, RelationRackPinion, RelationScrew } from "../icons";
import { offWhen } from "../offWhen";
import { boxOf, boxSize, IDENT, type Relation } from "./model";
import { cachedThumbnail, paintThumbnail } from "./partThumbnail";

/** "120 × 80 × 10 mm": a part's overall size (UX-E). */
export function formatSize(size: readonly number[], units: "mm" | "in" = "mm"): string {
  const f = new Intl.NumberFormat("en", { maximumFractionDigits: units === "in" ? 2 : 1 });
  const v = size.map((x) => f.format(units === "in" ? x / 25.4 : x));
  // check-ui-allow glyph-icon: the multiplication sign between dimensions, not an icon
  return `${v.join(" × ")} ${units}`;
}

export interface InsertPopoverProps {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  compact: boolean;
  disabledReason: string | null;
  partTabs: { id: string; name: string }[];
  parts: Record<string, RegenResult>;
  load: (tab: string) => Promise<void>;
  onInsert: (tab: string, part: string, name: string) => void;
  units: "mm" | "in";
  /** Insert from file…: a STEP or IGES file's parts, placed as in the file. */
  onInsertFile?: () => void;
  /** Why Insert from file… is off (no server). */
  insertFileReason?: string | null;
  /** Other insert sources (insertSources.ts): the standard parts library. */
  sources?: { id: string; label: string; icon: IconComponent; reason: string | null; open: () => void }[];
  /** This document's other assemblies, insertable as sub-assemblies; `reason` says why one can't go in (it contains this one). */
  subassemblies?: { id: string; name: string; reason: string | null }[];
  onInsertSubassembly?: (tab: string, name: string) => void;
}

/** Insert: every Component's solid parts, searchable, with a picture and their sizes; anchored to the toolbar button. */
export function InsertPopover({ open, onOpenChange, compact, disabledReason, partTabs, parts, load, onInsert, units, onInsertFile, insertFileReason, sources, subassemblies, onInsertSubassembly }: InsertPopoverProps) {
  const [query, setQuery] = useState("");
  const button = (
    <ToolbarButton label="Insert" icon={InsertPart} compact={compact} stopKey="insert" description="Insert a part from a Component" {...offWhen(disabledReason)} pressed={open} />
  );
  if (disabledReason != null) return button;
  return (
    <Popover open={open} onOpenChange={(o) => (onOpenChange(o), o || setQuery(""))} label="Insert part" className="dt-insert" trigger={button}
      // An empty assembly opens it as the tab appears, while the tab moves focus into place: only a click outside, Esc or Close dismiss it.
      onFocusOutside={(e) => e.preventDefault()}>
      <div className="dt-insert-body">
        <h3 className="dt-insert-title">{phrase("Insert part")}</h3>
        <Input size={28} prefix={<Search size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />} placeholder={phrase("Search parts")} aria-label={phrase("Search parts")}
          value={query} onChange={(e) => setQuery(e.target.value)} data-autofocus autoFocus />
        {/* Only the lists scroll. Inside the scroller the full-width part buttons draw their focus ring inset, or its edges would clip it. */}
        <div className="dt-insert-lists ui-focus-inset">
          {partTabs.map((t) => (
            <InsertList key={t.id} tabId={t.id} tabName={t.name} result={parts[t.id]} load={load} onInsert={onInsert} query={query} units={units} />
          ))}
          {!partTabs.length && <p className="dt-note">{phrase("Add a Component and model a part first.")}</p>}
          {!!subassemblies?.length && onInsertSubassembly && (() => {
            const q = query.trim().toLowerCase();
            const shown = q ? subassemblies.filter((a) => a.name.toLowerCase().includes(q)) : subassemblies;
            return shown.length ? (
              <section className="dt-insert-group" aria-label={phrase("Sub-assemblies")}>
                <h4>{phrase("Sub-assemblies")}</h4>
                {shown.map((a) => (
                  <Button key={a.id} size="md" variant="ghost" className="dt-insert-part dt-insert-subassembly" aria-label={`${a.name} (sub-assembly)`} data-subassembly={a.id}
                    {...offWhen(a.reason)} onClick={() => onInsertSubassembly(a.id, a.name)}>
                    <span className="dt-insert-thumb" data-thumb="glyph" aria-hidden="true"><Boxes size={18} strokeWidth={1.75} absoluteStrokeWidth /></span>
                    <span className="dt-insert-name ui-truncate">{a.name}</span>
                    <span className="dt-insert-size">{phrase("Moves as one")}</span>
                  </Button>
                ))}
              </section>
            ) : null;
          })()}
        </div>
        <div className="dt-popover-actions">
          {sources?.map((src) => (
            <Button key={src.id} size="md" variant="secondary" icon={src.icon} {...offWhen(src.reason)} onClick={() => (onOpenChange(false), src.open())}>
              {src.label}
            </Button>
          ))}
          {onInsertFile && (
            <Button size="md" variant="secondary" icon={FileUp} {...offWhen(insertFileReason ?? null)} onClick={() => (onOpenChange(false), onInsertFile())}>
              {phrase("Insert from file…")}
            </Button>
          )}
          <Button size="md" variant="ghost" onClick={() => onOpenChange(false)}>{phrase("Close")}</Button>
        </div>
      </div>
    </Popover>
  );
}

function InsertList({ tabId, tabName, result, load, onInsert, query, units }: {
  tabId: string; tabName: string; result?: RegenResult; load: (tab: string) => Promise<void>; onInsert: (tab: string, part: string, name: string) => void; query: string; units: "mm" | "in";
}) {
  useEffect(() => {
    if (!result) void load(tabId).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const solids = useMemo(() => (result?.bodies ?? []).filter((b) => b.kind !== "surface"), [result]);
  const q = query.trim().toLowerCase();
  const shown = q ? solids.filter((b) => `${b.name ?? ""} ${tabName}`.toLowerCase().includes(q)) : solids;
  if (q && result && !shown.length) return null;
  return (
    <section className="dt-insert-group" aria-label={tabName}>
      <h4>{tabName}</h4>
      {!result && <p className="dt-note">{phrase("Finding parts…")}</p>}
      {result?.offline && <p className="dt-note">{result.message}</p>}
      {result && !result.offline && !solids.length && <p className="dt-note">{phrase("No solid parts yet. Model a solid in")} {tabName} first.</p>}
      {shown.map((b) => {
        const box = boxOf(b.positions, IDENT);
        const size = box ? formatSize(boxSize(box), units) : "";
        const sizeId = `dt-size-${tabId}-${b.id}`;
        return (
          <Button key={b.id} size="md" variant="ghost" className="dt-insert-part" aria-label={b.name ?? "Unnamed part"} aria-describedby={size ? sizeId : undefined}
            onClick={() => onInsert(tabId, b.id, instanceBaseName(b.name, tabName, solids.length))}>
            <PartThumb id={`${tabId}:${b.id}`} positions={b.positions} indices={b.indices} />
            <span className="dt-insert-name ui-truncate">{b.name ?? "Unnamed part"}</span>
            {size && <span className="dt-insert-size num" id={sizeId}>{size}</span>}
          </Button>
        );
      })}
    </section>
  );
}

const THUMB_PX = 32;

/**
 * A part's picture (partThumbnail.ts), in the part colour of the current
 * theme. It is painted just after the list shows, so opening Insert never
 * waits for it; until then, and for parts too big to paint, the part glyph
 * holds its place at the same size. Decorative: the button names the part.
 */
function PartThumb({ id, positions, indices }: { id: string; positions: Float32Array; indices?: Uint32Array }) {
  const ref = useRef<HTMLSpanElement>(null);
  // Geometry and colour are in the key, so an edited part or a theme switch paints again.
  const geo = `${id}:${positions.length}:${positions[0] ?? 0}:${positions[positions.length - 1] ?? 0}`;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const colour = getComputedStyle(el).getPropertyValue("--part-default").trim() || getComputedStyle(el).color;
    const key = `${geo}:${colour}`;
    const hit = cachedThumbnail(key);
    if (hit) return setUrl(hit);
    setUrl(null);
    const t = setTimeout(() => setUrl(paintThumbnail(key, positions, indices, THUMB_PX, colour)), 0);
    return () => clearTimeout(t);
    // The key stands for positions and indices; the list mounts on each open, so a theme switch is read then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geo]);
  return (
    <span ref={ref} className="dt-insert-thumb" data-thumb={url ? "picture" : "glyph"} aria-hidden="true">
      {url ? <img src={url} alt="" width={THUMB_PX} height={THUMB_PX} draggable={false} /> : <Part size={18} strokeWidth={1.75} absoluteStrokeWidth />}
    </span>
  );
}

export const RELATION_KINDS: { id: string; label: string; icon: typeof RelationGear | IconComponent }[] = [
  { id: "gear", label: "Gear", icon: RelationGear },
  { id: "belt", label: "Belt or chain", icon: RelationBelt },
  { id: "rack_pinion", label: "Rack and pinion", icon: RelationRackPinion },
  { id: "screw", label: "Screw", icon: RelationScrew },
  { id: "linear", label: "Linear", icon: RelationLinear },
  { id: "planetary", label: "Planetary gear", icon: RelationGear },
  { id: "cycloidal", label: "Cycloidal drive", icon: RelationGear },
  { id: "geneva", label: "Geneva drive", icon: RelationGear },
  { id: "cam", label: "Cam", icon: Egg },
  { id: "motion_link", label: "Motion link (recorded)", icon: Activity },
];
/** What each relation asks for, and the value it starts from. */
const RELATION_FIELD: Record<string, { key: "ratio" | "distance_per_rev" | "pitch" | "slots"; label: string; unit?: string; value: number; hint: string }> = {
  gear: { key: "ratio", label: "Gear ratio", value: 0.5, hint: "Turns of B for one turn of A: teeth on A divided by teeth on B." },
  belt: { key: "ratio", label: "Ratio", value: 0.5, hint: "Turns of the driven pulley for one turn of the driver." },
  rack_pinion: { key: "distance_per_rev", label: "Travel per revolution", unit: "mm", value: 62.83, hint: "How far the rack moves for one turn of the pinion." },
  screw: { key: "pitch", label: "Pitch", unit: "mm", value: 1.5, hint: "Travel per turn of the screw." },
  linear: { key: "ratio", label: "Ratio", value: 1, hint: "Motion of B for each unit of motion of A." },
  planetary: { key: "ratio", label: "", value: 1, hint: "" },
  cycloidal: { key: "ratio", label: "", value: 1, hint: "" },
  geneva: { key: "slots", label: "Slots", value: 6, hint: "Slots on the Geneva wheel (3 or more): B advances 360°/slots per turn of A." },
  cam: { key: "ratio", label: "", value: 1, hint: "" },
  motion_link: { key: "ratio", label: "", value: 1, hint: "" },
};

/** What the Cam choice asks for: the profile sketch (on the cam's Component) and how the follower moves. */
export interface CamChoice {
  sketches: (driver: string) => { id: string; name: string }[];
  onCreate: (spec: { driver: string; follower: string; sketch: string; followerType: "translating" | "rotating"; armLength?: number }) => void;
  /** Saved animations to record a motion link from, and making one from them. */
  animations: { id: string; name: string }[];
  onLink: (driver: string, follower: string, animation: string) => void;
}

/** Relation: a kind, the two mates it links and its one value; Cancel and Esc create nothing (DT-7). */
export function RelationPopover({ compact, disabledReason, mates, onCreate, cam }: {
  compact: boolean; disabledReason: string | null; mates: { id: string; name: string; kind?: string }[]; onCreate: (kind: Relation["kind"], a: string, b: string | undefined, reverse: boolean) => void;
  cam?: CamChoice;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState("gear");
  const field = RELATION_FIELD[kind];
  const [value, setValue] = useState<number | null>(field.value);
  const [a, setA] = useState<string>("");
  const [b, setB] = useState<string>("");
  // Belts (F25): the ratio comes from the pulleys' tooth counts. Gears in mesh turn opposite ways, belts the same way.
  const [teeth, setTeeth] = useState<[number | null, number | null]>([20, 40]);
  const [opposite, setOpposite] = useState(true);
  const [sketch, setSketch] = useState("");
  const [rocker, setRocker] = useState(false);
  const [arm, setArm] = useState<number | null>(30);
  const belt = kind === "belt";
  const isCam = kind === "cam";
  const isLink = kind === "motion_link";
  const isPlanetary = kind === "planetary";
  const isCycloidal = kind === "cycloidal";
  const [anim, setAnim] = useState("");
  const [phase, setPhase] = useState<number | null>(0);
  const [sunTeeth, setSunTeeth] = useState<number | null>(18);
  const [ringTeeth, setRingTeeth] = useState<number | null>(54);
  const [planetTeeth, setPlanetTeeth] = useState<number | null>(null);
  const [ringMate, setRingMate] = useState("__held");
  const [pins, setPins] = useState<number | null>(11);
  const [lobes, setLobes] = useState<number | null>(10);
  const [discMate, setDiscMate] = useState("__none");
  const sketches = isCam && a && cam ? cam.sketches(a) : [];
  const button = <ToolbarButton label="Relation" icon={RelationGear} compact={compact} caret stopKey="relation" description="Link the motion of two mates" {...offWhen(disabledReason)} />;
  if (disabledReason != null) return button;
  const needsB = kind !== "screw";
  const isGeneva = kind === "geneva";
  const beltRatio = teeth[0] && teeth[1] ? teeth[0] / teeth[1] : null;
  const camReason = !isCam ? null
    : !a ? "Choose the revolute that turns the cam" : !b || b === a ? "Choose the follower's joint" : !sketch ? "Choose the profile sketch on the cam's Component"
    : rocker && !(arm && arm > 0) ? "Enter the rocker's arm length" : null;
  const linkReason = !isLink ? null : !a ? "Choose the driving joint" : !b || b === a ? "Choose the joint that follows" : !anim ? "Choose a saved animation with both joints in it" : null;
  const genevaReason = !isGeneva ? null : (value == null || !Number.isInteger(value) || value < 3) ? "Enter 3 or more slots" : !a ? "Choose the driving crank (A)" : !b || b === a ? "Choose the Geneva wheel (B)" : null;
  const planetaryReason = !isPlanetary ? null
    : !a ? "Choose the sun mate (A)" : !b || b === a ? "Choose the carrier mate (B)"
    : sunTeeth == null || !Number.isInteger(sunTeeth) || sunTeeth < 4 ? "Enter at least 4 sun teeth"
    : ringTeeth == null || !Number.isInteger(ringTeeth) || ringTeeth < 8 ? "Enter at least 8 ring teeth" : null;
  const cycloidalReason = !isCycloidal ? null
    : !a ? "Choose the input eccentric mate (A)" : !b || b === a ? "Choose the output flange mate (B)"
    : pins == null || !Number.isInteger(pins) || pins < 3 ? "Enter at least 3 pins"
    : lobes == null || !Number.isInteger(lobes) || lobes < 2 ? "Enter at least 2 lobes"
    : pins <= lobes ? "Pins must exceed lobes" : null;
  const reason = isLink ? linkReason : isCam ? camReason : isGeneva ? genevaReason : isPlanetary ? planetaryReason : isCycloidal ? cycloidalReason : belt && !beltRatio ? "Enter both pulleys' tooth counts" : !belt && (value == null || value === 0) ? "Enter a value other than 0" : !a ? "Choose the driving mate" : needsB && (!b || b === a) ? "Choose a second, different mate" : null;
  const submit = () => {
    if (reason) return;
    if (isLink && cam) {
      cam.onLink(a, b, anim);
      setOpen(false);
      return;
    }
    if (isCam && cam) {
      cam.onCreate({ driver: a, follower: b, sketch, followerType: rocker ? "rotating" : "translating", ...(rocker ? { armLength: arm! } : {}) });
      setOpen(false);
      return;
    }
    const ring = ringMate && ringMate !== "__held" ? ringMate : "";
    const disc = discMate && discMate !== "__none" ? discMate : "";
    onCreate(
      belt ? { type: "belt", ratio: beltRatio!, teeth: [teeth[0]!, teeth[1]!] }
        : isPlanetary ? {
          type: "planetary",
          sun_teeth: Math.round(sunTeeth!),
          ring_teeth: Math.round(ringTeeth!),
          ...(ring ? { ring } : {}),
          ...(planetTeeth && planetTeeth > 0 ? { planet_teeth: Math.round(planetTeeth) } : {}),
        }
        : isCycloidal ? {
          type: "cycloidal",
          pins: Math.round(pins!),
          lobes: Math.round(lobes!),
          ...(disc ? { disc } : {}),
        }
        : isGeneva ? { type: "geneva", slots: Math.round(value!), ...(phase ? { phase } : {}) }
        : { type: kind, [field.key]: value! },
      a,
      needsB ? b : undefined,
      (kind === "gear" || belt || isGeneva || isCycloidal) && opposite,
    );
    setOpen(false);
  };
  const options = mates.map((m) => ({ value: m.id, label: m.name }));
  return (
    <Popover open={open} label="Add relation" trigger={button}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setValue(RELATION_FIELD[kind].value);
          setA(mates.at(-2)?.id ?? mates[0]?.id ?? "");
          setB(mates.at(-1)?.id ?? "");
        }
      }}>
      <form className="dt-popover-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label="Relation">
          <Select size={28} value={kind} options={RELATION_KINDS.filter((k) => (k.id !== "cam" && k.id !== "motion_link") || cam).map((k) => ({ value: k.id, label: k.label, icon: k.icon }))}
            onValueChange={(k) => { setKind(k); setValue(RELATION_FIELD[k].value); setOpposite(k === "gear" || k === "geneva"); }} />
        </Field>
        <Field label={isCam ? "Turns the cam (revolute)" : isPlanetary ? "Sun mate (A)" : isCycloidal ? "Input eccentric mate (A)" : needsB ? "Driving mate (A)" : "Mate"}>
          <Select size={28} value={a} options={isCam ? options.filter((o) => mates.find((m) => m.id === o.value)?.kind !== "slider") : options} onValueChange={(v) => { setA(v); setSketch(""); }} placeholder={phrase("Choose a mate")} />
        </Field>
        {needsB && (
          <Field label={isCam ? "Follower's joint" : isPlanetary ? "Carrier mate (B)" : isCycloidal ? "Output flange mate (B)" : "Driven mate (B)"} hint={isCam ? (rocker ? "A revolute parallel to the cam's axis" : "A slider through the cam's axis") : undefined}>
            <Select size={28} value={b} options={options} onValueChange={setB} placeholder={phrase("Choose a mate")} />
          </Field>
        )}
        {isLink ? (
          <Field label="Recorded motion" hint="A saved animation: B follows A along its keyframes, linear between them">
            <Select size={28} value={anim} options={(cam?.animations ?? []).map((x) => ({ value: x.id, label: x.name }))} onValueChange={setAnim}
              placeholder={cam?.animations.length ? "Choose an animation" : "Save an animation first (Motion › Trajectory)"} />
          </Field>
        ) : isCam ? (
          <>
            <Field label="Profile" hint="One closed curve in a sketch on the cam's Component, square to its axis and all round it">
              <Select size={28} value={sketch} options={sketches.map((s) => ({ value: s.id, label: s.name }))} onValueChange={setSketch}
                placeholder={a ? (sketches.length ? "Choose a sketch" : "The cam's Component has no sketches") : "Choose the revolute first"} />
            </Field>
            <Field label="Follower">
              <Segmented size={28} aria-label={phrase("Follower")} value={rocker ? "rotating" : "translating"} onValueChange={(v) => setRocker(v === "rotating")}
                options={[{ value: "translating", label: "Slides" }, { value: "rotating", label: "Rocker arm" }]} />
            </Field>
            {rocker && (
              <Field label="Arm length" hint="Pivot to the point that touches the cam">
                <NumberInput size={28} value={arm ?? ""} unit="mm" min={0} step={1} onChange={(_t, v) => setArm(v)} />
              </Field>
            )}
          </>
        ) : belt ? (
          <div className="dt-popover-pair">
            <Field label="Driver teeth" hint="On the pulley of mate A">
              <NumberInput size={28} autoFocus integer min={1} value={teeth[0] ?? ""} onChange={(_t, v) => setTeeth([v, teeth[1]])} />
            </Field>
            <Field label="Driven teeth" hint={beltRatio ? `B turns ${Math.round(beltRatio * 1000) / 1000}× as far as A` : "On the pulley of mate B"}>
              <NumberInput size={28} integer min={1} value={teeth[1] ?? ""} onChange={(_t, v) => setTeeth([teeth[0], v])} />
            </Field>
          </div>
        ) : isPlanetary ? (
          <>
            <Field label="Ring mate" hint="Optional; held fixed when omitted">
              <Select size={28} value={ringMate} options={[{ value: "__held", label: "Held (fixed)" }, ...options]} onValueChange={setRingMate} />
            </Field>
            <div className="dt-popover-pair">
              <Field label="Sun teeth">
                <NumberInput size={28} autoFocus integer min={4} value={sunTeeth ?? ""} onChange={(_t, v) => setSunTeeth(v)} />
              </Field>
              <Field label="Ring teeth">
                <NumberInput size={28} integer min={8} value={ringTeeth ?? ""} onChange={(_t, v) => setRingTeeth(v)} />
              </Field>
            </div>
            <Field label="Planet teeth" hint="Optional">
              <NumberInput size={28} integer min={4} value={planetTeeth ?? ""} placeholder={phrase("Optional")} onChange={(_t, v) => setPlanetTeeth(v)} />
            </Field>
          </>
        ) : isCycloidal ? (
          <>
            <Field label="Disc mate" hint="Optional eccentric disc revolute">
              <Select size={28} value={discMate} options={[{ value: "__none", label: "None" }, ...options]} onValueChange={setDiscMate} />
            </Field>
            <div className="dt-popover-pair">
              <Field label="Pins">
                <NumberInput size={28} autoFocus integer min={3} value={pins ?? ""} onChange={(_t, v) => setPins(v)} />
              </Field>
              <Field label="Lobes">
                <NumberInput size={28} integer min={2} value={lobes ?? ""} onChange={(_t, v) => setLobes(v)} />
              </Field>
            </div>
          </>
        ) : isGeneva ? (
          <div className="dt-popover-pair">
            <Field label={field.label} hint={field.hint}>
              <NumberInput size={28} autoFocus integer min={3} value={value ?? ""} onChange={(_t, v) => setValue(v)} />
            </Field>
            <Field label="Phase" hint="0° = mid-index, 180° = dwell centre">
              <NumberInput size={28} unit="°" value={phase ?? 0} step={15} onChange={(_t, v) => setPhase(v)} />
            </Field>
          </div>
        ) : (
          <Field label={field.label} hint={field.hint} error={value === 0 ? "Enter a value other than 0" : undefined}>
            <NumberInput size={28} autoFocus value={value ?? ""} unit={field.unit} step={field.unit ? 0.5 : 0.1} onChange={(_t, v) => setValue(v)} />
          </Field>
        )}
        {(kind === "gear" || belt || isGeneva || isCycloidal) && (
          <Checkbox checked={opposite} onCheckedChange={setOpposite} label="Turn the opposite way"
            description={belt ? "Off for an open belt or a chain; on for a crossed belt" : isGeneva ? "On for an external Geneva drive (pin wheel and slotted wheel counter-rotate during indexing)" : isCycloidal ? "On flips the output direction of the cycloidal stage" : "On for gears in mesh; off for an internal (ring) gear"} />
        )}
        <div className="dt-popover-actions">
          <Button size="md" variant="ghost" type="button" onClick={() => setOpen(false)}>{phrase("Cancel")}</Button>
          <Button size="md" variant="primary" type="submit" {...offWhen(reason)}>{isCam ? "Add cam" : isLink ? "Add motion link" : "Add relation"}</Button>
        </div>
      </form>
    </Popover>
  );
}

/** Explode step: the selected instances move along an axis; Cancel and Esc create nothing (DT-7). */
export function ExplodeStepPopover({ compact, disabledReason, onCreate, open: openProp, onOpenChange, unit = "mm" }: {
  compact: boolean; disabledReason: string | null; onCreate: (translate: [number, number, number]) => void; open?: boolean; onOpenChange?: (o: boolean) => void; unit?: string;
}) {
  // Controlled when the tab opens it from a context menu (UX-B), else on its own.
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = (o: boolean) => (onOpenChange ? onOpenChange(o) : setOwnOpen(o));
  const [axis, setAxis] = useState("z");
  const factor = unit === "in" ? 25.4 : unit === "cm" ? 10 : unit === "m" ? 1000 : 1;
  const [distance, setDistance] = useState<number | null>(unit === "in" ? 2 : unit === "cm" ? 5 : unit === "m" ? 0.05 : 50);
  const button = (
    <ToolbarButton label="Add explode step" icon={ExplodeStep} compact={compact} stopKey="explode-step" description="Move the selected instances apart in the exploded view" {...offWhen(disabledReason)} />
  );
  if (disabledReason != null) return button;
  const submit = () => {
    if (distance == null || !Number.isFinite(distance)) return;
    const mm = distance * factor;
    const k = ["x", "y", "z"].indexOf(axis);
    onCreate([0, 1, 2].map((i) => (i === k ? mm : 0)) as [number, number, number]);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen} label="Add explode step" trigger={button}>
      <form className="dt-popover-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label="Direction">
          <Segmented aria-label={phrase("Direction")} value={axis} onValueChange={setAxis} size={28} options={[{ value: "x", label: "X" }, { value: "y", label: "Y" }, { value: "z", label: "Z" }]} />
        </Field>
        <Field label="Distance">
          <NumberInput size={28} autoFocus value={distance ?? ""} unit={unit} step={unit === "in" ? 0.25 : unit === "cm" ? 0.5 : unit === "m" ? 0.01 : 5} onChange={(_t, v) => setDistance(v)} />
        </Field>
        <div className="dt-popover-actions">
          <Button size="md" variant="ghost" type="button" onClick={() => setOpen(false)}>{phrase("Cancel")}</Button>
          <Button size="md" variant="primary" type="submit" icon={Plus} {...offWhen(distance == null ? "Enter a distance" : null)}>{phrase("Add step")}</Button>
        </div>
      </form>
    </Popover>
  );
}
