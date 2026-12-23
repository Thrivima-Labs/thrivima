/**
 * The sign-in page after a right password, when a second step follows
 * (gc-server api/two_factor.rs): a code from the authenticator app (or a
 * recovery code), or, when an organisation requires two-step verification
 * and the account has none, setting it up there and then. Loaded only when
 * needed, so the sign-in page stays as light as before.
 */
import { phrase, phraseWith } from "../../../i18n";
import { ShieldCheck } from "lucide-react";
import { type FormEvent, useState } from "react";
import { api } from "../../../api/http";
import { Button, Field, friendlyError, Input, toast } from "../../../ui";
import { errorInfo } from "../../../ui/format/errors";
import { RecoveryCodes, TotpSetup } from "../../account/TotpSetup";
import { type AuthResponse, isRecoveryCode, type MfaRequiredResponse, type TotpEnrollment, totpCode } from "../../account/twoFactor";
import "../../account/twoFactor.css";

const ERRORS = {
  invalid_code: "That code isn't right. Check the time on your phone, then try the newest code.",
  sign_in_expired: "This sign-in has expired. Enter your email and password again.",
  rate_limited: "Too many wrong codes. Wait a few minutes, then sign in again.",
};

export default function SecondStep({ challenge, email, onAuthed, onRestart }: { challenge: MfaRequiredResponse; email: string; onAuthed: (r: AuthResponse) => void; onRestart: () => void }) {
  return challenge.step === "enroll" ? <Enroll challenge={challenge} email={email} onAuthed={onAuthed} onRestart={onRestart} /> : <Code challenge={challenge} onAuthed={onAuthed} onRestart={onRestart} />;
}

function Code({ challenge, onAuthed, onRestart }: { challenge: MfaRequiredResponse; onAuthed: (r: AuthResponse) => void; onRestart: () => void }) {
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const typed = recovery ? (isRecoveryCode(code) ? code.trim() : null) : totpCode(code);
    if (!typed) return setError(recovery ? "Enter one of your recovery codes, like abcde-12345." : "Enter the 6-digit code your authenticator app shows.");
    setBusy(true);
    setError(null);
    try {
      const r = await api<AuthResponse>("POST", "/auth/login/2fa", { pending_token: challenge.pending_token, code: typed });
      if (r.recovery_codes_left != null) {
        toast({
          title: phraseWith("Signed in with a recovery code: {n} left", { n: r.recovery_codes_left }),
          description: "Make new codes, or move two-step verification to your new phone, in Account › Sign-in security.",
          tone: r.recovery_codes_left <= 2 ? "warning" : undefined,
        });
      }
      onAuthed(r);
    } catch (err) {
      const c = errorInfo(err).code;
      setExpired(c === "sign_in_expired" || c === "rate_limited");
      setError(friendlyError(err, ERRORS));
      setCode("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="sh-auth-form tf-second-step" onSubmit={(e) => void submit(e)} noValidate aria-labelledby="sh-auth-title">
      <h1 id="sh-auth-title" className="sh-auth-title">
        {phrase("Two-step verification")}
      </h1>
      <p className="sh-auth-lead">{phrase(recovery ? "Enter one of the recovery codes you saved when you set it up. Each works once." : "Enter the code from your authenticator app.")}</p>
      <Field label={recovery ? "Recovery code" : "Authentication code"} error={error ?? undefined}>
        <Input
          key={recovery ? "recovery" : "totp"}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode={recovery ? "text" : "numeric"}
          autoComplete="one-time-code"
          maxLength={recovery ? 12 : 9}
          placeholder={recovery ? "abcde-12345" : "123 456"}
          size={32}
          autoFocus
          disabled={expired}
        />
      </Field>
      {expired ? (
        <Button variant="primary" size="xl" className="sh-auth-submit" onClick={onRestart}>
          {phrase("Sign in again")}
        </Button>
      ) : (
        <Button type="submit" variant="primary" size="xl" loading={busy} className="sh-auth-submit" icon={ShieldCheck}>
          {phrase("Verify")}
        </Button>
      )}
      <p className="sh-auth-switch">
        <button
          type="button"
          className="sh-auth-link"
          onClick={() => {
            setRecovery((r) => !r);
            setCode("");
            setError(null);
          }}
        >
          {phrase(recovery ? "Use your authenticator app" : "Use a recovery code")}
        </button>
        {" · "}
        <button type="button" className="sh-auth-link" onClick={onRestart}>
          {phrase("Back to sign in")}
        </button>
      </p>
    </form>
  );
}

function Enroll({ challenge, email, onAuthed, onRestart }: { challenge: MfaRequiredResponse; email: string; onAuthed: (r: AuthResponse) => void; onRestart: () => void }) {
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [done, setDone] = useState<AuthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const org = challenge.required_by ?? phrase("Your organisation");
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      setEnrollment(await api<TotpEnrollment>("POST", "/auth/login/2fa/enroll", { pending_token: challenge.pending_token }));
    } catch (err) {
      setError(friendlyError(err, ERRORS));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sh-auth-form tf-second-step">
      <h1 id="sh-auth-title" className="sh-auth-title">
        {phrase("Set up two-step verification")}
      </h1>
      {done?.recovery_codes ? (
        <RecoveryCodes codes={done.recovery_codes} account={email} doneLabel="Continue to Thrivima" onDone={() => onAuthed(done)} />
      ) : enrollment ? (
        <TotpSetup
          enrollment={enrollment}
          confirmLabel="Turn on and sign in"
          onCancel={onRestart}
          onConfirm={async (code) => {
            try {
              const r = await api<AuthResponse>("POST", "/auth/login/2fa/enroll/confirm", { pending_token: challenge.pending_token, code });
              if (r.recovery_codes?.length) setDone(r);
              else onAuthed(r);
            } catch (err) {
              throw new Error(friendlyError(err, ERRORS));
            }
          }}
        />
      ) : (
        <>
          <p className="sh-auth-lead">{phraseWith("{org} asks everyone who signs in with a password for a second step: a code from an authenticator app on your phone. It takes a minute.", { org })}</p>
          {error && (
            <p className="sh-auth-error" role="alert">
              {error}
            </p>
          )}
          <Button variant="primary" size="xl" className="sh-auth-submit" icon={ShieldCheck} loading={busy} onClick={() => void start()} autoFocus>
            {phrase("Set it up")}
          </Button>
          <p className="sh-auth-switch">
            <button type="button" className="sh-auth-link" onClick={onRestart}>
              {phrase("Back to sign in")}
            </button>
          </p>
        </>
      )}
    </div>
  );
}
