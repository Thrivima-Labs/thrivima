/**
 * Provider keys saved to the user's Thrivima account (gc-server `/api/ai/keys`; docs/security/byok.md).
 *
 * Signed in, the key is sent once to the server, sealed there, and never comes back: the browser keeps
 * only metadata (fingerprint, last 4) and chat requests name the key by provider. That is what lets it
 * survive signing out, clearing site data and moving to another device. Without a server session
 * (local mode) settings.ts keeps the key in this browser as before.
 */
import { ApiError, api } from "../api/http";
import { providerOf, workspaceOf, type AiSettings } from "./settings";

/** packages/protocol `AiKeyMeta`: never the secret. */
export interface AiKeyMeta {
  id: string;
  provider: string;
  label: string;
  base_url: string;
  model: string;
  workspace_id?: string;
  fingerprint: string;
  last4: string;
  created_at: number;
  last_used_at: number | null;
}

/** packages/protocol `AiEffectivePolicy`. */
export interface AiPolicy {
  byok_enabled: boolean;
  disabled_by?: string;
  allowlists: [string, string[]][];
}

export interface ServerKeys {
  keys: AiKeyMeta[];
  policy: AiPolicy;
}

export const KEY_LABEL = "default";

/** The account's saved keys and policy, or null without a server session (local mode, signed out, older server). */
export async function loadServerKeys(): Promise<ServerKeys | null> {
  try {
    const [keys, policy] = await Promise.all([api<AiKeyMeta[]>("GET", "/ai/keys"), api<AiPolicy>("GET", "/ai/policy")]);
    return Array.isArray(keys) ? { keys, policy: policy ?? { byok_enabled: true, allowlists: [] } } : null;
  } catch (e) {
    if (e instanceof ApiError && e.status >= 500) throw e;
    return null;
  }
}

function originOf(url: string): string | null {
  try {
    return new URL(url.trim()).origin;
  } catch {
    return null;
  }
}

/** The saved key these settings use: same provider family and label. `sameHost` says whether it is for this base URL's origin. */
export function savedKeyFor(keys: AiKeyMeta[], s: Pick<AiSettings, "baseUrl" | "model">): { key: AiKeyMeta; sameHost: boolean } | null {
  const provider = providerOf(s);
  const key = keys.find((k) => k.provider === provider && k.label === KEY_LABEL);
  if (!key) return null;
  const here = originOf(s.baseUrl);
  return { key, sameHost: !!here && here === originOf(key.base_url) };
}

/**
 * Save `apiKey` to the account for these settings' provider. Returns the key's metadata and the settings
 * to keep in this browser: without the key, marked `keyOnServer`.
 */
export async function saveKeyToAccount(s: AiSettings, apiKey: string): Promise<{ meta: AiKeyMeta; settings: AiSettings }> {
  const workspace = workspaceOf(s);
  const meta = await api<AiKeyMeta>("PUT", "/ai/keys", {
    provider: providerOf(s),
    label: KEY_LABEL,
    base_url: s.baseUrl.trim(),
    model: s.model.trim(),
    api_key: apiKey.trim(),
    ...(workspace ? { workspace_id: workspace } : {}),
  });
  return { meta, settings: { ...s, apiKey: "", keyOnServer: true, workspaceId: meta.workspace_id ?? workspace } };
}

export async function updateSavedKeyWorkspace(id: string, workspaceId: string | undefined): Promise<AiKeyMeta> {
  return api<AiKeyMeta>("PATCH", `/ai/keys/${encodeURIComponent(id)}`, {
    workspace_id: workspaceId?.trim() || null,
  });
}

export async function removeSavedKey(id: string): Promise<void> {
  await api<void>("DELETE", `/ai/keys/${encodeURIComponent(id)}`);
}

export async function testSavedKey(id: string, workspaceId?: string): Promise<{ ok: boolean; status?: number; message: string }> {
  const ws = workspaceId?.trim();
  return api("POST", `/ai/keys/${encodeURIComponent(id)}/test`, ws ? { workspace_id: ws } : {});
}

/** How a saved key is shown: never more than its fingerprint and last four characters. */
export function describeKey(k: Pick<AiKeyMeta, "fingerprint" | "last4">): string {
  return `${k.last4 ? `••••${k.last4} · ` : ""}fingerprint ${k.fingerprint}`;
}

// ------------------------------------------------------------------ form state

/** The key part of the settings form. `draft` is the only place a typed key lives, and only until it is saved. */
export interface KeyFieldState {
  draft: string;
  busy: boolean;
  message: { tone: "ok" | "error"; text: string } | null;
}

export type KeyFieldAction =
  | { type: "type"; draft: string }
  | { type: "busy" }
  | { type: "saved"; meta: AiKeyMeta }
  | { type: "workspaceSaved"; workspaceId?: string }
  | { type: "removed" }
  | { type: "tested"; ok: boolean; text: string }
  | { type: "failed"; text: string };

export const KEY_FIELD_INITIAL: KeyFieldState = { draft: "", busy: false, message: null };

export function keyFieldReducer(st: KeyFieldState, a: KeyFieldAction): KeyFieldState {
  switch (a.type) {
    case "type":
      return { ...st, draft: a.draft, message: null };
    case "busy":
      return { ...st, busy: true, message: null };
    // The typed key is dropped as soon as the server has it.
    case "saved":
      return { draft: "", busy: false, message: { tone: "ok", text: `Saved to your account (${describeKey(a.meta)}).` } };
    case "workspaceSaved":
      return {
        ...st,
        busy: false,
        message: { tone: "ok", text: a.workspaceId ? `Workspace ID saved to your account (${a.workspaceId}).` : "Workspace ID cleared from your account." },
      };
    case "removed":
      return { ...st, busy: false, message: { tone: "ok", text: "Removed from your account." } };
    case "tested":
      return { ...st, busy: false, message: { tone: a.ok ? "ok" : "error", text: a.text } };
    case "failed":
      return { ...st, busy: false, message: { tone: "error", text: a.text } };
  }
}
