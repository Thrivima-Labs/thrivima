/**
 * The balance in the header (docs/design/mobile-chat.md §7): a coin, the number and the word, because a number alone is
 * a puzzle. `short`, on computers: without the word, which its tooltip has, since a document's verdict band needs the
 * room. It opens the coins page. Nothing where there are no coins (own keys, credits off, an older server).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { coinUnit, coinWord, lowOnCoins } from "../../ai/coins";
import { coinsNow, subscribePlatform } from "../../ai/platform";
import { numText, phrase } from "../../i18n";
import { Tooltip } from "../../ui";
import { CoinIcon } from "./CoinIcon";
import { openCoins } from "./coinsBus";
import "./coins.css";

const COUNT_MS = 400;

/**
 * The number counts to its new value, so the eye that is on it sees what a request took. Nothing else moves. A 0 is there
 * at once: it comes with "You've used your 50 free coins", and a number still on its way down would say otherwise.
 */
function useCounted(to: number | null): number {
  const [shown, setShown] = useState(to ?? 0);
  const at = useRef(to);
  useEffect(() => {
    if (to === null) return;
    const from = at.current;
    const land = () => setShown((at.current = to));
    // The first number is simply there: counting up to it on every page looked as if coins had just come in.
    if (from === null || from === to || to === 0 || document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) return land();
    const t0 = performance.now();
    let frame = requestAnimationFrame(function step(t) {
      const k = Math.min(1, (t - t0) / COUNT_MS);
      if (k >= 1) return land();
      setShown((at.current = Math.round(from + (to - from) * k)));
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [to]);
  return to === 0 || (at.current === null && to !== null) ? to : shown;
}

export function CoinButton({ short = false }: { short?: boolean }) {
  const coins = useSyncExternalStore(subscribePlatform, coinsNow, () => null);
  const shown = useCounted(coins?.left ?? null);
  if (!coins) return null;
  const words = coinWord(coins.left);
  const see = phrase("See your coins.");
  const button = (
    <button type="button" className={["coin-btn", short && "is-short", lowOnCoins(coins) && "is-low"].filter(Boolean).join(" ")} aria-haspopup="dialog" aria-label={`${words}. ${see}`} onClick={openCoins}>
      <span className="coin-btn-pill">
        <CoinIcon className="coin-btn-icon" />
        <span className="coin-btn-words">
          <span className="coin-btn-n">{numText(shown)}</span>
          {!short && ` ${coinUnit(shown)}`}
        </span>
      </span>
    </button>
  );
  // The name says all of it already: no description beside it.
  return short ? <Tooltip content={words} description={see} side="bottom" ariaLabel="">{button}</Tooltip> : button;
}
