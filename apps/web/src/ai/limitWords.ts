/**
 * What a refusal of the server's says on a phone's simple view, and the one way on. Apart from the Assistant's other
 * words (agent/simpleTalk.ts) because the home says it too, before anything is sent, and its first load is small.
 *
 * Fixed words are given in English and go through phrase() where they are shown; what is put together here comes out in
 * the interface's language already.
 */
import { currentLanguage, numText, phrase, sentences, t, tn } from "../i18n";
import { signUpOffer, signupCoins } from "../shell/server/auth/signupCoins";
import { aboutCoins, onlyWaits, platformState, resetText, type LimitInfo } from "./platform";

/** The one button beside a message: the same words again, carry on, make an account, pass the human check, coins, or a new chat. */
export type SimpleAction = "retry" | "continue" | "signup" | "check" | "coins" | "fresh";

export const ACTION_WORDS: Record<SimpleAction, string> = { retry: "Try again", continue: "Carry on", signup: "Sign up free", check: "Continue", coins: "See coins", fresh: "Start fresh" };

export interface SimpleTrouble {
  text: string;
  action: SimpleAction | null;
  /** The person asked for it, so it is said without a warning sign. */
  calm?: true;
}

/** No model answers here: said once, without asking the person to set one up. */
export const NOT_NOW = "We can't make designs right now. Try again in a few minutes.";

/** When more coins come, as a day and not a countdown; "" when that is not known, or is now. */
export function moreWhen(at: number | undefined, now = Date.now()): string {
  if (!at || at <= now) return "";
  return new Date(at).toDateString() === new Date(now).toDateString() ? phrase("later today") : new Date(at).toDateString() === new Date(now + 86_400_000).toDateString() ? phrase("tomorrow") : resetText(at, now);
}

/** "Try again at 5:30 am": the hour itself, for coins that are theirs already and only have to wait. "" once it is over. */
function tryAgain(at: number | undefined, now: number, orSignUp: boolean): string {
  if (!at) return phrase(orSignUp ? "Try again later, or sign up free." : "Try again later.");
  if (at <= now) return "";
  const soon = at - now < 86_400_000;
  // "5:30" alone could be the evening's, also where the phone counts to 24. On a narrow phone the hour does not part from its "am".
  const hour = () => new Date(at).toLocaleTimeString(currentLanguage() === "en" ? undefined : currentLanguage(), { hour: "numeric", minute: "2-digit", ...(currentLanguage() === "en" ? { hour12: true } : { dayPeriod: "short" }) }).replace(/\s/g, "\u00a0");
  return t(orSignUp ? "coins.againOrSignUp" : "coins.again", { when: soon ? t("when.at", { time: hour() }) : resetText(at, now) });
}

export interface TroubleContext {
  online?: boolean;
  now?: number;
  /** This server counts coins. */
  coins?: boolean;
  /** What carrying on may cost ("up to 5 coins"): said, because the box is empty then and shows no price. */
  carryOn?: string;
  /** The design has a shape, whoever made it and when. */
  shaped?: boolean;
}

