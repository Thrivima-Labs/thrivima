/**
 * One assistant request as a transaction. Changes are staged on a working
 * copy of the document, each one rebuilt (a preview the server never saves)
 * and checked before it is kept; the user watches the preview while the
 * model works. When the request ends the staged changes are committed as one
 * batch op, so they are one undo step and one history entry; Stop, a failure
 * or a limit discards them and nothing reaches the document.
 *
 * The transaction is the ai-core EngineHost for the in-app assistant, and it
 * also gives the original convenience tools (ai/tools.ts) a StudioApi that
 * stages instead of applying, so they are verified and undone the same way.
 */
import {
  bboxOfPositions,
  judge,
  orderedFeatures as coreOrdered,
  type ApplyOutcome,
  type BodyView,
  type ChangeInfo,
  type EngineHost,
  type FeatureDef,
  type RegenView,
} from "@graphicad/ai-core";
import { feaSetupOf, feaTargetOf } from "@graphicad/ai-core/src/fea";
import type { FeaCardSummary } from "../../partstudio/analysis/feaStore";
import { publishAssistantFeaResult } from "./feaPreview";
import type { Document, Feature, Op, PartStudio } from "../../doc/types";
import { orderedFeatures } from "../../doc/types";
import { local } from "../../kernel/local";
import { catalog } from "../../partstudio/catalog";
import { densityOf, partsMap } from "../../partstudio/partProps";
import { NEEDS_SERVER, type RegenResult } from "../../partstudio/regen";
import type { RefNames } from "../../partstudio/references";
import type { Region, Sketch, SolveResult } from "../../partstudio/sketch/sketchModel";
import type { StudioSnapshot } from "../context";
import type { StudioApi } from "../tools";
import type { AgentHost } from "./host";

export interface StagedChange {
  op: Op;
  change: ChangeInfo;
}

export function regenView(r: RegenResult | null): RegenView | null {
  if (!r || r.offline) return null;
  const bodies: BodyView[] = r.bodies.map((b) => ({
    id: b.id,
    name: b.name,
    kind: b.kind,
    ...(b.color ? { color: [b.color[0], b.color[1], b.color[2]] as [number, number, number] } : {}),
    faces: b.faceInfo ?? [],
    edges: (b.edges ?? []).map((e) => ({ ref: e.ref, points: e.points, ...(e.free ? { free: true } : {}) })),
    bbox: bboxOfPositions(b.positions),
    volume: b.mass?.volume,
    area: b.mass?.area,
    com: b.mass?.com,
    ...(b.sheet ? { sheet: b.sheet } : {}), // R7-B
  }));
  return { bodies, features: r.features, planes: r.planes, ...(r.members ? { members: r.members } : {}), ...(r.threads?.length ? { threads: r.threads } : {}) /* R8-A */, ...(r.thread_models?.length ? { thread_models: r.thread_models } : {}) /* R8-B */ };
}

const kernelKind = (op: Op): string | null => {
  if (op.op === "add_feature" && op.feature.kind !== "sketch") return op.feature.kind;
  if (op.op === "batch") for (const o of op.ops) {
    const k = kernelKind(o);
    if (k) return k;
  }
  return null;
};

/** Whether an op changes what the host tab rebuilds (part properties, for one, do not). */
const rebuildsHost = (op: Op, hostTabId: string): boolean => {
  if (op.op === "batch") return op.ops.some((o) => rebuildsHost(o, hostTabId));
  if (op.op === "set_doc_variable") return true;
  if (op.op === "set_entry" || op.op === "rename_tab" || op.op === "move_tab") return false;
  const tab = (op as { tab?: unknown }).tab;
  return tab === undefined || tab === hostTabId;
};

/** Feature ids an op adds, edits or deletes. */
export function touchedFeatures(op: Op): string[] {
  switch (op.op) {
    case "add_feature": return [op.feature.id];
    case "delete_feature":
    case "set_param":
    case "rename_feature":
    case "set_suppressed":
    case "move_feature": return [op.feature];
    case "batch": return [...new Set(op.ops.flatMap(touchedFeatures))];
    default: return [];
  }
}

