import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY_FIELD_INITIAL, keyFieldReducer, savedKeyFor, saveKeyToAccount, testSavedKey, updateSavedKeyWorkspace, type AiKeyMeta } from "./keyVault";
import { SavedKeyView, type SavedKeyViewProps } from "./SavedKeyField";
import { AI_PRESETS, DEFAULT_AI, keyFields, loadAiSettings, providerOf, ready, saveAiSettings, type AiSettings } from "./settings";

const KEY = "sk-ant-api03-SECRETSECRETSECRET-WXYZ";
const claude: AiSettings = { ...DEFAULT_AI, baseUrl: "https://api.anthropic.com/v1", model: "claude-opus-5-5" };
const META: AiKeyMeta = {
  id: "k1",
  provider: "anthropic",
  label: "default",
  base_url: "https://api.anthropic.com/v1",
  model: "claude-opus-5-5",
  fingerprint: "0123456789abcdef",
  last4: "WXYZ",
  created_at: 1,
  last_used_at: null,
};

let store: Map<string, string>;
let sent: { method: string; url: string; body: unknown }[];

beforeEach(() => {
  store = new Map();
  sent = [];
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  // The server answers a save with metadata only, as gc-server does.
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(META), { status: 200, headers: { "content-type": "application/json" } });
  }));
});

afterEach(() => vi.unstubAllGlobals());

const view = (over: Partial<SavedKeyViewProps> = {}) =>
  renderToStaticMarkup(createElement(SavedKeyView, {
    saved: { key: META, sameHost: true },
    state: KEY_FIELD_INITIAL,
    policy: { byok_enabled: true, allowlists: [] },
    browserKey: false,
    keyHint: "Required for this host.",
    onType: () => undefined,
    onSave: () => undefined,
    onMove: () => undefined,
    onTest: () => undefined,
    onRemove: () => undefined,
    ...over,
  }));

describe("account-saved AI keys", () => {
  it("never puts the key in the DOM or this browser's storage after save", async () => {
    // Typing: the draft is the only place the key lives.
    let st = keyFieldReducer(KEY_FIELD_INITIAL, { type: "type", draft: KEY });
    expect(st.draft).toBe(KEY);

    const { meta, settings } = await saveKeyToAccount(claude, st.draft);
    // It went to the server once, to the vault endpoint …
    expect(sent).toEqual([{ method: "PUT", url: "/api/ai/keys", body: expect.objectContaining({ provider: "anthropic", api_key: KEY }) }]);
    // … and comes back as metadata only.
    st = keyFieldReducer(st, { type: "saved", meta });
    expect(st.draft).toBe("");
    expect(settings.apiKey).toBe("");
    expect(settings.keyOnServer).toBe(true);

    saveAiSettings(settings);
    expect([...store.values()].join("\n")).not.toContain(KEY);
    expect(loadAiSettings().keyOnServer).toBe(true);
    expect(ready(loadAiSettings())).toBe(true);

    const html = view({ state: st, saved: savedKeyFor([meta], settings) });
    expect(html).not.toContain(KEY);
    expect(html).not.toContain("SECRET");
    expect(html).toContain("••••WXYZ");
    expect(html).toContain("0123456789abcdef");
    expect(html).toContain('data-key-mode="account"');
    // The copy says where the key is, and what losing the server's key costs.
    expect(html).toContain("encrypted on the Thrivima server");
    expect(html).toContain("can&#x27;t be recovered");
    expect(html).not.toContain("stays in this browser");
  });

  it("chat names a saved key by provider and sends no key", () => {
    expect(keyFields({ ...claude, keyOnServer: true })).toEqual({ api_key: "", provider: "anthropic" });
    // A key in this browser wins (the server uses it for that request only).
    expect(keyFields({ ...claude, keyOnServer: true, apiKey: "sk-local" })).toEqual({ api_key: "sk-local" });
    // Local Ollama without a key: no provider, so the server does not look for a saved key.
    expect(keyFields({ ...DEFAULT_AI, baseUrl: "http://127.0.0.1:11434/v1", model: "llama3.2" })).toEqual({ api_key: "" });
  });

  it("groups presets into one key per provider and binds it to the host", () => {
    const claudes = AI_PRESETS.filter((p) => p.id.startsWith("anthropic"));
    expect(new Set(claudes.map((p) => providerOf(p)))).toEqual(new Set(["anthropic"]));
    expect(providerOf({ baseUrl: "https://gateway.example.com/v1", model: "x" })).toBe("custom");
    expect(savedKeyFor([META], { ...claude, model: "claude-haiku-5-5" })?.sameHost).toBe(true);
    expect(savedKeyFor([META], { baseUrl: "https://api.openai.com/v1", model: "gpt" })).toBeNull();
    const elsewhere = savedKeyFor([{ ...META, base_url: "https://proxy.example.com/v1" }], claude);
    expect(elsewhere?.sameHost).toBe(false);
  });

  it("explains an org that turned BYOK off and disables saving", () => {
    const html = view({ policy: { byok_enabled: false, disabled_by: "Acme", allowlists: [] }, state: { ...KEY_FIELD_INITIAL, draft: "x" } });
    expect(html).toContain("Acme has turned off using your own AI keys");
  });

  it("saves, updates, tests, and renders Anthropic workspace IDs on account keys", async () => {
    await saveKeyToAccount({ ...claude, workspaceId: " wrkspc_01AbC " }, KEY);
    expect(sent[0]).toEqual({
      method: "PUT",
      url: "/api/ai/keys",
      body: expect.objectContaining({ provider: "anthropic", workspace_id: "wrkspc_01AbC" }),
    });

    await updateSavedKeyWorkspace("k1", " wrkspc_02XyZ ");
    expect(sent[1]).toEqual({
      method: "PATCH",
      url: "/api/ai/keys/k1",
      body: { workspace_id: "wrkspc_02XyZ" },
    });

    await testSavedKey("k1", " wrkspc_02XyZ ");
    expect(sent[2]).toEqual({
      method: "POST",
      url: "/api/ai/keys/k1/test",
      body: { workspace_id: "wrkspc_02XyZ" },
    });

    const html = view({
      saved: { key: { ...META, workspace_id: "wrkspc_01AbC" }, sameHost: true },
      anthropic: true,
      workspaceId: "wrkspc_02XyZ",
      onWorkspaceId: () => undefined,
      onSaveWorkspace: () => undefined,
    });
    expect(html).toContain("wrkspc_01AbC");
    expect(html).toContain("Save workspace ID");
  });
});
