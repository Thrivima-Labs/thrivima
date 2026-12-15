/**
 * What the OpenSCAD tab keeps while the user is on another tab (D-24): the
 * Customizer's values and the hidden objects. Element tabs unmount when they
 * are left, so this lives beside the document's session, per tab, and goes
 * with the session; the code itself is in the document.
 */
export interface ScadTabState {
  overrides: Record<string, unknown>;
  hidden: string[];
}

const states = new WeakMap<object, Map<string, ScadTabState>>();

export function readTabState(session: object, tabId: string): ScadTabState {
  return states.get(session)?.get(tabId) ?? { overrides: {}, hidden: [] };
}

export function writeTabState(session: object, tabId: string, patch: Partial<ScadTabState>): void {
  let m = states.get(session);
  if (!m) states.set(session, (m = new Map()));
  m.set(tabId, { ...readTabState(session, tabId), ...patch });
}

const uploads = new WeakMap<object, Map<string, Map<string, Uint8Array>>>();

/** Session-only uploaded files for `import()` / `surface()`, isolated per tab. */
export function readTabUploads(session: object, tabId: string): Map<string, Uint8Array> {
  return new Map(uploads.get(session)?.get(tabId) ?? []);
}

export function writeTabUploads(session: object, tabId: string, files: ReadonlyMap<string, Uint8Array>): void {
  let m = uploads.get(session);
  if (!m) uploads.set(session, (m = new Map()));
  m.set(tabId, new Map(files));
}
