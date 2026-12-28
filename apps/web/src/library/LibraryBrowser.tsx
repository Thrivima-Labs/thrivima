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
  allPicks, CATEGORIES, customPick, defaultPick, LIBRARY, libraryMeta, lookupDatasheet, placeBelt, planAssemblyInsert, planBeltInsert, planCotsImport, planLibraryTab,
  planStudioInsert, previewScad, pulleyMate, pulleySite, searchLibrary,
  type CotsFetchResponse, type CotsPlatformInfo, type CotsPlatformTestResponse, type ExternalCotsItem, type ExternalCotsSearchResponse, type LibraryPick, type PlanContext, type SimReadyFetchResponse, type SimReadyIndexItem, type SimReadySearchResponse, type VendorInspectResponse, type VendorOfferItem, type VendorSearchResponse,
} from "@graphicad/ai-core/src/library";
import { api } from "../api/http";
import { CheckCircle2, ExternalLink, Link2, Plus, Search, Trash2, XCircle } from "lucide-react";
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
  const [view, setView] = useState<"parts" | "cots" | "simready" | "platforms" | "fasteners" | "belt">("parts");
  const [platformsVersion, setPlatformsVersion] = useState(0);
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
  const viewOptions = [
    { value: "parts", label: "Standard parts" },
    ...(server ? [{ value: "cots", label: "Off-the-shelf" }, { value: "simready", label: "SimReady" }, { value: "platforms", label: "Platforms" }] : []),
    ...(asm && server ? [{ value: "fasteners", label: "Fasteners for holes" }] : []),
  ];
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={
        view === "fasteners"
          ? "Fasteners for holes"
          : view === "cots"
            ? "Off-the-shelf STEP & Stores"
            : view === "simready"
              ? "NVIDIA SimReady Central (Robotics & Factories)"
              : view === "platforms"
                ? "Component Sourcing Platforms"
                : "Standard parts"
      }
      description={
        view === "fasteners"
          ? "Each hole's screw is sized to the parts it passes through."
          : view === "cots"
            ? "16,800+ MIT STEP models + live enabled vendor stores, imported as BOM-tracked purchased hardware."
            : view === "simready"
              ? "Official NVIDIA SimReady Central OpenUSD robotics, grippers, cameras & AI factory assets (native USD reference preserved on export_usd)."
              : view === "platforms"
                ? "Toggle platforms ON/OFF, add custom stores (Shopify / WooCommerce / Auto-detect), and live-test automatic search."
                : "Parametric, exact parts: pick a size and insert it."
      }
      size={800}
      className="lib-dialog"
    >
      {viewOptions.length > 1 && (
        <Segmented
          aria-label={phrase("Show")}
          size={28}
          className="lib-views"
          value={view}
          onValueChange={(v) => setView(v as "parts" | "cots" | "simready" | "platforms" | "fasteners")}
          options={viewOptions}
        />
      )}
      {request && view === "parts" && (
        <PartsView request={request} session={session} server={server} readOnlyReason={readOnlyReason} openTab={openTab} onClose={onClose} />
      )}
      {request && view === "cots" && server && (
        <CotsCatalogView
          request={request}
          session={session}
          readOnlyReason={readOnlyReason}
          openTab={openTab}
          onClose={onClose}
          platformsVersion={platformsVersion}
          onManagePlatforms={() => setView("platforms")}
        />
      )}
      {request && view === "simready" && server && (
        <SimReadyCatalogView
          request={request}
          session={session}
          readOnlyReason={readOnlyReason}
          openTab={openTab}
          onClose={onClose}
        />
      )}
      {request && view === "platforms" && server && (
        <PlatformsView onClose={onClose} onChanged={() => setPlatformsVersion((n) => n + 1)} />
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

// ------------------------------------------------------------------ off-the-shelf STEP catalog

const COTS_CATEGORIES: { id: string | null; label: string }[] = [
  { id: null, label: "All COTS (16.8k)" },
  { id: "electronics", label: "Electronics & SBCs" },
  { id: "bearing", label: "Bearings" },
  { id: "motion", label: "Linear & Motion" },
  { id: "actuator", label: "Motors & Servos" },
  { id: "power-transmission", label: "Power Transmission" },
  { id: "thermal", label: "Fans & Thermal" },
  { id: "profile", label: "Extrusions & Profiles" },
  { id: "enclosure", label: "Enclosures" },
  { id: "mechanical-hardware", label: "Hardware & Brackets" },
  { id: "fastener", label: "Fasteners" },
];

function CotsCatalogView({
  request,
  session,
  readOnlyReason,
  openTab,
  onClose,
  platformsVersion,
  onManagePlatforms,
}: {
  request: LibraryRequest;
  session: DocSession;
  readOnlyReason: string | null;
  openTab: (id: string) => void;
  onClose: () => void;
  platformsVersion: number;
  onManagePlatforms: () => void;
}) {
  const [query, setQuery] = useState("raspberry pi");
  const [category, setCategory] = useState<string | null>(null);
  const [items, setItems] = useState<ExternalCotsItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<string | null>(null);
  const [vendorUrlInput, setVendorUrlInput] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [inspected, setInspected] = useState<VendorInspectResponse | null>(null);
  const [inspectErr, setInspectErr] = useState<string | null>(null);
  const [indiaOffers, setIndiaOffers] = useState<VendorOfferItem[]>([]);
  const [indiaLoading, setIndiaLoading] = useState(false);
  const [activeStoreNames, setActiveStoreNames] = useState<string[]>([]);

  useEffect(() => {
    const q = query.trim();
    if (!q || q.length < 2) {
      setIndiaOffers([]);
      return;
    }
    const ac = new AbortController();
    const timer = setTimeout(async () => {
      setIndiaLoading(true);
      try {
        const res = await api<VendorSearchResponse>(
          "GET",
          `/cots/vendors/search?q=${encodeURIComponent(q)}&limit=4`,
          undefined,
          { signal: ac.signal },
        );
        setIndiaOffers(res.items ?? []);
        setActiveStoreNames(res.vendors_queried ?? []);
      } catch {
        if (!ac.signal.aborted) setIndiaOffers([]);
      } finally {
        if (!ac.signal.aborted) setIndiaLoading(false);
      }
    }, 400);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [query, platformsVersion]);

  const inspectUrl = async () => {
    const raw = vendorUrlInput.trim();
    if (!raw || inspecting) return;
    setInspecting(true);
    setInspectErr(null);
    setInspected(null);
    try {
      const info = await api<VendorInspectResponse>("POST", "/cots/inspect-url", { url: raw });
      setInspected(info);
      if (!info.blocked && !info.is_direct_cad && (info.mpn || info.title)) {
        const clean = (info.mpn || info.title || "")
          .replace(/\b(buy|online|india|robu|sharvi|electronics|price|original|best|quality|with|for|and|the)\b/gi, " ")
          .replace(/[^a-zA-Z0-9.+ -]+/g, " ")
          .trim()
          .split(/\s+/)
          .slice(0, 4)
          .join(" ");
        if (clean) {
          setCategory(null);
          setQuery(clean);
        }
      }
    } catch (e) {
      setInspectErr(e instanceof Error ? e.message : String(e));
    } finally {
      setInspecting(false);
    }
  };

  useEffect(() => {
    const ac = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setErr(null);
      try {
        const qs = new URLSearchParams();
        if (query.trim()) qs.set("q", query.trim());
        if (category) qs.set("category", category);
        qs.set("page", "1");
        qs.set("page_size", "24");
        const res = await api<ExternalCotsSearchResponse>("GET", `/cots/search?${qs.toString()}`, undefined, { signal: ac.signal });
        setItems(res.items ?? []);
        setTotal(res.total ?? res.items?.length ?? 0);
        setSelectedId((prev) => (prev && res.items?.some((x) => x.id === prev) ? prev : res.items?.[0]?.id ?? null));
      } catch (e) {
        if (!ac.signal.aborted) setErr(e instanceof Error ? e.message : String(e));
      } finally {
        if (!ac.signal.aborted) setLoading(false);
      }
    }, 220);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [query, category, platformsVersion]);

  const selected = items.find((x) => x.id === selectedId) ?? items[0] ?? null;
  const ds = selected ? lookupDatasheet(selected.id) ?? lookupDatasheet(selected.name) : undefined;

  const doc = session.doc();
  const t = request.target;
  const targets: { value: "assembly" | "studio" | "tab"; label: string }[] = [];
  if (t.kind === "assembly") targets.push({ value: "assembly", label: `${doc.tabs[t.tabId]?.name ?? "Assembly"}, as an instance` });
  if (t.kind === "studio" && !libraryMeta(doc as never, t.tabId)) targets.push({ value: "studio", label: `${doc.tabs[t.tabId]?.name ?? "Component"}, as import feature` });
  targets.push({ value: "tab", label: "Its own COTS Component tab" });
  const [target, setTarget] = useState<"assembly" | "studio" | "tab">(targets[0].value);
  const chosen = targets.some((x) => x.value === target) ? target : targets[0].value;

  const directCadUrl = inspected && !inspected.blocked ? inspected.cad_urls?.[0] ?? null : null;
  const reason = readOnlyReason ?? (!selected && !directCadUrl ? "Pick a component or inspect a CAD URL first" : null);

  const importSelected = async () => {
    if ((!selected && !directCadUrl) || reason || busy) return;
    setBusy(true);
    try {
      const d = session.doc();
      const useDirectCad = !!directCadUrl && (!selected || inspected?.is_direct_cad);
      const fetched = await api<CotsFetchResponse>("POST", `/documents/${encodeURIComponent(d.id)}/cots/fetch`, {
        ...(useDirectCad ? { url: directCadUrl! } : { part_id: selected!.id }),
        heal: true,
      });
      const ctx = planCtx(d);
      const variantKey = useDirectCad ? `url:${fetched.hash}` : `step.parts:${selected!.id}`;
      const designation = (inspected && !inspected.blocked && inspected.title ? inspected.title.slice(0, 80) : null) || selected?.name || fetched.name;
      const description =
        (inspected && !inspected.blocked && inspected.description) ||
        selected?.description ||
        ds?.summary ||
        `Off-the-shelf STEP component (${fetched.name})`;
      const sourceUrl =
        (inspected && !inspected.blocked ? inspected.url : null) ||
        selected?.product_page ||
        selected?.page_url ||
        "https://www.step.parts";
      const vendor = inspected && !inspected.blocked ? inspected.vendor : undefined;
      const partNumber = (inspected && !inspected.blocked ? inspected.mpn || inspected.sku : null) || selected?.id || undefined;
      const unitPrice = inspected && !inspected.blocked && typeof inspected.price === "number" ? inspected.price : undefined;
      const currency = inspected && !inspected.blocked ? inspected.currency ?? undefined : undefined;
      const box = fetched.analysis.summary?.bbox
        ? {
            min: fetched.analysis.summary.bbox[0] as [number, number, number],
            max: fetched.analysis.summary.bbox[1] as [number, number, number],
          }
        : null;

      if (chosen === "assembly" && t.kind === "assembly") {
        const plan = planCotsImport({
          doc: ctx.doc,
          fetched,
          variantKey,
          designation,
          description,
          standard: selected?.standard ?? ds?.standard,
          sourceUrl,
          vendor,
          partNumber,
          unitPrice,
          currency,
          massG: ds?.mass_g,
          target: "assembly",
          targetTabId: t.tabId,
          transforms: [t.ctx.placement(box)],
          yUp: false,
          newId: ctx.newId,
          between: ctx.between,
        });
        if (!t.ctx.commit(plan.ops as unknown as Op[], plan.instances.map((i) => i.id))) {
          throw new Error("The assembly could not be changed");
        }
        setLast(`Imported ${designation}`);
        toast({
          title: `Imported ${designation}`,
          description: plan.createdTab
            ? `Added BOM-tracked COTS STEP${vendor ? ` (${vendor})` : ""} and placed in assembly.`
            : "Reused existing COTS component tab and added instance.",
        });
      } else if (chosen === "studio" && t.kind === "studio") {
        const plan = planCotsImport({
          doc: ctx.doc,
          fetched,
          variantKey,
          designation,
          description,
          standard: selected?.standard ?? ds?.standard,
          sourceUrl,
          vendor,
          partNumber,
          unitPrice,
          currency,
          massG: ds?.mass_g,
          target: "part_studio",
          targetTabId: t.tabId,
          transforms: [],
          yUp: false,
          newId: ctx.newId,
          between: ctx.between,
        });
        if (!session.apply({ op: "batch", ops: plan.ops as unknown as Op[] })) {
          throw new Error("The Component could not be changed");
        }
        setLast(`Imported ${designation}`);
        toast({ title: `Imported ${designation}`, description: "Added real 3D STEP import feature to this Component." });
      } else {
        // Own COTS Component tab: create a new part_studio tab with the import feature + BOM metadata.
        const existingTabs = Object.values(d.tabs);
        const tabId = newTabId("part_studio");
        const order = local.orderKeyBetween(
          existingTabs.reduce<string | null>((m, x) => (m == null || x.order > m ? x.order : m), null),
          null,
        );
        const featId = newId("f");
        const tab: Tab = {
          id: tabId,
          name: uniqueName(designation.slice(0, 64), existingTabs.map((x) => x.name)),
          order,
          kind: {
            type: "part_studio",
            variables: {},
            features: {
              [featId]: {
                id: featId,
                name: `Import ${designation}`,
                order: local.orderKeyBetween(null, null),
                kind: "import",
                suppressed: false,
                params: {
                  blob: { t: "text", v: fetched.hash },
                  file_name: { t: "text", v: fetched.name },
                  format: { t: "choice", v: "auto" },
                  product: { t: "text", v: "" },
                  placement: { t: "choice", v: "parts" },
                  heal: { t: "bool", v: true },
                  colors: { t: "bool", v: true },
                },
              },
            },
            collections: {
              library: {
                meta: {
                  family: "cots-step",
                  variant: variantKey,
                  version: 1,
                  designation,
                  description,
                  ...(selected?.standard ? { standard: selected.standard } : {}),
                  source: sourceUrl,
                },
                "cfg:": {
                  designation,
                  description,
                  ...(ds?.mass_g !== undefined ? { mass: ds.mass_g / 1000 } : {}),
                  ...(vendor ? { vendor } : {}),
                  ...(partNumber ? { part_number: partNumber } : {}),
                  ...(unitPrice !== undefined ? { cost: unitPrice } : {}),
                  ...(currency ? { currency } : {}),
                  ...(sourceUrl ? { vendor_url: sourceUrl } : {}),
                },
              },
            },
          },
        };
        if (!session.apply({ op: "create_tab", tab })) throw new Error("The document could not be changed");
        toast({ title: `Imported ${designation}`, description: "Opened in its own BOM-tracked COTS Component tab." });
        onClose();
        openTab(tabId);
      }
    } catch (e) {
      toast({ tone: "danger", title: "COTS import failed", description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="lib-parts lib-cots" onSubmit={(e) => (e.preventDefault(), void importSelected())}>
      <div className="lib-url-bar">
        <Input
          size={28}
          prefix={<Link2 size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />}
          placeholder="Paste vendor URL (Robu.in, Sharvi, igus, MISUMI, Pololu, or direct .step URL)…"
          aria-label="Vendor product URL or STEP URL"
          value={vendorUrlInput}
          onChange={(e) => setVendorUrlInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void inspectUrl();
            }
          }}
        />
        <Button type="button" variant="secondary" size="sm" loading={inspecting} {...offWhen(!vendorUrlInput.trim() ? "Paste a vendor URL first" : null)} onClick={() => void inspectUrl()}>
          Inspect link
        </Button>
      </div>
      {inspectErr && <div className="lib-url-banner lib-warn">{inspectErr}</div>}
      {inspected && (
        <div className="lib-url-banner">
          {inspected.blocked ? (
            <span className="lib-warn">
              <strong>{inspected.vendor}:</strong> {inspected.reason} {inspected.guidance}
            </span>
          ) : (
            <>
              <span>
                <strong>{inspected.vendor}</strong>
                {inspected.title ? ` · ${inspected.title}` : ""}
                {typeof inspected.price === "number" ? ` · ${inspected.currency ?? ""} ${inspected.price}` : ""}
                {inspected.mpn || inspected.sku ? ` · SKU ${inspected.mpn || inspected.sku}` : ""}
                {inspected.cad_urls?.length ? " · Direct 3D STEP found!" : " · Matched against 16k+ STEP catalog below (BOM metadata will be attached)"}
              </span>
              <button type="button" className="lib-link" onClick={() => setInspected(null)}>Clear</button>
            </>
          )}
        </div>
      )}
      <nav className="lib-nav" aria-label="Off-the-shelf categories">
        <Input
          size={28}
          prefix={<Search size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />}
          placeholder="Search 16,800+ STEP parts…"
          aria-label="Search off-the-shelf STEP parts"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        <ul className="lib-cats">
          {COTS_CATEGORIES.map((c) => (
            <li key={c.id ?? "all"}>
              <button type="button" className="lib-cat" aria-pressed={category === c.id} onClick={() => setCategory(c.id)}>
                {c.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <ul className="lib-families ui-focus-inset" aria-label="Matching off-the-shelf STEP parts">
        {loading && <li className="lib-note"><Spinner size={16} label="Searching COTS catalog" /> Searching catalog…</li>}
        {!loading && err && <li className="lib-warn">{err}</li>}
        {!loading && !err && items.map((it) => (
          <li key={it.id}>
            <button type="button" className="lib-family" aria-pressed={selected?.id === it.id} onClick={() => setSelectedId(it.id)}>
              <span className="lib-pic lib-cots-thumb" style={{ width: 40, height: 40 }}>
                {it.png_url ? <img src={it.png_url} alt="" width={40} height={40} loading="lazy" /> : <span className="lib-pic-none">STEP</span>}
              </span>
              <span className="lib-family-text">
                <span className="lib-family-name ui-truncate">{it.name}</span>
                <span className="lib-family-std ui-truncate">
                  {it.category}{it.byte_size ? ` · ${Math.max(1, Math.round(it.byte_size / 1024))} KB` : ""}
                </span>
              </span>
            </button>
          </li>
        ))}
        {!loading && !err && !items.length && (
          <li className="lib-note">No STEP parts matched “{query}”. Try “mgn12”, “raspberry pi”, “608”, “xt60”, or “usb”.</li>
        )}
      </ul>
      <section className="lib-detail" aria-label={selected?.name ?? "Part details"}>
        {selected ? (
          <>
            <div className="lib-preview">
              {selected.png_url ? (
                <img className="lib-cots-hero" src={selected.png_url} alt={selected.name} width={176} height={176} />
              ) : (
                <span className="lib-pic-none">No preview</span>
              )}
            </div>
            <div className="lib-detail-head">
              <h3 className="lib-title">{selected.name}</h3>
              {selected.standard && <Badge tone="neutral">{selected.standard}</Badge>}
              {selected.category && <Badge tone="neutral">{selected.category}</Badge>}
            </div>
            <div className="lib-summary">
              {selected.description && <p className="lib-desc">{selected.description}</p>}
              <p className="lib-meta">
                Part ID: <code>{selected.id}</code>
                {selected.byte_size ? ` · ${Math.max(1, Math.round(selected.byte_size / 1024))} KB ISO STEP` : ""}
                {total > 0 ? ` · ${total.toLocaleString()} matches` : ""}
              </p>
              {ds && (
                <>
                  {ds.mounting && <p className="lib-desc"><strong>Mounting:</strong> {ds.mounting.pattern}</p>}
                  {ds.fits && (
                    <p className="lib-meta">
                      <strong>Fits:</strong> {[ds.fits.shaft_fit && `Shaft ${ds.fits.shaft_fit}`, ds.fits.housing_fit && `Housing ${ds.fits.housing_fit}`].filter(Boolean).join(" · ")}
                    </p>
                  )}
                  {ds.mpns.length > 0 && <p className="lib-meta"><strong>MPNs:</strong> {ds.mpns.slice(0, 3).join(", ")}</p>}
                </>
              )}
              {(selected.product_page || selected.page_url) && (
                <p className="lib-meta">
                  <a className="lib-link" href={selected.product_page || selected.page_url || "#"} target="_blank" rel="noreferrer">
                    Datasheet / Catalog page <ExternalLink size={12} aria-hidden="true" />
                  </a>
                </p>
              )}
            </div>
            {(indiaLoading || indiaOffers.length > 0 || activeStoreNames.length === 0) && (
              <div className="lib-summary lib-india-box">
                <div className="lib-offer-head">
                  <p className="lib-meta">
                    <strong>Enabled Stores{activeStoreNames.length ? ` (${activeStoreNames.join(", ")})` : ""}</strong>
                  </p>
                  <button type="button" className="lib-link lib-meta" onClick={onManagePlatforms}>
                    Manage platforms
                  </button>
                </div>
                {indiaLoading && <p className="lib-meta"><Spinner size={12} label="Checking enabled stores" /> Checking live stock &amp; prices…</p>}
                {!indiaLoading && indiaOffers.length === 0 && activeStoreNames.length === 0 && (
                  <p className="lib-meta">All vendor stores are toggled off. Enable or add a platform in the Platforms tab.</p>
                )}
                {!indiaLoading && indiaOffers.slice(0, 4).map((o) => (
                  <div key={`${o.vendor_id}:${o.url}`} className="lib-offer-row">
                    <div className="lib-offer-main">
                      <a className="lib-link ui-truncate" href={o.url} target="_blank" rel="noreferrer" title={o.title}>
                        {o.title} <ExternalLink size={11} aria-hidden="true" />
                      </a>
                      <span className="lib-meta">
                        {o.vendor}
                        {typeof o.price === "number"
                          ? ` · ${o.currency === "INR" ? "₹" : `${o.currency ?? ""} `}${o.price.toLocaleString("en-IN")}`
                          : ""}
                        {o.in_stock ? " · In stock" : " · Out of stock"}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setInspected({
                          url: o.url,
                          vendor: o.vendor,
                          blocked: false,
                          title: o.title,
                          sku: o.sku,
                          price: o.price,
                          currency: o.currency ?? "INR",
                          description: o.description,
                        })
                      }
                    >
                      Use for BOM
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <p className="lib-note">Search for any commercial component (bearing, MGN12 rail, Raspberry Pi, Arduino, XT60, USB-C, fan, extrusion) to preview and import its 3D STEP model.</p>
        )}
      </section>
      <div className="lib-footer">
        <Field label="Import into" orientation="horizontal" className="lib-target">
          <Select size={28} aria-label="Import into" value={chosen} onValueChange={(v) => setTarget(v as "assembly" | "studio" | "tab")} options={targets} />
        </Field>
        <span className="lib-last" role="status">{last ?? ""}</span>
        <Button type="button" variant="ghost" size="md" onClick={onClose}>{phrase("Done")}</Button>
        <Button type="submit" variant="primary" size="md" loading={busy} {...offWhen(reason)}>Import STEP</Button>
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ NVIDIA SimReady Central catalog

function SimReadyCatalogView({
  request,
  session,
  readOnlyReason,
  openTab,
  onClose,
}: {
  request: LibraryRequest;
  session: DocSession;
  readOnlyReason: string | null;
  openTab: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [oem, setOem] = useState<string>("");
  const [category, setCategory] = useState<string>("");
  const [items, setItems] = useState<SimReadyIndexItem[]>([]);
  const [oems, setOems] = useState<string[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [allowCustomLicense, setAllowCustomLicense] = useState(false);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<string | null>(null);
  const [importErr, setImportErr] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setErr(null);
      try {
        const qs = new URLSearchParams();
        if (query.trim()) qs.set("q", query.trim());
        if (oem) qs.set("oem", oem);
        if (category) qs.set("category", category);
        qs.set("page_size", "60");
        const res = await api<SimReadySearchResponse>("GET", `/cots/simready/search?${qs.toString()}`);
        if (ac.signal.aborted) return;
        setItems(res.items ?? []);
        setOems(res.oems ?? []);
        setCategories(res.categories ?? []);
        setTotal(res.total ?? (res.items?.length ?? 0));
        setSelectedId((prev) => (prev && res.items?.some((x) => x.id === prev) ? prev : res.items?.[0]?.id ?? null));
      } catch (e) {
        if (!ac.signal.aborted) setErr(e instanceof Error ? e.message : String(e));
      } finally {
        if (!ac.signal.aborted) setLoading(false);
      }
    }, 220);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [query, oem, category]);

  const selected = items.find((x) => x.id === selectedId) ?? items[0] ?? null;

  const doc = session.doc();
  const t = request.target;
  const targets: { value: "assembly" | "studio" | "tab"; label: string }[] = [];
  if (t.kind === "assembly") targets.push({ value: "assembly", label: `${doc.tabs[t.tabId]?.name ?? "Assembly"}, as an instance` });
  if (t.kind === "studio" && !libraryMeta(doc as never, t.tabId)) targets.push({ value: "studio", label: `${doc.tabs[t.tabId]?.name ?? "Component"}, as import feature` });
  targets.push({ value: "tab", label: "Its own SimReady Component tab" });
  const [target, setTarget] = useState<"assembly" | "studio" | "tab">(targets[0].value);
  const chosen = targets.some((x) => x.value === target) ? target : targets[0].value;
  const reason = readOnlyReason ?? (!selected ? "Pick a SimReady asset first" : null);

  const importSelected = async () => {
    if (!selected || reason || busy) return;
    setBusy(true);
    setImportErr(null);
    try {
      const d = session.doc();
      const fetched = await api<SimReadyFetchResponse>("POST", `/documents/${encodeURIComponent(d.id)}/simready/fetch`, {
        asset_id: selected.id,
        allow_custom_license: allowCustomLicense,
      });
      const ctx = planCtx(d);
      const sr = fetched.simready;
      const variantKey = `simready:${sr.asset_id}`;
      const designation = `${sr.oem} ${selected.name}`.trim().slice(0, 80);
      const description = `NVIDIA SimReady Central (${sr.category}) · ${sr.oem} · OpenUSD reference preserved on export_usd`;
      const massG = typeof sr.physics?.total_mass_kg === "number" ? sr.physics.total_mass_kg * 1000 : undefined;
      const box = fetched.analysis.summary?.bbox
        ? {
            min: fetched.analysis.summary.bbox[0] as [number, number, number],
            max: fetched.analysis.summary.bbox[1] as [number, number, number],
          }
        : null;

      if (chosen === "assembly" && t.kind === "assembly") {
        const plan = planCotsImport({
          doc: ctx.doc,
          fetched,
          variantKey,
          designation,
          description,
          sourceUrl: sr.hf_url,
          vendor: sr.oem,
          partNumber: sr.asset_id,
          massG,
          simreadyUsdUrl: sr.usda_url ?? undefined,
          simreadyAssetId: sr.asset_id,
          simreadyLicense: sr.license,
          target: "assembly",
          targetTabId: t.tabId,
          transforms: [t.ctx.placement(box)],
          yUp: false,
          newId: ctx.newId,
          between: ctx.between,
        });
        if (!t.ctx.commit(plan.ops as unknown as Op[], plan.instances.map((i) => i.id))) {
          throw new Error("The assembly could not be changed");
        }
        setLast(`Imported ${designation}`);
        toast({
          title: `Imported ${designation}`,
          description: `SimReady OpenUSD converted (${sr.license})${sr.physics?.joints?.length ? ` · ${sr.physics.joints.length} UsdPhysics joints` : ""}.`,
        });
      } else if (chosen === "studio" && t.kind === "studio") {
        const plan = planCotsImport({
          doc: ctx.doc,
          fetched,
          variantKey,
          designation,
          description,
          sourceUrl: sr.hf_url,
          vendor: sr.oem,
          partNumber: sr.asset_id,
          massG,
          simreadyUsdUrl: sr.usda_url ?? undefined,
          simreadyAssetId: sr.asset_id,
          simreadyLicense: sr.license,
          target: "part_studio",
          targetTabId: t.tabId,
          transforms: [],
          yUp: false,
          newId: ctx.newId,
          between: ctx.between,
        });
        if (!session.apply({ op: "batch", ops: plan.ops as unknown as Op[] })) {
          throw new Error("The Component could not be changed");
        }
        setLast(`Imported ${designation}`);
        toast({ title: `Imported ${designation}`, description: "Added NVIDIA SimReady geometry to this Component." });
      } else {
        const existingTabs = Object.values(d.tabs);
        const tabId = newTabId("part_studio");
        const order = local.orderKeyBetween(
          existingTabs.reduce<string | null>((m, x) => (m == null || x.order > m ? x.order : m), null),
          null,
        );
        const featId = newId("f");
        const tab: Tab = {
          id: tabId,
          name: uniqueName(designation.slice(0, 64), existingTabs.map((x) => x.name)),
          order,
          kind: {
            type: "part_studio",
            variables: {},
            features: {
              [featId]: {
                id: featId,
                name: `Import ${designation}`,
                order: local.orderKeyBetween(null, null),
                kind: "import",
                suppressed: false,
                params: {
                  blob: { t: "text", v: fetched.hash },
                  file_name: { t: "text", v: fetched.name },
                  format: { t: "choice", v: "auto" },
                  product: { t: "text", v: "" },
                  placement: { t: "choice", v: "parts" },
                  heal: { t: "bool", v: true },
                  colors: { t: "bool", v: true },
                },
              },
            },
            collections: {
              library: {
                meta: {
                  family: "simready-usd",
                  variant: variantKey,
                  version: 1,
                  designation,
                  description,
                  source: sr.hf_url,
                },
                "cfg:": {
                  designation,
                  description,
                  ...(massG !== undefined ? { mass: massG / 1000 } : {}),
                  vendor: sr.oem,
                  part_number: sr.asset_id,
                  vendor_url: sr.hf_url,
                },
                ...(sr.usda_url ? { simready_usd_url: sr.usda_url } : {}),
                simready_asset_id: sr.asset_id,
                simready_license: sr.license,
              },
            },
          },
        };
        if (!session.apply({ op: "create_tab", tab })) throw new Error("The document could not be changed");
        toast({ title: `Imported ${designation}`, description: "Opened in its own SimReady Component tab." });
        onClose();
        openTab(tabId);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setImportErr(msg);
      toast({ tone: "danger", title: "SimReady import failed", description: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="lib-parts lib-cots" onSubmit={(e) => (e.preventDefault(), void importSelected())}>
      <nav className="lib-nav" aria-label="NVIDIA SimReady Central catalog">
        <Input
          size={28}
          prefix={<Search size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />}
          placeholder="Search robots, grippers, cameras, racks…"
          aria-label="Search NVIDIA SimReady Central assets"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        <div className="lib-cats" role="tablist" aria-label="SimReady categories">
          <button type="button" role="tab" aria-selected={category === ""} className={category === "" ? "is-on" : ""} onClick={() => setCategory("")}>
            All ({total})
          </button>
          {categories.map((c) => (
            <button key={c} type="button" role="tab" aria-selected={category === c} className={category === c ? "is-on" : ""} onClick={() => setCategory(c)}>
              {c}
            </button>
          ))}
        </div>
        {oems.length > 0 && (
          <div style={{ padding: "0 4px 6px" }}>
            <Select
              size={28}
              aria-label="Filter by OEM"
              value={oem || "__all__"}
              onValueChange={(v) => setOem(v === "__all__" ? "" : v)}
              options={[{ value: "__all__", label: `All OEMs (${oems.length})` }, ...oems.map((o) => ({ value: o, label: o }))]}
            />
          </div>
        )}
        <ul className="lib-list" role="listbox" aria-label="SimReady assets">
          {loading && <li className="lib-empty"><Spinner size={16} label="Loading SimReady index" /> Loading NVIDIA SimReady Central…</li>}
          {!loading && err && <li className="lib-empty lib-warn">{err}</li>}
          {!loading && !err && items.length === 0 && <li className="lib-empty">No SimReady assets match.</li>}
          {!loading && items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                role="option"
                aria-selected={selected?.id === item.id}
                className={`lib-item${selected?.id === item.id ? " is-on" : ""}`}
                onClick={() => {
                  setSelectedId(item.id);
                  setImportErr(null);
                }}
              >
                <span className="lib-item-text">
                  <span className="lib-item-name">{item.name}</span>
                  <span className="lib-item-sub">{item.oem} · {item.category}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <section className="lib-detail">
        {selected ? (
          <>
            <header className="lib-head">
              <div>
                <h3>{selected.name}</h3>
                <p className="lib-meta">
                  <Badge tone="neutral">{selected.oem}</Badge>{" "}
                  <Badge tone="neutral">{selected.category}</Badge>{" "}
                  <a className="lib-link" href={selected.hf_url} target="_blank" rel="noreferrer">
                    Hugging Face <ExternalLink size={11} aria-hidden="true" />
                  </a>
                </p>
              </div>
            </header>
            <div className="lib-summary">
              <p className="lib-desc">
                Official OpenUSD package from <strong>NVIDIA SimReady Central</strong> ({selected.dataset}, commit <code>{selected.commit.slice(0, 8)}</code>).
              </p>
              <p className="lib-meta">
                Geometry is selectively converted server-side to mm Z-up for fast CAD layout while preserving the pinned Hugging Face OpenUSD URL so <strong>Export USD</strong> emits a native <code>prepend references</code> layer with full NVIDIA MDL materials &amp; UsdPhysics for Isaac Sim.
              </p>
            </div>
            <Checkbox
              label="Allow OEM custom license (non-CC-BY / non-Apache)"
              description="Required only for OEM assets with custom non-permissive terms; custom-licensed assets are not cached on the server."
              checked={allowCustomLicense}
              onCheckedChange={setAllowCustomLicense}
            />
            {importErr && <p className="lib-warn">{importErr}</p>}
          </>
        ) : (
          <p className="lib-note">Browse official robotics, grippers, cameras, and AI factory OpenUSD assets from NVIDIA SimReady Central.</p>
        )}
      </section>
      <div className="lib-footer">
        <Field label="Import into" orientation="horizontal" className="lib-target">
          <Select size={28} aria-label="Import into" value={chosen} onValueChange={(v) => setTarget(v as "assembly" | "studio" | "tab")} options={targets} />
        </Field>
        <span className="lib-last" role="status">{last ?? ""}</span>
        <Button type="button" variant="ghost" size="md" onClick={onClose}>{phrase("Done")}</Button>
        <Button type="submit" variant="primary" size="md" loading={busy} {...offWhen(reason)}>Import SimReady</Button>
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ platform registry manager

function PlatformsView({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [platforms, setPlatforms] = useState<CotsPlatformInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [testQuery, setTestQuery] = useState("motor");
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, CotsPlatformTestResponse>>({});
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Add new platform form state
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newAdapter, setNewAdapter] = useState<"auto" | "shopify" | "woocommerce" | "url_only">("auto");
  const [newCurrency, setNewCurrency] = useState("INR");
  const [newRegion, setNewRegion] = useState("IN");
  const [adding, setAdding] = useState(false);
  const [draftTesting, setDraftTesting] = useState(false);
  const [draftTest, setDraftTest] = useState<CotsPlatformTestResponse | null>(null);

  const load = async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await api<{ platforms: CotsPlatformInfo[] }>("GET", "/cots/platforms");
      setPlatforms(res.platforms ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const toggleEnabled = async (p: CotsPlatformInfo, next: boolean) => {
    setTogglingId(p.id);
    try {
      const res = await api<{ platform: CotsPlatformInfo }>("PATCH", `/cots/platforms/${encodeURIComponent(p.id)}`, {
        enabled: next,
      });
      setPlatforms((list) => list.map((x) => (x.id === p.id ? res.platform : x)));
      onChanged();
      toast({ title: `${p.name} ${next ? "enabled" : "disabled"}`, description: next ? "AI chat and Library search will now include this platform." : "Hidden from AI chat and Library search." });
    } catch (e) {
      toast({ tone: "danger", title: "Could not update platform", description: e instanceof Error ? e.message : String(e) });
    } finally {
      setTogglingId(null);
    }
  };

  const runTest = async (p: CotsPlatformInfo) => {
    setTestingId(p.id);
    try {
      const res = await api<CotsPlatformTestResponse>("POST", "/cots/platforms/test", {
        id: p.id,
        query: testQuery.trim() || "motor",
      });
      setTestResults((m) => ({ ...m, [p.id]: res }));
      if (res.platform) {
        setPlatforms((list) => list.map((x) => (x.id === p.id ? res.platform! : x)));
        onChanged();
      }
    } catch (e) {
      toast({ tone: "danger", title: `Test failed for ${p.name}`, description: e instanceof Error ? e.message : String(e) });
    } finally {
      setTestingId(null);
    }
  };

  const removePlatform = async (p: CotsPlatformInfo) => {
    try {
      await api<void>("DELETE", `/cots/platforms/${encodeURIComponent(p.id)}`);
      setPlatforms((list) => list.filter((x) => x.id !== p.id));
      onChanged();
      toast({ title: `Removed ${p.name}` });
    } catch (e) {
      toast({ tone: "danger", title: "Could not remove platform", description: e instanceof Error ? e.message : String(e) });
    }
  };

  const testDraft = async () => {
    if (!newUrl.trim() || draftTesting) return;
    setDraftTesting(true);
    setDraftTest(null);
    try {
      const res = await api<CotsPlatformTestResponse>("POST", "/cots/platforms/test", {
        base_url: newUrl.trim(),
        adapter: newAdapter,
        currency: newCurrency,
        query: testQuery.trim() || "motor",
      });
      setDraftTest(res);
      if (newAdapter === "auto" && (res.detected_adapter === "shopify" || res.detected_adapter === "woocommerce")) {
        setNewAdapter(res.detected_adapter);
      }
    } catch (e) {
      toast({ tone: "danger", title: "URL test failed", description: e instanceof Error ? e.message : String(e) });
    } finally {
      setDraftTesting(false);
    }
  };

  const addPlatform = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newUrl.trim() || adding) return;
    setAdding(true);
    try {
      const res = await api<{ platform: CotsPlatformInfo }>("POST", "/cots/platforms", {
        name: newName.trim(),
        base_url: newUrl.trim(),
        adapter: newAdapter,
        currency: newCurrency,
        region: newRegion,
        enabled: true,
      });
      setPlatforms((list) => [...list, res.platform]);
      setNewName("");
      setNewUrl("");
      setNewAdapter("auto");
      setDraftTest(null);
      onChanged();
      toast({ title: `Added ${res.platform.name}`, description: "Running live search check…" });
      void runTest(res.platform);
    } catch (e) {
      toast({ tone: "danger", title: "Could not add platform", description: e instanceof Error ? e.message : String(e) });
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="lib-platforms">
      <div className="lib-plat-toolbar">
        <Field label="Live test query" orientation="horizontal">
          <Input
            size={28}
            prefix={<Search size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />}
            value={testQuery}
            onChange={(e) => setTestQuery(e.target.value)}
            placeholder='e.g. "motor", "raspberry pi", "608"'
            aria-label="Test search query"
          />
        </Field>
        <span className="lib-meta">
          Enabled platforms are queried automatically by AI chat and the Off-the-shelf browser.
        </span>
      </div>

      <div className="lib-plat-scroll">
        {loading && <p className="lib-note"><Spinner size={16} label="Loading platforms" /> Loading platforms…</p>}
        {err && <p className="lib-warn">{err}</p>}
        {!loading && platforms.map((p) => {
          const res = testResults[p.id];
          const okState = res ? res.ok : p.last_test_ok;
          const msg = res ? res.message : p.last_test_message;
          return (
            <div key={p.id} className={`lib-plat-card${p.enabled ? "" : " is-off"}`}>
              <div className="lib-plat-row">
                <Checkbox
                  label={p.name}
                  checked={p.enabled}
                  disabled={togglingId === p.id}
                  onCheckedChange={(on) => void toggleEnabled(p, !!on)}
                />
                <div className="lib-plat-badges">
                  <Badge tone="neutral">{p.adapter}</Badge>
                  <Badge tone="neutral">{p.region} · {p.currency}</Badge>
                  {okState === true && (
                    <span className="lib-plat-ok" title={msg ?? "Live search verified"}>
                      <CheckCircle2 size={14} aria-hidden="true" /> Live OK
                    </span>
                  )}
                  {okState === false && (
                    <span className="lib-plat-bad" title={msg ?? "Test failed"}>
                      <XCircle size={14} aria-hidden="true" /> Unavailable
                    </span>
                  )}
                </div>
                <div className="lib-plat-actions">
                  <Button type="button" variant="secondary" size="sm" loading={testingId === p.id} onClick={() => void runTest(p)}>
                    Test
                  </Button>
                  {!p.builtin && (
                    <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${p.name}`} onClick={() => void removePlatform(p)}>
                      <Trash2 size={14} aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </div>
              <p className="lib-meta lib-plat-url">
                <a className="lib-link" href={p.base_url} target="_blank" rel="noreferrer">
                  {p.base_url} <ExternalLink size={11} aria-hidden="true" />
                </a>
                {p.builtin ? " · Built-in" : " · Custom"}
                {res ? ` · ${res.latency_ms} ms` : ""}
              </p>
              {msg && <p className={okState === false ? "lib-warn" : "lib-meta"}>{msg}</p>}
              {res && res.samples.length > 0 && (
                <ul className="lib-plat-samples">
                  {res.samples.map((s, i) => (
                    <li key={`${p.id}-s-${i}`}>
                      {s.url ? (
                        <a className="lib-link" href={s.url} target="_blank" rel="noreferrer">{s.title || s.sku}</a>
                      ) : (
                        <span>{s.title || s.sku}</span>
                      )}
                      {typeof s.price === "number" ? ` — ${s.currency === "INR" ? "₹" : `${s.currency ?? ""} `}${s.price}` : ""}
                      {s.in_stock === false ? " (Out of stock)" : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}

        <form className="lib-plat-add" onSubmit={(e) => void addPlatform(e)}>
          <h4 className="lib-plat-add-title"><Plus size={14} aria-hidden="true" /> Add new vendor platform</h4>
          <div className="lib-plat-grid">
            <Field label="Platform name">
              <Input size={28} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Quartz Components" />
            </Field>
            <Field label="Website URL (https://)">
              <Input size={28} value={newUrl} onChange={(e) => setNewUrl(e.target.value)} placeholder="https://quartzcomponents.com" />
            </Field>
            <Field label="Search adapter">
              <Select
                size={28}
                aria-label="Search adapter"
                value={newAdapter}
                onValueChange={(v) => setNewAdapter(v as "auto" | "shopify" | "woocommerce" | "url_only")}
                options={[
                  { value: "auto", label: "Auto-detect (Shopify / WooCommerce)" },
                  { value: "shopify", label: "Shopify storefront search" },
                  { value: "woocommerce", label: "WooCommerce Store API" },
                  { value: "url_only", label: "URL inspect only (no live search)" },
                ]}
              />
            </Field>
            <div className="lib-plat-mini">
              <Field label="Currency">
                <Select
                  size={28}
                  aria-label="Currency"
                  value={newCurrency}
                  onValueChange={setNewCurrency}
                  options={[
                    { value: "INR", label: "INR (₹)" },
                    { value: "USD", label: "USD ($)" },
                    { value: "EUR", label: "EUR (€)" },
                    { value: "GBP", label: "GBP (£)" },
                  ]}
                />
              </Field>
              <Field label="Region">
                <Select
                  size={28}
                  aria-label="Region"
                  value={newRegion}
                  onValueChange={setNewRegion}
                  options={[
                    { value: "IN", label: "India (IN)" },
                    { value: "GLOBAL", label: "Global" },
                    { value: "US", label: "US" },
                    { value: "EU", label: "EU" },
                  ]}
                />
              </Field>
            </div>
          </div>
          {draftTest && (
            <div className="lib-summary">
              <p className={draftTest.ok ? "lib-desc" : "lib-warn"}>
                <strong>{draftTest.ok ? "✓ Auto-search supported" : "✕ Auto-search not available"}</strong> ({draftTest.detected_adapter}, {draftTest.latency_ms} ms): {draftTest.message}
              </p>
              {draftTest.samples.length > 0 && (
                <ul className="lib-plat-samples">
                  {draftTest.samples.map((s, i) => (
                    <li key={`draft-${i}`}>
                      {s.title}
                      {typeof s.price === "number" ? ` — ${s.currency === "INR" ? "₹" : `${s.currency ?? ""} `}${s.price}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="lib-plat-add-actions">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={draftTesting}
              {...offWhen(!newUrl.trim() ? "Enter a website URL first" : null)}
              onClick={() => void testDraft()}
            >
              Test auto-search
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={adding}
              {...offWhen(!newName.trim() || !newUrl.trim() ? "Enter platform name and URL" : null)}
            >
              Add &amp; enable platform
            </Button>
          </div>
        </form>
      </div>

      <div className="lib-footer">
        <span className="lib-last" role="status">{platforms.filter((p) => p.enabled).length} of {platforms.length} platforms active</span>
        <Button type="button" variant="ghost" size="md" onClick={onClose}>{phrase("Done")}</Button>
      </div>
    </div>
  );
}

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
