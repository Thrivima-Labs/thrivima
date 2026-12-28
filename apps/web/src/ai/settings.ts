/**
 * Per-browser AI provider settings. The key never goes in the document or
 * the Git repo. Signed in to a Thrivima server, the key is saved to the
 * account instead (keyVault.ts) and only `keyOnServer` is kept here; without
 * a server (local mode) the key stays in this browser and is sent with each
 * chat request to the user's host.
 */
import { prefKey } from "../shell/prefs";
import { platformModels } from "./platform";

export interface AiSettings {
  baseUrl: string;
  model: string;
  apiKey: string;
  /** R7-G: the provider's protocol; auto picks Anthropic's for *.anthropic.com hosts. */
  dialect?: "auto" | "openai" | "anthropic";
  /** R7-G: whether the model takes images; auto guesses from its name. */
  vision?: "auto" | "yes" | "no";
  /** Anthropic: the workspace a key that is not scoped to one bills to (`anthropic-workspace-id`). */
  workspaceId?: string;
  /** The key for this provider is saved to the Thrivima account (not in this browser): chat sends `provider`, not a key. */
  keyOnServer?: boolean;
}

/** Claude: an anthropic.com host, or a claude-* model behind any host. */
export function isAnthropic(s: Pick<AiSettings, "baseUrl" | "model">): boolean {
  try {
    if (new URL(s.baseUrl.trim()).hostname.endsWith("anthropic.com")) return true;
  } catch {
    /* not a URL */
  }
  return /^claude-/i.test(s.model.trim());
}

/** Google's OpenAI-compatible root for Gemini: chat completions at `…/openai/chat/completions`. */
export const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";

/** Gemini through Google's API: its key is the one voice and images use, and the server may lend one (api/gemini.rs). */
export function isGemini(s: Pick<AiSettings, "baseUrl">): boolean {
  try {
    return new URL(s.baseUrl.trim()).hostname === "generativelanguage.googleapis.com";
  } catch {
    return false;
  }
}

/**
 * The models Thrivima's own keys run (gc-server api/platform.rs): not a URL, the marker for settings whose
 * `model` is one of the platform's models (`pm_…`, from /api/ai/platform-models). The server picks the
 * provider and its key; no key is ever in the browser.
 */
export const PLATFORM_BASE = "thrivima:platform";

export function isPlatform(s: Pick<AiSettings, "baseUrl">): boolean {
  return s.baseUrl.trim() === PLATFORM_BASE;
}

/**
 * Gemini 4 models the server's key ran before the platform's providers: settings saved with one of them and
 * no key still go to the platform, which serves the same model ids.
 */
export const SERVER_GEMINI_MODELS: readonly string[] = ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-4-argon"];

/** Whether Thrivima's keys can run these settings when the browser has no key. */
export function serverLends(s: Pick<AiSettings, "baseUrl" | "model">): boolean {
  return isPlatform(s) || (isGemini(s) && SERVER_GEMINI_MODELS.includes(s.model.trim()));
}

/** The workspace ID to send, or none when the field is blank. */
export function workspaceOf(s: Pick<AiSettings, "workspaceId">): string | undefined {
  return s.workspaceId?.trim() || undefined;
}

/**
 * OpenRouter (openrouter.ai): one OpenAI-compatible endpoint in front of many providers' models, on the user's
 * own OpenRouter key. Model ids carry the vendor (`anthropic/claude-sonnet-5.5`), so the preset is the host and
 * the model is the user's choice.
 */
export const OPENROUTER_BASE = "https://openrouter.ai/api/v1";

