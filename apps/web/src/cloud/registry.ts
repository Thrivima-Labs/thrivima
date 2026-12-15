import type { AuthReferralState, CloudExtensions } from "./types";

export const THRIVIMA_BILLING_URL = "https://thrivima.com/#/account/billing";

const NOOP_REFERRAL: AuthReferralState = {
  validate: () => null,
  settle: async () => null,
};

/**
 * Runtime `@cloud` slot registry.
 *
 * Only `main.tsx` imports `@cloud` directly and calls `registerCloud(cloud)` at
 * boot; every other module reads this tiny singleton so lazy chunks never take
 * a static chunk dependency on `cloud/web/register.ts`.
 */
export const cloud: CloudExtensions = {
  openBilling: () => {
    if (typeof window !== "undefined") window.open(THRIVIMA_BILLING_URL, "_blank", "noopener,noreferrer");
  },
  accountTabs: [],
  orgEnterpriseTabs: [],
  useAuthReferral: () => NOOP_REFERRAL,
};

export function registerCloud(ext: CloudExtensions): void {
  Object.assign(cloud, ext);
}
