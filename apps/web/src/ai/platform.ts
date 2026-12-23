/**
 * The Assistant on Thrivima's own keys (gc-server api/platform.rs): which models the user's plan may pick,
 * how much of their AI allowance is used, and the refusals the server sends when a limit is reached.
 *
 * Users see a share and a reset date, never dollars: the dollar amounts live in the admin console.
 */
import { ApiError } from "../api/http";
import { currentLanguage, phrase, t, tn } from "../i18n";
import { type CoinPrices, type Coins, type CoinUse, parseCoins } from "./coins";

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
  /** What a request costs at most on this model, by its size. */
  prices?: CoinPrices;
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
  /** Guests: Assistant messages left today, or, without `resets_at`, left at all. */
  messages?: { left: number; total: number; resets_at: number | null };
  talk?: boolean;
  /** The balance and prices people see (coins.ts); none when this server does not count coins. */
  coins?: Coins | null;
  /** Guests: the human check to pass before the first message. */
  turnstile_site_key?: string;
  /** Why the next request would be refused, however small: the 402's details and message. Not from older servers. */
  refusal?: Record<string, unknown> | null;
}

/** Why the server refused a request on its keys (402 `error.details.kind`). */
export type LimitKind = "monthly" | "daily" | "site" | "guest_budget" | "guest_messages" | "guest_talk" | "busy" | "paused" | "model" | "unavailable" | "turnstile" | "coins" | "quote" | "too_long";

export interface LimitInfo {
  kind: LimitKind;
  message: string;
  tier?: Tier;
  resetsAt?: number;
  signup?: boolean;
  siteKey?: string;
  /** "coins": what this request may cost, and what is left. "quote": what carrying on may cost. */
  needed?: number;
  left?: number;
  /** A guest: it was everyone on this internet address together who used today's. */
  shared?: boolean;
  /** Their requests cost more than their price, so the coins ended before they were all spent. */
  early?: boolean;
  /** Their own are used up, and they came once: no more come by waiting. */
  once?: boolean;
  /** "too_long": most of it is in the attached files, not in the chat. */
  files?: boolean;
  /** "too_long": the chat had nothing before it, so a new one would be just as long. Not the server's: the chat knows. */
  alone?: boolean;
}

/** The limit behind an error, when it is one of the server's AI limits. */
export function limitOf(e: unknown): LimitInfo | null {
  if (!(e instanceof ApiError) || e.status !== 402) return null;
  const err = (e.body as { error?: { message?: string; details?: Record<string, unknown> } } | undefined)?.error;
  return limitFrom(err?.details, err?.message ?? e.message);
}

function limitFrom(d: Record<string, unknown> | null | undefined, message: string): LimitInfo | null {
  if (!d || typeof d.kind !== "string") return null;
  return {
    kind: d.kind as LimitKind,
    message,
    tier: typeof d.tier === "string" ? (d.tier as Tier) : undefined,
    resetsAt: typeof d.resets_at === "number" ? d.resets_at : undefined,
    signup: d.signup === true,
    // Only what a coin refusal carries, so the others keep the shape they had.
    ...(typeof d.needed === "number" ? { needed: d.needed } : typeof d.coins === "number" ? { needed: d.coins } : {}),
    ...(typeof d.left === "number" ? { left: d.left } : {}),
    shared: d.shared === true,
    ...(d.early === true ? { early: true } : {}),
    ...(d.period === "once" ? { once: true } : {}),
    siteKey: typeof d.site_key === "string" ? d.site_key : undefined,
    // The server says which only in its sentence.
    ...(d.kind === "too_long" && /attached files/i.test(message) ? { files: true } : {}),
  };
}

/** "on 1 January" / "tomorrow" / "in 3 hours": when a limit resets, in the user's time zone and the interface's language. */
export function resetText(at: number | undefined, now = Date.now()): string {
  if (!at) return "";
  const ms = at - now;
  if (ms <= 0) return phrase("now");
  if (ms < 90 * 60_000) return tn("when.minutes", Math.max(1, Math.round(ms / 60_000)));
  if (ms < 20 * 3600_000) return tn("when.hours", Math.round(ms / 3600_000));
  const d = new Date(at);
  const tomorrow = new Date(now + 86_400_000);
  if (d.toDateString() === tomorrow.toDateString()) return phrase("tomorrow");
  return t("when.on", { date: d.toLocaleDateString(currentLanguage() === "en" ? undefined : currentLanguage(), { day: "numeric", month: "long" }) });
}

/** What a guest has left, in the simple view's words: every request counts, a new design or a change to one. */
export function triesText({ left, resets_at }: NonNullable<Allowance["messages"]>): string {
  if (!resets_at) return left <= 0 ? phrase("You've used your free tries.") : tn("coins.triesLeftOnce", left);
  return left <= 0 ? phrase("You've used today's free tries.") : tn("coins.triesLeft", left);
}

// ------------------------------------------------------------------ store

