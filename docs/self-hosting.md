# Running Thrivima on Your Own Machine

Thrivima runs locally in Docker (or directly from source, or inside the [Thrivima Desktop](../desktop/README.md) app) with full parametric B-rep geometry (OCCT), Sketcher, OpenSCAD, Assemblies, Drawings, BOM, CAM, FEA, Generative Design, MCP, and BYOK AI.

## Local Server with Docker in 2 Minutes

```sh
# once: OCCT 7.9.3, the geometry kernel, built from source (about 20 minutes)
docker build -f deploy/docker/occt.Dockerfile -t graphicad-occt:7.9.3-p1 deploy/docker
docker compose -f deploy/docker/docker-compose.yml up -d
# open http://localhost:8080 — the first account registered becomes the owner
```

### HTTPS

To run behind Caddy with automatic HTTPS:

```sh
GRAPHICAD_DOMAIN=cad.example.com GRAPHICAD_PUBLIC_URL=https://cad.example.com \
  GRAPHICAD_TRUST_PROXY=true GRAPHICAD_BIND=127.0.0.1 \
  docker compose -f deploy/docker/docker-compose.yml --profile tls up -d
```

Behind Caddy (or any reverse proxy), turn on `GC_TRUST_PROXY` (`GRAPHICAD_TRUST_PROXY` here) so rate limits and the audit log see each visitor's address rather than the proxy's. The server only believes `X-Forwarded-For` from `GC_TRUSTED_PROXIES` (default: loopback and private networks) and ignores anything a client wrote itself.

Keep the server's own port off the internet: `GRAPHICAD_BIND=127.0.0.1` publishes it on the host's loopback only, while Caddy reaches it over the Compose network.

### Data and Backups

- Everything lives in the `graphicad-data` volume: the SQLite database and the geometry caches.
- To back up, snapshot the volume, or run `sqlite3 /data/graphicad.db ".backup /backup/graphicad.db"` inside the container.

### Email

Without email settings the server sends nothing: a "Forgot password?" link is written to the server log, and invitations are shared by their sign-up link. To email password resets, @mentions and invitations, use either Resend or any SMTP server.

**Resend** (two settings):

1. In Resend, add your domain and create the DNS records it shows (SPF and DKIM), then wait until the domain shows as verified.
2. Create an API key with sending access.
3. Give the server the key and a sender on that domain, then restart it:

   ```sh
   GRAPHICAD_RESEND_API_KEY=re_… GRAPHICAD_MAIL_FROM="Thrivima <noreply@cad.example.com>" \
     docker compose -f deploy/docker/docker-compose.yml up -d
   ```

   Outside Docker the variables are `GC_RESEND_API_KEY` and `GC_MAIL_FROM`.

**SMTP:** set `GC_SMTP_URL` (e.g. `smtps://user:password@smtp.example.com`) and `GC_MAIL_FROM` instead. Not both.

The startup log prints `outgoing email` as `Resend, from …`, `SMTP, from …`, or `off`.

### AI Keys (BYOK)

Bring your own API keys for Gemini, Anthropic, OpenAI, OpenRouter, or a local OpenAI-compatible server (such as Ollama or vLLM — pass `--ai-allow-private-hosts` / `GC_AI_ALLOW_PRIVATE_HOSTS=true` for LAN models). Saved provider keys are sealed at rest with `GC_AI_MASTER_KEY` (or a key derived from `GC_SECRET_KEY`).

## AI Agents (MCP)

Every install serves GraphiCAD's MCP tools at `http://localhost:8080/api/mcp`, for Claude Code, Cursor, the Claude API and other MCP clients, authenticated with users' personal access tokens and limited to what each user may do ([docs/mcp.md](mcp.md)).

- The image ships Node.js 22 and the `@graphicad/mcp` package; `gc-server` starts it on the first request. Outside the image, install Node.js 20.10+ and point `GC_MCP_SCRIPT` at `graphicad-mcp.mjs` from the package.
- Turn it off with `GC_DISABLE_MCP=true` (Compose: `GRAPHICAD_DISABLE_MCP=true`). `GC_MCP_RATE_PER_MIN` sets the per-user limit (600 a minute).
- Proxies in front must not buffer `/api/mcp` (event streams) and must allow long reads, like WebSockets.
- Tool calls are recorded in the audit log as `mcp.tool_call`, with the user and tool.

## Licensing Notes

The image contains Open CASCADE (OCCT) 7.9.3, LGPL-2.1 with the OCCT exception (the licence texts are in `/opt/occt/share/licenses`). It is dynamically linked: the `libTK*.so` files in `/opt/occt/lib` can be replaced. It is built unmodified from the `V7_9_3` tag of https://github.com/Open-Cascade-SAS/OCCT (`deploy/docker/occt.Dockerfile`).
