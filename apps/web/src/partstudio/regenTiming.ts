/**
 * What a rebuild cost, as the user waited for it: from the request leaving
 * this page to the frame that shows the result. The server's `total_ms`
 * alone leaves out the network, the decode, the merge and the draw.
 *
 * serverRegen measures fetch, decode and merge (ClientTiming) and marks them
 * in the performance timeline ("regen:fetch", "regen:decode", "regen:merge",
 * "regen:draw", "regen:total") for the DevTools Performance panel; the Part
 * Component adds when the viewport drew the result (Viewport `onBodiesDrawn`).
 */
import { plural } from "../ui/format/numbers";
import type { ClientTiming, RegenerateTimings } from "./regen";

export interface RebuildBreakdown {
  /** Request sent to drawn, or to merged when the draw is not known (yet). */
  wallMs: number;
  drawn: boolean;
  /** The server's whole time for the request(s). */
  serverMs?: number;
  /** Server phases in the order the time is spent (servers before the queue timings send none of the first four). */
  loadMs?: number;
  sourcesMs?: number;
  blobsMs?: number;
  queuedMs?: number;
  regenMs?: number;
  outputMs?: number;
  /** Server time no phase accounts for (serialisation, bookkeeping); only with the phases above. */
  otherMs?: number;
  /** The server answered from an identical request already running. */
  joined?: boolean;
  /** Fetch time the server did not account for: network, queueing, compression. */
  transferMs?: number;
  decodeMs: number;
  decodedIn: ClientTiming["decodedIn"];
  mergeMs: number;
  /** Result handed back to drawn: React, the viewport's GPU uploads, the frame. */
  drawMs?: number;
  features?: { reused: number; total: number };
  parts?: { sent: number; total: number };
  cache?: RegenerateTimings["cache"];
  refetched: boolean;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Null without client times (a provider other than the server's): show `total_ms` as before. */
export function rebuildBreakdown(timings: RegenerateTimings | undefined, client: ClientTiming | undefined, drawnAt?: number): RebuildBreakdown | null {
  if (!client) return null;
  const drawn = num(drawnAt) && drawnAt >= client.end;
  const server = num(timings?.total_ms) ? timings.total_ms : undefined;
  const t = timings ?? ({} as Partial<RegenerateTimings>);
  const out: RebuildBreakdown = {
    wallMs: (drawn ? drawnAt : client.end) - client.start,
    drawn,
    decodeMs: client.decodeMs,
    decodedIn: client.decodedIn,
    mergeMs: client.mergeMs,
    refetched: !!client.refetched,
  };
  if (server != null) {
    out.serverMs = server;
    out.transferMs = Math.max(0, client.fetchMs - server);
  }
  if (num(t.load_ms)) out.loadMs = t.load_ms;
  if (num(t.sources_ms)) out.sourcesMs = t.sources_ms;
  if (num(t.blobs_ms)) out.blobsMs = t.blobs_ms;
  if (num(t.queued_ms)) out.queuedMs = t.queued_ms;
  if (num(t.regen_ms)) out.regenMs = t.regen_ms;
  if (num(t.output_ms)) out.outputMs = t.output_ms;
  if (server != null && out.queuedMs != null) {
    const phases = [out.loadMs, out.sourcesMs, out.blobsMs, out.queuedMs, out.regenMs, out.outputMs].reduce<number>((a, v) => a + (v ?? 0), 0);
    out.otherMs = Math.max(0, server - phases);
  }
  if (t.joined) out.joined = true;
  if (drawn) out.drawMs = drawnAt - client.end;
  if (num(t.features_reused) && num(t.features_rebuilt)) out.features = { reused: t.features_reused, total: t.features_reused + t.features_rebuilt };
  if (num(t.bodies_sent) && num(t.bodies_unchanged)) out.parts = { sent: t.bodies_sent, total: t.bodies_sent + t.bodies_unchanged };
  if (t.cache) out.cache = t.cache;
  return out;
}

/** "0.4 ms", "8.2 ms", "120 ms": a tenth while it still means something. */
export function formatMs(ms: number): string {
  if (ms < 10) return `${(Math.round(ms * 10) / 10).toFixed(1)} ms`;
  return `${Math.round(ms).toLocaleString("en-US")} ms`;
}

export interface BreakdownView {
  /** The status bar's text: "184 ms". */
  label: string;
  /** What `label` measures: "From request to drawn" (or "to received" before the draw). */
  totalLabel: string;
  /** Its tooltip. */
  tooltip: string;
  /** The popover's table, in the order the time was spent; `sub` rows are part of the row above. */
  rows: { label: string; value: string; sub?: boolean }[];
  /** "Reused 12 of 14 features", "Sent 1 of 6 parts", … */
  notes: string[];
}

export function describeBreakdown(b: RebuildBreakdown): BreakdownView {
  const rows: BreakdownView["rows"] = [];
  if (b.serverMs != null) {
    rows.push({ label: "Server", value: formatMs(b.serverMs) });
    // In the order the time was spent. The wait is always shown once the server reports it: a
    // slow open is nearly all wait, and a 0.7 ms rebuild row alone would hide that. Loading,
    // files and the rest show when they took a noticeable share, so a quick rebuild keeps a short table.
    const minor = (ms: number | undefined) => ms != null && ms >= Math.max(1, 0.02 * b.serverMs!);
    if (minor(b.loadMs)) rows.push({ label: "Open the document", value: formatMs(b.loadMs!), sub: true });
    // Near zero without Derived features, so any real time here is worth a row.
    if (b.sourcesMs != null && b.sourcesMs >= 1) rows.push({ label: "Load linked documents", value: formatMs(b.sourcesMs!), sub: true });
    if (minor(b.blobsMs)) rows.push({ label: "Read imported files", value: formatMs(b.blobsMs!), sub: true });
    if (b.queuedMs != null) rows.push({ label: b.joined ? "Wait for the same rebuild" : "Wait for a worker", value: formatMs(b.queuedMs), sub: true });
    if (b.regenMs != null) rows.push({ label: "Rebuild features", value: formatMs(b.regenMs), sub: true });
    if (b.outputMs != null) rows.push({ label: "Meshes and output", value: formatMs(b.outputMs), sub: true });
    if (minor(b.otherMs)) rows.push({ label: "Other server work", value: formatMs(b.otherMs!), sub: true });
  }
  if (b.transferMs != null) rows.push({ label: "Transfer", value: formatMs(b.transferMs) });
  rows.push({ label: b.decodedIn === "worker" ? "Decode (in the background)" : "Decode", value: formatMs(b.decodeMs) });
  rows.push({ label: "Match unchanged parts", value: formatMs(b.mergeMs) });
  if (b.drawMs != null) rows.push({ label: "Draw", value: formatMs(b.drawMs) });
  const notes: string[] = [];
  if (b.features) notes.push(`Reused ${b.features.reused} of ${plural(b.features.total, "feature", "features")}`);
  if (b.parts) notes.push(`Sent ${b.parts.sent} of ${plural(b.parts.total, "part", "parts")}`);
  if (b.joined) notes.push("Answered from the same rebuild another request had started");
  if (b.refetched) notes.push("Fetched again in full: a part the server skipped was not held here");
  const what = b.drawn ? "From request to drawn" : "From request to received";
  const parts = [
    b.serverMs != null ? `server ${formatMs(b.serverMs)}${b.queuedMs != null && b.queuedMs >= 0.5 * b.serverMs ? ` (${formatMs(b.queuedMs)} waiting for a worker)` : ""}` : null,
    b.transferMs != null ? `transfer ${formatMs(b.transferMs)}` : null,
    `decode ${formatMs(b.decodeMs)}`,
    b.drawMs != null ? `draw ${formatMs(b.drawMs)}` : null,
  ].filter(Boolean);
  const tooltip = [`${what}: ${parts.join(", ")}`, ...notes.map((n) => n.charAt(0).toLowerCase() + n.slice(1))].join(" · ");
  return { label: `${Math.round(b.wallMs)} ms`, totalLabel: what, tooltip, rows, notes };
}

/**
 * Performance-timeline entries for one request (DevTools shows them under
 * Timings). Each name is cleared first so the buffer holds the last rebuild
 * only, however long the session.
 */
export function markRegen(c: ClientTiming): void {
  const fetchEnd = c.start + c.fetchMs;
  const decodeEnd = fetchEnd + c.decodeMs;
  measure("regen:fetch", c.start, fetchEnd);
  measure("regen:decode", fetchEnd, decodeEnd);
  measure("regen:merge", c.end - c.mergeMs, c.end);
}

/** The draw and the whole, once the viewport has drawn the result. */
export function markDrawn(c: ClientTiming, drawnAt: number): void {
  measure("regen:draw", c.end, drawnAt);
  measure("regen:total", c.start, drawnAt);
}

function measure(name: string, start: number, end: number) {
  try {
    performance.clearMeasures(name);
    performance.measure(name, { start, end: Math.max(start, end) });
  } catch {
    /* no User Timing Level 3 here: the numbers still reach the status bar */
  }
}

/**
 * Feature rebuild times at or above this show in the feature list. 100 ms is
 * where a response stops feeling instant; one feature that takes half of that
 * on its own is worth knowing about (to suppress it while working, roll back
 * above it, or simplify it), and it is well clear of the few milliseconds of
 * timer and scheduling noise that every feature has. Below it, a number on
 * every row would be clutter.
 */
export const SLOW_FEATURE_MS = 50;

/** "120 ms", "2.4 s" for a feature at or above SLOW_FEATURE_MS; null for a fast one or none. */
export function slowFeatureTime(ms: number | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < SLOW_FEATURE_MS) return null;
  return ms >= 1000 ? `${(Math.round(ms / 100) / 10).toFixed(1)} s` : `${Math.round(ms)} ms`;
}
