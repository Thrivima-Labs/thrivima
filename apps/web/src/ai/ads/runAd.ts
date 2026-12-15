/**
 * Making a card's pictures: one Nano Banana request per style, two at a
 * time (a key's per-minute limit), each reported as it lands so the card
 * fills in. A request that may work on a second try (busy, no image) gets one.
 */
import { ApiError } from "../../api/http";
import { limitOf, type LimitInfo } from "../platform";
import { tourHeaders } from "../tourFlag";
import { AD_STYLES, adPrompt, customStyle, sizeOf, type AdStyle, type ProductInfo } from "./adStyles";
import { generateImage, ImageError, type ImagePart } from "./nanoBanana";

export type Generate = (prompt: string, reference: ImagePart, signal?: AbortSignal) => Promise<ImagePart>;

export interface AdTile {
  style: AdStyle["id"];
  label: string;
  status: "working" | "done" | "error";
  error?: string;
}

/** A Generate image card in the chat (ChatEntry.ad); its pictures are in adStore. */
export interface AdEntry {
  part: string;
  name: string;
  product: ProductInfo;
  /** A picture described in words: one tile of it. Absent: the four standard pictures. */
  prompt?: string;
  tiles: AdTile[];
  /** The picture opened large, or none (the grid). */
  chosen?: number | null;
}

export function newAdEntry(part: string, product: ProductInfo & { name: string }, prompt?: string): AdEntry {
  const words = prompt?.trim();
  return { part, name: product.name, product, ...(words ? { prompt: words } : {}), tiles: stylesOf(words).map((s) => ({ style: s.id, label: s.label, status: "working" })) };
}

/** The styles a card makes: its own description, or the four standard pictures. */
export const stylesOf = (prompt?: string): readonly AdStyle[] => (prompt?.trim() ? [customStyle(prompt)] : AD_STYLES);

/**
 * The part a picture is of: the one asked for (its id, body:<id> or name), else the selected one, else the only or
 * the biggest (by its box).
 */
export function pickPart<B extends { id: string; positions?: ArrayLike<number> | null }>(bodies: readonly B[], selection: readonly string[], want: string | undefined, nameOf: (b: B) => string): B | undefined {
  const shaped = bodies.filter((b) => (b.positions?.length ?? 0) >= 9);
  const asked = want?.trim().replace(/^body:/, "");
  if (asked) return shaped.find((b) => b.id === asked) ?? shaped.find((b) => nameOf(b).toLowerCase() === asked.toLowerCase());
  const picked = selection.find((r) => r.startsWith("body:"))?.slice(5);
  const sel = picked ? shaped.find((b) => b.id === picked) : undefined;
  if (sel) return sel;
  const volume = (b: B) => (sizeOf(b.positions ?? []) ?? [0, 0, 0]).reduce((a, n) => a * n, 1);
  return [...shaped].sort((a, b) => volume(b) - volume(a))[0];
}

export function withTile(ad: AdEntry, i: number, change: Partial<AdTile>): AdEntry {
  return { ...ad, tiles: ad.tiles.map((t, k) => (k === i ? { ...t, ...change } : t)) };
}

export function failAll(ad: AdEntry, error: string): AdEntry {
  return { ...ad, tiles: ad.tiles.map((t) => (t.status === "done" ? t : { ...t, status: "error", error })) };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

export async function makeAdImages(o: {
  product: ProductInfo;
  reference: ImagePart;
  generate: Generate;
  onImage(i: number, image: ImagePart): void;
  onError(i: number, message: string): void;
  /** Structured platform 402 limit (allowance / Turnstile), reported once when hit. */
  onLimit?(limit: LimitInfo): void;
  /** Only these tiles (a retry); all of them by default. */
  only?: readonly number[];
  styles?: readonly AdStyle[];
  signal?: AbortSignal;
  concurrency?: number;
  retryDelayMs?: number;
}): Promise<void> {
  const styles = o.styles ?? AD_STYLES;
  const queue = [...(o.only ?? styles.map((_, i) => i))];
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  if (o.signal?.aborted) stop.abort();
  else o.signal?.addEventListener("abort", onAbort, { once: true });
  let fatal: { message: string } | null = null;
  const isFatal = (e: unknown): e is ImageError =>
    e instanceof ImageError && (e.status === 401 || e.status === 402 || e.status === 403 || !!e.limit);
  const once = (i: number) => o.generate(adPrompt(styles[i], o.product), o.reference, stop.signal);
  const worker = async () => {
    for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
      if (stop.signal.aborted) return;
      try {
        let image: ImagePart;
        try {
          image = await once(i);
        } catch (e) {
          if (!(e instanceof ImageError && e.retry) || stop.signal.aborted) throw e;
          await sleep(o.retryDelayMs ?? 2500, stop.signal);
          if (stop.signal.aborted) return;
          image = await once(i);
        }
        if (!stop.signal.aborted) o.onImage(i, image);
      } catch (e) {
        if (o.signal?.aborted) return;
        if (fatal) {
          o.onError(i, fatal.message);
          return;
        }
        const message = e instanceof Error ? e.message : String(e);
        if (isFatal(e)) {
          fatal = { message };
          stop.abort();
          if (e.limit) o.onLimit?.(e.limit);
          o.onError(i, message);
          for (const rest of queue.splice(0)) o.onError(rest, message);
          return;
        }
        o.onError(i, message);
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, Math.min(o.concurrency ?? 2, queue.length)) }, worker));
  } finally {
    o.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Nano Banana on the server's key (gc-server api/gemini.rs `POST /api/render`, GC_GEMINI_API_KEY), for a browser
 * without its own: a guest, or anyone the server lends Gemini to. The prompt goes as written; the key stays there.
 */
export const serverGenerate: Generate = async (prompt, reference, signal) => {
  let res: Response;
  try {
    res = await fetch("/api/render", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", ...tourHeaders() },
      body: JSON.stringify({ image: reference.data, mime_type: reference.mimeType, prompt, raw: true, aspect_ratio: "1:1", image_size: "1K" }),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ImageError("Couldn’t reach the server. Check the internet connection and try again.", true);
  }
  const j = (await res.json().catch(() => null)) as { data?: string; mime_type?: string; error?: { message?: string; details?: Record<string, unknown> } } | null;
  if (!res.ok || !j?.data) {
    const msg = j?.error?.message ?? `The server could not make the picture (${res.status}).`;
    const limit = res.status === 402 ? limitOf(new ApiError(res.status, msg, j)) ?? undefined : undefined;
    throw new ImageError(res.status === 429 ? "Too many pictures for now: try again in a few minutes." : msg, res.status === 429 || res.status >= 500, res.status, limit);
  }
  return { mimeType: j.mime_type ?? "image/png", data: j.data };
};

/** The real thing: Nano Banana with the user's key, square pictures, 1K (marketplaces zoom from 1000 px). */
export const geminiGenerate =
  (apiKey: string, model: string): Generate =>
  (prompt, reference, signal) =>
    generateImage({ apiKey, model, prompt, images: [reference], aspectRatio: "1:1", imageSize: "1K" }, { signal });