/** Why coins stop coming back (409 of `/ai/coins/refund`): as often as they can today, this month, or at all. */
export interface RefundRefusal {
  reason: "daily" | "monthly" | "once";
  /** It was everyone on this internet address together. */
  shared?: boolean;
  resets_at?: number;
}

interface State {
  models: PlatformModel[] | null;
  allowance: Allowance | null;
  teamPolicy: TeamAiPolicy | null;
  /** Until its day or month is over (one for good has none), coins come back again, or the plan changes. */
  refundRefusal: RefundRefusal | null;
}

let state: State = { models: null, allowance: null, teamPolicy: null, refundRefusal: null };
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;
let turnstileToken: string | null = null;

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const f of listeners) f();
}

/** Null: the server said no (or has no such page). Undefined: it did not answer, so what was known still stands. */
async function getJson<T>(url: string): Promise<T | null | undefined> {
  try {
    const r = await fetch(url, { credentials: "include" });
    if (r.status >= 500) return undefined;
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return undefined;
  }
}

/** Which answer is awaited: the last one asked for. */
let asked = 0;

/** Fetches the models and the allowance again (after a request, a sign-in, an upgrade). */
export function refreshPlatform(): Promise<void> {
  const mine = ++asked;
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
  ]).then(([m, a]) => {
    // An older answer is about what was then, and about who asked: a guest's that comes late would stand where the
    // account's coins are. Whoever waited for it gets the newest.
    if (mine !== asked) return loading ?? undefined;
    set({
      // It was about the plan they had: a guest who signed up starts afresh.
      refundRefusal: a && state.allowance && a.tier !== state.allowance.tier ? null : refundRefusal(),
      models: Array.isArray(m?.models) ? m.models : m === undefined && state.models?.length ? state.models : [],
      // Offline, the balance stays on screen as it was last known instead of vanishing.
      allowance: a === undefined ? state.allowance : a && typeof a === "object" && typeof a.tier === "string" ? { ...a, coins: ownCoins(parseCoins(a.coins), limitFrom(a.refusal, "")) } : null,
      teamPolicy:
        m && typeof m.allow_member_byok === "boolean"
          ? {
              allow_member_byok: m.allow_member_byok,
              byok_disabled_by: m.byok_disabled_by ?? null,
              show_thrivima_default: m.show_thrivima_default ?? true,
              thrivima_hidden_by: m.thrivima_hidden_by ?? null,
              team_voice: m.team_voice ?? null,
            }
          : m === undefined
            ? state.teamPolicy
            : null,
    });
  });
  // Once it is known who asks: a request whose page was closed under it is settled by the next page, whichever that is.
  void loading.then(settleClosedPages);
  return loading;
}

/** Everyone together has used up the day, for an account: the server's "unavailable" with a time. */
const everyoneOut = (l: LimitInfo): boolean => l.kind === "unavailable" && !!l.resetsAt;

/** The refusal is about what someone has, or may use of it now, and not about this one request or the model. */
export const aboutCoins = (l: LimitInfo): boolean => /^(guest_messages|guest_budget|monthly|daily|site|coins)$/.test(l.kind) || everyoneOut(l);

/**
 * The person's own coins are not used up, they only can't be used until a time: others used the day up, or their work
 * cost more than a day's share of it. So for coins that come once; a month's only wait where everyone's day is over.
 */
export function onlyWaits(l: LimitInfo, period: Coins["period"] | undefined): boolean {
  if (everyoneOut(l)) return true;
  if (period !== "once" || l.once) return false;
  return !!l.shared || l.kind === "guest_budget" || l.kind === "site" || l.kind === "daily" || (l.kind === "monthly" && !!l.early) || (l.kind === "guest_messages" && !!l.resetsAt);
}

/** The server says 0 while nothing works; what a month's coins really are is beside it. Those that come once: parseCoins. */
function ownCoins(c: Coins | null, refusal: LimitInfo | null): Coins | null {
  if (c?.period !== "month" || !refusal || !everyoneOut(refusal) || c.period_left == null) return c;
  return { ...c, left: Math.max(0, Math.floor(Math.min(c.period_left, c.today_left ?? c.period_left))) };
}

/**
 * A request was refused: what that says is true from this moment, in the header, the box and the card alike, and not
 * only once the balance has been asked for again. The number and the refusal once stood side by side and disagreed.
 */
export function tookRefusal(l: LimitInfo): void {
  const a = state.allowance;
  if (a && aboutCoins(l)) {
    const c = a.coins;
    // Coins that come once are used up only when it says so: a full Wi-Fi leaves them to their owner.
    const theirs = !!c && onlyWaits(l, c.period);
    const left = l.kind === "coins" ? (l.left ?? c?.left ?? 0) : theirs ? (c?.left ?? 0) : 0;
    set({
      allowance: {
        ...a,
        ...(c ? { coins: { ...c, left, period_left: theirs || l.kind === "daily" || l.kind === "coins" ? c.period_left : left, today_left: c.today_left == null ? c.today_left : Math.min(c.today_left, left) } } : {}),
        ...(a.messages && l.kind !== "coins" ? { messages: { ...a.messages, left: 0 } } : {}),
        refusal: { kind: l.kind, message: l.message, tier: l.tier, resets_at: l.resetsAt, signup: l.signup, shared: l.shared, early: l.early, needed: l.needed, left: l.left, ...(l.once ? { period: "once" } : {}) },
      },
    });
  }
  // An answer that was on its way is about before: this one takes its place.
  void refreshPlatform();
}

