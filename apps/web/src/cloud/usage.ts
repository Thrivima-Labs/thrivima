import { cloud } from "./registry";
import type { AiUsageSample } from "./types";

export interface AiUsageHandle {
  add(live: unknown): void;
  addChat(chat: { prompt: number; cached: number; completion: number }): void;
  end(): void;
}

/**
 * Opens an AI usage reporting session if the active `@cloud` extension wires
 * `reportAiUsage`; returns null (zero overhead) in open-core builds.
 */
export function aiUsageSession(opts: Pick<AiUsageSample, "feature" | "keySource" | "model">): AiUsageHandle | null {
  const report = cloud.reportAiUsage;
  if (!report) return null;
  const session = (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`).replace(/[^A-Za-z0-9-]/g, "");
  return {
    add: (live) => report({ ...opts, session, live }),
    addChat: (chat) => report({ ...opts, session, chat }),
    end: () => report({ ...opts, session, end: true }),
  };
}
