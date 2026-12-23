/**
 * Sign-in, registration, the password-reset request and the emailed reset
 * link's page (plan M3 task 10, SH-21).
 *
 * - A stage behind it: the brand column, a 3D showcase of four mechanisms
 *   that build and run in turn on their own, with no controls
 *   (auth/AuthStage, lazy), and the form on a glass card. A phone gets the
 *   form alone, in the app's own header, background and buttons (.is-app):
 *   it comes here from the app, and must not seem to have left it.
 * - Below the fold, sign-in only: a scrolled story of what the product does,
 *   built on one part (auth/Story), and a closing call to action that brings
 *   the reader back to the form.
 * - Errors are sentences bound to the field they concern (aria-invalid),
 *   never the server's raw text.
 * - The form sits at a fixed distance from the top, so an error or a hint
 *   never moves it.
 * - Single sign-on is a quiet link under an "or" divider. It asks for the email first when there is none, and says so here
 *   when nothing is set up for it: the server's answer is never opened as a page.
 * - An invitation's link (`/?signup=<email>`) opens "Create your account"
 *   with the invited address filled in; a bare `/?signup` (the site pages'
 *   "Start designing") opens it empty.
 * - The site's links sit at the top right (Download, Contact us, GitHub) and in the
 *   footer under the story, with the company's registered details.
 */