export function isOpenRouter(s: Pick<AiSettings, "baseUrl">): boolean {
  try {
    const host = new URL(s.baseUrl.trim()).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

/**
 * OpenRouter's optional attribution: which app sent the request. The title is the product's name; the
 * referer is this page's origin, which the browser already shows openrouter.ai on a direct call.
 */
export function openRouterHeaders(origin: string | undefined): Record<string, string> {
  return {
    ...(origin && /^https?:\/\//.test(origin) ? { "HTTP-Referer": origin } : {}),
    "X-Title": "Thrivima",
    // The name OpenRouter's current docs use; X-Title is the older one, still read.
    "X-OpenRouter-Title": "Thrivima",
  };
}

/** Model families that read images (R7-G); others are sent a note instead of the picture. */
const VISION_MODELS = /^(claude-|gpt-4o|gpt-4\.1|gpt-5|o[134](-|$)|chatgpt-4o|gemini|gemma-?[34]|deepseek-(v4(\.\d+)?-)?flash|llava|bakllava|llama-?3\.2-vision|llama-?4|qwen.*vl|qwen2\.5-omni|pixtral|mistral-(small|medium)-(3|2503|2505)|grok-.*vision|minicpm-v|moondream|internvl)/i;

/** DeepSeek's native API hosts V4 models with native image input (`input_modalities: ["text","image"]`). */
function isDeepSeekHost(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    return /(^|\.)deepseek\.com$/i.test(new URL(baseUrl.trim()).hostname);
  } catch {
    return false;
  }
}

/** Whether this model is sent images (attachments, view_canvas). */
export function visionOf(s: Pick<AiSettings, "model" | "vision"> & { baseUrl?: string }): boolean {
  if (s.vision === "yes") return true;
  if (s.vision === "no") return false;
  // OpenRouter names a model `vendor/model`: the family is what follows the vendor. Elsewhere such a name
  // (vLLM's `google/gemma-…`) says nothing about how the host serves it. Thrivima's models are ids (`pm_…`):
  // the family is the model behind the id, which the platform's providers (OpenRouter among them) name the same way.
  let model = s.model.trim();
  const platform = !!s.baseUrl && isPlatform({ baseUrl: s.baseUrl });
  if (platform) model = platformModels().find((m) => m.id === model)?.model.trim() ?? model;
  const family = platform || (s.baseUrl && isOpenRouter({ baseUrl: s.baseUrl })) ? model.replace(/^[\w.-]+\//, "") : model;
  if (VISION_MODELS.test(family)) return true;
  // On api.deepseek.com directly, `deepseek-chat` aliases DeepSeek-V4.1-Flash and `deepseek-v4-pro` also accepts images.
  return isDeepSeekHost(s.baseUrl) && /^deepseek-(chat|v4-pro)$/i.test(family);
}

/**
 * `provider` is the family a saved key belongs to (gc-server `ai_provider_keys.provider`): the three Claude
 * presets share one Anthropic key, the Gemini and Gemma presets one Google key.
 */
export interface AiPreset {
  id: string;
  label: string;
  short: string;
  baseUrl: string;
  /** For a gateway (`anyModel`), the model it starts with. */
  model: string;
  provider: string;
  /** A gateway to many models: the preset is its host, whatever model is picked there. */
  anyModel?: boolean;
}

export const AI_PRESETS: AiPreset[] = [
  { id: "deepseek", label: "DeepSeek V4.1 Flash (fast, vision)", short: "DeepSeek Flash", baseUrl: "https://api.deepseek.com", model: "deepseek-flash", provider: "deepseek" },
  { id: "deepseek-pro", label: "DeepSeek V4 Pro (complex CAD)", short: "DeepSeek V4 Pro", baseUrl: "https://api.deepseek.com", model: "deepseek-v4-pro", provider: "deepseek" },
  { id: "openai", label: "OpenAI", short: "GPT-4o mini", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", provider: "openai" },
  // Claude: the GraphiCAD server speaks Anthropic's native Messages API to this host (prompt caching,
  // thinking); without a server the browser uses its OpenAI-compatible endpoint at the same base URL.
  { id: "anthropic-opus", label: "Anthropic Claude Opus 5.5", short: "Claude Opus 5.5", baseUrl: "https://api.anthropic.com/v1", model: "claude-opus-5-5", provider: "anthropic" },
  { id: "anthropic-sonnet", label: "Anthropic Claude Sonnet 5.5", short: "Claude Sonnet 5.5", baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-5-5", provider: "anthropic" },
  { id: "anthropic-haiku", label: "Anthropic Claude Haiku 5.5", short: "Claude Haiku 5.5", baseUrl: "https://api.anthropic.com/v1", model: "claude-haiku-5-5", provider: "anthropic" },
  // Gemini 4 (aistudio.google.com/docs/models): text, images, PDF, audio and video in; tool calling; a 1M-token context.
  { id: "gemini-4-hydrogen", label: "Google Gemini 4 Hydrogen (fast, everyday)", short: "Gemini 4 Hydrogen", baseUrl: GEMINI_BASE, model: "gemini-4-hydrogen", provider: "gemini" },
  { id: "gemini-4-neon", label: "Google Gemini 4 Neon (frontier, fast)", short: "Gemini 4 Neon", baseUrl: GEMINI_BASE, model: "gemini-4-neon", provider: "gemini" },
  { id: "gemini-4-carbon", label: "Google Gemini 4 Carbon (strongest reasoning)", short: "Gemini 4 Carbon", baseUrl: GEMINI_BASE, model: "gemini-4-carbon", provider: "gemini" },
  { id: "gemini-4-argon", label: "Google Gemini 4 Argon (efficient reasoning)", short: "Gemini 4 Argon", baseUrl: GEMINI_BASE, model: "gemini-4-argon", provider: "gemini" },
  // Gemma 4, Google's open model (gemma.ai/deployment/gemini-api): Google hosts the two largest sizes on the
  // Gemini API, free tier only, so it runs on the user's own Gemini key and under that tier's rate limits; the
  // server never lends its key to it. A Gemma served by Ollama or vLLM is a Custom host.
  { id: "gemma-4-26b", label: "Google Gemma 4 26B A4B (open model, free tier)", short: "Gemma 4 26B", baseUrl: GEMINI_BASE, model: "gemma-4-26b-a4b-it", provider: "gemini" },
  { id: "gemma-4-31b", label: "Google Gemma 4 31B (open model, free tier)", short: "Gemma 4 31B", baseUrl: GEMINI_BASE, model: "gemma-4-31b-it", provider: "gemini" },
  { id: "openrouter", label: "OpenRouter (many models)", short: "OpenRouter", baseUrl: OPENROUTER_BASE, model: "anthropic/claude-sonnet-5.5", provider: "openrouter", anyModel: true },
  { id: "ollama", label: "Ollama (local)", short: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "llama3.2", provider: "ollama" },
  { id: "custom", label: "Custom", short: "Custom", baseUrl: "", model: "", provider: "custom" },
];

/**
 * Keys typed into this browser, by provider, for the providers not in use right now: `AiSettings` holds one
 * key, and switching models in the composer must not lose the other provider's. Local mode only; signed in,
 * keys go to the account (keyVault.ts).
 */
export function loadBrowserKeys(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(prefKey("ai.keys")) ?? "{}");
    return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1].trim())) : {};
  } catch {
    return {};
  }
}

