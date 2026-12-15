/**
 * A small form in a popover (plan section 2.5, CO-14): a name, and an
 * optional description, for new branches, versions, teams and tokens. Esc or
 * an outside click closes it; errors stay in the form, in plain language.
 */
import { phrase } from "../i18n";
import type { LucideIcon } from "lucide-react";
import { type FormEvent, type ReactElement, useState } from "react";
import { Button, Field, friendlyError, Input, Popover } from "../ui";

/** A popover with a name field (and an optional description), for new branches and versions. */
export function NameForm({ trigger, title, fieldLabel, hint, initial = "", withDescription, submitLabel, submitIcon, validate, onSubmit, align = "end" }: {
  trigger: ReactElement;
  /** Popover alignment to its trigger: "end" for header icons on the right, "start" for buttons on the left. */
  align?: "start" | "end";
  title: string;
  fieldLabel: string;
  hint?: string;
  initial?: string;
  withDescription?: boolean;
  submitLabel: string;
  submitIcon?: LucideIcon;
  /** What is wrong with the name as typed, or null; checked before anything is sent. */
  validate?: (name: string) => string | null;
  onSubmit: (name: string, description: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(initial);
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const change = (o: boolean) => {
    if (o) {
      setName(initial);
      setDescription("");
      setError(null);
    }
    setOpen(o);
  };
  const problem = validate && name !== initial ? validate(name) : null;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    const invalid = validate?.(name) ?? null;
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(name.trim(), description.trim());
      setOpen(false);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover trigger={trigger} open={open} onOpenChange={change} label={title} side="bottom" align={align} className="co-popover">
      <form className="co-form" onSubmit={(e) => void submit(e)}>
        <p className="co-form-title">{title}</p>
        <Field label={fieldLabel} hint={error || problem ? undefined : hint} error={error ?? problem}>
          <Input
            autoFocus
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            onFocus={(e) => e.currentTarget.select()}
          />
        </Field>
        {withDescription && (
          <Field label="Description" aside="Optional">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={phrase("What this version is for")} />
          </Field>
        )}
        <div className="co-form-actions">
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
            {phrase("Cancel")}
          </Button>
          <Button type="submit" variant="primary" size="sm" icon={submitIcon} loading={busy} disabled={!name.trim() || !!problem} disabledReason={problem ?? `Enter a ${fieldLabel.toLowerCase()}`}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Popover>
  );
}
