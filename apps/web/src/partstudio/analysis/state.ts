/** R7-F: what the Analysis panel shows, shared with its commands (zebra, continuity) while the panel's code loads. */
export type AnalysisMode = "draft" | "curvature" | "thickness" | "deviation" | "zebra" | "comb" | "stress";

export interface AnalysisState {
  mode: AnalysisMode;
  /** The overlay is drawn on the model. */
  on: boolean;
  /** An edge whose continuity to read out. */
  edge: string | null;
  /** 3D annotations drawn on the model. */
  showPmi: boolean;
}

let state: AnalysisState = { mode: "draft", on: true, edge: null, showPmi: true };
const subs = new Set<() => void>();

export const analysisState = {
  get: (): AnalysisState => state,
  subscribe(cb: () => void): () => void {
    subs.add(cb);
    return () => subs.delete(cb);
  },
};

export function setAnalysisState(patch: Partial<AnalysisState>): void {
  state = { ...state, ...patch };
  for (const s of subs) s();
}
