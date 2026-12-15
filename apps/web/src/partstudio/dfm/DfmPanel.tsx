/**
 * R7-I: the Manufacturability panel (modelled on SolidWorks DFMXpress's
 * rule list with its Failed / Passed groups and per-instance zoom, and
 * Fusion's manufacturability checks that stay live while you model). Checks
 * come from the server's kernel (`POST …/dfm`, the same request and report
 * as the agents' run_dfm), streamed row by row; in a local document the
 * print checks run on the displayed mesh and the panel says which need the
 * server.
 *
 * Click a row: the view zooms to its faces, tinted by severity and seen
 * through the model; hover: a ghost tint; expand: its instances, each with
 * its own zoom. Accept… waives with a reason (greyed, never counted);
 * Fix… and Fix all… preview plans and apply the chosen ones as one undo
 * step (ai-core planDfmFixes / applyDfmPlans, shared with apply_dfm_fix).
 */
import { phrase } from "../../i18n";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, ChevronRight, CircleCheck, CircleX, Clock, Download, ExternalLink, Factory, RefreshCw, RotateCcw, Scan, ServerOff, Square, TriangleAlert, Wrench, X } from "lucide-react";
import { Button, Checkbox, Collapsible, EmptyState, friendlyError, IconButton, Menu, Popover, Select, Spinner, Textarea, toast, type MenuItem } from "../../ui";
import { api } from "../../api/http";
import type { Me } from "../../api/types";
import { local } from "../../kernel/local";
import { fitDistance } from "../../viewport/navigation";
import {
  applyDfmPlans, dfmCsv, dfmGateMode, DFM_PROCESSES, planDfmFixes, processLabel, profileOps, waiverOp,
  type DfmApplyOutcome, type DfmCheckRow, type DfmHost, type DfmIssue, type DfmPartPlan, type DfmPlan, type DfmReport,
} from "@graphicad/ai-core/src/dfm";
import type { RegenView } from "@graphicad/ai-core";
import { VIEW_ONLY, why } from "../disabled";
import type { AnalysisContext } from "../analysis/useAnalysisPanels";
import { DfmLayer, markSphere, type Mark } from "./dfmLayer";
import { MESH_PROCESSES, meshChecksOf, packRules, runMeshChecks, type MeshIssue } from "./meshChecks";
import { reportPdf, type ReportShot } from "./report";
import { countIssues, countsByPart, measuredText, mergeRow, readable, sections, settle, sourceText, verdictText, formatValue, type IssueRow, type Running } from "./rows";
import { dfmState, setDfmState, countsText, type DfmRequest } from "./state";
import { FixDialog } from "./FixDialog";
import "./dfm.css";

type View = Running & { report: DfmReport | null; parts: DfmPartPlan[] };
const EMPTY: View = { checks: [], issues: [], report: null, parts: [] };
const PRINT = new Set(MESH_PROCESSES);

let mePromise: Promise<string> | null = null;
/** Who accepts an issue: the signed-in person's name (asked once). */
const author = () => (mePromise ??= api<Me>("GET", "/auth/me").then((m) => m.user.name || m.user.email || "Someone", () => "Someone"));

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function toJpeg(png: Blob): Promise<ReportShot> {
  const bmp = await createImageBitmap(png);
  const cv = document.createElement("canvas");
  try {
    cv.width = bmp.width;
    cv.height = bmp.height;
    const g = cv.getContext("2d")!;
    // The capture has no backdrop; a report is printed on white.
    g.fillStyle = "white";
    g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(bmp, 0, 0);
  } finally {
    bmp.close();
  }
  const blob = await new Promise<Blob | null>((r) => cv.toBlob(r, "image/jpeg", 0.85));
  return { jpeg: new Uint8Array(await blob!.arrayBuffer()), w: cv.width, h: cv.height };
}

/** What a row (or one of its instances) marks on the model. */
export function markOf(issues: readonly DfmIssue[]): Mark {
  const faces = issues.flatMap((i) => i.faces);
  const byBody = new Map<string, Set<number>>();
  for (const issue of issues) {
    const m = issue as MeshIssue;
    if (!m.triangles?.length) continue;
    const bodyId = m.body ?? issue.part;
    let set = byBody.get(bodyId);
    if (!set) {
      set = new Set<number>();
      byBody.set(bodyId, set);
    }
    for (const t of m.triangles) set.add(t);
  }
  const firstBody = byBody.size ? [...byBody.keys()][0] : (issues[0] as MeshIssue | undefined)?.body;
  const triangles = byBody.size === 1 ? [...byBody.values().next().value!] : undefined;
  const bodyTriangles = byBody.size > 0 ? Object.fromEntries([...byBody.entries()].map(([k, s]) => [k, [...s]])) : undefined;
  return {
    faces: faces.filter((r) => !r.startsWith("body:")),
    bodies: faces.filter((r) => r.startsWith("body:")).concat(issues.some((i) => !i.faces.length && !i.edges.length && !(i as MeshIssue).triangles?.length) ? issues.map((i) => `body:${i.part}`) : []),
    edges: issues.flatMap((i) => i.edges),
    triangles,
    body: firstBody,
    bodyTriangles,
    at: issues[0]?.at ?? null,
  };
}

