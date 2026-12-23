/**
 * The Menu of the phone's simple view (docs/design/mobile-chat.md §7): the same plain rows in the same order at home and
 * in a design, under the ⋯ that never leaves the top right corner. Each row does what the full header's control does;
 * what is not here is in the expert view, which is the last row. A design's own Menu ends with deleting it.
 */
import { Bell, CircleHelp, DraftingCompass, Languages, LogOut, MessageSquareHeart, Pencil, Redo2, Settings, Trash2, UserRound } from "lucide-react";
import { Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Coins } from "../../ai/coins";
import { coinsNow, subscribePlatform } from "../../ai/platform";
import { cloud } from "../../cloud/registry";
import { NotificationsDialog } from "../../collab/Notifications";
import { currentLanguage, phrase, tn } from "../../i18n";
import { Button, runCommand, setPhoneView, Spinner, useCommandEnabled } from "../../ui";
import { ActionSheet, SheetGroup, SheetRow } from "../../ui/components/ActionSheet";
import { endGuest } from "../guest";
import { openDeleted } from "../home/deletedBus";
import { navigateHash } from "../router";
import { signUpOffer, signupCoins } from "../server/auth/signupCoins";
import { HelpSheet } from "./HelpSheet";
import { languageHint, LanguageSheet } from "./LanguageSheet";

export interface MoreRows {
  /** A guest on a server: signing in comes first. */
  guest?: boolean;
  /** Who is signed in, and the way out. */
  account?: { name: string; email?: string; signOut?: () => void } | null;
  /** In a design. Each is absent when this person can't. */
  design?: { rename?: () => void; remove?: () => void; /** Undo took something away that can come back. */ undone?: boolean };
}

export interface MoreSheetProps extends MoreRows {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** It was open already, on the page this one replaces. */
  still?: boolean;
  /** Signed in: notifications nobody has read, and how to count them again after the list was open. */
  unread?: number;
  onRead?: () => void;
}

/** What a guest gets for signing up, in numbers only when the server has said them. */
export const signUpHint = (coins: Coins | null): string => signUpOffer(signupCoins({ coins })) ?? "Keep your designs on every phone and computer";

export function MoreSheet({ open, onOpenChange, guest = false, account, design, still, unread = 0, onRead }: MoreSheetProps) {
  const canRedo = useCommandEnabled("edit.redo") && !!design?.undone;
  const coins = useSyncExternalStore(guest || account ? subscribePlatform : nothing, coinsNow, () => null);
  const [help, setHelp] = useState(false);
  const [languages, setLanguages] = useState(false);
  const [asking, setAsking] = useState(false);
  const [news, setNews] = useState(false);
  const [form, setForm] = useState<{ kind: FormKind; n: number } | null>(null);
  const next = useRef<(() => void) | null>(null);
  /** Closes the sheet, then does it: what it opens takes focus, and Back, from a sheet that is gone. */
  const then = (run: () => void) => () => {
    next.current = run;
    onOpenChange(false);
    setHelp(false);
    setAsking(false);
  };
  const onClosed = () => {
    const run = next.current;
    next.current = null;
    run?.();
  };
  const hasForms = !!(guest || account) && !!cloud.DocumentHeaderExtras;
  const openForm = (kind: FormKind) => then(() => setForm((f) => ({ kind, n: (f?.n ?? 0) + 1 })));
  return (
    <>
      <ActionSheet open={open} onOpenChange={onOpenChange} title="Menu" still={still} onClosed={onClosed}>
        {guest && (
          <SheetGroup>
            <SheetRow icon={UserRound} label="Sign in or sign up free" hint={signUpHint(coins)} onSelect={then(() => endGuest())} />
          </SheetGroup>
        )}
        {account && (
          <SheetGroup>
            <SheetRow icon={UserRound} label={account.name} hint={account.email ?? "Your account"} onSelect={then(() => navigateHash("account"))} />
            <SheetRow icon={Bell} label="Notifications" hint={unread > 0 ? tn("menu.new", unread) : undefined} onSelect={then(() => setNews(true))} />
          </SheetGroup>
        )}
        {design && (design.rename || canRedo) && (
          <SheetGroup label="This design">
            {design.rename && <SheetRow icon={Pencil} label="Change name" onSelect={then(design.rename)} />}
            {canRedo && <SheetRow icon={Redo2} label="Redo" hint="Brings back what Undo took away" onSelect={then(() => void runCommand("edit.redo"))} />}
          </SheetGroup>
        )}
        <SheetGroup>
          <SheetRow icon={CircleHelp} label="Help" onSelect={then(() => setHelp(true))} />
          {hasForms && <SheetRow icon={MessageSquareHeart} label="Tell us what you think" onSelect={openForm("feedback")} />}
          {!design && <SheetRow icon={Trash2} label="Deleted designs" onSelect={then(openDeleted)} />}
          <SheetRow icon={Languages} label="Language" hint={languageHint(currentLanguage())} onSelect={then(() => setLanguages(true))} />
          <SheetRow icon={Settings} label="Settings" onSelect={then(() => void runCommand("app.preferences"))} />
          {account?.signOut && <SheetRow icon={LogOut} label="Sign out" onSelect={then(account.signOut)} />}
        </SheetGroup>
        <SheetGroup>
          <SheetRow icon={DraftingCompass} label="Expert view" hint="For people who know 3D design" onSelect={then(() => setPhoneView("full"))} />
        </SheetGroup>
        {design?.remove && (
          <SheetGroup>
            <SheetRow icon={Trash2} tone="danger" label="Delete this design" onSelect={then(() => setAsking(true))} />
          </SheetGroup>
        )}
      </ActionSheet>
      <HelpSheet open={help} onOpenChange={setHelp} coins={!!coins} guest={guest} onProblem={hasForms ? openForm("bug") : undefined} onClosed={onClosed} />
      <LanguageSheet open={languages} onOpenChange={setLanguages} />
      {design?.remove && (
        <ActionSheet open={asking} onOpenChange={setAsking} title="Delete this design?" note="You can find it later in Deleted designs." onClosed={onClosed}>
          <div className="ui-asheet-choice">
            <Button variant="subtle" onClick={() => setAsking(false)}>{phrase("No, keep it")}</Button>
            <Button variant="danger" onClick={then(design.remove)}>{phrase("Yes, delete it")}</Button>
          </div>
        </ActionSheet>
      )}
      {account && (
        <NotificationsDialog
          open={news}
          onOpenChange={(o) => {
            setNews(o);
            if (!o) onRead?.();
          }}
          go={navigateHash}
        />
      )}
      {form && <FormSlot {...form} account={guest ? undefined : (account ?? undefined)} onCancel={() => setForm(null)} />}
    </>
  );
}

