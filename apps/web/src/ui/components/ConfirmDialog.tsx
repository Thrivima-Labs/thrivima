import { phrase } from "../../i18n";
import { CircleAlert } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { friendlyError } from "../format";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import "./ConfirmDialog.css";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  /** An explicit verb: "Delete branch", not "OK" (plan section 2.5). */
  confirmLabel: string;
  cancelLabel?: string;
  /** Red confirm button, and Cancel gets the initial focus. */
  destructive?: boolean;
  /** May return a promise: the button shows a spinner, and a rejection keeps the dialog open with friendlyError's message. */
  onConfirm: () => void | Promise<void>;
  /**
   * A third answer, at the start of the footer: "Discard" beside "Keep
   * editing" and "Finish" (S3's "Exit sketch?"). Cancel stays the safe one.
   */
  tertiaryLabel?: string;
  /** Like onConfirm: may return a promise; a rejection keeps the dialog open with the error. */
  onTertiary?: () => void | Promise<void>;
  /** Draws the third answer as a quiet destructive button (danger text, no fill). */
  tertiaryDestructive?: boolean;
}

/**
 * Asks before an action that cannot be undone (delete branch, revoke link,
 * close review). For anything invertible, act at once and offer an Undo
 * toast instead (plan section 2.6).
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  destructive = false,
  onConfirm,
  tertiaryLabel,
  onTertiary,
  tertiaryDestructive = false,
}: ConfirmDialogProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof title === "string") title = phrase(title);
  if (typeof description === "string") description = phrase(description);
  confirmLabel = phrase(confirmLabel);
  cancelLabel = phrase(cancelLabel);
  tertiaryLabel = phrase(tertiaryLabel);
  const [busy, setBusy] = useState<"confirm" | "tertiary" | null>(null);
  const pending = busy !== null;
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  // While the action runs, Esc, the scrim and Cancel cannot close the dialog.
  const change = (next: boolean) => {
    if (!next && pending) return;
    onOpenChange(next);
  };
  const answer = async (which: "confirm" | "tertiary") => {
    if (pending) return;
    const act = which === "confirm" ? onConfirm : onTertiary;
    setError(null);
    try {
      const result: unknown = act?.();
      if (result && typeof (result as PromiseLike<void>).then === "function") {
        setBusy(which);
        await result;
      }
      onOpenChange(false);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };
  const confirm = () => answer("confirm");

  return (
    <Dialog
      open={open}
      onOpenChange={change}
      title={title}
      description={description}
      size={400}
      hideClose
      // The safe choice has focus for destructive actions, so Enter never deletes by accident.
      initialFocus={destructive ? cancelRef : confirmRef}
      onSubmit={() => void confirm()}
      footer={
        <>
          {tertiaryLabel && (
            <Button
              className="ui-confirm-tertiary"
              variant={tertiaryDestructive ? "danger-subtle" : "ghost"}
              onClick={() => void answer("tertiary")}
              loading={busy === "tertiary"}
              disabled={busy === "confirm"}
              disabledReason="Wait for the action to finish"
            >
              {tertiaryLabel}
            </Button>
          )}
          <Button ref={cancelRef} variant="secondary" onClick={() => change(false)} disabled={pending} disabledReason="Wait for the action to finish">
            {cancelLabel}
          </Button>
          <Button ref={confirmRef} type="submit" variant={destructive ? "danger" : "primary"} loading={busy === "confirm"} disabled={busy === "tertiary"} disabledReason="Wait for the action to finish">
            {confirmLabel}
          </Button>
        </>
      }
    >
      {error && (
        <p className="ui-confirm-error" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------- confirmDialog()

export interface ConfirmOptions {
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  /** A third answer at the start of the footer; `confirmChoice` reports it as "tertiary". */
  tertiaryLabel?: string;
  tertiaryDestructive?: boolean;
}

/** What `confirmChoice` resolves to: Cancel, Esc and the scrim are "cancel". */
export type ConfirmChoice = "confirm" | "tertiary" | "cancel";

interface ConfirmRequest extends ConfirmOptions {
  resolve: (choice: ConfirmChoice) => void;
}

let queue: readonly ConfirmRequest[] = [];
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const head = () => queue[0] ?? null;
const setQueue = (q: readonly ConfirmRequest[]) => {
  queue = q;
  for (const l of [...listeners]) l();
};

/**
 * `if (await confirmDialog({ title: "Delete branch?", confirmLabel: "Delete branch", destructive: true })) …`
 * The replacement for window.confirm: resolves true on confirm, false on
 * Cancel, Esc or the scrim. Requests queue; one shows at a time.
 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return confirmChoice(options).then((c) => c === "confirm");
}

/**
 * Three answers: `const c = await confirmChoice({ title: "Exit sketch?",
 * confirmLabel: "Finish", cancelLabel: "Keep editing", tertiaryLabel:
 * "Discard", tertiaryDestructive: true })` resolves "confirm", "tertiary" or
 * "cancel" (Cancel, Esc or the scrim).
 */
export function confirmChoice(options: ConfirmOptions): Promise<ConfirmChoice> {
  return new Promise((resolve) => setQueue([...queue, { ...options, resolve }]));
}

/** Mounted once by UiProvider. */
export function ConfirmDialogHost() {
  const current = useSyncExternalStore(subscribe, head, head);
  // The last request stays rendered while its dialog animates closed.
  const [shown, setShown] = useState<ConfirmRequest | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (current && current !== shown) {
      setShown(current);
      setOpen(true);
    }
  }, [current, shown]);

  const settle = (choice: ConfirmChoice) => {
    if (!shown || !open) return;
    shown.resolve(choice);
    setOpen(false);
    setQueue(queue.filter((r) => r !== shown));
  };

  if (!shown) return null;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) settle("cancel");
      }}
      title={shown.title}
      description={shown.description}
      confirmLabel={shown.confirmLabel}
      cancelLabel={shown.cancelLabel}
      destructive={shown.destructive}
      onConfirm={() => settle("confirm")}
      tertiaryLabel={shown.tertiaryLabel}
      tertiaryDestructive={shown.tertiaryDestructive}
      onTertiary={() => settle("tertiary")}
    />
  );
}