import { cloud } from "../../cloud/registry";
import { phrase, phraseWith } from "../../i18n";
import { domAnimation, LazyMotion, m, MotionConfig, useMotionValueEvent, useScroll, useTransform } from "framer-motion";
import { Box, ChevronLeft, Eye, EyeOff, Gauge, GitBranch } from "lucide-react";
import { Fragment, type FormEvent, type KeyboardEvent, lazy, type ReactNode, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/http";
import type { Me } from "../../api/types";
import type { AuthReferralState, SsoRefusal } from "../../cloud/types";
import { Button, Field, friendlyError, Icon, IconButton, Input, usePhone } from "../../ui";
import { errorInfo } from "../../ui/format/errors";
import { Logo } from "../../ui/Logo";
import { isMfaRequired, type LoginResponse, type MfaRequiredResponse } from "../account/twoFactor";
import { DiscordMark, DISCORD_URL, GitHubMark, GITHUB_URL } from "../community";
import { endGuest, forgetSignInAsk, GUEST_MODE, guestLeftAt, isGuest, noteAccount, signedIn, signInAsked, startGuest } from "../guest";
import { clearPrefetchedMe } from "./prefetch";
import { offerTour } from "../tour/tour";
import { AuthStage, STILL, useSlideshow, useStageMode } from "./auth/AuthStage";
import { GearboxDrawing } from "./auth/GearboxDrawing";
import { signUpOffer, useSignupCoins } from "./auth/signupCoins";
import { createStageBus, notify, scrollToChapter } from "./auth/stage";
import { Story } from "./auth/Story";
import "./auth.css";

// After the password, for accounts with two-step verification: loaded only then.
const SecondStep = lazy(() => import("./auth/SecondStep"));

type Mode = "login" | "register" | "forgot" | "sso";
type FieldName = "name" | "email" | "password" | "referral";
interface Problem {
  field: FieldName | null;
  text: string;
}

const EMAIL = /^\S+@\S+\.\S+$/;
const MIN_PASSWORD = 8;
const tooShort = () => phraseWith("Use at least {n} characters.", { n: MIN_PASSWORD });

/** A 403 for an account a platform administrator disabled (not an SSO domain). */
const isDisabled = (e: unknown) => /\bdisabled\b/i.test(errorInfo(e).message);

/** The server's answers in words, on the field they are about. */
function problemFor(mode: Mode, e: unknown): Problem {
  const text = friendlyError(e, {
    no_account: "No Thrivima account uses this email. Check the spelling, or create an account.",
    wrong_password: "That password is wrong. Try again, or use “Forgot password?” to reset it.",
    invalid_credentials: "That email and password don't match. Try again, or reset your password.",
    401: "That email and password don't match. Try again, or reset your password.",
    403: isDisabled(e)
      ? cloud.supportEmail
        ? phraseWith("This account has been disabled. Contact {email} if you think this is a mistake.", { email: cloud.supportEmail })
        : "This account has been disabled. Contact your server administrator if you think this is a mistake."
      : "Your organisation signs in with single sign-on. Use “Sign in with SSO” below.",
    conflict: "There's already an account with this email. Sign in instead, or reset your password.",
    bad_request: mode === "register" ? "Check your name, email and password, then try again." : "Enter a valid email address, like ada@example.com.",
  });
  const status = (e as { status?: number } | null)?.status;
  if (status === 401) return { field: "password", text };
  if (status === 403 || status === 404 || status === 409) return { field: "email", text };
  return { field: null, text };
}

/** Why the school's or company's sign-in page did not open, and what to do instead. */
const SSO_REFUSED: Record<SsoRefusal, Problem> = {
  unknown: { field: "email", text: "Thrivima isn't set up for this school or company. Check the email, or go back and sign in another way." },
  unavailable: { field: null, text: "The sign-in page of your school or company didn't open. Try again in a minute, or go back and sign in another way." },
};

/** What a single sign-on that ended here said (`?sso_error=`): one of `SsoRefusal` when it never started, the server's own words when it did not finish. */
const ssoEnd = () => new URLSearchParams(location.search).get("sso_error");
const isRefusal = (why: string | null): why is SsoRefusal => why === "unknown" || why === "unavailable";

/** The address an invitation link was sent to, if this page was opened from one. */
function invitedEmail(): string | null {
  const e = new URLSearchParams(location.search).get("signup")?.trim();
  return e && EMAIL.test(e) ? e : null;
}

/** Where a dead reset link sends the reader: the sign-in page, open on asking for a new link. */
const ASK_RESET = "/?forgot#/signin";

const NOOP_REFERRAL: AuthReferralState = {
  validate: () => null,
  settle: async () => null,
};
const useNoopReferral = () => NOOP_REFERRAL;

/** What the page opens on: an address asks for one form, an invitation or "Sign up free" for another. */
function startMode(invited: boolean): Mode {
  const q = new URLSearchParams(location.search);
  if (invited || q.has("signup") || signInAsked() === "register") return "register";
  if (cloud.startSso && isRefusal(ssoEnd())) return "sso";
  return q.has("forgot") ? "forgot" : "login";
}

/**
 * `reason`: why sign-in is asked for here, said in place of the usual lead (a view-only link's copy).
 * `onBack`: a phone's way back to the page that asked; without it Back returns to what the guest was making.
 * `onGuest`: what "Continue as guest" does on a phone, where that page is one a guest can go on with.
 */
export function AuthPage({ onAuthed, reason, onBack, onGuest }: { onAuthed: (m: Me) => void; reason?: string; onBack?: () => void; onGuest?: () => void }) {
  const phone = usePhone();
  const [invited] = useState(invitedEmail);
  const [first] = useState(() => startMode(invited !== null));
  const [mode, setMode] = useState<Mode>(first);
  const [name, setName] = useState("");
  const [email, setEmail] = useState(invited ?? "");
  const [password, setPassword] = useState("");
  const referral = (cloud.useAuthReferral ?? useNoopReferral)();
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ssoHint, setSsoHint] = useState(false);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<MfaRequiredResponse | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // Asked for once: a reload after going back to signing in opens on signing in.
  useEffect(() => {
    if (first === "forgot") forgetSignInAsk();
  }, [first]);
  // The closing section's buttons bring the reader to the form, in the mode they chose, ready to type.
  const [focusAsk, setFocusAsk] = useState(0);
  useEffect(() => {
    if (focusAsk) form.current?.querySelector("input")?.focus();
  }, [focusAsk]);
  // The SSO callback returns here with `?sso_error=` when the IdP login failed.
  useEffect(() => {
    if (!cloud.SsoLoginButton) return;
    const why = ssoEnd();
    if (why) setProblem(isRefusal(why) ? SSO_REFUSED[why] : { field: null, text: "Single sign-on didn't finish. Try again, or sign in with your email and password." });
  }, []);
  // The school's page is asked for first and opened then: going back meanwhile must not still end there.
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => {
    // Back from the school's page can show this one as it was left, still busy.
    const again = (e: PageTransitionEvent) => e.persisted && setBusy(false);
    window.addEventListener("pageshow", again);
    return () => {
      window.removeEventListener("pageshow", again);
      leaving.current?.abort();
    };
  }, []);
  const switchTo = (m: Mode) => {
    if (leaving.current) {
      leaving.current.abort();
      leaving.current = null;
      setBusy(false);
    }
    setMode(m);
    setProblem(null);
    setNotice(null);
    setSsoHint(false);
  };
  /** Every way in through this form ends here. A guest session is over before the page that asked goes on. */
  const authed = (r: Me) => {
    forgetSignInAsk();
    clearPrefetchedMe();
    signedIn();
    onAuthed({ user: r.user, orgs: r.orgs });
  };
  /** To the sign-in page of the email's school or company; without an email the form asks for it first. */
  const startSso = async () => {
    const at = email.trim();
    if (mode !== "sso") {
      switchTo("sso");
      if (!EMAIL.test(at)) return setFocusAsk((n) => n + 1);
    }
    const going = (leaving.current = new AbortController());
    setBusy(true);
    setProblem(null);
    let why: Problem | null = null;
    try {
      const refused = await cloud.startSso!(at, going.signal);
      why = refused && SSO_REFUSED[refused];
      // The browser is on its way: the button stays busy until the other page is there.
      if (!why) return;
    } catch (err) {
      why = { field: null, text: friendlyError(err) };
    }
    if (going.signal.aborted) return;
    setBusy(false);
    setProblem(why);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    // The form checks itself (noValidate), so nothing shows a browser bubble.
    if (mode === "register" && !name.trim()) return setProblem({ field: "name", text: "Enter your name." });
    if (!EMAIL.test(email.trim())) return setProblem({ field: "email", text: "Enter your email address, like ada@example.com." });
    if (mode === "sso") return void startSso();
    if (mode === "register" && password.length < MIN_PASSWORD) return setProblem({ field: "password", text: tooShort() });
    if (mode === "login" && !password) return setProblem({ field: "password", text: "Enter your password." });
    if (mode === "register") {
      const refErr = referral.validate();
      if (refErr) return setProblem({ field: "referral", text: refErr });
    }
    setBusy(true);
    setProblem(null);
    try {
      if (mode === "forgot") {
        await api("POST", "/auth/password-reset", { email: email.trim() });
        setNotice(phraseWith("We've emailed a reset link to {email}. It works for one hour. Not in your inbox? Check spam.", { email: email.trim() }));
        return;
      }
      // Checked before the account exists, so a mistyped code can be fixed instead of silently lost.
      if (mode === "register") {
        const settleErr = await referral.settle();
        if (settleErr) return setProblem({ field: "referral", text: settleErr });
      }
      const r = await api<LoginResponse>("POST", `/auth/${mode}`, mode === "login" ? { email: email.trim(), password } : { name: name.trim(), email: email.trim(), password });
      if (isMfaRequired(r)) {
        setChallenge(r);
        return;
      }
      authed(r);
    } catch (err) {
      setProblem(problemFor(mode, err));
      // 403 on sign-in or registration means the email's domain must use SSO.
      setSsoHint(Boolean(cloud.SsoLoginButton) && (err as { status?: number } | null)?.status === 403 && !isDisabled(err));
    } finally {
      setBusy(false);
    }
  };
  // A phone has no brand column beside the form, so the form's own words say what it is and what it is for.
  const title = mode === "sso" ? "Sign in with your school or company" : mode === "login" ? (phone ? "Sign in" : "Welcome to the future of design") : mode === "register" ? (phone ? "Sign up free" : "Create your account") : "Reset your password";
  const joining = !!invited && email.trim().toLowerCase() === invited.toLowerCase();
  const lead =
    mode === "sso" ? "Type your school or work email. Your school or company then asks you to sign in."
    : reason && mode !== "forgot" ? reason
    : mode === "login" ? (phone ? "See your designs on any phone or computer." : "Your engineering workspace, reimagined.")
    : mode === "forgot" ? "We'll email you a link to choose a new password."
    : joining ? "You've been invited. Create your account with this address to join your team."
    : phone ? "Keep your designs on every phone and computer."
    : "It takes a minute. You can invite your team later.";
  // On a phone people come here from "Sign up free": it says what they get, and no price, plan or team (DECISIONS 14).
  const coins = useSignupCoins(phone && mode === "register" && !reason && !joining);
  const errorOf = (f: FieldName) => (problem?.field === f ? problem.text : undefined);
  const start = (to: "register" | "login") => {
    if (mode !== to) switchTo(to);
    setFocusAsk((n) => n + 1);
  };
  const restart = () => {
    setChallenge(null);
    setPassword("");
  };
  // Back undoes the last step first: another form, then the page itself. A build without guests has nowhere to go back to.
  const leave = onBack ?? (GUEST_MODE ? () => startGuest(guestLeftAt()) : undefined);
  const opened = first === "register" ? "register" : "login";
  const back = mode === "sso" ? () => switchTo("login") : mode !== opened ? () => switchTo(opened) : leave;
  if (challenge) {
    return (
      <AuthLayout onBack={restart}>
        <Suspense fallback={null}>
          <SecondStep
            challenge={challenge}
            email={email.trim()}
            onAuthed={authed}
            onRestart={restart}
          />
        </Suspense>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout onStart={start} onBack={back}>
      <form ref={form} className="sh-auth-form" onSubmit={submit} noValidate aria-labelledby="sh-auth-title">
        <h1 id="sh-auth-title" className="sh-auth-title">
          {phrase(title)}
        </h1>
        <p className="sh-auth-lead">
          {signUpOffer(coins) ?? phrase(lead)}
        </p>
        {mode === "register" && (
          <Field label="Name" error={errorOf("name")}>
            <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" size={32} autoFocus={!phone} />
          </Field>
        )}
        <Field label="Email" error={errorOf("email")}>
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            size={32}
            // Not on a phone: the keyboard would cover the other ways in before they are read.
            autoFocus={!phone && mode !== "register"}
          />
        </Field>
        {mode !== "forgot" && mode !== "sso" && (
          <PasswordField
            label="Password"
            value={password}
            onChange={setPassword}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            hint={mode === "register" ? phraseWith("At least {n} characters.", { n: MIN_PASSWORD }) : undefined}
            error={errorOf("password")}
            aside={
              mode === "login" ? (
                <button type="button" className="sh-auth-link" onClick={() => switchTo("forgot")}>
                  {phrase("Forgot password?")}
                </button>
              ) : undefined
            }
          />
        )}
        {mode === "register" && !phone && referral.renderField?.(errorOf("referral"))}
        {problem && problem.field == null && (
          <p className="sh-auth-error" role="alert">
            {phrase(problem.text)}
          </p>
        )}
        {notice && (
          <p className="sh-auth-notice" role="status">
            {notice}
          </p>
        )}
        {mode === "forgot" && notice ? (
          // The link is on its way: sending it again is not the next step.
          <Button variant="primary" size="xl" onClick={() => switchTo("login")} className="sh-auth-submit">
            {phrase("Back to sign in")}
          </Button>
        ) : (
          <Button type="submit" variant="primary" size="xl" loading={busy} className="sh-auth-submit">
            {phrase(mode === "login" ? "Sign in" : mode === "register" ? "Create account" : mode === "sso" ? "Continue" : "Email me a reset link")}
          </Button>
        )}
        {GUEST_MODE && (mode === "login" || (phone && mode === "register")) && (
          // Feature flag (shell/guest): use the app without an account, documents kept in this browser.
          // A phone goes straight back to making things: the tour is built around the full workspace.
          <Button variant="secondary" size="xl" onClick={() => { if (phone && onGuest) return onGuest(); startGuest(phone ? guestLeftAt() : "#/"); if (!phone) offerTour(); }} className="sh-auth-guest">
            {phrase("Continue as guest")}
          </Button>
        )}
        {mode === "login" && cloud.SsoLoginButton && (
          <Suspense fallback={null}>
            <cloud.SsoLoginButton onStart={() => void startSso()} emphasized={ssoHint} />
          </Suspense>
        )}
        <p className="sh-auth-switch">
          {mode === "login" ? (
            <>
              {phrase("New here?")}{" "}
              <button type="button" className="sh-auth-link" onClick={() => switchTo("register")}>
                {phrase(phone ? "Sign up free" : "Create an account")}
              </button>
            </>
          ) : mode === "forgot" && notice ? (
            <button type="submit" className="sh-auth-link" disabled={busy}>
              {phrase("Send the link again")}
            </button>
          ) : phone && mode === "register" ? (
            <>
              {phrase("Have an account?")}{" "}
              <button type="button" className="sh-auth-link" onClick={() => switchTo("login")}>
                {phrase("Sign in")}
              </button>
            </>
          ) : (
            <button type="button" className="sh-auth-link" onClick={() => switchTo("login")}>
              {phrase("Back to sign in")}
            </button>
          )}
        </p>
        {/* Few have one: on a phone it waits at the end, folded, instead of standing before the button. */}
        {mode === "register" && phone && referral.renderField?.(errorOf("referral"))}
        {cloud.AuthPricingLine && !phone && (
          <Suspense fallback={null}>
            <cloud.AuthPricingLine variant="card" />
          </Suspense>
        )}
      </form>
    </AuthLayout>
  );
}