export class AgentTransaction implements EngineHost {
  private staged: StagedChange[] = [];
  private working: Document;
  private last: RegenResult | null;
  private readonly started: Document;
  /** The session's document the staged changes sit on: `started`, until someone else edits it. */
  private base: Document;
  private legacyPending: Op[] = [];
  private legacyOutcome: ApplyOutcome | null = null;
  private closed = false;
  private baselined = false;
  private signal?: AbortSignal;
  private destructive: () => boolean;
  private afterCommit: (() => void)[] = [];
  /** The tab that opened this transaction (the host viewport's own tab). */
  private readonly hostTabId: string;
  /** A Component of the document the Component tools work on instead of the host's tab. */
  private focus: string | null = null;

  constructor(private readonly host: AgentHost, opts: { signal?: AbortSignal; allowDestructive?: () => boolean } = {}) {
    const snap = host.snapshot();
    this.hostTabId = snap.tabId;
    this.started = host.doc?.() ?? docFromSnapshot(snap);
    this.base = this.started;
    this.working = this.started;
    this.last = snap.result;
    this.signal = opts.signal;
    this.destructive = opts.allowDestructive ?? (() => false);
  }

  // ---------------------------------------------------------------- EngineHost

  doc = (): Document => this.working;
  tabId = (): string => this.focus ?? this.hostTabId;
  /** The tab that started this transaction, even when modeling tools are focused on another Component. */
  originTabId = (): string => this.hostTabId;
  private isHostTab = (): boolean => this.tabId() === this.hostTabId;

  /** The Component in focus, or null when the tools work on the host's own tab. */
  get focused(): string | null {
    return this.focus;
  }

  private rebuildTarget(ops: Op[]): Promise<RegenResult> {
    const target = this.tabId();
    if (target !== this.hostTabId && this.host.regenTab) {
      return this.host.regenTab(target, null, ops, this.signal);
    }
    return this.host.regenPreview!(ops, this.signal);
  }

  /**
   * Point the Component tools at another Component of the document (null or the host's tab: back to the host's tab).
   * When focusing a Component other than the host tab, `rebuildTarget` uses `regenTab` so the host tab's preview
   * endpoint and viewport are left untouched. Its rebuild, with this request's changes, becomes the baseline new
   * changes are judged against, so a feature that was already broken is not blamed on the next one.
   */
  async focusOn(tab: string | null): Promise<void> {
    this.focus = tab && tab !== this.hostTabId ? tab : null;
    this.last = null;
    this.baselined = true;
    const target = this.tabId();
    if (this.working.tabs[target]?.kind.type !== "part_studio" || this.kernelReason() || !this.host.regenPreview) return;
    try {
      const r = await this.rebuildTarget(this.staged.map((s) => s.op));
      if (!r.offline) this.last = r;
    } catch (e) {
      if (this.signal?.aborted) throw e;
    }
  }
  catalog = (): readonly FeatureDef[] => {
    try {
      return catalog();
    } catch {
      return [];
    }
  };
  regen = (): RegenView | null => (this.kernelReason() ? null : regenView(this.last));
  solve = (s: Sketch): SolveResult => local.sketchSolve<SolveResult>(s);
  regions = (s: Sketch, construction: string[]): Region[] => local.sketchRegions<Region[]>(s, construction);
  evaluate = (expr: string, variables: Record<string, string>) => local.expr(expr, variables);
  orderKeyBetween = (a: string | null, b: string | null) => local.orderKeyBetween(a, b);
  newId = () => this.host.nextId();
  selection = () => this.host.snapshot().selection;
  readOnlyReason = (): string | null => this.host.readOnlyReason?.() ?? (this.host.readOnly ? "This document is view only." : null);
  kernelReason = (): string | null => this.host.kernelReason?.() ?? (this.last?.offline && !this.host.regenPreview ? this.last.message ?? NEEDS_SERVER : null);
  allowDestructive = () => this.destructive();
  /** Where generative-design studies run (null in local mode). */
  genServer = (): { docId: string; branch: string } | null => this.host.genServer?.() ?? null;
  density = (bodyId: string): number | undefined => densityOf(partsMap(this.ps())[bodyId]);
  /** R7-B: flat_pattern's DXF and SVG, written by the server from the document plus this request's changes. */
  exportFlat = async (format: "dxf" | "svg", part?: string): Promise<{ text: string }> => {
    if (!this.host.exportFlat) throw new Error(NEEDS_SERVER);
    return { text: await this.host.exportFlat(format, part, this.staged.map((s) => s.op), this.tabId()) };
  };

