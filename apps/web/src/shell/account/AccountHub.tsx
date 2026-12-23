/**
 * Account on a phone: every setting on a row of its own, in the words of someone who wants to change it. The desktop's
 * list of sections stood on a phone as three lines of tabs over the page (and opened on tokens for programs).
 */
import { phrase } from "../../i18n";
import { Bell, ChevronRight, KeyRound, LogOut, Settings as SettingsIcon, ShieldCheck, Users } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Me } from "../../api/types";
import type { AccountCloudTab } from "../../cloud/types";
import { NotificationsDialog, useUnreadCount } from "../../collab/Notifications";
import { Avatar, Icon, type IconComponent, runCommand } from "../../ui";
import { TOKENS_ROUTE } from "./tokens";
import { SECURITY_ROUTE } from "./twoFactor";

/** What a section is for, under its name; a tab this file does not know shows its name alone. */
const HINT: Record<string, string> = {
  billing: "What you have, and how to get more",
  support: "Problems you told Thrivima about",
  partner: "Your link and what you earned",
};

function Row({ icon, label, hint, badge, href, onClick }: { icon: IconComponent; label: string; hint?: string; badge?: number; href?: string; onClick?: () => void }) {
  const inner: ReactNode = (
    <>
      <Icon icon={icon} size={20} className="ac-row-icon" />
      <span className="ac-row-text">
        <span className="ac-row-label">{phrase(label)}</span>
        {hint && <span className="ac-row-hint">{phrase(hint)}</span>}
      </span>
      {badge ? <span className="ac-row-badge num">{badge}</span> : null}
      {href && <ChevronRight size={20} aria-hidden="true" className="ac-row-go" />}
    </>
  );
  return (
    <li>
      {href ? (
        <a className="ac-row" href={href}>
          {inner}
        </a>
      ) : (
        <button type="button" className="ac-row" onClick={onClick}>
          {inner}
        </button>
      )}
    </li>
  );
}

export function AccountHub({ me, go, onSignOut, top, bottom }: { me: Me; go: (p: string) => void; onSignOut: () => void; top: AccountCloudTab[]; bottom: AccountCloudTab[] }) {
  const [notes, setNotes] = useState(false);
  const { count, poll } = useUnreadCount();
  const tab = (t: AccountCloudTab) => <Row key={t.id} icon={t.icon} label={t.label} hint={HINT[t.id]} href={`#/${t.route}`} />;
  return (
    <main className="ac-hub" tabIndex={-1} data-sh-main="" aria-labelledby="ac-hub-name">
      <div className="ac-hub-who">
        <Avatar name={me.user.name} size={32} />
        <div>
          <h1 id="ac-hub-name">{me.user.name}</h1>
          <p>{me.user.email}</p>
        </div>
      </div>
      <ul className="ac-rows">
        {top.map(tab)}
        <Row icon={Bell} label="Notifications" hint="Comments and designs people shared" badge={count} onClick={() => setNotes(true)} />
        <Row icon={ShieldCheck} label="Sign-in security" hint="Ask for a code too when you sign in" href={`#/${SECURITY_ROUTE}`} />
        <Row icon={SettingsIcon} label="Settings" hint="Language, colours and sizes" onClick={() => void runCommand("app.preferences")} />
        {bottom.map(tab)}
      </ul>
      <ul className="ac-rows">
        <Row icon={Users} label="Team" hint="People you make designs with" href="#/team" />
        <Row icon={KeyRound} label="Personal access tokens" hint="For programs that use your account" href={`#/${TOKENS_ROUTE}`} />
      </ul>
      <ul className="ac-rows">
        <Row icon={LogOut} label="Sign out" onClick={onSignOut} />
      </ul>
      <NotificationsDialog
        open={notes}
        onOpenChange={(o) => {
          setNotes(o);
          if (!o) void poll();
        }}
        go={go}
      />
    </main>
  );
}