/** A password field with a show/hide toggle; its label stays exactly the field's name. */
function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  hint,
  error,
  aside,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  hint?: string;
  error?: string;
  aside?: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  const [caps, setCaps] = useState(false);
  const id = useId();
  // Caps Lock is the usual reason a right password is refused: say so while typing.
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.("CapsLock") ?? false);
  const capsNote = caps ? phrase("Caps Lock is on.") : undefined;
  return (
    <Field label={label} hint={[hint, capsNote].filter(Boolean).join(" ") || undefined} error={error} htmlFor={id} aside={aside}>
      <Input
        id={id}
        type={shown ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKey}
        onKeyUp={onKey}
        onBlur={() => setCaps(false)}
        autoComplete={autoComplete}
        size={32}
        suffix={<IconButton label={shown ? "Hide password" : "Show password"} icon={shown ? EyeOff : Eye} size={24} pressed={shown} onClick={() => setShown((s) => !s)} />}
      />
    </Field>
  );
}

const FEATURES = [
  { n: "01", icon: Box, title: "AI-Native CAD", text: "Transform natural language into editable parametric 3D designs." },
  { n: "02", icon: Gauge, title: "Intelligent Engineering", text: "Design, simulate and validate your mechanical components." },
  { n: "03", icon: GitBranch, title: "Collaborative Design", text: "Version control, reviews and real-time collaboration for engineering teams." },
];

