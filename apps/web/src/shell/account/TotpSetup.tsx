/**
 * Setting up an authenticator app, used by Account › Sign-in security and by
 * the sign-in page when an organisation requires it: the QR code (drawn here
 * in the browser from the otpauth URI: the secret never goes to a QR
 * service), the key to type by hand, and the first code that confirms it.
 * Then the recovery codes, once, with Copy and Download.
 */
import { phrase, phraseWith } from "../../i18n";
import { Check, Copy, Download, RefreshCw, ShieldCheck, ShieldOff, Smartphone } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { copyText } from "../../collab/commands";
import { Button, Field, IconButton, Input, Spinner, toast } from "../../ui";
import { groupSecret, qrPath, recoveryCodesText, type RecoveryCodesResponse, statusLine, type TotpEnrollment, totpCode, type TwoFactorStatus } from "./twoFactor";
import "./twoFactor.css";

/** The otpauth URI as a QR code; the encoder loads only when one is shown. */
export function QrCode({ value, size = 184 }: { value: string; size?: number }) {
  const [matrix, setMatrix] = useState<boolean[][] | null>(null);
  useEffect(() => {
    let live = true;
    void import("uqr").then(({ encode }) => {
      if (live) setMatrix(encode(value, { ecc: "M", border: 2 }).data);
    });
    return () => {
      live = false;
    };
  }, [value]);
  if (!matrix) {
    return (
      <div className="tf-qr tf-qr-wait" style={{ width: size, height: size }}>
        <Spinner size={20} />
      </div>
    );
  }
  const n = matrix.length;
  return (
    <svg className="tf-qr" width={size} height={size} viewBox={`0 0 ${n} ${n}`} role="img" aria-label={phrase("QR code for your authenticator app")} shapeRendering="crispEdges">
      {/* check-ui-allow raw-hex: authenticator apps scan black on white whatever the theme */}
      <rect width={n} height={n} fill="#fff" />
      {/* check-ui-allow raw-hex: authenticator apps scan black on white whatever the theme */}
      <path d={qrPath(matrix)} fill="#000" />
    </svg>
  );
}

export function TotpSetup({ enrollment, onConfirm, onCancel, confirmLabel = "Turn on" }: { enrollment: TotpEnrollment; onConfirm: (code: string) => Promise<void>; onCancel?: () => void; confirmLabel?: string }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const c = totpCode(code);
    if (!c) return setError("Enter the 6-digit code your app shows.");
    setBusy(true);
    setError(null);
    try {
      await onConfirm(c);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setCode("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="tf-setup" onSubmit={(e) => void submit(e)} noValidate aria-label={phrase("Set up your authenticator app")}>
      <ol className="tf-steps">
        <li>
          <p className="tf-step-title">{phrase("Scan this with an authenticator app")}</p>
          <p className="ad-hint">{phrase("Google Authenticator, Microsoft Authenticator, 1Password, Authy or any app that shows 6-digit codes.")}</p>
          <div className="tf-scan">
            <QrCode value={enrollment.otpauth_uri} />
            <div className="tf-key">
              <span className="ad-hint">{phrase("Can't scan it? Add the account by hand with this key:")}</span>
              <div className="ad-copy">
                <code className="copyable tf-secret" data-secret>
                  {groupSecret(enrollment.secret)}
                </code>
                <IconButton label="Copy key" icon={Copy} size={28} onClick={() => void copyText(enrollment.secret, "Key")} />
              </div>
              <span className="ad-hint">
                Issuer {enrollment.issuer} · {phrase("Account")} {enrollment.account}, time-based, {enrollment.digits} digits.
              </span>
            </div>
          </div>
        </li>
        <li>
          <p className="tf-step-title">{phrase("Enter the code it shows")}</p>
          <Field label="Code" error={error ?? undefined} hint="Codes change every 30 seconds.">
            <Input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={9} placeholder="123 456" autoFocus />
          </Field>
        </li>
      </ol>
      <div className="ad-actions">
        <Button type="submit" variant="primary" icon={ShieldCheck} loading={busy}>
          {confirmLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            {phrase("Cancel")}
          </Button>
        )}
      </div>
    </form>
  );
}

/** New recovery codes, shown once. */
export function RecoveryCodes({ codes, account, issuer = "Thrivima", onDone, doneLabel = "Done, I saved them" }: { codes: readonly string[]; account: string; issuer?: string; onDone: () => void; doneLabel?: string }) {
  const text = recoveryCodesText(account, codes, new Date(), issuer);
  const filename = `${issuer.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-recovery-codes.txt`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="secret-box tf-codes" role="status">
      <p className="ac-secret-title">
        <Check size={16} aria-hidden="true" />
        <strong>{phrase("Save your recovery codes now: you won't see them again.")}</strong>
      </p>
      <p className="ad-hint">{phrase("If you lose your phone, each code signs you in once instead of an app code.")}</p>
      <ul className="tf-code-list" aria-label={phrase("Recovery codes")}>
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
      <div className="ad-actions">
        <Button variant="secondary" size="sm" icon={Copy} onClick={() => void copyText(codes.join("\n"), "Recovery codes")}>
          {phrase("Copy")}
        </Button>
        <Button variant="secondary" size="sm" icon={Download} onClick={download}>
          {phrase("Download")}
        </Button>
        <Button variant="primary" size="sm" icon={Check} onClick={onDone}>
          {doneLabel}
        </Button>
      </div>
    </div>
  );
}

