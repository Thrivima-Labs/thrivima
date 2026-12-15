/**
 * A name asked for in a small dialog: a branch made from a context menu, or
 * a command run without the name it needs. The popover NameForm needs a
 * trigger to sit under, and a menu item is gone once it is chosen, so these
 * use a Dialog (plan section 2.5) instead. The text is checked as it is
 * typed; the action runs from the dialog, so a server error stays in it.
 * Requests queue; `AskHost` is mounted once by CollabPanels and TeamPage.
 */
import { phrase } from "../i18n";
import type { LucideIcon } from "lucide-react";
import { type FormEvent, useEffect, useState, useSyncExternalStore } from "react";
import { Button, Dialog, Field, friendlyError, Input, Textarea } from "../ui";

export interface AskOptions {
  title: string;
  description?: string;
  label: string;
  initial?: string;
  hint?: string;
  placeholder?: string;
  /** A second, optional field ("Description"). */
  detail?: { label: string; placeholder?: string };
  submitLabel: string;
  submitIcon?: LucideIcon;
  /** What is wrong with the text, or null when it is fine. Shown once something was typed or a submit was tried. */
  validate?: (value: string) => string | null;
  /** Runs the action; a rejection keeps the dialog open with its message. */
  onSubmit: (value: string, detail: string) => Promise<void>;
}

interface Request extends AskOptions {
  id: number;
  resolve: (done: boolean) => void;
}

let nextRequestId = 1;
let queue: readonly Request[] = [];
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const head = () => queue[0] ?? null;
const setQueue = (q: readonly Request[]) => {
  queue = q;
  for (const l of [...listeners]) l();
};
let hosts = 0;

/** Asks for a name and runs `onSubmit` with it; resolves true once it succeeded, false on Cancel or Esc. */
export function ask(options: AskOptions): Promise<boolean> {
  // Without a mounted host nothing would show; say no rather than wait for ever.
  if (!hosts) return Promise.resolve(false);
  return new Promise((resolve) => setQueue([...queue, { ...options, id: nextRequestId++, resolve }]));
}

export function AskHost() {
  const current = useSyncExternalStore(subscribe, head, head);
  useEffect(() => {
    hosts++;
    return () => {
      hosts--;
    };
  }, []);
  if (!current) return null;
  return <AskDialog key={current.id} request={current} />;
}

function AskDialog({ request: r }: { request: Request }) {
  const [value, setValue] = useState(r.initial ?? "");
  const [detail, setDetail] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const problem = r.validate?.(value) ?? (value.trim() ? null : `Enter a ${r.label.toLowerCase()}`);
  const settle = (done: boolean) => {
    r.resolve(done);
    setQueue(queue.filter((q) => q !== r));
  };
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setTouched(true);
    if (problem || busy) return;
    setBusy(true);
    setError(null);
    try {
      await r.onSubmit(value.trim(), detail.trim());
      settle(true);
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  };
  const shown = error ?? (touched || value !== (r.initial ?? "") ? problem : null);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && settle(false)}
      title={r.title}
      description={r.description}
      size={400}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button variant="secondary" onClick={() => settle(false)} disabled={busy} disabledReason="Wait for it to finish">
            {phrase("Cancel")}
          </Button>
          <Button type="submit" variant="primary" icon={r.submitIcon} loading={busy} disabled={!!problem && touched} disabledReason={problem ?? ""}>
            {r.submitLabel}
          </Button>
        </>
      }
    >
      <div className="co-form">
        <Field label={r.label} hint={shown ? undefined : r.hint} error={shown}>
          <Input
            autoFocus
            value={value}
            placeholder={r.placeholder}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
            onFocus={(e) => e.currentTarget.select()}
          />
        </Field>
        {r.detail && (
          <Field label={r.detail.label} aside="Optional">
            <Textarea value={detail} rows={2} placeholder={r.detail.placeholder} onChange={(e) => setDetail(e.target.value)} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}
