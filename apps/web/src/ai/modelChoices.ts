/**
 * The models the composer can send to, and whose key each would use. Which key a request carries used to
 * be decided out of sight (llm.ts, keyFields, withGeminiKey); the picker beside Send shows it and offers
 * only models that have one: a key in this browser, the Gemini key from Talk, a key saved to the account
 * (within the org's host allowlist), or this server's Gemini key.
 */
import { phrase } from "../i18n";
import type { AiKeyMeta, AiPolicy } from "./keyVault";
import type { PlatformModel } from "./platform";
import { AI_PRESETS, isGemini, isPlatform, needsApiKey, PLATFORM_BASE, presetOf, providerOf, serverLends, type AiSettings } from "./settings";

/** Where the key of a request comes from, in the order llm.ts tries them. */
export type KeySource = "browser" | "talk" | "account" | "server" | "local" | "missing";

export interface KeyInventory {
  /** Keys saved to the account; null without a server session. */
  account: AiKeyMeta[] | null;
  policy: AiPolicy | null;
  /** Keys typed into this browser for providers not in use (settings.ts `loadBrowserKeys`). */
  browser: Record<string, string>;
  /** The Gemini key from Talk's settings is set. */
  talkKey: boolean;
  /** This server lends its Gemini key. */
  serverGemini: boolean;
  /** The model last used on each gateway such as OpenRouter (settings.ts `loadGatewayModels`). */
  models?: Record<string, string>;
  /** The models the user's plan may use on Thrivima's keys (platform.ts); empty when there are none. */
  platform?: PlatformModel[];
}

/** The picker id of a model on Thrivima's keys. */
export const platformChoiceId = (id: string) => `platform:${id}`;

export interface ModelChoice {
  /** A preset id, or `current` for settings that are not a preset. */
  id: string;
  /** What the picker shows: model, then key source. */
  label: string;
  /** The model's short name. */
  name: string;
  model: string;
  source: KeySource;
  sourceLabel: string;
  /** What the tooltip says about the route and the key: "through OpenRouter, using …". */
  sourceSentence: string;
}

/** Short, for the picker's rows. */
export const SOURCE_LABEL: Record<KeySource, string> = {
  browser: "browser key",
  talk: "Talk's Gemini key",
  account: "saved key",
  server: "Thrivima's key",
  local: "no key needed",
  missing: "no key yet",
};

/** In full, for the picker's tooltip: "Messages go to <model>, <this>." */
export const SOURCE_SENTENCE: Record<KeySource, string> = {
  browser: "using the key typed into this browser",
  talk: "using the Gemini key from Talk's settings",
  account: "using the key saved to your Thrivima account",
  server: "on Thrivima's key, counted toward your AI allowance",
  local: "on a local host that needs no key",
  missing: "but there is no key for it yet: open Set up another model",
};

function hostOf(url: string): string {
  try {
    return new URL(url.trim()).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return "";
  }
}

/** gc-server `host_allowed`: exact and case-insensitive, `*.d` for any subdomain of d, empty allows all. */
export function hostAllowed(host: string, list: readonly string[]): boolean {
  return !list.length || list.some((e) => {
    const x = e.trim().toLowerCase();
    return x.startsWith("*.") ? host.endsWith(`.${x.slice(2)}`) : host === x.replace(/^\[|\]$/g, "");
  });
}

/** An account key the org lets these settings use. */
function accountKeyFor(s: Pick<AiSettings, "baseUrl" | "model">, inv: KeyInventory): AiKeyMeta | null {
  if (!inv.account || inv.policy?.byok_enabled === false) return null;
  const provider = providerOf(s);
  const hit = inv.account.find((k) => k.provider === provider);
  if (!hit) return null;
  const host = hostOf(s.baseUrl);
  return (inv.policy?.allowlists ?? []).every(([, list]) => hostAllowed(host, list)) ? hit : null;
}

function accountKey(s: Pick<AiSettings, "baseUrl" | "model">, inv: KeyInventory): boolean {
  return accountKeyFor(s, inv) !== null;
}

/** Whose key a request with these settings carries (llm.ts: a key here first, then Talk's for Gemini, the account's, the server's). */
export function keySourceOf(s: AiSettings, inv: KeyInventory): KeySource {
  if (s.apiKey.trim()) return "browser";
  if (isGemini(s) && inv.talkKey) return "talk";
  // Not loaded yet (null): the request names the saved key all the same.
  if (s.keyOnServer && (inv.account === null || accountKey(s, inv))) return "account";
  if (isPlatform(s)) return (inv.platform ?? []).some((m) => m.id === s.model.trim() || m.model === s.model.trim()) ? "server" : "missing";
  if (serverLends(s) && (inv.serverGemini || (inv.platform ?? []).length > 0)) return "server";
  if (!needsApiKey(s)) return "local";
  return "missing";
}

/** The gateway these settings go through (OpenRouter), named so the picker never hides the middleman. */
function gatewayOf(s: AiSettings): string | null {
  const p = AI_PRESETS.find((x) => x.id === presetOf(s));
  return p?.anyModel ? p.short : null;
}

function shortOf(s: AiSettings, inv?: KeyInventory): string {
  if (isPlatform(s)) {
    const m = (inv?.platform ?? []).find((x) => x.id === s.model.trim() || x.model === s.model.trim());
    return m?.label ?? "Thrivima AI";
  }
  const gateway = gatewayOf(s);
  if (gateway) return `${s.model.trim() || "No model"} via ${gateway}`;
  const p = AI_PRESETS.find((x) => x.id === presetOf(s));
  if (p && p.id !== "custom") return p.short;
  const host = hostOf(s.baseUrl);
  return host ? `${s.model.trim()} (${host})` : s.model.trim() || "No model";
}

