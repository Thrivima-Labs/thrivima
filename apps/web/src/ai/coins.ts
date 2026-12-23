/**
 * Coins: what Thrivima's AI costs, in a unit people can hold in their head (cloud/server api/platform.rs).
 *
 * The server keeps the balance and the prices; this file works out which price a request falls under while someone
 * is still typing, and says it in words. A price is a maximum: an account is charged what the request really used, in
 * whole coins, never more. A guest's price is exact. Someone on a key of their own, or a server without credits, has
 * no coins at all, and then nothing here is shown.
 */

import { asksForBigThing } from "./bigThing";
import { numText, phrase, t, tn } from "../i18n";

export type JobSize = "small" | "medium" | "large";

export interface CoinPrices {
  small: number;
  medium: number;
  large: number;
  picture?: number;
  talk?: number;
}

export interface Coins {
  /**
   * What they have: the smaller of the period's and today's. Of coins that come once it is all of theirs, also while
   * their Wi-Fi or everyone's day is used up: those are still theirs, and the refusal says why they wait.
   */
  left: number;
  total: number;
  /** "once": these coins do not come again. */
  period: "month" | "day" | "once";
  /** 0: no time is known, or none comes. */
  resets_at: number;
  /** The daily part of a monthly balance, when there is one. */
  today_left?: number | null;
  today_total?: number | null;
  today_resets_at?: number | null;
  /** Left in the whole period, where today's share is the smaller one. */
  period_left?: number | null;
  /** For a guest: what a new account starts with, has each day, and in a month (shell/server/auth/signupCoins.ts says it). */
  signup_total?: number | null;
  signup_day?: number | null;
  signup_month?: number | null;
  /** For an account: how many of `left` are of those it got once, for signing up. */
  signup_left?: number | null;
  /** For an account whose coins came once: what each month brings after them. */
  then_month?: number | null;
  /** A guest: every request costs exactly its price. */
  fixed: boolean;
  prices: CoinPrices;
}

/** One request in the coins page's list (`GET /api/ai/coins`). */
export interface CoinUse {
  request: string;
  at: number;
  size: JobSize;
  price: number;
  used: number;
  refunded: boolean;
  settled: boolean;
}

/** Coins from the server's answer, or null when there are none or their shape is not what this build knows. */
export function parseCoins(v: unknown): Coins | null {
  const c = v as Partial<Coins> | null | undefined;
  const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  if (!c || typeof c !== "object" || !num(c.left) || !num(c.total) || !c.prices) return null;
  const p = c.prices;
  if (!num(p.small) || !num(p.medium) || !num(p.large)) return null;
  const once = c.period === "once";
  return {
    left: Math.max(0, Math.floor(once && num(c.period_left) ? c.period_left : c.left)),
    total: Math.max(0, Math.floor(c.total)),
    period: once ? "once" : c.period === "day" ? "day" : "month",
    resets_at: num(c.resets_at) ? c.resets_at : 0,
    today_left: num(c.today_left) ? c.today_left : null,
    today_total: num(c.today_total) ? c.today_total : null,
    today_resets_at: num(c.today_resets_at) ? c.today_resets_at : null,
    period_left: num(c.period_left) ? Math.max(0, Math.floor(c.period_left)) : null,
    signup_total: num(c.signup_total) ? c.signup_total : null,
    signup_day: num(c.signup_day) ? c.signup_day : null,
    signup_month: num(c.signup_month) ? c.signup_month : null,
    signup_left: num(c.signup_left) ? Math.max(0, Math.floor(c.signup_left)) : null,
    then_month: num(c.then_month) ? c.then_month : null,
    fixed: c.fixed === true,
    prices: p,
  };
}

/** Words that ask for a whole thing again rather than a change to it. */
const START_OVER = /\b(start (over|again)|from scratch|redesign|instead make|make (me )?a (new|different))\b/i;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
/** How many things the request lists: "a lid, two hinges and a handle" is three. */
const listed = (s: string) => s.split(/,|;|\n|\band\b|\bwith\b|\bplus\b/i).filter((x) => words(x) > 0).length;

export interface JobContext {
  /** Nothing has been made in this design yet. */
  empty: boolean;
  /** Files and pictures going with the message. */
  attachments?: number;
}

/**
 * How big a request is, from its words alone, so its price shows as it is typed and does not wait for the server. It
 * only picks one of three prices: a wrong guess changes the most it can cost, never what it is charged below that.
 */
export function jobSize(text: string, { empty, attachments = 0 }: JobContext): JobSize {
  const n = words(text);
  const whole = empty || START_OVER.test(text);
  if (attachments > 0 && whole) return "large";
  if (whole) return n > 60 || listed(text) >= 7 || asksForBigThing(text) ? "large" : "medium";
  if (n > 80 || listed(text) >= 8) return "large";
  return n > 25 || attachments > 0 || listed(text) >= 4 ? "medium" : "small";
}

/** The most a request of this size costs on this model (its own prices when the server gave any). */
export const priceOf = (size: JobSize, coins: Pick<Coins, "prices">, model?: Partial<CoinPrices> | null): number => model?.[size] ?? coins.prices[size];

// ---- the words, in the interface's language: a number inside a sentence needs that language's own plural (i18n tn)

export const coinWord = (n: number): string => tn("coins.count", n);
/** "coins" alone, where the number beside it is a piece of its own. */
export const coinUnit = (n: number): string => tn("coins.unit", n);

/** Before sending: "Up to 5 coins", or "5 coins" where the price is exact. */
export const costText = (price: number, fixed: boolean): string => (fixed ? coinWord(price) : tn("coins.upTo", price));
/** The same inside a sentence or a list: "up to 5 coins". */
export const costInText = (price: number, fixed: boolean): string => costText(price, fixed).toLowerCase();
/** When there are too few: "Needs 5 coins", or, where that is the most it can be, "This can take up to 5 coins". */
export const needsText = (price: number, fixed: boolean): string => tn(fixed ? "coins.needs" : "coins.canTake", price);
export const haveText = (left: number): string => t("coins.have", { n: numText(left) });

/** After it: what it really took. A request that gave its coins back says so. */
export function usedText(u: Pick<CoinUse, "used" | "refunded">): string {
  if (u.refunded) return phrase("Your coins came back");
  return u.used > 0 ? tn("coins.used", u.used) : phrase("No coins used");
}

export interface CoinCheck {
  size: JobSize;
  price: number;
  enough: boolean;
  /** Coins missing for this request; 0 when there are enough. */
  short: number;
}

/** The price of what is typed and whether it can be paid; null without coins or with nothing typed. */
export function checkCoins(text: string, coins: Coins | null, job: JobContext, model?: Partial<CoinPrices> | null): CoinCheck | null {
  if (!coins || !text.trim()) return null;
  const size = jobSize(text, job);
  const price = priceOf(size, coins, model);
  return { size, price, enough: coins.left >= price, short: Math.max(0, price - coins.left) };
}

/** Few enough left that it is worth saying: less than one more new design. */
export const lowOnCoins = (c: Coins): boolean => c.left < priceOf("medium", c);
