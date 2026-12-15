import type { SyntheticEvent } from "react";

type Handler<E> = ((e: E) => void) | undefined;

/**
 * Buttons that are disabled with a reason stay focusable (aria-disabled) so
 * the reason tooltip works on hover and keyboard focus. They must still do
 * nothing: activation is cancelled, which also stops a submit button from
 * submitting, and handlers from wrappers (a Menu trigger opens on pointerdown
 * and Enter) are skipped. Tab is never cancelled, so focus can move on.
 */
export function guardInactive<E extends SyntheticEvent>(inactive: boolean, handler: Handler<E>, cancel = false): Handler<E> {
  if (!inactive) return handler;
  return (e: E) => {
    if (cancel) e.preventDefault();
  };
}

/**
 * Disabled controls explain themselves (plan sections 2.5 and 2.6): a control
 * given `disabled` (true, or a condition) also takes the `disabledReason` its
 * tooltip shows, or the type check fails. Pass the reason unconditionally,
 * `disabled={!name} disabledReason="Enter a name"`: it shows only while the
 * control is disabled.
 */
export type DisabledProps = { disabled?: false; disabledReason?: string } | { disabled: boolean; disabledReason: string };

/** Passes an item's disabled state on to a component without losing the reason that must come with it. */
export function disabledOf(x: { disabled?: boolean; disabledReason?: string }): DisabledProps {
  return x.disabled ? { disabled: true, disabledReason: x.disabledReason ?? "" } : {};
}

const warned = new Set<string>();

/** Dev builds only: names a control that is disabled without a reason (the types catch TypeScript callers). */
export function warnUnexplained(kind: string, name: string | undefined, disabled: boolean | undefined, reason: string | undefined): void {
  if (!import.meta.env.DEV || !disabled || reason) return;
  const key = `${kind}|${name ?? ""}`;
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`${kind} "${name ?? "unnamed"}" is disabled without a disabledReason. Say why in its tooltip (plan section 2.6).`);
}
