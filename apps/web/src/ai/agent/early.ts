/**
 * A new design's request, sent from the home before the design is open. Its screen takes seconds to come on a slow
 * phone, and the model needs seconds to answer: this way they pass at the same time. The first step is asked for
 * exactly as the design's chat would ask it (firstStep.ts), what comes back is kept, and the chat's own request takes it
 * over as the answer to its first step (AgentPanel.tsx). Every tool still runs there. Asked differently after all, the
 * answer is dropped and the chat's own question goes out, under the same id.
 *
 * It changes nothing about what a request costs: the same id, size and price go with it, and one nobody takes over
 * gives its coins back (unfinished.ts).
 */
import { ApiError } from "../../api/http";
import { guestKernel } from "../../shell/guest";
import { noteMaking, type Ticket } from "../../shell/phone/making";
import { lineLost } from "../../ui/lib/parts";
import { jobSize, priceOf } from "../coins";
import { coinsNow, platformState } from "../platform";
import { loadAiSettings } from "../settings";
import { paysCoins } from "../whoPays";
import { firstStep } from "./firstStep";
import { type ChatModel, type ChatRequest, httpModel, type LlmMessage, newRequestId, platformModelFor } from "./llm";
import { ownWords } from "./plain";
import { keepEarly } from "./unfinished";

/** An answer that is on its way and has no taker yet waits this long for one. */
const KEEP_MS = 60_000;
/** Without internet the chat can't come: its answer waits longer then, asked every so often, but not for ever. */
const LINE_MS = 5000;
const LONGEST_MS = 10 * 60_000;

type Heard = Pick<ChatRequest, "onText" | "onToolDraft" | "onWait" | "onUsage" | "onFinish">;

export interface Early {
  requestId: string;
  /** `base`, with this answer for its first call where that asks the same. */
  model(base: ChatModel): ChatModel;
  /** Its design's chat is there, so the wait for one is over. False: it has ended before, and the server takes nothing more under its id. */
  take(): boolean;
  /** Nobody wants it any more. Nothing happens once the chat has used it. */
  stop(): void;
}

/** What makes two first steps the same question. */
const question = (r: Pick<ChatRequest, "messages" | "tools" | "effort">): string => JSON.stringify([r.messages, r.tools, r.effort ?? null]);

/** Sends `req` now and keeps what is heard until someone takes it over. */
export function sendAhead(base: ChatModel, req: ChatRequest & { requestId: string }, o: { keep: { done(): void; giveBack(): Promise<void> }; onWait?: ChatRequest["onWait"]; keepMs?: number; waits?: () => boolean }): Early {
  const ac = new AbortController();
  const heard: ((to: Heard) => void)[] = [];
  let to: Heard | null = null;
  const say = (f: (to: Heard) => void) => (to ? f(to) : void heard.push(f));
  const asked = question(req);
  const answer: Promise<LlmMessage> = base({
    ...req,
    signal: ac.signal,
    onText: (d) => say((t) => t.onText?.(d)),
    onToolDraft: (d) => say((t) => t.onToolDraft?.(d)),
    onWait: (w) => (o.onWait?.(w), say((t) => t.onWait?.(w))),
    onUsage: (u) => say((t) => t.onUsage?.(u)),
    onFinish: (r) => say((t) => t.onFinish?.(r)),
  });
  // A refusal (too few coins, a limit) is for the chat to say. A connection that broke is no answer: the chat asks again.
  let broke = false;
  answer.catch((e: unknown) => (broke = !(e instanceof ApiError) || e.status >= 500));
  let over = false;
  const stop = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    ac.abort();
    void o.keep.giveBack();
  };
  const last = Date.now() + LONGEST_MS;
  const expire = () => (o.waits?.() && Date.now() < last ? void (timer = setTimeout(expire, LINE_MS)) : stop());
  let timer = setTimeout(expire, o.keepMs ?? KEEP_MS);
  return {
    requestId: req.requestId,
    stop,
    take: () => {
      if (over) return false;
      // The chat still has to load the design before it asks: the coins must not go back in between.
      clearTimeout(timer);
      return true;
    },
    model: (then) => async (r) => {
      if (over) return then(r);
      over = true;
      clearTimeout(timer);
      // The chat has written the request down by now (its record.sent comes before its first question).
      o.keep.done();
      if (broke || question(r) !== asked) {
        ac.abort();
        return then(r);
      }
      const quit = () => ac.abort();
      if (r.signal?.aborted) quit();
      r.signal?.addEventListener("abort", quit, { once: true });
      to = r;
      for (const f of heard.splice(0)) f(r);
      try {
        return await answer;
      } finally {
        r.signal?.removeEventListener("abort", quit);
      }
    },
  };
}

/** The request of `t`, sent now, or not at all where the chat would not ask the same of the same model. */
export async function askEarly(t: Ticket): Promise<void> {
  const { ask } = t;
  // A script drives the Assistant in tests (AgentPanel.tsx takeScript).
  if (import.meta.env.DEV && (window as { __gcAssistantScript?: unknown }).__gcAssistantScript) return;
  const settings = loadAiSettings();
  // Only on Thrivima's own models, and once it is known that they are there.
  if (!paysCoins(settings) || !platformState().models?.length) return;
  const size = jobSize(ownWords(ask.words), { empty: true });
  // Not an everyday thing (everyday.ts everydayJob): what a bigger one is told of the design is only known on its own page.
  if (size === "large") return;
  // The price as the button said it, and as the chat would work it out.
  const coins = coinsNow();
  const id = platformModelFor(settings);
  const price = coins ? priceOf(size, coins, platformState().models?.find((m) => m.id === id || m.model === id)?.prices) : undefined;
  if (coins && price !== undefined && coins.left < price) return;
  // A server that builds nothing for guests: their chat says so, and works otherwise.
  const [first, builds] = await Promise.all([import("virtual:first-step"), ask.branch ? true : guestKernel()]);
  if (!first.default || !builds || t.off) return;
  const requestId = newRequestId();
  let phase = "";
  t.early = sendAhead(httpModel(settings), { ...firstStep(first.default, ask.words, !!ask.branch), requestId, size, price }, {
    keep: keepEarly({ docId: ask.docId, words: ask.words, request: requestId }),
    waits: lineLost,
    // The card says which stage it is, not how much was thought.
    onWait: (w) => {
      if (w.phase !== phase) noteMaking(ask.docId, { wait: { ...w, answer: 1, again: false } });
      phase = w.phase;
    },
  });
}