const nothing = () => () => {};

type FormKind = "feedback" | "bug";
const FORM_BUTTON: Record<FormKind, string> = { feedback: ".fb-trigger", bug: "button:not(.fb-trigger)" };

/** The feedback form opens in a blink; a problem report first takes a picture of the page, up to some seconds on a phone. */
const WAIT_MS: Record<FormKind, number> = { feedback: 400, bug: 0 };
/** After this long something is wrong with the line, and the person should hear it. */
const LATE_MS = 12_000;

/**
 * The feedback and problem forms through their `@cloud` slot. The slot is two buttons that own their forms and what was
 * typed in them, so it is kept here out of sight, from the first time one is asked for, and the button is pressed. Until
 * the form shows, a small sheet says that it is coming; closing that sheet drops the form as well.
 */
function FormSlot({ kind, n, account, onCancel }: { kind: FormKind; n: number; account?: { name: string; email?: string }; onCancel: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [wait, setWait] = useState<"no" | "yes" | "late">("no");
  useEffect(() => {
    const button = host.current?.querySelector<HTMLButtonElement>(FORM_BUTTON[kind]);
    if (!button) return;
    const shown = () => !!document.querySelector(".ui-dialog");
    const timers = [setTimeout(() => shown() || setWait("yes"), WAIT_MS[kind]), setTimeout(() => shown() || setWait("late"), LATE_MS)];
    const stop = () => {
      seen.disconnect();
      timers.forEach(clearTimeout);
    };
    const seen = new MutationObserver(() => {
      if (!shown()) return;
      stop();
      setWait("no");
    });
    seen.observe(document.body, { childList: true });
    button.click();
    return stop;
  }, [kind, n]);
  const Extras = cloud.DocumentHeaderExtras;
  return (
    <>
      <div ref={host} hidden>
        <Suspense fallback={null}>{Extras && <Extras guest={!account} account={account} />}</Suspense>
      </div>
      <ActionSheet data-capture-skip open={wait !== "no"} onOpenChange={(o) => !o && onCancel()} title={kind === "bug" ? "Something went wrong" : "Tell us what you think"}>
        <p className="ui-asheet-wait" role="status">
          <Spinner size={20} label="" />
          {phrase(wait === "late" ? "This is slow. Close it and try again." : "Opening the form…")}
        </p>
      </ActionSheet>
    </>
  );
}
