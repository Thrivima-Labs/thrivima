/**
 * The Section dock panel: where the plane comes from (an axis, a picked flat
 * face or a typed normal), the offset (slider and field), flip and the side
 * kept, the filled cut faces, which parts are cut, the ghost of the cut-away
 * half, and named section views. Each control saves one undo step; the
 * offset slider saves when it is let go.
 */
import { phrase } from "../i18n";
import { useState } from "react";
import { ArrowLeftRight, Crosshair, Play, Save, Trash2 } from "lucide-react";
import { DEFAULT_SECTION, describeSection, GHOST_MAX, GHOST_MIN, sectionPlane, type ActiveSection, type SectionAxis } from "@graphicad/ai-core";
import { Button, IconButton, Input, NumberInput, Segmented, Slider, Toggle } from "../ui";
import { why } from "../partstudio/disabled";
import { offsetRange, offsetStep } from "./sectionModel";
import type { SectionApi } from "./useSectionView";
import "./section.css";

type SourceChoice = SectionAxis | "face" | "normal";

const SOURCES: { value: SourceChoice; label: string }[] = [
  { value: "x", label: "X" },
  { value: "y", label: "Y" },
  { value: "z", label: "Z" },
  { value: "face", label: "Face" },
  { value: "normal", label: "Normal" },
];

const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const pct = (v: number) => `${Math.round(v * 100)} %`;

