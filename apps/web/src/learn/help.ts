/**
 * Contract C7 (producer S4): open help on a topic, `tool:<kind>`,
 * `guide:<id>` or `lesson:<id>`; "" is the help home.
 *
 * In a document the Help panel opens in the right dock beside the work, so
 * help never drops an open dialog's draft (plan M3 task 9). Elsewhere (the
 * dashboard, Team) Learn opens at the topic. The document page registers
 * itself as the host while it is mounted; callers never need to know which.
 */

/** Shows `topic` somewhere on the current page; registered by the document page. */
export type HelpHost = (topic: string) => void;

let host: HelpHost | null = null;

/** Registers the page's Help panel; returns the function that unregisters it. */
export function setHelpHost(h: HelpHost): () => void {
  host = h;
  return () => {
    if (host === h) host = null;
  };
}

/** Whether help opens beside the work (a document page) rather than on the Learn page. */
export const helpOpensInPanel = () => host != null;

export function openHelp(topic: string): void {
  if (host) host(topic);
  else window.location.hash = helpHash(topic);
}

/** Learn's URL for a topic, `#/learn/tool:fillet`: only a topic that could break the route is escaped. */
export function helpHash(topic: string): string {
  return topic ? `#/learn/${encodeURIComponent(topic).replace(/%3A/gi, ":")}` : "#/learn";
}

/** Learn at `topic` in a new browser tab, for "Open in Learn" from the Help panel. */
export function openLearnInNewTab(topic: string): void {
  window.open(`${window.location.pathname}${window.location.search}${helpHash(topic)}`, "_blank", "noopener");
}

/** A Learn topic split into its kind and id; null for anything else. */
export function parseTopic(topic: string | undefined): { kind: "tool" | "guide" | "lesson"; id: string } | null {
  if (!topic) return null;
  const i = topic.indexOf(":");
  const kind = topic.slice(0, i);
  const id = topic.slice(i + 1);
  return i > 0 && id && (kind === "tool" || kind === "guide" || kind === "lesson") ? { kind, id } : null;
}
