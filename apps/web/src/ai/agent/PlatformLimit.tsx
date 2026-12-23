/**
 * The Assistant's view of the AI allowance on Thrivima's keys: a small meter beside the composer, and the
 * card shown in place of an error when a limit stops a request. The card says what happened in plain words
 * and offers the ways on: sign up (guests), see your coins, use your own key, see plans, or wait for the reset.
 * Where the server counts coins, the message's price stands beside the composer instead (shell/phone/CoinCost).
 */
import { cloud } from "../../cloud/registry";
import { phrase, t } from "../../i18n";
import { CircleAlert, Gauge, KeyRound, LogIn, Sparkles, SquarePen } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "../../ui";
import { ICON_STROKE } from "../../ui/components/cx";
import { endGuest } from "../../shell/guest";
import { navigateHash } from "../../shell/router";
import { openCoins } from "../../shell/phone/coinsBus";
import { refusalText } from "../limitWords";
import { platformState, resetText, subscribePlatform, type Allowance, type LimitInfo } from "../platform";

const DRAFT_KEY = "graphicad.ai.pendingDraft";

/** Kept across signing up: the message a guest was about to send. */
export function keepDraftForLater(text: string): void {
  try {
    if (text.trim()) sessionStorage.setItem(DRAFT_KEY, text);
  } catch {
    /* storage off: the message is lost, as before */
  }
}

export function takeKeptDraft(): string {
  try {
    const t = sessionStorage.getItem(DRAFT_KEY) ?? "";
    sessionStorage.removeItem(DRAFT_KEY);
    return t;
  } catch {
    return "";
  }
}

export function useAllowance(): Allowance | null {
  return useSyncExternalStore(subscribePlatform, platformState, platformState).allowance;
}

/** What the meter says, or null when there is nothing to show. */
export function meterText(a: Allowance | null): { text: string; tone: "ok" | "low" | "out" } | null {
  if (!a) return null;
  if (a.tier === "guest" && a.messages) {
    const { left, total, resets_at } = a.messages;
    // "Tries", as on the front page: nobody signed out calls it a message.
    if (!resets_at) return { text: left === 0 ? phrase("No free tries left") : t("limit.triesOnce", { left, total }), tone: left === 0 ? "out" : "ok" };
    return { text: left === 0 ? phrase("No free tries left today") : t("limit.tries", { left, total }), tone: left === 0 ? "out" : "ok" };
  }
  if (!a.metered) return null;
  if (a.site_out) return { text: phrase("Free AI is used up for this month"), tone: "out" };
  const share = a.day && (!a.month || a.day.percent > a.month.percent) ? { ...a.day, says: "limit.usedToday" as const } : a.month ? { ...a.month, says: "limit.usedMonth" as const } : null;
  if (!share) return null;
  const used = Math.min(100, Math.round(share.percent));
  return { text: t(share.says, { n: used }), tone: a.state };
}

/** Beside the model picker while a model on Thrivima's keys is chosen. */
export function AllowanceMeter() {
  const a = useAllowance();
  const m = meterText(a);
  if (!m) return null;
  const when = a?.tier === "guest" ? a.messages?.resets_at : (a?.day && a.state !== "ok" ? a.day.resets_at : a?.month?.resets_at);
  return (
    <div className={`ai-allowance ai-allowance--${m.tone}`} role="status" title={when ? t("limit.resetsTitle", { when: resetText(when) }) : undefined}>
      <Gauge size={12} {...ICON_STROKE} aria-hidden="true" />
      <span>{m.text}</span>
    </div>
  );
}

