/**
 * Persistent FEA study history store, comparison helpers and setup restoration.
 *
 * Syncs with the Thrivima server's `/documents/:id/branches/:b/fea-history`
 * endpoints when available, with a graceful localStorage fallback so past
 * studies remain accessible even offline or before a server upgrade. Also
 * keeps recent decoded 3D fields in memory (LRU) and compact PNG preview
 * thumbnails so revisiting a past run shows its heatmap immediately.
 */
import { FEA_COLLECTION, type FeaEntry } from "@graphicad/ai-core/src/fea";
import type { FeaFieldData } from "@graphicad/ai-core/src/feaField";
import { feaWords, trustOf } from "@graphicad/ai-core/src/verdict";
import { api } from "../../api/http";
import type { Op } from "../../doc/types";

export type FeaRunSource = "panel" | "assistant" | "mcp" | "api";

export interface FeaHistorySummary {
  id: string;
  document_id: string;
  branch_id: string;
  tab_id: string;
  seq: number;
  user_id?: string | null;
  user_name?: string | null;
  label?: string | null;
  source: FeaRunSource | string;
  field_hash?: string | null;
  part_id?: string | null;
  part_name?: string | null;
  material_key?: string | null;
  material_name?: string | null;
  print_up?: string | null;
  infill?: number | null;
  target_sf: number;
  min_sf: number;
  max_vm_mpa: number;
  max_defl_mm: number;
  governed_by: string;
  verdict: string;
  critical_height_mm?: number | null;
  weak_spot_mm?: [number, number, number] | null;
  fixture_count: number;
  load_count: number;
  created_at: number;
}

export interface FeaHistoryDetail extends FeaHistorySummary {
  setup: Record<string, FeaEntry>;
  result: Record<string, unknown>;
}

export interface FeaServerRef {
  docId: string;
  branch: string;
}

export interface FeaRunComparison {
  sfDelta: number;
  sfPct: number | null;
  vmDelta: number;
  vmPct: number | null;
  deflDelta: number;
  deflPct: number | null;
  changes: string[];
}

const LOCAL_PREFIX = "thrivima.feaHistory.v1.";
const THUMB_PREFIX = "thrivima.feaThumbs.v1.";
const MAX_LOCAL_RUNS = 30;
const MAX_MEMORY_FIELDS = 8;
const MAX_LOCAL_THUMBS = 12;

const historyByTab = new Map<string, FeaHistorySummary[]>();
const detailsById = new Map<string, FeaHistoryDetail>();
const fieldsById = new Map<string, FeaFieldData>();
const thumbsById = new Map<string, string>();
const subs = new Set<() => void>();

export const feaHistoryKey = (docId: string, tabId: string) => `${docId}:${tabId}`;

function notify() {
  for (const fn of subs) fn();
}

export function resetFeaHistoryForTests(): void {
  historyByTab.clear();
  detailsById.clear();
  fieldsById.clear();
  thumbsById.clear();
  if (typeof localStorage !== "undefined") localStorage.clear();
}

