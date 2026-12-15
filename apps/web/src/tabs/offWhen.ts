/**
 * Props for a control that is off while `reason` is set. The kit takes
 * `disabled` only together with the `disabledReason` its tooltip shows (plan
 * sections 2.5 and 2.6); the data tabs keep one nullable reason per control.
 */
export function offWhen(reason: string | null | undefined): { disabled: true; disabledReason: string } | { disabled?: false } {
  return reason ? { disabled: true, disabledReason: reason } : {};
}
