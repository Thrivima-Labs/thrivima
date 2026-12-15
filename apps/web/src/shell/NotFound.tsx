/**
 * Pages for a document or address that cannot be opened (SH-7). They keep
 * the header, so the account menu and the way home stay where they always
 * are, and they always offer a next step.
 */
import { phrase } from "../i18n";
import { FileQuestion, FilePlus2, FolderOpen, KeyRound, RotateCw, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState, type EmptyStateAction, friendlyError, type IconComponent, toast } from "../ui";
import { AccountMenu, type AccountUser } from "./AccountMenu";
import { AppHeader, Brand } from "./AppHeader";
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
  return (
    <div className="sh-page">
      <AppHeader start={<Brand wordmark />} end={<AccountMenu prefs={prefs} user={user} onTeam={onTeam} onSignOut={onSignOut} />} />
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

export function NotFound({ kind, go, onNewDocument, ...page }: NotFoundProps) {
  const c = COPY[kind];
  const home: EmptyStateAction = { label: "Go to documents", icon: FolderOpen, onClick: () => go("") };
  const secondary: EmptyStateAction | undefined =
    kind === "document"
      ? { label: "Request access", icon: KeyRound, onClick: () => void requestAccess(page.user ?? null) }
      : kind === "local-document" && onNewDocument
        ? { label: "New document", icon: FilePlus2, onClick: onNewDocument }
        : undefined;
  return (
    <ShellPage {...page}>
      <EmptyState icon={c.icon} title={c.title} description={c.description} primary={home} secondary={secondary} className="sh-notfound" />
    </ShellPage>
  );
}

/** A document that failed to open for another reason (server down, timeout): say why and offer a retry. */
export function OpenFailed({ error, go, onRetry, ...page }: Omit<ShellPageProps, "children"> & { error: unknown; go: (path: string) => void; onRetry: () => void }) {
  return (
    <ShellPage {...page}>
      <EmptyState
        icon={TriangleAlert}
        title={phrase("This document didn't open")}
        description={friendlyError(error)}
        primary={{ label: "Try again", icon: RotateCw, onClick: onRetry }}
        secondary={{ label: "Go to documents", icon: FolderOpen, onClick: () => go("") }}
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