  async apply(op: Op, change: ChangeInfo): Promise<ApplyOutcome> {
    if (this.closed) return { ok: false, error: "This request has finished; start a new one." };
    const ro = this.readOnlyReason();
    if (ro) return { ok: false, error: ro };
    const kind = kernelKind(op);
    const noKernel = this.kernelReason();
    if (kind && noKernel) return { ok: false, error: `${kind} needs the geometry kernel. ${NEEDS_SERVER}: ${noKernel}` };
    let next: Document;
    try {
      next = local.docApply<Document, Op>(this.working, op).doc;
    } catch (e) {
      return { ok: false, error: `The change does not apply to the document: ${e instanceof Error ? e.message : String(e)}` };
    }
    const targetIsPartStudio = this.working.tabs[this.tabId()]?.kind.type === "part_studio";
    if (noKernel || !this.host.regenPreview || this.host.canVerify?.() === false || !targetIsPartStudio) {
      this.keep(op, change, next, this.last);
      return { ok: true, statuses: this.last?.features ?? {}, warnings: [], verified: false };
    }
    let result: RegenResult;
    try {
      // The canvas's rebuild may stop at the rollback bar or use another configuration: compare like with like.
      if (!this.baselined) {
        this.baselined = true;
        if (!this.staged.length) this.last = await this.rebuildTarget([]);
      }
      result = await this.rebuildTarget([...this.staged.map((s) => s.op), op]);
    } catch (e) {
      if (this.signal?.aborted) throw e;
      return { ok: false, error: `The rebuild could not run, so the change was not kept: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (this.closed) return { ok: false, error: "This request has finished." };
    if (result.offline) {
      // The kernel went away mid-request: keep the change unverified rather than lose the user's work.
      this.keep(op, change, next, this.last);
      return { ok: true, statuses: {}, warnings: [], verified: false };
    }
    const verdict = judge(this.last?.features ?? {}, result.features, next, this.tabId());
    if (verdict.failures.length) return { ok: false, error: "rebuild failed", failures: verdict.failures };
    this.keep(op, change, next, result);
    if (this.isHostTab()) this.host.showPreview?.(result);
    return { ok: true, statuses: result.features, warnings: verdict.warnings, verified: true };
  }

  private keep(op: Op, change: ChangeInfo, next: Document, result: RegenResult | null) {
    this.staged.push({ op, change });
    this.working = next;
    this.last = result;
  }

  // ---------------------------------------------------------------- edits by others

  /** Schedules a UI side-effect (such as generate_image) to run only after this transaction commits. */
  onCommit(fn: () => void): void {
    this.afterCommit.push(fn);
  }

  /**
   * Notices edits someone else made to the document while the request runs
   * (the user in another panel, a collaborator): the staged changes are
   * moved onto the new document, the baseline is rebuilt, and the model is
   * told what changed so it can re-read before relying on old ids. When the
   * staged changes no longer apply (their feature was deleted, say), the
   * request has to stop: `conflict` says why.
   */
  async syncExternal(): Promise<{ note?: string; conflict?: string }> {
    if (this.closed || !this.host.doc) return {};
    const now = this.host.doc();
    if (now === this.base) return {};
    const tab = this.tabId();
    const beforeKind = this.base.tabs[tab]?.kind ?? null;
    const afterKind = now.tabs[tab]?.kind ?? null;
    const changed = JSON.stringify(beforeKind) !== JSON.stringify(afterKind);
    const before = tabKind(this.base, tab);
    const after = tabKind(now, tab);
    const isPartStudio = (afterKind ?? beforeKind)?.type === "part_studio";
    const tabWord = isPartStudio ? "Component" : tabKindLabel((afterKind ?? beforeKind)?.type);
    const summary = describeTabEdits(beforeKind, afterKind, before, after).join("; ");
    let working = now;
    try {
      for (const s of this.staged) working = local.docApply<Document, Op>(working, s.op).doc;
    } catch (e) {
      return { conflict: `The document was changed by someone else while the assistant worked (${summary || `this ${tabWord} changed`}), and the assistant's changes no longer apply: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (!changed) {
      this.base = now;
      this.working = working;
      return {};
    }
    if (isPartStudio && this.host.regenPreview && !this.kernelReason()) {
      try {
        const r = await this.rebuildTarget(this.staged.map((s) => s.op));
        // The assistant's own features must still build on what the other person left.
        const mine = new Set(this.staged.flatMap((s) => touchedFeatures(s.op)));
        const broken = Object.entries(r.features).filter(([id, st]) => mine.has(id) && st.status === "error");
        if (broken.length) {
          const ps = tabKind(working, tab);
          return { conflict: `The document was changed by someone else while the assistant worked (${summary || "this Component changed"}), and the assistant's changes no longer build: ${broken.map(([id, st]) => `${ps?.features[id]?.name ?? id}: ${st.message ?? "error"}`).join("; ")}` };
        }
        this.last = r;
        if (this.isHostTab()) this.host.showPreview?.(this.staged.length ? r : null);
      } catch (e) {
        if (this.signal?.aborted) throw e;
      }
    }
    this.base = now;
    this.working = working;
    return {
      note: isPartStudio
        ? `Someone else changed this Component while you worked: ${summary || "it changed"}. Your changes so far still apply on top. Re-read (list_features, find_faces) before using ids or refs from earlier results, and do not undo their edits.`
        : `Someone else changed this ${tabWord} while you worked: ${summary || "it changed"}. Your changes so far still apply on top. Re-read the current state before relying on ids from earlier results, and do not undo their edits.`,
    };
  }

  // ---------------------------------------------------------------- request end

  get changes(): readonly StagedChange[] {
    return this.staged;
  }

  /** The document as committed by this request, for "is the change still the newest" checks. */
  get result(): Document {
    return this.working;
  }

  /** Another Component's rebuild with this request's changes on top, for the document tools (assemblies, BOMs). */
  /** R7-F: analysis and PMI on the document as this request has changed it (staged ops ride along as a preview). */
  analyze = (req: Record<string, unknown>): Promise<Record<string, unknown>> =>
    this.host.analyze ? this.host.analyze({ ...req, preview: this.staged.map((s) => s.op) }) : Promise.reject(new Error(NEEDS_SERVER));
  pmiRequest = (req: Record<string, unknown>): Promise<Record<string, unknown>> =>
    this.host.pmiRequest ? this.host.pmiRequest({ ...req, preview: this.staged.map((s) => s.op) }) : Promise.reject(new Error(NEEDS_SERVER));
  /** Latest FEA visual preview card produced during this request (for AgentPanel inline display). */
  latestFeaCard: FeaCardSummary | null = null;

  /** The FEA tools send their set-up explicitly (from this request's working document); the preview keeps the geometry in step. */
  feaRequest = async (req: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (!this.host.feaRequest) throw new Error(NEEDS_SERVER);
    const isRun = req.action === "run";
    const wantMesh = isRun && req.mesh !== false;
    const out = await this.host.feaRequest({
      ...req,
      ...(wantMesh ? { mesh: true } : {}),
      ...(isRun ? { source: "assistant" } : {}),
      preview: this.staged.map((s) => s.op),
    });
    if (isRun && out && typeof out === "object") {
      try {
        const tabId = typeof req.tab === "string" && req.tab ? req.tab : this.tabId();
        const tab = this.working.tabs[tabId];
        const setup = feaSetupOf(tab);
        const target = feaTargetOf(tab);
        const bodies = this.last?.bodies ?? [];
        const card = publishAssistantFeaResult({
          docId: this.working.id,
          tabId,
          out,
          setup,
          target,
          bodies,
        });
        if (card) this.latestFeaCard = card;
      } catch {
        /* never fail the tool call because of preview rendering */
      }
      // Strip the large base64 mesh field before returning to the LLM (0 extra tokens).
      if ("field" in out) {
        const { field: _field, ...compact } = out;
        return compact;
      }
    }
    return out;
  };
  /** R7-I: manufacturability on the staged document; a fix preview's own ops go on top. */
  dfm = (req: Record<string, unknown>): Promise<Record<string, unknown>> =>
    this.host.dfm ? this.host.dfm({ ...req, preview: [...this.staged.map((s) => s.op), ...((req.preview as Op[] | undefined) ?? [])] }) : Promise.reject(new Error(NEEDS_SERVER));

  /** A drawing sheet's hidden lines at the branch head; the drawing itself (staged edits included) travels in the request. */
  drawingViews = (drawing: unknown, sheet: string | null, sources: unknown[]): Promise<Record<string, unknown>> =>
    this.host.drawingViews ? this.host.drawingViews(drawing, sheet, sources) : Promise.reject(new Error(NEEDS_SERVER));

  /** A Component's whole rebuild (meshes and flat patterns included) with this request's changes on top: the manufacturing tools. */
  async regenFull(tab: string, configuration: string | null): Promise<RegenResult | null> {
    if (this.kernelReason() || !this.host.regenTab) return null;
    const r = await this.host.regenTab(tab, configuration, this.staged.map((s) => s.op), this.signal);
    return r.offline ? null : r;
  }

  async regenTab(tab: string, configuration: string | null): Promise<RegenView | null> {
    if (this.kernelReason() || !this.host.regenTab) return null;
    return regenView(await this.host.regenTab(tab, configuration, this.staged.map((s) => s.op), this.signal));
  }

  // ---------------------------------------------------------------- ConfigHost (R7-C design tables)

  /** The configuration the Component shows (null: Default). */
  configuration = (): string | null => this.host.configuration?.() ?? null;

  /** A rebuild in `configuration` with this request's changes and `pending` on top; never saved. */
  regenConfig = async (configuration: string | null, pending?: Op | null): Promise<RegenView | null> => {
    if (this.kernelReason() || !this.host.regenTab) return null;
    const ops = [...this.staged.map((s) => s.op), ...(pending ? [pending] : [])];
    return regenView(await this.host.regenTab(this.tabId(), configuration, ops, this.signal));
  };

  /** Shows `configuration` in the Component; read tools then follow it. */
  setConfiguration = (configuration: string | null): void => this.host.setConfiguration?.(configuration);

  /**
   * Append a `rename_tab` directly onto the staged transaction (no rebuild needed).
   * Used for automatic naming of default-named Components ("Component 1" → "Bearing Housing")
   * inside the same single undo step, keeping `docFingerprint` and Undo intact.
   */
  stageRenameTab(tab: string, name: string): boolean {
    if (this.closed || this.readOnlyReason()) return false;
    const op: Op = { op: "rename_tab", tab, name };
    try {
      this.working = local.docApply<Document, Op>(this.working, op).doc;
    } catch {
      return false;
    }
    this.staged.push({ op, change: { kind: "other", label: `Renamed component to ${name}` } });
    return true;
  }

  /**
   * One batch op for the whole request, applied through the session and
   * named `label` in history. False when the session refused it.
   */
  commit(label?: string): boolean {
    if (this.closed) return false;
    this.closed = true;
    const flush = (waitRebuild: boolean) => {
      const hooks = this.afterCommit.splice(0);
      if (!hooks.length) return;
      setTimeout(() => {
        const run = () => hooks.forEach((f) => f());
        if (waitRebuild) void this.host.waitIdle().then(run, run);
        else run();
      }, 120);
    };
    if (!this.staged.length) {
      this.host.showPreview?.(null);
      flush(false);
      return true;
    }
    const op: Op = this.staged.length === 1 ? this.staged[0].op : { op: "batch", ops: this.staged.map((s) => s.op) };
    const ok = this.host.apply(op, label);
    // A change that rebuilds the host tab keeps its preview on screen until the studio's own rebuild replaces it (no flash of the old model).
    const needsRebuild = ok && this.staged.some((s) => rebuildsHost(s.op, this.hostTabId));
    if (!ok || !needsRebuild) this.host.showPreview?.(null);
    else this.host.settlePreview?.();
    if (ok) flush(needsRebuild);
    else this.afterCommit.length = 0;
    return ok;
  }

  rollback(): void {
    if (this.closed) return;
    this.closed = true;
    this.afterCommit.length = 0;
    this.staged = [];
    this.working = this.started;
    this.host.showPreview?.(null);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  // ---------------------------------------------------------------- legacy tools

  /**
   * A StudioApi for the original convenience tools: `apply` checks the op
   * and holds it, `waitIdle` stages what was held (rebuild and verify), and
   * `snapshot` shows the working document, so a tool's next step sees its
   * own changes.
   */
  legacyApi(): StudioApi {
    const tx = this;
    return {
      apply(op) {
        try {
          local.docApply<Document, Op>(tx.working, op);
        } catch {
          return false;
        }
        if (tx.readOnlyReason()) return false;
        tx.legacyPending.push(op);
        return true;
      },
      waitIdle: () => tx.flushLegacy(),
      snapshot: () => tx.snapshot(),
      nextId: () => tx.host.nextId(),
      nextName: (label) => nextName(label, orderedFeatures(tx.ps())),
      orderAfter: () => tx.orderKeys(1)[0],
      orderKeys: (n) => tx.orderKeys(n),
      get readOnly() {
        return !!tx.readOnlyReason();
      },
    };
  }

  /** Stage what a legacy tool applied. Returns its outcome for the tool wrapper to report. */
  async flushLegacy(label?: string): Promise<void> {
    if (!this.legacyPending.length) return;
    const ops = this.legacyPending;
    this.legacyPending = [];
    const op: Op = ops.length === 1 ? ops[0] : { op: "batch", ops };
    const added = ops.flatMap((o) => (o.op === "add_feature" ? [o.feature] : o.op === "batch" ? o.ops.flatMap((x) => (x.op === "add_feature" ? [x.feature] : [])) : []));
    const change: ChangeInfo = {
      kind: added.length ? "add" : ops.some((o) => o.op === "delete_feature") ? "delete" : "edit",
      features: touchedFeatures(op),
      label: label ?? (added.length ? `Added ${added.map((f) => f.name).join(", ")}` : "Changed the model"),
    };
    this.legacyOutcome = await this.apply(op, change);
  }

  /** The outcome of the last legacy flush, once; null when the tool staged nothing. */
  takeLegacyOutcome(): ApplyOutcome | null {
    const out = this.legacyOutcome;
    this.legacyOutcome = null;
    return out;
  }

  get hasLegacyPending(): boolean {
    return this.legacyPending.length > 0;
  }

  snapshot(): StudioSnapshot {
    const snap = this.host.snapshot();
    const ps = this.ps();
    const features = orderedFeatures(ps);
    const index = new Map(features.map((f, i) => [f.id, i] as const));
    const names: RefNames = {
      feature: (id) => ps.features[id]?.name,
      order: (id) => index.get(id) ?? -1,
      region: snap.names.region,
      body: snap.names.body,
    };
    if (this.focus) {
      // The host's snapshot is of its own tab (an assembly): the Component in focus has no selection there.
      return { ...snap, tabId: this.focus, tabName: this.working.tabs[this.focus]?.name ?? this.focus, selection: [], features, ps, result: this.last, names };
    }
    return { ...snap, features, ps, result: this.last ?? snap.result, names };
  }

  private orderKeys(n: number): string[] {
    const out: string[] = [];
    let prev = coreOrdered(this.ps()).at(-1)?.order ?? null;
    for (let i = 0; i < n; i++) {
      const k = local.orderKeyBetween(prev, null);
      out.push(k);
      prev = k;
    }
    return out;
  }

  private ps(): PartStudio {
    const tab = this.working.tabs[this.tabId()];
    if (tab?.kind.type !== "part_studio") return this.host.snapshot().ps;
    const { type: _type, ...ps } = tab.kind;
    void _type;
    return ps;
  }
}

function nextName(label: string, features: readonly Feature[]): string {
  const re = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} (\\d+)$`);
  let n = 0;
  for (const f of features) {
    const m = re.exec(f.name);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `${label} ${n + 1}`;
}

function tabKind(d: Document, tab: string): PartStudio | null {
  const t = d.tabs[tab];
  if (t?.kind.type !== "part_studio") return null;
  const { type: _type, ...ps } = t.kind;
  void _type;
  return ps;
}

function tabKindLabel(type: string | undefined): string {
  switch (type) {
    case "assembly": return "assembly";
    case "drawing": return "drawing";
    case "cam": return "Manufacture tab";
    case "bom": return "BOM";
    case "scad": return "OpenSCAD tab";
    case "sim": return "Simulation tab";
    case "canvas": return "Canvas";
    default: return "tab";
  }
}

function describeTabEdits(
  beforeKind: Document["tabs"][string]["kind"] | null,
  afterKind: Document["tabs"][string]["kind"] | null,
  beforePs: PartStudio | null,
  afterPs: PartStudio | null,
): string[] {
  if (beforePs && afterPs) return describeEdits(beforePs, afterPs);
  const aColls = (beforeKind as { collections?: Record<string, Record<string, { name?: string }>> } | null)?.collections;
  const bColls = (afterKind as { collections?: Record<string, Record<string, { name?: string }>> } | null)?.collections;
  if (!aColls && !bColls) return [];
  const out: string[] = [];
  for (const coll of new Set([...Object.keys(aColls ?? {}), ...Object.keys(bColls ?? {})])) {
    const a = aColls?.[coll] ?? {};
    const b = bColls?.[coll] ?? {};
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[id]) === JSON.stringify(b[id])) continue;
      const name = String(b[id]?.name ?? a[id]?.name ?? id);
      if (!a[id]) out.push(`added ${name}`);
      else if (!b[id]) out.push(`deleted ${name}`);
      else out.push(`changed ${name}`);
      if (out.length >= 12) return out;
    }
  }
  return out;
}

/** What changed between two versions of a Component, by feature name: "added Fillet 2", "deleted Plate", "changed Extrude 1", "set width". */
export function describeEdits(a: PartStudio | null, b: PartStudio | null): string[] {
  if (!a || !b) return [];
  const out: string[] = [];
  for (const f of orderedFeatures(b)) {
    const old = a.features[f.id];
    if (!old) out.push(`added ${f.name}`);
    else if (JSON.stringify(old) !== JSON.stringify(f)) out.push(old.name !== f.name ? `renamed ${old.name} to ${f.name}` : `changed ${f.name}`);
  }
  for (const f of orderedFeatures(a)) if (!b.features[f.id]) out.push(`deleted ${f.name}`);
  const va = a.variables ?? {}, vb = b.variables ?? {};
  for (const k of new Set([...Object.keys(va), ...Object.keys(vb)])) {
    if (va[k] !== vb[k]) out.push(vb[k] == null ? `removed variable ${k}` : `set ${k} = ${vb[k]}`);
  }
  return out.slice(0, 12);
}

/** A host without `doc()` (older wiring, tests): a one-tab document from the snapshot. */
function docFromSnapshot(s: StudioSnapshot): Document {
  return {
    id: "doc",
    name: "Document",
    units: (s.units as Document["units"]) ?? "mm",
    tabs: { [s.tabId]: { id: s.tabId, name: s.tabName, order: "V", kind: { type: "part_studio", ...s.ps } } },
  };
}
