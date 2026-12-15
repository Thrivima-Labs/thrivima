/**
 * Personal access tokens (Account settings): the pure pieces of the page,
 * namely expiry choices, how a token's state reads, and the ready-to-paste
 * MCP configurations for Claude Code, Claude Desktop, Cursor, Gemini CLI,
 * Antigravity and other clients, hosted or local (docs/mcp.md).
 */
import { absoluteTime, plural } from "../../ui";

/** gc-server's `TokenInfo` (GET /api/auth/tokens); times are epoch milliseconds. */
export interface TokenInfo {
  id: string;
  name: string | null;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
}

/** POST /api/auth/tokens: the secret comes back once. */
export interface CreatedToken {
  token: TokenInfo;
  secret: string;
}

/** The page's route; packages/mcp/README.md links to it. */
export const TOKENS_ROUTE = "account/tokens";

const DAY = 86_400_000;

/** Expiry choices, as GitHub offers them; 30 days unless chosen otherwise. */
export const EXPIRY_OPTIONS: {
  value: string;
  label: string;
  days: number | null;
}[] = [
  { value: "7", label: "7 days", days: 7 },
  { value: "30", label: "30 days", days: 30 },
  { value: "60", label: "60 days", days: 60 },
  { value: "90", label: "90 days", days: 90 },
  { value: "365", label: "1 year", days: 365 },
  { value: "never", label: "No expiration", days: null },
];
export const DEFAULT_EXPIRY = "30";

export function daysOf(value: string): number | null {
  const o = EXPIRY_OPTIONS.find((x) => x.value === value);
  return o ? o.days : 30;
}

