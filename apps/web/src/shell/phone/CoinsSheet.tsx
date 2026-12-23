/**
 * The coins page (docs/design/mobile-chat.md §7): what is left, when more come, what things cost and what the last
 * requests took. It opens only from a tap (coinsBus.ts), over whatever was there, so words in a box stay in it. On a
 * phone it is a full sheet; wider, a dialog. Facts only: no timer, no offer that ends, nothing that moves.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { coinUnit, type CoinUse } from "../../ai/coins";
import { limitWords } from "../../ai/limitWords";
import { aboutCoins, coinsNow, platformState, refreshPlatform, refundRefusal, refusalNow, subscribePlatform, type Tier } from "../../ai/platform";
import { cloud } from "../../cloud/registry";
import type { CoinSales } from "../../cloud/types";
import { numText, phrase } from "../../i18n";
import { Button, Dialog, Skeleton, usePhone, useSimpleView } from "../../ui";
import { ActionSheet } from "../../ui/components/ActionSheet";
import { endGuest } from "../guest";
import { signUpOffer, signupCoins } from "../server/auth/signupCoins";
import { CoinIcon } from "./CoinIcon";
import { onOpenCoins } from "./coinsBus";
import { backNote, coinNames, type CoinsAnswer, coinsPage, type CoinsPageOptions, rowsOf } from "./coinsPage";
import "./coins.css";

/** Null when the server did not answer: `loadCoinUse` says "nothing used" for that too, and here the two differ. */
async function loadUses(): Promise<CoinUse[] | null> {
  try {
    const r = await fetch("/api/ai/coins", { credentials: "include" });
    if (!r.ok) return null;
    const v = (await r.json()) as { recent?: CoinUse[] };
    return Array.isArray(v.recent) ? v.recent : [];
  } catch {
    return null;
  }
}

/** Mounted once (App.tsx). */
export function CoinsSheetHost({ go }: { go: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const phone = usePhone();
  const now = useSyncExternalStore(subscribeWhen(open), coinsNow, () => null);
  // A balance that could not be read again just now is still the last one known: the page does not blink away.
  const last = useRef<{ coins: CoinsAnswer; tier?: Tier } | null>(null);
  if (now) last.current = { coins: now, tier: platformState().allowance?.tier };
  const coins = last.current?.coins ?? null;
  const tier = last.current?.tier;
  const guest = tier === "guest";
  const [uses, setUses] = useState<CoinUse[] | null | "loading">("loading");
  // What was last heard stays: the page does not change its mind each time it opens.
  const [sales, setSales] = useState<CoinSales | null>(null);
  const simple = useSimpleView();
  const load = useCallback(() => {
    setUses("loading");
    void loadUses().then(setUses);
  }, []);
  useEffect(
    () =>
      onOpenCoins(() => {
        if (!coinsNow()) return;
        setOpen(true);
        load();
        // Coins may have gone elsewhere since: another tab, another phone.
        void refreshPlatform();
      }),
    [load],
  );
  useEffect(() => {
    if (open && tier && !guest) cloud.coinSales?.().then(setSales, () => undefined);
  }, [open, tier, guest]);
  // Only what can be had: while nothing is sold, the page says when the free ones come and has no button.
  const act = guest
    ? { label: "Sign up free", run: () => endGuest("register") }
    : sales === "open" && cloud.openBilling
      ? { label: "Get more coins", run: () => cloud.openBilling?.(go) }
      : null;
  // The page opens once this has closed, so its Back leads to where the person was.
  const next = useRef<(() => void) | null>(null);
  const offer = guest ? signUpOffer(signupCoins({ coins }), { ask: true, month: true, out: coins?.left === 0 }) : null;
  const button = act && (
    <>
      {offer && <p className="coin-more">{offer}</p>}
      <Button
        variant="primary"
        onClick={() => {
          if (phone) next.current = act.run;
          else act.run();
          setOpen(false);
        }}
      >
        {act.label}
      </Button>
    </>
  );
  const body = coins && <CoinsBody coins={coins} options={{ paid: tier === "paid", sales: guest ? null : sales, examples: simple }} uses={uses} onRetry={load} />;
  if (!phone)
    return (
      <Dialog open={open && !!coins} onOpenChange={setOpen} title="Coins" size={400} className="coin-dialog" footer={button}>
        {body}
      </Dialog>
    );
  return (
    <ActionSheet
      open={open && !!coins}
      onOpenChange={setOpen}
      title="Coins"
      full
      footer={button}
      onClosed={() => {
        next.current?.();
        next.current = null;
      }}
    >
      {body}
    </ActionSheet>
  );
}

const never = () => () => {};
/** The host is on every page: it asks the server for a balance only once someone has opened it. */
const subscribeWhen = (open: boolean) => (open ? subscribePlatform : never);

function CoinsBody({ coins, options, uses, onRetry }: { coins: CoinsAnswer; options: CoinsPageOptions; uses: CoinUse[] | null | "loading"; onRetry: () => void }) {
  const now = Date.now();
  const known = Array.isArray(uses) ? uses : [];
  const refund = refundRefusal(now);
  const refused = refusalNow();
  const once = coins.period === "once";
  const wait = refused && aboutCoins(refused) && coins.left > 0 ? phrase(limitWords(refused, { now }).text) : null;
  const p = coinsPage(coins, now, { ...options, note: backNote(refund, known, now, once), noMore: !!refund && (once || refund.reason === "once"), wait });
  const rows = rowsOf(known, now, coinNames(), once);
  return (
    <div className="coin-page">
      <div className="coin-have">
        <p className="coin-have-n">
          <CoinIcon size={32} />
          <span>{numText(p.left)}</span>
          <span className="ui-sr-only"> {coinUnit(p.left)}</span>
        </p>
        <p className="coin-have-of">{p.of}</p>
        <div className="coin-bar" aria-hidden="true"><span style={{ width: `${p.share * 100}%` }} /></div>
        {p.lines.map((l) => <p key={l} className="coin-have-line">{l}</p>)}
      </div>
      <section aria-labelledby="coin-costs">
        <h3 id="coin-costs">{phrase("What things cost")}</h3>
        <dl className="coin-list">
          {p.costs.map((c) => (
            <div key={c.label} className="coin-row">
              <dt>{phrase(c.label)}</dt>
              <dd>{c.cost}</dd>
            </div>
          ))}
        </dl>
        <ul className="coin-rules">{p.rules.map((r) => <li key={r}>{phrase(r)}</li>)}</ul>
      </section>
      {(uses === "loading" || uses === null || rows.length > 0) && (
        <section aria-labelledby="coin-used" aria-busy={uses === "loading" || undefined}>
          <h3 id="coin-used">{phrase("Last used")}</h3>
          {uses === "loading" ? (
            <div className="coin-wait">{[0, 1, 2].map((i) => <Skeleton key={i} height={20} />)}</div>
          ) : uses === null ? (
            <div className="coin-fail" role="alert">
              <p>{phrase("This list did not load.")}</p>
              <Button onClick={onRetry}>{phrase("Try again")}</Button>
            </div>
          ) : (
            <ul className="coin-list">
              {rows.map((r) => (
                <li key={r.key} className="coin-row">
                  <span className="coin-row-words">
                    <span className="coin-row-name">{phrase(r.label)}</span>
                    <span className="coin-row-when">{r.when}</span>
                  </span>
                  <span className={r.words ? "coin-row-n is-words" : "coin-row-n"}>{phrase(r.took)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
