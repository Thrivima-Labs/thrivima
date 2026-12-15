/**
 * One feature-dialog preview at a time.
 *
 * A radius (or any other parameter) changes faster than a rebuild finishes.
 * Cancelling the rebuild on every change means nothing is drawn until the
 * user stops and the last request survives — which, if they confirm first,
 * is never. This keeps the rebuild that has already started, draws it when
 * it lands, and then starts whatever the parameters are now. Changes that
 * arrive before the first rebuild has even been sent collapse into one.
 */
export interface PreviewLoop<T> {
  /** The newest inputs. `null` stops the loop and abandons the running rebuild. */
  set(job: T | null): void;
}

export function createPreviewLoop<T>(opts: {
  run: (job: T, signal: AbortSignal) => Promise<void>;
  /** How long to wait so a burst of edits becomes one rebuild. Default 16 ms. */
  delayMs?: number;
  onStart?: () => void;
  /** A rebuild finished and nothing newer is waiting. */
  onIdle?: () => void;
}): PreviewLoop<T> {
  const delayMs = opts.delayMs ?? 16;
  let pending: T | null = null;
  let flight: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const kick = () => {
    if (flight || pending == null) return;
    const job = pending;
    pending = null;
    const ac = new AbortController();
    flight = ac;
    opts.onStart?.();
    Promise.resolve()
      .then(() => opts.run(job, ac.signal))
      .catch(() => {
        /* The caller reports the failure. The loop still has to move on. */
      })
      .finally(() => {
        if (flight !== ac) return;
        flight = null;
        if (ac.signal.aborted) return;
        if (pending != null) kick();
        else opts.onIdle?.();
      });
  };

  return {
    set(job) {
      if (job == null) {
        pending = null;
        if (timer != null) {
          clearTimeout(timer);
          timer = null;
        }
        const ac = flight;
        flight = null;
        ac?.abort();
        if (ac) opts.onIdle?.();
        return;
      }
      pending = job;
      // A rebuild is already going or about to: it will pick this up when it ends.
      if (flight != null || timer != null) return;
      timer = setTimeout(() => {
        timer = null;
        kick();
      }, delayMs);
    },
  };
}
