# GraphiCAD MCP examples

Three ways to build CAD in GraphiCAD from code or from a model, through the same MCP tools the app's assistant uses. [docs/mcp.md](../../docs/mcp.md) explains the setup.

| Example | Path | Model | Needs |
|---|---|---|---|
| [`local-build.mjs`](local-build.mjs) | Local: `npx graphicad-mcp` over stdio | none (deterministic CAD as code) | a GraphiCAD server and a personal access token |
| [`remote-agent.mjs`](remote-agent.mjs) | Remote: the server's `/api/mcp`, through the Claude API's MCP connector | `claude-opus-5-5` | **an Anthropic API key**, and a server reachable over public HTTPS |
| [`remote_agent.py`](remote_agent.py) | The same in Python | `claude-opus-5-5` | **an Anthropic API key**, and a server reachable over public HTTPS |

Never commit tokens or keys: pass them in the environment.

## 1. CAD as code, locally

```sh
npm install @graphicad/mcp @modelcontextprotocol/sdk
GC_URL=https://cad.example.com GC_TOKEN=gcp_… node local-build.mjs
```

It makes a document with a domed disc (checked against πr²t + πh(3r² + h²)/6) and a sheet-metal lid with four flanges, and prints their volumes, the lid's bend count and its flat size. `--dry-run` only starts the MCP server and checks that the tools it uses exist.

## 2 and 3. Claude through the hosted endpoint

```sh
npm install @anthropic-ai/sdk             # or: pip install anthropic
export GC_URL=https://cad.example.com GC_TOKEN=gcp_… ANTHROPIC_API_KEY=sk-ant-…
node remote-agent.mjs                      # or: python remote_agent.py
node remote-agent.mjs "Model a 30 mm cube with a 10 mm hole through it, then give me its volume."
```

The request names your server's MCP endpoint and your token (`mcp_servers: [{ type: "url", url: "<GC_URL>/api/mcp", authorization_token: GC_TOKEN }]`, with the `mcp-client-2025-11-20` beta). Anthropic's API makes the MCP connection, so the endpoint must be reachable from the internet over HTTPS; for a server on your own network, use example 1's local path with an MCP client on your machine instead.

By default the scripts offer Claude the ~20 modelling tools a part needs (smaller, cheaper requests); `--all-tools` offers all of them. They turn on server-side refusal fallback (`fallbacks: "default"`), so a declined request is retried on a fallback model; remove those two lines to turn it off. `--dry-run` prints the request with the token redacted and calls nothing.

## Tests

`pnpm --filter @graphicad/examples-mcp test` (or `npm test` here) runs every example without a key or a server: example 1 with `--dry-run` against the repository's MCP server, and examples 2 and 3 against a stand-in Messages API (`test/fake-anthropic.mjs`, via `ANTHROPIC_BASE_URL`) that checks the MCP connector request and answers with a canned stream, including a `pause_turn`. With `GC_URL` and `GC_TOKEN` set, example 1 also runs for real. Example 3's full run needs `pip install anthropic` (or `PYTHON=/path/to/venv/python`).