const dateOnly = (t: number, locale?: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(t);

/** The hint under the expiry choice: when a token made now stops working. */
export function expiryHint(days: number | null, now = Date.now(), locale?: string): string {
  if (days == null) return "The token never expires. Pick a date unless a long-running service needs it.";
  return `The token stops working on ${dateOnly(now + days * DAY, locale)}.`;
}

/** Where a token stands: text first (never colour alone), a tone for the badge, and the exact time for a tooltip. */
export function tokenState(t: Pick<TokenInfo, "expires_at">, now = Date.now(), locale?: string): { label: string; tone: "neutral" | "warning" | "danger"; title?: string } {
  if (t.expires_at == null) return { label: "Never expires", tone: "neutral" };
  const title = absoluteTime(t.expires_at, { locale });
  const left = t.expires_at - now;
  if (left <= 0) return { label: "Expired", tone: "danger", title };
  if (left < DAY) return { label: "Expires today", tone: "warning", title };
  const days = Math.ceil(left / DAY);
  if (days <= 7)
    return {
      label: `Expires in ${plural(days, "day", "days")}`,
      tone: "warning",
      title,
    };
  return {
    label: `Expires ${dateOnly(t.expires_at, locale)}`,
    tone: "neutral",
    title,
  };
}

/** What a token shows as its name; the server allows tokens without one. */
export const tokenName = (t: Pick<TokenInfo, "name">) => t.name?.trim() || "Unnamed token";

/** A name for the next token that no existing token has ("Claude", "Claude 2"…). */
export function suggestName(tokens: readonly Pick<TokenInfo, "name">[], base = "Claude"): string {
  const used = new Set(tokens.map((t) => tokenName(t).toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!used.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}

/** The placeholder token in the MCP configurations when there is no new secret to show. */
export const TOKEN_PLACEHOLDER = "gcp_your_token";
/** The MCP server on npm (packages/mcp); `npx` runs its `graphicad-mcp` bin. */
export const MCP_PACKAGE = "@graphicad/mcp";

/**
 * R7-H: how a client reaches GraphiCAD's tools. `hosted`: this server's own MCP endpoint (Streamable HTTP at
 * /api/mcp), nothing to install. `local`: the MCP server runs on the user's computer with npx and calls this
 * server's REST API (stdio). Both serve the same tools with the token's access.
 */
export type McpMode = "hosted" | "local";

/**
 * The clients "Connect an AI agent" offers, in tab order. The tabs and their content both come from this list, and
 * `mcpSetup` switches over it, so a client cannot be added without a setup. `localOnly`: Claude Desktop's remote
 * connectors sign in with OAuth, which this server does not offer; Gemini CLI and Antigravity take a static
 * Authorization header for a remote server, so they get Hosted too.
 */
export const MCP_CLIENTS = [
  { id: "code", label: "Claude Code" },
  { id: "desktop", label: "Claude Desktop", localOnly: true },
  { id: "cursor", label: "Cursor" },
  { id: "gemini", label: "Gemini CLI" },
  { id: "antigravity", label: "Antigravity" },
  { id: "other", label: "Other clients" },
] as const;
export type McpClient = (typeof MCP_CLIENTS)[number]["id"];

export const isLocalOnly = (c: McpClient) => MCP_CLIENTS.some((x) => x.id === c && "localOnly" in x);

export interface McpTarget {
  /** This server's origin: the hosted endpoint is `<origin>/api/mcp`, the local server talks to `<origin>/api`. */
  origin: string;
  /** A token's secret; the placeholder when there is none to show. */
  token?: string | null;
}

export const mcpEndpoint = (origin: string) => `${origin.replace(/\/+$/, "")}/api/mcp`;
const secretOf = (t: McpTarget) => t.token || TOKEN_PLACEHOLDER;
const json = (v: unknown) => JSON.stringify(v, null, 2);

/** `claude mcp add …` for Claude Code. */
export function claudeCodeCommand(t: McpTarget, mode: McpMode = "hosted"): string {
  if (mode === "hosted") return `claude mcp add --transport http graphicad ${mcpEndpoint(t.origin)} --header "Authorization: Bearer ${secretOf(t)}"`;
  return `claude mcp add graphicad --env GC_URL=${t.origin} --env GC_TOKEN=${secretOf(t)} -- npx -y ${MCP_PACKAGE}`;
}

/** The local server's `mcpServers.graphicad` entry (Claude Desktop, Cursor and most stdio clients). */
const localEntry = (t: McpTarget) => ({ command: "npx", args: ["-y", MCP_PACKAGE], env: { GC_URL: t.origin, GC_TOKEN: secretOf(t) } });

/** `claude_desktop_config.json` with GraphiCAD under `mcpServers` (Claude Desktop runs local servers from it). */
export function claudeDesktopConfig(t: McpTarget): string {
  return json({ mcpServers: { graphicad: localEntry(t) } });
}

/** `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project). */
export function cursorConfig(t: McpTarget, mode: McpMode = "hosted"): string {
  const entry = mode === "hosted" ? { url: mcpEndpoint(t.origin), headers: { Authorization: `Bearer ${secretOf(t)}` } } : localEntry(t);
  return json({ mcpServers: { graphicad: entry } });
}

/**
 * `gemini mcp add …` for Gemini CLI. Checked against gemini 0.71.1: the hosted form writes `url` with
 * `type: "http"` (Streamable HTTP) and the header, the local one `command`/`args`/`env`; `-e` after the args is still
 * read as gemini's own flag, and `-y` goes to npx. Without `-s user` it writes the project's `.gemini/settings.json`.
 */
export function geminiCliCommand(t: McpTarget, mode: McpMode = "hosted"): string {
  if (mode === "hosted") return `gemini mcp add --transport http graphicad ${mcpEndpoint(t.origin)} --header "Authorization: Bearer ${secretOf(t)}"`;
  return `gemini mcp add graphicad npx -y ${MCP_PACKAGE} -e GC_URL=${t.origin} -e GC_TOKEN=${secretOf(t)}`;
}

/** Antigravity's `mcp_config.json`: a remote server is `serverUrl` + `headers` (Streamable HTTP only). */
export function antigravityConfig(t: McpTarget, mode: McpMode = "hosted"): string {
  const entry = mode === "hosted" ? { serverUrl: mcpEndpoint(t.origin), headers: { Authorization: `Bearer ${secretOf(t)}` } } : localEntry(t);
  return json({ mcpServers: { graphicad: entry } });
}

/** Any other client: the endpoint and header (hosted), or the command and environment (local). */
export function genericSetup(t: McpTarget, mode: McpMode = "hosted"): string {
  if (mode === "hosted") return `URL:    ${mcpEndpoint(t.origin)}\nHeader: Authorization: Bearer ${secretOf(t)}\nTransport: Streamable HTTP`;
  return `GC_URL=${t.origin} GC_TOKEN=${secretOf(t)} npx -y ${MCP_PACKAGE}`;
}

const assertNever = (x: never): never => {
  throw new Error(`Unknown MCP client: ${String(x)}`);
};

/** The setup a client's tab shows. A client missing here fails to compile. */
export function mcpSetup(client: McpClient, t: McpTarget, mode: McpMode): string {
  switch (client) {
    case "code":
      return claudeCodeCommand(t, mode);
    case "desktop":
      return claudeDesktopConfig(t);
    case "cursor":
      return cursorConfig(t, mode);
    case "gemini":
      return geminiCliCommand(t, mode);
    case "antigravity":
      return antigravityConfig(t, mode);
    case "other":
      return genericSetup(t, mode);
    default:
      return assertNever(client);
  }
}

/** The Claude API's MCP connector (`mcp_servers` in a Messages request, beta mcp-client-2025-11-20). */
export function claudeApiSnippet(t: McpTarget): string {
  return json({
    mcp_servers: [{ type: "url", name: "graphicad", url: mcpEndpoint(t.origin), authorization_token: secretOf(t) }],
    tools: [{ type: "mcp_toolset", mcp_server_name: "graphicad" }],
  });
}