const HEADLINE = ["Design", "Beyond", "Limits."];
const EASE = [0.2, 0.8, 0.2, 1] as const;

/**
 * The page around the form: brand column, the stage, and the card; with
 * `onStart`, the story and the closing section below. The card keeps a fixed
 * top, so an error or a hint never moves the form; its glass frame slides in
 * while the form itself only fades, for the same reason. Scrolling moves the
 * words and the stage, never the card. A phone has Back at the top left and no story: the form is what they came for.
 */
function AuthLayout({ children, onStart, onBack }: { children: ReactNode; onStart?: (to: "register" | "login") => void; onBack?: () => void }) {
  const phone = usePhone();
  const root = useRef<HTMLDivElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const bus = useMemo(createStageBus, []);
  // Dev builds only: lets the browser checks read where the stage thinks the page is.
  if (import.meta.env.DEV) (window as unknown as { __gcAuthBus?: unknown }).__gcAuthBus = bus;
  const mode = useStageMode();
  const show = useSlideshow(mode.live, mode.still);
  useLayoutEffect(() => {
    bus.slots.hero = slot.current;
    return () => {
      bus.slots.hero = null;
    };
  }, [bus]);
  // The page's scroll feeds the stage, and drifts the brand words behind the card as the hero leaves.
  const { scrollY } = useScroll({ container: root });
  useMotionValueEvent(scrollY, "change", (v) => {
    bus.scroll = v;
    notify(bus);
  });
  const drift = useTransform(scrollY, (v) => v * 0.28);
  const fadeOut = useTransform(scrollY, [0, 520], [1, 0]);
  const parallax = mode.still ? undefined : { y: drift, opacity: fadeOut };

  const smooth = () => !matchMedia(STILL).matches;
  const chapter = (i: number) => {
    if (root.current && track.current) scrollToChapter(root.current, track.current, i, smooth());
  };
  // Back to the top, then hand over: the form switches mode and takes focus once it is in view.
  const toForm = (to: "register" | "login") => {
    const el = root.current;
    if (!el || !onStart) return;
    if (el.scrollTop < 2) return onStart(to);
    el.scrollTo({ top: 0, behavior: smooth() ? "smooth" : "auto" });
    let fired = false;
    const finish = () => {
      if (fired) return;
      fired = true;
      el.removeEventListener("scrollend", finish);
      onStart(to);
    };
    el.addEventListener("scrollend", finish);
    setTimeout(finish, 1400);
  };

  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user">
        <div className={phone ? "auth sh-auth is-app" : "auth sh-auth"} ref={root}>
          {phone && (
            // The app's own header (AppHeader.tsx), which is not loaded here: the way back, and whose page this is.
            <header className="sh-header is-compact is-simple">
              <div className="sh-header-start">
                {onBack && (
                  <button type="button" className="sh-simple-back" aria-label={phrase("Back")} onClick={onBack}>
                    <ChevronLeft size={24} aria-hidden="true" />
                  </button>
                )}
                <span className="sh-brand">
                  <Logo />
                  <span className="sh-brand-word">{phrase("Thrivima")}</span>
                </span>
              </div>
            </header>
          )}
          {mode.live && <AuthStage root={root} bus={bus} show={show} mode={mode} />}
          <div className="sh-auth-layout">
            <nav className="sh-auth-nav" aria-label={phrase("Site")}>
              {cloud.AuthNavExtras && (
                <Suspense fallback={null}>
                  <cloud.AuthNavExtras />
                </Suspense>
              )}
              <a className="sh-site-social" href={DISCORD_URL} target="_blank" rel="noopener noreferrer" aria-label="Discord">
                <DiscordMark />
                <span className="sh-site-social-label">Discord</span>
              </a>
              <a className="sh-site-github" href={GITHUB_URL} target="_blank" rel="noopener noreferrer" aria-label="GitHub">
                <GitHubMark />
                <span className="sh-site-github-label">GitHub</span>
              </a>
            </nav>
            <aside className="sh-auth-brand" aria-label={phrase("Thrivima")}>
              <div className="sh-auth-mark">
                <Logo size={30} />
                <span>{phrase("Thrivima")}</span>
              </div>
              <m.div className="sh-auth-hero" style={parallax}>
                <p className="sh-auth-headline">
                  {HEADLINE.map((w, i) => (
                    <Fragment key={w}>
                      <span className="sh-auth-word">
                        <m.span initial={{ y: "108%" }} animate={{ y: "0%" }} transition={{ duration: 0.9, delay: 0.5 + i * 0.1, ease: EASE }}>
                          {w}
                        </m.span>
                      </span>{" "}
                    </Fragment>
                  ))}
                </p>
                <m.p className="sh-auth-tagline" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8, delay: 0.95, ease: EASE }}>
                  {phrase("From imagination to manufacturable reality. Experience intelligent parametric CAD powered by AI.")}
                </m.p>
                {onStart && cloud.AuthPricingLine && (
                  <Suspense fallback={null}>
                    <cloud.AuthPricingLine variant="hero" />
                  </Suspense>
                )}
                {onStart && cloud.AuthTourVideo && (
                  <Suspense fallback={null}>
                    <cloud.AuthTourVideo variant="card" />
                  </Suspense>
                )}
              </m.div>
              <m.ol className="sh-auth-points" style={parallax}>
                {FEATURES.map((f, i) => (
                  <li key={f.n}>
                    <span className="sh-auth-point-n" aria-hidden="true">
                      {f.n}
                    </span>
                    {onStart ? (
                      // Each point opens its chapter further down the page.
                      <m.button type="button" className="sh-auth-point-title sh-auth-point-link" aria-describedby={`sh-point-${f.n}`} onClick={() => chapter(i)} whileHover={{ x: 3 }} transition={{ duration: 0.2, ease: EASE }}>
                        <Icon icon={f.icon} size={16} />
                        {f.title}
                      </m.button>
                    ) : (
                      <span className="sh-auth-point-title">
                        <Icon icon={f.icon} size={16} />
                        {f.title}
                      </span>
                    )}
                    <span className="sh-auth-point-text" id={`sh-point-${f.n}`}>
                      {f.text}
                    </span>
                  </li>
                ))}
              </m.ol>
            </aside>
            <div className="sh-auth-show">
              <div className="sh-auth-slot" ref={slot} aria-hidden="true">
                {!mode.live && !phone && <GearboxDrawing className="sh-auth-drawing" />}
              </div>
            </div>
            <main className="sh-auth-main">
              <div className="sh-auth-card">
                {!phone && (
                  <div className="sh-auth-mark sh-auth-mark--compact">
                    <Logo />
                    <span>{phrase("Thrivima")}</span>
                  </div>
                )}
                {children}
              </div>
              {onStart && !phone && cloud.AuthTourVideo && (
                <Suspense fallback={null}>
                  <cloud.AuthTourVideo variant="line" />
                </Suspense>
              )}
            </main>
          </div>
          {onStart && !phone && <Story root={root} bus={bus} live={mode.live} onStart={toForm} track={track} />}
          {onStart && cloud.AuthFooter && (
            <Suspense fallback={null}>
              <cloud.AuthFooter />
            </Suspense>
          )}
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}

