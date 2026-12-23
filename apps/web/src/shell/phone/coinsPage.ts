/**
 * What the coins page says, worked out from the server's answer (CoinsSheet.tsx draws it). Every state is said in
 * words, never by a colour: how many are left, when more come, what things cost and what each request took. Sentences
 * with a number or a day in them come out in the interface's language; `label`, `rules` and the words of `took` are
 * English for phrase(), which leaves the others as they are.
 */
import { type CoinUse, type Coins, coinWord, costInText, type JobSize } from "../../ai/coins";
import type { RefundRefusal } from "../../ai/platform";
import type { CoinSales } from "../../cloud/types";
import { currentLanguage, numText, phrase, t, tn } from "../../i18n";

/** What the server says beside the balance: the month's part when today's share is the smaller of the two. */
export type CoinsAnswer = Coins & { period_left?: number | null };

const DAY = 86_400_000;
const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
/** Whole days from now to then, by the calendar where the person is. */
const daysTo = (at: number, now: number) => Math.round((midnight(at) - midnight(now)) / DAY);
const dateWords = (at: number, now: number) =>
  new Date(at).toLocaleDateString(currentLanguage() === "en" ? "en-IN" : currentLanguage(), { day: "numeric", month: "long", ...(new Date(at).getFullYear() !== new Date(now).getFullYear() && Math.abs(at - now) > 300 * DAY ? { year: "numeric" } : {}) });

/** When coins come: "later today", "tomorrow morning", "on 1 January". No hours and minutes: a clock running down is a push. */
export function comesWords(at: number, now: number): string {
  const d = daysTo(at, now);
  return !at ? phrase("soon") : d <= 0 ? phrase("later today") : d === 1 ? phrase(new Date(at).getHours() < 12 ? "tomorrow morning" : "tomorrow") : t("when.on", { date: dateWords(at, now) });
}

/**
 * When coins were used: "Today", "Yesterday", "18 December". `once`: "6:05 pm" for today, because beside coins that come
 * once "today" reads as a day's coins.
 */
export function usedWords(at: number, now: number, once = false): string {
  const d = daysTo(at, now);
  if (d >= 0 && once) return new Date(at).toLocaleTimeString(currentLanguage() === "en" ? "en-IN" : currentLanguage(), { hour: "numeric", minute: "2-digit" });
  return d >= 0 ? phrase("Today") : d === -1 ? phrase("Yesterday") : dateWords(at, now);
}

export interface CoinsPage {
  left: number;
  /** Under the number: "of 50 this month". */
  of: string;
  /** How much of it is left, 0 to 1. */
  share: number;
  /** What to know about the balance, one short sentence each. */
  lines: string[];
  /** What things cost. */
  costs: { label: string; cost: string }[];
  /** The rules, one sentence each. */
  rules: string[];
}

/**
 * The limit on coins coming back, once this person has met it: the page promises that they come back, so it also says
 * when they stop. How often they came back today is counted in the list, by the server's own day.
 */
export function backNote(refusal: RefundRefusal | null, uses: readonly CoinUse[], now: number, once = false): string | null {
  if (!refusal) return null;
  // Beside coins that come once, "more tomorrow" reads as new coins.
  if (once || refusal.reason === "once") return phrase("Your coins came back as often as they can.");
  const resets = refusal.resets_at ?? 0;
  const when = comesWords(resets, now);
  if (refusal.reason === "monthly") return t("coins.backMonth", { when });
  if (refusal.shared) return t("coins.backShared", { when });
  const n = uses.filter((u) => u.refunded && u.at >= resets - DAY).length;
  return n ? tn("coins.backToday", n, { when }) : null;
}

export interface CoinsPageOptions {
  /** They have a plan. */
  paid?: boolean;
  /** Whether coins can be bought (cloud/types.ts CoinSales); null: not known, or nobody asked. */
  sales?: CoinSales | null;
  /** The home there has ready-made designs: they cost nothing, and are something to do without a coin. */
  examples?: boolean;
  /** What backNote says. */
  note?: string | null;
  /** `note` has no time in it: said in place of the promise that coins come back. */
  noMore?: boolean;
  /** They have coins and can't use them just now: why, and until when (ai/limitWords.ts). */
  wait?: string | null;
}

