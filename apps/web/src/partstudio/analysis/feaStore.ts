/**
 * Shared in-memory store for structural analysis (FEA) results and rendered
 * chat preview images, keyed by `${docId}:${tabId}`.
 *
 * Bridges the AI Assistant (`run_fea`) and the Analysis -> Stress (FEA) panel:
 * - When the Assistant solves FEA, the result and decoded 3D field land here
 *   immediately, so opening Analysis -> Stress shows the 3D heatmap, legend,
 *   hotspots and before/after delta with zero extra solve.
 * - Keeps previous run metrics per tab so engineers see exact SF / stress /
 *   deflection deltas after every design change.
 * - Keeps rendered PNG preview data-URLs in memory (like `adStore`), so chat
 *   persistence stays tiny while Assistant replies show live heatmap cards.
 */
import type { Verdict } from "@graphicad/ai-core/src/verdict";
import type { FeaFieldData, FeaFieldName } from "@graphicad/ai-core/src/feaField";

export type FeaJson = Record<string, unknown>;

export interface FeaMetricsSnapshot {
  minSafetyFactor: number;
  maxVonMisesMpa: number;
  maxDeflectionMm: number;
  governedBy: string;
  criticalHeightMm?: number;
  weakSpotMm?: [number, number, number];
  timestamp: number;
}

export interface StoredFeaResult {
  docId: string;
  tabId: string;
  out: FeaJson;
  field: FeaFieldData | null;
  setupKey: string;
  resultKey: string;
  target: number;
  metrics: FeaMetricsSnapshot;
  previous?: FeaMetricsSnapshot;
  /** What `previous` is, when it is not this Component's last run ("Bracket"). */
  previousOf?: string;
  source: "panel" | "assistant";
}

export interface FeaCardSummary {
  /** Key into in-memory preview image store (`feaPreviewImages`). */
  cardId: string;
  docId: string;
  tabId: string;
  partName?: string;
  material?: string;
  verdict: Verdict;
  verdictLabel: string;
  headline: string;
  minSafetyFactor: number;
  targetSafetyFactor: number;
  maxVonMisesMpa: number;
  maxDeflectionMm: number;
  governedBy: string;
  criticalHeightMm?: number;
  weakSpotMm?: [number, number, number];
  /** Delta vs previous run on this tab, if one existed. */
  delta?: {
    prevSf: number;
    prevStressMpa: number;
    prevDeflMm: number;
  };
  /** Setup warnings detected on the boundary conditions (e.g. overlapping loads). */
  setupWarnings?: string[];
}

export type FeaPreviewSet = Partial<Record<FeaFieldName, string>>;

const results = new Map<string, StoredFeaResult>();
const previewImages = new Map<string, FeaPreviewSet>();
const subs = new Set<() => void>();

export const feaKeyOf = (docId: string, tabId: string) => `${docId}:${tabId}`;

export function extractMetrics(out: FeaJson): FeaMetricsSnapshot {
  const sf = (out.min_safety_factor ?? {}) as FeaJson;
  const vm = (out.max_von_mises ?? {}) as FeaJson;
  const df = (out.max_deflection ?? {}) as FeaJson;
  const band = (out.critical_layer_band ?? {}) as FeaJson;
  const at = Array.isArray(band.at_mm) && band.at_mm.length === 3
    ? ([Number(band.at_mm[0]), Number(band.at_mm[1]), Number(band.at_mm[2])] as [number, number, number])
    : Array.isArray(sf.at_mm) && sf.at_mm.length === 3
      ? ([Number(sf.at_mm[0]), Number(sf.at_mm[1]), Number(sf.at_mm[2])] as [number, number, number])
      : undefined;
  return {
    minSafetyFactor: Number(sf.value ?? 0),
    maxVonMisesMpa: Number(vm.mpa ?? 0),
    maxDeflectionMm: Number(df.mm ?? 0),
    governedBy: String(sf.governed_by ?? ""),
    criticalHeightMm: band.height_mm != null && Number.isFinite(Number(band.height_mm)) ? Number(band.height_mm) : undefined,
    weakSpotMm: at,
    timestamp: Date.now(),
  };
}

