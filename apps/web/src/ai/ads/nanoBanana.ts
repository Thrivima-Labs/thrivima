/**
 * Nano Banana, Gemini's image model, over the Gemini REST API, called from
 * the browser with the user's own key (the same key as voice,
 * voice/voiceSettings.ts). One request makes one image from a prompt and
 * reference pictures. https://ai.google.dev/gemini-api/docs/image-generation
 */

import type { LimitInfo } from "../platform";

/** Google's stable Nano Banana model (2026); the name can be changed in the Assistant's settings. */
export const IMAGE_MODEL = "gemini-nano-banana-2.1";
const API = "https://generativelanguage.googleapis.com/v1/models";

export interface ImagePart {
  mimeType: string;
  /** Base64, without a data: prefix. */
  data: string;
}

export type AspectRatio = "1:1" | "4:5" | "3:4" | "4:3" | "16:9" | "9:16";
export type ImageSize = "1K" | "2K" | "4K";

export interface ImageRequest {
  apiKey: string;
  model?: string;
  prompt: string;
  images?: readonly ImagePart[];
  aspectRatio?: AspectRatio;
  imageSize?: ImageSize;
}

/** A failure, worded for the user; `retry` when trying again may work. */
export class ImageError extends Error {
  constructor(message: string, readonly retry = false, readonly status?: number, readonly limit?: LimitInfo) {
    super(message);
    this.name = "ImageError";
  }
}

const modelOf = (m?: string) => (m?.trim() || IMAGE_MODEL).replace(/^models\//, "");

export function buildImageRequest(r: ImageRequest): { url: string; init: RequestInit } {
  const body = {
    contents: [
      {
        role: "user",
        parts: [{ text: r.prompt }, ...(r.images ?? []).map((i) => ({ inlineData: { mimeType: i.mimeType, data: i.data } }))],
      },
    ],
    generationConfig: {
      responseModalities: ["TEXT", "IMAGE"],
      imageConfig: { aspectRatio: r.aspectRatio ?? "1:1", imageSize: r.imageSize ?? "1K" },
    },
  };
  return {
    url: `${API}/${encodeURIComponent(modelOf(r.model))}:generateContent`,
    init: { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": r.apiKey.trim() }, body: JSON.stringify(body) },
  };
}

interface WirePart {
  text?: string;
  thought?: boolean;
  inlineData?: { mimeType?: string; data?: string };
  inline_data?: { mime_type?: string; data?: string };
}

/** The image in a generateContent response: the last one that is not an interim "thought" image. */
export function readImageResponse(json: unknown): ImagePart & { text: string } {
  const j = json as { candidates?: { content?: { parts?: WirePart[] }; finishReason?: string }[]; promptFeedback?: { blockReason?: string } } | null;
  const parts = j?.candidates?.[0]?.content?.parts ?? [];
  let image: ImagePart | null = null;
  const text: string[] = [];
  for (const p of parts) {
    const d = p.inlineData ?? (p.inline_data ? { mimeType: p.inline_data.mime_type, data: p.inline_data.data } : undefined);
    if (d?.data && String(d.mimeType ?? "").startsWith("image/")) {
      if (!p.thought) image = { mimeType: String(d.mimeType), data: d.data };
    } else if (typeof p.text === "string" && !p.thought) text.push(p.text);
  }
  if (image) return { ...image, text: text.join("").trim() };
  const why = j?.promptFeedback?.blockReason ?? j?.candidates?.[0]?.finishReason;
  if (why && why !== "STOP") throw new ImageError(`Gemini made no image (${why.toLowerCase().replace(/_/g, " ")}). Try again.`, true);
  throw new ImageError("Gemini answered without an image. Try again.", true);
}

/** An error response in the user's words. */
export function imageError(status: number, body: unknown, model: string): ImageError {
  const e = (body as { error?: { message?: string; status?: string } } | null)?.error;
  const msg = e?.message?.trim() ?? "";
  const st = e?.status ?? "";
  if (/api[ _]?key/i.test(msg) && (status === 400 || status === 401 || status === 403)) return new ImageError("Gemini refused the API key. Check it in the Assistant’s settings.", false, status);
  if (status === 404 || /\bnot found\b|is not supported/i.test(msg)) return new ImageError(`Google does not offer the image model “${model}”. Check its name in the Assistant’s settings.`, false, status);
  if (status === 429 || st === "RESOURCE_EXHAUSTED") {
    // A free-tier key has no image quota at all ("free_tier … limit: 0"): no retry helps, only billing does.
    if (/free_tier/i.test(msg) && /limit:\s*0\b/.test(msg)) {
      return new ImageError("This Gemini key is on the free tier, which has no quota for image models. In Google AI Studio, set up billing for the key’s project (or use a key from a project with billing), then try again.", false, status);
    }
    return new ImageError("This Gemini key has reached its limit for images. Image models need billing on the key: claim your credits in Google AI Studio, then try again.", true, status);
  }
  if (status === 403 || st === "PERMISSION_DENIED") return new ImageError(`Gemini refused the request${msg ? `: ${msg}` : ""}. Image models need billing on the key.`, false, status);
  if (status >= 500) return new ImageError("Gemini is busy right now. Try again in a moment.", true, status);
  return new ImageError(msg ? `Gemini: ${msg}` : `Gemini returned an error (${status}).`, false, status);
}

export async function generateImage(r: ImageRequest, o: { signal?: AbortSignal; fetch?: typeof fetch } = {}): Promise<ImagePart & { text: string }> {
  const { url, init } = buildImageRequest(r);
  const f = o.fetch ?? globalThis.fetch.bind(globalThis);
  let res: Response;
  try {
    res = await f(url, { ...init, signal: o.signal });
  } catch (e) {
    if (o.signal?.aborted) throw e;
    throw new ImageError("Couldn’t reach Gemini. Check the internet connection and try again.", true);
  }
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw imageError(res.status, json, modelOf(r.model));
  return readImageResponse(json);
}
