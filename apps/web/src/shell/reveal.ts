/**
 * A feature to show once its Component is open: the Document navigator's
 * search finds a feature in any element, opens the element, and the Part
 * Studio, mounting or already open, takes the request and selects the row
 * (its Go to feature). Module state, because the navigator and the studio
 * share no component above them that is not the whole document page.
 */
let pending: { tab: string; feature: string } | null = null;
const listeners = new Set<() => void>();

export function requestReveal(tab: string, feature: string) {
  pending = { tab, feature };
  for (const l of [...listeners]) l();
}

/** The feature waiting for `tab`, once: a second call returns null. */
export function takeReveal(tab: string): string | null {
  if (pending?.tab !== tab) return null;
  const { feature } = pending;
  pending = null;
  return feature;
}

export function onRevealRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