const SEV_ICON = { error: CircleX, warning: TriangleAlert } as const;

export default function DfmPanel(c: AnalysisContext) {
  const st = useSyncExternalStore(dfmState.subscribe, dfmState.get);
  const kernel = !c.offline && !!c.regen.dfmStream;
  const tab = c.doc.tabs[c.tabId];
  const bodies = c.result?.bodies ?? [];
  const resultKey = bodies.map((b) => `${b.id}:${b.positions.length}:${b.mass?.volume ?? 0}`).join(",");
  const cols = (tab?.kind as { collections?: Record<string, unknown> } | undefined)?.collections ?? {};
  const dfmKey = JSON.stringify([cols.dfm ?? null, cols.parts ?? null]);
  const gate = dfmGateMode(tab as never);

  const [view, setView] = useState<View>(EMPTY);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [busy, setBusy] = useState<null | "cheap" | "all">(null);
  const [streamed, setStreamed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [scope, setScope] = useState<{ parts?: string[]; processes?: string[] }>({ processes: st.processes.length ? st.processes : undefined });
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [sel, setSel] = useState<{ row: string; issue?: string } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [fix, setFix] = useState<{ plans: DfmPlan[]; manual: { issue: string; title: string; advice: string }[]; chosen: Set<string> } | null>(null);
  const [exporting, setExporting] = useState<{ done: number; total: number } | null>(null);
  const ac = useRef<AbortController | null>(null);
  const pending = useRef<DfmRequest | null>(null);
  const layer = useRef<DfmLayer | null>(null);
  const packs = useRef<Record<string, number> | null>(null);

  // ---------------------------------------------------------------- running (server)

  const publish = (v: Running) => {
    setDfmState({ tab: c.tabId, total: countIssues(v.issues), parts: countsByPart(v.issues), stale: v.checks.some((x) => x.status === "stale") });
  };

  const run = (tier: "cheap" | "all", fresh = false) => {
    if (!kernel || !bodies.length) return;
    ac.current?.abort();
    const a = new AbortController();
    ac.current = a;
    setBusy(tier);
    setError(null);
    setStreamed(0);
    setDfmState({ running: true });
    let acc: Running = fresh ? { checks: [], issues: [] } : { checks: viewRef.current.checks, issues: viewRef.current.issues };
    if (fresh) setView(EMPTY);
    const s = scopeRef.current;
    c.regen.dfmStream!({ tab: c.tabId, tier, parts: s.parts, processes: s.processes }, (e) => {
      if (a.signal.aborted) return;
      if (e.type === "start") setView((v) => ({ ...v, parts: (e.parts as DfmPartPlan[]) ?? v.parts }));
      else if (e.type === "check") {
        acc = mergeRow(acc, e as unknown as DfmCheckRow & { issues: DfmIssue[] });
        setView((v) => ({ ...v, checks: acc.checks, issues: acc.issues }));
        setStreamed((n) => n + 1);
        publish(acc);
      } else if (e.type === "done") {
        const r = e as unknown as DfmReport;
        acc = settle(acc, r);
        setView({ ...acc, report: r, parts: r.parts });
        viewRef.current = { ...acc, report: r, parts: r.parts };
        publish(acc);
      } else if (e.type === "error") setError(String(e.error ?? "The check failed."));
    }, a.signal)
      .catch((err) => !a.signal.aborted && setError(friendlyError(err)))
      .finally(() => {
        if (ac.current !== a) return;
        ac.current = null;
        setBusy(null);
        setDfmState({ running: false });
        const p = pending.current;
        if (p && viewRef.current.report) {
          pending.current = null;
          if (p.fix) openFix(null);
          if (p.export === "csv") exportCsv();
          if (p.export === "pdf") void exportPdf();
        }
      });
  };
  const cancel = () => {
    ac.current?.abort();
    ac.current = null;
    setBusy(null);
    setDfmState({ running: false });
  };

  // The panel owns the runs while it is open; the ambient badge check waits.
  useEffect(() => {
    setDfmState({ panelOpen: true });
    return () => {
      ac.current?.abort();
      setDfmState({ panelOpen: false, running: false });
    };
  }, []);

  // A command's request (Shift+D, a process pick, Fix all…, Export), or the first open.
  const reqNonce = st.request?.nonce ?? 0;
  const handled = useRef(-1);
  useEffect(() => {
    const r = dfmState.get().request;
    // Clearing the request (below) changes the nonce back to 0: that is not a new request.
    if (handled.current >= 0 && !r) return;
    handled.current = r?.nonce ?? 0;
    const next = { parts: r?.parts, processes: r?.processes ?? (dfmState.get().processes.length ? dfmState.get().processes : undefined) };
    setScope(next);
    scopeRef.current = next;
    pending.current = r?.fix || r?.export ? r : null;
    if (r) setDfmState({ request: null });
    if (kernel) run("all", true);
    else if (r && pending.current) {
      // Mesh checks are synchronous: act once they render.
      requestAnimationFrame(() => {
        const p = pending.current;
        pending.current = null;
        if (p?.export === "csv") exportCsv();
        if (p?.export === "pdf") void exportPdf();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reqNonce, kernel]);

  // Live: cheap checks shortly after each rebuild, everything once the model is idle.
  const firstResult = useRef(true);
  useEffect(() => {
    if (firstResult.current) {
      firstResult.current = false;
      return;
    }
    if (!kernel || !st.live) return;
    const t1 = setTimeout(() => run("cheap"), 300);
    const t2 = setTimeout(() => run("all"), 2300);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultKey, st.live]);
  // Waivers, processes and the profile change what is reported even with Live off.
  const firstDfm = useRef(true);
  useEffect(() => {
    if (firstDfm.current) {
      firstDfm.current = false;
      return;
    }
    if (!kernel) return;
    const t = setTimeout(() => run("all"), 150);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dfmKey]);

  // ---------------------------------------------------------------- mesh checks (no server)

  const meshProcesses = (scope.processes ?? []).filter((p) => PRINT.has(p));
  const mesh = useMemo(() => (kernel ? null : runMeshChecks(bodies, meshProcesses.length ? meshProcesses : ["fdm"])), [kernel, resultKey, meshProcesses.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (mesh && bodies.length) publish(mesh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mesh]);
  const shown: Running = mesh ?? view;
  const sec = useMemo(() => sections(shown.issues, shown.checks), [shown]);
  const allRows = useMemo(() => [...sec.errors, ...sec.warnings, ...sec.waived], [sec]);
  const counts = countIssues(shown.issues);

  // ---------------------------------------------------------------- overlay

  useEffect(() => {
    if (!c.overlay) return;
    const l = new DfmLayer(c.overlay);
    layer.current = l;
    return () => {
      l.dispose();
      layer.current = null;
    };
  }, [c.overlay]);
  const rowOf = (key: string | null | undefined) => allRows.find((r) => r.key === key) ?? null;
  const selRow = rowOf(sel?.row);
  const selIssues = selRow ? (sel?.issue ? selRow.issues.filter((i) => i.id === sel.issue) : selRow.issues) : [];
  const hoverRow = rowOf(hover);
  useEffect(() => {
    if (exporting) return;
    layer.current?.show(bodies, selRow && selIssues.length ? { mark: markOf(selIssues), severity: selRow.waived ? "warning" : selRow.severity } : null, hoverRow && hoverRow !== selRow ? markOf(hoverRow.issues) : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selRow?.key, sel?.issue, hoverRow?.key, resultKey, c.theme, allRows, exporting]);

  const modelRadius = useMemo(() => {
    let r = 0;
    for (const b of bodies) {
      const s = markSphere([b], { faces: [], edges: [], bodies: [`body:${b.id}`] });
      if (s) r = Math.max(r, s.radius);
    }
    return r;
  }, [resultKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const zoomTo = (issues: readonly DfmIssue[], animate = true) => {
    const v = c.viewport.current;
    const s = markSphere(bodies, markOf(issues));
    if (!v || !s) return;
    const cam = v.getCamera();
    // Enough of the part around it to see where it is.
    const r = Math.max(s.radius * 1.6, modelRadius * 0.3, 2);
    v.setCamera([s.center.x, s.center.y, s.center.z, fitDistance(r), cam[4], cam[5]], animate);
  };
  /** "Face of Shell 3": the viewport's name for the place, numbered when several places share it. */
  const instanceName = (row: IssueRow, i: DfmIssue, k: number) => {
    const name = (j: DfmIssue) => [...j.faces, ...j.edges].slice(0, 1).map(c.describe).join("") || j.part_name;
    const n = name(i);
    return row.issues.filter((j) => name(j) === n).length > 1 ? `${n} ${k + 1}` : n;
  };
  const pick = (row: IssueRow, issue?: DfmIssue) => {
    setSel({ row: row.key, issue: issue?.id });
    if (!issue) setExpanded((s) => new Set(s).add(row.key));
    zoomTo(issue ? [issue] : row.issues);
  };

  // ---------------------------------------------------------------- document changes

  const readOnly = c.readOnly ? VIEW_ONLY : null;
  const editWhy = readOnly;
  const waive = async (row: IssueRow, reason: string | null) => {
    const who = await author();
    const ops = row.issues.map((i) => waiverOp(c.tabId, i, reason, who));
    const ok = c.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, `${reason == null ? "Restore" : "Accept"}: ${row.title}`);
    if (!ok) toast({ title: "The change was not applied", tone: "danger" });
  };
  const packVersions = async (): Promise<Record<string, number>> => {
    if (packs.current) return packs.current;
    try {
      const cat = (await c.regen.dfm!({ tab: c.tabId, action: "catalog" })) as { packs?: { process: string; id: string }[] };
      packs.current = Object.fromEntries((cat.packs ?? []).map((p) => [p.process, Number(p.id.split("@")[1]) || 1]));
    } catch {
      packs.current = {};
    }
    return packs.current;
  };
  const setProfile = async (change: Parameters<typeof profileOps>[1]) => {
    if (!tab) return;
    const { ops, label, error: e } = profileOps(tab as never, change, await packVersions());
    if (e) return toast({ title: e, tone: "danger" });
    if (ops.length) c.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, label);
  };

  const host: DfmHost = {
    doc: () => c.doc as never,
    apply: async (op, change) => (c.apply(op, change.label) ? { ok: true } : { ok: false, error: "The change was not applied." }),
    newId: (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    orderKeyBetween: (a, b) => local.orderKeyBetween(a, b),
    readOnlyReason: () => readOnly,
    dfm: (req) => c.regen.dfm!(req),
  };
  const regenView = (): RegenView | null => (c.result ? ({ bodies: [], features: c.result.features, planes: c.result.planes, sketch_frames: c.result.sketchFrames } as unknown as RegenView) : null);
  const openFix = (row: IssueRow | null) => {
    const issues = (row ? row.issues : viewRef.current.issues).filter((i) => !i.waived);
    const { plans, manual } = planDfmFixes(c.doc as never, c.tabId, issues, host, regenView());
    setFix({ plans, manual, chosen: new Set(plans.map((p) => p.id)) });
  };
  const applyFix = async (plans: DfmPlan[]): Promise<DfmApplyOutcome> => {
    cancel();
    const out = await applyDfmPlans(host, c.tabId, plans, scopeRef.current.processes ? { processes: scopeRef.current.processes } : {}, viewRef.current.report);
    if (out.ok && out.report) {
      const v = settle({ checks: [], issues: [] }, out.report);
      setView({ ...v, report: out.report, parts: out.report.parts });
      publish(v);
    }
    return out;
  };

  // ---------------------------------------------------------------- export

  const fileBase = `${(c.doc.name || "document").replace(/[^\w-]+/g, "_")}-manufacturability`;
  function exportCsv() {
    download(new Blob([dfmCsv({ issues: (mesh ?? viewRef.current).issues })], { type: "text/csv" }), `${fileBase}.csv`);
  }
  async function exportPdf() {
    const v = c.viewport.current;
    const rows = allRows.slice(0, 40);
    const cam = v?.getCamera();
    setExporting({ done: 0, total: rows.length });
    const shots: (ReportShot | null)[] = [];
    try {
      for (const row of rows) {
        let shot: ReportShot | null = null;
        if (v && layer.current) {
          layer.current.show(bodies, { mark: markOf(row.issues), severity: row.severity }, null);
          zoomTo(row.issues, false);
          await frame();
          await frame();
          shot = await toJpeg(await v.captureThumbnail(960, 600)).catch(() => null);
        }
        shots.push(shot);
        setExporting({ done: shots.length, total: rows.length });
      }
    } finally {
      if (v && cam) v.setCamera(cam, false);
      setExporting(null);
    }
    const parts = (kernel ? viewRef.current.parts : bodies.map((b) => ({ id: b.id, name: b.name ?? b.id, processes: meshProcesses.length ? meshProcesses : ["fdm"] }) as unknown as DfmPartPlan));
    const bytes = reportPdf({
      title: "Manufacturability report",
      document: c.doc.name || "Untitled",
      studio: tab?.name ?? "Component",
      date: new Date().toLocaleString(),
      summary: `${countsText(counts)}${counts.waived ? `, ${counts.waived} waived` : ""} · ${sec.passed.length} checks passed`,
      gate: kernel ? { off: "off (no part declares its process)", warn: "warn", block: "block on errors" }[gate] : "not available (local document)",
      parts: parts.map((p) => ({ name: p.name, process: p.processes.map(processLabel).join(", ") })),
      rows: rows.map((row, i) => ({
        row,
        measured: measuredText(row, c.units),
        message: readable(row.issues[0].message, [...row.issues[0].faces, ...row.issues[0].edges], c.describe),
        where: row.issues.slice(0, 12).map((x, k) => instanceName(row, x, k)),
        shot: shots[i],
      })),
      passed: sec.passed.map((p) => `${p.label} (${p.part_name})`),
      note: kernel ? undefined : "Local document: only the build volume and overhang checks ran, on the displayed mesh. The other checks need a Thrivima server.",
    });
    const name = `${fileBase}.pdf`;
    download(new Blob([bytes as BlobPart], { type: "application/pdf" }), name);
    if (!kernel) return;
    try {
      const r = await fetch(`/api/documents/${encodeURIComponent(c.doc.id)}/blobs`, { method: "POST", credentials: "include", headers: { "x-filename": encodeURIComponent(name), "content-type": "application/octet-stream" }, body: bytes as BlobPart });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error?.message ?? r.statusText);
      toast({ title: "Report saved", description: `${name} is in the document's attachments and was downloaded.`, tone: "success" });
    } catch (e) {
      toast({ title: "The report was downloaded but not attached", description: friendlyError(e), tone: "warning" });
    }
  }

  // ---------------------------------------------------------------- keyboard

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-dfm-nav]")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const el = items[at];
    const key = el.dataset.dfmRow;
    let next = -1;
    if (e.key === "ArrowDown") next = Math.min(items.length - 1, at + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, at - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else if (e.key === "ArrowRight" && key && !expanded.has(key)) setExpanded((s) => new Set(s).add(key));
    else if (e.key === "ArrowLeft" && key && expanded.has(key)) setExpanded((s) => {
      const n = new Set(s);
      n.delete(key);
      return n;
    });
    else if (e.key === "Escape" && sel) setSel(null);
    else return;
    e.preventDefault();
    if (next >= 0) items[next].focus();
  };

  // ---------------------------------------------------------------- render

  const procLabel = scope.processes?.length ? scope.processes.map((p) => DFM_PROCESSES.find((x) => x.id === p)?.short ?? p).join(", ") : kernel ? "Each part's process" : "3D print (FDM)";
  const procItems: MenuItem[] = [
    { kind: "radio", id: "own", label: kernel ? "Each part's own process" : "3D print (FDM)", group: "p", value: "own", checked: !scope.processes?.length, onSelect: () => rescope({ ...scope, processes: undefined }) },
    ...DFM_PROCESSES.map((p): MenuItem => ({
      kind: "checkbox", id: p.id, label: p.label, multi: true, checked: !!scope.processes?.includes(p.id),
      ...why(kernel || PRINT.has(p.id) ? null : "Needs a Thrivima server: only the print checks run in the browser."),
      onCheckedChange: (on) => {
        const cur = scope.processes ?? [];
        const next = on ? [...cur.filter((x) => x !== p.id), p.id] : cur.filter((x) => x !== p.id);
        rescope({ ...scope, processes: next.length ? next : undefined });
      },
    })),
  ];
  function rescope(next: { parts?: string[]; processes?: string[] }) {
    setScope(next);
    scopeRef.current = next;
    setDfmState({ processes: next.processes ?? [] });
    if (kernel) run("all", true);
  }

  const matrix = view.report && (scope.processes?.length ?? 0) > 1 ? view.report.matrix : null;
  const nameOf = (id: string) => bodies.find((b) => b.id === id)?.name ?? view.parts.find((p) => p.id === id)?.name ?? id;
  const L = (v: number | null, unit: string) => formatValue(v, unit, c.units);

  if (!bodies.length && kernel) return <EmptyState size="sm" icon={Factory} title={phrase("No parts yet")} description="Extrude a sketch to make a part; its manufacturability for moulding, CNC, 3D printing or sheet metal shows here." />;

  const head = (
    <div className="ps-dfm-bar">
      <Menu label="Processes" items={procItems} trigger={<Button size="sm" variant="secondary" trailingIcon={ChevronDown} aria-label={`Processes: ${procLabel}`}>{procLabel}</Button>} />
      {kernel && <Checkbox checked={st.live} onCheckedChange={(live) => setDfmState({ live })} label="Live" description={undefined} />}
      <span className="ps-dfm-bar-end">
        {busy ? (
          <Button size="sm" variant="ghost" icon={Square} onClick={cancel}>{phrase("Stop")}</Button>
        ) : kernel ? (
          <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => run("all")}>{phrase("Check again")}</Button>
        ) : null}
      </span>
    </div>
  );

  return (
    <div className="ps-dfm" aria-busy={!!busy}>
      {head}
      {scope.parts?.length ? (
        <p className="ps-dfm-scope">
          {phrase("Only")} {scope.parts.map(nameOf).join(", ")}
          <IconButton size={24} icon={X} label="Check every part" onClick={() => rescope({ ...scope, parts: undefined })} />
        </p>
      ) : null}

      {!kernel && <OfflineNote offline={c.offline} processes={meshProcesses.length ? meshProcesses : ["fdm"]} hasParts={bodies.length > 0} />}

      {kernel && view.parts.length > 0 && (
        <section className="ps-dfm-parts" aria-label={phrase("Processes per part")}>
          {view.parts.map((p) => (
            <div key={p.id} className="ps-dfm-part">
              <span className="ps-dfm-part-name ui-truncate">{p.name}</span>
              <Select
                size={24}
                aria-label={`How ${p.name} is made`}
                value={p.made_by ?? "none"}
                onValueChange={(v) => void setProfile({ processes: { [p.id]: v === "none" ? null : v } })}
                options={[{ value: "none", label: "Not declared" }, ...DFM_PROCESSES.map((x) => ({ value: x.id, label: x.label }))]}
                {...why(editWhy)}
              />
              {p.process_source === "guess" && !p.made_by && (
                <p className="ps-dfm-suggest">
                  {phrase("Checked as")} {processLabel(p.suggested.process)} (suggested: {p.suggested.reason}).{" "}
                  <Button size="sm" variant="ghost" onClick={() => void setProfile({ processes: { [p.id]: p.suggested.process } })} {...why(editWhy)}>
                    {phrase("Use")} {processLabel(p.suggested.process)}
                  </Button>
                </p>
              )}
            </div>
          ))}
        </section>
      )}

      {matrix && (
        <table className="ps-dfm-matrix" aria-label={phrase("Which process suits each part")}>
          <thead>
            <tr>
              <th scope="col">{phrase("Part")}</th>
              {[...new Set(matrix.map((m) => m.process))].map((p) => <th key={p} scope="col">{DFM_PROCESSES.find((x) => x.id === p)?.short ?? p}</th>)}
            </tr>
          </thead>
          <tbody>
            {[...new Set(matrix.map((m) => m.part))].map((part) => (
              <tr key={part}>
                <th scope="row">{nameOf(part)}</th>
                {[...new Set(matrix.map((m) => m.process))].map((p) => {
                  const m = matrix.find((x) => x.part === part && x.process === p);
                  const tone = !m ? "none" : m.errors ? "error" : m.warnings ? "warning" : m.stale ? "stale" : "pass";
                  const Icon = tone === "error" ? CircleX : tone === "warning" ? TriangleAlert : tone === "stale" ? Clock : CircleCheck;
                  return <td key={p} className={`is-${tone}`}>{m ? <><Icon size={12} aria-hidden="true" /> {verdictText(m)}</> : "—"}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {bodies.length > 0 && <>
      <p className="ps-dfm-summary" role="status">
        {busy && !shown.checks.length ? "Checking…" : `${countsText(counts)}${counts.waived ? ` · ${counts.waived} waived` : ""} · ${sec.passed.length} passed`}
        {sec.stale.length > 0 && !busy ? ` · ${sec.stale.length} waiting` : ""}
      </p>
      {error && <p className="ps-analysis-error" role="alert">{error}</p>}
      {exporting && <p className="ps-dfm-wait" role="status"><Spinner size={12} /> {phrase("Picturing issue")} {exporting.done + 1} of {exporting.total}…</p>}

      <div className="ps-dfm-list" onKeyDown={onListKey} role="group" aria-label={phrase("Manufacturability issues")}>
        {groupView("Errors", <CircleX size={14} aria-hidden="true" className="ps-dfm-ic is-error" />, sec.errors)}
        {groupView("Warnings", <TriangleAlert size={14} aria-hidden="true" className="ps-dfm-ic is-warning" />, sec.warnings)}
        {busy && (
          <p className="ps-dfm-wait"><Spinner size={12} /> {busy === "cheap" ? "Re-checking the quick rules" : "Checking"}{streamed ? ` (${streamed} done)` : ""}…</p>
        )}
        {sec.waived.length > 0 && groupView("Waived", <RotateCcw size={14} aria-hidden="true" className="ps-dfm-ic" />, sec.waived)}
        {sec.stale.length > 0 && (
          <Collapsible title={phrase("Waiting for the model to settle")} count={sec.stale.length} defaultOpen={false} className="ps-dfm-group">
            <ul className="ps-dfm-checks">{sec.stale.map((x) => <li key={`${x.part}${x.process}${x.check}`}><Clock size={12} aria-hidden="true" /> {x.label} · {x.part_name}<span className="ps-dfm-note">{x.note ?? "runs when the model is idle"}</span></li>)}</ul>
          </Collapsible>
        )}
        {sec.failed.length > 0 && (
          <Collapsible title={phrase("Could not check")} count={sec.failed.length} className="ps-dfm-group">
            <ul className="ps-dfm-checks">{sec.failed.map((x) => <li key={`${x.part}${x.process}${x.check}`}><CircleX size={12} aria-hidden="true" /> {x.label} · {x.part_name}<span className="ps-dfm-note">{x.note}</span></li>)}</ul>
          </Collapsible>
        )}
        <Collapsible title={<><CircleCheck size={14} aria-hidden="true" className="ps-dfm-ic is-pass" /> {phrase("Passed")}</>} count={sec.passed.length} defaultOpen={false} className="ps-dfm-group ps-dfm-passed">
          <ul className="ps-dfm-checks">
            {sec.passed.map((x) => <li key={`${x.part}${x.process}${x.check}`}><CircleCheck size={12} aria-hidden="true" /> {x.label} · {x.part_name} <span className="ps-dfm-note">{processLabel(x.process)}</span></li>)}
            {sec.notApplicable.map((x) => <li key={`${x.part}${x.process}${x.check}`} className="is-na">{x.label} · {x.part_name}<span className="ps-dfm-note">{x.note ?? "not applicable"}</span></li>)}
          </ul>
        </Collapsible>
      </div>

      <div className="ps-dfm-foot">
        <Menu
          label="Export report"
          items={[
            { id: "csv", label: "CSV (every issue)", icon: Download, onSelect: exportCsv },
            { id: "pdf", label: kernel ? "PDF with pictures (saved to attachments)" : "PDF with pictures", icon: Download, onSelect: () => void exportPdf() },
          ]}
          trigger={<Button size="sm" variant="secondary" icon={Download} trailingIcon={ChevronDown} {...why(!shown.checks.length ? "Run the check first." : exporting ? "Exporting…" : null)}>{phrase("Export report")}</Button>}
        />
        {kernel && (
          <Button size="sm" variant="primary" icon={Wrench} onClick={() => openFix(null)} {...why(editWhy ?? (busy ? "Wait for the check to finish." : !counts.errors && !counts.warnings ? "No open issues to fix." : null))}>
            {phrase("Fix all…")}
          </Button>
        )}
      </div>
      </>}
      {kernel && (
        <label className="ps-dfm-gate">
          <span>{phrase("Release gate")}</span>
          <Select
            size={24}
            value={gate}
            onValueChange={(v) => void setProfile({ gate: v as "off" | "warn" | "block" })}
            options={[{ value: "warn", label: "Warn on issues" }, { value: "block", label: "Block on errors" }, { value: "off", label: "Off" }]}
            {...why(editWhy ?? (gate === "off" && !Object.keys((cols.parts as Record<string, { made_by?: string }> | undefined) ?? {}).some((k) => (cols.parts as Record<string, { made_by?: string }>)[k]?.made_by) ? "The gate turns on when a part declares how it is made (above)." : null))}
          />
        </label>
      )}

      {fix && (
        <FixDialog
          plans={fix.plans}
          manual={fix.manual}
          describe={c.describe}
          doc={c.doc}
          tabId={c.tabId}
          issues={view.issues}
          onApply={applyFix}
          onClose={() => setFix(null)}
        />
      )}
    </div>
  );

  // Plain render functions, not components: a component defined here would remount (and drop focus) on every render.
  function groupView(title: string, icon: ReactNode, rows: IssueRow[]) {
    if (!rows.length) return null;
    const n = rows.reduce((s, r) => s + r.issues.length, 0);
    return (
      <section className="ps-dfm-group" aria-label={`${title}: ${n}`}>
        <h4 className="ps-dfm-group-title">{icon}{title}<span className="num">{n}</span></h4>
        <ul className="ps-dfm-rows">{rows.map(rowView)}</ul>
      </section>
    );
  }

  function rowView(row: IssueRow) {
    const open = expanded.has(row.key);
    const selected = sel?.row === row.key;
    const Icon = row.waived ? RotateCcw : SEV_ICON[row.severity];
    const toggle = () => setExpanded((s) => {
      const n = new Set(s);
      if (n.has(row.key)) n.delete(row.key);
      else n.add(row.key);
      return n;
    });
    const first = row.issues[0];
    const many = row.issues.length > 1;
    return (
      <li key={row.key} className={`ps-dfm-row is-${row.waived ? "waived" : row.severity}${selected ? " is-selected" : ""}`} onMouseEnter={() => setHover(row.key)} onMouseLeave={() => setHover((h) => (h === row.key ? null : h))}>
        <div className="ps-dfm-row-head">
          <IconButton size={24} icon={open ? ChevronDown : ChevronRight} label={open ? `Hide details of ${row.title}` : `Show details of ${row.title}`} aria-expanded={open} onClick={toggle} tabIndex={-1} />
          <button type="button" className="ps-dfm-row-main" data-dfm-nav data-dfm-row={row.key} aria-pressed={selected} onClick={() => pick(row)} onFocus={() => setHover(row.key)} onBlur={() => setHover((h) => (h === row.key ? null : h))}>
            <Icon size={14} aria-hidden="true" className={`ps-dfm-ic is-${row.waived ? "waived" : row.severity}`} />
            <span className="ps-dfm-row-text">
              <span className="ps-dfm-row-title">
                <span className="ui-sr-only">{row.waived ? "Waived" : row.severity === "error" ? "Error" : "Warning"}: </span>
                {row.title}
              </span>
              <span className="ps-dfm-row-meta num">{measuredText(row, c.units)}</span>
              <span className="ps-dfm-row-meta">{row.part_name} · {processLabel(row.process)}</span>
              <span className="ps-dfm-row-src">
                {row.guideline}
                {row.source.publisher && <> — {row.source.publisher}{row.source.typical && !/typical/i.test(row.source.publisher) ? " (typical)" : ""}</>}
              </span>
            </span>
          </button>
          <IconButton size={24} icon={Scan} label={`Zoom to ${row.title}`} onClick={() => zoomTo(row.issues)} tabIndex={-1} />
        </div>
        {open && (
          <div className="ps-dfm-row-body">
            <p>{readable(first.message, [...first.faces, ...first.edges], c.describe)}</p>
            {row.source.url && (
              <p className="ps-dfm-row-src">
                <a href={row.source.url} target="_blank" rel="noreferrer noopener">
                  {sourceText(row.source) || row.source.url}
                  <ExternalLink size={12} aria-hidden="true" />
                  <span className="ui-sr-only"> (opens in a new tab)</span>
                </a>
                {row.source.typical && " — a typical value, not from a published table"}
              </p>
            )}
            {row.waived && row.reasons.length > 0 && <p className="ps-dfm-reason">{phrase("Accepted")}{first.waiver?.author ? ` by ${first.waiver.author}` : ""}: {row.reasons.join("; ")}</p>}
            {many && (
              <ul className="ps-dfm-instances" aria-label={`Places of ${row.title}`}>
                {row.issues.map((i, k) => (
                  <li key={i.id}>
                    <button type="button" className="ps-dfm-instance" data-dfm-nav aria-pressed={sel?.issue === i.id} onClick={() => pick(row, i)}>
                      {instanceName(row, i, k)}
                      <span className="num">{L(i.measured, i.unit)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {/* Mesh issues (no server, or OpenSCAD parts) have no plan to fix and no refs to waive by. */}
            {kernel && <div className="ps-dfm-row-actions">
              {!row.waived && <Button size="sm" variant="secondary" icon={Wrench} onClick={() => openFix(row)} {...why(editWhy)}>{phrase("Fix…")}</Button>}
              {row.waived ? (
                <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => void waive(row, null)} {...why(editWhy)}>{phrase("Restore")}</Button>
              ) : (
                <Accept row={row} disabled={editWhy} onAccept={(reason) => void waive(row, reason)} />
              )}
            </div>}
          </div>
        )}
      </li>
    );
  }
}

function Accept({ row, disabled, onAccept }: { row: IssueRow; disabled: string | null; onAccept(reason: string): void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (disabled) return <Button size="sm" variant="ghost" {...why(disabled)}>{phrase("Accept…")}</Button>;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={`Accept ${row.title}`}
      className="ps-dfm-accept"
      trigger={<Button size="sm" variant="ghost">{phrase("Accept…")}</Button>}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!reason.trim()) return;
          onAccept(reason.trim());
          setOpen(false);
          setReason("");
        }}
      >
        <label className="ps-analysis-field">
          <span>{phrase("Why it is acceptable")}</span>
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={phrase("Approved by tooling: polished corner")} />
        </label>
        <p className="ps-dfm-note">{phrase("It stays listed, greyed with your reason, and stops counting towards the badge and the release gate.")}</p>
        <Button type="submit" size="sm" variant="primary" {...why(reason.trim() ? null : "Say why it is acceptable.")}>
          {phrase("Accept")} {row.issues.length > 1 ? `${row.issues.length} issues` : "issue"}
        </Button>
      </form>
    </Popover>
  );
}

function OfflineNote({ offline, processes, hasParts }: { offline: string | null; processes: string[]; hasParts: boolean }) {
  const runs = processes.flatMap((p) => meshChecksOf(p).map((x) => `${x.label} (${processLabel(p)})`));
  const server = DFM_PROCESSES.map((p) => `${p.label}: ${PRINT.has(p.id) ? packRules(p.id).filter((r) => !/build volume|overhang/i.test(r)).join(", ") : packRules(p.id).length ? packRules(p.id).join(", ") : "every check"}`);
  return (
    <section className="ps-dfm-offline" aria-label={phrase("What runs here")}>
      <p className="ps-dfm-offline-title"><ServerOff size={14} aria-hidden="true" /> {phrase("Checks the browser runs on the displayed mesh")}</p>
      <p>{runs.join(" · ") || "None for these processes."}</p>
      <details>
        <summary>{phrase("Checks that need the exact model on a Thrivima server")}</summary>
        <p className="ps-dfm-note">{offline ?? "This view has no geometry kernel."}</p>
        <ul className="ps-dfm-checks">{server.map((s) => <li key={s}>{s}</li>)}</ul>
      </details>
      {!hasParts && <p className="ps-dfm-note">No parts to check here. A local Component has sketches only; the parts of an OpenSCAD tab are meshes, and Manufacturability there checks them for printing.</p>}
    </section>
  );
}
