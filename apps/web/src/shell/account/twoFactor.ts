/**
 * Two-step verification helpers shared by Account › Sign-in security and the
 * sign-in page's second step (gc-server api/two_factor.rs): how a secret and
 * recovery codes are shown, what a typed code is, and the QR code's path.
 */
import type { Me } from "../../api/types";
import { phrase, phraseWith, sentences, tn } from "../../i18n";

// ---------------------------------------------------------------- types (subset of @graphicad/protocol)

export interface TwoFactorStatus {
  enabled: boolean;
  enabled_at: number | null;
  recovery_codes_left: number;
  required_by: string | null;
  available: boolean;
}

export interface TotpEnrollment {
  secret: string;
  otpauth_uri: string;
  issuer: string;
  account: string;
  digits: number;
  period: number;
}

export interface RecoveryCodesResponse {
  recovery_codes: string[];
}

/** `POST /auth/login` when the password was right and a second step follows. */
export interface MfaRequiredResponse {
  mfa_required: true;
  step: "totp" | "enroll";
  pending_token: string;
  expires_at: number;
  required_by?: string;
}

export type AuthResponse = Me & { token: string; recovery_codes?: string[]; recovery_codes_left?: number };
export type LoginResponse = AuthResponse | MfaRequiredResponse;
export const isMfaRequired = (r: LoginResponse): r is MfaRequiredResponse => (r as MfaRequiredResponse).mfa_required === true;

export const SECURITY_ROUTE = "account/security";

/** The base32 secret in groups of four, as people type it into an app. */
export const groupSecret = (s: string): string => s.replace(/\s+/g, "").replace(/(.{4})(?=.)/g, "$1 ");

/** A 6-digit authenticator code, with the spaces or dash people type removed; null if it is not one. */
export function totpCode(input: string): string | null {
  const s = input.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(s) ? s : null;
}

/** Could this be a recovery code (`xxxxx-xxxxx`, case, spaces and dashes ignored)? */
export function isRecoveryCode(input: string): boolean {
  const s = input.replace(/[\s-]/g, "").toLowerCase();
  return /^[0-9a-z]{10}$/.test(s);
}

/** The text file people save their recovery codes in. */
export function recoveryCodesText(account: string, codes: readonly string[], when: Date, issuer = "Thrivima"): string {
  return [
    `${issuer} recovery codes`,
    `Account: ${account}`,
    `Made: ${when.toISOString().slice(0, 10)}`,
    "",
    "Each code signs you in once if you can't use your authenticator app.",
    "Keep them somewhere safe. Making new codes replaces these.",
    "",
    ...codes,
    "",
  ].join("\n");
}

/**
 * A QR matrix as one SVG path of unit squares (row runs merged), in a
 * viewBox of the matrix's size: one element instead of hundreds keeps it
 * crisp at any scale and cheap to draw.
 */
export function qrPath(matrix: readonly (readonly boolean[])[]): string {
  const parts: string[] = [];
  matrix.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < row.length && row[x]) x++;
      parts.push(`M${start} ${y}h${x - start}v1h${start - x}z`);
    }
  });
  return parts.join("");
}

/** The one-line state for the settings card. */
export function statusLine(s: TwoFactorStatus): string {
  if (!s.available) return phrase("You sign in with single sign-on, so your identity provider asks for any second step.");
  if (!s.enabled) return s.required_by ? phraseWith("{org} requires it: you'll set it up the next time you sign in with your password.", { org: s.required_by }) : phrase("Off. Signing in needs only your password.");
  const left = s.recovery_codes_left;
  const codes = left === 0 ? phrase("No recovery codes left: make new ones.") : tn("account.codesLeft", left);
  return sentences(phrase("On. Signing in with your password also asks for a code from your authenticator app."), codes);
}
