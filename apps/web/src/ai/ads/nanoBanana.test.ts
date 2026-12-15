import { describe, expect, it } from "vitest";
import { buildImageRequest, generateImage, IMAGE_MODEL, ImageError, imageError, readImageResponse } from "./nanoBanana";

const png = { mimeType: "image/png", data: "AAAA" };

describe("Nano Banana requests", () => {
  it("posts the prompt and the reference picture to generateContent, with the key in a header", () => {
    const { url, init } = buildImageRequest({ apiKey: " k-123 ", prompt: "a product photo", images: [png] });
    expect(url).toBe(`https://generativelanguage.googleapis.com/v1/models/${IMAGE_MODEL}:generateContent`);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("k-123");
    // Never in the URL, where it would land in logs and history.
    expect(url).not.toContain("k-123");
    const body = JSON.parse(String(init.body));
    expect(body.contents[0].parts).toEqual([{ text: "a product photo" }, { inlineData: { mimeType: "image/png", data: "AAAA" } }]);
    expect(body.generationConfig).toEqual({ responseModalities: ["TEXT", "IMAGE"], imageConfig: { aspectRatio: "1:1", imageSize: "1K" } });
  });

  it("uses the model from settings, with or without a models/ prefix", () => {
    expect(buildImageRequest({ apiKey: "k", prompt: "p", model: "models/gemini-x" }).url).toMatch(/\/models\/gemini-x:generateContent$/);
    expect(buildImageRequest({ apiKey: "k", prompt: "p", model: "  " }).url).toContain(IMAGE_MODEL);
  });
});

describe("Nano Banana responses", () => {
  it("takes the final image, not an interim thought image, and keeps any words", () => {
    const out = readImageResponse({
      candidates: [{ content: { parts: [{ text: "Here it is." }, { inlineData: { mimeType: "image/png", data: "THOUGHT" }, thought: true }, { inlineData: { mimeType: "image/png", data: "FINAL" } }] } }],
    });
    expect(out).toEqual({ mimeType: "image/png", data: "FINAL", text: "Here it is." });
  });

  it("reads snake_case parts too", () => {
    expect(readImageResponse({ candidates: [{ content: { parts: [{ inline_data: { mime_type: "image/jpeg", data: "J" } }] } }] })).toMatchObject({ mimeType: "image/jpeg", data: "J" });
  });

  it("says why there is no image, and that trying again may help", () => {
    const blocked = () => readImageResponse({ candidates: [{ content: { parts: [{ text: "no" }] }, finishReason: "IMAGE_SAFETY" }] });
    expect(blocked).toThrow(/no image \(image safety\)/);
    try {
      blocked();
    } catch (e) {
      expect(e).toBeInstanceOf(ImageError);
      expect((e as ImageError).retry).toBe(true);
    }
    expect(() => readImageResponse({})).toThrow(/without an image/);
  });

  it("words API errors for the user", () => {
    expect(imageError(400, { error: { message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }, IMAGE_MODEL).message).toMatch(/refused the API key/);
    expect(imageError(404, { error: { message: "models/x is not found" } }, "x").message).toMatch(/does not offer the image model “x”/);
    const limit = imageError(429, { error: { status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }, IMAGE_MODEL);
    expect(limit.message).toMatch(/billing/);
    expect(limit.retry).toBe(true);
    // Google's answer for a key without billing: the free tier's image quota is 0, so retrying is pointless.
    const free = imageError(429, { error: { status: "RESOURCE_EXHAUSTED", message: "You exceeded your current quota.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: x" } }, IMAGE_MODEL);
    expect(free.message).toMatch(/free tier.*set up billing/);
    expect(free.retry).toBe(false);
    expect(imageError(403, { error: { status: "PERMISSION_DENIED", message: "Billing required" } }, IMAGE_MODEL).message).toMatch(/Billing required\. Image models need billing/);
    expect(imageError(503, null, IMAGE_MODEL)).toMatchObject({ retry: true, message: expect.stringMatching(/busy/) });
  });
});

describe("generateImage", () => {
  it("returns the image from a good response", async () => {
    const fetch = (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: png }] } }] }), { status: 200 })) as typeof globalThis.fetch;
    await expect(generateImage({ apiKey: "k", prompt: "p" }, { fetch })).resolves.toMatchObject(png);
  });

  it("turns a refused request and a lost connection into errors the user can act on", async () => {
    const refused = (async () => new Response(JSON.stringify({ error: { message: "API key not valid." } }), { status: 400 })) as typeof globalThis.fetch;
    await expect(generateImage({ apiKey: "k", prompt: "p" }, { fetch: refused })).rejects.toThrow(/refused the API key/);
    const offline = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof globalThis.fetch;
    await expect(generateImage({ apiKey: "k", prompt: "p" }, { fetch: offline })).rejects.toMatchObject({ retry: true, message: expect.stringMatching(/Couldn’t reach Gemini/) });
  });
});
