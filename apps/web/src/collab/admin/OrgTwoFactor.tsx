/**
 * Team › Security & SSO: the organisation's two-step verification rule
 * (gc-server `PUT /orgs/{org}/security`). Turning it on asks first and says
 * what happens to people who have not set it up.
 */
import { phrase } from "../../i18n";
import { ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../api/http";
import { Badge, confirmDialog, friendlyError, Toggle, toast } from "../../ui";

/** `GET`/`PUT /orgs/{org}/security` (subset of @graphicad/protocol `OrgSecurity`). */
interface OrgSecurity {
  require_2fa: boolean;
  members: number;
  members_with_2fa: number;
  members_sso_only: number;
}

export function OrgTwoFactor({ orgId, orgName }: { orgId: string; orgName: string }) {
  const [sec, setSec] = useState<OrgSecurity | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () =>
      api<OrgSecurity>("GET", `/orgs/${orgId}/security`)
        .then(setSec)
        .catch((e) => setErr(friendlyError(e))),
    [orgId],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const without = sec ? sec.members - sec.members_with_2fa - sec.members_sso_only : 0;
  const set = async (on: boolean) => {
    if (on) {
      const ok = await confirmDialog({
        title: "Require two-step verification?",
        description:
          without > 0
            ? `${without === 1 ? "1 person" : `${without} people`} in ${orgName} will be asked to set up an authenticator app the next time they sign in with a password. Sessions already open stay open. Single sign-on is not affected.`
            : `Everyone in ${orgName} who signs in with a password will need a code from an authenticator app. Single sign-on is not affected.`,
        confirmLabel: "Require it",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      setSec(await api<OrgSecurity>("PUT", `/orgs/${orgId}/security`, { require_2fa: on }));
      setErr(null);
      toast({ title: on ? "Two-step verification is required" : "Two-step verification is optional", tone: on ? "success" : undefined });
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="admin-card ad-card">
      <div className="ad-card-head">
        <h2 className="ad-card-title">{phrase("Two-step verification")}</h2>
        {sec && (
          <Badge tone={sec.require_2fa ? "success" : "neutral"} icon={ShieldCheck}>
            {sec.require_2fa ? "Required" : "Optional"}
          </Badge>
        )}
      </div>
      <p className="ad-hint">
        {phrase("Ask everyone who signs in with a password for a code from an authenticator app too. People who sign in with single sign-on are not asked: your identity provider handles that. API tokens keep working.")}
      </p>
      {sec && (
        <>
          <Toggle checked={sec.require_2fa} onCheckedChange={(v) => void set(v)} disabled={busy} label="Require two-step verification for password sign-in" />
          <p className="ad-hint">
            {sec.members_with_2fa} of {sec.members} {sec.members === 1 ? "member has" : "members have"} it on
            {sec.members_sso_only > 0 ? `; ${sec.members_sso_only} sign in only with SSO` : ""}.
          </p>
        </>
      )}
      {err && (
        <p className="co-error" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}
