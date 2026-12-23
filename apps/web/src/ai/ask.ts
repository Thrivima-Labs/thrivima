import type { ViewContext } from "@graphicad/ai-core";
import type { Mention } from "./agent/mentions";

/** Open the Assistant on a selected face, edge or body from a context menu. */
export interface AssistantAsk {
  /** Text placed in the composer, so the user can finish the request. */
  prompt: string;
  /**
   * Attach a picture of the active view (the viewer's own renderer, one frame
   * read back), optionally with the selection outlined, and optionally open
   * the region annotator before attaching. Only ever set by an explicit
   * action: a button, a command, a menu item. Never automatic.
   */
  capture?: { outline?: boolean; annotate?: boolean };
  /** The model context to send with the message (built when asked, so it is current). */
  context?: () => ViewContext | null;
  /** What the context chip says: "Model context", "Model context + rebuild profile". */
  contextLabel?: string;
  /** Send as soon as the picture is attached (the right-click presets). */
  send?: boolean;
  /** Items the prompt names with @ (mentions.ts): "Ask assistant" on a row puts its @name in the message. */
  mentions?: Mention[];
  /**
   * Only the Assistant of this document (and tab) takes it: a prompt queued for a document being created must not
   * land in whichever Assistant mounts next if creating it failed or the user went elsewhere.
   */
  target?: { docId: string; tabId?: string };
  /** While this says so the ask is not too old: the person looks at a card that says it is being made (shell/phone/making.ts). */
  waits?: () => boolean;
}

/** Where an Assistant is, or where an ask is for. */
export interface AskWhere {
  docId?: string;
  tabId?: string;
}

/** A queued ask is dropped after this long: one nobody took in time is no longer what the user is doing. */
export const ASK_TTL_MS = 60_000;

type Listener = (ask: AssistantAsk) => void;
const listeners = new Set<{ fn: Listener; at?: AskWhere }>();
let pending: { ask: AssistantAsk; until: number } | null = null;

const takes = (ask: AssistantAsk, at?: AskWhere) =>
  !ask.target || (ask.target.docId === at?.docId && (!ask.target.tabId || ask.target.tabId === at?.tabId));

/** `at`: the listening Assistant's document and tab, matched against an ask's target. */
export function onAssistantAsk(fn: Listener, at?: AskWhere): () => void {
  const l = { fn, at };
  listeners.add(l);
  if (pending && pending.until < Date.now() && !pending.ask.waits?.()) pending = null;
  if (pending && takes(pending.ask, at)) {
    const { ask } = pending;
    pending = null;
    fn(ask);
  }
  return () => {
    listeners.delete(l);
  };
}

export function askAssistant(ask: AssistantAsk): void {
  const to = [...listeners].filter((l) => takes(ask, l.at));
  if (!to.length) {
    pending = { ask, until: Date.now() + ASK_TTL_MS };
    return;
  }
  for (const l of to) l.fn(ask);
}

/** A request queued for `docId` and not taken yet is not wanted any more. */
export function dropAsk(docId: string): void {
  if (pending?.ask.target?.docId === docId) pending = null;
}

/** Composer seed naming the thing that was right-clicked. */
export function askPrompt(label: string, refs: readonly string[]): string {
  if (refs.length === 1) return `On ${label} (\`${refs[0]}\`): `;
  if (refs.length) return `On ${label} (${refs.map((r) => `\`${r}\``).join(", ")}): `;
  return `On ${label}: `;
}
