import { describe, expect, it } from "vitest";
import {
  antigravityConfig,
  claudeApiSnippet,
  claudeCodeCommand,
  claudeDesktopConfig,
  cursorConfig,
  daysOf,
  expiryHint,
  geminiCliCommand,
  genericSetup,
  isLocalOnly,
  MCP_CLIENTS,
  mcpEndpoint,
  mcpSetup,
  suggestName,
  tokenName,
  tokenState,
  TOKEN_PLACEHOLDER,
} from "./tokens";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 11, 12);

describe("tokenState", () => {
  it("says a token without an expiry never expires", () => {
    expect(tokenState({ expires_at: null }, NOW)).toEqual({
      label: "Never expires",
      tone: "neutral",
    });
  });

  it("flags expired tokens and those about to expire, in words", () => {
    expect(tokenState({ expires_at: NOW - 1 }, NOW, "en-GB")).toMatchObject({
      label: "Expired",
      tone: "danger",
    });
    expect(tokenState({ expires_at: NOW + 3 * 3_600_000 }, NOW, "en-GB")).toMatchObject({ label: "Expires today", tone: "warning" });
    expect(tokenState({ expires_at: NOW + 3 * DAY }, NOW, "en-GB")).toMatchObject({ label: "Expires in 3 days", tone: "warning" });
    expect(tokenState({ expires_at: NOW + 1.5 * DAY }, NOW, "en-GB")).toMatchObject({ label: "Expires in 2 days" });
  });

  it("gives the date for tokens with time left", () => {
    expect(tokenState({ expires_at: NOW + 30 * DAY }, NOW, "en-GB")).toMatchObject({ label: "Expires 11 Dec 2026", tone: "neutral" });
  });
});

describe("expiry choices", () => {
  it("reads the choice and says when the token stops", () => {
    expect(daysOf("90")).toBe(90);
    expect(daysOf("never")).toBeNull();
    expect(expiryHint(30, NOW, "en-GB")).toBe("The token stops working on 11 Dec 2026.");
    expect(expiryHint(null, NOW)).toMatch(/never expires/);
  });
});

describe("names", () => {
  it("names unnamed tokens and suggests a free name", () => {
    expect(tokenName({ name: null })).toBe("Unnamed token");
    expect(tokenName({ name: "  CI " })).toBe("CI");
    expect(suggestName([])).toBe("Claude");
    expect(suggestName([{ name: "Claude" }, { name: "claude 2" }])).toBe("Claude 3");
  });
});

