/**
 * Account › Sign-in security (#/account/security): two-step verification
 * with an authenticator app (gc-server api/two_factor.rs). Turning it on
 * asks for the password, shows the QR code and the key, and takes the first
 * code; the recovery codes follow, once. When it is on: new recovery codes,
 * moving it to a new phone, and turning it off (password and a code, not
 * while an organisation requires it).
 */
import { phrase } from "../../i18n";
import { KeyRound, ShieldCheck, ShieldOff } from "lucide-react";
import { type Ref, useCallback, useEffect, useState } from "react";
import { api } from "../../api/http";
import { PageHead } from "../../collab/admin/parts";
import { Badge, friendlyError, Skeleton, usePhone } from "../../ui";
import { TwoFactorManage } from "./TotpSetup";
import { type RecoveryCodesResponse, type TotpEnrollment, type TwoFactorStatus } from "./twoFactor";
import "./twoFactor.css";

const wrongCode = "That code isn't right. Check the time on your phone, or use a recovery code.";
const ERRORS = {
  wrong_password: "That password is wrong.",
  invalid_code: wrongCode,
  rate_limited: "Too many tries. Wait a few minutes, then try again.",
};

function formatAccountError(err: unknown): { field: "password" | "code" | null; text: string } {
  const text = friendlyError(err, ERRORS);
  const status = (err as { status?: number } | null)?.status;
  const code = (err as { body?: { error?: { code?: string } } } | null)?.body?.error?.code;
  return { field: code === "invalid_code" ? "code" : status === 401 ? "password" : null, text };
}

export function SecuritySettings({ headRef, email }: { headRef: Ref<HTMLHeadingElement>; email: string }) {
  const phone = usePhone();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setStatus(await api<TwoFactorStatus>("GET", "/auth/2fa"));
      setError(null);
    } catch (e) {
      setError(friendlyError(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const on = status?.enabled ?? false;

  return (
    <>
      <PageHead ref={headRef} title={phrase("Sign-in security")} description={phone ? "Ask for a code from an app on your phone too. Then nobody can sign in with your password alone." : "Protect your password sign-in with a second step: a code from an authenticator app on your phone. API tokens and single sign-on are not affected."} />
      {error && (
        <p className="co-error" role="alert">
          {error}
        </p>
      )}
      <section className="admin-card ad-card" aria-labelledby="tf-title">
        <div className="ad-card-head">
          <KeyRound size={18} aria-hidden="true" />
          <h2 className="ad-card-title" id="tf-title">
            {phrase("Two-step verification")}
          </h2>
          {status && (
            <Badge size="sm" tone={on ? "success" : "neutral"} icon={on ? ShieldCheck : ShieldOff}>
              {on ? "On" : "Off"}
            </Badge>
          )}
          {status?.required_by && (
            <Badge size="sm" tone="warning">
              {phrase("Required by")} {status.required_by}
            </Badge>
          )}
        </div>
        {!status ? (
          <Skeleton height={72} />
        ) : (
          <TwoFactorManage
            status={status}
            email={email}
            onEnroll={(password) => api<TotpEnrollment>("POST", "/auth/2fa/enroll", { password })}
            onConfirm={(code) => api<RecoveryCodesResponse>("POST", "/auth/2fa/confirm", { code })}
            onRegenerate={(password, code) => api<RecoveryCodesResponse>("POST", "/auth/2fa/recovery-codes", { password, code })}
            onDisable={async (password, code) => {
              await api("POST", "/auth/2fa/disable", { password, code });
            }}
            onChanged={() => void load()}
            formatError={formatAccountError}
          />
        )}
      </section>
    </>
  );
}
