# Building CAD with AI agents: GraphiCAD over MCP

GraphiCAD speaks the [Model Context Protocol](https://modelcontextprotocol.io). Any MCP client (Claude Code, Claude Desktop, Cursor, Gemini CLI, Antigravity, the Claude API, your own scripts) can create documents, sketch, add features, assemble, draw, branch and review on a GraphiCAD server, through about 190 tools. They are the tools the in-app assistant uses, and every change is checked before it is saved: arguments against the tool's schema, sketches by GraphiCAD's solver, and the rebuilt model on the server. If a feature breaks, nothing is saved and the agent gets the kernel's message. Changes are ordinary document edits: collaborators see them live and they appear in history.

There are two ways in. Both serve the same tools, and both act as you, with your token's access.

| | Hosted | Local |
|---|---|---|
| What runs where | your GraphiCAD server, at `https://<server>/api/mcp` | `@graphicad/mcp` on your computer (`npx`), calling the server's API |
| Transport | Streamable HTTP | stdio |
| Install | nothing | Node.js 20.10+ |
| Files on your computer (STEP import, exports to a path) | no: upload in the app, export from the app | yes |
| Clients | Claude Code, Cursor, Gemini CLI, Antigravity, the Claude API's MCP connector, any Streamable HTTP client | Claude Desktop, Claude Code, Cursor, Gemini CLI, Antigravity, any stdio client |

## 1. Create a personal access token

1. In the web app, open **Account settings › Personal access tokens**: the account menu (your avatar, top right), or type "Personal access tokens" in the command palette (Ctrl+K / ⌘K).
2. Click **New token**, name it after the client that will use it ("Claude Code on my laptop"), and pick an expiry (30 days by default).
3. Copy the secret (`gcp_…`) now: it is shown once.

Below the token list, **Connect an AI agent** shows your server's MCP endpoint with a Copy button, and a ready-to-paste setup for each client, Hosted or Local, with the new token filled in. (Scripts can also create tokens with `POST /api/auth/tokens`; see `services/gc-server/README.md`.)

## 2. Hosted setup (remote MCP)

The endpoint is `https://<your server>/api/mcp`, and every request carries `Authorization: Bearer gcp_…`.

**Claude Code**

```bash
claude mcp add --transport http graphicad https://cad.example.com/api/mcp --header "Authorization: Bearer gcp_your_token"
```

Add `--scope user` to have it in every project. Check it with `claude mcp list`, or `/mcp` inside Claude Code.

**Cursor** (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project)

```json
{
  "mcpServers": {
    "graphicad": {
      "url": "https://cad.example.com/api/mcp",
      "headers": { "Authorization": "Bearer gcp_your_token" }
    }
  }
}
```

**Gemini CLI**

```bash
gemini mcp add --transport http graphicad https://cad.example.com/api/mcp --header "Authorization: Bearer gcp_your_token"
```

This writes `.gemini/settings.json` in the current project, which Gemini CLI must trust; add `-s user` to write `~/.gemini/settings.json` and have it in every project. The entry it writes is `"url"` with `"type": "http"` and the header (the older spelling `"httpUrl"` means the same). Check it with `gemini mcp list`.

**Antigravity** takes one file, `mcp_config.json`, with servers under `mcpServers`. Open it from Antigravity: Customizations › Installed › MCP Servers › Copy Config File Path (older versions: Manage MCP Servers › View raw config). In the Antigravity CLI, `/mcp` manages servers.

```json
{
  "mcpServers": {
    "graphicad": {
      "serverUrl": "https://cad.example.com/api/mcp",
      "headers": { "Authorization": "Bearer gcp_your_token" }
    }
  }
}
```

Antigravity speaks Streamable HTTP only, which is what the endpoint serves.

**The Claude API (MCP connector).** Anthropic's API connects to your server for you, so it must be reachable from the internet over HTTPS. In a Messages request (beta `mcp-client-2025-11-20`):

```json
{
  "mcp_servers": [{ "type": "url", "name": "graphicad", "url": "https://cad.example.com/api/mcp", "authorization_token": "gcp_your_token" }],
  "tools": [{ "type": "mcp_toolset", "mcp_server_name": "graphicad" }]
}
```

Complete scripts in Node and Python are in [`examples/mcp/`](../examples/mcp/README.md) (`remote-agent.mjs`, `remote_agent.py`). They offer Claude the ~20 modelling tools by default (`default_config: { enabled: false }` plus a `configs` allow-list), which keeps requests small.

**Any other client:** URL `https://cad.example.com/api/mcp`, header `Authorization: Bearer gcp_…`, transport Streamable HTTP (MCP 2025-03-26 or later).

Claude Desktop's remote connectors sign in with OAuth, which GraphiCAD does not offer yet; use the local setup for Claude Desktop.

## 3. Local setup (`npx graphicad-mcp`)

Needs Node.js 20.10 or later. The server is configured by two environment variables:

| Variable | Meaning |
|---|---|
| `GC_URL` | your server, e.g. `https://cad.example.com` |
| `GC_TOKEN` | your personal access token |

**Claude Code**

```bash
claude mcp add graphicad --env GC_URL=https://cad.example.com --env GC_TOKEN=gcp_your_token -- npx -y @graphicad/mcp
```

**Gemini CLI** (writes `.gemini/settings.json` in a trusted project; add `-s user` for `~/.gemini/settings.json`)

```bash
gemini mcp add graphicad npx -y @graphicad/mcp -e GC_URL=https://cad.example.com -e GC_TOKEN=gcp_your_token
```

**Claude Desktop** (Settings › Developer › Edit Config opens `claude_desktop_config.json`; restart Claude Desktop afterwards). **Cursor** takes the same entry in `~/.cursor/mcp.json`, and **Antigravity** in its `mcp_config.json`.

```json
{
  "mcpServers": {
    "graphicad": {
      "command": "npx",
      "args": ["-y", "@graphicad/mcp"],
      "env": { "GC_URL": "https://cad.example.com", "GC_TOKEN": "gcp_your_token" }
    }
  }
}
```

Without an MCP client, a script can drive the same server with the MCP SDK: [`examples/mcp/local-build.mjs`](../examples/mcp/local-build.mjs) builds a domed disc and a sheet-metal lid and checks their volumes, with no model involved.

`npx -y @graphicad/mcp --list-tools` prints every tool (and whether it changes documents), `--describe <tool>` one tool's full input schema with a one-line example call (`--list-tools --schemas` for all of them), `--catalog` the feature kinds. The tab a tool works on is always `tab` (older spellings such as `studio` and `assembly` still work; see packages/mcp/README.md). In a checkout of this repository, `node packages/mcp/bin/graphicad-mcp.mjs` runs the same server from source.

### A shorter tool list (`--tools everyday`)

An MCP client sends the server's whole tool list to its model on every step of its work. The full list is 322 tools, about 750 KB of JSON Schema (~187k tokens), which by itself puts every request in a model's long-prompt price tier.

`--tools everyday` (or `GC_MCP_TOOLS=everyday`) lists 30 tools instead, about 82 KB (~20k tokens):

- the 27 tools most modelling uses (documents and tabs, reading the model, sketches, extrude, revolve, fillet, chamfer, shell, patterns, mirror, boolean, variables, undo, export), in a compact form;
- `search_tools` (find any other tool by what it does), `tool_schema` (its full parameters) and `use_tool` (call it). Every tool still exists and runs through the same checks; a client that calls an unlisted tool by its own name is served too.

```json
{ "command": "npx", "args": ["-y", "@graphicad/mcp", "--tools", "everyday"], "env": { "GC_URL": "https://cad.example.com", "GC_TOKEN": "gcp_your_token" } }
```

Hosted: add `?tools=everyday` to the endpoint (`https://<server>/api/mcp?tools=everyday`), or set `GC_MCP_TOOLS=everyday` on the server to make it the default (`?tools=all` then asks for the full list). The default is `all`, as before.

## 4. Try it

Ask your agent, for example:

- "In GraphiCAD, make a 60 × 40 × 8 mm plate with four M5 clearance holes 6 mm from the corners and 2 mm fillets on the vertical edges. What does it weigh in aluminium 6061?"
- "Open my document *Bracket*, put the width in a variable and make a configuration with width 80."
- "Make a 1.5 mm sheet-metal lid, 120 × 80, with 15 mm flanges, and show me its flat pattern size."

## 5. Security

- **A token is you.** It can do whatever your account can, in every document you can open. Keep it out of repositories, chat logs and shared config files; use environment variables or your client's secret storage.
- **Least privilege.** Make one token per client and machine, with an expiry. Give an agent access through document roles: share a document as *viewer* or *commenter* and the agent can read it but not change it, through either path. Documents you cannot open are invisible to it (not found).
- **Revocation.** Revoke a token in Account settings and every client using it loses access at once; hosted sessions are re-checked on every request. Revoking also shows in the audit log (`api_token.revoke`).
- **Audit.** Each tool call through the hosted endpoint is in your organisation's audit log as `mcp.tool_call`, with the user, tool, document and session; the server log names the user and tool as well. Changes appear in document history like any other edit.
- **Only tokens.** The hosted endpoint takes `Authorization: Bearer` personal access tokens only, never your browser session, and refuses browser requests from other sites (Origin check). Requests are rate-limited per user (600 a minute by default).
- **Files.** The hosted endpoint never reads or writes files on the server for a tool; the local server reads and writes files where you run it, as your user.

## 6. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| 401, `WWW-Authenticate: Bearer … invalid_token` | The token is wrong, expired or revoked: make a new one. The endpoint takes personal access tokens (`gcp_…`) only, as `Authorization: Bearer gcp_…`. |
| 404 on `/api/mcp` | The administrator turned the endpoint off (`gc-server --disable-mcp`); `/api/health` shows `"mcp": false`. Use the local setup. |
| 404 "Session not found" mid-conversation | The session expired (30 minutes idle), the server restarted, or the request reached another node. Clients start a new session; reconnect if yours does not. |
| 403 on `/api/mcp` | A browser-based client on another site: its Origin is not allowed. Ask the administrator to add it to `--allowed-origins`. |
| 429 | More than the per-user limit in a minute; wait for `Retry-After` seconds. |
| 503 `mcp_unavailable` | The server could not start its MCP service (Node.js missing or too old, or the script not found); the message says which. See "For administrators". |
| The Claude API cannot connect | Anthropic's servers must reach your server over public HTTPS with a valid certificate. For a server on a private network, use the local setup. |
| A tool says the hosted endpoint cannot read or write files | Give a public link to `import_url` (STEP, IGES, STL or DXF, up to 150 MB; a GitHub file page works), or upload files in the app (or attach them to the AI chat) and use `import_attachment`; export from the app's Export menu; or use the local setup. |
| "You have viewer access to this document" | Your role on that document is viewer or commenter. Ask an editor to change it. |
| `npx` cannot find `@graphicad/mcp` | Check Node.js (`node --version`, 20.10+) and your npm registry; offline sites install the tarball from the air-gap bundle: `npm install -g ./graphicad-mcp-<version>.tgz`, then run `graphicad-mcp`. |
| Claude Desktop shows no tools | Check the JSON (one `mcpServers` object), restart Claude Desktop, and read its MCP log (Settings › Developer). |
| The local server says `GC_TOKEN is not set` | The client did not pass the environment: put `GC_URL` and `GC_TOKEN` under `env` in its config. |

## 7. For administrators

The hosted endpoint is on by default. gc-server runs the tools in a Node.js sidecar (the same `@graphicad/mcp` package users install), started on the first `/api/mcp` request and restarted if it stops; it calls the server's API with each caller's own token, so document permissions and org policy apply exactly as in the app. The design is in [ADR 0011](adr/0011-hosted-mcp-endpoint.md).

| Flag | Env | Default | |
|---|---|---|---|
| `--disable-mcp` | `GC_DISABLE_MCP` | off | turn the endpoint off (404) |
| `--mcp-node` | `GC_MCP_NODE` | `node` | Node.js 20.10+ |
| `--mcp-script` | `GC_MCP_SCRIPT` | found | `graphicad-mcp.mjs` from `@graphicad/mcp` (the Docker image sets it) |
| `--mcp-upstream` | `GC_MCP_UPSTREAM` | none | use a sidecar run separately (`graphicad-mcp --http --host 0.0.0.0 --port 8790` with `GC_URL` and `GC_MCP_KEY`) |
| `--mcp-key` | `GC_MCP_KEY` | random | the shared secret with `--mcp-upstream` |
| `--mcp-rate-per-min` | `GC_MCP_RATE_PER_MIN` | 600 | requests per user per minute |

- **Docker and Helm** ship Node.js and the package; nothing else to install. Helm: `--set mcp.enabled=false` turns the endpoint off, `mcp.ratePerMin` sets the limit. Docker Compose: `GRAPHICAD_DISABLE_MCP=true`.
- **Reverse proxies** must not buffer `/api/mcp` responses (they are event streams; gc-server sends `X-Accel-Buffering: no`) and must allow long reads; the chart's ingress annotations already do.
- **Several nodes:** MCP sessions live in the node that opened them. Route `/api/mcp` by the `Mcp-Session-Id` header (for ingress-nginx: `nginx.ingress.kubernetes.io/upstream-hash-by: "$http_mcp_session_id"` on an Ingress for that path); otherwise a client whose request lands on another node gets 404 and starts a new session.
- **Logs:** `gc_server::mcp` lines show the sidecar starting, sessions opening and closing by user, and each tool call (`MCP tool call user=… tool=… document=…`).
- **Air-gapped sites:** the bundle from `deploy/airgap/make-bundle.sh` contains `graphicad-mcp-<version>.tgz` for workstations (it needs `@modelcontextprotocol/sdk` from your npm mirror); the server image needs nothing from the network.

## 8. For maintainers: publishing `@graphicad/mcp`

The package is built from `packages/mcp` into `packages/mcp/dist`: one bundle with `@graphicad/ai-core`, the gc_wasm bindings and its WASM files, a manifest with no `workspace:` references and one dependency (`@modelcontextprotocol/sdk`), the Apache-2.0 `LICENSE`, `NOTICE` and `THIRD_PARTY_NOTICES.md`.

```bash
pnpm install && node tools/build-wasm.mjs       # writes packages/wasm/pkg and its build-info.json
pnpm --filter @graphicad/mcp build               # packages/mcp/dist
cd packages/mcp/dist && npm pack --dry-run       # check the file list
npm publish --access public                      # from packages/mcp/dist, never from packages/mcp
```

The build refuses a `packages/wasm/pkg` that is older than the checkout (the same check as `graphicad-mcp` at startup) and copies `build-info.json` into `dist/wasm/`, so the published server can still tell that its `.wasm` is the file that was stamped.

Prerequisites: an npm account in the `graphicad` organisation with publish rights on the `@graphicad` scope (create the org at npmjs.com if it does not exist), `npm login`, and two-factor authentication: with 2FA for writes, `npm publish` asks for a one-time code (or pass `--otp <code>`); for CI, a granular automation token with publish access to `@graphicad/mcp`. Bump `version` in `packages/mcp/package.json` (and `VERSION` in `src/version.ts`; the build refuses a mismatch) before each release. `npm publish` in `packages/mcp` itself is blocked by a `prepublishOnly` script, because that manifest has workspace dependencies.