export function getStoredFea(docId: string, tabId: string): StoredFeaResult | null {
  return results.get(feaKeyOf(docId, tabId)) ?? null;
}

const baselines = new Map<string, { metrics: FeaMetricsSnapshot; of: string }>();
/** The first run on `to` compares with the last one on `from`: an applied candidate against the part it came from. */
export function compareFeaWith(docId: string, to: string, from: string, name: string): void {
  const r = results.get(feaKeyOf(docId, from));
  if (r) baselines.set(feaKeyOf(docId, to), { metrics: r.metrics, of: name });
}

export function setStoredFea(entry: Omit<StoredFeaResult, "metrics" | "previous" | "previousOf">): StoredFeaResult {
  const k = feaKeyOf(entry.docId, entry.tabId);
  const prev = results.get(k);
  const metrics = extractMetrics(entry.out);
  // Keep previous snapshot only when the model or setup actually changed (not identical repeat).
  const changed =
    prev != null &&
    (prev.setupKey !== entry.setupKey ||
      prev.resultKey !== entry.resultKey ||
      Math.abs(prev.metrics.minSafetyFactor - metrics.minSafetyFactor) > 1e-4 ||
      Math.abs(prev.metrics.maxVonMisesMpa - metrics.maxVonMisesMpa) > 1e-3);
  const base = prev ? undefined : baselines.get(k);
  const stored: StoredFeaResult = {
    ...entry,
    metrics,
    previous: changed ? prev!.metrics : prev?.previous ?? base?.metrics,
    previousOf: changed ? undefined : prev?.previousOf ?? base?.of,
  };
  results.set(k, stored);
  for (const fn of subs) fn();
  return stored;
}

export function subscribeFeaStore(fn: () => void): () => void {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}

export function storeFeaPreviews(cardId: string, previews: FeaPreviewSet): void {
  previewImages.set(cardId, previews);
  // Keep memory bounded to the most recent 24 FEA cards.
  if (previewImages.size > 24) {
    const oldest = previewImages.keys().next().value;
    if (oldest) previewImages.delete(oldest);
  }
  for (const fn of subs) fn();
}

export function getFeaPreviews(cardId: string): FeaPreviewSet | null {
  return previewImages.get(cardId) ?? null;
}

const pendingAutoLoad = new Set<string>();

/** Ask FeaSection to hydrate the cached solve from the server once it mounts (e.g. after a page reload). */
export function requestFeaAutoLoad(docId: string, tabId: string): void {
  pendingAutoLoad.add(feaKeyOf(docId, tabId));
  for (const fn of subs) fn();
}

export function consumeFeaAutoLoad(docId: string, tabId: string): boolean {
  const k = feaKeyOf(docId, tabId);
  if (!pendingAutoLoad.has(k)) return false;
  pendingAutoLoad.delete(k);
  return true;
}

export interface FeaRunning {
  startedAt: number;
  stop: AbortController;
}
const running = new Map<string, FeaRunning>();

/** The solve in progress for a Component: kept outside the panel, which can be closed or switched away and come back to it. */
export function getRunningFea(docId: string, tabId: string): FeaRunning | null {
  return running.get(feaKeyOf(docId, tabId)) ?? null;
}
/** Marks a solve as running and stops the one it replaces; `done` forgets it (only if it is still the current one). */
export function startFeaRun(docId: string, tabId: string): { signal: AbortSignal; done(): void } {
  const k = feaKeyOf(docId, tabId);
  running.get(k)?.stop.abort();
  const mine: FeaRunning = { startedAt: Date.now(), stop: new AbortController() };
  running.set(k, mine);
  for (const fn of subs) fn();
  return {
    signal: mine.stop.signal,
    done() {
      if (running.get(k) !== mine) return;
      running.delete(k);
      for (const fn of subs) fn();
    },
  };
}
