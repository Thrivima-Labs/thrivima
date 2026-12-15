/**
 * OpenRouter's model catalogue, for the model field's suggestions. The list is public, so it is fetched
 * without a key: a key typed here or saved to the account never goes with it. Only models that take
 * tools are asked for, since the Assistant builds through tool calls.
 */
import { OPENROUTER_BASE } from "./settings";

export interface OpenRouterModel {
  id: string;
  name: string;
}

export const OPENROUTER_KEYS_URL = "https://openrouter.ai/keys";
export const OPENROUTER_MODELS_URL = `${OPENROUTER_BASE}/models?supported_parameters=tools`;

/** The ids and names in a `/models` answer; anything malformed is skipped. */
export function parseModels(json: unknown): OpenRouterModel[] {
  const data = (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  const out: OpenRouterModel[] = [];
  for (const m of data) {
    const id = (m as { id?: unknown })?.id;
    const name = (m as { name?: unknown })?.name;
    // `:batch` variants answer later, through another API: no use for a chat that waits.
    if (typeof id !== "string" || !id.trim() || id.endsWith(":batch")) continue;
    out.push({ id, name: typeof name === "string" && name.trim() ? name : id });
  }
  return out;
}

// About 800 KB: asked for once a session, and only when OpenRouter is the chosen provider.
let cached: Promise<OpenRouterModel[]> | null = null;

export function openRouterModels(fetchImpl: typeof fetch = fetch): Promise<OpenRouterModel[]> {
  cached ??= fetchImpl(OPENROUTER_MODELS_URL, { credentials: "omit", referrerPolicy: "no-referrer" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`OpenRouter answered ${r.status}`))))
    .then(parseModels)
    .catch(() => {
      // Typing an id still works; ask again next time.
      cached = null;
      return [];
    });
  return cached;
}
