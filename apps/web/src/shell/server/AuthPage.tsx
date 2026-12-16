/**
 * Sign-in, registration, the password-reset request and the emailed reset
 * link's page (plan M3 task 10, SH-21).
 *
 * - A stage behind it: the brand column, a 3D showcase of four mechanisms
 *   that build and run in turn on their own, with no controls
 *   (auth/AuthStage, lazy), and the form on a glass card. Phones get the
 *   form and drawings.
 * - Below the fold, sign-in only: a scrolled story of what the product does,
 *   built on one part (auth/Story), and a closing call to action that brings
 *   the reader back to the form.
 * - Errors are sentences bound to the field they concern (aria-invalid),
 *   never the server's raw text.
 * - The form sits at a fixed distance from the top, so an error or a hint
 *   never moves it.
 * - Single sign-on is a quiet link under an "or" divider.
 * - An invitation's link (`/?signup=<email>`) opens "Create your account"
 *   with the invited address filled in; a bare `/?signup` (the site pages'
 *   "Start designing") opens it empty.
 * - The site's links sit at the top right (Download, Contact us, GitHub) and in the
 *   footer under the story, with the company's registered details.
 */
import { cloud } from "../../cloud/registry";
import { phrase } from "../../i18n";
import { domAnimation, LazyMotion, m, MotionConfig, useMotionValueEvent, useScroll, useTransform } from "framer-motion";
import { Box, Eye, EyeOff, Gauge, GitBranch } from "lucide-react";
import { Fragment, type FormEvent, type KeyboardEvent, lazy, type ReactNode, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/http";
import type { Me } from "../../api/types";
import type { AuthReferralState } from "../../cloud/types";
import { Button, Field, friendlyError, Icon, IconButton, Input } from "../../ui";
import { errorInfo } from "../../ui/format/errors";
import { Logo } from "../../ui/Logo";
import { isMfaRequired, type LoginResponse, type MfaRequiredResponse } from "../account/twoFactor";
import { DiscordMark, DISCORD_URL, GitHubMark, GITHUB_URL } from "../community";
import { endGuest, GUEST_MODE, isGuest, startGuest } from "../guest";
import { clearPrefetchedMe } from "./prefetch";
import { offerTour } from "../tour/tour";
import { AuthStage, STILL, useSlideshow, useStageMode } from "./auth/AuthStage";
import { GearboxDrawing } from "./auth/GearboxDrawing";
import { createStageBus, notify, scrollToChapter } from "./auth/stage";
import { Story } from "./auth/Story";
import "./auth.css";

// After the password, for accounts with two-step verification: loaded only then.
const SecondStep = lazy(() => import("./auth/SecondStep"));

type Mode = "login" | "register" | "forgot";
type FieldName = "name" | "email" | "password" | "referral";
interface Problem {
  field: FieldName | null;
  text: string;
}

const MIN_PASSWORD = 8;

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
        ? `This account has been disabled. Contact ${cloud.supportEmail} if you think this is a mistake.`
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

/** The address an invitation link was sent to, if this page was opened from one. */
function invitedEmail(): string | null {
  const e = new URLSearchParams(location.search).get("signup")?.trim();
  return e && /^\S+@\S+\.\S+$/.test(e) ? e : null;
}

/** Drop `?signup=` once it has done its job, so a reload doesn't reopen sign-up. */
function forgetInvite(): void {
  const q = new URLSearchParams(location.search);
  if (!q.has("signup")) return;
  q.delete("signup");
  const rest = q.toString();
  history.replaceState(history.state, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`);
}

const NOOP_REFERRAL: AuthReferralState = {
  validate: () => null,
  settle: async () => null,
};
const useNoopReferral = () => NOOP_REFERRAL;

/** `reason`: why sign-in is asked for here, said in place of the usual lead (a view-only link's copy). */
export function AuthPage({ onAuthed, reason }: { onAuthed: (m: Me) => void; reason?: string }) {
  const [invited] = useState(invitedEmail);
  const [mode, setMode] = useState<Mode>(invited || new URLSearchParams(location.search).has("signup") ? "register" : "login");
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
  // The closing section's buttons bring the reader to the form, in the mode they chose, ready to type.
  const [focusAsk, setFocusAsk] = useState(0);
  useEffect(() => {
    if (focusAsk) form.current?.querySelector("input")?.focus();
  }, [focusAsk]);
  // The SSO callback returns here with `?sso_error=` when the IdP login failed.
  useEffect(() => {
    if (!cloud.SsoLoginButton) return;
    const q = new URLSearchParams(location.search).get("sso_error");
    if (q) setProblem({ field: null, text: "Single sign-on didn't finish. Try again, or sign in with your email and password." });
  }, []);
  const switchTo = (m: Mode) => {
    setMode(m);
    setProblem(null);
    setNotice(null);
    setSsoHint(false);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    // The form checks itself (noValidate), so nothing shows a browser bubble.
    if (mode === "register" && !name.trim()) return setProblem({ field: "name", text: "Enter your name." });
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setProblem({ field: "email", text: "Enter your email address, like ada@example.com." });
    if (mode === "register" && password.length < MIN_PASSWORD) return setProblem({ field: "password", text: `Use at least ${MIN_PASSWORD} characters.` });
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
        setNotice(`We've emailed a reset link to ${email.trim()}. It works for one hour. Not in your inbox? Check spam.`);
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
      forgetInvite();
      clearPrefetchedMe();
      onAuthed({ user: r.user, orgs: r.orgs });
    } catch (err) {
      setProblem(problemFor(mode, err));
      // 403 on sign-in or registration means the email's domain must use SSO.
      setSsoHint(Boolean(cloud.SsoLoginButton) && (err as { status?: number } | null)?.status === 403 && !isDisabled(err));
    } finally {
      setBusy(false);
    }
  };
  const title = mode === "login" ? "Welcome to the future of design" : mode === "register" ? "Create your account" : "Reset your password";
  const lead = reason && mode !== "forgot" ? reason :
    mode === "login" ? "Your engineering workspace, reimagined." : mode === "register" ? (invited && email.trim().toLowerCase() === invited.toLowerCase() ? "You've been invited. Create your account with this address to join your team." : "It takes a minute. You can invite your team later.") : "We'll email you a link to choose a new password.";
  const errorOf = (f: FieldName) => (problem?.field === f ? problem.text : undefined);
  const start = (to: "register" | "login") => {
    if (mode !== to) switchTo(to);
    setFocusAsk((n) => n + 1);
  };
  if (challenge) {
    return (
      <AuthLayout>
        <Suspense fallback={null}>
          <SecondStep
            challenge={challenge}
            email={email.trim()}
            onAuthed={(r) => {
              forgetInvite();
              clearPrefetchedMe();
              onAuthed({ user: r.user, orgs: r.orgs });
            }}
            onRestart={() => {
              setChallenge(null);
              setPassword("");
            }}
          />
        </Suspense>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout onStart={start}>
      <form ref={form} className="sh-auth-form" onSubmit={submit} noValidate aria-labelledby="sh-auth-title">
        <h1 id="sh-auth-title" className="sh-auth-title">
          {title}
        </h1>
        <p className="sh-auth-lead">{lead}</p>
        {mode === "register" && (
          <Field label="Name" error={errorOf("name")}>
            <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" size={32} autoFocus />
          </Field>
        )}
        <Field label="Email" error={errorOf("email")}>
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            size={32}
            autoFocus={mode !== "register"}
          />
        </Field>
        {mode !== "forgot" && (
          <PasswordField
            label="Password"
            value={password}
            onChange={setPassword}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            hint={mode === "register" ? `At least ${MIN_PASSWORD} characters.` : undefined}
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
        {mode === "register" && referral.renderField?.(errorOf("referral"))}
        {problem && problem.field == null && (
          <p className="sh-auth-error" role="alert">
            {problem.text}
          </p>
        )}
        {notice && (
          <p className="sh-auth-notice" role="status">
            {notice}
          </p>
        )}
        <Button type="submit" variant="primary" size="xl" loading={busy} className="sh-auth-submit">
          {mode === "login" ? "Sign in" : mode === "register" ? "Create account" : "Email me a reset link"}
        </Button>
        {GUEST_MODE && mode === "login" && (
          // Feature flag (shell/guest): use the app without an account, documents kept in this browser.
          <Button variant="secondary" size="xl" onClick={() => { startGuest(); offerTour(); }} className="sh-auth-guest">
            {phrase("Continue as guest")}
          </Button>
        )}
        {mode === "login" && cloud.SsoLoginButton && (
          <Suspense fallback={null}>
            <cloud.SsoLoginButton email={email} emphasized={ssoHint} />
          </Suspense>
        )}
        <p className="sh-auth-switch">
          {mode === "login" ? (
            <>
              {phrase("New here?")}{" "}
              <button type="button" className="sh-auth-link" onClick={() => switchTo("register")}>
                {phrase("Create an account")}
              </button>
            </>
          ) : (
            <button type="button" className="sh-auth-link" onClick={() => switchTo("login")}>
              {phrase("Back to sign in")}
            </button>
          )}
        </p>
        {cloud.AuthPricingLine && (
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
  const capsNote = caps ? "Caps Lock is on." : undefined;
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
 * words and the stage, never the card.
 */
function AuthLayout({ children, onStart }: { children: ReactNode; onStart?: (to: "register" | "login") => void }) {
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
        <div className="auth sh-auth" ref={root}>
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
                {!mode.live && <GearboxDrawing className="sh-auth-drawing" />}
              </div>
            </div>
            <main className="sh-auth-main">
              <div className="sh-auth-card">
                <div className="sh-auth-mark sh-auth-mark--compact">
                  <Logo />
                  <span>{phrase("Thrivima")}</span>
                </div>
                {children}
              </div>
              {onStart && cloud.AuthTourVideo && (
                <Suspense fallback={null}>
                  <cloud.AuthTourVideo variant="line" />
                </Suspense>
              )}
            </main>
          </div>
          {onStart && <Story root={root} bus={bus} live={mode.live} onStart={toForm} track={track} />}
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
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < MIN_PASSWORD) return setProblem({ field: "password", text: `Use at least ${MIN_PASSWORD} characters.` });
    if (password !== confirm) return setProblem({ field: "confirm", text: "The two passwords don't match." });
    setBusy(true);
    setProblem(null);
    try {
      await api("POST", "/auth/password-reset/confirm", { token, password });
      setDone(true);
    } catch (err) {
      const expired = "This link has expired or was already used. Ask for a new one from the sign-in page.";
      setProblem({ field: null, text: friendlyError(err, { 400: expired, 404: expired }) });
    } finally {
      setBusy(false);
    }
  };
  const home = () => {
    if (isGuest()) endGuest();
    history.replaceState(null, "", "/#/");
    location.reload();
  };
  return (
    <AuthLayout>
      <form className="sh-auth-form" onSubmit={submit} noValidate aria-labelledby="sh-auth-title">
        <h1 id="sh-auth-title" className="sh-auth-title">
          {phrase("Choose a new password")}
        </h1>
        {done ? (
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
            <p className="sh-auth-lead">{phrase("Use at least")} {MIN_PASSWORD} characters. Other sessions are signed out when it changes.</p>
            <PasswordField label="New password" value={password} onChange={setPassword} autoComplete="new-password" error={problem?.field === "password" ? problem.text : undefined} />
            <PasswordField label="Repeat it" value={confirm} onChange={setConfirm} autoComplete="new-password" error={problem?.field === "confirm" ? problem.text : undefined} />
            {problem && problem.field == null && (
              <p className="sh-auth-error" role="alert">
                {problem.text}
              </p>
            )}
            {!token && (
              <p className="sh-auth-error" role="alert">
                {phrase("This link is missing its token. Ask for a new one from the sign-in page.")}
              </p>
            )}
            <Button type="submit" variant="primary" size="xl" loading={busy} disabled={!token} disabledReason="This link is missing its token" className="sh-auth-submit">
              {phrase("Set password")}
            </Button>
          </>
        )}
      </form>
    </AuthLayout>
  );
}

export default AuthPage;
