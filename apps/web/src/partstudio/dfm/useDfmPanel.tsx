/**
 * R7-I: Manufacturability (DFM) in the Component: the dock panel, its
 * commands (Shift+D, a pick per process, compare, fix, export), the toolbar
 * split button with its status badge, and the badges on the Parts list. Only
 * this registration is in the Component's chunk; the panel, its overlay,
 * the fix preview, the PDF writer and the mesh checks load on first use.
 *
 * The badge is ambient: once a part declares how it is made (or a check has
 * run), cheap checks re-run shortly after each rebuild and the expensive
 * ones when the model has been idle, so the count stays current with the
 * panel closed (SolidWorks DFMXpress runs on demand; Fusion's
 * manufacturability checks stay live: this does both).
 */
import { phrase, t as tr } from "../../i18n";
import { lazy, Suspense, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { CircleCheck, CircleX, Factory, FileDown, Gauge, Scale, TriangleAlert, Wrench } from "lucide-react";
import { Spinner, ToolbarSplitButton, useCommands, useDock, useDockPanel, type MenuItem, type ToolbarItem } from "../../ui";
import type { ObjectParamSchema } from "../../ui";
import { DFM_PROCESSES, dfmGateMode, type DfmReport } from "@graphicad/ai-core/src/dfm";
import type { AnalysisContext } from "../analysis/useAnalysisPanels";
import { NEEDS_SERVER } from "../regen";
import { why } from "../disabled";
import { countsText, dfmState, requestDfmRun, setDfmState, type DfmCountsLite, type DfmState } from "./state";
import "./dfmBadge.css";

const DfmPanel = lazy(() => import("./DfmPanel"));

export const DFM_PANEL = "dfm";
const PRINT = new Set(["fdm", "sla", "sls"]);

export function useDfm(): DfmState {
  return useSyncExternalStore(dfmState.subscribe, dfmState.get);
}

/** Icon and count, never colour alone: a cross for errors, a triangle for warnings, a tick when clean. */
export function DfmBadge({ counts, stale, className }: { counts: DfmCountsLite; stale?: boolean; className?: string }) {
  const tone = counts.errors ? "error" : counts.warnings ? "warning" : "pass";
  const Icon = tone === "error" ? CircleX : tone === "warning" ? TriangleAlert : CircleCheck;
  const n = tone === "error" ? counts.errors : tone === "warning" ? counts.warnings : null;
  return (
    <span className={`ps-dfm-badge is-${tone}${stale ? " is-stale" : ""}${className ? ` ${className}` : ""}`} aria-hidden="true">
      <Icon size={12} strokeWidth={2.25} />
      {n != null && <span className="num">{n}</span>}
    </span>
  );
}

const partsArg: ObjectParamSchema = {
  type: "object",
  properties: {
    parts: { type: "array", items: { type: "string", format: "ref" }, description: "Part ids to check; default every part" },
    processes: { type: "array", items: { type: "string", enum: DFM_PROCESSES.map((p) => p.id) }, description: "Processes to check against; several compare them. Default each part's own (else the suggestion)" },
  },
};

interface Args { parts?: string[]; processes?: string[] }
const asArgs = (a: unknown): Args => {
  const o = (a ?? {}) as Args;
  const strip = (r: string) => r.replace(/^body:/, "");
  return { parts: Array.isArray(o.parts) && o.parts.length ? o.parts.map(String).map(strip) : undefined, processes: Array.isArray(o.processes) && o.processes.length ? o.processes.map(String) : undefined };
};

export interface DfmUi {
  /** Items for the toolbar's Inspect group. */
  toolbar: ToolbarItem[];
  /** The badge on a part's row in the Parts list, with the words for its accessible name. */
  partStatus(id: string): { node: ReactNode; text: string } | null;
}

export function useDfmPanel(c: AnalysisContext): DfmUi {
  const dock = useDock();
  const st = useDfm();
  const tab = c.doc.tabs[c.tabId];
  const gate = dfmGateMode(tab as never);
  const bodies = c.result?.bodies ?? [];
  const resultKey = bodies.map((b) => `${b.id}:${b.positions.length}:${b.mass?.volume ?? 0}`).join(",");
  const offline = c.offline;
  const counts = st.tab === c.tabId ? st.total : null;
  const total = counts ? counts.errors + counts.warnings : 0;

  // A new Component starts with no counts.
  useEffect(() => {
    if (dfmState.get().tab !== c.tabId) setDfmState({ tab: c.tabId, total: null, parts: {}, stale: false, running: false, request: null });
  }, [c.tabId]);

  // The ambient check behind the badge: only when the document asks for it (a declared process) or a check has run.
  const ambient = !offline && !!c.regen.dfm && bodies.length > 0 && !st.panelOpen && st.live && (gate !== "off" || counts != null);
  useEffect(() => {
    if (!ambient) return;
    const ac = new AbortController();
    const run = (tier: "cheap" | "all") =>
      c.regen.dfm!({ tab: c.tabId, tier, processes: st.processes.length ? st.processes : undefined }, ac.signal).then(
        (raw) => {
          const r = raw as unknown as DfmReport;
          if (ac.signal.aborted || dfmState.get().panelOpen) return;
          const parts: Record<string, DfmCountsLite> = {};
          for (const i of r.issues) {
            const p = (parts[i.part] ??= { errors: 0, warnings: 0, waived: 0 });
            if (i.waived) p.waived++;
            else if (i.severity === "error") p.errors++;
            else p.warnings++;
          }
          setDfmState({ tab: c.tabId, total: { errors: r.summary.errors, warnings: r.summary.warnings, waived: r.summary.waived }, parts, stale: r.summary.stale > 0 });
        },
        () => undefined,
      );
    const cheap = setTimeout(() => void run("cheap"), 400);
    const all = setTimeout(() => void run("all"), 2500);
    return () => {
      clearTimeout(cheap);
      clearTimeout(all);
      ac.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ambient, resultKey, c.tabId, JSON.stringify(st.processes), JSON.stringify((tab?.kind as { collections?: Record<string, unknown> } | undefined)?.collections?.dfm ?? null)]);

  const open = (args: Args = {}, extra: Partial<NonNullable<DfmState["request"]>> = {}) => {
    requestDfmRun({ ...args, ...extra });
    dock.open(DFM_PANEL);
  };
  const noParts = () => (bodies.length ? null : offline ? null : "No parts to check yet: extrude a sketch first.");
  const processWhy = (id: string) => (offline && !PRINT.has(id) ? `${NEEDS_SERVER}: only the print checks (build volume, overhangs) run in the browser.` : noParts());
  const fixWhy = () => (offline ? NEEDS_SERVER : c.readOnly ? "View only: you can't change this document." : noParts() ?? (counts && !total ? "No open issues to fix." : null));
  const label = "Check manufacturability";
  const description = counts ? `${countsText(counts)}${st.stale ? " (some checks wait for the model to settle)" : ""}. Runs the design-for-manufacturing checks for each part's process.` : "Runs the design-for-manufacturing checks (draft, walls, corners, holes, tool reach, overhangs, build volume, bends) for each part's process.";

  useDockPanel(
    {
      id: DFM_PANEL, label: "Manufacturability", icon: Factory, group: "tab", order: 42,
      badge: () => (counts ? counts.errors + counts.warnings || null : null),
      badgeLabel: (n) => `${n} manufacturability ${n === 1 ? "issue" : "issues"}`,
      description: "Design for manufacturing: checks each part against its process (moulding, CNC, 3D printing, sheet metal), with the guideline and its source, fixes you preview, and waivers.",
      render: () => <Suspense fallback={<p className="ps-analysis-wait"><Spinner size={12} label="Loading manufacturability" /></p>}><DfmPanel {...c} /></Suspense>,
    },
    [resultKey, c.offline, c.readOnly, c.units, c.theme, c.tabId, total, JSON.stringify((tab?.kind as { collections?: Record<string, unknown> } | undefined)?.collections ?? null), [...c.selection].join("\n"), c.overlay],
  );

  const processCommands = DFM_PROCESSES.map((p) => ({
    id: `dfm.process.${p.id}`, label: tr("cmd.checkFor", { process: phrase(p.label) }), group: "panel" as const, icon: Factory,
    keywords: ["dfm", "manufacturability", p.short.toLowerCase(), p.id.replace("_", " ")],
    description: tr("cmd.checkEvery", { process: phrase(p.label) }),
    enabled: () => !processWhy(p.id), disabledReason: () => processWhy(p.id),
    params: partsArg,
    run: (a: unknown) => {
      setDfmState({ processes: [p.id] });
      open({ ...asArgs(a), processes: [p.id] });
    },
  }));
  useCommands(
    "tab",
    [
      {
        id: "panel.dfm", label, group: "panel", icon: Factory, shortcut: "Shift+D",
        keywords: ["dfm", "manufacturability", "design for manufacturing", "mould", "molding", "draft", "cnc", "3d print", "overhang", "sheet metal", "wall thickness"],
        description: "Open the Manufacturability panel and check every part (or the given ones) against its process",
        params: partsArg,
        run: (a) => open(asArgs(a)),
      },
      ...processCommands,
      {
        id: "dfm.compare", label: "Compare processes", group: "panel", icon: Scale,
        keywords: ["dfm", "which process", "manufacturability", "matrix"],
        description: "Which process suits each part: checks the parts against every process side by side",
        enabled: () => !noParts() && !offline, disabledReason: () => (offline ? NEEDS_SERVER : noParts()),
        params: partsArg,
        run: (a) => {
          const procs = DFM_PROCESSES.map((p) => p.id);
          setDfmState({ processes: procs });
          open({ ...asArgs(a), processes: procs });
        },
      },
      {
        id: "dfm.fixAll", label: "Fix manufacturability issues…", group: "panel", icon: Wrench,
        keywords: ["dfm", "fix all", "draft", "fillet", "thicken"],
        description: "Preview a fix for each issue that has one (edit a parameter, add a draft or fillet), choose them, and apply them as one undo step",
        enabled: () => !fixWhy(), disabledReason: fixWhy,
        run: () => open({}, { fix: true }),
      },
      {
        id: "dfm.exportCsv", label: "Export manufacturability report (CSV)", group: "export", icon: FileDown,
        keywords: ["dfm", "report", "csv", "spreadsheet"],
        description: "Download every issue with its measurement, limit, guideline and source as CSV",
        enabled: () => !noParts(), disabledReason: noParts,
        run: () => open({}, { export: "csv" }),
      },
      {
        id: "dfm.exportPdf", label: "Export manufacturability report (PDF)", group: "export", icon: FileDown,
        keywords: ["dfm", "report", "pdf", "screenshots"],
        description: "A PDF with a picture of each issue on the model, saved to the document's attachments and downloaded",
        enabled: () => !noParts(), disabledReason: noParts,
        run: () => open({}, { export: "pdf" }),
      },
    ],
    [offline, resultKey, c.readOnly, total, counts == null],
  );

  // The split button: click checks with the picked processes (each part's own by default); the caret picks them.
  const picks = st.processes;
  const menu: MenuItem[] = [
    { kind: "label", label: "Processes" },
    {
      kind: "radio", id: "dfm-own", label: "Each part's own process", group: "dfm-proc", value: "own", checked: !picks.length,
      onSelect: () => {
        setDfmState({ processes: [] });
        open({ processes: undefined });
      },
    },
    ...DFM_PROCESSES.map((p): MenuItem => ({
      kind: "checkbox", id: `dfm-${p.id}`, label: p.label, checked: picks.includes(p.id), multi: true,
      ...why(processWhy(p.id)),
      onCheckedChange: (on) => {
        const next = on ? [...picks.filter((x) => x !== p.id), p.id] : picks.filter((x) => x !== p.id);
        setDfmState({ processes: next });
        open({ processes: next.length ? next : undefined });
      },
    })),
    { kind: "separator" },
    { id: "dfm-analysis", label: "Analysis", icon: Gauge, onSelect: () => dock.open("analysis") },
    { id: "dfm-pdf", label: "Export report (PDF)", icon: FileDown, ...why(noParts()), onSelect: () => open({}, { export: "pdf" }) },
  ];
  const run = () => open({ processes: picks.length ? picks : undefined });
  const item: ToolbarItem = {
    id: "dfm", label, icon: Factory, kind: "custom", priority: 2, shortcut: "Shift+D", description, items: menu, onClick: run,
    render: (compact) => (
      <span className="ps-dfm-split">
        <ToolbarSplitButton
          item={{ id: "dfm", label, icon: Factory, shortcut: "Shift+D", description, items: menu, menuLabel: "Manufacturability options", remember: false }}
          compact={compact}
          current={{ id: "dfm", label, icon: Factory, shortcut: "Shift+D", onSelect: run }}
          remember={() => undefined}
        />
        {counts && <DfmBadge counts={counts} stale={st.stale} className="ps-dfm-badge--tool" />}
        {st.running && !counts && <span className="ps-dfm-badge ps-dfm-badge--tool is-running" aria-hidden="true"><Spinner size={12} /></span>}
      </span>
    ),
  };

  return {
    toolbar: [item],
    partStatus: (id) => {
      if (!counts) return null;
      const p = st.parts[id] ?? { errors: 0, warnings: 0, waived: 0 };
      return { node: <DfmBadge counts={p} stale={st.stale} />, text: `manufacturability: ${countsText(p).toLowerCase()}` };
    },
  };
}