/** Someone signed out: what was known, and what is still on its way, is about them. Asked anew for whoever is looking. */
export function forgetPlatform(): void {
  asked++;
  loading = null;
  set({ models: null, allowance: null, refundRefusal: null });
  if (listeners.size) void refreshPlatform();
}

/** The storage key prefix of the requests in progress (agent/unfinished.ts). */
export const UNFINISHED = "graphicad.ai.unfinished.";

/** Almost always there is none, and then its code is not even loaded. */
function settleClosedPages(): void {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i)?.startsWith(UNFINISHED)) return void import("./agent/unfinished").then((m) => m.settleUnfinished());
    }
  } catch {
    /* no storage: nothing was kept */
  }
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

/**
 * What the server would say to a request sent now, or null when it would take it. Too few coins is not among them where
 * there are coins: the price beside the button says that, for the very words in the box.
 */
export function refusalNow(a = state.allowance, now = Date.now()): LimitInfo | null {
  const l = limitFrom(a?.refusal, typeof a?.refusal?.message === "string" ? a.refusal.message : "");
  if (!l || (l.resetsAt && l.resetsAt <= now) || (l.kind === "coins" && a?.coins)) return null;
  return l;
}

/** The balance people see, or null where there are no coins (own keys only, credits off, an older server). */
export const coinsNow = (): Coins | null => state.allowance?.coins ?? null;

/** The balance and the last requests with what each really cost, for the coins page. */
export async function loadCoinUse(request?: string): Promise<CoinUse[]> {
  const r = await getJson<{ recent?: CoinUse[] }>(`/api/ai/coins${request ? `?request=${encodeURIComponent(request)}` : ""}`);
  return Array.isArray(r?.recent) ? r.recent : [];
}

/**
 * What a finished request cost. The last step is charged just after its answer ends, so ask again shortly while the
 * server still says it is not settled; null when it never says.
 */
export async function coinsUsed(request: string): Promise<CoinUse | null> {
  let last: CoinUse | null = null;
  for (const wait of [0, 400, 1200]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    last = (await loadCoinUse(request))[0] ?? null;
    if (last?.settled) break;
  }
  return last;
}

/** The limit on coins coming back, while it stands: yesterday's says nothing about today. */
export function refundRefusal(now = Date.now()): RefundRefusal | null {
  const r = state.refundRefusal;
  return r && !(r.resets_at && r.resets_at <= now) ? r : null;
}

/** What the server said to a request's coins coming back. */
export interface RefundAnswer {
  /** They are back: just now, or since an earlier time it was asked. */
  back: boolean;
  /** How many came back just now; 0 when nothing had been taken. */
  returned?: number;
  /** Why not. `unknown`: it has no such request of this person's. `no_answer`: it could not be asked, so it may still say yes. */
  why?: "late" | RefundRefusal["reason"] | "unknown" | "no_answer";
}

const refundPost = (request: string): RequestInit => ({ method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ request }) });

/** A request that made nothing gives its coins back; the server decides (once each, a few a day). */
export async function refundCoins(request: string): Promise<RefundAnswer> {
  try {
    const r = await fetch("/api/ai/coins/refund", refundPost(request));
    const body = (await r.json().catch(() => null)) as { returned?: unknown; error?: { details?: { reason?: string } } } | null;
    if (r.ok) {
      set({ refundRefusal: null });
      return { back: true, ...(typeof body?.returned === "number" ? { returned: body.returned } : {}) };
    }
    if (r.status === 409) {
      const d = body?.error?.details;
      if (d?.reason === "already") return { back: true };
      // "late" is about that one request: it does not lift a limit, nor is it one.
      if (d?.reason === "daily" || d?.reason === "monthly" || d?.reason === "once") {
        set({ refundRefusal: d as RefundRefusal });
        return { back: false, why: d.reason };
      }
      return { back: false, why: "late" };
    }
    // Signed out for now, too many questions or a server in trouble: ask again later. Anything else is a no.
    return { back: false, why: r.status === 401 || r.status === 429 || r.status >= 500 ? "no_answer" : "unknown" };
  } catch {
    return { back: false, why: "no_answer" };
  }
}

/** The same as the page closes: nobody hears the answer, and the request may be too old for it when they next come. */
export function refundOnClose(request: string): void {
  void fetch("/api/ai/coins/refund", { ...refundPost(request), keepalive: true }).catch(() => undefined);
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
  state = { models: null, allowance: null, teamPolicy: null, refundRefusal: null, ...next };
  loading = Promise.resolve();
}
