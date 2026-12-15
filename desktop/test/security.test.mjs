/**
 * The desktop gateway answers only the app's own windows, sign-in links only
 * reach HTTPS servers, and the cloud token is sealed on disk. Runs without a
 * gc-server binary: every refusal happens before anything is proxied.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { DesktopConfigStore, linkServerUrl } from "../src/config.mjs";
import { DesktopGateway } from "../src/gateway.mjs";

function get(port, path, headers) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
}

async function startGateway(t) {
  const dir = mkdtempSync(join(tmpdir(), "thrivima-gw-"));
  writeFileSync(join(dir, "index.html"), "<html><body>app</body></html>");
  const configStore = { state: { cloud: null, lastCloudUrl: "https://thrivima.com" }, activeMode: () => "local" };
  const localSidecar = {
    origin: () => "http://127.0.0.1:9",
    token: () => "local-token",
    ensureLocalSession: async () => "local-token",
  };
  const gateway = new DesktopGateway({ configStore, localSidecar, syncEngine: {}, webDist: dir });
  await gateway.start();
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return gateway;
}

test("the gateway serves its own windows", async (t) => {
  const gw = await startGateway(t);
  const host = `127.0.0.1:${gw.port}`;
  assert.equal(await get(gw.port, "/", { host, cookie: gw.sessionCookie() }), 200);
  assert.equal(
    await get(gw.port, "/", { host: `localhost:${gw.port}`, cookie: `other=1; ${gw.sessionCookie()}`, origin: gw.origin() }),
    200,
  );
});

test("the gateway refuses pages in the user's ordinary browser", async (t) => {
  const gw = await startGateway(t);
  const host = `127.0.0.1:${gw.port}`;
  // No cookie: a page elsewhere sending a no-cors request, or another program.
  assert.equal(await get(gw.port, "/api/documents", { host }), 403);
  assert.equal(await get(gw.port, "/__desktop/overlay.js", { host }), 403);
  // Wrong cookie.
  assert.equal(await get(gw.port, "/api/documents", { host, cookie: "thrivima_desktop=guess" }), 403);
  // DNS rebinding: a hostile name pointed at 127.0.0.1 keeps its own Host.
  assert.equal(await get(gw.port, "/api/documents", { host: `evil.example:${gw.port}`, cookie: gw.sessionCookie() }), 403);
  // A foreign Origin, even with the cookie.
  assert.equal(
    await get(gw.port, "/api/documents", { host, cookie: gw.sessionCookie(), origin: "https://evil.example" }),
    403,
  );
  assert.equal(await get(gw.port, "/api/documents", { host, cookie: gw.sessionCookie(), origin: "null" }), 403);
});

test("the gateway refuses WebSockets without the cookie", async (t) => {
  const gw = await startGateway(t);
  const status = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${gw.port}/api/ws/documents/x/branches/main`, {
      headers: { origin: "https://evil.example" },
    });
    ws.on("unexpected-response", (_req, res) => resolve(res.statusCode));
    ws.on("open", () => resolve("open"));
    ws.on("error", () => resolve("error"));
  });
  assert.equal(status, 403);
});

test("sign-in links only reach HTTPS servers", () => {
  assert.equal(linkServerUrl("https://thrivima.com/"), "https://thrivima.com");
  assert.equal(linkServerUrl("cad.example.com"), "https://cad.example.com");
  assert.equal(linkServerUrl("http://cad.example.com"), null);
  assert.equal(linkServerUrl("http://192.168.1.10:8080"), null);
  assert.equal(linkServerUrl("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
  assert.equal(linkServerUrl("http://localhost:8080"), "http://localhost:8080");
  assert.equal(linkServerUrl("javascript:alert(1)"), null);
});

test("the cloud token is sealed on disk", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "thrivima-cfg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const protector = {
    encrypt: (s) => Buffer.from([...s].reverse().join("")).toString("base64"),
    decrypt: (b) => [...Buffer.from(b, "base64").toString()].reverse().join(""),
  };
  const store = new DesktopConfigStore(dir, { protector });
  store.setCloudSession({ url: "https://thrivima.com", token: "gcp_secret_token", user: { id: "u1" } });
  assert.equal(store.state.cloud.token, "gcp_secret_token");
  const onDisk = readFileSync(join(dir, "desktop-state.json"), "utf8");
  assert.ok(!onDisk.includes("gcp_secret_token"));
  assert.ok(onDisk.includes("keychain:v1:"));

  // A later run with the same keychain reads it back.
  assert.equal(new DesktopConfigStore(dir, { protector }).state.cloud.token, "gcp_secret_token");
  // A run whose keychain cannot open it signs out of the cloud instead.
  assert.equal(new DesktopConfigStore(dir).state.cloud, null);
});

test("a token saved in plain text by an earlier version gets sealed", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "thrivima-cfg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  new DesktopConfigStore(dir).setCloudSession({ url: "https://thrivima.com", token: "gcp_old_plain", user: { id: "u1" } });
  assert.ok(readFileSync(join(dir, "desktop-state.json"), "utf8").includes("gcp_old_plain"));
  const protector = { encrypt: (s) => Buffer.from(s).toString("base64"), decrypt: (b) => Buffer.from(b, "base64").toString() };
  const store = new DesktopConfigStore(dir, { protector });
  assert.equal(store.state.cloud.token, "gcp_old_plain");
  assert.ok(!readFileSync(join(dir, "desktop-state.json"), "utf8").includes("gcp_old_plain"));
});
