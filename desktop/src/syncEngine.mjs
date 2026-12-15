/**
 * Bidirectional Local <-> Cloud Document Sync Engine.
 *
 * Uses `gc-server`'s native `thrivima-document-archive` ZIP endpoints
 * (`GET /api/documents/{id}/archive` and `POST /api/documents/import-archive`)
 * for lossless initial sync (full op history, versions, and STEP/image blobs),
 * and replays incremental ops + blobs from `ops.ndjson` on linked documents.
 * Divergent offline/online edits are preserved losslessly on an `offline-*`
 * Cloud branch ready for Thrivima's native 3-way Merge UI.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { normalizeServerUrl } from "./config.mjs";
import { desktopFetch } from "./fastDns.mjs";

const ARCHIVE_TIMEOUT_MS = 300_000;
const LINK_CHECK_CONCURRENCY = 6;

function formatBytesMb(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function apiJson(origin, token, method, path, body, opts = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await desktopFetch(`${origin}/api${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    timeoutMs: opts.timeoutMs ?? 45_000,
  });
  if (r.status === 204) return null;
  const text = await r.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!r.ok) {
    const msg = json?.error?.message || json?.message || r.statusText || `HTTP ${r.status}`;
    const err = new Error(msg);
    err.status = r.status;
    err.code = json?.error?.code;
    err.details = json?.error?.details;
    throw err;
  }
  return json;
}

async function fetchArchiveBytes(origin, token, docId, branch, { onDownloadProgress } = {}) {
  const qs = branch ? `?branch=${encodeURIComponent(branch)}` : "";
  const r = await desktopFetch(`${origin}/api/documents/${encodeURIComponent(docId)}/archive${qs}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    timeoutMs: ARCHIVE_TIMEOUT_MS,
    onDownloadProgress,
  });
  if (!r.ok) {
    const text = await r.text().catch(() => "");
    let msg = r.statusText;
    try {
      msg = JSON.parse(text)?.error?.message || msg;
    } catch {
      // keep statusText
    }
    const err = new Error(msg);
    err.status = r.status;
    throw err;
  }
  return new Uint8Array(await r.arrayBuffer());
}

async function importArchiveBytes(origin, token, projectId, zipBytes, nameOverride, { onUploadProgress } = {}) {
  const q = new URLSearchParams({ project_id: projectId });
  if (nameOverride) q.set("name", nameOverride);
  const r = await desktopFetch(`${origin}/api/documents/import-archive?${q}`, {
    method: "POST",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "content-type": "application/zip",
    },
    body: zipBytes,
    timeoutMs: ARCHIVE_TIMEOUT_MS,
    onUploadProgress,
  });
  const text = await r.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!r.ok) {
    const err = new Error(json?.error?.message || r.statusText || `Import failed (${r.status})`);
    err.status = r.status;
    err.code = json?.error?.code;
    throw err;
  }
  return json;
}

function parseArchive(zipBytes) {
  const files = unzipSync(zipBytes);
  if (!files["manifest.json"]) throw new Error("Archive missing manifest.json");
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  const opsRaw = files["ops.ndjson"] ? strFromU8(files["ops.ndjson"]) : "";
  const ops = opsRaw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  return { manifest, ops, files };
}

function rewriteDocId(payload, fromDocId, toDocId) {
  if (!fromDocId || !toDocId || fromDocId === toDocId) return payload;
  const raw = JSON.stringify(payload);
  if (!raw.includes(fromDocId)) return payload;
  return JSON.parse(raw.split(fromDocId).join(toDocId));
}

async function ensureTargetProject(origin, token, fallbackName = "My Documents") {
  const projects = await apiJson(origin, token, "GET", "/projects");
  const editable = projects.find((p) => !p.role || p.role === "owner" || p.role === "editor");
  if (editable) return editable;

  const orgs = await apiJson(origin, token, "GET", "/orgs");
  const org = orgs.find((o) => o.role !== "guest") || orgs[0];
  if (!org) throw new Error("No accessible workspace organization found");
  return apiJson(origin, token, "POST", "/projects", {
    org_id: org.id,
    name: fallbackName,
    description: "Synced documents from Thrivima Desktop",
  });
}

async function uploadMissingBlobs(archive, dstOrigin, dstToken, dstDocId) {
  if (!archive.manifest.blobs?.length) return;
  const existing = await apiJson(dstOrigin, dstToken, "GET", `/documents/${encodeURIComponent(dstDocId)}/blobs`).catch(() => []);
  const known = new Set((existing || []).map((b) => b.hash));

  for (const blob of archive.manifest.blobs) {
    if (known.has(blob.id)) continue;
    const entry = archive.files[`blobs/${blob.sha256}`];
    if (!entry) continue;
    const r = await desktopFetch(`${dstOrigin}/api/documents/${encodeURIComponent(dstDocId)}/blobs`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${dstToken}`,
        "content-type": blob.mime || "application/octet-stream",
        "x-filename": encodeURIComponent(blob.name || "import.bin"),
      },
      body: entry,
      timeoutMs: ARCHIVE_TIMEOUT_MS,
    });
    if (!r.ok && r.status !== 200 && r.status !== 201) {
      const msg = await r.text().catch(() => r.statusText);
      throw new Error(`Blob sync failed (${r.status}): ${msg}`);
    }
  }
}

async function replayIncrementalFromArchive({
  srcOrigin,
  srcToken,
  srcDocId,
  dstOrigin,
  dstToken,
  dstDocId,
  dstBranch = "main",
  afterSeq,
  onDownloadProgress,
}) {
  const zipBytes = await fetchArchiveBytes(srcOrigin, srcToken, srcDocId, "main", { onDownloadProgress });
  const archive = parseArchive(zipBytes);
  await uploadMissingBlobs(archive, dstOrigin, dstToken, dstDocId);

  const delta = archive.ops.filter((o) => o.seq > afterSeq);
  for (const rec of delta) {
    const op = rewriteDocId(rec.payload, srcDocId, dstDocId);
    await apiJson(
      dstOrigin,
      dstToken,
      "POST",
      `/documents/${encodeURIComponent(dstDocId)}/branches/${encodeURIComponent(dstBranch)}/ops`,
      {
        op,
        ...(rec.summary ? { label: rec.summary } : {}),
      },
    );
  }
  return delta.length;
}

export class SyncEngine {
  constructor(configStore, localSidecar) {
    this.configStore = configStore;
    this.localSidecar = localSidecar;
    this.syncing = false;
    this.lastSummary = null;
    this.lastError = null;
    this.progress = null;
    this.runningPromise = null;
    this.timer = null;
    this.localDocCount = 0;
    this.pendingLocalDocs = [];
    this.pendingCheckedAt = 0;
  }

  _setProgress(patch) {
    const prev = this.progress || { startedAt: Date.now() };
    const current = patch.current ?? prev.current ?? 0;
    const total = patch.total ?? prev.total ?? 0;
    const computedPct =
      patch.percent != null
        ? patch.percent
        : total > 0
          ? Math.max(0, Math.min(100, Math.round((current / total) * 100)))
          : prev.percent ?? 0;
    this.progress = {
      startedAt: prev.startedAt || Date.now(),
      phase: patch.phase ?? prev.phase ?? "listing",
      label: patch.label ?? prev.label ?? "Syncing…",
      detail: patch.detail !== undefined ? patch.detail : (prev.detail ?? ""),
      current,
      total,
      percent: computedPct,
      bytesDone: patch.bytesDone ?? 0,
      bytesTotal: patch.bytesTotal ?? 0,
    };
  }

  startBackgroundLoop(intervalMs = 45_000) {
    this.stopBackgroundLoop();
    this.timer = setInterval(() => {
      const cloud = this.configStore.state.cloud;
      if (!cloud) return;
      if (!cloud.offlineMode && this.configStore.isAutoSync() && !this.syncing) {
        this.syncAll({ pushLocal: true, pullCloud: true }).catch(() => {
          // Recorded in this.lastError for UI inspection.
        });
      } else if (!this.syncing) {
        this.inspectPendingLocal({ force: true }).catch(() => null);
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  /**
   * Inspects the local workstation database for documents that have been created
   * or edited locally and are not yet synced to the active Cloud account.
   */
  async inspectPendingLocal({ force = false } = {}) {
    if (!force && Date.now() - this.pendingCheckedAt < 1500) {
      return {
        localDocCount: this.localDocCount,
        pendingLocalDocs: this.pendingLocalDocs,
      };
    }
    try {
      const localOrigin = this.localSidecar.origin();
      const localToken = await this.localSidecar.ensureLocalSession();
      const localDocs = await apiJson(localOrigin, localToken, "GET", "/documents?limit=200");
      this.localDocCount = localDocs.length;

      const cloud = this.configStore.state.cloud;
      if (!cloud?.url || !cloud?.user?.id) {
        this.pendingLocalDocs = localDocs.map((d) => ({
          localId: d.id,
          name: d.name,
          updatedAt: d.updated_at || null,
          status: "new",
        }));
        this.pendingCheckedAt = Date.now();
        return {
          localDocCount: this.localDocCount,
          pendingLocalDocs: this.pendingLocalDocs,
        };
      }

      const scope = this.configStore.getLinks(cloud.url, cloud.user.id);
      const linkByLocalId = new Map(scope.links.map((x) => [x.localId, x]));
      const pending = [];

      // Unlinked local documents (created locally, never pushed to Cloud)
      const linkedDocs = [];
      for (const d of localDocs) {
        const link = linkByLocalId.get(d.id);
        if (!link) {
          pending.push({
            localId: d.id,
            name: d.name,
            updatedAt: d.updated_at || null,
            status: "new",
          });
        } else {
          linkedDocs.push({ doc: d, link });
        }
      }

      // Check linked local documents for local edits ahead of last synced seq
      const headChecks = await Promise.all(
        linkedDocs.map(async ({ doc, link }) => {
          try {
            const head = await apiJson(
              localOrigin,
              localToken,
              "GET",
              `/documents/${encodeURIComponent(doc.id)}/branches/main`,
            );
            const deltaOps = (head?.seq ?? 0) - (link.lastLocalSeq ?? 0);
            if (deltaOps > 0) {
              return {
                localId: doc.id,
                cloudId: link.cloudId,
                name: doc.name,
                updatedAt: doc.updated_at || null,
                status: "modified",
                pendingOps: deltaOps,
              };
            }
          } catch {
            // Skip transiently unreachable doc
          }
          return null;
        }),
      );
      for (const item of headChecks) {
        if (item) pending.push(item);
      }

      pending.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      this.pendingLocalDocs = pending;
      this.pendingCheckedAt = Date.now();
    } catch {
      // Keep last known pending snapshot if sidecar is temporarily busy.
    }
    return {
      localDocCount: this.localDocCount,
      pendingLocalDocs: this.pendingLocalDocs,
    };
  }

  /**
   * Syncs a single locally created or modified document to the connected Cloud account.
   */
  async syncSingleLocalDoc(localId) {
    const cloud = this.configStore.state.cloud;
    if (!cloud?.token || !cloud?.url) {
      throw new Error("Not signed in to a Thrivima Cloud account.");
    }
    if (this.runningPromise) {
      await this.runningPromise.catch(() => null);
    }
    this.syncing = true;
    this.lastError = null;
    this.progress = null;
    this._setProgress({ phase: "pushing", label: "Preparing local document…", detail: "", current: 0, total: 1, percent: 5 });
    try {
      const localOrigin = this.localSidecar.origin();
      const localToken = await this.localSidecar.ensureLocalSession();
      const cloudOrigin = cloud.url;
      const cloudToken = cloud.token;

      const [localDocs, cloudProject] = await Promise.all([
        apiJson(localOrigin, localToken, "GET", "/documents?limit=200"),
        ensureTargetProject(cloudOrigin, cloudToken, "My Documents"),
      ]);
      const lDoc = localDocs.find((d) => d.id === localId);
      if (!lDoc) throw new Error("Local document not found.");

      const scope = this.configStore.getLinks(cloudOrigin, cloud.user.id);
      const existingLink = scope.links.find((x) => x.localId === localId);

      if (!existingLink) {
        this._setProgress({ phase: "pushing", label: `Packaging "${lDoc.name}"…`, detail: lDoc.name, current: 0, total: 1, percent: 15 });
        const zipBytes = await fetchArchiveBytes(localOrigin, localToken, lDoc.id, "main");
        const totalBytes = zipBytes.byteLength;
        this._setProgress({
          phase: "pushing",
          label: `Uploading "${lDoc.name}"…`,
          detail: `${lDoc.name} · 0 / ${formatBytesMb(totalBytes)}`,
          current: 0,
          total: 1,
          percent: 25,
          bytesDone: 0,
          bytesTotal: totalBytes,
        });
        const imported = await importArchiveBytes(cloudOrigin, cloudToken, cloudProject.id, zipBytes, undefined, {
          onUploadProgress: (done, total) => {
            const frac = total > 0 ? done / total : 1;
            const detail =
              done >= total
                ? `${lDoc.name} · Processing on server (${formatBytesMb(total)})…`
                : `${lDoc.name} · ${formatBytesMb(done)} / ${formatBytesMb(total)}`;
            this._setProgress({
              phase: "pushing",
              label: `Uploading "${lDoc.name}"…`,
              detail,
              current: 0,
              total: 1,
              percent: Math.round(25 + frac * 65),
              bytesDone: done,
              bytesTotal: total,
            });
          },
        });
        const [lHead, cHead] = await Promise.all([
          apiJson(localOrigin, localToken, "GET", `/documents/${encodeURIComponent(lDoc.id)}/branches/main`),
          apiJson(cloudOrigin, cloudToken, "GET", `/documents/${encodeURIComponent(imported.document_id)}/branches/main`),
        ]);
        this.configStore.upsertLink(cloudOrigin, cloud.user.id, {
          localId: lDoc.id,
          cloudId: imported.document_id,
          name: lDoc.name,
          lastLocalSeq: lHead.seq,
          lastCloudSeq: cHead.seq,
          lastContentHash: cHead.content_hash,
          lastSyncedAt: Date.now(),
          status: "synced",
        });
        await this.inspectPendingLocal({ force: true });
        this._setProgress({ phase: "done", label: `Uploaded "${lDoc.name}"`, detail: lDoc.name, current: 1, total: 1, percent: 100 });
        return { action: "pushed", localId: lDoc.id, cloudId: imported.document_id, name: lDoc.name };
      }

      this._setProgress({ phase: "pushing", label: `Uploading changes for "${lDoc.name}"…`, detail: lDoc.name, current: 0, total: 1, percent: 35 });

      const [lHead, cHead] = await Promise.all([
        apiJson(localOrigin, localToken, "GET", `/documents/${encodeURIComponent(existingLink.localId)}/branches/main`),
        apiJson(cloudOrigin, cloudToken, "GET", `/documents/${encodeURIComponent(existingLink.cloudId)}/branches/main`),
      ]);
      const localMoved = lHead.seq > (existingLink.lastLocalSeq ?? 0);
      const cloudMoved = cHead.seq > (existingLink.lastCloudSeq ?? 0);
      if (!localMoved && !cloudMoved) {
        await this.inspectPendingLocal({ force: true });
        this._setProgress({ phase: "done", label: `"${lDoc.name}" is up to date`, detail: lDoc.name, current: 1, total: 1, percent: 100 });
        return { action: "unchanged", localId: lDoc.id, cloudId: existingLink.cloudId, name: lDoc.name };
      }
      if (!localMoved && cloudMoved) {
        this._setProgress({
          phase: "pulling",
          label: `Updating local "${lDoc.name}"…`,
          detail: lDoc.name,
          current: 0,
          total: 1,
          percent: 30,
        });
        await replayIncrementalFromArchive({
          srcOrigin: cloudOrigin,
          srcToken: cloudToken,
          srcDocId: existingLink.cloudId,
          dstOrigin: localOrigin,
          dstToken: localToken,
          dstDocId: existingLink.localId,
          afterSeq: existingLink.lastCloudSeq ?? 0,
          onDownloadProgress: (done, total) => {
            const frac = total > 0 ? Math.min(1, done / total) : 0.5;
            this._setProgress({
              phase: "pulling",
              label: `Updating local "${lDoc.name}"…`,
              detail: total > 0 ? `${lDoc.name} · ${formatBytesMb(done)} / ${formatBytesMb(total)}` : `${lDoc.name} · ${formatBytesMb(done)}`,
              current: 0,
              total: 1,
              percent: Math.round(30 + frac * 60),
              bytesDone: done,
              bytesTotal: total,
            });
          },
        });
        const refreshedLocal = await apiJson(
          localOrigin,
          localToken,
          "GET",
          `/documents/${encodeURIComponent(existingLink.localId)}/branches/main`,
        );
        this.configStore.upsertLink(cloudOrigin, cloud.user.id, {
          ...existingLink,
          name: lDoc.name,
          lastLocalSeq: refreshedLocal.seq,
          lastCloudSeq: cHead.seq,
          lastContentHash: cHead.content_hash,
          lastSyncedAt: Date.now(),
          status: "synced",
        });
        await this.inspectPendingLocal({ force: true });
        this._setProgress({ phase: "done", label: `Updated local "${lDoc.name}"`, detail: lDoc.name, current: 1, total: 1, percent: 100 });
        return { action: "updatedLocal", localId: lDoc.id, cloudId: existingLink.cloudId, name: lDoc.name };
      }
      if (!cloudMoved) {
        await replayIncrementalFromArchive({
          srcOrigin: localOrigin,
          srcToken: localToken,
          srcDocId: existingLink.localId,
          dstOrigin: cloudOrigin,
          dstToken: cloudToken,
          dstDocId: existingLink.cloudId,
          afterSeq: existingLink.lastLocalSeq ?? 0,
        });
        const refreshedCloud = await apiJson(
          cloudOrigin,
          cloudToken,
          "GET",
          `/documents/${encodeURIComponent(existingLink.cloudId)}/branches/main`,
        );
        this.configStore.upsertLink(cloudOrigin, cloud.user.id, {
          ...existingLink,
          name: lDoc.name,
          lastLocalSeq: lHead.seq,
          lastCloudSeq: refreshedCloud.seq,
          lastContentHash: refreshedCloud.content_hash,
          lastSyncedAt: Date.now(),
          status: "synced",
        });
        await this.inspectPendingLocal({ force: true });
        this._setProgress({ phase: "done", label: `Updated "${lDoc.name}"`, detail: lDoc.name, current: 1, total: 1, percent: 100 });
        return { action: "updatedCloud", localId: lDoc.id, cloudId: existingLink.cloudId, name: lDoc.name };
      }

      // Both edited independently: preserve local edits on a dedicated Cloud branch for 3-way merge.
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      const branchName = `offline-sync-${stamp}`;
      await apiJson(cloudOrigin, cloudToken, "POST", `/documents/${encodeURIComponent(existingLink.cloudId)}/branches`, {
        name: branchName,
        from: `seq:main:${existingLink.lastCloudSeq ?? 0}`,
      });
      await replayIncrementalFromArchive({
        srcOrigin: localOrigin,
        srcToken: localToken,
        srcDocId: existingLink.localId,
        dstOrigin: cloudOrigin,
        dstToken: cloudToken,
        dstDocId: existingLink.cloudId,
        dstBranch: branchName,
        afterSeq: existingLink.lastLocalSeq ?? 0,
      });
      const localProject = await ensureTargetProject(localOrigin, localToken, "Local Documents");
      const zipBytes = await fetchArchiveBytes(cloudOrigin, cloudToken, existingLink.cloudId, "main");
      const imported = await importArchiveBytes(localOrigin, localToken, localProject.id, zipBytes, lDoc.name);
      await apiJson(localOrigin, localToken, "DELETE", `/documents/${encodeURIComponent(existingLink.localId)}`).catch(() => null);
      this.configStore.upsertLink(cloudOrigin, cloud.user.id, {
        ...existingLink,
        localId: imported.document_id,
        name: lDoc.name,
        lastLocalSeq: imported.head_seq,
        lastCloudSeq: cHead.seq,
        lastContentHash: cHead.content_hash,
        lastSyncedAt: Date.now(),
        status: "branched",
        note: `Concurrent offline edits saved to branch "${branchName}" for 3-way merge`,
      });
      await this.inspectPendingLocal({ force: true });
      this._setProgress({ phase: "done", label: `Saved branch for "${lDoc.name}"`, detail: branchName, current: 1, total: 1, percent: 100 });
      return { action: "branched", localId: imported.document_id, cloudId: existingLink.cloudId, name: lDoc.name, branchName };
    } catch (err) {
      this.lastError = err.message || String(err);
      this._setProgress({ phase: "error", label: "Sync failed", detail: this.lastError, percent: 100 });
      throw err;
    } finally {
      this.syncing = false;
    }
  }

  /**
   * Syncs a single Cloud document with the local offline vault (reconciling both
   * directions if already linked, or downloading it into the local vault if new).
   */
  async syncSingleCloudDoc(cloudId) {
    const cloud = this.configStore.state.cloud;
    if (!cloud?.token || !cloud?.url) {
      throw new Error("Not signed in to a Thrivima Cloud account.");
    }
    const scope = this.configStore.getLinks(cloud.url, cloud.user.id);
    const existingLink = scope.links.find((x) => x.cloudId === cloudId);
    if (existingLink) {
      return this.syncSingleLocalDoc(existingLink.localId);
    }

    if (this.runningPromise) {
      await this.runningPromise.catch(() => null);
    }
    this.syncing = true;
    this.lastError = null;
    this.progress = null;
    this._setProgress({ phase: "pulling", label: "Preparing cloud document…", detail: "", current: 0, total: 1, percent: 5 });
    try {
      const localOrigin = this.localSidecar.origin();
      const localToken = await this.localSidecar.ensureLocalSession();
      const cloudOrigin = cloud.url;
      const cloudToken = cloud.token;

      const [cloudDocs, localProject] = await Promise.all([
        apiJson(cloudOrigin, cloudToken, "GET", "/documents?limit=200"),
        ensureTargetProject(localOrigin, localToken, "Local Documents"),
      ]);
      const cDoc = cloudDocs.find((d) => d.id === cloudId);
      if (!cDoc) throw new Error("Cloud document not found.");
      if (cDoc.can_export === false) throw new Error("This shared document does not permit offline copies.");

      this._setProgress({ phase: "pulling", label: `Downloading "${cDoc.name}"…`, detail: cDoc.name, current: 0, total: 1, percent: 15 });
      const zipBytes = await fetchArchiveBytes(cloudOrigin, cloudToken, cDoc.id, "main", {
        onDownloadProgress: (done, total) => {
          const frac = total > 0 ? Math.min(1, done / total) : 0.5;
          this._setProgress({
            phase: "pulling",
            label: `Downloading "${cDoc.name}"…`,
            detail: total > 0 ? `${cDoc.name} · ${formatBytesMb(done)} / ${formatBytesMb(total)}` : `${cDoc.name} · ${formatBytesMb(done)}`,
            current: 0,
            total: 1,
            percent: Math.round(15 + frac * 65),
            bytesDone: done,
            bytesTotal: total,
          });
        },
      });
      this._setProgress({
        phase: "pulling",
        label: `Saving "${cDoc.name}" locally…`,
        detail: `${cDoc.name} · ${formatBytesMb(zipBytes.byteLength)}`,
        current: 0,
        total: 1,
        percent: 85,
      });
      const imported = await importArchiveBytes(localOrigin, localToken, localProject.id, zipBytes);
      const [lHead, cHead] = await Promise.all([
        apiJson(localOrigin, localToken, "GET", `/documents/${encodeURIComponent(imported.document_id)}/branches/main`),
        apiJson(cloudOrigin, cloudToken, "GET", `/documents/${encodeURIComponent(cDoc.id)}/branches/main`),
      ]);
      this.configStore.upsertLink(cloudOrigin, cloud.user.id, {
        localId: imported.document_id,
        cloudId: cDoc.id,
        name: cDoc.name,
        lastLocalSeq: lHead.seq,
        lastCloudSeq: cHead.seq,
        lastContentHash: cHead.content_hash,
        lastSyncedAt: Date.now(),
        status: "synced",
      });
      await this.inspectPendingLocal({ force: true });
      this._setProgress({ phase: "done", label: `Saved "${cDoc.name}" to Local Vault`, detail: cDoc.name, current: 1, total: 1, percent: 100 });
      return { action: "pulled", localId: imported.document_id, cloudId: cDoc.id, name: cDoc.name };
    } catch (err) {
      this.lastError = err.message || String(err);
      this._setProgress({ phase: "error", label: "Sync failed", detail: this.lastError, percent: 100 });
      throw err;
    } finally {
      this.syncing = false;
    }
  }

  stopBackgroundLoop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async loginWithPassword(rawUrl, email, password) {
    const url = normalizeServerUrl(rawUrl);
    const res = await apiJson(url, null, "POST", "/auth/login", {
      email: String(email || "").trim(),
      password: String(password || ""),
    });
    if (res?.mfa_required) {
      return {
        mfaRequired: true,
        url,
        step: res.step,
        pendingToken: res.pending_token,
        requiredBy: res.required_by || null,
      };
    }
    return {
      mfaRequired: false,
      url,
      token: res.token,
      user: res.user,
      orgs: res.orgs || [],
    };
  }

  async loginWithTwoFactor(rawUrl, pendingToken, code) {
    const url = normalizeServerUrl(rawUrl);
    const res = await apiJson(url, null, "POST", "/auth/login/2fa", {
      pending_token: pendingToken,
      code: String(code || "").trim(),
    });
    return {
      url,
      token: res.token,
      user: res.user,
      orgs: res.orgs || [],
      recoveryCodesLeft: res.recovery_codes_left,
    };
  }

  async loginWithToken(rawUrl, rawToken) {
    const url = normalizeServerUrl(rawUrl);
    const token = String(rawToken || "").trim();
    if (!token) throw new Error("Enter a personal access token or session token.");
    const me = await apiJson(url, token, "GET", "/auth/me");
    return {
      url,
      token,
      user: me.user,
      orgs: me.orgs || [],
    };
  }

  async probeCloud() {
    const cloud = this.configStore.state.cloud;
    if (!cloud) return { reachable: false, authenticated: false };
    try {
      const me = await apiJson(cloud.url, cloud.token, "GET", "/auth/me");
      return { reachable: true, authenticated: Boolean(me?.user), user: me?.user };
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        return { reachable: true, authenticated: false, error: e.message };
      }
      return { reachable: false, authenticated: false, error: e.message };
    }
  }

  async syncAll({ pushLocal = true, pullCloud = true } = {}) {
    if (this.runningPromise) return this.runningPromise;
    this.runningPromise = this._runSync({ pushLocal, pullCloud }).finally(() => {
      this.runningPromise = null;
    });
    return this.runningPromise;
  }

  async _runSync({ pushLocal, pullCloud }) {
    const cloud = this.configStore.state.cloud;
    if (!cloud?.token || !cloud?.url) {
      throw new Error("Not signed in to a Thrivima Cloud account.");
    }

    this.syncing = true;
    this.lastError = null;
    this.progress = null;
    this._setProgress({
      phase: "listing",
      label: "Connecting to Thrivima Cloud…",
      detail: cloud.url,
      current: 0,
      total: 0,
      percent: 3,
    });
    const summary = {
      pushed: 0,
      pulled: 0,
      updatedLocal: 0,
      updatedCloud: 0,
      conflictsBranched: 0,
      unchanged: 0,
      errors: [],
      finishedAt: null,
    };

    try {
      const localOrigin = this.localSidecar.origin();
      const localToken = await this.localSidecar.ensureLocalSession();
      const cloudOrigin = cloud.url;
      const cloudToken = cloud.token;

      const [localDocs, cloudDocs, localProject, cloudProject] = await Promise.all([
        apiJson(localOrigin, localToken, "GET", "/documents?limit=200"),
        apiJson(cloudOrigin, cloudToken, "GET", "/documents?limit=200"),
        ensureTargetProject(localOrigin, localToken, "Local Documents"),
        ensureTargetProject(cloudOrigin, cloudToken, "My Documents"),
      ]);

      const localById = new Map(localDocs.map((d) => [d.id, d]));
      const cloudById = new Map(cloudDocs.map((d) => [d.id, d]));
      const scope = this.configStore.getLinks(cloudOrigin, cloud.user.id);
      const activeLinks = scope.links.filter((l) => localById.has(l.localId) && cloudById.has(l.cloudId));

      const linkedLocalIdSet = new Set(scope.links.map((x) => x.localId));
      const linkedCloudIdSet = new Set(scope.links.map((x) => x.cloudId));
      const unlinkedLocalDocs = pushLocal ? localDocs.filter((d) => !linkedLocalIdSet.has(d.id)) : [];
      const unlinkedCloudDocs = pullCloud ? cloudDocs.filter((d) => !linkedCloudIdSet.has(d.id) && d.can_export !== false) : [];

      // When pushing local-only (`pullCloud: false`), pre-check local SQLite heads so we
      // only contact the Cloud for linked documents that actually have local edits!
      let linksToCheck = activeLinks;
      if (!pullCloud) {
        if (activeLinks.length > 0) {
          this._setProgress({
            phase: "checking",
            label: "Scanning local documents for edits…",
            detail: `${activeLinks.length} linked ${activeLinks.length === 1 ? "document" : "documents"}`,
            current: 0,
            total: activeLinks.length,
            percent: 6,
          });
        }
        const modifiedLinks = [];
        let scanIdx = 0;
        const scanWorkers = Array.from({ length: Math.min(LINK_CHECK_CONCURRENCY, activeLinks.length) }, async () => {
          while (scanIdx < activeLinks.length) {
            const link = activeLinks[scanIdx++];
            try {
              const lHead = await apiJson(localOrigin, localToken, "GET", `/documents/${encodeURIComponent(link.localId)}/branches/main`);
              if ((lHead?.seq ?? 0) > (link.lastLocalSeq ?? 0)) {
                modifiedLinks.push({ link, lHead });
              } else {
                summary.unchanged++;
              }
            } catch {
              // Skip transiently unreachable local doc
            }
          }
        });
        await Promise.all(scanWorkers);
        linksToCheck = modifiedLinks;
      }

      const totalSteps = Math.max(1, linksToCheck.length + unlinkedLocalDocs.length + unlinkedCloudDocs.length);
      let completedSteps = 0;
      const stepPct = (extra = 0) =>
        Math.min(98, Math.max(5, Math.round(((completedSteps + extra) / totalSteps) * 92 + 5)));

      // 1. Reconcile linked documents (bounded concurrency for fast checking across 100+ docs).
      if (linksToCheck.length > 0) {
        this._setProgress({
          phase: "checking",
          label: `Checking linked documents (0 / ${linksToCheck.length})…`,
          detail: "",
          current: 0,
          total: linksToCheck.length,
          percent: stepPct(),
        });

        let checkedLinks = 0;
        const reconcileOne = async (entry) => {
          const link = entry.link ?? entry;
          const preLocalHead = entry.lHead ?? null;
          const lDoc = localById.get(link.localId);
          const cDoc = cloudById.get(link.cloudId);
          if (!lDoc || !cDoc) return;

          try {
            const [lHead, cHead] = preLocalHead
              ? [preLocalHead, await apiJson(cloudOrigin, cloudToken, "GET", `/documents/${encodeURIComponent(link.cloudId)}/branches/main`)]
              : await Promise.all([
                  apiJson(localOrigin, localToken, "GET", `/documents/${encodeURIComponent(link.localId)}/branches/main`),
                  apiJson(cloudOrigin, cloudToken, "GET", `/documents/${encodeURIComponent(link.cloudId)}/branches/main`),
                ]);

            const localMoved = lHead.seq > (link.lastLocalSeq ?? 0);
            const cloudMoved = cHead.seq > (link.lastCloudSeq ?? 0);

            if (!localMoved && !cloudMoved) {
              if (lDoc.name !== cDoc.name) {
                if ((cDoc.updated_at || 0) >= (lDoc.updated_at || 0)) {
                  await apiJson(localOrigin, localToken, "PATCH", `/documents/${encodeURIComponent(link.localId)}`, { name: cDoc.name });
                } else {
                  await apiJson(cloudOrigin, cloudToken, "PATCH", `/documents/${encodeURIComponent(link.cloudId)}`, { name: lDoc.name }).catch(() => null);
                }
              }
              this.configStore.upsertLink(cloudOrigin, cloud.user.id, {
                ...link,
                name: cDoc.name,
                lastLocalSeq: lHead.seq,
                lastCloudSeq: cHead.seq,
                lastContentHash: cHead.content_hash,
                lastSyncedAt: Date.now(),
                status: "synced",
                note: undefined,
              });
              summary.unchanged++;
            } else if (cloudMoved && !localMoved) {
              if (!pullCloud) {
                summary.unchanged++;
              } else {
                this._setProgress({
                  phase: "pulling",
                  label: `Updating local "${cDoc.name}"…`,
                  detail: cDoc.name,
                  current: checkedLinks,
                  total: linksToCheck.length,
                  percent: stepPct(),
                });
                await replayIncrementalFromArchive({
                  srcOrigin: cloudOrigin,
                  srcToken: cloudToken,
                  srcDocId: link.cloudId,
                  dstOrigin: localOrigin,
                  dstToken: localToken,
                  dstDocId: link.localId,
                  afterSeq: link.lastCloudSeq ?? 0,
                  onDownloadProgress: (done, total) => {
                    this._setProgress({
                      phase: "pulling",
                      label: `Updating local "${cDoc.name}"…`,
                      detail: total > 0 ? `${cDoc.name} · ${formatBytesMb(done)} / ${formatBytesMb(total)}` : `${cDoc.name} · ${formatBytesMb(done)}`,
                      bytesDone: done,
                      bytesTotal: total,
                    });
                  },
                });
                if (cDoc.name !== lDoc.name) {
                  await apiJson(localOrigin, localToken, "PATCH", `/documents/${encodeURIComponent(link.localId)}`, { name: cDoc.name });
                }
                const refreshedLocal = await apiJson(localOrigin, localToken, "GET", `/documents/${encodeURIComponent(link.localId)}/branches/main`);
                this.configStore.upsertLink(cloudOrigin, cloud.user.id, {
                  ...link,
                  name: cDoc.name,
                  lastLocalSeq: refreshedLocal.seq,
                  lastCloudSeq: cHead.seq,
                  lastContentHash: cHead.content_hash,
                  lastSyncedAt: Date.now(),
                  status: "synced",
                });
                summary.updatedLocal++;
              }
            } else if (localMoved && !cloudMoved) {
              if (!pushLocal) {
                summary.unchanged++;
              } else {
                this._setProgress({
                  phase: "pushing",
                  label: `Uploading edits for "${lDoc.name}"…`,
                  detail: lDoc.name,
                  current: checkedLinks,
                  total: linksToCheck.length,
                  percent: stepPct(),
                });
                await replayIncrementalFromArchive({
                  srcOrigin: localOrigin,
                  srcToken: localToken,
                  srcDocId: link.localId,
                  dstOrigin: cloudOrigin,
                  dstToken: cloudToken,
                  dstDocId: link.cloudId,
                  afterSeq: link.lastLocalSeq ?? 0,
                });
                if (lDoc.name !== cDoc.name) {
                  await apiJson(cloudOrigin, cloudToken, "PATCH", `/documents/${encodeURIComponent(link.cloudId)}`, { name: lDoc.name }).catch(() => null);
                }
                const refreshedCloud = await apiJson(cloudOrigin, cloudToken, "GET", `/documents/${encodeURIComponent(link.cloudId)}/branches/main`);
                this.configStore.upsertLink(cloudOrigin, cloud.user.id, {
                  ...link,
                  name: lDoc.name,
                  lastLocalSeq: lHead.seq,
                  lastCloudSeq: refreshedCloud.seq,
                  lastContentHash: refreshedCloud.content_hash,
                  lastSyncedAt: Date.now(),
                  status: "synced",
                });
                summary.updatedCloud++;
              }
            } else if (pushLocal) {
              this._setProgress({
                phase: "pushing",
                label: `Saving branch for "${lDoc.name}"…`,
                detail: lDoc.name,
                current: checkedLinks,
                total: linksToCheck.length,
                percent: stepPct(),
              });
              const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
              const branchName = `offline-sync-${stamp}`;
              await apiJson(cloudOrigin, cloudToken, "POST", `/documents/${encodeURIComponent(link.cloudId)}/branches`, {
                name: branchName,
                from: `seq:main:${link.lastCloudSeq ?? 0}`,
              });
              await replayIncrementalFromArchive({
                srcOrigin: localOrigin,
                srcToken: localToken,
                srcDocId: link.localId,
                dstOrigin: cloudOrigin,
                dstToken: cloudToken,
                dstDocId: link.cloudId,
                dstBranch: branchName,
                afterSeq: link.lastLocalSeq ?? 0,
              });
              const zipBytes = await fetchArchiveBytes(cloudOrigin, cloudToken, link.cloudId, "main");
              const imported = await importArchiveBytes(localOrigin, localToken, localProject.id, zipBytes, cDoc.name);
              await apiJson(localOrigin, localToken, "DELETE", `/documents/${encodeURIComponent(link.localId)}`).catch(() => null);
              this.configStore.upsertLink(cloudOrigin, cloud.user.id, {
                ...link,
                localId: imported.document_id,
                name: cDoc.name,
                lastLocalSeq: imported.head_seq,
                lastCloudSeq: cHead.seq,
                lastContentHash: cHead.content_hash,
                lastSyncedAt: Date.now(),
                status: "branched",
                note: `Concurrent offline edits saved to branch "${branchName}" for 3-way merge`,
              });
              summary.conflictsBranched++;
            }
          } catch (err) {
            summary.errors.push(`${lDoc.name}: ${err.message}`);
          } finally {
            checkedLinks++;
            completedSteps++;
            this._setProgress({
              phase: "checking",
              label: `Checking linked documents (${checkedLinks} / ${linksToCheck.length})…`,
              detail: lDoc.name,
              current: checkedLinks,
              total: linksToCheck.length,
              percent: stepPct(),
            });
          }
        };

        let nextIdx = 0;
        const workers = Array.from({ length: Math.min(LINK_CHECK_CONCURRENCY, linksToCheck.length) }, async () => {
          while (nextIdx < linksToCheck.length) {
            const idx = nextIdx++;
            await reconcileOne(linksToCheck[idx]);
          }
        });
        await Promise.all(workers);
      }

      const linkedLocalIds = new Set(this.configStore.getLinks(cloudOrigin, cloud.user.id).links.map((x) => x.localId));
      const linkedCloudIds = new Set(this.configStore.getLinks(cloudOrigin, cloud.user.id).links.map((x) => x.cloudId));

      // 2. Push unlinked Local documents to Cloud.
      if (pushLocal && unlinkedLocalDocs.length > 0) {
        let pushedIdx = 0;
        for (const lDoc of unlinkedLocalDocs) {
          pushedIdx++;
          if (linkedLocalIds.has(lDoc.id)) {
            completedSteps++;
            continue;
          }
          try {
            this._setProgress({
              phase: "pushing",
              label: `Uploading local documents (${pushedIdx} / ${unlinkedLocalDocs.length})…`,
              detail: `Packaging "${lDoc.name}"…`,
              current: pushedIdx,
              total: unlinkedLocalDocs.length,
              percent: stepPct(0.1),
            });
            const zipBytes = await fetchArchiveBytes(localOrigin, localToken, lDoc.id, "main");
            const imported = await importArchiveBytes(cloudOrigin, cloudToken, cloudProject.id, zipBytes, undefined, {
              onUploadProgress: (done, total) => {
                const frac = total > 0 ? done / total : 1;
                const detail =
                  done >= total
                    ? `${lDoc.name} · Processing on server (${formatBytesMb(total)})…`
                    : `${lDoc.name} · ${formatBytesMb(done)} / ${formatBytesMb(total)}`;
                this._setProgress({
                  phase: "pushing",
                  label: `Uploading local documents (${pushedIdx} / ${unlinkedLocalDocs.length})…`,
                  detail,
                  current: pushedIdx,
                  total: unlinkedLocalDocs.length,
                  percent: stepPct(0.15 + frac * 0.8),
                  bytesDone: done,
                  bytesTotal: total,
                });
              },
            });
            const [lHead, cHead] = await Promise.all([
              apiJson(localOrigin, localToken, "GET", `/documents/${encodeURIComponent(lDoc.id)}/branches/main`),
              apiJson(cloudOrigin, cloudToken, "GET", `/documents/${encodeURIComponent(imported.document_id)}/branches/main`),
            ]);
            this.configStore.upsertLink(cloudOrigin, cloud.user.id, {
              localId: lDoc.id,
              cloudId: imported.document_id,
              name: lDoc.name,
              lastLocalSeq: lHead.seq,
              lastCloudSeq: cHead.seq,
              lastContentHash: cHead.content_hash,
              lastSyncedAt: Date.now(),
              status: "synced",
            });
            linkedLocalIds.add(lDoc.id);
            linkedCloudIds.add(imported.document_id);
            summary.pushed++;
          } catch (err) {
            summary.errors.push(`Upload "${lDoc.name}": ${err.message}`);
          } finally {
            completedSteps++;
            this._setProgress({
              phase: "pushing",
              label: `Uploading local documents (${pushedIdx} / ${unlinkedLocalDocs.length})…`,
              detail: lDoc.name,
              current: pushedIdx,
              total: unlinkedLocalDocs.length,
              percent: stepPct(),
            });
          }
        }
      }

      // 3. Pull unlinked Cloud documents to Local offline vault.
      if (pullCloud && unlinkedCloudDocs.length > 0) {
        let pulledIdx = 0;
        for (const cDoc of unlinkedCloudDocs) {
          pulledIdx++;
          if (linkedCloudIds.has(cDoc.id)) {
            completedSteps++;
            continue;
          }
          try {
            this._setProgress({
              phase: "pulling",
              label: `Downloading cloud documents (${pulledIdx} / ${unlinkedCloudDocs.length})…`,
              detail: cDoc.name,
              current: pulledIdx,
              total: unlinkedCloudDocs.length,
              percent: stepPct(0.1),
            });
            const zipBytes = await fetchArchiveBytes(cloudOrigin, cloudToken, cDoc.id, "main", {
              onDownloadProgress: (done, total) => {
                const frac = total > 0 ? Math.min(1, done / total) : 0.5;
                this._setProgress({
                  phase: "pulling",
                  label: `Downloading cloud documents (${pulledIdx} / ${unlinkedCloudDocs.length})…`,
                  detail:
                    total > 0
                      ? `${cDoc.name} · ${formatBytesMb(done)} / ${formatBytesMb(total)}`
                      : `${cDoc.name} · ${formatBytesMb(done)}`,
                  current: pulledIdx,
                  total: unlinkedCloudDocs.length,
                  percent: stepPct(0.1 + frac * 0.7),
                  bytesDone: done,
                  bytesTotal: total,
                });
              },
            });
            this._setProgress({
              phase: "pulling",
              label: `Saving locally (${pulledIdx} / ${unlinkedCloudDocs.length})…`,
              detail: `${cDoc.name} · ${formatBytesMb(zipBytes.byteLength)}`,
              current: pulledIdx,
              total: unlinkedCloudDocs.length,
              percent: stepPct(0.85),
            });
            const imported = await importArchiveBytes(localOrigin, localToken, localProject.id, zipBytes);
            const [lHead, cHead] = await Promise.all([
              apiJson(localOrigin, localToken, "GET", `/documents/${encodeURIComponent(imported.document_id)}/branches/main`),
              apiJson(cloudOrigin, cloudToken, "GET", `/documents/${encodeURIComponent(cDoc.id)}/branches/main`),
            ]);
            this.configStore.upsertLink(cloudOrigin, cloud.user.id, {
              localId: imported.document_id,
              cloudId: cDoc.id,
              name: cDoc.name,
              lastLocalSeq: lHead.seq,
              lastCloudSeq: cHead.seq,
              lastContentHash: cHead.content_hash,
              lastSyncedAt: Date.now(),
              status: "synced",
            });
            linkedLocalIds.add(imported.document_id);
            linkedCloudIds.add(cDoc.id);
            summary.pulled++;
          } catch (err) {
            summary.errors.push(`Download "${cDoc.name}": ${err.message}`);
          } finally {
            completedSteps++;
            this._setProgress({
              phase: "pulling",
              label: `Downloading cloud documents (${pulledIdx} / ${unlinkedCloudDocs.length})…`,
              detail: cDoc.name,
              current: pulledIdx,
              total: unlinkedCloudDocs.length,
              percent: stepPct(),
            });
          }
        }
      }

      summary.finishedAt = Date.now();
      this.lastSummary = summary;
      if (summary.errors.length) {
        this.lastError = summary.errors[0];
      }
      await this.inspectPendingLocal({ force: true });
      this._setProgress({
        phase: summary.errors.length ? "error" : "done",
        label: summary.errors.length ? "Sync completed with warnings" : "Sync complete",
        detail: summary.errors[0] || "",
        current: totalSteps,
        total: totalSteps,
        percent: 100,
      });
      return summary;
    } catch (err) {
      this.lastError = err.message || String(err);
      this._setProgress({ phase: "error", label: "Sync failed", detail: this.lastError, percent: 100 });
      throw err;
    } finally {
      this.syncing = false;
    }
  }

  async activeTarget() {
    const cloud = this.configStore.state.cloud;
    if (cloud && !cloud.offlineMode) {
      return { origin: cloud.url, token: cloud.token, mode: "cloud" };
    }
    const token = await this.localSidecar.ensureLocalSession();
    return { origin: this.localSidecar.origin(), token, mode: "local" };
  }

  async exportArchiveToFile(docId, destPath) {
    const target = await this.activeTarget();
    const bytes = await fetchArchiveBytes(target.origin, target.token, docId);
    writeFileSync(destPath, bytes);
    return { bytes: bytes.byteLength, path: destPath };
  }

  async importArchiveFromFile(srcPath) {
    const bytes = new Uint8Array(readFileSync(srcPath));
    const target = await this.activeTarget();
    const project = await ensureTargetProject(
      target.origin,
      target.token,
      target.mode === "cloud" ? "My Documents" : "Local Documents",
    );
    const imported = await importArchiveBytes(target.origin, target.token, project.id, bytes);
    if (target.mode === "cloud") {
      // Trigger background sync so the local offline vault gets a copy too.
      this.syncAll({ pushLocal: false, pullCloud: true }).catch(() => null);
    }
    return imported;
  }
}
