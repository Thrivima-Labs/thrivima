/**
 * A model that waits out a lost connection. A phone in a pocket, a lift or a tunnel cuts the stream of an answer; the
 * request then failed, minutes of work with it, though nothing was wrong. The step is sent again instead, under the
 * same request id, so it costs nothing more: once the page is in front and the phone is online, up to three times.
 *
 * A connection can also die without a word: the phone sleeps, wakes, and the stream never moves again. So once the
 * page is back after a while away, an answer that stays silent is given up and asked for again.
 *
 * An answer the model host cut off is sent again in the same way: nobody has to press anything for it.
 */
import { ApiError } from "../../api/http";
import type { AgentHost } from "./host";
import { type ChatModel, isCutOff } from "./llm";

/** What it needs to know of the phone. */
export interface Net {
  online(): boolean;
  visible(): boolean;
  /** Calls `f` when either changes; returns the unsubscribe. */
  watch(f: () => void): () => void;
}

export const pageNet: Net = {
  online: () => navigator.onLine !== false,
  visible: () => document.visibilityState !== "hidden",
  watch(f) {
    window.addEventListener("online", f);
    window.addEventListener("offline", f);
    document.addEventListener("visibilitychange", f);
    return () => {
      window.removeEventListener("online", f);
      window.removeEventListener("offline", f);
      document.removeEventListener("visibilitychange", f);
    };
  },
};

export interface Patience {
  /** The connection is gone and the step waits for it; false once it is on its way again. */
  onOffline(gone: boolean): void;
  net?: Net;
  /** How often one step is sent again. */
  tries?: number;
  /** How long an answer may stay silent after the page was away. */
  silentMs?: number;
  /** Away for less than this is a glance at another app: the stream lives through it. */
  awayMs?: number;
}

const aborted = () => new DOMException("Aborted", "AbortError");

/** Resolves once the page is in front and the phone online; rejects when the person stops the request. */
function ready(net: Net, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    if (net.online() && net.visible()) return resolve();
    const end = (then: () => void) => () => {
      stop();
      signal?.removeEventListener("abort", quit);
      then();
    };
    const quit = end(() => reject(aborted()));
    const go = end(resolve);
    const stop = net.watch(() => net.online() && net.visible() && go());
    signal?.addEventListener("abort", quit, { once: true });
  });
}

/** The service that builds the shapes is busy, or gave out for a moment. */
const gaveOut = (e: unknown) => e instanceof ApiError && (e.status === 429 || e.status >= 500);

/**
 * The host's rebuilds, waited for in the same way. A rebuild only reads, so doing it again is safe; failing it told the
 * model that its change was wrong, and it went on to change what was right.
 */
export function patientHost(host: AgentHost, { onOffline, net = pageNet, tries = 3, signal }: Pick<Patience, "net" | "tries"> & { onOffline?: Patience["onOffline"]; signal?: AbortSignal }): AgentHost {
  const patiently = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    for (let n = 0; ; n++) {
      try {
        return await f(...a);
      } catch (e) {
        if (signal?.aborted || n >= tries || !(e instanceof TypeError || gaveOut(e))) throw e;
      }
      const gone = !net.online();
      if (gone) onOffline?.(true);
      try {
        await ready(net, signal);
        await new Promise((f) => setTimeout(f, n === 0 ? 500 : 2000 * n));
      } finally {
        if (gone) onOffline?.(false);
      }
      if (signal?.aborted) throw aborted();
    }
  };
  const { regenPreview, regenTab } = host;
  // Everything else is the host's own, as it is when it is asked for.
  return Object.create(host, {
    ...(regenPreview ? { regenPreview: { value: patiently(regenPreview.bind(host)) } } : {}),
    ...(regenTab ? { regenTab: { value: patiently(regenTab.bind(host)) } } : {}),
  }) as AgentHost;
}

export function patientModel(base: ChatModel, { onOffline, net = pageNet, tries = 3, silentMs = 12_000, awayMs = 5_000 }: Patience): ChatModel {
  return async (req) => {
    // Words of an answer that was cut off are on screen already: the next one's are not added to them as they come.
    let spoke = false;
    let gone = false;
    const tell = (now: boolean) => {
      if (now !== gone) onOffline((gone = now));
    };
    for (let n = 0; ; n++) {
      const attempt = new AbortController();
      const quit = () => attempt.abort();
      req.signal?.addEventListener("abort", quit, { once: true });
      let answered = false;
      let away = net.online() && net.visible() ? 0 : Date.now();
      let wasAway = false;
      let silent = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const alive = () => {
        answered = true;
        clearTimeout(timer);
        timer = undefined;
        tell(false);
      };
      const stop = net.watch(() => {
        const here = net.online() && net.visible();
        if (!net.online()) tell(true);
        if (!here) {
          away ||= Date.now();
          clearTimeout(timer);
          return;
        }
        if (!away) return;
        const long = gone || Date.now() - away >= awayMs;
        away = 0;
        if (!long) return;
        wasAway = true;
        timer = setTimeout(() => {
          silent = true;
          attempt.abort();
        }, silentMs);
      });
      const again = spoke;
      try {
        const msg = await base({
          ...req,
          signal: attempt.signal,
          onWait: (w) => (alive(), req.onWait?.(w)),
          onText: (d) => {
            alive();
            spoke = true;
            if (!again) req.onText?.(d);
          },
          onToolDraft: (d) => (alive(), req.onToolDraft?.(d)),
        });
        tell(false);
        return msg;
      } catch (e) {
        // A failed fetch is a TypeError, and so is a stream that breaks. With the phone here and online all along, and
        // no answer begun, it is the server that is away: httpModel has tried that enough.
        const lost = silent || (e instanceof TypeError && (answered || wasAway || !!away || !net.online() || !net.visible()));
        const cut = isCutOff(e);
        if (req.signal?.aborted || !(lost || cut) || n >= tries) {
          tell(false);
          throw e;
        }
        if (lost) tell(true);
      } finally {
        clearTimeout(timer);
        stop();
        req.signal?.removeEventListener("abort", quit);
      }
      try {
        await ready(net, req.signal);
        // A phone that says it is online has often only just begun to be.
        await new Promise((f) => setTimeout(f, n === 0 ? 300 : 2000 * n));
      } catch (e) {
        tell(false);
        throw e;
      }
      if (req.signal?.aborted) throw aborted();
    }
  };
}
