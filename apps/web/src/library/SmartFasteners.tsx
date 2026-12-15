/**
 * Fasteners for holes (lazy, inside the library browser): the assembly's
 * holes, each with the fastener its stack needs, from the thread-aware
 * hole-stack analysis and suggestion engine in ai-core
 * (library/holeStack.ts, library/smartFasteners.ts).
 *
 * Modelled on SolidWorks Smart Fasteners: a hole series is filled at once
 * with a length from the stack, and "Fill every hole" is its Populate All.
 * It goes past it on printed parts: thread-forming pilots get a
 * thread-forming screw, a library part's threads get the screw they are
 * made for (an STS3215 horn takes ISO 7045 pan heads), and a nut is added
 * only where nothing threads the screw. Inserted screws join their part's
 * link (its rigid group), so a robot's links stay links.
 */
import { phrase } from "../i18n";
import {
  familyLengths, holdInGroups, libraryMeta, libraryThreads, planFastenerInsert, SCREW_FAMILIES, siblings, stackSites, suggestSmartFastener,
  type FastenerSuggestion, type HeadChoice, type HoleSite, type InstanceFacts, type M16, type PlanContext,
} from "@graphicad/ai-core/src/library";
import { useEffect, useMemo, useState } from "react";
import type { DocSession } from "../doc/session";
import type { Document, Op } from "../doc/types";
import { local } from "../kernel/local";
import { newTabId } from "../shell/tabs";
import { partMaterial } from "../tabs/bomData";
import { isLinked } from "../tabs/assembly/crossDoc";
import { newId } from "../tabs/assembly/model";
import type { AssemblyInsertContext } from "../tabs/assembly/insertSources";
import { offWhen } from "../tabs/offWhen";
import { standardsNow } from "../partstudio/hole/standards";
import { Button, Checkbox, Field, plural, Select, toast, usePersistentState } from "../ui";

// check-ui-allow glyph-icon: the multiplication sign of a count, not an icon
const TIMES = "×";

const planCtx = (doc: Document): PlanContext => ({
  doc: doc as unknown as PlanContext["doc"],
  newId: (p) => (p === "t" ? newTabId("part_studio") : newId(p)),
  between: local.orderKeyBetween,
});

interface Group {
  key: string;
  instance: string;
  instanceName: string;
  label: string;
  sites: HoleSite[];
}

const HEADS: { value: HeadChoice; label: string }[] = [
  { value: "auto", label: "Automatic (the hole's or part's own screw)" },
  { value: "iso4762", label: "Socket head (ISO 4762)" },
  { value: "iso7380", label: "Button head (ISO 7380)" },
  { value: "iso7045", label: "Pan head (ISO 7045)" },
  { value: "iso10642", label: "Countersunk (ISO 10642)" },
];

const ROLE_WORD: Record<string, string> = { clearance: "clearance", tapped: "threaded", pilot: "thread-forming pilot" };

/** "4× M3 clearance → ISO 7045 M3×6 · filled". */
function holeLine(g: Group, s: FastenerSuggestion | { error: string }, done: number): string {
  const s0 = g.sites[0];
  const what = `${s0.size ?? `Ø${Math.round(s0.diameter * 100) / 100}`} ${ROLE_WORD[s0.role] ?? s0.role}`;
  const count = g.sites.length > 1 ? `${g.sites.length}${TIMES} ${what}` : what;
  const screw = "error" in s ? count : `${count} → ${s.designation ?? `${s.size}${TIMES}${s.length}`}`;
  return done ? `${screw} · ${done === g.sites.length ? "filled" : `${done} filled`}` : screw;
}

/** A signature of what the analysis reads, so the list follows the assembly as it loads and changes. */
function assemblySignature(ctx: AssemblyInsertContext): string {
  return ctx.instances().map((i) => `${i.id}:${i.suppressed ? 0 : 1}:${ctx.geometry(i.id) ? 1 : 0}:${i.transform.map((v) => Math.round(v * 100)).join(",")}`).join("|");
}

