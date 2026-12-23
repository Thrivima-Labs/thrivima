/**
 * What the words in a message box cost, said before they are sent (docs/design/mobile-chat.md; coins.ts has the rules).
 *
 * Two lines beside the button: the price, and what the person has. Nothing at all while the box is empty, and nothing
 * on a server without coins. A price that cannot be paid says what is needed; the button beside it then offers coins.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { checkCoins, type CoinCheck, type CoinPrices, type Coins, costText, haveText, type JobContext, needsText } from "../../ai/coins";
import { coinsNow, subscribePlatform } from "../../ai/platform";
import { CoinIcon } from "./CoinIcon";
import "./messageBox.css";

/** The person's coins, kept up to date; null where there are none (own keys, credits off, an older server). */
export function useCoins(): Coins | null {
  return useSyncExternalStore(subscribePlatform, coinsNow, coinsNow);
}

/** The price of `text` and whether it can be paid, as it is typed. `prices`: the picked model's own, when it has any. */
export function useCoinCheck(text: string, { empty, attachments = 0 }: JobContext, prices?: Partial<CoinPrices> | null): CoinCheck | null {
  const coins = useCoins();
  return useMemo(() => checkCoins(text, coins, { empty, attachments }, prices), [text, coins, empty, attachments, prices]);
}

/** The two lines, as words. */
export function costLines(check: CoinCheck, coins: Pick<Coins, "left" | "fixed">): [cost: string, have: string] {
  return [check.enough ? costText(check.price, coins.fixed) : needsText(check.price, coins.fixed), haveText(coins.left)];
}

/** Long enough after the last letter that a screen reader is not interrupted while someone types. */
const SAY_AFTER_MS = 1000;

export interface CoinCostProps {
  check: CoinCheck | null;
  /** The element's id: put it in the button's `aria-describedby`, so the button is read with its price. */
  costId?: string;
}

export function CoinCost({ check, costId }: CoinCostProps) {
  const coins = useCoins();
  const [said, setSaid] = useState("");
  const [cost, have] = check && coins ? costLines(check, coins) : ["", ""];
  const say = cost && `${cost}. ${have}.`;
  useEffect(() => {
    const t = setTimeout(() => setSaid(say), SAY_AFTER_MS);
    return () => clearTimeout(t);
  }, [say]);
  return (
    <>
      {check && coins && (
        <p id={costId} className={check.enough ? "tv-cost" : "tv-cost is-short"}>
          {/* The full stops are only heard: "Up to 5 coins. You have 46." */}
          <span className="tv-cost-line"><CoinIcon size={16} /><span>{cost}<span className="ui-sr-only">. </span></span></span>
          <span className="tv-cost-have">{have}</span>
        </p>
      )}
      {/* There from the start, or a screen reader misses its first words. */}
      <span className="ui-sr-only" role="status">{said}</span>
    </>
  );
}