type ManageMode = { kind: "idle" } | { kind: "password" } | { kind: "setup"; enrollment: TotpEnrollment } | { kind: "codes"; codes: string[] } | { kind: "verify"; next: "regenerate" | "disable" };

/** Reusable two-step verification management flow (shared by Account Settings and Admin Settings). */
export function TwoFactorManage({
  status,
  email,
  issuer = "Thrivima",
  onEnroll,
  onConfirm,
  onRegenerate,
  onDisable,
  onChanged,
  formatError,
}: {
  status: TwoFactorStatus;
  email: string;
  issuer?: string;
  onEnroll: (password: string) => Promise<TotpEnrollment>;
  onConfirm: (code: string) => Promise<RecoveryCodesResponse>;
  onRegenerate: (password: string, code: string) => Promise<RecoveryCodesResponse>;
  onDisable: (password: string, code: string) => Promise<void>;
  onChanged: () => void;
  formatError: (err: unknown) => { field: "password" | "code" | null; text: string };
}) {
  const [mode, setMode] = useState<ManageMode>({ kind: "idle" });
  const idle = () => setMode({ kind: "idle" });
  const on = status.enabled;

  if (mode.kind === "password") {
    return (
      <VerifyForm
        title={on ? "Move two-step verification to a new phone" : "Turn on two-step verification"}
        submitLabel="Continue"
        onCancel={idle}
        formatError={formatError}
        onSubmit={async (password) => {
          const enrollment = await onEnroll(password);
          setMode({ kind: "setup", enrollment });
        }}
      />
    );
  }
  if (mode.kind === "setup") {
    return (
      <TotpSetup
        enrollment={mode.enrollment}
        confirmLabel={on ? "Use this phone" : "Turn on"}
        onCancel={idle}
        onConfirm={async (code) => {
          try {
            const r = await onConfirm(code);
            setMode({ kind: "codes", codes: r.recovery_codes });
            toast({ title: on ? "Two-step verification moved to your new phone" : "Two-step verification is on", tone: "success" });
            onChanged();
          } catch (e) {
            throw new Error(formatError(e).text);
          }
        }}
      />
    );
  }
  if (mode.kind === "codes") {
    return <RecoveryCodes codes={mode.codes} account={email} issuer={issuer} onDone={idle} />;
  }
  if (mode.kind === "verify") {
    const disabling = mode.next === "disable";
    return (
      <VerifyForm
        title={disabling ? "Turn off two-step verification" : "Make new recovery codes"}
        withCode
        submitLabel={disabling ? "Turn off" : "Make new codes"}
        destructive={disabling}
        onCancel={idle}
        formatError={formatError}
        onSubmit={async (password, code) => {
          if (disabling) {
            await onDisable(password, code);
            toast({ title: "Two-step verification is off" });
            idle();
          } else {
            const r = await onRegenerate(password, code);
            setMode({ kind: "codes", codes: r.recovery_codes });
          }
          onChanged();
        }}
      />
    );
  }
  return (
    <div className="tf-manage">
      <p className="ad-hint">{statusLine(status)}</p>
      {status.available && (
        <div className="ad-actions">
          {on ? (
            <>
              <Button variant="secondary" icon={RefreshCw} onClick={() => setMode({ kind: "verify", next: "regenerate" })}>
                {phrase("New recovery codes")}
              </Button>
              <Button variant="secondary" icon={Smartphone} onClick={() => setMode({ kind: "password" })}>
                {phrase("Move to a new phone")}
              </Button>
              <Button
                variant="ghost"
                icon={ShieldOff}
                onClick={() => setMode({ kind: "verify", next: "disable" })}
                disabled={!!status.required_by}
                disabledReason={status.required_by ? phraseWith("{org} requires two-step verification", { org: status.required_by }) : ""}
              >
                {phrase("Turn off")}
              </Button>
            </>
          ) : (
            <Button variant="primary" icon={ShieldCheck} onClick={() => setMode({ kind: "password" })}>
              {phrase("Turn on")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function VerifyForm({
  title,
  submitLabel,
  withCode,
  destructive,
  onSubmit,
  onCancel,
  formatError,
}: {
  title: string;
  submitLabel: string;
  withCode?: boolean;
  destructive?: boolean;
  onSubmit: (password: string, code: string) => Promise<void>;
  onCancel: () => void;
  formatError: (err: unknown) => { field: "password" | "code" | null; text: string };
}) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<{ field: "password" | "code" | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) return setError({ field: "password", text: "Enter your password." });
    if (withCode && !code.trim()) return setError({ field: "code", text: "Enter a code from your app, or a recovery code." });
    setBusy(true);
    setError(null);
    try {
      await onSubmit(password, code.trim());
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="ad-form tf-form" onSubmit={(e) => void submit(e)} noValidate aria-label={title}>
      <p className="tf-step-title ad-form-wide">{title}</p>
      <Field label="Password" error={error?.field === "password" ? error.text : undefined}>
        <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus />
      </Field>
      {withCode && (
        <Field label="Code" hint="From your authenticator app, or a recovery code." error={error?.field === "code" ? error.text : undefined}>
          <Input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" maxLength={12} />
        </Field>
      )}
      {error && error.field == null && (
        <p className="co-error ad-form-wide" role="alert">
          {error.text}
        </p>
      )}
      <div className="ad-actions ad-form-wide">
        <Button type="submit" variant={destructive ? "danger" : "primary"} loading={busy}>
          {submitLabel}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {phrase("Cancel")}
        </Button>
      </div>
    </form>
  );
}
