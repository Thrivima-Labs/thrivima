/**
 * Update notifications (src/updates.mjs): versions, the GitHub check, the
 * checker's skip and remind-later behaviour, the gateway's update routes, and
 * that the app and the download page point at the same releases.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopGateway } from "../src/gateway.mjs";
import { compareVersions, fetchNewerRelease, installerFor, RELEASES_REPO, UpdateChecker, versionFromTag } from "../src/updates.mjs";

const REPO = "Thrivima-Labs/thrivima";

function release({ tag = "desktop-v0.2.0", assets = ["Thrivima-mac-arm64.dmg", "Thrivima-linux-amd64.deb"], draft = false, prerelease = false } = {}) {
  return {
    tag_name: tag,
    draft,
    prerelease,
    body: "## What's new\n\n- **Faster** sketches",
    html_url: `https://github.com/${REPO}/releases/tag/${tag}`,
    published_at: "2026-12-20T10:00:00Z",
    assets: assets.map((name) => ({ name })),
  };
}

function fakeFetch(respond) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const r = respond(url);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  };
  impl.calls = calls;
  return impl;
}

function memoryPrefs(initial = {}) {
  let p = { auto: true, skipped: null, lastCheckedAt: null, ...initial };
  return { get: () => p, set: (patch) => (p = { ...p, ...patch }) };
}

test("tags and versions", () => {
  assert.equal(versionFromTag("desktop-v0.2.0"), "0.2.0");
  assert.equal(versionFromTag("v1.10.3"), "1.10.3");
  assert.equal(versionFromTag("0.3.0-rc.1"), "0.3.0-rc.1");
  assert.equal(versionFromTag("server-v1.0.0"), null);
  assert.equal(versionFromTag("latest"), null);
  assert.equal(compareVersions("0.2.0", "0.1.9"), 1);
  assert.equal(compareVersions("0.10.0", "0.9.0"), 1);
  assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
  assert.equal(compareVersions("0.2.0-rc.1", "0.2.0"), -1);
  assert.equal(compareVersions("0.2.0", "0.2.0-rc.1"), 1);
});

test("the installer for each computer is one the desktop build makes", () => {
  const cfg = JSON.parse(readFileSync(new URL("../electron-builder.json", import.meta.url), "utf8"));
  const name = (pattern, arch, ext) => pattern.replace("${productName}", cfg.productName).replace("${arch}", arch).replace("${ext}", ext);
  assert.equal(installerFor("darwin", "arm64"), name(cfg.mac.artifactName, "arm64", "dmg"));
  assert.equal(installerFor("darwin", "x64"), name(cfg.mac.artifactName, "x64", "dmg"));
  assert.equal(installerFor("win32", "x64"), name(cfg.win.artifactName, "x64", "exe"));
  assert.equal(installerFor("linux", "x64", { APPIMAGE: "/home/me/Thrivima.AppImage" }), name(cfg.linux.artifactName, "x86_64", "AppImage"));
  assert.equal(installerFor("linux", "x64", {}), name(cfg.linux.artifactName, "amd64", "deb"));
  assert.equal(installerFor("linux", "arm64", {}), null);
});

test("the app and the download page point at the same releases", () => {
  const desktopPagePath = new URL("../../cloud/web/site/desktop.ts", import.meta.url);
  if (!existsSync(desktopPagePath)) return;
  const page = readFileSync(desktopPagePath, "utf8");
  const m = /export const DESKTOP_RELEASES_REPO: string \| null = (null|"[^"]+");/.exec(page);
  assert.ok(m, "DESKTOP_RELEASES_REPO not found in desktop.ts");
  assert.equal(RELEASES_REPO, JSON.parse(m[1]));
});

test("a newer release is offered with this computer's installer", async () => {
  const f = fakeFetch(() => ({ status: 200, body: release() }));
  const found = await fetchNewerRelease({ repo: REPO, currentVersion: "0.1.0", installer: "Thrivima-mac-arm64.dmg", fetchImpl: f });
  assert.equal(found.version, "0.2.0");
  assert.equal(found.downloadUrl, `https://github.com/${REPO}/releases/latest/download/Thrivima-mac-arm64.dmg`);
  assert.match(found.releaseUrl, /releases\/tag\/desktop-v0\.2\.0$/);
  assert.equal(f.calls[0].url, `https://api.github.com/repos/${REPO}/releases/latest`);
  // The one request carries no identifiers: only what GitHub's API needs.
  assert.deepEqual(Object.keys(f.calls[0].init.headers).sort(), ["accept", "user-agent"]);
});

test("nothing is offered when there is nothing newer for this computer", async () => {
  const check = (body, status = 200, installer = "Thrivima-mac-arm64.dmg") =>
    fetchNewerRelease({ repo: REPO, currentVersion: "0.2.0", installer, fetchImpl: fakeFetch(() => ({ status, body })) });
  assert.equal(await check(release({ tag: "desktop-v0.2.0" })), null, "same version");
  assert.equal(await check(release({ tag: "desktop-v0.1.5" })), null, "older");
  assert.equal(await check(release({ tag: "desktop-v0.3.0", prerelease: true })), null, "pre-release");
  assert.equal(await check(release({ tag: "desktop-v0.3.0", draft: true })), null, "draft");
  assert.equal(await check(release({ tag: "server-v9.0.0" })), null, "not a desktop release");
  assert.equal(await check(release({ tag: "desktop-v0.3.0" }), 200, "Thrivima-Setup-win-x64.exe"), null, "no installer for this computer");
  assert.equal(await check({}, 404), null, "no release yet");
  await assert.rejects(check({}, 403), /403/, "rate limited: the checker reports a failed check");
});

test("the checker notifies once per version, and honours skip and remind-later", async () => {
  let tag = "desktop-v0.2.0";
  const f = fakeFetch(() => ({ status: 200, body: release({ tag }) }));
  const prefs = memoryPrefs();
  const seen = [];
  let changes = 0;
  const c = new UpdateChecker({ currentVersion: "0.1.0", repo: REPO, installer: "Thrivima-linux-amd64.deb", prefs, fetchImpl: f, onNew: (r) => seen.push(r.version), onChange: () => changes++ });

  assert.equal(await c.check(), "available");
  assert.equal(await c.check(), "available");
  assert.deepEqual(seen, ["0.2.0"], "one notification for one version");
  assert.equal(c.snapshot().prompt, true);
  assert.equal(c.snapshot().available.version, "0.2.0");
  assert.ok(prefs.get().lastCheckedAt > 0);
  assert.ok(changes >= 4);

  c.later();
  assert.equal(c.snapshot().prompt, false, "remind me later hides the pill");
  assert.equal(await c.check({ manual: true }), "available");
  assert.equal(c.snapshot().prompt, true, "checking by hand brings it back");

  c.skip();
  assert.equal(prefs.get().skipped, "0.2.0");
  assert.equal(c.snapshot().prompt, false, "a skipped version is not offered");

  tag = "desktop-v0.3.0";
  assert.equal(await c.check(), "available");
  assert.deepEqual(seen, ["0.2.0", "0.3.0"], "a newer version than the skipped one is offered");
  assert.equal(c.snapshot().prompt, true);
});

test("a skipped version found by the daily check does not notify", async () => {
  const seen = [];
  const c = new UpdateChecker({
    currentVersion: "0.1.0",
    repo: REPO,
    installer: "Thrivima-linux-amd64.deb",
    prefs: memoryPrefs({ skipped: "0.2.0" }),
    fetchImpl: fakeFetch(() => ({ status: 200, body: release() })),
    onNew: (r) => seen.push(r.version),
  });
  assert.equal(await c.check(), "available");
  assert.deepEqual(seen, []);
  assert.equal(c.snapshot().prompt, false);
});

test("a failed check stays quiet, and without a repository nothing runs", async () => {
  const c = new UpdateChecker({ currentVersion: "0.1.0", repo: REPO, prefs: memoryPrefs(), fetchImpl: async () => { throw new Error("offline"); } });
  assert.equal(await c.check(), "failed");
  assert.equal(c.lastError, "offline");
  assert.equal(c.snapshot().available, null);

  let fetched = false;
  const off = new UpdateChecker({ currentVersion: "0.1.0", repo: null, prefs: memoryPrefs(), fetchImpl: async () => { fetched = true; } });
  assert.equal(off.configured, false);
  assert.equal(off.autoEnabled, false);
  off.start();
  assert.equal(await off.check({ manual: true }), "unconfigured");
  assert.equal(fetched, false);
  assert.equal(new UpdateChecker({ currentVersion: "0.1.0", repo: REPO, prefs: memoryPrefs(), packaged: false }).autoEnabled, false, "development builds never check by themselves");
  assert.equal(new UpdateChecker({ currentVersion: "0.1.0", repo: REPO, prefs: memoryPrefs({ auto: false }) }).autoEnabled, false, "turned off in the Help menu");
});

function post(port, path, headers) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "POST", headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, body: body ? JSON.parse(body) : null }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("the gateway reports the update and takes the overlay's actions, only from the app", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "thrivima-upd-"));
  writeFileSync(join(dir, "index.html"), "<html><body>app</body></html>");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const updates = new UpdateChecker({ currentVersion: "0.1.0", repo: REPO, installer: "Thrivima-linux-amd64.deb", prefs: memoryPrefs(), fetchImpl: fakeFetch(() => ({ status: 200, body: release() })) });
  await updates.check();
  let prompted = 0;
  const configStore = { state: { cloud: null, lastCloudUrl: "https://thrivima.com" }, activeMode: () => "local", getLinks: () => null, isAutoSync: () => true, dataDir: dir };
  const syncEngine = { syncing: false, lastSummary: null, lastError: null };
  const gw = new DesktopGateway({ configStore, localSidecar: { origin: () => "http://127.0.0.1:9", token: () => "t" }, syncEngine, updates, onUpdatePrompt: () => prompted++, webDist: dir });
  await gw.start();
  t.after(() => gw.stop());
  const host = `127.0.0.1:${gw.port}`;
  const ok = { host, cookie: gw.sessionCookie(), "x-thrivima-desktop-nonce": gw.desktopNonce };

  assert.equal((await post(gw.port, "/__desktop/api/update/prompt", { host })).status, 403, "pages elsewhere cannot");
  const r = await post(gw.port, "/__desktop/api/update/prompt", ok);
  assert.equal(r.status, 200);
  assert.equal(prompted, 1);
  assert.equal(r.body.status.update.available.version, "0.2.0");
  assert.equal(r.body.status.update.prompt, true);
  const later = await post(gw.port, "/__desktop/api/update/later", ok);
  assert.equal(later.body.status.update.prompt, false);
  assert.equal((await post(gw.port, "/__desktop/api/update/unknown", ok)).status, 404);
});
