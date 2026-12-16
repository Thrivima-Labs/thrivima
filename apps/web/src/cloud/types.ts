import type { ComponentType, ReactNode, Ref } from "react";
import type { Notification } from "../collab/notify";
import type { IconComponent } from "../ui";

/** Live or chat AI usage event reported by the browser to a cloud backend, if enabled. */
export interface AiUsageSample {
  session: string;
  feature: "talk" | "tutor" | "assistant";
  keySource: "server" | "own";
  model: string;
  /** Raw Gemini Live `usageMetadata` (Talk / Tutor). */
  live?: unknown;
  /** Typed-Assistant token counts for one LLM step. */
  chat?: { prompt: number; cached: number; completion: number };
  /** True when the session or run finished and final totals should be flushed. */
  end?: boolean;
}

export interface DocumentHeaderExtrasProps {
  docId?: string;
  docName?: string;
  branch?: string;
  tab?: string;
  canShare?: boolean;
  guest?: boolean;
  account?: { name: string; email?: string };
  copyDoc?: () => string;
}

export interface AccountCloudTab {
  /** URL section segment under `#/account/<id>`. */
  id: string;
  /** Hash route without leading `#/`, e.g. `"account/billing"`. */
  route: string;
  label: string;
  icon: IconComponent;
  /** Place before built-in Sign-in security (`"top"`) or after Personal access tokens (`"bottom"`). */
  placement?: "top" | "bottom";
  /** Optional async visibility check (e.g. Partner tab only shown to linked partners). */
  checkVisible?: (userId: string) => Promise<boolean>;
  Component: ComponentType<{ headRef: Ref<HTMLHeadingElement>; sub?: string }>;
}

export interface OrgCloudTab {
  /**
   * Either a standalone `#/team/<id>` section (e.g. `"provisioning"`), or `"security"`
   * to append enterprise identity cards (OIDC SSO, SAML 2.0) to the built-in Security page.
   */
  id: string;
  label: string;
  description?: string;
  icon: IconComponent;
  admin: boolean;
  /** Where to insert a standalone section relative to built-in sections (default: before `"webhooks"`). */
  insertBefore?: "webhooks" | "audit";
  Component: ComponentType<{ orgId: string; headRef: Ref<HTMLHeadingElement> }>;
}

export interface AuthReferralState {
  /** Renders the optional referral field in register mode (absent in open-core builds). */
  renderField?: (error?: string) => ReactNode;
  /** Synchronous format validation on submit; returns an error message or null. */
  validate: () => string | null;
  /** Asynchronous server check before creating the account; returns an error message or null. */
  settle: () => Promise<string | null>;
}

export interface CloudNotificationMeta {
  icon: IconComponent;
  text: string;
  detail?: string | null;
  path: string;
}

/**
 * Optional commercial/SaaS and enterprise SSO/SCIM extensions plugged in via the
 * `@cloud` Vite/TypeScript alias. Open-core builds bind `@cloud` to `noop.ts`.
 */
export interface CloudExtensions {
  onBoot?: () => void;
  onAuthed?: () => void;
  reportAiUsage?: (entry: AiUsageSample) => void;
  isAdminPath?: (pathname: string) => boolean;
  AdminApp?: ComponentType;
  isServerOnlyPath?: (pathname: string) => boolean;
  isBillingReturnPath?: (pathname: string) => boolean;
  sitePageFor?: (pathname: string) => string | null;
  SiteApp?: ComponentType<{ initial: string }>;
  CheckoutReturn?: ComponentType<{ go: (p: string) => void }>;
  PlanRequiredModal?: ComponentType<{ go: (p: string) => void }>;
  openBilling?: (go: (p: string) => void) => void;
  DashboardBanners?: ComponentType<{ go: (p: string) => void; account: { name: string; email?: string } }>;
  DocumentHeaderExtras?: ComponentType<DocumentHeaderExtrasProps>;
  GuestTopBarExtras?: ComponentType;
  accountTabs?: AccountCloudTab[];
  AuthNavExtras?: ComponentType;
  AuthFooter?: ComponentType;
  AuthTourVideo?: ComponentType<{ variant: "card" | "line" }>;
  AuthPricingLine?: ComponentType<{ variant?: "hero" | "card" }>;
  useAuthReferral?: () => AuthReferralState;
  SsoLoginButton?: ComponentType<{ email: string; emphasized?: boolean }>;
  orgEnterpriseTabs?: OrgCloudTab[];
  notifyCloudMeta?: (n: Notification) => CloudNotificationMeta | null;
  supportEmail?: string;
}
