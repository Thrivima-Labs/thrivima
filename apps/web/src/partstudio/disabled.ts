/** What a viewer is told by every editing control they cannot use. */
export const VIEW_ONLY = "View only: you can't change this document.";

/**
 * Disabled props that always carry the reason the S0 controls require
 * (plan 2.6: every disabled control explains why). Spread `why(reason)`: no
 * reason means the control is enabled.
 */
export type Why = { disabled?: false; disabledReason?: string } | { disabled: true; disabledReason: string };

export function why(reason: string | null | undefined | false): Why {
  return reason ? { disabled: true, disabledReason: reason } : {};
}
