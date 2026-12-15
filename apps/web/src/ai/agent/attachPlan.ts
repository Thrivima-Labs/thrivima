/**
 * R7-G2: several files on one message. What may be attached (one by one,
 * each refusal with its reason, the rest still attach), and what each file
 * costs and how it reaches the model, given the provider: Claude reads
 * images and PDF pages natively; other hosts get text (and images when the
 * model sees them). The server applies the same rules
 * (services/gc-server/src/api/ai_attach.rs); these show them on the chips
 * before anything is sent. Pure: tested in attachPlan.test.ts.
 */
import { attachProblem, type ChatAttachment } from "./attachments";

/** Files one message carries (the server's MAX_PER_MESSAGE). */
export const MAX_FILES_PER_MESSAGE = 20;
/** Distinct files one chat carries: every turn re-sends its files (the server's MAX_ATTACHMENTS). */
export const MAX_FILES_PER_CHAT = 60;
/** Above this estimated cost the composer warns before sending. */
export const WARN_TOKENS = 50_000;
/** A file that would take one message's attachments past this is refused; remove another to send it. */
export const MAX_MESSAGE_TOKENS = 200_000;
/** PDF pages Claude is sent natively per request, across PDFs (the server's NATIVE_PAGES); later PDFs go as text. */
export const NATIVE_PDF_PAGES = 100;

/** A composer chip: a file still uploading, attached, or refused (with why). */
export type PendingAttachment = ChatAttachment & {
  /** Composer-only key: stable from the moment the file is given. */
  key: string;
  status: "uploading" | "ready" | "error";
  /** 0–1 while uploading; null while the server reads the file. */
  progress?: number | null;
  error?: string;
  /** Picker and drop: the file's identity before its hash is known. */
  fingerprint?: string;
};

export const fingerprintOf = (f: { name: string; size: number; lastModified?: number }) => `${f.name}\u0000${f.size}\u0000${f.lastModified ?? 0}`;

export interface Admission {
  ok: boolean;
  reason?: string;
}

/**
 * Whether each of `files` may be attached to the message being written,
 * in order: the first ones that fit attach, each of the rest is refused
 * with its own reason.
 */
export function admit(files: readonly { name: string; size: number; lastModified?: number }[], pending: readonly PendingAttachment[], chatFiles: number): Admission[] {
  let message = pending.filter((p) => p.status !== "error").length;
  let chat = chatFiles + message;
  const seen = new Set(pending.filter((p) => p.status !== "error").map((p) => p.fingerprint).filter(Boolean));
  return files.map((f) => {
    const problem = attachProblem(f);
    if (problem) return { ok: false, reason: problem };
    const fp = fingerprintOf(f);
    if (seen.has(fp)) return { ok: false, reason: "Already attached to this message." };
    if (message >= MAX_FILES_PER_MESSAGE) return { ok: false, reason: `Not attached: ${MAX_FILES_PER_MESSAGE} files per message. Send it with the next one.` };
    if (chat >= MAX_FILES_PER_CHAT) return { ok: false, reason: `Not attached: ${MAX_FILES_PER_CHAT} files per chat. Start a new chat for more.` };
    seen.add(fp);
    message++;
    chat++;
    return { ok: true };
  });
}

/** The id of an attached file with the same content, if any (uploads are stored by content hash). */
export function duplicateOf(hash: string, key: string, pending: readonly PendingAttachment[]): PendingAttachment | undefined {
  return pending.find((p) => p.key !== key && p.status === "ready" && p.hash === hash);
}

export interface Capability {
  /** The provider reads images and PDFs natively (Claude). */
  native: boolean;
  /** The model is sent images. */
  vision: boolean;
}

export interface ChipPlan {
  /** Estimated tokens this file adds to every request of the chat. */
  tokens: number;
  /** How the file reaches this model when that is not the file itself. */
  note?: string;
  /** The note in two or three words, for the chip. */
  short?: string;
  /** Sent with the message; false: refused for the budget (with `reason`). */
  sent: boolean;
  reason?: string;
}

export interface MessagePlan {
  chips: Map<string, ChipPlan>;
  /** What the message's sent files cost together. */
  tokens: number;
  sent: number;
}

/**
 * Per chip: its cost, how it is sent and whether it fits. `earlier` are the
 * files of earlier turns (sent again first, so they use the native PDF
 * pages first, as on the server).
 */
export function planMessage(pending: readonly PendingAttachment[], earlier: readonly ChatAttachment[], cap: Capability): MessagePlan {
  let pages = NATIVE_PDF_PAGES;
  const pdfPages = (a: ChatAttachment) => {
    const total = a.info?.pages ?? 0;
    const m = /^\s*(\d*)\s*[-–]?\s*(\d*)\s*$/.exec(a.pages ?? "");
    if (!a.pages?.trim() || !m) return Math.min(total, NATIVE_PDF_PAGES);
    const first = Number(m[1] || 1);
    const last = /[-–]/.test(a.pages) ? Number(m[2] || total) : first;
    return Math.min(Math.max(0, Math.min(last, total) - first + 1), NATIVE_PDF_PAGES);
  };
  const route = (a: ChatAttachment): { tokens: number; note?: string; short?: string } => {
    const t = a.info?.tokens;
    const text = t?.text ?? 0;
    if (a.kind === "image" && !cap.vision) return { tokens: Math.min(text, 60), note: "This model can't see images: it is only told an image is attached. Choose a vision model, or set Images to Yes in the assistant settings.", short: "not seen" };
    if (a.kind === "pdf") {
      if (!cap.native) return { tokens: text, note: cap.vision ? "Sent as its text and figures: this provider doesn't read PDFs." : "Sent as its text: this provider doesn't read PDFs.", short: "as text" };
      if (!cap.vision) return { tokens: text, note: "Sent as its text: this model can't see pages.", short: "as text" };
      const n = pdfPages(a);
      if (n > pages) return { tokens: text, note: `Sent as its text: Claude reads ${NATIVE_PDF_PAGES} PDF pages per request and earlier files use them.`, short: "as text" };
      pages -= n;
      return { tokens: t?.native ?? text };
    }
    return { tokens: cap.native ? (t?.native ?? text) : text };
  };
  for (const a of earlier) route(a);
  const chips = new Map<string, ChipPlan>();
  let tokens = 0;
  let sent = 0;
  for (const p of pending) {
    if (p.status !== "ready") continue;
    const r = route(p);
    if (tokens + r.tokens > MAX_MESSAGE_TOKENS) {
      chips.set(p.key, { ...r, sent: false, reason: `Not sent: the files before it already cost ≈${Math.round(tokens / 1000)}k of the ${MAX_MESSAGE_TOKENS / 1000}k tokens one message may carry. Remove a file, or send fewer PDF pages.` });
      continue;
    }
    tokens += r.tokens;
    sent++;
    chips.set(p.key, { ...r, sent: true });
  }
  return { chips, tokens, sent };
}

/** The attachment a sent message keeps (composer state dropped). */
export function settled({ key, status, progress, error, fingerprint, ...a }: PendingAttachment): ChatAttachment {
  void [key, status, progress, error, fingerprint];
  return a;
}

/** Runs at most `n` of the given tasks at once (uploads: a STEP file's reading is heavy on the server). */
export function limiter(n: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>((r) => waiting.push(r));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}
