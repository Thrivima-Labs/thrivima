/**
 * The standard parts browser (lazy). Two views:
 *
 * - Parts: categories, search, a picture per family, the size pickers (or
 *   custom sizes: a belt's centre distance, a cut length) and a live preview,
 *   then Insert into the assembly, the Component, a new library Component,
 *   or, in local mode, an OpenSCAD tab. Pick a family, configure, insert;
 *   the dialog stays open, since parts often go in several at a time.
 * - Fasteners: the assembly's holes, each with the screw its stack needs
 *   (SolidWorks Smart Fasteners): size from the Hole feature, length from the
 *   parts it passes through, rounded up to a standard length.
 */
import { phrase } from "../i18n";
import {
  allPicks, CATEGORIES, customPick, defaultPick, LIBRARY, libraryMeta, placeBelt, planAssemblyInsert, planBeltInsert, planLibraryTab,
  planStudioInsert, previewScad, pulleyMate, pulleySite, searchLibrary,
  type LibraryPick, type PlanContext,
} from "@graphicad/ai-core/src/library";
import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DocSession } from "../doc/session";
import type { Document, Op, Tab } from "../doc/types";
import { local } from "../kernel/local";
import { newTabId } from "../shell/tabs";
import type { AssemblyInsertContext } from "../tabs/assembly/insertSources";
import { isLinked } from "../tabs/assembly/crossDoc";
import { newId } from "../tabs/assembly/model";
import { cachedThumbnail, paintThumbnail } from "../tabs/assembly/partThumbnail";
import { offWhen } from "../tabs/offWhen";
import { Badge, Button, Checkbox, Dialog, Field, Input, NumberInput, plural, Segmented, Select, Spinner, toast, usePersistentState } from "../ui";
import { LIBRARY_LOCAL_REASON, type LibraryRequest } from "./bus";
import { pickKey, previewMesh, type PreviewMesh } from "./preview";
import { SmartFastenerView } from "./SmartFasteners";
import "../styles/library.css";

interface Props {
  request: LibraryRequest | null;
  onClose: () => void;
  session: DocSession;
  server: boolean;
  readOnlyReason: string | null;
  openTab: (tabId: string) => void;
}

type TargetChoice = "assembly" | "studio" | "tab" | "scad";

const planCtx = (doc: Document): PlanContext => ({
  doc: doc as unknown as PlanContext["doc"],
  newId: (p) => (p === "t" ? newTabId("part_studio") : newId(p)),
  between: local.orderKeyBetween,
});

export default function LibraryBrowser({ request, onClose, session, server, readOnlyReason, openTab }: Props) {
  const [view, setView] = useState<"parts" | "fasteners" | "belt">("parts");
  const asm = request?.target.kind === "assembly" ? request.target.ctx : null;
  useEffect(() => {
    if (request) setView(request.belt ? "belt" : request.fastener ? "fasteners" : "parts");
  }, [request]);
  const open = !!request;
  if (view === "belt" && request?.belt && asm) {
    return (
      <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={phrase("Belt between pulleys")} description="A closed GT2 belt round the two pulleys, exactly where they are." size={560} className="lib-dialog lib-belt-dialog">
        <BeltView ctx={asm} pulleys={request.belt.pulleys} session={session} onClose={onClose} />
      </Dialog>
    );
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={view === "fasteners" ? "Fasteners for holes" : "Standard parts"}
      description={view === "fasteners" ? "Each hole's screw is sized to the parts it passes through." : "Parametric, exact parts: pick a size and insert it."}
      size={800}
      className="lib-dialog"
    >
      {asm && server && (
        <Segmented
          aria-label={phrase("Show")}
          size={28}
          className="lib-views"
          value={view}
          onValueChange={(v) => setView(v as "parts" | "fasteners")}
          options={[{ value: "parts", label: "Parts" }, { value: "fasteners", label: "Fasteners for holes" }]}
        />
      )}
      {request && view === "parts" && (
        <PartsView request={request} session={session} server={server} readOnlyReason={readOnlyReason} openTab={openTab} onClose={onClose} />
      )}
      {request && view === "fasteners" && asm && (
        <SmartFastenerView ctx={asm} start={request.fastener ?? {}} session={session} onClose={onClose} />
      )}
    </Dialog>
  );
}

