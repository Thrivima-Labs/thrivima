/**
 * The coin: one flat gold coin, wherever a number of coins is said (the header, the coins page, a price, what a request
 * used). Drawn here because the stock symbols read as chain links at 16 px. Always beside its number and the word, so
 * it is hidden from screen readers; no currency sign, because these are not money.
 */
import { cx } from "../../ui/components/cx";

/** A five-pointed star round 12, 12: points 4.8 out, notches 2.2. */
const STAR = "M12 7.2l1.29 3.02 3.27.3-2.47 2.16.73 3.2L12 14.2l-2.82 1.68.73-3.2-2.47-2.16 3.27-.3z";

export function CoinIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg className={cx("coin-icon", className)} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false" style={{ flex: "none" }}>
      {/* The edge keeps the coin clear of a white page, where the gold alone is too light. */}
      <circle cx="12" cy="12" r="11" fill="var(--coin-face)" stroke="var(--coin)" strokeWidth="1.5" />
      <circle cx="12" cy="12" r="7.75" fill="none" stroke="var(--coin-mark)" strokeWidth="1.25" />
      <path d={STAR} fill="var(--coin-mark)" />
    </svg>
  );
}
