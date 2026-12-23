/**
 * Pages for a document or address that cannot be opened (SH-7). They keep
 * the header, so the account menu and the way home stay where they always
 * are, and they always offer a next step.
 */
import { phrase } from "../i18n";
import { FileQuestion, FilePlus2, FolderOpen, KeyRound, Lock, LogIn, RotateCw, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState, type EmptyStateAction, friendlyError, type IconComponent, toast, usePhone, useSimpleView } from "../ui";
import { AccountMenu, type AccountUser } from "./AccountMenu";
import { AppHeader, Brand } from "./AppHeader";
import { useGuestSession } from "./guest";
import type { AppPrefs } from "./prefs";

export interface ShellPageProps {
  prefs: AppPrefs;
  user?: AccountUser | null;
  onTeam?: () => void;
  onSignOut?: () => void;
  children: ReactNode;
}

/** A page with the app header and centred content. */
export function ShellPage({ prefs, user = null, onTeam, onSignOut, children }: ShellPageProps) {
  const guest = useGuestSession();
  // The simple view's corner is the same on every page: coins, then the three dots with their one menu.
  const simple = useSimpleView() ? { guest, ...(user ? { account: { name: user.name, email: user.email, signOut: onSignOut ?? (() => undefined) } } : null) } : undefined;
  return (
    <div className="sh-page">
      <AppHeader start={<Brand wordmark />} coins={!!user || guest} simple={simple} end={<AccountMenu prefs={prefs} user={user} onTeam={onTeam} onSignOut={onSignOut} />} />
      <main className="sh-page-center">{children}</main>
    </div>
  );
}

export type NotFoundKind = "page" | "document" | "local-document";

export interface NotFoundProps extends Omit<ShellPageProps, "children"> {
  kind: NotFoundKind;
  go: (path: string) => void;
  /** Local mode: start a new document instead. */
  onNewDocument?: () => void;
}

const COPY: Record<NotFoundKind, { icon: IconComponent; title: string; description: string }> = {
  page: { icon: FileQuestion, title: "There's nothing at this address", description: "The link may be old or mistyped. Your documents are one click away." },
  document: {
    icon: KeyRound,
    title: "This document can't be opened",
    description: "It may have been deleted, or it hasn't been shared with you. Ask its owner for access, or go back to your documents.",
  },
  "local-document": {
    icon: FileQuestion,
    title: "This document isn't in this browser",
    description: "Local documents stay in the browser that made them. Open it there, or start a new one here.",
  },
};

/** The same on a phone, where a document is called a design and nobody has "one click". */
const PHONE_COPY: Record<NotFoundKind, { title: string; description: string }> = {
  page: { title: "This page isn't here", description: "The link may be old, or a letter in it may be wrong." },
  document: { title: "You can't open this design", description: "It may be deleted, or not shared with you. Ask the person who made it to share it." },
  "local-document": { title: "This design isn't on this phone", description: "Designs made without an account stay on the phone that made them. Open it there." },
};

/**
 * A design's link opened on a phone with nobody signed in: the server says no more than "no". The sign-in form alone
 * left people guessing what they had done wrong; this says why it comes, and has a way on for who has no account.
 */
export function PrivateDesign({ go, onSignIn, ...page }: Omit<ShellPageProps, "children"> & { go: (path: string) => void; onSignIn: () => void }) {
  return (
    <ShellPage {...page}>
      <EmptyState
        icon={Lock}
        title={phrase("This design is private, or the link is wrong")}
        description={phrase("Sign in if it is yours.")}
        primary={{ label: "Sign in", icon: LogIn, onClick: onSignIn }}
        secondary={{ label: "Go to my designs", icon: FolderOpen, onClick: () => go("") }}
        className="sh-notfound"
      />
    </ShellPage>
  );
}

export function NotFound({ kind, go, onNewDocument, ...page }: NotFoundProps) {
  const phone = usePhone();
  const c = { ...COPY[kind], ...(phone ? PHONE_COPY[kind] : null) };
  const home: EmptyStateAction = { label: phone ? "Go to my designs" : "Go to documents", icon: FolderOpen, onClick: () => go("") };
  const secondary: EmptyStateAction | undefined =
    kind === "document"
      ? { label: phone ? "Ask for access" : "Request access", icon: KeyRound, onClick: () => void requestAccess(page.user ?? null) }
      : kind === "local-document" && onNewDocument
        ? { label: phone ? "Make a new design" : "New document", icon: FilePlus2, onClick: onNewDocument }
        : undefined;
  return (
    <ShellPage {...page}>
      <EmptyState icon={c.icon} title={phrase(c.title)} description={phrase(c.description)} primary={home} secondary={secondary} className="sh-notfound" />
    </ShellPage>
  );
}

/** A document that failed to open for another reason (server down, timeout): say why and offer a retry. */
export function OpenFailed({ error, go, onRetry, ...page }: Omit<ShellPageProps, "children"> & { error: unknown; go: (path: string) => void; onRetry: () => void }) {
  const phone = usePhone();
  return (
    <ShellPage {...page}>
      <EmptyState
        icon={TriangleAlert}
        title={phrase(phone ? "This design didn't open" : "This document didn't open")}
        description={friendlyError(error)}
        primary={{ label: "Try again", icon: RotateCw, onClick: onRetry }}
        secondary={{ label: phone ? "Go to my designs" : "Go to documents", icon: FolderOpen, onClick: () => go("") }}
        className="sh-notfound"
      />
    </ShellPage>
  );
}

/**
 * gc-server has no access-request endpoint and hides who owns a document it
 * will not show (404, never 403), so the request is a message to send: the
 * link and who is asking, copied for the user to paste to the owner.
 */
async function requestAccess(user: AccountUser | null) {
  const link = window.location.href;
  const who = user ? `${user.name}${user.email ? ` (${user.email})` : ""}` : "me";
  const text = `Could you share this Thrivima document with ${who}? ${link}`;
  try {
    await navigator.clipboard.writeText(text);
    toast({ tone: "success", title: "Access request copied", description: "Paste it to the document's owner. It has the link and your email." });
  } catch {
    toast({ tone: "warning", title: "Couldn't copy the request", description: `Send the document's owner this link: ${link}` });
  }
}