/** Landing page of the emailed link `/reset-password?token=…`. */
export function ResetPassword() {
  const token = new URLSearchParams(location.search).get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [problem, setProblem] = useState<{ field: "password" | "confirm" | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  // Without its token, used before or older than an hour: no password typed here can work, so ask for a new link instead.
  const [dead, setDead] = useState(!token);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < MIN_PASSWORD) return setProblem({ field: "password", text: tooShort() });
    if (password !== confirm) return setProblem({ field: "confirm", text: "The two passwords don't match." });
    setBusy(true);
    setProblem(null);
    try {
      await api("POST", "/auth/password-reset/confirm", { token, password });
      setDone(true);
    } catch (err) {
      const status = (err as { status?: number } | null)?.status;
      if (status === 400 || status === 404) setDead(true);
      else setProblem({ field: null, text: friendlyError(err) });
    } finally {
      setBusy(false);
    }
  };
  const home = () => {
    if (isGuest()) endGuest();
    // They have an account and came to use it: a phone must not open as a guest instead of asking for the password.
    noteAccount();
    history.replaceState(null, "", "/#/");
    location.reload();
  };
  const askAgain = () => {
    if (isGuest()) endGuest();
    location.assign(ASK_RESET);
  };
  return (
    <AuthLayout onBack={done ? undefined : home}>
      <form className="sh-auth-form" onSubmit={submit} noValidate aria-labelledby="sh-auth-title">
        <h1 id="sh-auth-title" className="sh-auth-title">
          {phrase(dead ? "This link has stopped working" : "Choose a new password")}
        </h1>
        {dead ? (
          <>
            <p className="sh-auth-lead" role="alert">
              {phrase("A reset link works once, for one hour. Ask for a new one.")}
            </p>
            <Button variant="primary" size="xl" onClick={askAgain} className="sh-auth-submit">
              {phrase("Get a new link")}
            </Button>
          </>
        ) : done ? (
          <>
            <p className="sh-auth-lead" role="status">
              {phrase("Your password was changed and every other session was signed out.")}
            </p>
            <Button variant="primary" size="xl" onClick={home} className="sh-auth-submit">
              {phrase("Sign in")}
            </Button>
          </>
        ) : (
          <>
            <p className="sh-auth-lead">{phraseWith("Use at least {n} characters. Other sessions are signed out when it changes.", { n: MIN_PASSWORD })}</p>
            <PasswordField label="New password" value={password} onChange={setPassword} autoComplete="new-password" error={problem?.field === "password" ? problem.text : undefined} />
            <PasswordField label="Repeat it" value={confirm} onChange={setConfirm} autoComplete="new-password" error={problem?.field === "confirm" ? problem.text : undefined} />
            {problem && problem.field == null && (
              <p className="sh-auth-error" role="alert">
                {phrase(problem.text)}
              </p>
            )}
            <Button type="submit" variant="primary" size="xl" loading={busy} className="sh-auth-submit">
              {phrase("Set password")}
            </Button>
          </>
        )}
      </form>
    </AuthLayout>
  );
}

export default AuthPage;