// ------------------------------------------------------------------ pictures

/** A part's flat-shaded picture from its preview mesh, in the theme's part colour. */
function Picture({ pick, size, fn, urgent, label }: { pick: LibraryPick; size: number; fn: number; urgent?: boolean; label?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const key = pickKey(pick);
  const [state, setState] = useState<{ key: string; url: string | null; failed: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    const el = ref.current;
    if (!el) return;
    const colour = getComputedStyle(el).getPropertyValue("--part-default").trim() || getComputedStyle(el).color;
    const k = `lib:${key}:${size}:${fn}:${colour}`;
    const hit = cachedThumbnail(k);
    if (hit) return setState({ key, url: hit, failed: false });
    setState((s) => (s?.key === key ? s : null));
    void previewMesh(pick, fn, urgent).then((m) => {
      if (!alive) return;
      setState({ key, url: m ? paintThumbnail(k, m.positions, m.indices, size, colour) : null, failed: !m });
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, size, fn]);
  const shown = state?.key === key ? state : null;
  return (
    <span ref={ref} className="lib-pic" style={{ width: size, height: size }} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {shown?.url ? <img src={shown.url} alt="" width={size} height={size} /> : shown?.failed ? <span className="lib-pic-none">{phrase("No preview")}</span> : <Spinner size={size > 64 ? 16 : 12} label={label ? `Drawing ${label}` : "Drawing"} />}
    </span>
  );
}

// ------------------------------------------------------------------ parts

function PartsView({ request, session, server, readOnlyReason, openTab, onClose }: { request: LibraryRequest; session: DocSession; server: boolean; readOnlyReason: string | null; openTab: (id: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const families = useMemo(() => searchLibrary(query, category), [query, category]);
  const [familyId, setFamilyId] = useState<string>(() => (request.family && LIBRARY.some((f) => f.id === request.family) ? request.family : LIBRARY[0].id));
  useEffect(() => {
    if (request.family && LIBRARY.some((f) => f.id === request.family)) {
      setQuery("");
      setCategory(null);
      setFamilyId(request.family);
    }
  }, [request.family]);
  const family = LIBRARY.find((f) => f.id === familyId) ?? LIBRARY[0];
  // A search that hides the open family moves to its best match.
  useEffect(() => {
    if (families.length && !families.includes(family)) setFamilyId(families[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [families]);

  const [choice, setChoice] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState<Record<string, number> | null>(null);
  useEffect(() => {
    setChoice(defaultPick(family).item.choice);
    setCustom(null);
  }, [family]);

  const picks = useMemo(() => allPicks(family).filter((p) => Object.keys(p.item.choice).length), [family]);
  let pick: LibraryPick = defaultPick(family);
  let note: string | undefined;
  let customError: string | null = null;
  if (custom && family.custom) {
    try {
      ({ pick, note } = customPick(family, custom));
    } catch (e) {
      customError = e instanceof Error ? e.message : String(e);
    }
  } else {
    pick = picks.find((p) => family.pickers.every((k) => p.item.choice[k] === choice[k])) ?? pick;
  }
  /** Options for picker `k`, given the pickers before it. */
  const optionsFor = (k: string, i: number) => {
    const before = family.pickers.slice(0, i);
    const vals: string[] = [];
    for (const p of picks) if (before.every((b) => p.item.choice[b] === choice[b]) && !vals.includes(p.item.choice[k])) vals.push(p.item.choice[k]);
    return vals;
  };
  const choose = (k: string, v: string) => {
    const next = { ...choice, [k]: v };
    // Keep later pickers when they still exist for the new value, else take the first that does.
    const i = family.pickers.indexOf(k);
    for (const later of family.pickers.slice(i + 1)) {
      const ok = picks.filter((p) => family.pickers.slice(0, family.pickers.indexOf(later)).every((b) => p.item.choice[b] === next[b]));
      if (!ok.some((p) => p.item.choice[later] === next[later])) next[later] = ok[0]?.item.choice[later] ?? next[later];
    }
    setChoice(next);
  };

  // Targets: what the open tab offers, a library Component of its own, or (local mode) an OpenSCAD tab.
  const doc = session.doc();
  const t = request.target;
  const targets: { value: TargetChoice; label: string }[] = [];
  if (server && t.kind === "assembly") targets.push({ value: "assembly", label: `${doc.tabs[t.tabId]?.name ?? "Assembly"}, as an instance` });
  if (server && t.kind === "studio" && !libraryMeta(doc as never, t.tabId)) targets.push({ value: "studio", label: `${doc.tabs[t.tabId]?.name ?? "Component"}, as features` });
  if (server) targets.push({ value: "tab", label: "Its own Component tab" });
  targets.push({ value: "scad", label: "An OpenSCAD tab (mesh)" });
  const [target, setTarget] = useState<TargetChoice>(targets[0].value);
  const chosen = targets.some((x) => x.value === target) ? target : targets[0].value;
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<string | null>(null);

  const reason = readOnlyReason ?? customError;
  const insert = async () => {
    if (reason || busy) return;
    setBusy(true);
    try {
      const d = session.doc();
      const ctx = planCtx(d);
      if (chosen === "assembly" && t.kind === "assembly") {
        const mesh = await previewMesh(pick, 48, true);
        const box = mesh ? { min: mesh.bbox.min, max: mesh.bbox.max } : null;
        const plan = planAssemblyInsert(ctx, t.tabId, pick, [t.ctx.placement(box)]);
        if (!t.ctx.commit(plan.ops as unknown as Op[], plan.instances.map((i) => i.id))) throw new Error("The assembly could not be changed");
        setLast(`Inserted ${plan.instances[0].name}`);
        toast({ title: `Inserted ${plan.instances[0].name}`, description: plan.createdTab ? `Its recipe is in the new ${ctx.doc.tabs[plan.tabId]?.name ?? pick.variant.tabName} tab.` : `From ${d.tabs[plan.tabId]?.name}${plan.addedConfiguration ? ", with a new configuration" : ""}.` });
      } else if (chosen === "studio" && t.kind === "studio") {
        const plan = planStudioInsert(ctx, t.tabId, pick);
        if (!session.apply({ op: "batch", ops: plan.ops as unknown as Op[] })) throw new Error("The Component could not be changed");
        setLast(`Added ${pick.item.designation}`);
        toast({ title: `Added ${pick.item.designation}`, description: `${plural(plan.features.length, "feature", "features")} at the origin; edit the values in each feature's dialog.` });
      } else if (chosen === "tab") {
        const plan = planLibraryTab(ctx, pick);
        if (plan.ops.length && !session.apply({ op: "batch", ops: plan.ops as unknown as Op[] })) throw new Error("The document could not be changed");
        toast({ title: plan.createdTab ? `Added ${pick.variant.tabName}` : `Opened ${d.tabs[plan.tabId]?.name}`, description: plan.configuration ? `Configuration ${plan.configuration}${plan.addedConfiguration ? " added" : ""}.` : undefined });
        onClose();
        openTab(plan.tabId);
      } else {
        const tabs = Object.values(d.tabs);
        const tab: Tab = {
          id: newTabId("scad"), name: uniqueName(pick.item.designation, tabs.map((x) => x.name)),
          order: local.orderKeyBetween(tabs.reduce<string | null>((m, x) => (m == null || x.order > m ? x.order : m), null), null),
          kind: { type: "scad", source: previewScad(pick, 96) },
        };
        if (!session.apply({ op: "create_tab", tab })) throw new Error("The document could not be changed");
        toast({ title: `Added ${tab.name}`, description: "An OpenSCAD tab: a mesh you can print or export. Open the document on a server for the exact, configurable part." });
        onClose();
        openTab(tab.id);
      }
    } catch (e) {
      toast({ tone: "danger", title: "Not inserted", description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="lib-parts" onSubmit={(e) => (e.preventDefault(), void insert())}>
      <nav className="lib-nav" aria-label={phrase("Library categories")}>
        <Input size={28} prefix={<Search size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />} placeholder={phrase("Search parts")} aria-label={phrase("Search standard parts")}
          value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
        <ul className="lib-cats">
          {[{ id: null as string | null, label: "All parts" }, ...CATEGORIES].map((c) => (
            <li key={c.id ?? "all"}>
              <button type="button" className="lib-cat" aria-pressed={category === c.id} onClick={() => setCategory(c.id)}>
                {c.label}
                <span className="lib-count num">{c.id ? LIBRARY.filter((f) => f.category === c.id).length : LIBRARY.length}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <ul className="lib-families ui-focus-inset" aria-label={phrase("Part families")}>
        {families.map((f) => (
          <li key={f.id}>
            <button type="button" className="lib-family" aria-pressed={f === family} onClick={() => setFamilyId(f.id)}>
              <Picture pick={defaultPick(f)} size={40} fn={24} />
              <span className="lib-family-text">
                <span className="lib-family-name ui-truncate">{f.name}</span>
                <span className="lib-family-std ui-truncate">{f.standard ?? CATEGORIES.find((c) => c.id === f.category)?.label}</span>
              </span>
            </button>
          </li>
        ))}
        {!families.length && <li className="lib-note">No part matches “{query}”. Try a size such as M3x10 or 608, or a word such as motor.</li>}
      </ul>
      <section className="lib-detail" aria-label={family.name}>
        <div className="lib-preview">
          <Picture pick={pick} size={176} fn={64} urgent label={`Preview of ${pick.item.designation}`} />
        </div>
        <div className="lib-detail-head">
          <h3 className="lib-title">{family.name}</h3>
          {family.standard && <Badge tone="neutral">{family.standard}</Badge>}
        </div>
        {!custom && family.pickers.map((k, i) => {
          const opts = optionsFor(k, i);
          return (
            <Field key={k} label={k} orientation="horizontal">
              <Select size={28} value={choice[k]} onValueChange={(v) => choose(k, v)} options={opts.map((v) => ({ value: v, label: v }))} aria-label={k} />
            </Field>
          );
        })}
        {family.custom && (
          <Checkbox label={family.custom.label} checked={!!custom} onCheckedChange={(on) => setCustom(on ? Object.fromEntries(family.custom!.fields.map((x) => [x.key, x.default])) : null)} />
        )}
        {custom && family.custom?.fields.map((x) => (
          <Field key={x.key} label={x.label} orientation="horizontal">
            {x.options ? (
              <Select size={28} aria-label={x.label} value={String(custom[x.key])} onValueChange={(v) => setCustom({ ...custom, [x.key]: Number(v) })}
                options={x.options.map((o) => ({ value: String(o), label: x.key === "cells" ? (o === 2 ? "2040" : "2020") : `${o}${x.unit && x.unit !== "teeth" ? ` ${x.unit}` : x.unit === "teeth" ? "T" : ""}` }))} />
            ) : (
              <NumberInput size={28} aria-label={x.label} value={custom[x.key]} min={x.min} max={x.max} step={x.step} unit={x.unit === "teeth" ? undefined : x.unit || undefined}
                onChange={(_, v) => v != null && setCustom({ ...custom, [x.key]: v })} />
            )}
          </Field>
        ))}
        <div className="lib-summary" aria-live="polite">
          <p className="lib-designation" data-designation={pick.item.designation}>{customError ?? pick.item.designation}</p>
          {!customError && <p className="lib-desc">{pick.item.description}</p>}
          {note && !customError && <p className="lib-desc">{note}</p>}
          <p className="lib-meta">{phrase("Frame:")} {family.frame}</p>
          <p className="lib-meta">{phrase("Source:")} {family.source}</p>
        </div>
      </section>
      <div className="lib-footer">
        <Field label="Insert into" orientation="horizontal" hint={!server ? LIBRARY_LOCAL_REASON : undefined} className="lib-target">
          <Select size={28} aria-label={phrase("Insert into")} value={chosen} onValueChange={(v) => setTarget(v as TargetChoice)} options={targets} />
        </Field>
        <span className="lib-last" role="status">{last ?? ""}</span>
        <Button type="button" variant="ghost" size="md" onClick={onClose}>{phrase("Done")}</Button>
        <Button type="submit" variant="primary" size="md" loading={busy} {...offWhen(reason)}>{phrase("Insert")}</Button>
      </div>
    </form>
  );
}

const uniqueName = (base: string, taken: string[]) => {
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base} ${i}`)) return `${base} ${i}`;
};

// ------------------------------------------------------------------ fasteners: SmartFasteners.tsx

// ------------------------------------------------------------------ belts

function BeltView({ ctx, pulleys, session, onClose }: { ctx: AssemblyInsertContext; pulleys: [string, string]; session: DocSession; onClose: () => void }) {
  const [toothed, setToothed] = usePersistentState<boolean>("library.beltTeeth", false, (v): v is boolean => typeof v === "boolean");
  const [relate, setRelate] = useState(true);
  const doc = session.doc();
  const sites = pulleys.map((id) => {
    const inst = ctx.instances().find((i) => i.id === id);
    return inst && !isLinked(inst.source) ? pulleySite(doc as never, inst as never) : null;
  });
  const [a, b] = sites;
  const placed = a && b ? placeBelt(a, b) : { error: "One of the pulleys is no longer in the assembly." };
  const asm = (doc.tabs[ctx.tabId]?.kind as { collections?: Record<string, Record<string, unknown>> })?.collections ?? {};
  const mates = a && b ? [pulleyMate(asm as never, a.instance), pulleyMate(asm as never, b.instance)] : [null, null];
  const relateReason = mates[0] && mates[1] ? null : `Add a revolute mate to ${!mates[0] ? a?.name ?? "pulley 1" : b?.name ?? "pulley 2"} first: the relation couples the pulleys' joints`;
  const reason = ctx.readOnlyReason ?? ("error" in placed ? placed.error : null);
  const f = (n: number) => String(Math.round(n * 10) / 10);
  const insert = () => {
    if (reason || !a || !b) return;
    try {
      const plan = planBeltInsert(planCtx(session.doc()), ctx.tabId, a, b, { toothed, relate: relate && !relateReason });
      if (!ctx.commit(plan.ops as unknown as Op[], [plan.belt])) throw new Error("The assembly could not be changed");
      toast({ title: `Inserted ${plan.designation}`, description: `${plan.relation ? "The pulleys now turn together (Belt relation). " : ""}${plan.note}` });
      onClose();
    } catch (e) {
      toast({ tone: "danger", title: "Not inserted", description: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <form className="lib-belt" onSubmit={(e) => (e.preventDefault(), insert())}>
      <dl className="lib-belt-facts">
        <dt>{phrase("Driver")}</dt><dd data-pulley="1">{a ? `${a.name} · ${a.teeth}T` : "—"}</dd>
        <dt>{phrase("Driven")}</dt><dd data-pulley="2">{b ? `${b.name} · ${b.teeth}T` : "—"}</dd>
        {!("error" in placed) && (
          <>
            <dt>{phrase("Centres")}</dt><dd className="num">{f(placed.centre)} mm</dd>
            <dt>{phrase("Belt")}</dt><dd className="num" data-belt-length={placed.length}>{placed.length} mm, {placed.length / 2} teeth ({placed.exact.toFixed(2)} mm round the pulleys)</dd>
          </>
        )}
      </dl>
      <div className="lib-summary" aria-live="polite">
        {"error" in placed ? <p className="lib-warn">{placed.error}</p> : (
          <>
            <p className="lib-desc">{phrase("The nearest stocked belt is")} {placed.stocked.length} mm; it needs the centres {f(placed.stocked.centre)} mm apart ({placed.stocked.centre >= placed.centre ? "+" : "−"}{f(Math.abs(placed.stocked.centre - placed.centre))} mm). Nothing moves: the belt follows the pulleys as they are.</p>
            {placed.warnings.map((w) => <p key={w} className="lib-warn">{w}</p>)}
          </>
        )}
      </div>
      <Checkbox label="Teeth on the inside" description="Off: a smooth band, lighter to draw and check" checked={toothed} onCheckedChange={setToothed} />
      <Checkbox label="The pulleys turn together" description={relateReason ?? `A Belt relation: ${b?.name ?? "pulley 2"} turns ${a && b ? Math.round((a.teeth / b.teeth) * 1000) / 1000 : "—"}× as far as ${a?.name ?? "pulley 1"}`}
        checked={relate && !relateReason} disabled={!!relateReason} onCheckedChange={setRelate} />
      <div className="lib-footer">
        <span className="lib-last" role="status" />
        <Button type="button" variant="ghost" size="md" onClick={onClose}>{phrase("Cancel")}</Button>
        <Button type="submit" variant="primary" size="md" {...offWhen(reason)}>{phrase("Insert belt")}</Button>
      </div>
    </form>
  );
}

export type { PreviewMesh };