/** With words in the box that would be refused: why, before they are sent, as the refusal itself would say it. */
export function RefusalNote({ refusal }: { refusal: LimitInfo }) {
  // Its number is the header's: drawn again when that changes.
  useAllowance();
  const { text } = refusalText(refusal);
  return (
    <p className="ai-allowance ai-allowance--out" role="status">
      <CircleAlert size={12} {...ICON_STROKE} aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
}

/** Instead of an error: why the request stopped and what to do next. */
export function LimitCard({ limit, draft, onOwnKey, onRetry, onNewChat, onVerified, busy }: { limit: LimitInfo; draft: string; onOwnKey(): void; onRetry(): void; /** A new chat with the same words in its box. */ onNewChat(): void; onVerified(token: string): void; busy: boolean }) {
  const allowance = useAllowance();
  const coins = !!allowance?.coins;
  const { text, ours } = refusalText(limit);
  const when = ours ? "" : resetText(limit.resetsAt);
  const guest = limit.tier === "guest" || limit.signup;
  // Not refused, only bigger than its price: the one thing to decide is whether to go on for that much more.
  const quote = limit.kind === "quote";
  const waitable = limit.kind === "busy";
  // About this chat and not about what is left: neither a plan nor an account makes it shorter.
  const long = limit.kind === "too_long";
  // Out of coins, or short of them for this one: the coins page has the balance, the prices and when new ones come.
  const spent = coins && !guest && (limit.kind === "coins" || limit.kind === "monthly" || limit.kind === "daily" || limit.kind === "site");
  const canUpgrade = !quote && !spent && !long && (limit.tier === "free" || limit.tier === "trial");
  return (
    <div className="ai-limit" role="alert">
      <p className="ai-limit-title">
        <CircleAlert size={14} {...ICON_STROKE} aria-hidden="true" />
        <span>{text}</span>
      </p>
      {when && limit.kind !== "paused" && limit.kind !== "model" && <p className="ai-limit-when">{t(coins ? "coins.newBack" : "limit.resets", { when })}</p>}
      {limit.kind === "turnstile" && limit.siteKey && <HumanCheck siteKey={limit.siteKey} onToken={onVerified} />}
      <div className="ai-limit-actions">
        {quote && (
          <Button size="sm" variant="primary" onClick={onRetry} disabled={busy} disabledReason="The assistant is busy.">
            {phrase("Carry on")}
          </Button>
        )}
        {long && !limit.files && !limit.alone && (
          <Button size="sm" variant="primary" icon={SquarePen} onClick={onNewChat} disabled={busy} disabledReason="Stop the assistant first.">
            {phrase("New chat")}
          </Button>
        )}
        {spent && (
          <Button size="sm" variant="primary" onClick={openCoins}>
            {phrase("See coins")}
          </Button>
        )}
        {guest && !quote && !long && (
          <Button
            size="sm"
            variant="primary"
            icon={LogIn}
            onClick={() => {
              keepDraftForLater(draft);
              // "Sign up free" opens the sign-up form, not sign-in.
              endGuest("register");
            }}
          >
            {phrase("Sign up free")}
          </Button>
        )}
        {canUpgrade && (
          <Button size="sm" variant="primary" icon={Sparkles} onClick={() => cloud.openBilling?.(navigateHash)}>
            {phrase("See plans")}
          </Button>
        )}
        {!guest && !quote && !long && limit.kind !== "unavailable" && (
          <Button size="sm" variant="secondary" icon={KeyRound} onClick={onOwnKey}>
            {phrase("Use your own key")}
          </Button>
        )}
        {limit.kind === "unavailable" && (
          <Button size="sm" variant="secondary" icon={KeyRound} onClick={onOwnKey}>
            {phrase("Set up a model")}
          </Button>
        )}
        {waitable && (
          <Button size="sm" variant="secondary" onClick={onRetry} disabled={busy} disabledReason="The assistant is busy.">
            {phrase("Try again")}
          </Button>
        )}
      </div>
    </div>
  );
}

interface TurnstileApi {
  render(el: HTMLElement, opts: { sitekey: string; callback(token: string): void; theme?: string }): string;
  remove(id: string): void;
}

let turnstileScript: Promise<TurnstileApi | null> | null = null;

/** Cloudflare's script, loaded the first time a guest is asked to prove they are human. */
function loadTurnstile(): Promise<TurnstileApi | null> {
  turnstileScript ??= new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => resolve((window as unknown as { turnstile?: TurnstileApi }).turnstile ?? null);
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
  });
  return turnstileScript;
}

/** The human check; its token goes with the guest's next message. */
export function HumanCheck({ siteKey, onToken }: { siteKey: string; onToken(token: string): void }) {
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(onToken);
  done.current = onToken;
  useEffect(() => {
    let id: string | null = null;
    let api: TurnstileApi | null = null;
    let live = true;
    void loadTurnstile().then((t) => {
      if (!live || !t || !box.current) return;
      api = t;
      id = t.render(box.current, { sitekey: siteKey, callback: (token) => done.current(token) });
    });
    return () => {
      live = false;
      if (api && id) api.remove(id);
    };
  }, [siteKey]);
  return <div ref={box} className="ai-limit-turnstile" />;
}