export default function SectionPanel({ api }: { api: SectionApi }) {
  const { host } = api;
  const s: ActiveSection = api.state ?? { ...DEFAULT_SECTION, on: false };
  const [name, setName] = useState("");
  const [offsetText, setOffsetText] = useState<string | null>(null);
  const [seenOffset, setSeenOffset] = useState(s.offset);
  if (!Object.is(seenOffset, s.offset)) {
    setSeenOffset(s.offset);
    if (offsetText !== null) setOffsetText(null);
  }
  const [normalText, setNormalText] = useState<[string | null, string | null, string | null]>([null, null, null]);
  const clearNormalText = (k: number) =>
    setNormalText((prev) => (prev[k] == null ? prev : prev.map((x, i) => (i === k ? null : x)) as [string | null, string | null, string | null]));
  const range = offsetRange(s, host.bodies);
  const choice: SourceChoice = s.source.kind === "axis" ? s.source.axis : s.source.kind;
  const set = (patch: Partial<ActiveSection>, label: string, live = false) => api.change({ ...s, ...patch }, label, live);
  const plane = sectionPlane(s);
  const noun = host.scopeNoun;

  const chooseSource = (v: string) => {
    if (v === "face") {
      api.setPicking(true);
      return;
    }
    api.setPicking(false);
    if (v === "normal") {
      const f = s.source.kind === "axis" ? { normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]][["x", "y", "z"].indexOf(s.source.axis)] as [number, number, number], origin: [0, 0, 0] as [number, number, number] } : { normal: s.source.normal, origin: s.source.origin };
      set({ on: true, source: { kind: "normal", ...f } }, "Section on a typed normal");
      return;
    }
    set({ on: true, source: { kind: "axis", axis: v as SectionAxis }, offset: 0, flip: false }, `Section across ${v.toUpperCase()}`);
  };

  const normal = s.source.kind === "normal" ? s.source.normal : null;
  const setNormal = (k: number, v: number | null) => {
    clearNormalText(k);
    if (v == null || !Number.isFinite(v) || s.source.kind !== "normal") return;
    const n = [...s.source.normal] as [number, number, number];
    n[k] = v;
    if (Math.hypot(...n) < 1e-9) return;
    set({ source: { ...s.source, normal: n } }, "Section normal changed");
  };

  const selected = host.selected;
  const scoped = s.scope.kind === "bodies" ? s.scope.bodies : null;

  return (
    <div className="sv-panel" data-section-panel data-on={s.on ? "true" : "false"}>
      <div className="sv-row sv-head">
        <Toggle checked={s.on} onCheckedChange={(on) => set({ on }, on ? describeSection(s) : "Section view off")} label="Show the section" description="The view stops at the plane; the model is not changed" />
      </div>
      {host.readOnly && <p className="sv-note">View only: this section is yours, for this session; it is not saved with the document.</p>}

      <section className="sv-group" aria-label={phrase("Plane")}>
        <h3 className="sv-title">{phrase("Plane")}</h3>
        <Segmented aria-label={phrase("Plane source")} value={api.picking ? "face" : choice} onValueChange={chooseSource} options={SOURCES} size={28} collapse="none" />
        {api.picking ? (
          <p className="sv-pick" role="status" data-section-picking>
            <Crosshair size={14} aria-hidden="true" /> {phrase("Click a flat face in the view.")} <Button size="sm" variant="ghost" onClick={() => api.setPicking(false)}>{phrase("Cancel")}</Button>
          </p>
        ) : s.source.kind === "face" ? (
          <p className="sv-note">
            {phrase("On a face of")} {s.source.body ? host.nameOf(s.source.body) : "the model"}, captured when it was picked.{" "}
            <Button size="sm" variant="ghost" icon={Crosshair} onClick={() => api.setPicking(true)}>{phrase("Pick again")}</Button>
          </p>
        ) : null}
        {normal && (
          <div className="sv-xyz" role="group" aria-label={phrase("Normal")}>
            {(["X", "Y", "Z"] as const).map((axis, k) => (
              <NumberInput
                key={axis}
                size={28}
                aria-label={`Normal ${axis}`}
                value={normalText[k] ?? round(normal[k], 4)}
                step={0.1}
                onChange={(t) => setNormalText((prev) => prev.map((x, i) => (i === k ? t : x)) as [string | null, string | null, string | null])}
                onBlur={() => clearNormalText(k)}
                onCommit={(_t, v) => setNormal(k, v)}
              />
            ))}
          </div>
        )}
        <div className="sv-offset">
          <Slider aria-label={phrase("Offset")} className="sv-slider" min={range.min} max={range.max} step={offsetStep(range)} value={s.offset}
            onValueChange={(v) => set({ offset: v }, "", true)}
            onValueCommit={(v) => set({ offset: v }, `Section offset ${round(v)} mm`)} />
          <NumberInput size={28} aria-label={phrase("Offset (mm)")} data-section-offset unit="mm" className="sv-offset-field" value={offsetText ?? round(s.offset)} step={1}
            onChange={(t) => setOffsetText(t)}
            onBlur={() => setOffsetText(null)}
            onCommit={(_t, v) => {
              setOffsetText(null);
              if (v != null && Number.isFinite(v)) set({ offset: v }, `Section offset ${round(v)} mm`);
            }} />
        </div>
        <div className="sv-row">
          <Button size="sm" variant="secondary" icon={ArrowLeftRight} aria-pressed={s.flip} data-section-flip onClick={() => set({ flip: !s.flip }, s.flip ? "Section plane unflipped" : "Section plane flipped")}>{phrase("Flip")}</Button>
          <Toggle size="sm" checked={s.keep_other} onCheckedChange={(v) => set({ keep_other: v }, v ? "Section keeps the other side" : "Section keeps the near side")} label="Keep the other side" />
        </div>
        <p className="sv-note">Drag the 3D arrow in the view to slide the cut live (hold Shift for 0.1 mm steps).</p>
        <p className="sv-readout" data-section-plane={`${plane.normal.map((v) => round(v, 4)).join(",")}|${round(plane.constant, 4)}`}>
          {phrase("Cuts away where")} {fmtNormal(plane.normal)} · p &gt; {round(plane.constant)} mm
        </p>
      </section>

      <section className="sv-group" aria-label={phrase("Cut faces")}>
        <h3 className="sv-title">{phrase("Cut faces")}</h3>
        <Toggle size="sm" checked={s.cap.on} onCheckedChange={(on) => set({ cap: { ...s.cap, on } }, on ? "Section cut faces filled" : "Section cut faces hollow")} label="Fill the cut faces" description="In each part's colour, where the plane cuts a solid" />
        <Toggle size="sm" checked={s.cap.hatch} {...why(!s.cap.on && "Fill the cut faces first.")} onCheckedChange={(hatch) => set({ cap: { ...s.cap, hatch } }, hatch ? "Section hatched" : "Section hatch off")} label="Hatch" />
        <label className="sv-slider-row">
          <span>{phrase("Cap opacity")}</span>
          <Slider aria-label={phrase("Cap opacity")} min={0.1} max={1} step={0.05} value={s.cap.opacity} disabled={!s.cap.on} formatValue={pct} showValue
            onValueChange={(v) => set({ cap: { ...s.cap, opacity: v } }, "", true)}
            onValueCommit={(v) => set({ cap: { ...s.cap, opacity: v } }, `Section cap opacity ${pct(v)}`)} />
        </label>
      </section>

      <section className="sv-group" aria-label={phrase("Scope")}>
        <h3 className="sv-title">{phrase("Cuts")}</h3>
        <Segmented aria-label={phrase("What the section cuts")} size={28} collapse="none" fullWidth value={scoped ? "some" : "all"}
          options={[{ value: "all", label: "Everything" }, { value: "some", label: `Selected ${noun}`, disabled: !scoped && !selected.length }]}
          onValueChange={(v) => (v === "all" ? set({ scope: { kind: "all" } }, "Section cuts everything") : set({ scope: { kind: "bodies", bodies: [...selected] } }, `Section cuts ${selected.length} ${noun}`))} />
        {scoped && (
          <div className="sv-row sv-scope">
            <span className="sv-note ui-truncate" title={scoped.map(host.nameOf).join(", ")}>{scoped.length === 1 ? host.nameOf(scoped[0]) : `${scoped.length} ${noun}: ${scoped.map(host.nameOf).join(", ")}`}</span>
            <Button size="sm" variant="ghost" {...why(!selected.length && `Select the ${noun} to cut first.`)} onClick={() => set({ scope: { kind: "bodies", bodies: [...selected] } }, `Section cuts ${selected.length} ${noun}`)}>{phrase("Use selection")}</Button>
          </div>
        )}
        {!scoped && !selected.length && <p className="sv-note">{phrase("Select")} {noun} to cut only those.</p>}
        <Toggle size="sm" checked={s.ghost.on} onCheckedChange={(on) => set({ ghost: { ...s.ghost, on } }, on ? "Section ghosts the cut-away half" : "Section ghost off")} label="Ghost the cut-away half" description="Drawn faintly, and never picked" />
        <label className="sv-slider-row">
          <span>{phrase("Ghost opacity")}</span>
          <Slider aria-label={phrase("Ghost opacity")} min={GHOST_MIN} max={GHOST_MAX} step={0.01} value={s.ghost.opacity} disabled={!s.ghost.on} formatValue={pct} showValue
            onValueChange={(v) => set({ ghost: { ...s.ghost, opacity: v } }, "", true)}
            onValueCommit={(v) => set({ ghost: { ...s.ghost, opacity: v } }, `Section ghost ${pct(v)}`)} />
        </label>
      </section>

      <section className="sv-group" aria-label={phrase("Named section views")}>
        <h3 className="sv-title">{phrase("Named section views")}</h3>
        <form className="sv-row" onSubmit={(e) => {
          e.preventDefault();
          const n = name.trim();
          if (!n) return;
          api.saveNamed(n);
          setName("");
        }}>
          <Input size={28} aria-label={phrase("Section view name")} placeholder="Name, e.g. Mid plane" value={name} onChange={(e) => setName(e.target.value)} disabled={host.readOnly} />
          <Button size="sm" type="submit" variant="secondary" icon={Save} {...why(host.readOnly ? "View only: you can't change this document." : !name.trim() && "Type a name first.")}>{phrase("Save section view")}</Button>
        </form>
        {api.named.length ? (
          <ul className="list sv-named" aria-label={phrase("Saved section views")}>
            {api.named.map((n) => (
              <li key={n.id} className="list-row sv-named-row" data-section-view={n.name}>
                <span className="sv-named-text">
                  <span className="ui-truncate">{n.name}</span>
                  <span className="ui-truncate sv-note">{describeSection(n.settings)}</span>
                </span>
                <IconButton size={24} icon={Play} label={`Apply ${n.name}`} description="Show this section view" onClick={() => api.applyNamed(n.id)} />
                <IconButton size={24} icon={Trash2} label={`Delete ${n.name}`} description="Remove this saved section view" {...why(host.readOnly && "View only: you can't change this document.")} onClick={() => api.deleteNamed(n.id)} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="sv-note">{phrase("Save the section as it is now to come back to it, here or from the assistant.")}</p>
        )}
      </section>
    </div>
  );
}

function fmtNormal(n: readonly number[]): string {
  const axes = ["X", "Y", "Z"];
  const k = n.findIndex((v) => Math.abs(Math.abs(v) - 1) < 1e-9);
  if (k >= 0) return `${n[k] < 0 ? "−" : ""}${axes[k]}`;
  return `[${n.map((v) => round(v, 3)).join(", ")}]`;
}
