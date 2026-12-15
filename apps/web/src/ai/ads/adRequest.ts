/**
 * "Generate image" from a part's right-click menu, the command palette or the
 * assistant's generate_image tool (Gemini by voice or typing, or a text
 * model), to the Assistant panel that makes the pictures. The panel loads
 * lazily, so a request made before it is up waits here.
 */
export interface AdRequest {
  /** The part's body id or name; by default the selected part, else the only (or largest) one. */
  part?: string;
  /** A picture described in words ("on an oak desk at sunset"): one picture of that; without it, the four standard ones. */
  prompt?: string;
  /** "assistant": asked for in the chat, whose own message already says so (no extra user line). */
  from?: "menu" | "assistant";
}

type Listener = (r: AdRequest) => void;
const listeners = new Set<Listener>();
let pending: AdRequest | null = null;

export function requestAd(r: AdRequest): void {
  if (!listeners.size) {
    pending = r;
    return;
  }
  for (const l of [...listeners]) l(r);
}

export function onAdRequest(fn: Listener): () => void {
  listeners.add(fn);
  if (pending) {
    const r = pending;
    pending = null;
    fn(r);
  }
  return () => void listeners.delete(fn);
}
