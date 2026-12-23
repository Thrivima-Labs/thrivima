/**
 * What a free account gets, by the server's own numbers, and the one sentence that says it: the coins page, a refusal, the
 * Menu and the sign-up form promise the same thing. The server says it in a guest's allowance; one without coins, or an
 * older one, says nothing, and then no number is promised. Asked for here rather than through ai/platform.ts, which the
 * sign-in page does not load.
 */
import { useEffect, useState } from "react";
import { numText, phrase, sentences, t, tn } from "../../../i18n";

export interface SignupCoins {
  /** To start with, once; absent where a new account has the plan's from its first day. */
  once?: number;
  /** Each day; null where only the month counts. */
  day: number | null;
  /** In a whole month; null when the server has not said. */
  month: number | null;
}

export function signupCoins(allowance: unknown): SignupCoins | null {
  const c = (allowance as { coins?: { period?: unknown; signup_day?: unknown; signup_month?: unknown; signup_total?: unknown } | null } | null)?.coins;
  const some = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 1 ? Math.floor(n) : null);
  // Everyone's free coins are used up: a new account would find none today.
  if (c?.signup_total === 0) return null;
  const month = some(c?.signup_month);
  // Where a guest's coins come once, so do a new account's first ones: `signup_total` is how many.
  const once = c?.period === "once" ? some(c.signup_total) : null;
  if (once !== null) return { once, day: some(c?.signup_day), month };
  // `signup_total` is what the first day has: all that a server says which does not know the other two.
  const day = some(c?.signup_day) ?? (month === null ? some(c?.signup_total) : null);
  return day === null && month === null ? null : { day, month };
}

export interface OfferOptions {
  /** Starts with "Sign up free.", where nothing beside it says so. */
  ask?: boolean;
  /** The month's too, on the coins page: a day's coins do not come every day of it, and the first ones come once. */
  month?: boolean;
  /** They have none left, so what an account starts with is that many more. */
  out?: boolean;
}

/**
 * "Your designs are kept, and you get 100 free coins." What an account has, and "100 more" only for a guest with none
 * left: one who has 10 and signs up has 100 then, not 110. Null without a number from the server.
 */
export function signUpOffer(coins: SignupCoins | null, { ask = false, month = false, out = false }: OfferOptions = {}): string | null {
  if (!coins) return null;
  const { once, day, month: all } = coins;
  if (once)
    return sentences(
      out ? tn("coins.signUpMore", once) : ask && phrase("Sign up free."),
      !out && tn("coins.offerOnce", once),
      month && all !== null && t("coins.offerThen", { n: numText(all) }),
    );
  const daily = day !== null && (all === null || day < all);
  return sentences(
    ask && phrase("Sign up free."),
    daily ? tn("coins.offerDay", day) : tn("coins.offerMonth", all ?? 0),
    month && daily && all !== null && t("coins.offerUpTo", { n: numText(all) }),
  );
}

export function useSignupCoins(wanted: boolean): SignupCoins | null {
  const [coins, setCoins] = useState<SignupCoins | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    fetch("/api/ai/allowance", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((a) => live && setCoins(signupCoins(a)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [wanted]);
  return coins;
}