export function coinsPage(coins: CoinsAnswer, now: number, { paid = false, sales = null, examples = false, note = null, noMore = false, wait = null }: CoinsPageOptions = {}): CoinsPage {
  const { left, total, prices, fixed } = coins;
  const monthLeft = coins.period_left ?? null;
  const today = coins.today_left != null && coins.today_total != null ? { left: coins.today_left, total: coins.today_total } : null;
  // Today's share is what stops them: what they have is said for today, as the header does, and the month beside it.
  const byDay = coins.period === "month" && today != null && (monthLeft != null ? today.left < monthLeft : today.left === left && today.total < total) ? today : null;
  const daily = coins.period === "day";
  const once = coins.period === "once";
  // What is left of the coins they got for signing up counts in every number here, and comes no second time.
  const gift = once ? 0 : (coins.signup_left ?? 0);
  const most = byDay ? byDay.total : total;

  // Before anything about how many: people ask first whether this is their money. A plan is only spoken of where there is one to choose.
  const lines: string[] = paid ? [] : [phrase(sales === "open" ? "Coins are free. You never pay unless you choose a plan." : "Coins are free. There is nothing to pay.")];
  if (left === 0 && once) lines.push(tn("coins.usedAll", total));
  else if (wait) lines.push(wait);
  else if (left === 0) lines.push(phrase(daily || byDay ? "You've used today's coins." : "You've used this month's coins."));
  else if (left < prices.small) lines.push(phrase("That is not enough for a change."));
  else if (left < prices.medium) lines.push(phrase("That is enough for a small change."));
  if (once) {
    if (coins.then_month) lines.push(tn("coins.thenGet", coins.then_month));
  } else if (byDay) {
    const more = Math.min(byDay.total - gift, monthLeft ?? byDay.total);
    lines.push(tn("coins.new", more, { when: comesWords(coins.today_resets_at ?? 0, now) }));
    if (monthLeft != null) lines.push(t("coins.monthLeft", { left: numText(monthLeft), total: numText(total) }));
  } else lines.push(tn("coins.new", total - gift, { when: comesWords(coins.resets_at, now) }));

  const same = prices.small === prices.medium && prices.medium === prices.large;
  // With its word, as everywhere: "5" beside "Each design" reads as five designs.
  const cost = (n: number) => costInText(n, fixed);
  return {
    left,
    of: byDay ? phrase("to use today") : t(once ? "coins.ofOnce" : daily ? "coins.ofToday" : "coins.ofMonth", { n: numText(total) }),
    share: most > 0 ? Math.min(1, left / most) : 0,
    lines,
    costs: [
      ...(same
        ? [{ label: "Each design or change", cost: cost(prices.medium) }]
        : [
            { label: SIZE_WORDS.small, cost: cost(prices.small) },
            { label: SIZE_WORDS.medium, cost: cost(prices.medium) },
            { label: "A big design, many parts", cost: cost(prices.large) },
          ]),
      ...(examples ? [{ label: "Ready-made designs", cost: phrase("Always free") }] : []),
    ],
    rules: [
      ...(fixed ? [] : ["You only pay for what it uses."]),
      ...(note && noMore ? [note] : ["If nothing is made or changed, your coins come back.", ...(note ? [note] : [])]),
      "Undo does not give coins back.",
      ...(once ? ["These coins stay until you use them."] : gift > 0 ? [] : [daily ? "Coins left at the end of the day are not kept." : "Coins left at the end of the month are not kept."]),
      ...(sales === "later" && !paid ? ["Buying coins is coming later."] : []),
    ],
  };
}

const SIZE_WORDS: Record<JobSize, string> = { small: "A small change", medium: "A new design", large: "A big design" };

export interface UseRow {
  key: string;
  label: string;
  when: string;
  /** "3 coins", or in words: "Came back". */
  took: string;
  words: boolean;
}

/** The last requests. `nameOf`: what this browser knows a request made ("Round pen holder"). `once`: as for usedWords. */
export function rowsOf(uses: readonly CoinUse[], now: number, nameOf: (request: string) => string | undefined = () => undefined, once = false): UseRow[] {
  return uses.map((u) => {
    const base = { key: u.request, label: nameOf(u.request) ?? SIZE_WORDS[u.size] ?? SIZE_WORDS.medium, when: usedWords(u.at, now, once), words: true };
    if (u.refunded) return { ...base, took: "Came back" };
    // The last step is charged a moment after its answer ends: until then there is no number to give.
    if (!u.settled) return { ...base, took: "Not done yet" };
    return u.used > 0 ? { ...base, took: coinWord(u.used), words: false } : { ...base, took: "No coins used" };
  });
}

// ---- what each request made: the server keeps a request's size and cost, never its words

const NAMES_KEY = "graphicad.coinNames";
const KEEP = 60;

function names(): [request: string, name: string][] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(NAMES_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string") : [];
  } catch {
    return [];
  }
}

/** Remembers, in this browser only, which design a request was for, so the list can say "Round pen holder". */
export function noteCoinName(request: string, name: string): void {
  if (!request || !name.trim()) return;
  try {
    localStorage.setItem(NAMES_KEY, JSON.stringify([[request, name.trim()], ...names().filter(([r]) => r !== request)].slice(0, KEEP)));
  } catch {
    // Storage off: the list says what kind of request it was instead.
  }
}

export function coinNames(): (request: string) => string | undefined {
  const m = new Map(names());
  return (request) => m.get(request);
}