/** These settings switched to `preset`: its host and model, and the key that provider would use. */
export function withPreset(s: AiSettings, presetId: string, inv: KeyInventory): AiSettings {
  if (presetId.startsWith("platform:")) return { baseUrl: PLATFORM_BASE, model: presetId.slice("platform:".length), apiKey: "" };
  const p = AI_PRESETS.find((x) => x.id === presetId);
  if (!p || p.id === "custom") return s;
  const same = providerOf(s) === p.provider;
  // A gateway keeps the model picked there: the current one, else the last one used.
  const model = p.anyModel ? (same && s.model.trim()) || inv.models?.[p.provider] || p.model : p.model;
  const next: AiSettings = {
    baseUrl: p.baseUrl,
    model,
    apiKey: same ? s.apiKey : inv.browser[p.provider] ?? "",
    ...(same && s.dialect ? { dialect: s.dialect } : {}),
    ...(same && s.vision ? { vision: s.vision } : {}),
    ...(same && s.workspaceId ? { workspaceId: s.workspaceId } : {}),
  };
  const acct = accountKeyFor(next, inv);
  if (acct) {
    next.keyOnServer = true;
    if (!next.workspaceId && acct.workspace_id) next.workspaceId = acct.workspace_id;
  }
  return next;
}

/**
 * Switch to the picked preset. The key in this browser for the provider being left is set aside in
 * `browser`, and the one for the provider picked comes back out of it, so switching back and forth
 * never loses a key.
 */
export function pickModel(s: AiSettings, presetId: string, inv: KeyInventory): { settings: AiSettings; browser: Record<string, string> } {
  const settings = withPreset(s, presetId, inv);
  if (settings === s) return { settings, browser: inv.browser };
  const browser = { ...inv.browser };
  const from = providerOf(s);
  const to = providerOf(settings);
  if (from !== to) {
    if (s.apiKey.trim()) browser[from] = s.apiKey;
    delete browser[to];
  }
  return { settings, browser };
}

/**
 * The picker's options: the current model always (even without a key, so the trigger says so), then every
 * preset that has a key to run with. Ollama only when it is the current model: whether it runs here is
 * not known.
 */
export function modelChoices(s: AiSettings, inv: KeyInventory): ModelChoice[] {
  const byokDisabled = inv.policy?.byok_enabled === false;
  const choice = (id: string, t: AiSettings): ModelChoice => {
    const source = keySourceOf(t, inv);
    const name = shortOf(t, inv);
    const platModel = isPlatform(t) ? (inv.platform ?? []).find((x) => x.id === t.model.trim() || x.model === t.model.trim()) : undefined;
    const isTeam = platModel?.source === "team";
    const sourceLabel = isTeam ? (platModel?.org_name || "Team AI") : SOURCE_LABEL[source];
    const gateway = gatewayOf(t);
    const sourceSentence = isTeam
      ? `on ${platModel?.org_name ? `${platModel.org_name}'s` : "your team's"} configured AI key`
      : `${gateway ? `through ${gateway}, ` : ""}${SOURCE_SENTENCE[source]}`;
    return { id, label: `${name} · ${sourceLabel}`, name, model: t.model.trim(), source, sourceLabel, sourceSentence };
  };
  const current = presetOf(s);
  const out: ModelChoice[] = [];
  // Team & Thrivima models first: they need no personal key. The current one keeps its place even when the plan no longer has it.
  const onPlatform = isPlatform(s);
  for (const m of inv.platform ?? []) out.push(choice(platformChoiceId(m.id), { baseUrl: PLATFORM_BASE, model: m.id, apiKey: "" }));
  if (onPlatform && !out.some((c) => c.id === platformChoiceId(s.model.trim()))) out.unshift(choice("current", s));
  if (byokDisabled && out.length > 0) return out;
  if (current === "custom" && !onPlatform) out.push(choice("current", s));
  for (const p of AI_PRESETS) {
    if (p.id === "custom") continue;
    if (p.id === current) {
      out.push(choice(p.id, s));
      continue;
    }
    if (byokDisabled) continue;
    if (p.id === "ollama") continue;
    const c = choice(p.id, withPreset(s, p.id, inv));
    if (c.source !== "missing" && c.source !== "local") out.push(c);
  }
  return out;
}

/** Whose account a model runs on, for a phone: nobody there has asked about keys. */
const PHONE_SOURCE: Record<KeySource, string> = {
  browser: "your account",
  talk: "your account",
  account: "your account",
  server: "included",
  local: "your own computer",
  missing: "not set up",
};

/**
 * The picker on a phone: what can really be chosen, or null when that is nothing, and the row is left out. A setting
 * from before the plan had models of its own is not a second choice: its messages go to the plan's model.
 */
export function phoneChoices(choices: readonly ModelChoice[]): { id: string; label: string }[] | null {
  const plan = choices.some((c) => c.id.startsWith("platform:"));
  const real = choices.filter((c) => c.source !== "missing" && !(plan && c.source === "server" && !c.id.startsWith("platform:")));
  return real.length > 1 ? real.map((c) => ({ id: c.id, label: `${c.name} (${phrase(PHONE_SOURCE[c.source])})` })) : null;
}