/** `made`: the request had already built something, which is kept. */
export function limitWords(l: LimitInfo, { now = Date.now(), coins = true, made = false }: TroubleContext & { made?: boolean } = {}): SimpleTrouble {
  const known = platformState().allowance;
  const mine = coins ? known?.coins : null;
  const guest = l.tier === "guest" || !!l.signup;
  // Where a server counts tries and not coins, their having no time says that they come once.
  const once = !!l.once || mine?.period === "once" || (!coins && guest && !!known?.messages && !known.messages.resets_at);
  const waits = onlyWaits(l, once ? "once" : mine?.period);
  const back = moreWhen(l.resetsAt, now);
  const more = back && t("coins.newBack", { when: back });
  // What an account has, in the server's numbers; without them, only that there is one.
  const offer = coins ? signUpOffer(signupCoins(known), { ask: true }) : null;
  const signUp = offer ? sentences(more, offer) : back ? t("talk.signUpOrBack", { when: back }) : phrase("Sign up free.");
  switch (l.kind) {
    case "turnstile":
      return { text: "One quick check, then your design starts.", action: "check" };
    case "busy":
      return { text: "Lots of people are making things right now. Try again in a minute.", action: "retry" };
    case "unavailable":
      if (waits && mine && mine.left > 0) break;
      return { text: NOT_NOW, action: "retry" };
    case "paused":
    case "model":
      return { text: NOT_NOW, action: "retry" };
    // Not about how many are left: Talk is for accounts.
    case "guest_talk":
      return { text: "Sign up free.", action: "signup" };
    case "too_long":
      if (l.files) return { text: "That's too much to read at once. Send a smaller file.", action: null };
      return l.alone ? { text: "That's too much in one go. Ask for one part at a time.", action: null } : { text: "This chat got too long. Start a fresh one.", action: "fresh" };
    case "quote": {
      // A guest's price is exact; an account's is the most it can be.
      const text = !l.needed
        ? made ? "Your design works so far. It uses more coins to finish it." : "This is a bigger job. It uses more coins."
        : tn(made ? (guest ? "talk.finish" : "talk.finishUpTo") : guest ? "talk.bigger" : "talk.biggerUpTo", l.needed);
      return { text, action: "continue" };
    }
    default:
      break;
  }
  const early = l.early ? phrase("Your designs took more work than usual.") : null;
  // What they have is still theirs, and nothing was taken.
  if (waits && (mine ? mine.left > 0 : !coins)) {
    const joins = guest && !!l.signup;
    const others = l.shared ? "Too many people on this Wi-Fi are using it." : /^(guest_budget|site|unavailable)$/.test(l.kind) ? "Too many people are using it right now." : null;
    return {
      text: sentences(early ?? (others && phrase(others)), mine && tn("coins.safe", mine.left), tryAgain(l.resetsAt, now, joins)),
      action: joins ? "signup" : coins ? "coins" : null,
    };
  }
  if (once && guest && !(l.kind === "coins" && l.left)) {
    const gets = signUpOffer(signupCoins(known), { out: true }) ?? phrase("Sign up free.");
    // Ended before all were spent: "your 50" would not agree with the number they saw a moment ago.
    const used = !coins ? phrase("You've used your free tries.") : mine && !early ? tn("coins.usedAll", mine.total) : phrase("You've used your free coins.");
    return { text: sentences(early, used, gets), action: "signup" };
  }
  // A whole class can be behind one address: nobody there has used anything up themselves.
  if (guest && l.shared) return { text: "Lots of people here used the free coins today. Sign up free to get your own.", action: "signup" };
  const needHave = (needed: number, left: number) => tn("talk.needHave", needed, { left: numText(left) });
  const some = l.needed && l.left ? needHave(l.needed, l.left) : null;
  if (guest) {
    if (l.kind === "guest_budget" || l.kind === "site") return { text: sentences(early, phrase("Today's free coins are all used. Sign up free to get your own.")), action: "signup" };
    return { text: sentences(some ?? phrase(coins ? "You've used today's free coins." : "You've used today's free tries."), signUp), action: "signup" };
  }
  // An account's price is the most it can be: "needs 5" was wrong when it took 3 each time.
  if (l.kind === "coins" && l.needed != null) return { text: sentences(tn("talk.canTakeHave", l.needed, { left: numText(l.left ?? 0) }), more), action: "coins" };
  return coins ? { text: sentences(early, phrase("You've used your coins for now."), more), action: "coins" } : { text: sentences(phrase("You've used your tries for now."), more), action: null };
}

/**
 * The same outside the simple view, where the server's own sentence stands. Not about coins that come once, or that only
 * wait: that sentence is in English and speaks of today's, and these words have the number that the header shows.
 */
export function refusalText(l: LimitInfo): { text: string; /** They say themselves when to try again. */ ours: boolean } {
  const c = platformState().allowance?.coins;
  const ours = !!c && aboutCoins(l) && (c.period === "once" || !!l.once || onlyWaits(l, c.period));
  return { text: ours ? phrase(limitWords(l).text) : l.message, ours };
}
