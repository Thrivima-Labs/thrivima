/**
 * The feature dialog (plan W2, D-9, §2.6): a FloatingPanel in the canvas's
 * top-left that edits a draft. It never resizes the canvas, Enter means Done
 * and Esc backs out one level (a changed field first, then the dialog).
 * Selection fields stay neutral until Done was tried (PS-6).
 *
 * The Component owns the draft, the preview and the picks; this component
 * only renders fields and reports edits. e2e keeps `#fp-<key>` on each
 * control and the RefField's `.selbox`/`.chip`.
 */
import { ArrowLeftRight, CircleAlert, Copy, Minimize2, ServerOff, TriangleAlert } from "lucide-react";
import { type FocusEvent, type KeyboardEvent, lazy, Suspense, useMemo, useRef, useState } from "react";
import type { ParamValue } from "../doc/types";
import { local } from "../kernel/local";
import { Button, Checkbox, Collapsible, Field, FloatingPanel, IconButton, Input, RefField, refListJustClosed, type RefOption, Segmented, Select, Spinner, Textarea, plural } from "../ui";
import { BooleanIntersect, BooleanSubtract, BooleanUnion, featureKindIcon, NewBody } from "../ui/icons/cad/core";
import type { IconComponent } from "../ui/icons/types";
import { phrase, t } from "../i18n";
import { isVisible, legacyValue, type FeatureDef, type ParamSpec, type Select as SelectKind } from "./catalog";
import { choiceLabel, featureLabel, featureSummary, paramHelp, paramLabel } from "./featureText";
import { VIEW_ONLY, why } from "./disabled";
import { angleShown, angleStored, exprText, sentence, statusMessage, type Draft } from "./draft";
import { ExprInput } from "./ExprInput";
import { flipOf, instanceLabels, layoutFields, PATTERN_KINDS, patternSummary, sectionInUse, skipNames, toggleSkip, type PatternData } from "./fieldLayout";
import { type ImportFeatureData, ImportFeaturePanel } from "../import/ImportFeaturePanel";
import type { Document } from "../doc/types";
import { DerivedPanel } from "./r6/DerivedPanel";
import type { DerivedData } from "./r6/derived";
import { Sketch3dPanel } from "./r6/Sketch3dPanel";
import { TrimPiecesPanel } from "./r7surf/TrimPiecesPanel";
import { FillLoopsPanel } from "./r7surf/FillLoopsPanel";
import { FormReadout } from "./form/FormReadout"; // R7-E
import { DEFORM_OWN, DeformPanel, type DeformData } from "./deform/DeformPanel";
import { NEEDS_SERVER, type FeatureStatus, type RegenBody } from "./regen";
import { refCount, refPrompt } from "./references";
import { plainError } from "./suggestions";
import "./featureDialog.css";
import { MEDIA_KIND_SET } from "../media/slot";

// R7-G: the image fields are the media panel's; the hashes are never typed.
const MediaPanel = lazy(() => import("../media/MediaPanel"));
const MEDIA_OWN = new Set(["image", "display", "file_name"]);
// R8-A: the Hole wizard's size and class pickers, callout preview and the Thread's designation check (hole/HolePanel.tsx, lazy).
const HoleWizard = lazy(() => import("./hole/HolePanel"));
// Surfacing: the measured seam, stitch and fairing numbers (surfacing/SurfacingReadout.tsx, lazy).
const SurfacingReadout = lazy(() => import("./surfacing/SurfacingReadout"));
const SURFACING_READOUT = new Set(["match_surface", "blend_surface", "fair_surface", "knit", "boundary_surface", "fill", "offset_surface", "untrim", "unstitch", "reverse_normal"]);
const HOLE_PARTS: Record<string, Record<string, "size" | "class" | "designation">> = { hole: { size: "size", thread_class: "class" }, thread: { designation: "designation" } };

