/**
 * Assembly variants in the UI (design in context, M2; ADR 0012): switching
 * the active variant, saving the parts as one, updating or reverting it, the
 * matrix that sets each part per variant, and blink compare: hold B to see
 * the compared variant in place, at the same camera.
 */
import { phrase } from "../../../i18n";
import { Check, Copy, Plus } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import type { Document, Op } from "../../../doc/types";
import { local } from "../../../kernel/local";
import { Button, Dialog, Field, IconButton, Input, Select, toast } from "../../../ui";
import { isLinked } from "../crossDoc";
import { displayName, newId, type Instance } from "../model";
import { offWhen } from "../../offWhen";
import { configsOf } from "./useIterations";
import { iterationsOf } from "./iterations";
import {
  activeVariantId, applyVariantOps, captureVariant, clearActiveOp, describeChanges, differingInstances, isModified, previewOf, removeVariantOp, setVariantOp, variantsOf,
  type Variant, type VariantPart,
} from "./variants";

export interface UseVariantsArgs {
  doc: Document;
  asmTab: string;
  collections: Record<string, Record<string, unknown>>;
  instances: readonly Instance[];
  readOnly: boolean;
  editReason: string | null;
  apply: (ops: Op[]) => unknown;
  /** Shows a preview (or ends it with null) without writing anything. */
  setPreview: (parts: Record<string, VariantPart> | null) => void;
}

/** "Iteration B", "Original · Thin", "Suppressed". */
export function partLabel(doc: Document, p: VariantPart): string {
  if (p.suppressed) return "Suppressed";
  const it = iterationsOf(doc, p.tab).find((i) => i.tabId === p.tab);
  const base = it ? (it.original ? "Original" : `Iteration ${it.label}`) : (doc.tabs[p.tab]?.name ?? "Linked part");
  const cfg = p.configuration ? ` · ${p.configuration}` : "";
  const ver = p.version === undefined ? "" : p.version ? " · pinned version" : " · workspace";
  return `${base}${cfg}${ver}`;
}

