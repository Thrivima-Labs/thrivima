/** Team › Webhooks: types and the words the page uses (gc-server api/webhooks.rs). */
import type { BadgeTone } from "../../ui";

// ---------------------------------------------------------------- types (subset of @graphicad/protocol)

export type WebhookEvent = "document.version_created" | "release.state_changed" | "comment.created" | "review.state_changed";
export type DeliveryStatus = "pending" | "succeeded" | "failed";

export interface Webhook {
  id: string;
  url: string;
  description: string;
  events: WebhookEvent[];
  active: boolean;
  created_at: number;
  previous_secret_expires_at: number | null;
  last_delivery: { status: DeliveryStatus; response_status: number | null; attempts?: number; created_at: number } | null;
}

export interface WebhookWithSecret {
  webhook: Webhook;
  secret: string;
}

export interface WebhookDelivery {
  id: string;
  event_id: string;
  event: WebhookEvent | "ping";
  status: DeliveryStatus;
  attempts: number;
  next_attempt_at: number | null;
  last_attempt_at: number | null;
  response_status: number | null;
  response_body: string | null;
  error: string | null;
  duration_ms: number | null;
  created_at: number;
  payload?: unknown;
}

export const EVENTS: readonly { id: WebhookEvent; label: string; description: string }[] = [
  { id: "document.version_created", label: "Version saved", description: "Someone saves a version of a document." },
  { id: "release.state_changed", label: "Release changed", description: "A release is created, approved, rejected, released or made obsolete." },
  { id: "review.state_changed", label: "Review changed", description: "A design review is opened, merged, closed or reopened." },
  { id: "comment.created", label: "Comment posted", description: "Someone comments on a document or replies." },
];

export const eventLabel = (e: string): string => (e === "ping" ? "Test event" : (EVENTS.find((x) => x.id === e)?.label ?? e));

/** What the address is missing before the server is asked; null when it looks right. */
export function urlProblem(raw: string): string | null {
  const s = raw.trim();
  if (!s) return "Enter the address that receives the events.";
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return "Enter a full address, starting with https://";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "The address must start with https:// (or http://)";
  if (u.username || u.password) return "Leave the user name and password out of the address; put a token in its path or query instead.";
  return null;
}

/** A delivery's state in words, with the badge tone. */
export function deliveryState(d: Pick<WebhookDelivery, "status" | "attempts" | "response_status" | "error">): { label: string; tone: BadgeTone; detail: string } {
  const answer = d.response_status != null ? `HTTP ${d.response_status}` : (d.error ?? "");
  if (d.status === "succeeded") return { label: "Delivered", tone: "success", detail: answer };
  if (d.status === "failed") return { label: "Failed", tone: "danger", detail: answer || "No answer" };
  if (d.attempts === 0) return { label: "Sending", tone: "neutral", detail: "" };
  return { label: "Retrying", tone: "warning", detail: answer || "No answer" };
}
