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
  /** Who did it, before `text`, when the account's own name is not to be shown (default: the actor's name). */
  who?: string;
  /** What it is about, as the list's heading, for a notification about no document of the reader's. */
  group?: string;
}

/** Whether more coins can be bought now: `later` when paying is not open yet, `none` where nothing is sold. */
export type CoinSales = "open" | "later" | "none";

/** How a free account stands with the number of designs it may make. */
export interface DesignRoom {
  full: boolean;
  /** Deleted ones count, ready-made ones that `examples` allows do not. */
  created: number;
  limit: number;
  /** Ready-made designs it can still open without one counting; null when the server has not said. */
  examples: number | null;
  /** Whether a plan can be bought now. */
  plans: boolean;
}

/** `unknown`: no school or company with this email's domain has single sign-on set up here. `unavailable`: its sign-in page did not answer. */
export type SsoRefusal = "unknown" | "unavailable";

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
  /** A separate app on its own paths (its own chrome and router), or null when `pathname` is not one. */
  standaloneApp?: (pathname: string) => ComponentType | null;
  CheckoutReturn?: ComponentType<{ go: (p: string) => void }>;
  PlanRequiredModal?: ComponentType<{ go: (p: string) => void }>;
  openBilling?: (go: (p: string) => void) => void;
  /** Asked by the coins page of someone signed in: it offers to buy only what can be bought. */
  coinSales?: () => Promise<CoinSales>;
  /** Asked by the simple view's home of someone signed in, to say it before a tap; null where nothing limits them. */
  designRoom?: () => Promise<DesignRoom | null>;
  DashboardBanners?: ComponentType<{ go: (p: string) => void; account: { name: string; email?: string } }>;
  DocumentHeaderExtras?: ComponentType<DocumentHeaderExtrasProps>;
  GuestTopBarExtras?: ComponentType;
  /** Links after Documents, Learn and Team in the signed-in pages' header. */
  ShellNavExtras?: ComponentType;
  accountTabs?: AccountCloudTab[];
  AuthNavExtras?: ComponentType;
  AuthFooter?: ComponentType;
  AuthTourVideo?: ComponentType<{ variant: "card" | "line" }>;
  AuthPricingLine?: ComponentType<{ variant?: "hero" | "card" }>;
  useAuthReferral?: () => AuthReferralState;
  SsoLoginButton?: ComponentType<{ onStart: () => void; emphasized?: boolean }>;
  /** Leaves for the sign-in page of the email's school or company (null), or says why there is none to go to. */
  startSso?: (email: string, signal?: AbortSignal) => Promise<SsoRefusal | null>;
  orgEnterpriseTabs?: OrgCloudTab[];
  notifyCloudMeta?: (n: Notification) => CloudNotificationMeta | null;
  supportEmail?: string;
}
