import { describe, expect, it } from "vitest";
import { groupSecret, isRecoveryCode, qrPath, recoveryCodesText, statusLine, totpCode } from "./twoFactor";

describe("two-step verification helpers", () => {
  it("groups a secret in fours", () => {
    expect(groupSecret("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP")).toBe("JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP");
    expect(groupSecret("ABCDEF")).toBe("ABCD EF");
  });

  it("reads typed codes", () => {
    expect(totpCode("123 456")).toBe("123456");
    expect(totpCode("123-456")).toBe("123456");
    expect(totpCode("12345")).toBeNull();
    expect(totpCode("abcdef")).toBeNull();
    expect(isRecoveryCode("abcde-12345")).toBe(true);
    expect(isRecoveryCode("ABCDE 12345")).toBe(true);
    expect(isRecoveryCode("123456")).toBe(false);
  });

  it("writes the recovery codes file", () => {
    const t = recoveryCodesText("ada@example.com", ["aaaaa-bbbbb", "ccccc-ddddd"], new Date("2026-12-03T10:00:00Z"));
    expect(t).toContain("Thrivima recovery codes");
    expect(t).toContain("Account: ada@example.com");
    expect(t).toContain("Made: 2026-12-03");
    expect(t.trim().split("\n").slice(-2)).toEqual(["aaaaa-bbbbb", "ccccc-ddddd"]);
    const adminText = recoveryCodesText("ops@thrivima.com", ["aaaaa-bbbbb"], new Date("2026-12-15T10:00:00Z"), "Thrivima Admin");
    expect(adminText).toContain("Thrivima Admin recovery codes");
  });

  it("draws a QR matrix as merged runs", () => {
    expect(
      qrPath([
        [true, true, false],
        [false, true, true],
      ]),
    ).toBe("M0 0h2v1h-2zM1 1h2v1h-2z");
    expect(qrPath([[false]])).toBe("");
  });

  it("says where the account stands", () => {
    const base = { enabled: false, enabled_at: null, recovery_codes_left: 0, required_by: null, available: true };
    expect(statusLine(base)).toMatch(/^Off/);
    expect(statusLine({ ...base, required_by: "Acme" })).toMatch(/Acme requires it/);
    expect(statusLine({ ...base, enabled: true, recovery_codes_left: 1 })).toMatch(/1 recovery code left/);
    expect(statusLine({ ...base, available: false })).toMatch(/single sign-on/);
  });
});
