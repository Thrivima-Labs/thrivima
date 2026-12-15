// CI-safe checks of the MCP examples: no API key, no GraphiCAD server.
// - local-build.mjs --dry-run starts the repository's MCP server and finds every tool it uses;
// - remote-agent.mjs and remote_agent.py print their request with --dry-run (token redacted), and run end to end
//   against a stand-in Messages API (test/fake-anthropic.mjs) that checks the MCP connector request;
// - with GC_URL and GC_TOKEN set, local-build.mjs also builds its parts on that server.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeAnthropic } from "./fake-anthropic.mjs";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoMcp = join(here, "../../packages/mcp/bin/graphicad-mcp.mjs");
const python = process.env.PYTHON ?? "python3";
const run = (cmd, args, env = {}) => spawnSync(cmd, args, { cwd: here, env: { ...process.env, ...env }, encoding: "utf8", timeout: 120_000 });
const hasPython = spawnSync(python, ["--version"]).status === 0;
const hasPythonSdk = hasPython && spawnSync(python, ["-c", "import anthropic"]).status === 0;

test("example 1 (local, stdio): the tools it uses exist", () => {
  const r = run(process.execPath, ["local-build.mjs", "--dry-run"], { GRAPHICAD_MCP_COMMAND: `${process.execPath} ${repoMcp}` });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.ok(out.tools > 150, `tools: ${out.tools}`);
  assert.ok(out.uses.includes("add_dome") && out.uses.includes("add_flange"));
});

test("example 1 against a live server (GC_URL, GC_TOKEN)", { skip: !(process.env.GC_URL && process.env.GC_TOKEN) && "set GC_URL and GC_TOKEN to run" }, () => {
  const r = run(process.execPath, ["local-build.mjs"], { GRAPHICAD_MCP_COMMAND: `${process.execPath} ${repoMcp}` });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
  assert.ok(out.dome.error_pct < 1 && out.lid.bends === 4, r.stdout);
});

function checkRequest(body, token) {
  assert.equal(body.model, "claude-opus-5-5");
  assert.deepEqual(body.mcp_servers, [{ type: "url", name: "graphicad", url: "https://cad.example.com/api/mcp", authorization_token: token }]);
  assert.equal(body.tools[0].type, "mcp_toolset");
  assert.equal(body.tools[0].mcp_server_name, "graphicad");
  assert.equal(body.tools[0].default_config.enabled, false);
  assert.equal(body.tools[0].configs.add_extrude.enabled, true);
  assert.deepEqual(body.thinking, { type: "adaptive" });
}

test("example 2 (remote, Claude API, Node): --dry-run prints the request without the token", () => {
  const r = run(process.execPath, ["remote-agent.mjs", "--dry-run"], { GC_URL: "https://cad.example.com", GC_TOKEN: "gcp_secret" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes("gcp_secret"));
  const body = JSON.parse(r.stdout);
  checkRequest(body, "<GC_TOKEN, redacted>");
  assert.deepEqual(body.betas, ["mcp-client-2025-11-20", "server-side-fallback-2026-07-01"]);
});

test("example 2 runs to the end against a stand-in Messages API, resuming after pause_turn", async () => {
  const fake = await startFakeAnthropic();
  try {
    const r = await new Promise((resolve) => {
      const env = { ...process.env, GC_URL: "https://cad.example.com", GC_TOKEN: "gcp_t", ANTHROPIC_API_KEY: "test-key", ANTHROPIC_BASE_URL: fake.url };
      import("node:child_process").then(({ execFile }) => execFile(process.execPath, ["remote-agent.mjs"], { cwd: here, env }, (err, stdout, stderr) => resolve({ err, stdout, stderr })));
    });
    assert.equal(r.err, null, r.stderr);
    assert.equal(fake.requests.length, 2, "one request, then one more after pause_turn");
    const [first, second] = fake.requests;
    checkRequest(first.body, "gcp_t");
    assert.match(first.headers["anthropic-beta"], /mcp-client-2025-11-20/);
    assert.equal(first.body.fallbacks, "default");
    assert.equal(second.body.messages.at(-1).role, "assistant", "the paused turn is sent back as it is");
    assert.match(r.stdout, /→ create_document/);
    assert.match(r.stdout, /✓ \{"ok":true,"parts"/);
    const last = JSON.parse(r.stdout.trim().split("\n").at(-1));
    assert.equal(last.volume_mm3, 18571.15);
    assert.equal(last.stop_reason, "end_turn");
  } finally {
    await fake.close();
  }
});

test("example 3 (remote, Claude API, Python): --dry-run", { skip: !hasPython && "no python3" }, () => {
  const r = run(python, ["remote_agent.py", "--dry-run"], { GC_URL: "https://cad.example.com", GC_TOKEN: "gcp_secret" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes("gcp_secret"));
  checkRequest(JSON.parse(r.stdout), "<GC_TOKEN, redacted>");
});

test("example 3 runs to the end against a stand-in Messages API", { skip: !hasPythonSdk && "pip install anthropic (or set PYTHON) to run" }, async () => {
  const fake = await startFakeAnthropic();
  try {
    const r = await new Promise((resolve) => {
      const env = { ...process.env, GC_URL: "https://cad.example.com", GC_TOKEN: "gcp_t", ANTHROPIC_API_KEY: "test-key", ANTHROPIC_BASE_URL: fake.url };
      import("node:child_process").then(({ execFile }) => execFile(python, ["remote_agent.py"], { cwd: here, env }, (err, stdout, stderr) => resolve({ err, stdout, stderr })));
    });
    assert.equal(r.err, null, r.stderr);
    assert.equal(fake.requests.length, 2);
    checkRequest(fake.requests[0].body, "gcp_t");
    const last = JSON.parse(r.stdout.trim().split("\n").at(-1));
    assert.equal(last.volume_mm3, 18571.15);
  } finally {
    await fake.close();
  }
});

test("the examples ship no keys", () => {
  for (const f of ["local-build.mjs", "remote-agent.mjs", "remote_agent.py"]) {
    assert.ok(existsSync(join(here, f)));
    const r = run("grep", ["-E", "sk-ant-[A-Za-z0-9]{8}|gcp_[0-9a-f]{16}", f]);
    assert.notEqual(r.status, 0, `${f} contains something that looks like a key`);
  }
});
