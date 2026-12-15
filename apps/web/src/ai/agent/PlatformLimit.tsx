/**
 * The Assistant's view of the AI allowance on Thrivima's keys: a small meter beside the composer, and the
 * card shown in place of an error when a limit stops a request. The card says what happened in plain words
 * and offers the ways on: sign up (guests), use your own key, see plans, or wait for the reset.
 */
import { cloud } from "../../cloud/registry";
import { phrase } from "../../i18n";
import { CircleAlert, Gauge, KeyRound, LogIn, Sparkles } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "../../ui";
import { ICON_STROKE } from "../../ui/components/cx";
import { endGuest } from "../../shell/guest";
import { navigateHash } from "../../shell/router";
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
    const { left, total } = a.messages;
    return { text: left === 0 ? "No guest messages left today" : `${left} of ${total} guest messages left today`, tone: left === 0 ? "out" : "ok" };
  }
  if (!a.metered) return null;
  if (a.site_out) return { text: "Free AI is used up for this month", tone: "out" };
  const share = a.day && (!a.month || a.day.percent > a.month.percent) ? { ...a.day, period: "today" } : a.month ? { ...a.month, period: "this month" } : null;
  if (!share) return null;
  const used = Math.min(100, Math.round(share.percent));
  return { text: `${used}% of your AI allowance used ${share.period}`, tone: a.state };
}

/** Beside the model picker while a model on Thrivima's keys is chosen. */
export function AllowanceMeter() {
  const a = useAllowance();
  const m = meterText(a);
  if (!m) return null;
  const when = a?.tier === "guest" ? a.messages?.resets_at : (a?.day && a.state !== "ok" ? a.day.resets_at : a?.month?.resets_at);
  return (
    <div className={`ai-allowance ai-allowance--${m.tone}`} role="status" title={when ? `Resets ${resetText(when)}` : undefined}>
      <Gauge size={12} {...ICON_STROKE} aria-hidden="true" />
      <span>{m.text}</span>
    </div>
  );
}

/** Instead of an error: why the request stopped and what to do next. */
export function LimitCard({ limit, draft, onOwnKey, onRetry, onVerified, busy }: { limit: LimitInfo; draft: string; onOwnKey(): void; onRetry(): void; onVerified(token: string): void; busy: boolean }) {
  const when = resetText(limit.resetsAt);
  const guest = limit.tier === "guest" || limit.signup;
  const canUpgrade = limit.tier === "free" || limit.tier === "trial";
  const waitable = limit.kind === "busy";
  return (
    <div className="ai-limit" role="alert">
      <p className="ai-limit-title">
        <CircleAlert size={14} {...ICON_STROKE} aria-hidden="true" />
        <span>{limit.message}</span>
      </p>
      {when && limit.kind !== "paused" && limit.kind !== "model" && <p className="ai-limit-when">{phrase("It resets")} {when}.</p>}
      {limit.kind === "turnstile" && limit.siteKey && <TurnstileBox siteKey={limit.siteKey} onToken={onVerified} />}
      <div className="ai-limit-actions">
        {guest && (
          <Button
            size="sm"
            variant="primary"
            icon={LogIn}
            onClick={() => {
              keepDraftForLater(draft);
              endGuest();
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
        {!guest && limit.kind !== "unavailable" && (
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
function TurnstileBox({ siteKey, onToken }: { siteKey: string; onToken(token: string): void }) {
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
