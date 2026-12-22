/**
 * The Assistant on Thrivima's own keys (gc-server api/platform.rs): which models the user's plan may pick,
 * how much of their AI allowance is used, and the refusals the server sends when a limit is reached.
 *
 * Users see a share and a reset date, never dollars: the dollar amounts live in the admin console.
 */
import { ApiError } from "../api/http";

export type Tier = "guest" | "free" | "trial" | "paid";

export interface PlatformModel {
  id: string;
  model: string;
  label: string;
  provider: string | null;
  provider_label: string | null;
  family: string;
  free: boolean;
  default: boolean;
  /** "team" for an organization-configured model (`om_…`), "platform" for Thrivima's own. */
  source?: "platform" | "team";
  org_id?: string;
  org_name?: string;
}

export interface TeamVoiceConfig {
  org_id: string;
  org_name: string;
  engine: string;
  gemini_voice: string;
  gemini_voice_model: string;
  eleven_voice_id: string;
  has_gemini_key: boolean;
  has_eleven_key: boolean;
}

export interface TeamAiPolicy {
  allow_member_byok: boolean;
  byok_disabled_by?: string | null;
  show_thrivima_default: boolean;
  thrivima_hidden_by?: string | null;
  team_voice?: TeamVoiceConfig | null;
}

export interface Share {
  percent: number;
  resets_at: number;
}

export interface Allowance {
  tier: Tier;
  metered: boolean;
  paused: boolean;
  state: "ok" | "low" | "out";
  month?: Share;
  day?: Share;
  site_out?: boolean;
  /** Guests: Assistant messages left today. */
  messages?: { left: number; total: number; resets_at: number };
  talk?: boolean;
  /** Guests: the human check to pass before the first message. */
  turnstile_site_key?: string;
}

/** Why the server refused a request on its keys (402 `error.details.kind`). */
export type LimitKind = "monthly" | "daily" | "site" | "guest_budget" | "guest_messages" | "guest_talk" | "busy" | "paused" | "model" | "unavailable" | "turnstile";

export interface LimitInfo {
  kind: LimitKind;
  message: string;
  tier?: Tier;
  resetsAt?: number;
  signup?: boolean;
  siteKey?: string;
}

/** The limit behind an error, when it is one of the server's AI limits. */
export function limitOf(e: unknown): LimitInfo | null {
  if (!(e instanceof ApiError) || e.status !== 402) return null;
  const err = (e.body as { error?: { message?: string; details?: Record<string, unknown> } } | undefined)?.error;
  const d = err?.details;
  if (!d || typeof d.kind !== "string") return null;
  return {
    kind: d.kind as LimitKind,
    message: err?.message ?? e.message,
    tier: typeof d.tier === "string" ? (d.tier as Tier) : undefined,
    resetsAt: typeof d.resets_at === "number" ? d.resets_at : undefined,
    signup: d.signup === true,
    siteKey: typeof d.site_key === "string" ? d.site_key : undefined,
  };
}

/** "on 1 January" / "tomorrow" / "in 3 hours": when a limit resets, in the user's time zone. */
export function resetText(at: number | undefined, now = Date.now()): string {
  if (!at) return "";
  const ms = at - now;
  if (ms <= 0) return "now";
  if (ms < 90 * 60_000) return `in ${Math.max(1, Math.round(ms / 60_000))} minutes`;
  if (ms < 20 * 3600_000) return `in ${Math.round(ms / 3600_000)} hours`;
  const d = new Date(at);
  const tomorrow = new Date(now + 86_400_000);
  if (d.toDateString() === tomorrow.toDateString()) return "tomorrow";
  return `on ${d.toLocaleDateString(undefined, { day: "numeric", month: "long" })}`;
}

// ------------------------------------------------------------------ store

interface State {
  models: PlatformModel[] | null;
  allowance: Allowance | null;
  teamPolicy: TeamAiPolicy | null;
}

let state: State = { models: null, allowance: null, teamPolicy: null };
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;
let turnstileToken: string | null = null;

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const f of listeners) f();
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url, { credentials: "include" });
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

/** Fetches the models and the allowance again (after a request, a sign-in, an upgrade). */
export function refreshPlatform(): Promise<void> {
  loading = Promise.all([
    getJson<{
      models?: PlatformModel[];
      allow_member_byok?: boolean;
      byok_disabled_by?: string | null;
      show_thrivima_default?: boolean;
      thrivima_hidden_by?: string | null;
      team_voice?: TeamVoiceConfig | null;
    }>("/api/ai/platform-models"),
    getJson<Allowance>("/api/ai/allowance"),
  ]).then(([m, a]) =>
    set({
      models: Array.isArray(m?.models) ? m.models : [],
      allowance: a && typeof a === "object" && typeof a.tier === "string" ? a : null,
      teamPolicy:
        m && typeof m.allow_member_byok === "boolean"
          ? {
              allow_member_byok: m.allow_member_byok,
              byok_disabled_by: m.byok_disabled_by ?? null,
              show_thrivima_default: m.show_thrivima_default ?? true,
              thrivima_hidden_by: m.thrivima_hidden_by ?? null,
              team_voice: m.team_voice ?? null,
            }
          : null,
    }),
  );
  return loading;
}

export function subscribePlatform(f: () => void): () => void {
  listeners.add(f);
  if (!loading) void refreshPlatform();
  return () => listeners.delete(f);
}

export const platformState = (): State => state;
export const platformModels = (): PlatformModel[] => state.models ?? [];
export const allowance = (): Allowance | null => state.allowance;
export const teamPolicy = (): TeamAiPolicy | null => state.teamPolicy;

/** The model a plan starts on: the server's default for it, else the first it may use. */
export function defaultPlatformModel(): PlatformModel | null {
  const ms = platformModels();
  return ms.find((m) => m.default) ?? ms[0] ?? null;
}

/** A guest's Turnstile token, sent with their next request on the platform's keys (once). */
export function setTurnstileToken(token: string | null): void {
  turnstileToken = token;
}
export function takeTurnstileToken(): string | null {
  const t = turnstileToken;
  turnstileToken = null;
  return t;
}
/** Puts a taken Turnstile token back after a transient failure so a retry still carries it. */
export function restoreTurnstileToken(token: string): void {
  if (!turnstileToken) turnstileToken = token;
}

/** For tests. */
export function resetPlatformForTests(next: Partial<State> = {}): void {
  state = { models: null, allowance: null, teamPolicy: null, ...next };
  loading = Promise.resolve();
}