interface Props {
  def: FeatureDef;
  draft: Draft;
  /** The Component tab (the import feature's Replace file… names it). */
  tabId?: string;
  variables: Record<string, string>;
  /** The draft's status in the regeneration on screen (a preview, or the document). */
  status?: FeatureStatus;
  /** A preview is on its way; shown as a quiet line, never as an error. */
  updating: boolean;
  /** Why the last preview failed, if it did. */
  previewError?: string | null;
  activeField: string | null;
  /** Field errors; the caller passes them only after Done was tried. */
  errors: Record<string, string>;
  describe: (ref: string) => string;
  /** Every ref a selection field could take now, for its list (the keyboard's way to pick). */
  candidates?: (select: SelectKind) => string[];
  /** What a list's "Select all" takes for a kind of field, given what it holds (RefField `selectAll`). */
  selectAll?: (select: SelectKind, chosen: string[]) => { label: string; refs: string[] } | null;
  /** More about a list row than its name: its group, whether it is muted, a note after its name, its chain. */
  listInfo?: (select: SelectKind, ref: string) => ListInfo | undefined;
  /**
   * A tick in a list is deliberate (book survey 3d-b-07): the dialog's own preselection stops being one, so
   * unticking it removes it. Only a click on it in the view is read as a habitual pick and keeps it.
   */
  onListToggle?: () => void;
  readOnly: boolean;
  /** Why Done can't add the feature at all (a local document has no kernel): said up front, and on Done. */
  commitBlocked?: string | null;
  /** Warnings about what is picked (an edge another fillet already takes, R5F-13), with an optional fix each. */
  notes?: { text: string; action?: { label: string; run(): void } }[];
  /** One-click fixes for the rebuild's warning (Flip side, Make symmetric: R5F-08). */
  issueActions?: { label: string; run(): void }[];
  onActivateField: (key: string | null, select: SelectKind | null) => void;
  onChange: (key: string, value: ParamValue) => void;
  /** Several parameters at once, as one draft step. */
  onChangeParams?: (values: Record<string, ParamValue>) => void;
  onRename: (name: string) => void;
  onChipHover: (ref: string | null) => void;
  onDone: () => void;
  onCancel: () => void;
  onHelp: () => void;
  /** Collapse into the floating bottom-center quick HUD (everyday features). */
  onCompact?: () => void;
  /** R6: what the Derived and 3D sketch sections need. */
  r6?: {
    doc: Document;
    local: boolean;
    /** 3D sketch: picks on the model place points. */
    placing: boolean;
    onPlacing(on: boolean): void;
    /** 3D sketch: the kernel's resolved points. */
    resolved?: Record<string, [number, number, number]>;
  };
  /** R7-A Trim surface: clicks on the model pick pieces while `picking`. */
  r7a?: { picking: boolean; onPicking(on: boolean): void; bodies?: readonly RegenBody[] };
}

const QUICK: Partial<Record<SelectKind, string[]>> = {
  plane: ["plane:top", "plane:front", "plane:right"],
  axis: ["axis:x", "axis:y", "axis:z"],
};

// What a body operation does to material, drawn as the plan's operation glyphs (W2 "New | Add | Remove | Intersect").
const OPERATION_ICONS: Record<string, IconComponent> = {
  new: NewBody, add: BooleanUnion, union: BooleanUnion, remove: BooleanSubtract, subtract: BooleanSubtract, intersect: BooleanIntersect,
};
// "New body" squeezes four options out of the row; the glyph already says it is a body.
const SHORT_LABELS: Record<string, () => string> = { new: () => t("editor.newShort") };

interface ScriptParam {
  key: string;
  label?: string;
  type: string;
  default?: unknown;
  options?: string[];
  help?: string;
}

