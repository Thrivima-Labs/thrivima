/**
 * R7-I: what the Manufacturability badges show and what the commands ask the
 * panel to do, shared between the Component's chunk (toolbar, parts list,
 * commands) and the panel's lazy chunk. Results are never stored in the
 * document; this is the last run's view.
 */
export interface DfmCountsLite {
  errors: number;
  warnings: number;
  waived: number;
}

export interface DfmRequest {
  nonce: number;
  parts?: string[];
  processes?: string[];
  /** Open the Fix all preview once the run is done. */
  fix?: boolean;
  /** Export the report once the run is done. */
  export?: "csv" | "pdf";
}

export interface DfmState {
  /** The Component the counts are for. */
  tab: string | null;
  /** Null until a check has run in this session. */
  total: DfmCountsLite | null;
  parts: Record<string, DfmCountsLite>;
  /** Some expensive checks have not run since the last edit. */
  stale: boolean;
  running: boolean;
  /** Processes picked with the caret (multi-select compares them); empty means each part's own. */
  processes: string[];
  /** Re-check on every edit (cheap checks at once, the rest when idle). */
  live: boolean;
  /** A run the commands asked for, picked up by the panel when it mounts or sees a new nonce. */
  request: DfmRequest | null;
  /** The panel is open and owns the runs (the ambient badge check pauses). */
  panelOpen: boolean;
}

let state: DfmState = { tab: null, total: null, parts: {}, stale: false, running: false, processes: [], live: true, request: null, panelOpen: false };
const subs = new Set<() => void>();

export const dfmState = {
  get: (): DfmState => state,
  subscribe(cb: () => void): () => void {
    subs.add(cb);
    return () => subs.delete(cb);
  },
};

export function setDfmState(patch: Partial<DfmState>): void {
  state = { ...state, ...patch };
  for (const s of subs) s();
}

let nonce = 0;
/** Ask the panel for a run (it opens on its own; the caller opens the dock). */
export function requestDfmRun(opts: Omit<DfmRequest, "nonce"> = {}): void {
  setDfmState({ request: { nonce: ++nonce, ...opts } });
}

/** What a badge says, in words: "2 errors, 3 warnings", "No issues". */
export function countsText(c: DfmCountsLite | null | undefined): string {
  if (!c) return "Not checked";
  const parts = [c.errors ? `${c.errors} ${c.errors === 1 ? "error" : "errors"}` : "", c.warnings ? `${c.warnings} ${c.warnings === 1 ? "warning" : "warnings"}` : ""].filter(Boolean);
  return parts.length ? parts.join(", ") : "No issues";
}
