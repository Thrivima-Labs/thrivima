/** Pieces the Team settings pages share: the page heading and a person's name with their email. */
import { phrase } from "../../i18n";
import { forwardRef, type ReactNode } from "react";
import { Avatar, Badge } from "../../ui";
import { presenceColor } from "../format";

/**
 * A settings page's heading, description and actions. The heading takes
 * focus when the page is opened from the section list, so a screen reader
 * announces where the user went (tabIndex -1: focusable, not a Tab stop).
 */
export const PageHead = forwardRef<HTMLHeadingElement, { title: ReactNode; description?: ReactNode; actions?: ReactNode; before?: ReactNode }>(function PageHead({ title, description, actions, before }, ref) {
  return (
    <header className="ad-head">
      {before}
      <div className="ad-head-row">
        <div className="ad-head-text">
          <h1 className="ad-title" tabIndex={-1} ref={ref}>
            {title}
          </h1>
          {description && <p className="ad-sub">{typeof description === "string" ? phrase(description) : description}</p>}
        </div>
        {actions && <div className="ad-head-actions">{actions}</div>}
      </div>
    </header>
  );
});

/** Avatar, name (with "You") and, under it, the email. */
export function PersonCell({ id, name, email, you }: { id: string; name: string; email?: string; you?: boolean }) {
  return (
    <span className="ad-person">
      <Avatar name={name} size={28} color={presenceColor(id)} />
      <span className="ad-person-text">
        <span className="ad-person-line">
          <span className="ad-person-name">{name}</span>
          {you && <Badge size="sm">{phrase("You")}</Badge>}
        </span>
        {email && <span className="ad-person-email">{email}</span>}
      </span>
    </span>
  );
}

/** The address people sign up at; an invitation applies when they register with the invited email. */
export const signUpLink = (): string => `${location.origin}${location.pathname}#/`;

/** A menu item's disabled state with its reason (the kit wants both together); enabled when `reason` is null. */
export const unless = (reason: string | null | undefined): { disabled: boolean; disabledReason: string } => ({ disabled: !!reason, disabledReason: reason ?? "" });
