/**
 * What the button under the home's words does, and why, where that is not "Make it". The server says beforehand when it
 * would refuse the next request (ai/platform.ts, `refusal`): said here, or "Make it" would open an empty design only to
 * say no. The words are the ones a design's own box uses (ai/limitWords.ts).
 */
import type { CoinCheck } from "../../ai/coins";
import { limitWords } from "../../ai/limitWords";
import { type Allowance, refusalNow } from "../../ai/platform";

export interface WayOn {
  /** null: nothing helps but waiting, so there is no button. */
  action: "make" | "signup" | "coins" | "retry" | null;
  /** Said instead of the price; goes through phrase() where it is shown. */
  why: string | null;
}

export function wayOn(text: string, { allowance, check, tries, now }: { allowance: Allowance | null; check: CoinCheck | null; /** Left on an older server, which counts messages. */ tries: number | null; now?: number }): WayOn {
  if (!text.trim()) return { action: "make", why: null };
  const refused = refusalNow(allowance, now);
  if (refused) {
    const { text: why, action } = limitWords(refused, { coins: !!allowance?.coins, now });
    // The others are about one request or one chat, and a design's own page deals with them.
    if (action === null || action === "signup" || action === "coins" || action === "retry") return { action, why };
  }
  if (check && !check.enough) return { action: "coins", why: null };
  return { action: tries === 0 ? "signup" : "make", why: null };
}