export function FeatureDialog(p: Props) {
  const { def, draft } = p;
  const params = draft.params;
  // An import's file and product have their own section (ImportFeaturePanel); the hash is never typed.
  const custom = def.kind === "import" ? IMPORT_OWN : def.kind === "derived" ? DERIVED_OWN : def.kind === "deform" ? DEFORM_OWN : MEDIA_KIND_SET.has(def.kind) ? MEDIA_OWN : null;
  const visible = def.params.filter((s) => s.kind.type !== "data" && !custom?.has(s.key) && isVisible(s, params, def));
  const opParam = def.kind === "mate" ? params.type : params.operation;
  const operation = opParam?.t === "choice" ? opParam.v : undefined;
  // Text fields remember their value on focus, so Esc can put it back before it cancels (plan §2.6).
  const focusText = useRef<{ key: string; text: string } | null>(null);
  // R8-A: what gc-core's hole resolver says is wrong, shown on that field.
  const [holeIssue, setHoleIssue] = useState<{ field: string; message: string } | null>(null);

  const onFocusCapture = (e: FocusEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    // React bubbles focus out of portals: a field's own list (a portalled menu) is not "another field".
    // Treating it as one ended picking, swapped the model under the open list and froze the page (R5F-12).
    if (!e.currentTarget.contains(t)) return;
    // Picks go to the selection field the user is in; any other field ends picking.
    if (!t.closest(".selbox")) p.onActivateField(null, null);
    const key = t.closest<HTMLElement>("[data-param]")?.dataset.param;
    const v = key ? params[key] : undefined;
    focusText.current = key && v && (v.t === "text" || v.t === "expr") ? { key, text: v.v } : null;
  };

  const onEscape = (e: KeyboardEvent<HTMLElement>) => {
    // An Esc right after a list closed was meant for the list; the next one closes the dialog.
    if (refListJustClosed()) return true;
    const f = focusText.current;
    const v = f ? params[f.key] : undefined;
    if (!f || !v || (v.t !== "text" && v.t !== "expr") || v.v === f.text) return false;
    if (!(e.target as HTMLElement).closest(`[data-param="${CSS.escape(f.key)}"]`)) return false;
    p.onChange(f.key, { t: v.t, v: f.text });
    return true;
  };

  // An edit opens on its first value: that is usually what the user came to change, and the canvas keeps
  // showing their feature. (Focusing a selection field activates it, which shows the model before the
  // feature.) A new feature opens on the selection field the Component made active.
  const focusKey = draft.isNew || p.readOnly ? null : visible.find((s) => VALUE_KINDS.has(s.kind.type))?.key ?? null;

  const layout = layoutFields(def, visible);
  // A folded group opens by itself once it is in use; the user can fold it again.
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const countOf = (key: string) => {
    const v = params[key];
    const r = v?.t === "expr" ? local.expr(v.v, p.variables) : null;
    return r && !r.error && r.value != null ? r.value : null;
  };
  const summary = patternSummary(def.kind, params, p.status?.data as PatternData | undefined, countOf);
  const field = (s: (typeof visible)[number]) => {
    const flip = s.kind.type === "refs" ? flipOf(def, s.key) : null;
    const flipValue = flip ? params[flip.key] ?? flip.default : null;
    const holePart = HOLE_PARTS[def.kind]?.[s.key];
    const generic = (
      <ParamField
        key={s.key}
        spec={s}
        value={params[s.key] ?? legacyValue(def.kind, s.key, params) ?? s.default}
        variables={p.variables}
        readOnly={p.readOnly}
        active={p.activeField === s.key}
        autoFocus={s.key === focusKey}
        error={p.errors[s.key] ?? (holeIssue?.field === s.key ? holeIssue.message : undefined)}
        describe={p.describe}
        candidates={p.candidates}
        selectAll={p.selectAll}
        listInfo={p.listInfo}
        onListToggle={p.onListToggle}
        flip={flip && flipValue ? { key: flip.key, label: flip.label, on: flipValue.t === "bool" && flipValue.v, set: (v) => p.onChange(flip.key, { t: "bool", v }) } : undefined}
        onActivate={() => p.onActivateField(s.key, s.kind.type === "refs" ? s.kind.select : null)}
        onChange={(v) => p.onChange(s.key, v)}
        onChipHover={p.onChipHover}
      />
    );
    if (s.key === "skip" && PATTERN_KINDS.has(def.kind)) {
      // The instances as a row of switches: one click leaves one out, or brings it back.
      const labels = instanceLabels((p.status?.data as PatternData | undefined)?.guide);
      const text = (params.skip?.t === "text" ? params.skip.v : "") ?? "";
      const left = new Set(skipNames(text));
      if (labels.length < 2) return generic;
      return (
        <div key={s.key} className="ps-skip">
          {generic}
          <div className="ps-instances" role="group" aria-label={t("editor.instances")}>
            {labels.map((l, i) => (
              <button
                key={l}
                type="button"
                className="ps-instance"
                aria-pressed={!left.has(l)}
                disabled={i === 0 || p.readOnly}
                title={i === 0 ? t("editor.instanceOriginal") : left.has(l) ? t("editor.instanceMake", { name: l }) : t("editor.instanceSkip", { name: l })}
                onClick={() => p.onChange("skip", { t: "text", v: toggleSkip(text, l) })}
              >
                {l}
              </button>
            ))}
          </div>
        </div>
      );
    }
    if (!holePart) return generic;
    return (
      <Suspense key={s.key} fallback={generic}>
        <HoleWizard part={holePart} def={def} params={params} variables={p.variables} readOnly={p.readOnly} issue={holeIssue} onChange={p.onChange} />
      </Suspense>
    );
  };

  const scriptParams = def.kind === "script" ? (p.status as { data?: { params?: ScriptParam[] } } | undefined)?.data?.params ?? [] : [];
  const issue = p.status && p.status.status !== "ok" && p.status.message !== "suppressed" ? p.status : null;

  const issueBanner = issue ? (
    <p className={`ps-dialog-issue is-${issue.status}`} role="status">
      {issue.status === "error" ? <CircleAlert size={16} aria-hidden="true" /> : <TriangleAlert size={16} aria-hidden="true" />}
      <span>{issue.status === "error" && issue.message ? plainError(issue.message, p.describe).full : statusMessage(issue.message ?? (issue.status === "error" ? t("editor.fails") : t("editor.warned")))}</span>
      {!p.readOnly && p.issueActions?.map((a) => (
        <Button key={a.label} size="sm" variant="secondary" className="ps-issue-fix" onClick={a.run}>
          {a.label}
        </Button>
      ))}
    </p>
  ) : null;
  const noteBanners = p.notes?.map((n) => (
    <p key={n.text} className="ps-dialog-issue is-warning ps-dialog-pick-note" role="status">
      <TriangleAlert size={16} aria-hidden="true" />
      <span>{n.text}</span>
      {n.action && !p.readOnly && (
        <Button size="sm" variant="secondary" onClick={n.action.run}>
          {n.action.label}
        </Button>
      )}
    </p>
  ));
  const statusLine = PATTERN_KINDS.has(def.kind) && !p.readOnly ? (
    // Patterns always keep this line, so the dialog never jumps as the count comes and goes.
    <p className="ps-dialog-note ps-pattern-note" role="status">
      {p.updating ? <Spinner size={12} label={t("editor.updatingLabel")} /> : p.previewError ? <TriangleAlert size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      <span>{p.updating ? t("editor.updating") : p.previewError ?? summary ?? t("editor.patternHint")}</span>
    </p>
  ) : p.updating || p.previewError ? (
    <p className="ps-dialog-note" role="status">
      {p.updating ? <Spinner size={12} label={t("editor.updatingLabel")} /> : <TriangleAlert size={14} aria-hidden="true" />}
      <span>{p.updating ? t("editor.updating") : p.previewError}</span>
    </p>
  ) : null;

  return (
    <FloatingPanel
      className="feature-dialog ps-dialog"
      persistKey="partstudio.feature-dialog"
      title={draft.name}
      icon={featureKindIcon(def.kind, operation)}
      name={draft.name}
      nameLabel={t("editor.featureName")}
      onNameChange={p.readOnly ? undefined : p.onRename}
      // "Circular pattern 1 · Circular pattern" says it twice and squeezes the name; a renamed feature keeps its kind beside it.
      // Default names are English ("Extrude 1"), so a translated label is checked too.
      typeLabel={[def.label, featureLabel(def)].some((l) => draft.name.trim().toLowerCase().startsWith(l.toLowerCase())) ? undefined : featureLabel(def)}
      onHelp={p.onHelp}
      onDone={p.onDone}
      onCancel={p.onCancel}
      onEscape={onEscape}
      doneDisabledReason={p.readOnly ? VIEW_ONLY : p.commitBlocked ?? undefined}
      footer={
        // Warnings live down here, under every control: shown above the fields they pushed them down as the
        // preview came and went, and clicks landed on the wrong control (usability run). The line is always there.
        p.readOnly && !issue ? undefined : (
          <div className="ps-dialog-foot">
            {issueBanner}
            {noteBanners}
            {statusLine ?? (!p.readOnly && !issue && !p.notes?.length ? <p className="ps-dialog-note ps-dialog-keys">{t("editor.keys")}</p> : null)}
          </div>
        )
      }
    >
      <div className="ps-dialog-summary-row">
        <p className="ps-dialog-summary">{featureSummary(def)}</p>
        {p.onCompact && (
          <Button size="sm" variant="ghost" icon={Minimize2} className="ps-dialog-compact-btn" onClick={p.onCompact}>
            {t("editor.quickHud")}
          </Button>
        )}
      </div>
      {p.commitBlocked && (
        <p className="ps-dialog-issue is-warning" role="note">
          {p.commitBlocked.includes(NEEDS_SERVER) || /\bserver\b/i.test(p.commitBlocked) ? (
            <ServerOff size={16} aria-hidden="true" />
          ) : (
            <TriangleAlert size={16} aria-hidden="true" />
          )}
          <span>{p.commitBlocked}</span>
        </p>
      )}
      <div className="ps-dialog-fields" onFocusCapture={onFocusCapture}>
        {def.kind === "import" && (
          <ImportFeaturePanel
            tabId={p.tabId ?? ""}
            featureId={draft.id}
            params={params}
            data={p.status?.data as ImportFeatureData | undefined}
            readOnly={p.readOnly}
            onChange={p.onChange}
            onChangeMany={p.onChangeParams}
          />
        )}
        {def.kind === "derived" && p.r6 && (
          <DerivedPanel
            doc={p.r6.doc}
            tabId={p.tabId ?? ""}
            params={params}
            data={p.status?.data as DerivedData | undefined}
            readOnly={p.readOnly}
            local={p.r6.local}
            onChangeMany={(v) => (p.onChangeParams ? p.onChangeParams(v) : Object.entries(v).forEach(([k, x]) => p.onChange(k, x)))}
          />
        )}
        {/* R7-G: a canvas's or decal's image and Calibrate (media/MediaPanel.tsx, lazy). */}
        {MEDIA_KIND_SET.has(def.kind) && (
          <Suspense fallback={null}>
            <MediaPanel kind={def.kind as "canvas" | "decal"} featureId={draft.id} params={params} readOnly={p.readOnly} onChangeMany={(v) => (p.onChangeParams ? p.onChangeParams(v) : Object.entries(v).forEach(([k, x]) => p.onChange(k, x)))} />
          </Suspense>
        )}
        {def.kind === "sketch3d" && p.r6 && (
          <Sketch3dPanel params={params} resolved={p.r6.resolved} placing={p.r6.placing} readOnly={p.readOnly} describe={p.describe} onPlacing={p.r6.onPlacing} onChange={p.onChange} />
        )}
        {def.kind === "hole" && (
          <Suspense fallback={<div className="hole-preview-reserve" />}>
            <HoleWizard part="preview" def={def} params={params} variables={p.variables} readOnly={p.readOnly} visible={visible.map((v) => v.key)} onIssue={setHoleIssue} onChange={p.onChange} />
          </Suspense>
        )}
        {layout.main.map(field)}
        {def.kind === "deform" && (
          <DeformPanel
            featureId={draft.id}
            params={params}
            data={p.status?.data as DeformData | undefined}
            status={p.status}
            updating={!!p.updating}
            readOnly={p.readOnly}
            onChange={p.onChange}
            onChangeParams={(v) => (p.onChangeParams ? p.onChangeParams(v) : Object.entries(v).forEach(([k, x]) => p.onChange(k, x)))}
          />
        )}
        {def.kind === "fill" && p.r7a?.bodies && (
          <FillLoopsPanel
            bodies={p.r7a.bodies}
            current={params.edges?.t === "refs" ? params.edges.v : []}
            readOnly={p.readOnly}
            describe={p.describe}
            onUse={(edges) => p.onChange("edges", { t: "refs", v: edges })}
          />
        )}
        {def.kind === "trim" && p.r7a && (
          <TrimPiecesPanel
            data={p.status?.data}
            picking={p.r7a.picking}
            readOnly={p.readOnly}
            describe={p.describe}
            onPicking={p.r7a.onPicking}
            onChangeParams={(v) => (p.onChangeParams ? p.onChangeParams(v) : Object.entries(v).forEach(([k, x]) => p.onChange(k, x)))}
          />
        )}
        {layout.sections.map(({ section, specs }) => (
          <Collapsible
            key={section.id}
            className="ps-dialog-section"
            title={phrase(section.title)}
            open={openSections[section.id] ?? sectionInUse(section, params)}
            onOpenChange={(o) => {
              setOpenSections((m) => ({ ...m, [section.id]: o }));
              // An opened section can sit below the dialog's fold (book survey 3d-c-05): bring it into view.
              if (o) requestAnimationFrame(() => document.querySelector(`[data-section="${section.id}"]`)?.scrollIntoView({ block: "nearest" }));
            }}
          >
            <div className="ps-dialog-section-fields" data-section={section.id}>{specs.map(field)}</div>
          </Collapsible>
        ))}
        {SURFACING_READOUT.has(def.kind) && p.status?.data != null && (
          <Suspense fallback={null}>
            <SurfacingReadout kind={def.kind} data={p.status.data as Record<string, unknown>} failed={p.status.status === "error"} updating={!!p.updating} />
          </Suspense>
        )}
        {(def.kind === "spring" || def.kind === "coil") && (
          <FormReadout kind={def.kind} data={p.status?.status === "error" ? undefined : (p.status?.data as Record<string, unknown> | undefined)} updating={!!p.updating} />
        )}
        {scriptParams.length > 0 && (
          <fieldset className="ps-script-params">
            <legend>{t("editor.scriptParams")}</legend>
            {scriptParams.map((sp) => {
              const values = params.values?.t === "json" ? ((params.values.v as Record<string, unknown>) ?? {}) : {};
              const cur = values[sp.key] ?? sp.default;
              const set = (v: unknown) => p.onChange("values", { t: "json", v: { ...values, [sp.key]: v } });
              const id = `sp-${sp.key}`;
              const label = sp.label || sp.key;
              if (sp.type === "bool") {
                return <Checkbox key={sp.key} id={id} label={label} checked={cur === true || cur === "true"} disabled={p.readOnly} onCheckedChange={set} />;
              }
              if (sp.type === "choice") {
                return (
                  <Field key={sp.key} label={label} hint={sp.help}>
                    <Select id={id} value={String(cur ?? "")} disabled={p.readOnly} onValueChange={set} options={(sp.options ?? []).map((o) => ({ value: o, label: o }))} />
                  </Field>
                );
              }
              if (sp.type === "text") {
                return (
                  <Field key={sp.key} label={label} hint={sp.help}>
                    <Input id={id} value={String(cur ?? "")} disabled={p.readOnly} onChange={(e) => set(e.target.value)} />
                  </Field>
                );
              }
              return (
                <ExprField key={sp.key} id={id} label={label} text={String(cur ?? "")} kind={sp.type === "count" ? "count" : sp.type} variables={p.variables} readOnly={p.readOnly} onChange={set} />
              );
            })}
          </fieldset>
        )}
      </div>
    </FloatingPanel>
  );
}

const VALUE_KINDS = new Set(["length", "angle", "scalar", "count", "text"]);
const IMPORT_OWN = new Set(["blob", "file_name", "product", "unit"]);
const DERIVED_OWN = new Set(["document", "version", "tab", "configuration", "source_name"]);

/** A list row's extras (RefOption), and `note`, said after its name ("used by Extrude 1"). */
export interface ListInfo {
  group?: string;
  muted?: boolean;
  note?: string;
  chain?: string[];
}

/** A direction's "Opposite direction" switch, drawn as a toggle on the direction's row. */
interface Flip {
  key: string;
  label: string;
  on: boolean;
  set: (on: boolean) => void;
}

function ParamField({ spec, value, variables, active, autoFocus, readOnly, error, describe, candidates, selectAll, listInfo, onListToggle, flip, onActivate, onChange, onChipHover }: {
  spec: ParamSpec;
  value: ParamValue;
  variables: Record<string, string>;
  active: boolean;
  /** Where focus lands when the dialog opens (FloatingPanel's `data-autofocus`). */
  autoFocus: boolean;
  readOnly: boolean;
  error?: string;
  describe: (ref: string) => string;
  candidates?: (select: SelectKind) => string[];
  selectAll?: (select: SelectKind, chosen: string[]) => { label: string; refs: string[] } | null;
  listInfo?: (select: SelectKind, ref: string) => ListInfo | undefined;
  onListToggle?: () => void;
  flip?: Flip;
  onActivate: () => void;
  onChange: (v: ParamValue) => void;
  onChipHover: (ref: string | null) => void;
}) {
  const k = spec.kind;
  const id = `fp-${spec.key}`;
  const name = paramLabel(spec);
  const help = paramHelp(spec);
  const label = help ? <span title={help}>{name}</span> : name;
  if (k.type === "length" || k.type === "angle" || k.type === "scalar" || k.type === "count") {
    return (
      <div data-param={spec.key}>
        <ExprField id={id} label={label} text={exprText(value) ?? ""} kind={k.type} variables={variables} readOnly={readOnly} autoFocus={autoFocus} error={error} onChange={(v) => onChange({ t: "expr", v })} />
      </div>
    );
  }
  if (k.type === "bool") {
    return <Checkbox id={id} label={label} checked={value.t === "bool" && value.v} disabled={readOnly} onCheckedChange={(v) => onChange({ t: "bool", v })} />;
  }
  if (k.type === "choice") {
    const cur = value.t === "choice" ? value.v : "";
    const ops = k.options.every(([v]) => OPERATION_ICONS[v]);
    const options = k.options.map(([v, l]) => (ops ? { value: v, label: SHORT_LABELS[v]?.() ?? choiceLabel(l, spec.key), icon: OPERATION_ICONS[v] } : { value: v, label: choiceLabel(l, spec.key) }));
    return (
      <Field label={label} htmlFor={id}>
        {k.options.length <= 4 ? (
          <Segmented id={id} aria-label={name} value={cur} options={options} fullWidth disabled={readOnly} onValueChange={(v) => onChange({ t: "choice", v })} />
        ) : (
          <Select id={id} value={cur} options={options} disabled={readOnly} onValueChange={(v) => onChange({ t: "choice", v })} />
        )}
      </Field>
    );
  }
  if (k.type === "text") {
    const text = value.t === "text" ? value.v : "";
    return (
      <div data-param={spec.key}>
        <Field label={label} htmlFor={id} error={error}>
          {spec.key === "source" ? (
            <Textarea id={id} className="ps-code" rows={10} value={text} disabled={readOnly} spellCheck={false} data-autofocus={autoFocus || undefined} onChange={(e) => onChange({ t: "text", v: e.target.value })} />
          ) : (
            <Input id={id} value={text} disabled={readOnly} data-autofocus={autoFocus || undefined} onChange={(e) => onChange({ t: "text", v: e.target.value })} />
          )}
        </Field>
      </div>
    );
  }
  if (k.type === "refs") {
    const refs = value.t === "refs" ? value.v : [];
    const quick = QUICK[k.select] ?? [];
    const set = (v: string[]) => onChange({ t: "refs", v });
    // An empty profile field offers its list's "Select all of Sketch N" as a button too: a sketch of several
    // regions (a plate and its bosses) is one click, without finding the list (book survey 3D-28).
    // It stays once picks are made (disabled when it adds nothing): the row going away moved every field below
    // it up under the pointer (usability run).
    const regionsField = k.select === "sketch_regions" && k.max !== 1 && !readOnly;
    const bulk = regionsField ? selectAll?.(k.select, refs) ?? null : null;
    const bulkShown = !!bulk && bulk.refs.length > 1;
    const bulkAdds = !!bulk && bulk.refs.some((r) => !refs.includes(r));
    return (
      <div className={k.max === 1 || k.select === "bodies" ? "ps-ref" : "ps-ref ps-ref-many"}>
        <RefField
          id={id}
          label={name}
          required={k.min > 0}
          active={active}
          refs={refs.map((r) => ({ ref: r, label: describe(r) }))}
          count={refs.length > 1 ? refCount(refs, k.select, plural) : undefined}
          prompt={phrase(refPrompt(k.select))}
          error={error}
          disabled={readOnly}
          onActivate={onActivate}
          onRemove={(r) => set(refs.filter((x) => x !== r))}
          onChipHover={onChipHover}
          options={candidates ? () => candidates(k.select).map((r): RefOption => {
            const i = listInfo?.(k.select, r);
            return { ref: r, label: i?.note ? `${describe(r)} · ${i.note}` : describe(r), group: i?.group, muted: i?.muted, chain: i?.chain };
          }) : undefined}
          onToggle={(r) => {
            onListToggle?.();
            set(k.max === 1 ? [r] : refs.includes(r) ? refs.filter((x) => x !== r) : [...refs, r]);
          }}
          onSetAll={k.max === 1 ? undefined : (all) => set(all)}
          selectAll={selectAll && k.max !== 1 ? (chosen) => selectAll(k.select, chosen) : undefined}
        />
        {(quick.length > 0 || flip || bulkShown) && (
          <div className="ps-quick-row">
            {bulkShown && bulk && (
              <Button size="sm" variant="ghost" className="ps-select-all" {...why(!bulkAdds && t("editor.allRegionsPicked"))} onClick={() => { onListToggle?.(); set(bulk.refs); }}>
                {bulk.label}
              </Button>
            )}
            {quick.length > 0 && (
              <div className="ps-quick" role="group" aria-label={t("editor.standardChoices", { name })}>
                {quick.map((q) => {
                  const on = refs.includes(q);
                  return (
                    <Button key={q} size="sm" variant={on ? "secondary" : "ghost"} aria-pressed={on} {...why(readOnly && VIEW_ONLY)}
                      onClick={() => set(k.max === 1 ? [q] : on ? refs.filter((x) => x !== q) : [...refs, q])}>
                      {describe(q)}
                    </Button>
                  );
                })}
              </div>
            )}
            {flip && (
              <IconButton
                id={`fp-${flip.key}`}
                className="ps-flip"
                icon={ArrowLeftRight}
                label={phrase(flip.label)}
                description={flip.on ? t("editor.flipOn") : t("editor.flipOff")}
                size={24}
                pressed={flip.on}
                variant={flip.on ? "subtle" : "ghost"}
                {...why(readOnly && VIEW_ONLY)}
                onClick={() => flip.set(!flip.on)}
              />
            )}
          </div>
        )}
      </div>
    );
  }
  return null;
}

const UNIT: Record<string, string | undefined> = { length: "mm", angle: "°" };

/**
 * An expression field: a number with the field's unit, or any gc-core
 * expression ("width / 2", "1 in"). What an expression comes to shows under
 * it; a problem shows as a quiet hint while typing and turns into an error
 * only after Done was tried.
 */
function ExprField({ id, label, text, kind, variables, readOnly, autoFocus, error, onChange }: {
  id: string;
  label: React.ReactNode;
  text: string;
  kind: string;
  variables: Record<string, string>;
  readOnly: boolean;
  autoFocus?: boolean;
  error?: string;
  onChange: (v: string) => void;
}) {
  const unit = UNIT[kind];
  const angle = kind === "angle";
  const evald = useMemo(() => (text.trim() === "auto" ? null : local.expr(text, variables)), [text, variables]);
  // Angles read "30°" but are kept as "30 deg" (draft.ts). The field keeps what the user typed
  // ("30 °", "30 deg") while it means the stored text, so a keystroke never rewrites it.
  const typed = useRef<string | null>(null);
  const shown = !angle ? text : typed.current != null && angleStored(typed.current) === text ? typed.current : angleShown(text);
  // A number, alone or in the field's unit: the unit shows as a suffix and the arrow keys step it.
  // An expression ("10 mm * 2") gets neither; what it comes to shows under it.
  const plain = new RegExp(`^\\s*-?(\\d+(\\.\\d*)?|\\.\\d+)\\s*${unit ? `(${unit})?` : ""}\\s*$`).test(shown);
  const numeric = plain || !shown.trim();
  let hint: string | undefined;
  if (text.trim() === "auto") hint = t("editor.standardValue");
  else if (evald?.error) hint = text.trim() ? sentence(evald.error) : undefined;
  else if (!plain && evald?.value != null) hint = `= ${formatValue(evald.value, evald.dim ?? "scalar", kind)}`;
  return (
    <Field label={label} htmlFor={id} hint={error ? undefined : hint} error={error}>
      <ExprInput
        id={id}
        variables={variables}
        className="ps-expr"
        value={shown}
        unit={numeric ? unit : undefined}
        integer={kind === "count"}
        disabled={readOnly}
        data-autofocus={autoFocus || undefined}
        onChange={(t) => {
          typed.current = t;
          onChange(angle ? angleStored(t) : t);
        }}
      />
    </Field>
  );
}

function formatValue(v: number, dim: string, kind: string) {
  const n = Number(v.toFixed(4));
  if (dim === "length" || (kind === "length" && dim === "scalar")) return `${n} mm`;
  if (dim === "angle" || (kind === "angle" && dim === "scalar")) return `${n}°`;
  // Another dimension shows as such ("16.6667 length^-1"), not as a bare number that reads as fine.
  return dim === "scalar" ? String(n) : `${n} ${dim}`;
}