describe("MCP configurations", () => {
  const origin = "https://cad.example.com";

  it("gives the hosted endpoint for Claude Code, Cursor, other clients and the Claude API", () => {
    expect(mcpEndpoint(`${origin}/`)).toBe("https://cad.example.com/api/mcp");
    expect(claudeCodeCommand({ origin, token: "gcp_abc" })).toBe('claude mcp add --transport http graphicad https://cad.example.com/api/mcp --header "Authorization: Bearer gcp_abc"');
    expect(JSON.parse(cursorConfig({ origin, token: "gcp_abc" }))).toEqual({ mcpServers: { graphicad: { url: "https://cad.example.com/api/mcp", headers: { Authorization: "Bearer gcp_abc" } } } });
    expect(genericSetup({ origin, token: null })).toContain(`Authorization: Bearer ${TOKEN_PLACEHOLDER}`);
    const api = JSON.parse(claudeApiSnippet({ origin, token: "gcp_abc" }));
    expect(api.mcp_servers[0]).toEqual({ type: "url", name: "graphicad", url: "https://cad.example.com/api/mcp", authorization_token: "gcp_abc" });
    expect(api.tools[0]).toEqual({ type: "mcp_toolset", mcp_server_name: "graphicad" });
  });

  it("runs the local server with npx and the token in its environment", () => {
    expect(claudeCodeCommand({ origin, token: "gcp_abc" }, "local")).toBe("claude mcp add graphicad --env GC_URL=https://cad.example.com --env GC_TOKEN=gcp_abc -- npx -y @graphicad/mcp");
    const local = { command: "npx", args: ["-y", "@graphicad/mcp"], env: { GC_URL: origin, GC_TOKEN: "gcp_abc" } };
    expect(JSON.parse(claudeDesktopConfig({ origin, token: "gcp_abc" }))).toEqual({ mcpServers: { graphicad: local } });
    expect(JSON.parse(cursorConfig({ origin, token: "gcp_abc" }, "local"))).toEqual({ mcpServers: { graphicad: local } });
    expect(genericSetup({ origin, token: null }, "local")).toBe(`GC_URL=${origin} GC_TOKEN=${TOKEN_PLACEHOLDER} npx -y @graphicad/mcp`);
  });

  // The commands below were run through gemini 0.71.1 `mcp add` and the settings it wrote compared.
  it("gives Gemini CLI a hosted command with the endpoint and Bearer header", () => {
    expect(geminiCliCommand({ origin, token: "gcp_abc" })).toBe('gemini mcp add --transport http graphicad https://cad.example.com/api/mcp --header "Authorization: Bearer gcp_abc"');
    expect(geminiCliCommand({ origin, token: null }, "hosted")).toContain(`--header "Authorization: Bearer ${TOKEN_PLACEHOLDER}"`);
  });

  it("gives Gemini CLI a local command that starts npx with the token in its environment", () => {
    expect(geminiCliCommand({ origin, token: "gcp_abc" }, "local")).toBe("gemini mcp add graphicad npx -y @graphicad/mcp -e GC_URL=https://cad.example.com -e GC_TOKEN=gcp_abc");
    expect(geminiCliCommand({ origin, token: null }, "local")).toContain(`-e GC_TOKEN=${TOKEN_PLACEHOLDER}`);
  });

  it("gives Antigravity a hosted mcp_config.json with serverUrl and the Bearer header", () => {
    expect(JSON.parse(antigravityConfig({ origin, token: "gcp_abc" }))).toEqual({ mcpServers: { graphicad: { serverUrl: "https://cad.example.com/api/mcp", headers: { Authorization: "Bearer gcp_abc" } } } });
    expect(JSON.parse(antigravityConfig({ origin, token: null }, "hosted")).mcpServers.graphicad.headers.Authorization).toBe(`Bearer ${TOKEN_PLACEHOLDER}`);
  });

  it("gives Antigravity a local mcp_config.json that runs npx with the token in its environment", () => {
    const local = { command: "npx", args: ["-y", "@graphicad/mcp"], env: { GC_URL: origin, GC_TOKEN: "gcp_abc" } };
    expect(JSON.parse(antigravityConfig({ origin, token: "gcp_abc" }, "local"))).toEqual({ mcpServers: { graphicad: local } });
    expect(JSON.parse(antigravityConfig({ origin, token: null }, "local")).mcpServers.graphicad.env.GC_TOKEN).toBe(TOKEN_PLACEHOLDER);
  });

  it("has a setup for every client tab in both modes, carrying the token or the placeholder", () => {
    expect(MCP_CLIENTS.map((c) => c.id)).toEqual(["code", "desktop", "cursor", "gemini", "antigravity", "other"]);
    expect(new Set(MCP_CLIENTS.map((c) => c.label)).size).toBe(MCP_CLIENTS.length);
    for (const { id } of MCP_CLIENTS)
      for (const mode of ["hosted", "local"] as const) {
        expect(mcpSetup(id, { origin, token: "gcp_abc" }, mode)).toContain("gcp_abc");
        expect(mcpSetup(id, { origin, token: null }, mode)).toContain(TOKEN_PLACEHOLDER);
      }
    expect(mcpSetup("gemini", { origin, token: "gcp_abc" }, "local")).toBe(geminiCliCommand({ origin, token: "gcp_abc" }, "local"));
    expect(mcpSetup("antigravity", { origin, token: "gcp_abc" }, "hosted")).toBe(antigravityConfig({ origin, token: "gcp_abc" }));
  });

  it("keeps only Claude Desktop local-only; Gemini CLI and Antigravity take a hosted header", () => {
    expect(MCP_CLIENTS.filter((c) => isLocalOnly(c.id)).map((c) => c.id)).toEqual(["desktop"]);
    expect(mcpSetup("desktop", { origin, token: "gcp_abc" }, "hosted")).toBe(claudeDesktopConfig({ origin, token: "gcp_abc" }));
  });
});
