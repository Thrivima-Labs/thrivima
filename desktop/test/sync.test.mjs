/**
 * End-to-end integration test for Thrivima Desktop:
 *  1. Boots Local `gc-server` sidecar + Desktop Gateway in default Local Mode
 *  2. Creates a local CAD document + applies parametric ops + verifies OCCT regeneration
 *  3. Boots a second real `gc-server` acting as Thrivima Cloud with an existing Cloud document
 *  4. Signs in to the Cloud account through the Desktop Gateway (`/__desktop/api/cloud/login`)
 *  5. Verifies bidirectional sync (local doc pushed to Cloud, cloud doc pulled locally),
 *     live Cloud WebSocket collaboration proxy, incremental offline->online op sync,
 *     and clean sign-out back to Local Mode.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { WebSocket } from "ws";
import { DesktopConfigStore } from "../src/config.mjs";
import { DesktopGateway } from "../src/gateway.mjs";
import { findServerBinary, getFreePort, LocalSidecar } from "../src/localServer.mjs";
import { SyncEngine } from "../src/syncEngine.mjs";

async function stopProc(proc) {
  if (!proc || proc.exitCode !== null) return;
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // already exited
      }
      resolve();
    }, 3000);
    proc.once("exit", () => {
      clearTimeout(t);
      resolve();
    });
    try {
      proc.kill(process.platform === "win32" ? undefined : "SIGINT");
    } catch {
      clearTimeout(t);
      resolve();
    }
  });
}

function cleanupDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  } catch {
    // Windows may briefly hold SQLite WAL handles after process termination.
  }
}

async function startMockCloudServer(dir) {
  const port = await getFreePort();
  const bin = findServerBinary();
  const env = { ...process.env };
  if (process.platform === "linux") {
    const extra = [join(dirname(bin), "lib"), join(homedir(), ".local/opt/occt-7.9.3/lib"), "/opt/occt/lib"];
    env.LD_LIBRARY_PATH = [...extra, env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  }
  const proc = spawn(
    bin,
    [
      "--bind",
      `127.0.0.1:${port}`,
      "--db",
      join(dir, "cloud.db"),
      "--data-dir",
      dir,
      "--state-store",
      "memory",
      "--peer-poll-ms",
      "0",
      "--allow-stale-wasm",
    ],
    { stdio: "ignore", env },
  );
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const r = await fetch(`${origin}/api/health`).catch(() => null);
    if (r?.ok) return { origin, proc };
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill("SIGKILL");
  throw new Error("Mock cloud server failed to start");
}

test("Thrivima Desktop local mode, cloud sign-in, bidirectional sync, and live WebSockets", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "thrivima-desktop-test-"));
  const localDir = join(tmp, "desktop-data");
  const cloudDir = join(tmp, "cloud-data");
  mkdtempSync(join(tmpdir(), "thrivima-cloud-noop-"));

  let cloudSrv = null;
  let localSidecar = null;
  let gateway = null;
  let syncEngine = null;

  t.after(async () => {
    syncEngine?.stopBackgroundLoop();
    await gateway?.stop();
    await localSidecar?.stop();
    await stopProc(cloudSrv?.proc);
    cleanupDir(tmp);
  });

  // 1. Boot Desktop in default Local Mode (no cloud account).
  const configStore = new DesktopConfigStore(localDir);
  localSidecar = new LocalSidecar(configStore);
  await localSidecar.start();
  syncEngine = new SyncEngine(configStore, localSidecar);
  gateway = new DesktopGateway({ configStore, localSidecar, syncEngine });
  await gateway.start();

  const gw = gateway.origin();
  // Electron's cookie jar holds the gateway's session cookie; this test has to send it.
  const fetchGw = (url, init = {}) =>
    fetch(url, { ...init, headers: { ...(init.headers || {}), cookie: gateway.sessionCookie() } });
  const nonceHeaders = {
    "x-thrivima-desktop-nonce": gateway.desktopNonce,
    "content-type": "application/json",
  };

  // Verify index.html injects the desktop overlay without modifying apps/web/dist on disk.
  const html = await (await fetchGw(`${gw}/`)).text();
  assert.match(html, /\/__desktop\/overlay\.js/);

  // Verify transparent Local Workspace auth & kernel health (including occt-rs router when bundled).
  const meLocal = await (await fetchGw(`${gw}/api/auth/me`)).json();
  assert.equal(meLocal.user.name, "Local Workspace");
  const health = await (await fetchGw(`${gw}/api/health`)).json();
  assert.equal(health.status, "ok");
  if (localSidecar.kernelOrigin()) {
    assert.equal(health.kernel_router?.enabled, true);
    assert.equal(health.kernel_router?.percent, 100);
  }

  // Create a local document while not signed into Cloud.
  const localProjects = await (await fetchGw(`${gw}/api/projects`)).json();
  assert.ok(localProjects.length >= 1);
  const createdLocal = await (
    await fetchGw(`${gw}/api/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project_id: localProjects[0].id, name: "Local Gearbox", template: "part_studio" }),
    })
  ).json();
  assert.equal(createdLocal.name, "Local Gearbox");

  // Apply a parametric op locally.
  const opRes = await fetchGw(`${gw}/api/documents/${createdLocal.id}/branches/main/ops`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      op: { op: "set_doc_variable", name: "module_pitch", expr: "2.5 mm" },
      label: "Set module_pitch",
    }),
  });
  assert.equal(opRes.status, 200);

  // 2. Start a separate Cloud gc-server with an existing user & Cloud document.
  const { mkdirSync } = await import("node:fs");
  mkdirSync(cloudDir, { recursive: true });
  cloudSrv = await startMockCloudServer(cloudDir);

  const regCloud = await (
    await fetch(`${cloudSrv.origin}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ada Lovelace", email: "ada@thrivima.test", password: "password1234" }),
    })
  ).json();
  const cloudToken = regCloud.token;
  const cloudProj = await (
    await fetch(`${cloudSrv.origin}/api/projects`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${cloudToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ org_id: regCloud.orgs[0].id, name: "Cloud Engineering" }),
    })
  ).json();
  const createdCloud = await (
    await fetch(`${cloudSrv.origin}/api/documents`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${cloudToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ project_id: cloudProj.id, name: "Cloud Robot Arm", template: "part_studio" }),
    })
  ).json();

  // 3. Sign in to Cloud from the Desktop App -> triggers bidirectional sync!
  const loginRes = await (
    await fetchGw(`${gw}/__desktop/api/cloud/login`, {
      method: "POST",
      headers: nonceHeaders,
      body: JSON.stringify({
        url: cloudSrv.origin,
        email: "ada@thrivima.test",
        password: "password1234",
        pushLocal: true,
      }),
    })
  ).json();

  assert.equal(loginRes.mfaRequired, false);
  assert.equal(loginRes.status.mode, "cloud");

  // Wait for the non-blocking initial sync to settle (syncAll coalesces with the in-flight run).
  const initialSync = await (
    await fetchGw(`${gw}/__desktop/api/sync`, {
      method: "POST",
      headers: nonceHeaders,
      body: JSON.stringify({ pushLocal: true, pullCloud: true }),
    })
  ).json();
  assert.equal(initialSync.sync.pushed, 1, "Local Gearbox should be pushed to Cloud");
  assert.equal(initialSync.sync.pulled, 1, "Cloud Robot Arm should be pulled to Local offline vault");

  // Running sync a second time with no edits must report 2 unchanged and 0 spurious conflict branches!
  const secondSync = await (
    await fetchGw(`${gw}/__desktop/api/sync`, {
      method: "POST",
      headers: nonceHeaders,
      body: JSON.stringify({ pushLocal: true, pullCloud: true }),
    })
  ).json();
  assert.equal(secondSync.sync.unchanged, 2);
  assert.equal(secondSync.sync.conflictsBranched, 0);

  // Active workspace through Gateway is now Ada's Cloud workspace with BOTH documents!
  const meCloud = await (await fetchGw(`${gw}/api/auth/me`)).json();
  assert.equal(meCloud.user.email, "ada@thrivima.test");
  const visibleCloudDocs = await (await fetchGw(`${gw}/api/documents`)).json();
  const names = visibleCloudDocs.map((d) => d.name).sort();
  assert.deepEqual(names, ["Cloud Robot Arm", "Local Gearbox"]);

  // 4. Verify live WebSocket collaboration proxy through Desktop Gateway to Cloud server!
  const snapshot = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/api/ws/documents/${createdCloud.id}/branches/main`, {
      headers: { cookie: gateway.sessionCookie() },
    });
    ws.once("message", (data) => {
      const msg = JSON.parse(data.toString("utf8"));
      ws.close();
      resolve(msg);
    });
    ws.once("error", reject);
  });
  assert.equal(snapshot.t, "snapshot");
  assert.equal(snapshot.you.name, "Ada Lovelace");

  // 5. Switch to Offline Local Vault, make an edit offline, then reconnect and verify incremental sync to Cloud!
  await fetchGw(`${gw}/__desktop/api/mode`, {
    method: "POST",
    headers: nonceHeaders,
    body: JSON.stringify({ offlineMode: true }),
  });
  const localDocsNow = await (await fetchGw(`${gw}/api/documents`)).json();
  assert.equal(localDocsNow.length, 2, "Both documents available offline in local vault");
  const localArm = localDocsNow.find((d) => d.name === "Cloud Robot Arm");
  assert.ok(localArm);

  await fetchGw(`${gw}/api/documents/${localArm.id}/branches/main/ops`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      op: { op: "set_doc_variable", name: "reach_mm", expr: "420 mm" },
      label: "Offline edit to reach_mm",
    }),
  });

  // Switch back online and run sync.
  await fetchGw(`${gw}/__desktop/api/mode`, {
    method: "POST",
    headers: nonceHeaders,
    body: JSON.stringify({ offlineMode: false }),
  });
  const resync = await (
    await fetchGw(`${gw}/__desktop/api/sync`, {
      method: "POST",
      headers: nonceHeaders,
      body: JSON.stringify({ pushLocal: true, pullCloud: true }),
    })
  ).json();
  assert.ok(resync.sync.updatedCloud >= 1 || resync.sync.unchanged >= 1);

  const cloudArmHead = await (
    await fetch(`${cloudSrv.origin}/api/documents/${createdCloud.id}/branches/main`, {
      headers: { authorization: `Bearer ${cloudToken}` },
    })
  ).json();
  assert.equal(cloudArmHead.doc.variables?.reach_mm, "420 mm", "Offline edit synced cleanly to Cloud document");

  // 6. Sign out of Cloud -> returns seamlessly to Local Mode while keeping local documents intact!
  await fetchGw(`${gw}/__desktop/api/cloud/logout`, {
    method: "POST",
    headers: nonceHeaders,
  });
  const meAfterLogout = await (await fetchGw(`${gw}/api/auth/me`)).json();
  assert.equal(meAfterLogout.user.name, "Local Workspace");
  const docsAfterLogout = await (await fetchGw(`${gw}/api/documents`)).json();
  assert.equal(docsAfterLogout.length, 2);
});

test("Thrivima Desktop Manual sync vs Auto-sync preference and per-document sync", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "thrivima-desktop-prefs-"));
  const localDir = join(tmp, "desktop-data");
  const cloudDir = join(tmp, "cloud-data");

  let cloudSrv = null;
  let localSidecar = null;
  let gateway = null;
  let syncEngine = null;

  t.after(async () => {
    syncEngine?.stopBackgroundLoop();
    await gateway?.stop();
    await localSidecar?.stop();
    await stopProc(cloudSrv?.proc);
    cleanupDir(tmp);
  });

  const configStore = new DesktopConfigStore(localDir);
  localSidecar = new LocalSidecar(configStore);
  await localSidecar.start();
  syncEngine = new SyncEngine(configStore, localSidecar);
  gateway = new DesktopGateway({ configStore, localSidecar, syncEngine });
  await gateway.start();

  const gw = gateway.origin();
  const fetchGw = (url, init = {}) =>
    fetch(url, { ...init, headers: { ...(init.headers || {}), cookie: gateway.sessionCookie() } });
  const nonceHeaders = {
    "x-thrivima-desktop-nonce": gateway.desktopNonce,
    "content-type": "application/json",
  };

  // Create two local documents before signing in.
  const localProjects = await (await fetchGw(`${gw}/api/projects`)).json();
  const docA = await (
    await fetchGw(`${gw}/api/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project_id: localProjects[0].id, name: "Manual Local Part", template: "part_studio" }),
    })
  ).json();
  const docB = await (
    await fetchGw(`${gw}/api/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project_id: localProjects[0].id, name: "Keep Local Draft", template: "part_studio" }),
    })
  ).json();

  // Start mock Cloud server and create an account.
  const { mkdirSync } = await import("node:fs");
  mkdirSync(cloudDir, { recursive: true });
  cloudSrv = await startMockCloudServer(cloudDir);
  const regCloud = await (
    await fetch(`${cloudSrv.origin}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Grace Hopper", email: "grace@thrivima.test", password: "password1234" }),
    })
  ).json();
  await fetch(`${cloudSrv.origin}/api/projects`, {
    method: "POST",
    headers: { authorization: `Bearer ${regCloud.token}`, "content-type": "application/json" },
    body: JSON.stringify({ org_id: regCloud.orgs[0].id, name: "Cloud Designs" }),
  });

  // 1. Sign in choosing Manual sync (autoSync: false, pushLocal: false).
  const login = await (
    await fetchGw(`${gw}/__desktop/api/cloud/login`, {
      method: "POST",
      headers: nonceHeaders,
      body: JSON.stringify({
        url: cloudSrv.origin,
        email: "grace@thrivima.test",
        password: "password1234",
        autoSync: false,
        pushLocal: false,
      }),
    })
  ).json();
  assert.equal(login.status.cloudSignedIn, true);
  assert.equal(login.status.autoSync, false);
  assert.equal(login.status.syncModeChosen, true);
  assert.equal(login.status.pendingLocalCount, 2);

  // Cloud must still have 0 documents because Manual sync does NOT auto-upload.
  const cloudDocsBefore = await (await fetchGw(`${gw}/api/documents`)).json();
  assert.equal(cloudDocsBefore.length, 0);

  // 2. Manually sync ONLY docA via /sync-doc.
  const singleRes = await (
    await fetchGw(`${gw}/__desktop/api/sync-doc`, {
      method: "POST",
      headers: nonceHeaders,
      body: JSON.stringify({ localId: docA.id }),
    })
  ).json();
  assert.equal(singleRes.result.action, "pushed");
  assert.equal(singleRes.status.pendingLocalCount, 1);
  assert.equal(singleRes.status.pendingLocalDocs[0].localId, docB.id);

  const cloudDocsAfterOne = await (await fetchGw(`${gw}/api/documents`)).json();
  assert.deepEqual(
    cloudDocsAfterOne.map((d) => d.name),
    ["Manual Local Part"],
  );

  // 3. Switch Offline -> create docC locally -> switch back Online in Manual mode: must stay pending!
  await fetchGw(`${gw}/__desktop/api/mode`, {
    method: "POST",
    headers: nonceHeaders,
    body: JSON.stringify({ offlineMode: true }),
  });
  await fetchGw(`${gw}/api/documents`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project_id: localProjects[0].id, name: "Offline Bracket", template: "part_studio" }),
  });
  const backOnline = await (
    await fetchGw(`${gw}/__desktop/api/mode`, {
      method: "POST",
      headers: nonceHeaders,
      body: JSON.stringify({ offlineMode: false }),
    })
  ).json();
  assert.equal(backOnline.status.autoSync, false);
  assert.equal(backOnline.status.pendingLocalCount, 2);

  // 4. Switch preference to Auto-sync -> immediately pushes remaining local docs to Cloud!
  const autoRes = await (
    await fetchGw(`${gw}/__desktop/api/sync-prefs`, {
      method: "POST",
      headers: nonceHeaders,
      body: JSON.stringify({ autoSync: true, syncNow: true }),
    })
  ).json();
  assert.equal(autoRes.status.autoSync, true);
  assert.equal(autoRes.status.pendingLocalCount, 0);
  assert.equal(autoRes.sync.pushed, 2);

  const cloudDocsFinal = await (await fetchGw(`${gw}/api/documents`)).json();
  assert.deepEqual(
    cloudDocsFinal.map((d) => d.name).sort(),
    ["Keep Local Draft", "Manual Local Part", "Offline Bracket"],
  );

  // 5. Verify async sync API (`async: true`) + live progress tracking + pushLocal-only skips cloud-only docs.
  const cloudProjList = await (
    await fetch(`${cloudSrv.origin}/api/projects`, {
      headers: { authorization: `Bearer ${regCloud.token}` },
    })
  ).json();
  const cloudOnlyDoc = await (
    await fetch(`${cloudSrv.origin}/api/documents`, {
      method: "POST",
      headers: { authorization: `Bearer ${regCloud.token}`, "content-type": "application/json" },
      body: JSON.stringify({ project_id: cloudProjList[0].id, name: "Cloud Only Assembly", template: "part_studio" }),
    })
  ).json();

  const asyncStart = await fetchGw(`${gw}/__desktop/api/sync`, {
    method: "POST",
    headers: nonceHeaders,
    body: JSON.stringify({ pushLocal: true, pullCloud: false, async: true }),
  });
  assert.equal(asyncStart.status, 202);
  const startPayload = await asyncStart.json();
  assert.equal(startPayload.started, true);
  assert.ok(startPayload.status.progress, "Initial sync progress snapshot should be exposed");

  // Poll /status until syncing completes.
  let finalStatus = startPayload.status;
  const deadline = Date.now() + 10_000;
  while (finalStatus.syncing && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 40));
    finalStatus = await (await fetchGw(`${gw}/__desktop/api/status`, { headers: nonceHeaders })).json();
  }
  assert.equal(finalStatus.syncing, false);
  assert.equal(finalStatus.progress?.phase, "done");
  assert.equal(finalStatus.progress?.percent, 100);
  assert.equal(finalStatus.lastSummary?.pulled, 0, "pullCloud: false must not pull cloud-only docs");
  assert.ok(!finalStatus.linkedCloudIds.includes(cloudOnlyDoc.id), "Cloud Only Assembly not yet linked");

  // 6. Verify single-document sync by `cloudId` (right-click "Save to Local Vault").
  const singleCloudRes = await (
    await fetchGw(`${gw}/__desktop/api/sync-doc`, {
      method: "POST",
      headers: nonceHeaders,
      body: JSON.stringify({ cloudId: cloudOnlyDoc.id }),
    })
  ).json();
  assert.equal(singleCloudRes.result.action, "pulled");
  assert.equal(singleCloudRes.status.progress?.phase, "done");
  assert.equal(singleCloudRes.status.progress?.percent, 100);
  assert.ok(singleCloudRes.status.linkedCloudIds.includes(cloudOnlyDoc.id));
  assert.ok(singleCloudRes.status.linkedLocalIds.includes(singleCloudRes.result.localId));
});
