import { lazy } from "react";
import type { AuthReferralState, CloudExtensions } from "./types";

export const THRIVIMA_BILLING_URL = "https://thrivima.com/#/account/billing";

const PlanRequiredFallback = lazy(() => import("./PlanRequiredFallback").then((m) => ({ default: m.PlanRequiredFallback })));

const NOOP_REFERRAL: AuthReferralState = {
  validate: () => null,
  settle: async () => null,
};

/**
 * Default open-core `@cloud` binding: every commercial/enterprise slot is off,
 * and billing actions open Thrivima Cloud's billing page in a new tab (for Desktop
 * or web clients signed into https://thrivima.com).
 */
export const cloud: CloudExtensions = {
  PlanRequiredModal: PlanRequiredFallback,
  openBilling: () => {
    if (typeof window !== "undefined") window.open(THRIVIMA_BILLING_URL, "_blank", "noopener,noreferrer");
  },
  accountTabs: [],
  orgEnterpriseTabs: [],
  useAuthReferral: () => NOOP_REFERRAL,
};