export function SmartFastenerView({ ctx, start, session, onClose }: { ctx: AssemblyInsertContext; start: { instance?: string; ref?: string }; session: DocSession; onClose: () => void }) {
  // The list follows the assembly (parts loading, moves, inserts) and the selection, as the user works.
  const [sig, setSig] = useState(() => assemblySignature(ctx));
  const [selected, setSelected] = useState<string | undefined>(() => ctx.selection()[0] ?? start.instance);
  useEffect(() => {
    const t = window.setInterval(() => {
      setSig((s) => {
        const n = assemblySignature(ctx);
        return n === s ? s : n;
      });
      const sel = ctx.selection()[0];
      if (sel) setSelected((x) => (x === sel ? x : sel));
    }, 400);
    return () => window.clearInterval(t);
  }, [ctx]);

  const { groups, all } = useMemo(() => {
    const doc = session.doc();
    const all: HoleSite[] = [];
    const groups: Group[] = [];
    for (const inst of ctx.instances()) {
      if (inst.suppressed) continue;
      const g = ctx.geometry(inst.id);
      if (!g) continue;
      const linked = isLinked(inst.source);
      const facts: InstanceFacts = {
        family: !linked ? (libraryMeta(doc as never, inst.source.tab)?.family ?? null) : null,
        threads: !linked ? libraryThreads(doc as never, inst.source.tab) : { holes: {}, bores: [] },
        material: !linked ? (partMaterial(doc, `${inst.source.tab}:${inst.source.part}`, undefined).material || null) : null,
      };
      // R8-A: a hole series segment belongs to its own part; sizes read through gc-core's parser once it is loaded.
      const sites = stackSites(inst.id, inst.transform as M16, g.body as never, g.holes as never, facts, (f) => (!linked ? ctx.featureName(inst.source.tab, f) : f), { bodyId: inst.source.part, standards: standardsNow() ?? undefined });
      all.push(...sites);
      const seen = new Set<HoleSite>();
      for (const s of sites) {
        if (seen.has(s)) continue;
        const sib = siblings(s, sites);
        sib.forEach((x) => seen.add(x));
        groups.push({ key: `${inst.id}:${s.feature ?? ""}:${s.ref}`, instance: inst.id, instanceName: inst.name, label: s.label, sites: sib });
      }
    }
    return { groups, all };
    // `sig` stands for the assembly's state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, sig, session]);

  const [head, setHead] = usePersistentState<HeadChoice>("library.fastenerHead", "auto", (v): v is HeadChoice => HEADS.some((h) => h.value === v));
  const [washers, setWashers] = usePersistentState<boolean>("library.washers", false, (v): v is boolean => typeof v === "boolean");
  const [hold, setHold] = usePersistentState<boolean>("library.fastenerHold", true, (v): v is boolean => typeof v === "boolean");
  const [nuts, setNuts] = useState(true);
  const suggest = (s: HoleSite) => suggestSmartFastener(s, all.filter((o) => o.instance !== s.instance), { head, nut: nuts, washer: washers });
  // Holes a fastener can go in from here: clearance holes, and threads or pilots with a part in front.
  const usable = groups.filter((g) => g.sites.some((s) => !("error" in suggest(s))) || g.sites.some((s) => s.ref === start.ref));
  const [groupKey, setGroupKey] = useState<string | null>(null);
  const [followed, setFollowed] = useState<string | undefined>(undefined);
  // Sync selection when triggered again for a different hole while the browser is already open.
  useEffect(() => {
    if (start.instance || start.ref) {
      setGroupKey(null);
      setSelected(start.instance);
      setFollowed(undefined);
    }
  }, [start.instance, start.ref]);
  // A new selection in the assembly moves the list to that part's holes.
  useEffect(() => {
    if (!selected || selected === followed) return;
    const g = usable.find((x) => x.instance === selected) ?? usable.find((x) => x.sites.some((s) => all.some((o) => o.instance === selected && Math.abs(Math.abs(o.axis[0] * s.axis[0] + o.axis[1] * s.axis[1] + o.axis[2] * s.axis[2]) - 1) < 1e-3)));
    if (g) {
      setGroupKey(g.key);
      setFollowed(selected);
    }
  }, [selected, followed, usable, all]);
  const first = usable.find((g) => g.sites.some((s) => s.ref === start.ref)) ?? usable.find((g) => g.instance === start.instance) ?? usable[0];
  const group = usable.find((g) => g.key === groupKey) ?? first;
  const site = group ? group.sites.find((s) => s.ref === start.ref) ?? group.sites[0] : null;
  const sug = site ? suggest(site) : null;
  const [length, setLength] = useState<number | null>(null);
  const [fillAll, setFillAll] = useState(true);
  useEffect(() => setLength(null), [group?.key, head, washers]);

  // Filled: a library screw already sits on the hole's seat (or on its washer).
  const filled = (g: FastenerSuggestion | { error: string }) => {
    if ("error" in g) return false;
    const doc = session.doc();
    return ctx.instances().some((i) => {
      if (i.suppressed || isLinked(i.source)) return false;
      const fam = libraryMeta(doc as never, i.source.tab)?.family;
      if (!fam || !SCREW_FAMILIES.has(fam)) return false;
      const t = i.transform;
      const near = (p: readonly number[]) => Math.hypot(t[3] - p[0], t[7] - p[1], t[11] - p[2]) < 0.05;
      const w = (g as FastenerSuggestion & { washer?: { at: number[]; thickness: number } }).washer;
      return near(g.seat) || near(g.axis.map((a, k) => g.seat[k] + a * (w?.thickness ?? 0))) || (!!w && near(w.at));
    });
  };
  const ok = sug && !("error" in sug) ? sug : null;
  const lengths = ok ? familyLengths(ok.family ?? ok.standard, ok.size) : [];
  const chosenLength = length ?? ok?.length ?? null;
  const targets = group && ok ? (fillAll ? group.sites : [site!]).filter((s) => !filled(suggest(s))) : [];
  const reason = ctx.readOnlyReason ?? (!group ? "There are no holes to fill: insert a part with holes" : sug && "error" in sug ? sug.error : !targets.length ? "Every hole here already has a fastener" : null);
  // Every hole of the assembly that takes a fastener and has none (SolidWorks' Populate All).
  const open = usable.flatMap((g) => g.sites).filter((s) => {
    const x = suggest(s);
    return !("error" in x) && !filled(x);
  });
  // A stack seen from both ends (the bracket's hole and the horn's thread) is one screw.
  const openSeats = (() => {
    const seen: number[][] = [];
    return open.filter((s) => {
      const x = suggest(s) as FastenerSuggestion;
      if (seen.some((p) => Math.hypot(p[0] - x.seat[0], p[1] - x.seat[1], p[2] - x.seat[2]) < 0.05)) return false;
      seen.push(x.seat);
      return true;
    });
  })();
  const fillReason = ctx.readOnlyReason ?? (!openSeats.length ? "Every hole that takes a fastener has one" : null);

  const insertSites = (sites: HoleSite[], len: number | null): string | null => {
    try {
      const doc = session.doc();
      const jobs = sites.flatMap((s) => {
        const g = suggest(s);
        const inst = ctx.instances().find((i) => i.id === s.instance);
        return "error" in g || !inst ? [] : [{ site: s, suggestion: g, partTransform: inst.transform as M16 }];
      });
      if (!jobs.length) return null;
      const plan = planFastenerInsert(planCtx(doc), ctx.tabId, jobs, { ...(len != null ? { length: len } : {}), nuts });
      const name = (id: string) => ctx.instances().find((i) => i.id === id)?.name ?? id;
      const ops = hold ? holdInGroups(doc as never, ctx.tabId, plan, newId, name) : plan.ops;
      if (!ctx.commit(ops as unknown as Op[], plan.screws)) throw new Error("The assembly could not be changed");
      setSig(assemblySignature(ctx));
      return plan.summary;
    } catch (e) {
      toast({ tone: "danger", title: "Not inserted", description: e instanceof Error ? e.message : String(e) });
      return null;
    }
  };
  const insert = () => {
    if (reason || !ok || !chosenLength) return;
    const summary = insertSites(targets, chosenLength);
    if (summary) toast({ title: `Inserted ${summary}`, description: `${hold ? `In ${group!.instanceName}'s link` : `Fastened to ${group!.instanceName}`} · ${group!.label}. Undo takes them all out.` });
  };
  const fillEvery = () => {
    if (fillReason) return;
    const summary = insertSites(openSeats, null);
    if (summary) toast({ title: `Filled ${plural(openSeats.length, "hole", "holes")}`, description: `${summary}. Undo takes them all out.` });
  };

  return (
    <form className="lib-fast" onSubmit={(e) => (e.preventDefault(), insert())} data-holes={usable.length} data-open={openSeats.length}>
      <ul className="lib-holes ui-focus-inset" aria-label={phrase("Holes")}>
        {usable.map((g) => {
          const s = suggest(g.sites[0]);
          const done = g.sites.filter((x) => filled(suggest(x))).length;
          return (
            <li key={g.key}>
              <button type="button" className="lib-hole" aria-pressed={g === group} onClick={() => setGroupKey(g.key)} data-designation={"error" in s ? undefined : s.designation}>
                <span className="lib-family-name ui-truncate">{g.instanceName} · {g.label}</span>
                <span className="lib-family-std ui-truncate">{holeLine(g, s, done)}</span>
              </button>
            </li>
          );
        })}
        {!usable.length && <li className="lib-note">{phrase("No holes yet. Holes made with the Hole feature, plain bores of a screw size, and library parts' threads show here once their parts have loaded.")}</li>}
      </ul>
      <section className="lib-detail" aria-label={phrase("Fastener")}>
        {group && sug && (
          <>
            <h3 className="lib-title">{group.instanceName} · {group.label}</h3>
            <Field label="Screw" orientation="horizontal">
              <Select size={28} aria-label={phrase("Screw")} value={head} onValueChange={(v) => setHead(v as HeadChoice)} options={HEADS} />
            </Field>
            {ok && (
              <Field label="Length" orientation="horizontal">
                <Select size={28} aria-label={phrase("Length")} value={String(chosenLength)} onValueChange={(v) => setLength(Number(v))}
                  options={lengths.map((l) => ({ value: String(l.mm), label: `${ok.size}${TIMES}${l.label}${Math.abs(l.mm - ok.length) < 1e-6 ? " (suggested)" : ""}` }))} />
              </Field>
            )}
            {group.sites.length > 1 && <Checkbox label={`Every hole of ${group.label} (${group.sites.length})`} checked={fillAll} onCheckedChange={setFillAll} />}
            {ok?.into.kind === "nut" && <Checkbox label={`Add ISO 4032 ${ok.size} nuts`} checked={nuts} onCheckedChange={setNuts} />}
            {ok && ok.family !== "tapping-screw" && (
              <Checkbox label={`ISO 7089 ${ok.size} washer under each head`} checked={washers && !site?.cbore} onCheckedChange={setWashers}
                description={site?.cbore ? "Not in a counterbore: the head sits in it" : "The screw grows by the washer's thickness"} disabled={!!site?.cbore} />
            )}
            <Checkbox label="Join the part's link" checked={hold} onCheckedChange={setHold}
              description={hold ? `The screws join ${group.instanceName}'s rigid group, so the link moves as one` : "Off: each screw gets a fastened mate of its own"} />
            <div className="lib-summary" aria-live="polite">
              {ok ? (
                <>
                  {/* check-ui-allow glyph-icon: the arrow reads "changed to" in the designation, not an icon */}
                  <p className="lib-designation" data-designation={ok.designation}>{targets.length > 1 ? `${targets.length}${TIMES} ` : ""}{ok.designation}{chosenLength !== ok.length ? ` → ${ok.size}${TIMES}${lengths.find((l) => l.mm === chosenLength)?.label ?? chosenLength}` : ""}{ok.washer ? ` + ${targets.length > 1 ? `${targets.length}${TIMES} ` : ""}ISO 7089 ${ok.size}` : ""}</p>
                  <p className="lib-desc">{ok.why}{chosenLength !== ok.length ? `; you chose ${lengths.find((l) => l.mm === chosenLength)?.label ?? chosenLength}` : ""}.</p>
                  {ok.warnings.map((w) => <p key={w} className="lib-warn">{w}</p>)}
                  <p className="lib-meta">{ok.into.kind === "tapped" ? (ok.family === "tapping-screw" ? "Into a thread-forming pilot: no nut." : "Into a threaded hole: no nut.") : ok.into.kind === "nut" ? "Through clearance holes only: a nut holds it." : "Nothing threads it."}</p>
                </>
              ) : (
                <p className="lib-warn">{"error" in sug ? sug.error : ""}</p>
              )}
            </div>
          </>
        )}
      </section>
      <div className="lib-footer">
        <span className="lib-last" role="status" />
        <Button type="button" variant="ghost" size="md" onClick={onClose}>{phrase("Done")}</Button>
        <Button type="button" variant="secondary" size="md" onClick={fillEvery} {...offWhen(fillReason)}>{openSeats.length > 1 ? `Fill every hole (${openSeats.length})` : "Fill every hole"}</Button>
        <Button type="submit" variant="primary" size="md" {...offWhen(reason)}>{targets.length > 1 ? `Insert ${targets.length} screws` : "Insert screw"}</Button>
      </div>
    </form>
  );
}