export function saveBrowserKeys(keys: Record<string, string>): void {
  try {
    localStorage.setItem(prefKey("ai.keys"), JSON.stringify(Object.fromEntries(Object.entries(keys).filter(([, k]) => k.trim()))));
  } catch {
    /* private mode */
  }
}

/**
 * The model last used on each gateway preset (OpenRouter), so switching to another model in the composer and
 * back does not lose the one picked there.
 */
export function loadGatewayModels(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(prefKey("ai.models")) ?? "{}");
    return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1].trim())) : {};
  } catch {
    return {};
  }
}

function rememberGatewayModel(s: AiSettings): void {
  const p = AI_PRESETS.find((x) => x.anyModel && x.baseUrl === s.baseUrl.trim());
  if (!p || !s.model.trim()) return;
  try {
    localStorage.setItem(prefKey("ai.models"), JSON.stringify({ ...loadGatewayModels(), [p.provider]: s.model.trim() }));
  } catch {
    /* private mode */
  }
}

/**
 * Gemini 4 Hydrogen until someone picks another model: the Gemini key that talks (or the server's) then
 * types too, so one key sets up the whole Assistant. Saved settings are kept as they are.
 */
const DEFAULT_PRESET = AI_PRESETS.find((p) => p.id === "gemini-4-hydrogen")!;