export function useVariants(a: UseVariantsArgs) {
  const variants = useMemo(() => variantsOf(a.collections), [a.collections]);
  const activeId = activeVariantId(a.collections);
  const active = variants.find((v) => v.id === activeId) ?? null;
  const modified = isModified(active, a.instances);
  const [compareId, setCompareId] = useState<string | null>(null);
  const compare = variants.find((v) => v.id === compareId && v.id !== activeId) ?? variants.find((v) => v.id !== activeId) ?? null;
  const [blinking, setBlinking] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [matrixOpen, setMatrixOpen] = useState(false);
  const label = (p: VariantPart) => partLabel(a.doc, p);
  const roReason = a.readOnly ? (a.editReason ?? "You can view this assembly but not change it.") : null;

  const switchTo = (v: Variant) => {
    if (a.readOnly) return;
    const changes = describeChanges(v, a.instances, label, (i) => displayName(i.name));
    a.apply(applyVariantOps(a.asmTab, v, a.instances));
    toast({
      title: `Variant: ${v.name}`,
      description: changes.length ? `${changes.length} ${changes.length === 1 ? "part changed" : "parts changed"}: ${changes.slice(0, 3).join(", ")}${changes.length > 3 ? "…" : ""}` : "The parts already matched it.",
    });
  };
  const saveAs = (name: string) => {
    const order = local.orderKeyBetween(variants.at(-1)?.order ?? null, null);
    const v = captureVariant(newId("v"), name, order, a.instances);
    a.apply([setVariantOp(a.asmTab, v), ...applyVariantOps(a.asmTab, v, a.instances)]);
    toast({ title: `Saved variant ${name}`, description: "Switch variants in the Iterations & variants panel, or hold B to compare." });
  };
  const update = () => {
    if (active) a.apply([setVariantOp(a.asmTab, captureVariant(active.id, active.name, active.order, a.instances))]);
  };
  const revert = () => {
    if (active) switchTo(active);
  };
  const remove = (v: Variant) => {
    a.apply([removeVariantOp(a.asmTab, v.id), ...(v.id === activeId ? [clearActiveOp(a.asmTab)] : [])]);
    toast({ title: `Deleted variant ${v.name}`, description: "The parts stay as they are.", action: { label: "Undo", run: () => a.apply([setVariantOp(a.asmTab, v)]) } });
  };

  // Blink: the compared variant shows while B is held; the parts that differ are outlined.
  useEffect(() => {
    setBlinking(false);
    if (!compare) return;
    const typing = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || !!t.closest("[role=dialog],[role=menu],[role=listbox]"));
    };
    const down = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "b" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
      setBlinking(true);
    };
    const up = (e: KeyboardEvent) => e.key.toLowerCase() === "b" && setBlinking(false);
    const blur = () => setBlinking(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [compare]);
  const blinkParts = useMemo(() => (blinking && compare ? previewOf(compare, a.instances) : null), [blinking, compare, a.instances]);
  useEffect(() => a.setPreview(blinkParts), [blinkParts]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => a.setPreview(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Instances that differ from the compared variant (outlined while blinking). */
  const differing = useMemo(() => (compare ? differingInstances(compare, a.instances).map((i) => i.id) : []), [compare, a.instances]);

  const dialogs = (
    <>
      <SaveVariantDialog open={saveOpen} onOpenChange={setSaveOpen} taken={variants.map((v) => v.name)} onSave={saveAs} />
      <VariantMatrix open={matrixOpen} onOpenChange={setMatrixOpen} doc={a.doc} asmTab={a.asmTab} instances={a.instances} variants={variants} activeId={activeId}
        apply={a.apply} roReason={roReason} onSwitch={switchTo} onNew={() => setSaveOpen(true)} />
    </>
  );

  return {
    variants, active, modified, compare, setCompareId, blinking, setBlinking, differing, dialogs, roReason, switchTo, update, revert, remove,
    openMatrix: () => setMatrixOpen(true), openSave: () => setSaveOpen(true),
  };
}

export type VariantsApi = ReturnType<typeof useVariants>;

function SaveVariantDialog({ open, onOpenChange, taken, onSave }: { open: boolean; onOpenChange: (o: boolean) => void; taken: string[]; onSave: (name: string) => void }) {
  const [name, setName] = useState("");
  useEffect(() => {
    if (!open) return;
    for (let n = taken.length + 1; ; n++) {
      if (!taken.includes(`Variant ${n}`)) {
        setName(`Variant ${n}`);
        break;
      }
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const clash = taken.includes(name.trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || clash) return;
    onSave(name.trim());
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={phrase("Save parts as a variant")} size={400} onSubmit={submit}
      description="A variant remembers which iteration and configuration each part uses, and which parts are suppressed."
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>{phrase("Cancel")}</Button><Button type="submit" variant="primary" {...offWhen(!name.trim() ? "Type a name" : clash ? "Another variant has this name" : null)}>{phrase("Save variant")}</Button></>}>
      <Field label="Name" error={clash ? "Another variant has this name." : undefined}>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoFocus />
      </Field>
    </Dialog>
  );
}

interface MatrixProps {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  doc: Document;
  asmTab: string;
  instances: readonly Instance[];
  variants: Variant[];
  activeId: string | null;
  apply: (ops: Op[]) => unknown;
  roReason: string | null;
  onSwitch: (v: Variant) => void;
  onNew: () => void;
}

const SUPPRESSED = "suppressed";
const enc = (p: VariantPart) => (p.suppressed ? SUPPRESSED : JSON.stringify([p.tab, p.configuration ?? null, p.version === undefined ? 0 : p.version]));
const dec = (s: string, fallback: VariantPart): VariantPart => {
  if (s === SUPPRESSED) return { ...fallback, suppressed: true };
  const [tab, configuration, version] = JSON.parse(s) as [string, string | null, string | null | 0];
  return { tab, configuration, ...(version === 0 ? {} : { version }), suppressed: false };
};

/** Parts down, variants across; each cell picks what that part is in that variant. */
function VariantMatrix({ open, onOpenChange, doc, asmTab, instances, variants, activeId, apply, roReason, onSwitch, onNew }: MatrixProps) {
  const optionsFor = (inst: Instance, current: VariantPart) => {
    const seen = new Map<string, string>();
    // Another document's part keeps its own source; this document's parts offer every iteration and configuration.
    if (!isLinked(inst.source) && inst.kind !== "assembly") {
      for (const it of iterationsOf(doc, inst.source.tab)) {
        for (const c of [null, ...configsOf(doc, it.tabId)]) {
          const p: VariantPart = { tab: it.tabId, configuration: c };
          seen.set(enc(p), partLabel(doc, p));
        }
      }
    }
    const live = { ...current, suppressed: false };
    seen.set(enc(live), partLabel(doc, live));
    seen.set(SUPPRESSED, "Suppressed");
    return [...seen.entries()].map(([value, label]) => ({ value, label }));
  };
  const setCell = (v: Variant, inst: Instance, p: VariantPart) => {
    const next: Variant = { ...v, parts: { ...v.parts, [inst.id]: p } };
    const ops: Op[] = [setVariantOp(asmTab, next)];
    // Editing the active variant changes the parts too, so the view shows what the cell says.
    if (v.id === activeId) ops.push(...applyVariantOps(asmTab, next, instances).filter((o) => o.op === "set_entry" && o.collection === "instances"));
    apply(ops);
  };
  const rename = (v: Variant, name: string) => name.trim() && name.trim() !== v.name && apply([setVariantOp(asmTab, { ...v, name: name.trim() })]);
  const duplicate = (v: Variant) => apply([setVariantOp(asmTab, { ...v, id: newId("v"), name: `${v.name} copy`, order: local.orderKeyBetween(variants.at(-1)?.order ?? null, null) })]);
  const recipeOrCurrent = (v: Variant, i: Instance): VariantPart =>
    v.parts[i.id] ?? { tab: i.source.tab, configuration: i.source.configuration ?? null, ...(isLinked(i.source) ? { version: i.source.version ?? null } : {}), suppressed: i.suppressed };
  const base = variants[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={phrase("Variants")} size={800}
      description="Each column is a variant: pick, for every part, the iteration or configuration it uses. Cells that differ from the first column are tinted."
      footer={<><Button variant="secondary" icon={Plus} onClick={onNew} {...offWhen(roReason)}>{phrase("New variant from the parts as they are")}</Button><Button variant="primary" onClick={() => onOpenChange(false)}>{phrase("Done")}</Button></>}>
      {!variants.length ? (
        <p className="dt-matrix-empty">{phrase("No variants yet. Set the parts the way you want them, then save them as a variant.")}</p>
      ) : (
        <div className="dt-matrix-wrap">
          <table className="dt-matrix">
            <thead>
              <tr>
                <th scope="col">{phrase("Part")}</th>
                {variants.map((v) => (
                  <th key={v.id} scope="col" className={v.id === activeId ? "is-active" : undefined}>
                    <span className="dt-matrix-head">
                      <VariantNameInput name={v.name} disabled={!!roReason} onRename={(next) => rename(v, next)} />
                      {v.id === activeId ? (
                        <span className="dt-matrix-active"><Check size={12} aria-hidden="true" />{phrase("In use")}</span>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={() => onSwitch(v)} {...offWhen(roReason)}>{phrase("Use")}</Button>
                      )}
                      <IconButton size={24} icon={Copy} label={`Duplicate ${v.name}`} onClick={() => duplicate(v)} {...offWhen(roReason)} />
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {instances.map((i) => (
                <tr key={i.id}>
                  <th scope="row" className="ui-truncate">{displayName(i.name)}</th>
                  {variants.map((v) => {
                    const p = recipeOrCurrent(v, i);
                    const differs = v !== base && enc(p) !== enc(recipeOrCurrent(base, i));
                    return (
                      <td key={v.id} className={differs ? "is-different" : undefined}>
                        <Select size={24} aria-label={`${displayName(i.name)} in ${v.name}`} value={enc(p)} options={optionsFor(i, p)} disabled={!!roReason}
                          onValueChange={(val) => setCell(v, i, dec(val, p))} />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  );
}

function VariantNameInput({ name, disabled, onRename }: { name: string; disabled: boolean; onRename: (next: string) => void }) {
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  return (
    <Input size={24} aria-label={`Name of variant ${name}`} value={draft} disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const trimmed = draft.trim();
        if (!trimmed) setDraft(name);
        else onRename(trimmed);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        else if (e.key === "Escape") {
          setDraft(name);
          (e.target as HTMLInputElement).blur();
        }
      }} />
  );
}