export function subscribeFeaHistory(fn: () => void): () => void {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    const rec = v as Record<string, unknown>;
    return `{${Object.keys(rec).sort().map((k) => `${JSON.stringify(k)}:${stableJson(rec[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

function readLocalDetails(docId: string, tabId: string): FeaHistoryDetail[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(LOCAL_PREFIX + feaHistoryKey(docId, tabId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as FeaHistoryDetail[]) : [];
  } catch {
    return [];
  }
}

function writeLocalDetails(docId: string, tabId: string, runs: FeaHistoryDetail[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      LOCAL_PREFIX + feaHistoryKey(docId, tabId),
      JSON.stringify(runs.slice(0, MAX_LOCAL_RUNS)),
    );
  } catch {
    // Ignore storage quota errors cleanly
  }
}

function readLocalThumbs(docId: string, tabId: string): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(THUMB_PREFIX + feaHistoryKey(docId, tabId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeLocalThumb(docId: string, tabId: string, runId: string, dataUrl: string): void {
  thumbsById.set(runId, dataUrl);
  if (typeof localStorage === "undefined") return;
  try {
    const map = readLocalThumbs(docId, tabId);
    map[runId] = dataUrl;
    const keys = Object.keys(map);
    if (keys.length > MAX_LOCAL_THUMBS) {
      for (const old of keys.slice(0, keys.length - MAX_LOCAL_THUMBS)) delete map[old];
    }
    localStorage.setItem(THUMB_PREFIX + feaHistoryKey(docId, tabId), JSON.stringify(map));
  } catch {
    // Ignore quota errors
  }
}

export function getFeaHistoryThumb(docId: string, tabId: string, runId: string): string | null {
  const mem = thumbsById.get(runId);
  if (mem) return mem;
  const map = readLocalThumbs(docId, tabId);
  if (map[runId]) {
    thumbsById.set(runId, map[runId]);
    return map[runId];
  }
  return null;
}

export function cacheFeaHistoryField(runId: string, field: FeaFieldData | null | undefined): void {
  if (!field) return;
  fieldsById.delete(runId);
  fieldsById.set(runId, field);
  if (fieldsById.size > MAX_MEMORY_FIELDS) {
    const oldest = fieldsById.keys().next().value;
    if (oldest) fieldsById.delete(oldest);
  }
}

export function getFeaHistoryField(runId: string): FeaFieldData | null {
  return fieldsById.get(runId) ?? null;
}

export function getFeaHistoryList(docId: string, tabId: string): FeaHistorySummary[] {
  const k = feaHistoryKey(docId, tabId);
  const mem = historyByTab.get(k);
  if (mem) return mem;
  const local = readLocalDetails(docId, tabId);
  if (local.length) {
    for (const d of local) detailsById.set(d.id, d);
    const summaries = local.map(stripDetail);
    historyByTab.set(k, summaries);
    return summaries;
  }
  return EMPTY_LIST;
}

const EMPTY_LIST: FeaHistorySummary[] = [];

function stripDetail(d: FeaHistoryDetail): FeaHistorySummary {
  const { setup: _s, result: _r, ...summary } = d;
  return summary;
}

function stripLargeResultFields(out: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...out };
  delete copy.field;
  delete copy.mesh;
  return copy;
}

/** Build a FeaHistoryDetail from a live solve response + setup snapshot. */
export function buildFeaHistoryDetail(opts: {
  docId: string;
  branch?: string;
  tabId: string;
  out: Record<string, unknown>;
  setup: Record<string, FeaEntry>;
  target: number;
  source: FeaRunSource;
  partName?: string;
  label?: string;
}): FeaHistoryDetail | null {
  const { docId, branch = "main", tabId, out, setup, target, source, partName, label } = opts;
  const sf = (out.min_safety_factor ?? {}) as Record<string, unknown>;
  const minSf = Number(sf.value);
  if (!Number.isFinite(minSf)) return null;
  const vm = (out.max_von_mises ?? {}) as Record<string, unknown>;
  const df = (out.max_deflection ?? {}) as Record<string, unknown>;
  const band = (out.critical_layer_band ?? {}) as Record<string, unknown>;
  const mat = (out.material ?? {}) as Record<string, unknown>;
  const printSet = (out.print_settings ?? (setup.study?.print as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
  const part = (out.part ?? {}) as Record<string, unknown>;

  const atArr = (band.at_mm ?? sf.at_mm) as unknown;
  const weakSpot: [number, number, number] | null =
    Array.isArray(atArr) && atArr.length === 3
      ? [Number(atArr[0]), Number(atArr[1]), Number(atArr[2])]
      : null;

  let fixtureCount = 0;
  let loadCount = 0;
  for (const e of Object.values(setup)) {
    if (e.kind === "fixture") fixtureCount++;
    else if (e.kind === "load") loadCount++;
  }

  const serverId = typeof out.history_id === "string" && out.history_id ? out.history_id : null;
  const id = serverId ?? `fea_local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const fieldHash = typeof out.field_hash === "string" ? out.field_hash : typeof out.result_id === "string" ? out.result_id : null;

  return {
    id,
    document_id: docId,
    branch_id: branch,
    tab_id: tabId,
    seq: Number(out.seq ?? 0),
    label: label ?? null,
    source,
    field_hash: fieldHash,
    part_id: typeof part.id === "string" ? part.id : typeof setup.study?.part === "string" ? String(setup.study.part) : null,
    part_name: partName ?? (typeof part.name === "string" ? part.name : null),
    material_key: typeof mat.key === "string" ? mat.key : typeof setup.study?.material === "string" ? String(setup.study.material) : null,
    material_name: typeof mat.name === "string" ? mat.name : null,
    print_up: typeof printSet.up === "string" ? printSet.up : null,
    infill: printSet.infill != null && Number.isFinite(Number(printSet.infill)) ? Number(printSet.infill) : null,
    target_sf: Number(out.target_safety_factor ?? target),
    min_sf: minSf,
    max_vm_mpa: Number(vm.mpa ?? 0),
    max_defl_mm: Number(df.mm ?? 0),
    governed_by: String(sf.governed_by ?? ""),
    verdict: String(out.verdict ?? feaWords({ sf: minSf, target, trust: trustOf(out) }).label),
    critical_height_mm: band.height_mm != null && Number.isFinite(Number(band.height_mm)) ? Number(band.height_mm) : null,
    weak_spot_mm: weakSpot,
    fixture_count: fixtureCount,
    load_count: loadCount,
    created_at: Date.now(),
    setup: JSON.parse(JSON.stringify(setup)) as Record<string, FeaEntry>,
    result: stripLargeResultFields(out),
  };
}

/** Record a newly solved FEA run in the client store, local cache, 3D field LRU and thumbnail cache. */
export function recordLocalFeaRun(opts: {
  docId: string;
  branch?: string;
  tabId: string;
  out: Record<string, unknown>;
  setup: Record<string, FeaEntry>;
  target: number;
  source: FeaRunSource;
  field?: FeaFieldData | null;
  partName?: string;
  thumbnailDataUrl?: string | null;
}): FeaHistoryDetail | null {
  const detail = buildFeaHistoryDetail(opts);
  if (!detail) return null;
  const k = feaHistoryKey(opts.docId, opts.tabId);
  const existingLocal = readLocalDetails(opts.docId, opts.tabId);
  const memTopId = historyByTab.get(k)?.[0]?.id;
  const top = existingLocal[0] ?? (memTopId ? detailsById.get(memTopId) : undefined);

  // Deduplicate identical consecutive local runs (e.g. hydration re-solve)
  const sameAsTop =
    top != null &&
    (top.id === detail.id ||
      (top.field_hash != null &&
        top.field_hash === detail.field_hash &&
        stableJson(top.setup) === stableJson(detail.setup)));

  const finalId = sameAsTop ? top.id : detail.id;
  const saved: FeaHistoryDetail = sameAsTop ? { ...detail, id: finalId, label: top.label ?? detail.label } : detail;

  detailsById.set(finalId, saved);
  if (opts.field) cacheFeaHistoryField(finalId, opts.field);
  if (opts.thumbnailDataUrl) writeLocalThumb(opts.docId, opts.tabId, finalId, opts.thumbnailDataUrl);

  const nextLocal = [saved, ...existingLocal.filter((r) => r.id !== finalId)].slice(0, MAX_LOCAL_RUNS);
  writeLocalDetails(opts.docId, opts.tabId, nextLocal);

  const prevList = historyByTab.get(k) ?? nextLocal.map(stripDetail);
  const nextList = [stripDetail(saved), ...prevList.filter((r) => r.id !== finalId)];
  historyByTab.set(k, nextList);
  notify();
  return saved;
}

/** Fetch the authoritative FEA run history from the server (gracefully falling back to local cache). */
export async function fetchFeaHistory(
  server: FeaServerRef | undefined,
  docId: string,
  tabId: string,
): Promise<FeaHistorySummary[]> {
  const k = feaHistoryKey(docId, tabId);
  const localDetails = readLocalDetails(docId, tabId);
  for (const d of localDetails) detailsById.set(d.id, d);

  if (!server) {
    const list = localDetails.map(stripDetail);
    historyByTab.set(k, list);
    notify();
    return list;
  }
  try {
    const r = await api<{ ok: boolean; runs: FeaHistorySummary[] }>(
      "GET",
      `/documents/${server.docId}/branches/${encodeURIComponent(server.branch)}/fea-history?tab=${encodeURIComponent(tabId)}&limit=50`,
    );
    const serverRuns = Array.isArray(r.runs) ? r.runs : [];
    // Keep any purely local unsynced runs (from local-only fallback) only if server returned none
    const byId = new Set(serverRuns.map((x) => x.id));
    const localOnly = localDetails.filter((d) => d.id.startsWith("fea_local_") && !byId.has(d.id)).map(stripDetail);
    const merged = [...serverRuns, ...localOnly].sort((a, b) => b.created_at - a.created_at);
    historyByTab.set(k, merged);
    notify();
    return merged;
  } catch {
    const list = localDetails.map(stripDetail);
    historyByTab.set(k, list);
    notify();
    return list;
  }
}

/** Load the full stored setup & result JSON of one historical study. */
export async function fetchFeaHistoryDetail(
  server: FeaServerRef | undefined,
  docId: string,
  tabId: string,
  runId: string,
): Promise<FeaHistoryDetail | null> {
  const cached = detailsById.get(runId);
  if (cached) return cached;
  const local = readLocalDetails(docId, tabId).find((r) => r.id === runId);
  if (local) {
    detailsById.set(runId, local);
    return local;
  }
  if (!server || runId.startsWith("fea_local_")) return null;
  const r = await api<{ ok: boolean; run: FeaHistoryDetail }>(
    "GET",
    `/documents/${server.docId}/branches/${encodeURIComponent(server.branch)}/fea-history/${encodeURIComponent(runId)}`,
  );
  if (r?.run) {
    detailsById.set(runId, r.run);
    return r.run;
  }
  return null;
}

/** Update a historical study's custom label (blank clears it). */
export async function renameFeaHistoryRun(
  server: FeaServerRef | undefined,
  docId: string,
  tabId: string,
  runId: string,
  label: string,
): Promise<void> {
  const trimmed = label.trim() || null;
  if (server && !runId.startsWith("fea_local_")) {
    await api<{ ok: boolean; run: FeaHistorySummary }>(
      "PATCH",
      `/documents/${server.docId}/branches/${encodeURIComponent(server.branch)}/fea-history/${encodeURIComponent(runId)}`,
      { label: trimmed },
    );
  }
  const k = feaHistoryKey(docId, tabId);
  const list = historyByTab.get(k);
  if (list) {
    historyByTab.set(k, list.map((r) => (r.id === runId ? { ...r, label: trimmed } : r)));
  }
  const det = detailsById.get(runId);
  if (det) detailsById.set(runId, { ...det, label: trimmed });
  const local = readLocalDetails(docId, tabId);
  if (local.some((r) => r.id === runId)) {
    writeLocalDetails(docId, tabId, local.map((r) => (r.id === runId ? { ...r, label: trimmed } : r)));
  }
  notify();
}

/** Delete a historical study run. */
export async function deleteFeaHistoryRun(
  server: FeaServerRef | undefined,
  docId: string,
  tabId: string,
  runId: string,
): Promise<void> {
  if (server && !runId.startsWith("fea_local_")) {
    await api<{ ok: boolean }>(
      "DELETE",
      `/documents/${server.docId}/branches/${encodeURIComponent(server.branch)}/fea-history/${encodeURIComponent(runId)}`,
    );
  }
  const k = feaHistoryKey(docId, tabId);
  const list = historyByTab.get(k);
  if (list) historyByTab.set(k, list.filter((r) => r.id !== runId));
  detailsById.delete(runId);
  fieldsById.delete(runId);
  thumbsById.delete(runId);
  const local = readLocalDetails(docId, tabId);
  if (local.some((r) => r.id === runId)) {
    writeLocalDetails(docId, tabId, local.filter((r) => r.id !== runId));
  }
  notify();
}

/** Human-friendly relative timestamp for study history rows. */
export function formatRelativeTime(timestampMs: number, nowMs = Date.now()): string {
  const diff = Math.max(0, nowMs - timestampMs);
  if (diff < 45_000) return "Just now";
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(diff / 3_600_000);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(diff / 86_400_000);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d ago`;
  const d = new Date(timestampMs);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const pct = (cur: number, prev: number) =>
  Math.abs(prev) > 1e-9 ? Math.round(((cur - prev) / prev) * 100) : null;

/** Compare a baseline past study (`base`) against a newer/target study (`current`). */
export function compareFeaRuns(
  base: Pick<FeaHistorySummary, "min_sf" | "max_vm_mpa" | "max_defl_mm" | "material_name" | "material_key" | "print_up" | "infill" | "seq" | "load_count" | "fixture_count">,
  current: Pick<FeaHistorySummary, "min_sf" | "max_vm_mpa" | "max_defl_mm" | "material_name" | "material_key" | "print_up" | "infill" | "seq" | "load_count" | "fixture_count">,
): FeaRunComparison {
  const changes: string[] = [];
  const baseMat = base.material_name || base.material_key || "";
  const curMat = current.material_name || current.material_key || "";
  if (baseMat && curMat && baseMat !== curMat) changes.push(`Material: ${baseMat} → ${curMat}`);
  if (base.print_up && current.print_up && base.print_up !== current.print_up) changes.push(`Print: ${base.print_up} → ${current.print_up}`);
  if (base.infill !== current.infill && (base.infill != null || current.infill != null)) {
    const f = (v: number | null | undefined) => (v == null ? "solid" : `${Math.round(v * 100)}%`);
    changes.push(`Infill: ${f(base.infill)} → ${f(current.infill)}`);
  }
  if (base.fixture_count !== current.fixture_count || base.load_count !== current.load_count) {
    changes.push(`BCs: ${base.fixture_count}F/${base.load_count}L → ${current.fixture_count}F/${current.load_count}L`);
  }
  if (base.seq > 0 && current.seq > 0 && base.seq !== current.seq) {
    changes.push(`Model rev #${base.seq} → #${current.seq}`);
  }
  return {
    sfDelta: current.min_sf - base.min_sf,
    sfPct: pct(current.min_sf, base.min_sf),
    vmDelta: current.max_vm_mpa - base.max_vm_mpa,
    vmPct: pct(current.max_vm_mpa, base.max_vm_mpa),
    deflDelta: current.max_defl_mm - base.max_defl_mm,
    deflPct: pct(current.max_defl_mm, base.max_defl_mm),
    changes,
  };
}

/** Build one atomic undoable Op to replace `currentSetup` with `savedSetup` on `tabId`. */
export function buildRestoreSetupOp(
  tabId: string,
  currentSetup: Record<string, FeaEntry>,
  savedSetup: Record<string, FeaEntry>,
): Op | null {
  const ops: Op[] = [];
  for (const id of Object.keys(currentSetup)) {
    if (!(id in savedSetup)) {
      ops.push({ op: "set_entry", tab: tabId, collection: FEA_COLLECTION, id, value: null });
    }
  }
  for (const [id, entry] of Object.entries(savedSetup)) {
    if (stableJson(currentSetup[id]) !== stableJson(entry)) {
      ops.push({ op: "set_entry", tab: tabId, collection: FEA_COLLECTION, id, value: entry });
    }
  }
  if (!ops.length) return null;
  return ops.length === 1 ? ops[0] : { op: "batch", ops };
}