export const DEFAULT_AI: AiSettings = {
  baseUrl: DEFAULT_PRESET.baseUrl,
  model: DEFAULT_PRESET.model,
  apiKey: "",
};

const isSettings = (v: unknown): v is AiSettings =>
  !!v && typeof v === "object" && typeof (v as AiSettings).baseUrl === "string" && typeof (v as AiSettings).model === "string" && typeof (v as AiSettings).apiKey === "string";

export function loadAiSettings(): AiSettings {
  try {
    const raw = localStorage.getItem(prefKey("ai"));
    const v: unknown = raw ? JSON.parse(raw) : undefined;
    return isSettings(v) ? { ...DEFAULT_AI, ...v } : { ...DEFAULT_AI };
  } catch {
    return { ...DEFAULT_AI };
  }
}

export function saveAiSettings(s: AiSettings): void {
  try {
    localStorage.setItem(prefKey("ai"), JSON.stringify({
      baseUrl: s.baseUrl.trim(),
      model: s.model.trim(),
      apiKey: s.apiKey,
      ...(s.dialect && s.dialect !== "auto" ? { dialect: s.dialect } : {}),
      ...(s.vision && s.vision !== "auto" ? { vision: s.vision } : {}),
      ...(workspaceOf(s) ? { workspaceId: workspaceOf(s) } : {}),
      ...(s.keyOnServer ? { keyOnServer: true } : {}),
    }));
  } catch {
    /* private mode */
  }
  rememberGatewayModel(s);
}

export function presetOf(s: AiSettings): string {
  const hit = AI_PRESETS.find((p) => p.id !== "custom" && p.baseUrl === s.baseUrl.trim() && (p.anyModel || p.model === s.model.trim()));
  return hit?.id ?? "custom";
}

/** 10/8, 172.16/12, 192.168/16, or an IPv6 unique local address (fc00::/7): gc-server's `http_host_ok`. */
function privateHost(host: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  // The first byte is fc or fd only when the first group has all four digits ("fd12:…", not "fc::1").
  return /^f[cd][0-9a-f]{2}:/i.test(host);
}

/**
 * Local Ollama (and other loopback hosts) typically have no API key, nor does a model server on a private
 * network over plain http (Ollama or vLLM on a VM next to the Thrivima server): the proxy sends those
 * without one (api/ai.rs), so the browser must not hold them back.
 */
export function needsApiKey(s: Pick<AiSettings, "baseUrl">): boolean {
  try {
    const url = new URL(s.baseUrl.trim());
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") return false;
    return !(url.protocol === "http:" && privateHost(host));
  } catch {
    return true;
  }
}

export function ready(s: AiSettings): boolean {
  return !!s.baseUrl.trim() && !!s.model.trim() && (!needsApiKey(s) || !!s.apiKey.trim() || !!s.keyOnServer);
}

/** The saved-key family of these settings: a preset's, else guessed from the host, else `custom`. */
export function providerOf(s: Pick<AiSettings, "baseUrl" | "model">): string {
  if (isPlatform(s)) return "thrivima";
  const hit = AI_PRESETS.find((p) => p.id !== "custom" && p.baseUrl === s.baseUrl.trim());
  if (hit) return hit.provider;
  let host = "";
  try {
    host = new URL(s.baseUrl.trim()).hostname;
  } catch {
    return "custom";
  }
  if (host === "anthropic.com" || host.endsWith(".anthropic.com")) return "anthropic";
  if (host === "api.openai.com") return "openai";
  if (host === "api.deepseek.com") return "deepseek";
  if (host === "generativelanguage.googleapis.com") return "gemini";
  if (isOpenRouter(s)) return "openrouter";
  return "custom";
}

/** Fields a chat request names the key with: a key in this browser, or the saved key's provider. */
export function keyFields(s: AiSettings): { api_key: string; provider?: string } {
  if (s.apiKey.trim() || !s.keyOnServer) return { api_key: s.apiKey };
  return { api_key: "", provider: providerOf(s) };
}
