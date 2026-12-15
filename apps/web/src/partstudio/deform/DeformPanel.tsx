/**
 * The Deform feature's own section of its dialog: compact on purpose. The
 * cage is edited in the viewport (cageOverlay); here are the grid size
 * (re-gridding keeps the shape), the offsets as a small table whose row and
 * column headers drag a whole grid line, quick actions, the border
 * continuity with what the last rebuild achieved, and a green / amber / red
 * verdict with the numbers. Every gesture is one draft step (one undo step).
 *
 * Keyboard: the "Cage handles" control takes Tab through the handles (each
 * announced), arrows nudge 0.1 mm (Shift 1 mm), Space selects, Delete clears,
 * Esc cancels a drag. It works in both themes from the tokens alone.
 */
import { phrase } from "../../i18n";
import { CircleCheck, CircleAlert, Grid3x3, Minus, Plus, RotateCcw, TriangleAlert, Waves, X, FlipHorizontal2, AlignVerticalSpaceAround } from "lucide-react";
import { type KeyboardEvent, type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";
import type { ParamValue } from "../../doc/types";
import { Badge, Button, IconButton, Segmented, Toggle, Tooltip, toast, usePersistentState } from "../../ui";
import { announce, cageKey, flatten, fromParams, isLocked, key, mirror, movableKeys, normalOffset, offsetLine, regrid, reset, setNormal, smooth, toParams, type CageEdit } from "./cageState";
import { deformStore, principalPlane, useDeformSession } from "./deformStore";
import type { CageData } from "./field";
import "./deform.css";

export interface DeformData {
  mode?: string;
  faces_changed?: number;
  max_deviation_mm?: number;
  refit_tolerance_mm?: number;
  refit_ok?: boolean;
  border_tangent_gap_deg?: { face: string; side: string; neighbor?: string | null; neighbor_type?: string | null; crease_deg?: number | null; requested: string; achieved: string; gap_deg?: number | null }[];
  worst_border_gap_deg?: number | null;
  warnings?: string[];
  cages?: CageData[];
  lattice?: { dims: number[]; origin: number[]; size: number[] };
}

/** Parameters the section owns (the generic fields leave them out). */
export const DEFORM_OWN = new Set(["continuity", "lock_border"]);

const CONTINUITY = [
  { value: "g0", label: "G0", line: "The border stays put; the face may kink there." },
  { value: "g1", label: "G1", line: "Leaves the border at the same angle as before: no new crease." },
  { value: "g2", label: "G2", line: "Also keeps the curvature across the border: the smoothest highlights. Needs a tangent neighbour." },
] as const;

const COACH = [
  { title: "Drag a handle", hint: "Grab a dot on the face and pull. The surface follows as you drag; it is rebuilt exactly when you let go." },
  { title: "Hold Shift for normal-only", hint: "Shift keeps the move square to the face, Alt keeps it in the face's plane, Ctrl mirrors it across the symmetry plane." },
  { title: "Esc cancels", hint: "Press Esc mid-drag to put the handle back. Every drag is one undo step." },
];

const mmOf = (v: ParamValue | undefined) => (v?.t === "expr" ? Number.parseFloat(v.v) || 0 : 0);
const pairOf = (v: ParamValue | undefined, d: [number, number]): [number, number] => (v?.t === "json" && Array.isArray(v.v) && v.v.length === 2 ? [Number(v.v[0]), Number(v.v[1])] : d);
const fmtMm = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}`;

interface Props {
  featureId: string;
  params: Record<string, ParamValue>;
  data?: DeformData;
  status?: { status: string; message?: string };
  updating: boolean;
  readOnly: boolean;
  onChange: (key: string, value: ParamValue) => void;
  onChangeParams: (values: Record<string, ParamValue>) => void;
}

export function DeformPanel(p: Props) {
  const mode = p.params.mode?.t === "choice" ? p.params.mode.v : "face_cage";
  return mode === "body_cage" ? <BodyCage {...p} /> : <FaceCage {...p} />;
}

function FaceCage(p: Props) {
  const faces = p.params.faces?.t === "refs" ? p.params.faces.v : [];
  const grid = pairOf(p.params.grid, [4, 4]);
  const lock = p.params.lock_border?.t === "bool" ? p.params.lock_border.v : true;
  const continuity = p.params.continuity?.t === "choice" ? p.params.continuity.v : "g1";
  const falloff = mmOf(p.params.falloff_mm);
  const cubic = p.params.falloff_profile?.t === "choice" && p.params.falloff_profile.v === "cubic";
  const symmetry = p.params.symmetry?.t === "refs" ? p.params.symmetry.v[0] : undefined;
  const movesParam = p.params.moves?.t === "json" ? p.params.moves.v : [];
  const movesKey = JSON.stringify(movesParam);
  const cages = useMemo(() => p.data?.cages ?? [], [p.data?.cages]);
  const [unit, setUnit] = usePersistentState<"mm" | "%">("deform.unit", "mm");
  const [snap, setSnap] = usePersistentState<boolean>("deform.snap", true);
  const [showAfter, setShowAfter] = usePersistentState<boolean>("deform.showCageAfterApply", false);
  const [coach, setCoach] = usePersistentState<number>("deform.coach", 0);
  const [spoken, setSpoken] = useState("");
  const session = useDeformSession();
  const commitRef = useRef<(moves: Record<string, unknown>[], falloffMm?: number) => void>(() => {});
  const soon = useRef<number | null>(null);
  const cageRef = useRef<HTMLDivElement>(null);
  const showAfterRef = useRef(showAfter);
  showAfterRef.current = showAfter;

  const save = (moves: Record<string, unknown>[], extra: Record<string, ParamValue> = {}) => p.onChangeParams({ moves: { t: "json", v: moves }, ...extra });
  commitRef.current = (moves, falloffMm) =>
    save(moves, falloffMm != null && Math.abs(falloffMm - falloff) > 1e-9 ? { falloff_mm: { t: "expr", v: `${falloffMm} mm` } } : {});

  // The session the viewport draws from: kept in step with the parameters (undo, redo, typing) unless a drag is under way.
  useEffect(() => {
    const prev = deformStore.get();
    const keep = prev && prev.featureId === p.featureId && !prev.passive ? prev : null;
    const edit: CageEdit = keep?.edit.drag ? keep.edit : { ...fromParams(movesParam, grid, lock), selection: keep?.edit.selection ?? new Set(), focus: keep?.edit.focus ?? null, snap };
    deformStore.set({
      featureId: p.featureId,
      cages,
      edit,
      falloffMm: keep?.edit.drag ? keep.falloffMm : falloff,
      cubic,
      mirrorPlane: principalPlane(symmetry),
      hover: keep?.hover ?? null,
      band: null,
      hud: keep?.hud ?? null,
      readOnly: p.readOnly,
      passive: false,
      commit: (m, f) => commitRef.current(m, f),
      say: setSpoken,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.featureId, cages, movesKey, grid[0], grid[1], lock, falloff, cubic, symmetry, p.readOnly, snap]);

  // Leaving the dialog: the cage goes, or stays drawn (passive) when asked to.
  useEffect(
    () => () => {
      if (soon.current != null) {
        window.clearTimeout(soon.current);
        soon.current = null;
      }
      const s = deformStore.get();
      if (s?.featureId !== p.featureId) return;
      if (showAfterRef.current && s.cages.length) deformStore.set({ ...s, passive: true, hover: null, hud: null, band: null, edit: { ...s.edit, drag: null, focus: null, selection: new Set() } });
      else deformStore.set(null);
    },
    [p.featureId],
  );
  // A G2 ask that came back G1 says so once, with the achieved gap and a one-click G1.
  const downgraded = (p.data?.border_tangent_gap_deg ?? []).filter((b) => b.requested === "g2" && b.achieved === "g1");
  const toastKey = downgraded.map((b) => `${b.face}${b.side}`).join(",");
  const lastToast = useRef("");
  useEffect(() => {
    if (!toastKey || toastKey === lastToast.current || p.readOnly) return;
    lastToast.current = toastKey;
    const gap = Math.max(...downgraded.map((b) => b.gap_deg ?? 0));
    const why = downgraded[0];
    toast({
      title: `G2 built as G1 on ${downgraded.length} border${downgraded.length === 1 ? "" : "s"}`,
      description: `${why.neighbor_type ? `The ${why.neighbor_type}` : "The neighbour"} meets this face at a ${(why.crease_deg ?? 0).toFixed(1)}° edge, so curvature can't carry across. Achieved: tangent, gap ${gap.toFixed(2)}°.`,
      tone: "warning",
      action: { label: "Apply as G1", run: () => p.onChange("continuity", { t: "choice", v: "g1" }) },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toastKey]);

  const edit = session?.featureId === p.featureId && !session.passive ? session.edit : fromParams(movesParam, grid, lock);
  const geom = cages.length && cages[0].grid[0] === grid[0] && cages[0].grid[1] === grid[1] ? cages : null;
  const span = useMemo(() => {
    const c = cages[0];
    if (!c) return 1;
    let best = 0;
    for (const a of c.nodes) for (const b of c.nodes) best = Math.max(best, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    return best || 1;
  }, [cages]);
  const show = (mm: number) => (unit === "mm" ? fmtMm(mm) : `${mm >= 0 ? "+" : "−"}${((Math.abs(mm) / span) * 100).toFixed(1)}`);
  const parse = (text: string): number | null => {
    const n = Number.parseFloat(text.replace("−", "-").replace(/[^\d.+-]/g, ""));
    if (!Number.isFinite(n)) return null;
    return unit === "mm" ? n : (n / 100) * span;
  };

  const apply = (next: CageEdit) => {
    deformStore.update({ edit: next });
    save(toParams(next));
  };

  // ---- empty and unsupported states: one specific sentence each
  if (!faces.length) {
    return (
      <div className="deform-panel">
        <p className="deform-empty" role="status">
          <Grid3x3 size={16} aria-hidden="true" />
          <span>{phrase("Pick the face to push: click it in the view (or right-click a face and choose Deform). Then drag the dots that appear on it.")}</span>
        </p>
      </div>
    );
  }
  const trimmed = p.status?.status === "error" && /cannot take a cage/.test(p.status.message ?? "");
  if (trimmed) {
    return (
      <div className="deform-panel">
        <p className="deform-empty is-warning" role="status">
          <TriangleAlert size={16} aria-hidden="true" />
          <span>{phrase("This face has a hole or a trimmed outline, so a cage can't follow its edges. Split it into four-sided faces, or switch Mode to Body cage.")}</span>
        </p>
      </div>
    );
  }

  const report = p.data;
  const verdict = verdictOf(report);
  const worstFor = (o: string) => {
    const rows = (report?.border_tangent_gap_deg ?? []).filter((b) => b.requested === o);
    return rows.length ? Math.max(...rows.map((b) => b.gap_deg ?? 0)) : null;
  };
  const [nu, nv] = grid;
  const keys = geom ? movableKeys(geom, lock) : [];
  const offsetAt = (u: number, v: number) => (geom ? normalOffset(geom[0], edit.moves.get(key(0, u, v)), v * nu + u) : edit.moves.get(key(0, u, v))?.dn ?? 0);
  const lockedAt = (u: number, v: number) => {
    const c0 = cages[0];
    if (c0) return isLocked(c0.grid[0] === nu && c0.grid[1] === nv ? c0 : { ...c0, grid: [nu, nv] }, u, v, lock);
    return lock && (u === 0 || v === 0 || u === nu - 1 || v === nv - 1);
  };

  const onCageKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!geom || p.readOnly) return;
    const r = cageKey(edit, geom, { key: e.key, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey });
    if (!r.handled) return;
    e.preventDefault();
    e.stopPropagation();
    deformStore.update({ edit: r.edit });
    if (r.announce) setSpoken(r.announce);
    if (r.commit === "now") save(toParams(r.edit));
    if (r.commit === "soon") {
      // A held arrow is one undo step: saved when the presses settle.
      if (soon.current != null) window.clearTimeout(soon.current);
      soon.current = window.setTimeout(() => {
        soon.current = null;
        const s = deformStore.get();
        if (s && s.featureId === p.featureId) save(toParams(s.edit));
      }, 450);
    }
  };

  // Drag a row or column header: the whole grid line moves along its normals.
  const lineDrag = (along: "u" | "v", index: number) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!geom || p.readOnly || e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const before = edit;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dy = y0 - ev.clientY;
      if (Math.abs(dy) < 3 && !moved) return;
      moved = true;
      const delta = Math.round(dy * 0.05 * 10) / 10;
      deformStore.update({ edit: offsetLine(before, geom, 0, along, index, delta) });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      const s = deformStore.get();
      if (moved && s) save(toParams(s.edit));
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const lineKey = (along: "u" | "v", index: number) => (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!geom || p.readOnly || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const next = offsetLine(edit, geom, 0, along, index, (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 1 : 0.1));
    apply(next);
    setSpoken(`${along === "u" ? "Column" : "Row"} ${index + 1} moved ${e.key === "ArrowUp" ? "out" : "in"}`);
  };
  const regridTo = (g: [number, number]) => {
    if (!geom) {
      p.onChange("grid", { t: "json", v: g });
      return;
    }
    const next = regrid(edit, geom, g);
    p.onChangeParams({ grid: { t: "json", v: next.grid }, moves: { t: "json", v: toParams(next) } });
  };

  return (
    <div className="deform-panel">
      {coach < COACH.length && !p.readOnly && (
        <div className="deform-coach" role="note" aria-label={`Tip ${coach + 1} of ${COACH.length}`}>
          <div className="deform-coach-text">
            <strong>
              {coach + 1}/{COACH.length} · {COACH[coach].title}
            </strong>
            <span>{COACH[coach].hint}</span>
          </div>
          <div className="deform-coach-actions">
            <Button size="sm" variant="secondary" onClick={() => setCoach(coach + 1)}>
              {coach + 1 < COACH.length ? "Next" : "Got it"}
            </Button>
            <IconButton size={24} label="Dismiss the tips" icon={X} onClick={() => setCoach(COACH.length)} />
          </div>
        </div>
      )}

      <div className={`deform-verdict is-${verdict.level}`} role="status" aria-live="polite">
        <Badge tone={verdict.level === "good" ? "success" : verdict.level === "warn" ? "warning" : verdict.level === "bad" ? "danger" : "neutral"} icon={verdict.level === "good" ? CircleCheck : verdict.level === "bad" ? CircleAlert : TriangleAlert}>
          {verdict.word}
        </Badge>
        <span>{p.updating ? "Rebuilding…" : verdict.text}</span>
      </div>

      <div className="deform-row">
        <span className="deform-label" id={`${p.featureId}-grid`}>
          {phrase("Grid")}
        </span>
        <Stepper label="Points along u" value={nu} min={2} max={12} disabled={p.readOnly} onChange={(n) => regridTo([n, nv])} />
        <X size={12} aria-hidden="true" className="deform-times" />
        <Stepper label="Points along v" value={nv} min={2} max={12} disabled={p.readOnly} onChange={(n) => regridTo([nu, n])} />
        <Segmented className="deform-unit" aria-label={phrase("Offset unit")} size={24} value={unit} onValueChange={(v) => setUnit(v as "mm" | "%")} options={[{ value: "mm", label: "mm" }, { value: "%", label: "%" }]} />
      </div>

      <div className="deform-table-wrap">
        <table className="deform-table" aria-label={`Offsets along the normal, ${unit === "mm" ? "millimetres" : "percent of the face"}`}>
          <thead>
            <tr>
              <th scope="col">
                <span className="ui-sr-only">{phrase("v \\ u")}</span>
              </th>
              {Array.from({ length: nu }, (_, u) => (
                <th key={u} scope="col">
                  <Tooltip content={`Column u ${u + 1}`} description="Drag up or down (or use the arrow keys) to move the whole column">
                    <button type="button" className="deform-line" disabled={p.readOnly || !geom} onPointerDown={lineDrag("u", u)} onKeyDown={lineKey("u", u)} aria-label={`Column u ${u + 1}: drag or press arrows to move it`}>
                      u{u + 1}
                    </button>
                  </Tooltip>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: nv }, (_, r) => nv - 1 - r).map((v) => (
              <tr key={v}>
                <th scope="row">
                  <button type="button" className="deform-line" disabled={p.readOnly || !geom} onPointerDown={lineDrag("v", v)} onKeyDown={lineKey("v", v)} aria-label={`Row v ${v + 1}: drag or press arrows to move it`}>
                    v{v + 1}
                  </button>
                </th>
                {Array.from({ length: nu }, (_, u) => {
                  const k = key(0, u, v);
                  const locked = lockedAt(u, v);
                  const val = offsetAt(u, v);
                  return (
                    <td key={u} className={[locked ? "is-locked" : "", edit.selection.has(k) ? "is-selected" : "", edit.focus === k ? "is-focus" : "", Math.abs(val) > 1e-9 ? "is-moved" : ""].join(" ")}>
                      <OffsetCell
                        label={`u ${u + 1}, v ${v + 1}${locked ? ", border (locked)" : ""}`}
                        value={show(val)}
                        disabled={p.readOnly || locked || !geom}
                        onFocus={() => deformStore.update({ edit: { ...edit, focus: k } })}
                        onCommit={(t) => {
                          const n = parse(t);
                          if (n == null || !geom) return;
                          apply(setNormal({ ...edit, snap: false }, geom, [k], n));
                        }}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div
        ref={cageRef}
        className="deform-cage-keys"
        role="application"
        tabIndex={p.readOnly || !geom ? -1 : 0}
        aria-roledescription="control cage"
        aria-label={`Cage handles, ${keys.length} movable. Tab moves between handles, arrows nudge 0.1 millimetre, Shift with arrows 1 millimetre, Space selects, Delete clears.`}
        onFocus={(e) => {
          if (e.target !== cageRef.current || !geom || edit.focus) return;
          const first = keys[0];
          if (first) {
            deformStore.update({ edit: { ...edit, focus: first } });
            setSpoken(announce(edit, geom, first));
          }
        }}
        onBlur={() => deformStore.update({ edit: { ...edit, focus: null } })}
        onKeyDown={onCageKey}
      >
        <Grid3x3 size={14} aria-hidden="true" />
        <span>{edit.focus && geom ? announce(edit, geom, edit.focus) : "Cage handles: focus here, then Tab and arrows"}</span>
      </div>

      <div className="deform-actions" role="group" aria-label={phrase("Quick actions")}>
        <Button size="sm" variant="secondary" icon={Waves} disabled={p.readOnly || !geom} disabledReason="Waiting for the cage" onClick={() => geom && apply(smooth(edit, geom))}>
          {phrase("Smooth")}
        </Button>
        <Button size="sm" variant="secondary" icon={AlignVerticalSpaceAround} disabled={p.readOnly || !geom} disabledReason="Waiting for the cage" onClick={() => geom && apply(flatten(edit, geom))}>
          {phrase("Flatten")}
        </Button>
        <Button size="sm" variant="secondary" icon={FlipHorizontal2} disabled={p.readOnly || !geom} disabledReason="Waiting for the cage" onClick={() => geom && apply(mirror(edit, geom, "u"))}>
          {phrase("Mirror")}
        </Button>
        <Button size="sm" variant="secondary" icon={RotateCcw} disabled={p.readOnly || !edit.moves.size} disabledReason="Nothing has moved yet" onClick={() => apply(reset(edit))}>
          {phrase("Reset")}
        </Button>
      </div>

      <fieldset className="deform-continuity">
        <legend>{phrase("Border continuity")}</legend>
        <div role="radiogroup" aria-label={phrase("Border continuity")} className="deform-seg">
          {CONTINUITY.map((o) => {
            const gap = worstFor(o.value);
            const measured = gap == null ? "Not built with this yet." : `Last rebuild: worst border gap ${gap.toFixed(2)}°.`;
            return (
              <Tooltip key={o.value} content={o.label} description={`${o.line} ${measured}`}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={continuity === o.value}
                  className={`deform-seg-option${continuity === o.value ? " is-on" : ""}`}
                  disabled={p.readOnly}
                  onClick={() => p.onChange("continuity", { t: "choice", v: o.value })}
                  onKeyDown={(e) => {
                    const i = CONTINUITY.findIndex((x) => x.value === continuity);
                    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
                    if (!d) return;
                    e.preventDefault();
                    p.onChange("continuity", { t: "choice", v: CONTINUITY[(i + d + CONTINUITY.length) % CONTINUITY.length].value });
                  }}
                  tabIndex={continuity === o.value ? 0 : -1}
                >
                  {o.label}
                </button>
              </Tooltip>
            );
          })}
        </div>
        <p className="deform-hint">{CONTINUITY.find((o) => o.value === continuity)?.line}</p>
      </fieldset>

      <div className="deform-toggles">
        <Toggle size="sm" checked={lock} disabled={p.readOnly} onCheckedChange={(c) => p.onChange("lock_border", { t: "bool", v: c })} label="Lock border" description={lock ? "Only this face changes" : "Neighbours stretch with the border"} />
        <Toggle size="sm" checked={snap} onCheckedChange={setSnap} label="Snap to 0.1 mm" description="Off: free movement" />
        <Toggle size="sm" checked={showAfter} onCheckedChange={setShowAfter} label="Show cage after apply" />
      </div>

      {(report?.warnings ?? []).length > 0 && (
        <ul className="deform-warnings" aria-label={phrase("Rebuild notes")}>
          {report!.warnings!.map((w) => (
            <li key={w}>
              <TriangleAlert size={14} aria-hidden="true" />
              <span>{w}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="ui-sr-only" aria-live="polite">
        {spoken}
      </p>
    </div>
  );
}

function Stepper(p: { label: string; value: number; min: number; max: number; disabled?: boolean; onChange(n: number): void }) {
  return (
    <span className="deform-stepper" role="group" aria-label={p.label}>
      <IconButton size={24} label={`Fewer ${p.label.toLowerCase()}`} icon={Minus} disabled={p.disabled || p.value <= p.min} disabledReason={p.disabled ? "View only" : `At least ${p.min}`} onClick={() => p.onChange(p.value - 1)} />
      <output aria-live="polite" aria-label={p.label}>
        {p.value}
      </output>
      <IconButton size={24} label={`More ${p.label.toLowerCase()}`} icon={Plus} disabled={p.disabled || p.value >= p.max} disabledReason={p.disabled ? "View only" : `At most ${p.max}`} onClick={() => p.onChange(p.value + 1)} />
    </span>
  );
}

/** An inline number: commits on Enter or blur, Esc puts the shown value back. */
function OffsetCell(p: { label: string; value: string; disabled: boolean; onFocus(): void; onCommit(text: string): void }) {
  const [text, setText] = useState(p.value);
  const [editing, setEditing] = useState(false);
  const cancelledRef = useRef(false);
  useEffect(() => {
    if (!editing) setText(p.value);
  }, [p.value, editing]);
  return (
    <input
      className="deform-cell"
      aria-label={p.label}
      inputMode="decimal"
      value={editing ? text : p.value}
      disabled={p.disabled}
      onFocus={(e) => {
        cancelledRef.current = false;
        setEditing(true);
        setText(p.value);
        p.onFocus();
        e.currentTarget.select();
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        setEditing(false);
        if (cancelledRef.current) {
          cancelledRef.current = false;
          return;
        }
        if (text !== p.value) p.onCommit(text);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.stopPropagation();
          cancelledRef.current = true;
          setText(p.value);
          setEditing(false);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function BodyCage(p: Props) {
  const lattice = p.params.lattice?.t === "json" && Array.isArray(p.params.lattice.v) ? (p.params.lattice.v as number[]) : [3, 3, 3];
  const moves = p.params.lattice_moves?.t === "json" && Array.isArray(p.params.lattice_moves.v) ? (p.params.lattice_moves.v as { i: number; j: number; k: number; xyz: number[] }[]) : [];
  const verdict = verdictOf(p.data);
  const set = (next: typeof moves) => p.onChange("lattice_moves", { t: "json", v: next });
  const axes = ["x", "y", "z"] as const;
  return (
    <div className="deform-panel">
      <div className={`deform-verdict is-${verdict.level}`} role="status" aria-live="polite">
        <Badge tone={verdict.level === "good" ? "success" : verdict.level === "warn" ? "warning" : verdict.level === "bad" ? "danger" : "neutral"} icon={verdict.level === "good" ? CircleCheck : verdict.level === "bad" ? CircleAlert : TriangleAlert}>
          {verdict.word}
        </Badge>
        <span>{p.updating ? "Rebuilding…" : verdict.text}</span>
      </div>
      <div className="deform-row">
        <span className="deform-label">{phrase("Lattice")}</span>
        {axes.map((a, i) => (
          <Stepper key={a} label={`Lattice points along ${a}`} value={lattice[i] ?? 3} min={2} max={6} disabled={p.readOnly} onChange={(n) => p.onChange("lattice", { t: "json", v: lattice.map((x, k) => (k === i ? n : x)) })} />
        ))}
      </div>
      <p className="deform-hint">Each lattice point bends the part around it: i, j, k count from the low corner of the part's box; the move is in mm.</p>
      <table className="deform-table deform-lattice" aria-label={phrase("Lattice moves")}>
        <thead>
          <tr>
            {["i", "j", "k", "x mm", "y mm", "z mm"].map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
            <th scope="col">
              <span className="ui-sr-only">{phrase("Remove")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {moves.map((m, row) => (
            <tr key={row}>
              {(["i", "j", "k"] as const).map((c, ci) => (
                <td key={c}>
                  <OffsetCell label={`Move ${row + 1} ${c}`} value={String(m[c])} disabled={p.readOnly} onFocus={() => {}} onCommit={(t) => set(moves.map((x, r) => (r === row ? { ...x, [c]: Math.max(0, Math.min((lattice[ci] ?? 3) - 1, Math.round(Number(t) || 0))) } : x)))} />
                </td>
              ))}
              {[0, 1, 2].map((ci) => (
                <td key={ci}>
                  <OffsetCell label={`Move ${row + 1} ${axes[ci]}`} value={String(m.xyz[ci] ?? 0)} disabled={p.readOnly} onFocus={() => {}} onCommit={(t) => set(moves.map((x, r) => (r === row ? { ...x, xyz: x.xyz.map((y, k) => (k === ci ? Number(t) || 0 : y)) } : x)))} />
                </td>
              ))}
              <td>
                <IconButton size={24} label={`Remove move ${row + 1}`} icon={X} disabled={p.readOnly} disabledReason="View only" onClick={() => set(moves.filter((_, r) => r !== row))} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="deform-actions">
        <Button size="sm" variant="secondary" icon={Plus} disabled={p.readOnly} disabledReason="View only" onClick={() => set([...moves, { i: 0, j: 0, k: Math.min(1, (lattice[2] ?? 3) - 1), xyz: [0, 0, 0] }])}>
          {phrase("Add a lattice move")}
        </Button>
        <Button size="sm" variant="secondary" icon={RotateCcw} disabled={p.readOnly || !moves.length} disabledReason="Nothing has moved yet" onClick={() => set([])}>
          {phrase("Reset")}
        </Button>
      </div>
    </div>
  );
}

/** Green / amber / red with the numbers; never colour alone (a word and an icon go with it). */
export function verdictOf(d: DeformData | undefined): { level: "good" | "warn" | "bad" | "none"; word: string; text: string } {
  if (!d || d.faces_changed == null) return { level: "none", word: "Not built", text: "Move a handle to deform the face." };
  if (!d.faces_changed) return { level: "none", word: "Unchanged", text: "Nothing has moved yet: drag a handle in the view." };
  const dev = d.max_deviation_mm ?? 0;
  const tol = d.refit_tolerance_mm ?? 0.05;
  const gap = d.worst_border_gap_deg;
  const text = `Deviation ${dev.toFixed(3)} mm${gap == null ? "" : ` · border gap ${gap.toFixed(2)}°`}`;
  if (d.refit_ok === false || dev > tol || (gap != null && gap > 2)) return { level: "bad", word: "Off", text };
  if ((d.warnings ?? []).length || (gap != null && gap > 0.5)) return { level: "warn", word: "Check", text };
  return { level: "good", word: "Good", text };
}

