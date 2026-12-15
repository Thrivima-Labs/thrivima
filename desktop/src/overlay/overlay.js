/**
 * Thrivima Desktop Cloud Account & Bidirectional Sync UI Overlay.
 *
 * Injected only inside the Desktop App by `DesktopGateway` so `apps/web`
 * remains 100% unmodified for web builds and CI bundle budgets.
 */

const DESKTOP_NONCE = "__THRIVIMA_DESKTOP_NONCE__";

let state = {
  mode: "local",
  cloudSignedIn: false,
  offlineMode: false,
  autoSync: true,
  syncModeChosen: false,
  cloudUrl: "https://thrivima.com",
  cloudUser: null,
  syncing: false,
  progress: null,
  linkedDocuments: 0,
  linkedLocalIds: [],
  linkedCloudIds: [],
  localDocCount: 0,
  pendingLocalCount: 0,
  pendingLocalDocs: [],
  lastSyncedAt: null,
  lastSummary: null,
  lastError: null,
};

let modalOpen = false;
let authMethod = "password"; // "password" | "token"
let mfaPending = null; // { url, pendingToken, step, requiredBy, autoSync }
let draftEmail = "";
let draftToken = "";
let draftAutoSync = true;
let draftAutoSyncTouched = false;
let formError = null;
let formNotice = null;
let busy = false;
let syncStarting = false;
let syncingDocId = null;
let dismissedBannerKey = null;
let syncPollTimer = null;
let statusFetchInFlight = false;
let lastSyncOpts = { pushLocal: true, pullCloud: true };
let completionToast = null;
let completionToastTimer = null;

async function desktopApi(method, path, body) {
  const r = await fetch(`/__desktop/api${path}`, {
    method,
    headers: {
      "x-thrivima-desktop-nonce": DESKTOP_NONCE,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new Error(json?.error || r.statusText || `HTTP ${r.status}`);
  }
  return json;
}

// Rewrite clipboard share/MCP URLs from 127.0.0.1:<port> to the connected Cloud origin when in Cloud Mode.
if (navigator.clipboard?.writeText) {
  const origWriteText = navigator.clipboard.writeText.bind(navigator.clipboard);
  navigator.clipboard.writeText = async (text) => {
    let out = String(text ?? "");
    if (state.mode === "cloud" && state.cloudUrl && out.startsWith(window.location.origin)) {
      out = `${state.cloudUrl}${out.slice(window.location.origin.length)}`;
    }
    return origWriteText(out);
  };
}

function formatAgo(ts) {
  if (!ts) return "Never";
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 10) return "Just now";
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  return `${hr}h ago`;
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue;
    if (k === "className") node.className = v;
    else if (k === "textContent") node.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (typeof v === "boolean") {
      if (v) node.setAttribute(k, "");
      if (k in node) node[k] = v;
    } else node.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c == null) continue;
    node.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

function pendingKey() {
  const ids = (state.pendingLocalDocs || []).map((d) => `${d.localId}:${d.status}:${d.pendingOps || 0}`).join(",");
  return `${state.cloudUser?.id || ""}|${state.autoSync ? "auto" : "manual"}|${state.syncModeChosen ? "1" : "0"}|${ids}`;
}

function formatSyncSummary(s) {
  if (!s) return null;
  if (s.error) return `Sync warning: ${s.error}`;
  const parts = [];
  if (s.pushed) parts.push(`${s.pushed} local uploaded to cloud`);
  if (s.pulled) parts.push(`${s.pulled} cloud saved locally`);
  if (s.updatedCloud) parts.push(`${s.updatedCloud} cloud updated`);
  if (s.updatedLocal) parts.push(`${s.updatedLocal} local updated`);
  if (s.conflictsBranched) parts.push(`${s.conflictsBranched} conflict saved as branch`);
  if (!parts.length) parts.push(`All ${s.unchanged ?? state.linkedDocuments} linked documents up to date`);
  return parts.join(" · ");
}

function reloadWorkspace() {
  window.location.hash = "#/";
  window.location.reload();
}

function refreshDashboardIfOnHome(didPush, didPull = false) {
  const needsReload = state.mode === "cloud" ? didPush : didPull;
  if (!needsReload) return;
  const h = window.location.hash || "";
  if (h === "" || h === "#" || h === "#/") {
    window.location.reload();
  }
}

function isSyncActive() {
  return Boolean(state.syncing || syncStarting);
}

function getActiveProgress() {
  const p = state.progress;
  if (p && (state.syncing || p.phase === "listing" || p.phase === "checking" || p.phase === "pushing" || p.phase === "pulling")) {
    return {
      phase: p.phase || "listing",
      label: p.label || "Syncing…",
      detail: p.detail || "",
      percent: Math.max(0, Math.min(100, Math.round(Number(p.percent) || 0))),
    };
  }
  return {
    phase: "listing",
    label: "Connecting to Thrivima Cloud…",
    detail: state.cloudUrl || "",
    percent: 4,
  };
}

function clearCompletionToast() {
  completionToast = null;
  if (completionToastTimer) {
    clearTimeout(completionToastTimer);
    completionToastTimer = null;
  }
}

function setCompletionToast(toast, autoHideMs = 0) {
  clearCompletionToast();
  completionToast = toast;
  if (autoHideMs > 0) {
    completionToastTimer = setTimeout(() => {
      completionToast = null;
      completionToastTimer = null;
      renderProgressCard();
      renderBanner();
    }, autoHideMs);
  }
}

function ensureProgressPoller() {
  if (isSyncActive()) {
    if (!syncPollTimer) {
      syncPollTimer = setInterval(() => {
        void refreshStatus();
      }, 350);
    }
  } else if (syncPollTimer) {
    clearInterval(syncPollTimer);
    syncPollTimer = null;
  }
}

function handleSyncSettled(prevFinishedAt) {
  syncingDocId = null;
  const p = state.progress;
  const hasNewSummary = Boolean(state.lastSummary && state.lastSummary.finishedAt && state.lastSummary.finishedAt !== prevFinishedAt);

  if (p?.phase === "error" || (state.lastError && !hasNewSummary)) {
    formError = state.lastError || p?.detail || "Sync failed";
    formNotice = null;
    if (!modalOpen) {
      setCompletionToast({
        kind: "error",
        label: p?.label || "Sync failed",
        detail: formError,
      });
    }
    return;
  }

  formError = null;
  if (hasNewSummary) {
    const summaryText = formatSyncSummary(state.lastSummary);
    formNotice = summaryText;
    if (state.lastError) {
      formError = state.lastError;
    }
    if (!modalOpen) {
      setCompletionToast(
        {
          kind: state.lastError ? "error" : "done",
          label: state.lastError ? "Sync finished with warnings" : "Sync complete",
          detail: state.lastError || summaryText,
        },
        state.lastError ? 0 : 4500,
      );
    }
    const didPush = Boolean((state.lastSummary.pushed || 0) + (state.lastSummary.updatedCloud || 0) > 0);
    const didPull = Boolean((state.lastSummary.pulled || 0) + (state.lastSummary.updatedLocal || 0) > 0);
    refreshDashboardIfOnHome(didPush, didPull);
    return;
  }

  if (p?.phase === "done") {
    formNotice = p.label || "Sync complete";
    if (!modalOpen) {
      setCompletionToast(
        {
          kind: "done",
          label: p.label || "Sync complete",
          detail: p.detail || "",
        },
        4500,
      );
    }
    const didPush = /^(Uploaded|Updated|Saved branch) /.test(p.label || "") && !/^Updated local /.test(p.label || "");
    const didPull = /^(Saved "|Updated local )/.test(p.label || "");
    refreshDashboardIfOnHome(didPush, didPull);
  }
}

async function runManualSyncAll({ pushLocal = true, pullCloud = true } = {}) {
  if (busy || isSyncActive()) return;
  const prevFinishedAt = state.lastSummary?.finishedAt ?? null;
  lastSyncOpts = { pushLocal, pullCloud };
  syncStarting = true;
  formError = null;
  formNotice = null;
  clearCompletionToast();
  renderAll();
  try {
    const r = await desktopApi("POST", "/sync", { pushLocal, pullCloud, async: true });
    state = r.status;
    syncStarting = false;
    if (!state.syncing) {
      handleSyncSettled(prevFinishedAt);
    }
  } catch (e) {
    syncStarting = false;
    formError = e.message;
    if (!modalOpen) {
      setCompletionToast({ kind: "error", label: "Sync failed", detail: e.message });
    }
  } finally {
    ensureProgressPoller();
    renderAll();
  }
}

async function setAutoSyncPreference(autoSync, { syncNow = true } = {}) {
  if (busy || isSyncActive()) return;
  const prevFinishedAt = state.lastSummary?.finishedAt ?? null;
  busy = true;
  formError = null;
  formNotice = null;
  clearCompletionToast();
  renderAll();
  try {
    const r = await desktopApi("POST", "/sync-prefs", { autoSync, syncNow, async: true });
    state = r.status;
    if (r.started) {
      lastSyncOpts = { pushLocal: true, pullCloud: true };
      if (!state.syncing) {
        handleSyncSettled(prevFinishedAt);
      }
    } else if (r.sync) {
      formNotice = formatSyncSummary(r.sync);
      const didPush = Boolean((r.sync.pushed || 0) + (r.sync.updatedCloud || 0) > 0);
      refreshDashboardIfOnHome(didPush);
    } else {
      formNotice = autoSync
        ? "Auto-sync enabled: local documents sync automatically while online."
        : "Manual sync enabled: use Sync to Cloud whenever you want to upload local documents.";
    }
  } catch (e) {
    formError = e.message;
  } finally {
    busy = false;
    ensureProgressPoller();
    renderAll();
  }
}

async function runSingleDocSync(target) {
  if (busy || isSyncActive()) return;
  const payload = typeof target === "string" ? { localId: target } : { ...target };
  const prevFinishedAt = state.lastSummary?.finishedAt ?? null;
  syncStarting = true;
  syncingDocId = payload.localId || payload.cloudId || null;
  formError = null;
  formNotice = null;
  clearCompletionToast();
  renderAll();
  try {
    const r = await desktopApi("POST", "/sync-doc", { ...payload, async: true });
    state = r.status;
    syncStarting = false;
    if (!state.syncing) {
      handleSyncSettled(prevFinishedAt);
    }
  } catch (e) {
    syncStarting = false;
    syncingDocId = null;
    formError = e.message;
    if (!modalOpen) {
      setCompletionToast({ kind: "error", label: "Document sync failed", detail: e.message });
    }
  } finally {
    ensureProgressPoller();
    renderAll();
  }
}

/**
 * Exposes a context-menu action for individual document cards/rows in Home.tsx
 * so users can right-click any document to sync it directly to/from Thrivima Cloud.
 */
function getDocSyncMenuItem(doc) {
  if (!doc || !doc.id || doc.trashed) return null;
  const locked = busy || isSyncActive();
  const lockProps = locked ? { disabled: true, disabledReason: "A sync is currently in progress" } : {};

  if (!state.cloudSignedIn) {
    return {
      label: "Sync to Cloud…",
      icon: "upload",
      ...lockProps,
      onSelect: () => openModal(),
    };
  }

  const pendingDocs = state.pendingLocalDocs || [];
  if (state.mode === "local") {
    const pending = pendingDocs.find((p) => p.localId === doc.id);
    const isLinked = (state.linkedLocalIds || []).includes(doc.id);
    const label =
      !isLinked || pending?.status === "new"
        ? "Sync to Cloud"
        : pending?.status === "modified"
          ? "Sync changes to Cloud"
          : "Sync with Cloud";
    const icon = !isLinked || pending ? "upload" : "sync";
    return {
      label,
      icon,
      ...lockProps,
      onSelect: () => void runSingleDocSync({ localId: doc.id }),
    };
  }

  // Live Cloud mode: doc.id is a Cloud document id.
  const pending = pendingDocs.find((p) => p.cloudId === doc.id);
  if (pending) {
    return {
      label: "Sync local edits to Cloud",
      icon: "upload",
      ...lockProps,
      onSelect: () => void runSingleDocSync({ localId: pending.localId }),
    };
  }
  const isLinked = (state.linkedCloudIds || []).includes(doc.id);
  return {
    label: isLinked ? "Sync with Local Vault" : "Save to Local Vault",
    icon: isLinked ? "sync" : "download",
    ...lockProps,
    onSelect: () => void runSingleDocSync({ cloudId: doc.id }),
  };
}

window.__thrivimaDesktop = {
  getDocSyncMenuItem,
  syncDocument: (target) => runSingleDocSync(target),
  openCloudDialog: () => openModal(),
};

// ---------- Header Status Bar (Cloud Chip + Quick Manual Sync Button) ----------
const headerBar = document.createElement("div");
headerBar.className = "td-header-bar";

const manualSyncBtn = document.createElement("button");
manualSyncBtn.type = "button";
manualSyncBtn.className = "td-chip td-chip--sync";
manualSyncBtn.setAttribute("data-testid", "desktop-manual-sync-btn");
manualSyncBtn.hidden = true;
manualSyncBtn.addEventListener("click", () => {
  void runManualSyncAll({ pushLocal: true, pullCloud: false });
});

const chip = document.createElement("button");
chip.type = "button";
chip.className = "td-chip";
chip.setAttribute("data-testid", "desktop-cloud-chip");
chip.addEventListener("click", () => openModal());

// A newer version (updates.mjs): opens the native update dialog (Download, Skip
// This Version, Remind Me Later).
const updateBtn = document.createElement("button");
updateBtn.type = "button";
updateBtn.className = "td-chip td-chip--update";
updateBtn.setAttribute("data-testid", "desktop-update-btn");
updateBtn.hidden = true;
updateBtn.addEventListener("click", () => {
  void desktopApi("POST", "/update/prompt").catch(() => null);
});

headerBar.append(updateBtn, manualSyncBtn, chip);

function renderUpdateButton() {
  const u = state.update;
  updateBtn.hidden = !(u && u.prompt && u.available);
  if (!updateBtn.hidden) {
    updateBtn.textContent = `Update ${u.available.version}`;
    updateBtn.title = `Thrivima ${u.available.version} is available (you have ${u.current}). Click to see what's new and download it.`;
  }
}

function renderChip() {
  renderUpdateButton();
  chip.innerHTML = "";
  const dot = document.createElement("span");
  dot.className = "td-dot";

  const label = document.createElement("span");
  const sub = document.createElement("span");

  const pending = state.pendingLocalCount || 0;
  const activeSync = isSyncActive();
  const showQuickManual =
    state.cloudSignedIn && !state.offlineMode && !state.autoSync && pending > 0 && !activeSync && !busy;

  manualSyncBtn.hidden = !showQuickManual;
  if (showQuickManual) {
    manualSyncBtn.disabled = busy || activeSync;
    manualSyncBtn.textContent = `↑ Sync to Cloud (${pending})`;
    manualSyncBtn.title = `Upload ${pending} local ${pending === 1 ? "document" : "documents"} to ${state.cloudUrl}`;
  }

  if (activeSync || busy) {
    dot.classList.add("td-dot--syncing");
    if (activeSync) {
      const p = getActiveProgress();
      label.textContent = p.percent > 5 ? `Syncing ${p.percent}%` : "Syncing…";
      chip.title = p.detail ? `${p.label} — ${p.detail}` : p.label;
    } else {
      label.textContent = "Working…";
      chip.title = "Updating Thrivima Cloud connection";
    }
    chip.append(dot, label);
    return;
  }

  if (state.cloudSignedIn && !state.offlineMode) {
    dot.classList.add("td-dot--cloud");
    label.textContent = "Cloud";
    sub.className = "td-chip-sub";
    sub.textContent = state.cloudUser?.email || state.cloudUser?.name || "Connected";
    const modeTag = document.createElement("span");
    modeTag.className = `td-chip-mode${state.autoSync ? "" : " is-manual"}`;
    modeTag.textContent = state.autoSync ? "Auto" : "Manual";
    chip.title = `Connected to ${state.cloudUrl} (${state.autoSync ? "Auto-sync" : "Manual sync"}, ${state.linkedDocuments} synced docs${pending ? `, ${pending} local pending` : ""}). Click to manage Cloud Sync.`;
    chip.append(dot, label, sub, modeTag);
  } else if (state.cloudSignedIn && state.offlineMode) {
    dot.classList.add("td-dot--offline");
    label.textContent = "Local (Offline)";
    sub.className = "td-chip-sub";
    sub.textContent = pending > 0 ? `${pending} to sync` : state.cloudUser?.email || "";
    chip.title = "Working in local offline vault. Click to reconnect and sync with Cloud.";
    chip.append(dot, label, sub);
  } else {
    label.textContent = "Local";
    sub.className = "td-chip-cta";
    sub.textContent = "Sign in to Cloud";
    chip.title = "Documents are stored locally on this computer. Click to sign in and sync with Thrivima Cloud.";
    chip.append(dot, label, sub);
  }
}

function mountChip() {
  const headerEnd = document.querySelector(".sh-header-end");
  if (headerEnd) {
    headerBar.classList.remove("td-header-bar--floating");
    if (headerBar.parentElement !== headerEnd) {
      headerEnd.insertBefore(headerBar, headerEnd.firstChild);
    }
  } else if (headerBar.parentElement !== document.body) {
    headerBar.classList.add("td-header-bar--floating");
    document.body.appendChild(headerBar);
  }
}

// ---------- Proactive Prompt Banner for Unsynced Local Documents ----------
let bannerEl = null;

function renderBanner() {
  const pending = state.pendingLocalDocs || [];
  const shouldShow =
    state.cloudSignedIn &&
    !state.offlineMode &&
    pending.length > 0 &&
    !busy &&
    !isSyncActive() &&
    !completionToast &&
    !modalOpen &&
    (!state.syncModeChosen || !state.autoSync) &&
    dismissedBannerKey !== pendingKey();

  if (!shouldShow) {
    if (bannerEl) {
      bannerEl.remove();
      bannerEl = null;
    }
    return;
  }

  if (!bannerEl) {
    bannerEl = el("aside", {
      className: "td-banner",
      role: "status",
      "data-testid": "desktop-local-sync-banner",
    });
    document.body.appendChild(bannerEl);
  }
  bannerEl.innerHTML = "";

  const count = pending.length;
  const previewNames = pending
    .slice(0, 3)
    .map((d) => d.name)
    .join(", ");
  const extra = count > 3 ? ` + ${count - 3} more` : "";
  const askingFirstTime = !state.syncModeChosen;

  const head = el("div", { className: "td-banner-head" }, [
    el("div", { className: "td-banner-title" }, [
      el("span", { className: "td-dot td-dot--offline" }),
      `${count} local ${count === 1 ? "document" : "documents"} not yet in Cloud`,
    ]),
    el("button", {
      type: "button",
      className: "td-close",
      "aria-label": "Dismiss sync prompt",
      textContent: "×",
      onClick: () => {
        dismissedBannerKey = pendingKey();
        renderBanner();
      },
    }),
  ]);

  const docSummary = el("div", {
    className: "td-banner-docs",
    textContent: `${previewNames}${extra}`,
    title: pending.map((d) => d.name).join(", "),
  });

  const desc = el("p", {
    className: "td-banner-desc",
    textContent: askingFirstTime
      ? "Choose whether locally created documents should auto-sync to Thrivima Cloud or upload only when you click Sync."
      : "Manual sync is enabled. Click Sync to Cloud when you want to upload your local documents.",
  });

  const actions = el("div", { className: "td-banner-actions" }, [
    ...(askingFirstTime
      ? [
          el("button", {
            type: "button",
            className: "td-btn td-btn--primary td-btn--sm",
            "data-testid": "desktop-banner-autosync",
            textContent: "Enable Auto-sync",
            onClick: () => void setAutoSyncPreference(true, { syncNow: true }),
          }),
          el("button", {
            type: "button",
            className: "td-btn td-btn--sm",
            "data-testid": "desktop-banner-manual",
            textContent: "Use Manual Sync",
            onClick: () => void setAutoSyncPreference(false, { syncNow: false }),
          }),
        ]
      : [
          el("button", {
            type: "button",
            className: "td-btn td-btn--primary td-btn--sm",
            "data-testid": "desktop-banner-sync-now",
            textContent: `Sync to Cloud (${count})`,
            onClick: () => void runManualSyncAll({ pushLocal: true, pullCloud: false }),
          }),
          el("button", {
            type: "button",
            className: "td-btn td-btn--sm",
            "data-testid": "desktop-banner-enable-auto",
            textContent: "Switch to Auto-sync",
            onClick: () => void setAutoSyncPreference(true, { syncNow: true }),
          }),
        ]),
    el("button", {
      type: "button",
      className: "td-link-btn",
      textContent: "Review…",
      onClick: () => openModal(),
    }),
  ]);

  bannerEl.append(head, docSummary, desc, actions);
}

// ---------- Live Sync Progress Bar (Floating Corner Card + In-Modal Box) ----------
let progressCardEl = null;

function applyProgressToContainer(container, p) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(p.percent) || 0)));
  const indeterminate = pct <= 6 && (p.phase === "listing" || p.phase === "checking");
  const labelEl = container.querySelector("[data-td-progress-label]");
  const pctEl = container.querySelector("[data-td-progress-pct]");
  const fillEl = container.querySelector("[data-td-progress-fill]");
  const detailEl = container.querySelector("[data-td-progress-detail]");
  if (labelEl) {
    labelEl.textContent = p.label || "Syncing…";
    labelEl.title = p.label || "Syncing…";
  }
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (fillEl) {
    fillEl.classList.toggle("is-indeterminate", indeterminate);
    fillEl.style.width = `${indeterminate ? 34 : Math.max(4, pct)}%`;
  }
  if (detailEl) {
    detailEl.textContent = p.detail || "";
    detailEl.title = p.detail || "";
    detailEl.hidden = !p.detail;
  }
}

function buildProgressBox(p) {
  const box = el("div", { className: "td-progress-box", "data-testid": "desktop-sync-progress-box", "data-td-live-progress": "1" }, [
    el("div", { className: "td-progress-head" }, [
      el("div", { className: "td-progress-title" }, [
        el("span", { className: "td-dot td-dot--syncing" }),
        el("span", { className: "td-progress-label", "data-td-progress-label": "1" }),
      ]),
      el("span", { className: "td-progress-pct", "data-td-progress-pct": "1" }),
    ]),
    el("div", { className: "td-progress-track", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" }, [
      el("div", { className: "td-progress-fill", "data-td-progress-fill": "1" }),
    ]),
    el("div", { className: "td-progress-detail", "data-td-progress-detail": "1" }),
  ]);
  applyProgressToContainer(box, p);
  return box;
}

function renderProgressCard() {
  const active = isSyncActive();
  const showActive = active && !modalOpen;
  const showToast = !active && Boolean(completionToast) && !modalOpen;

  if (!showActive && !showToast) {
    if (progressCardEl) {
      progressCardEl.remove();
      progressCardEl = null;
    }
    return;
  }

  if (showActive) {
    const p = getActiveProgress();
    if (progressCardEl && progressCardEl.dataset.mode === "active") {
      applyProgressToContainer(progressCardEl, p);
      return;
    }
    if (!progressCardEl) {
      progressCardEl = el("aside", {
        className: "td-progress-card",
        role: "status",
        "aria-live": "polite",
        "data-testid": "desktop-sync-progress-card",
      });
      document.body.appendChild(progressCardEl);
    }
    progressCardEl.className = "td-progress-card";
    progressCardEl.dataset.mode = "active";
    progressCardEl.innerHTML = "";
    progressCardEl.append(
      el("div", { className: "td-progress-head" }, [
        el("div", { className: "td-progress-title" }, [
          el("span", { className: "td-dot td-dot--syncing" }),
          el("span", { className: "td-progress-label", "data-td-progress-label": "1" }),
        ]),
        el("div", { className: "td-progress-right" }, [
          el("span", { className: "td-progress-pct", "data-td-progress-pct": "1" }),
          el("button", {
            type: "button",
            className: "td-link-btn",
            textContent: "Details",
            onClick: () => openModal(),
          }),
        ]),
      ]),
      el("div", { className: "td-progress-track", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" }, [
        el("div", { className: "td-progress-fill", "data-td-progress-fill": "1" }),
      ]),
      el("div", { className: "td-progress-detail", "data-td-progress-detail": "1" }),
    );
    applyProgressToContainer(progressCardEl, p);
    return;
  }

  // Completion / error toast card when modal is closed.
  if (!progressCardEl) {
    progressCardEl = el("aside", {
      className: "td-progress-card",
      role: "status",
      "aria-live": "polite",
      "data-testid": "desktop-sync-progress-card",
    });
    document.body.appendChild(progressCardEl);
  }
  const isErr = completionToast.kind === "error";
  progressCardEl.className = `td-progress-card ${isErr ? "td-progress-card--error" : "td-progress-card--done"}`;
  progressCardEl.dataset.mode = isErr ? "error" : "done";
  progressCardEl.innerHTML = "";

  const fill = el("div", { className: `td-progress-fill ${isErr ? "is-error" : "is-done"}` });
  fill.style.width = "100%";

  progressCardEl.append(
    el("div", { className: "td-progress-head" }, [
      el("div", { className: "td-progress-title" }, [
        el("span", { className: `td-dot ${isErr ? "td-dot--error" : "td-dot--cloud"}` }),
        el("span", { className: "td-progress-label", textContent: completionToast.label }),
      ]),
      el("button", {
        type: "button",
        className: "td-close",
        "aria-label": "Dismiss sync status",
        textContent: "×",
        onClick: () => {
          clearCompletionToast();
          renderProgressCard();
          renderBanner();
        },
      }),
    ]),
    el("div", { className: "td-progress-track" }, [fill]),
    completionToast.detail
      ? el("div", { className: "td-progress-detail td-progress-detail--wrap", textContent: completionToast.detail })
      : null,
    isErr
      ? el("div", { className: "td-banner-actions" }, [
          el("button", {
            type: "button",
            className: "td-btn td-btn--primary td-btn--sm",
            textContent: "Retry Sync",
            onClick: () => void runManualSyncAll(lastSyncOpts),
          }),
          el("button", {
            type: "button",
            className: "td-link-btn",
            textContent: "Cloud Settings…",
            onClick: () => {
              clearCompletionToast();
              openModal();
            },
          }),
        ])
      : null,
  );
}

function updateLiveProgressDom() {
  const p = getActiveProgress();
  if (scrimEl) {
    const box = scrimEl.querySelector("[data-td-live-progress]");
    if (box) applyProgressToContainer(box, p);
  }
  renderProgressCard();
}

// ---------- Cloud Sign-In & Sync Modal ----------
let scrimEl = null;

function closeModal() {
  modalOpen = false;
  mfaPending = null;
  formError = null;
  formNotice = null;
  if (scrimEl) {
    scrimEl.remove();
    scrimEl = null;
  }
  renderBanner();
  renderProgressCard();
}

function openModal() {
  modalOpen = true;
  clearCompletionToast();
  formError = null;
  if (!draftAutoSyncTouched) {
    draftAutoSync = state.autoSync !== false;
  }
  renderBanner();
  renderProgressCard();
  renderModal();
  void refreshStatus();
}

function renderSyncModeSwitch(currentAutoSync, onSelect, locked = false) {
  return el("div", { className: "td-tabs", role: "radiogroup", "aria-label": "Local document sync preference" }, [
    el("button", {
      type: "button",
      role: "radio",
      className: "td-tab",
      "aria-checked": String(currentAutoSync),
      "aria-selected": String(currentAutoSync),
      "data-testid": "desktop-sync-mode-auto",
      disabled: busy || locked,
      textContent: "Auto-sync",
      onClick: () => onSelect(true),
    }),
    el("button", {
      type: "button",
      role: "radio",
      className: "td-tab",
      "aria-checked": String(!currentAutoSync),
      "aria-selected": String(!currentAutoSync),
      "data-testid": "desktop-sync-mode-manual",
      disabled: busy || locked,
      textContent: "Manual sync",
      onClick: () => onSelect(false),
    }),
  ]);
}

function renderModal() {
  if (!modalOpen) return;
  if (!scrimEl) {
    scrimEl = el("div", {
      className: "td-scrim",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Thrivima Cloud & Sync",
      onClick: (e) => {
        if (e.target === scrimEl && !busy) closeModal();
      },
    });
    document.body.appendChild(scrimEl);
  }
  scrimEl.innerHTML = "";

  const head = el("div", { className: "td-modal-head" }, [
    el("h2", { className: "td-modal-title", textContent: state.cloudSignedIn ? "Thrivima Cloud & Sync" : "Sign in to Thrivima Cloud" }),
    el("button", { type: "button", className: "td-close", "aria-label": "Close", textContent: "×", onClick: () => !busy && closeModal() }),
  ]);

  const body = el("div", { className: "td-modal-body" });

  if (state.cloudSignedIn) {
    const activeSync = isSyncActive();
    const syncLocked = busy || activeSync;

    const modeBadge = el("span", { className: "td-badge" }, [
      el("span", { className: `td-dot ${activeSync ? "td-dot--syncing" : state.offlineMode ? "td-dot--offline" : "td-dot--cloud"}` }),
      activeSync
        ? "Syncing…"
        : state.offlineMode
          ? "Offline Local Vault"
          : state.autoSync
            ? "Live Cloud · Auto-sync"
            : "Live Cloud · Manual sync",
    ]);

    body.append(
      el("div", { className: "td-card" }, [
        el("div", { className: "td-card-row" }, [
          el("span", { className: "td-card-name", textContent: state.cloudUser?.name || "Cloud Account" }),
          modeBadge,
        ]),
        el("div", { className: "td-card-meta", textContent: state.cloudUser?.email || "" }),
        el("div", { className: "td-card-meta", textContent: `Server: ${state.cloudUrl}` }),
        el("div", {
          className: "td-card-meta",
          textContent: `${state.linkedDocuments} synced ${state.linkedDocuments === 1 ? "document" : "documents"} · Last synced: ${formatAgo(state.lastSyncedAt)}`,
        }),
      ]),
    );

    if (activeSync) {
      body.append(buildProgressBox(getActiveProgress()));
    }

    // Sync Preference Card (Auto-sync vs Manual sync)
    body.append(
      el("div", { className: "td-card" }, [
        el("div", { className: "td-card-row" }, [
          el("span", { className: "td-card-name", textContent: "Local document sync" }),
          el("span", {
            className: "td-card-meta",
            textContent: state.autoSync ? "Automatic" : "On demand",
          }),
        ]),
        renderSyncModeSwitch(
          state.autoSync,
          (nextAuto) => {
            if (nextAuto === state.autoSync && state.syncModeChosen) return;
            void setAutoSyncPreference(nextAuto, { syncNow: nextAuto });
          },
          activeSync,
        ),
        el("div", {
          className: "td-card-meta",
          textContent: state.autoSync
            ? "Locally created and offline-edited documents automatically sync to Thrivima Cloud when online."
            : "Local documents stay on this computer until you click Sync to Cloud in the top bar or below.",
        }),
      ]),
    );

    // Pending Local Documents List (when user has unsynced local docs)
    const pending = state.pendingLocalDocs || [];
    if (pending.length > 0) {
      const list = el(
        "div",
        { className: "td-pending-list" },
        pending.map((doc) => {
          const isThisSyncing = syncingDocId === doc.localId;
          const badgeText =
            doc.status === "modified"
              ? `Modified (${doc.pendingOps || 1} ${doc.pendingOps === 1 ? "edit" : "edits"})`
              : "New local";
          return el("div", { className: "td-pending-row" }, [
            el("div", { className: "td-pending-info" }, [
              el("span", { className: "td-pending-name", textContent: doc.name, title: doc.name }),
              el("span", { className: "td-pending-meta", textContent: badgeText }),
            ]),
            el("button", {
              type: "button",
              className: "td-btn td-btn--sm",
              disabled: syncLocked,
              textContent: isThisSyncing ? "Syncing…" : "Sync",
              title: `Upload "${doc.name}" to Thrivima Cloud`,
              onClick: () => void runSingleDocSync({ localId: doc.localId }),
            }),
          ]);
        }),
      );

      body.append(
        el("div", { className: "td-card td-card--pending", "data-testid": "desktop-pending-local-card" }, [
          el("div", { className: "td-card-row" }, [
            el("span", {
              className: "td-card-name",
              textContent: `Local documents not yet in Cloud (${pending.length})`,
            }),
            el("button", {
              type: "button",
              className: "td-btn td-btn--primary td-btn--sm",
              disabled: syncLocked,
              textContent: activeSync ? "Syncing…" : "Sync All Local",
              onClick: () => void runManualSyncAll({ pushLocal: true, pullCloud: false }),
            }),
          ]),
          list,
        ]),
      );
    }

    if (!activeSync) {
      const summaryText = formNotice || formatSyncSummary(state.lastSummary);
      if (summaryText) {
        body.append(el("div", { className: "td-notice", textContent: summaryText }));
      }
      if (formError || state.lastError) {
        body.append(el("div", { className: "td-alert", textContent: formError || state.lastError }));
      }
    }

    body.append(
      el("div", { className: "td-actions td-actions--split" }, [
        el("button", {
          type: "button",
          className: "td-btn td-btn--danger",
          disabled: syncLocked,
          textContent: "Sign out (Stay Local)",
          onClick: async () => {
            busy = true;
            renderAll();
            try {
              await desktopApi("POST", "/cloud/logout");
              reloadWorkspace();
            } catch (e) {
              formError = e.message;
              busy = false;
              renderAll();
            }
          },
        }),
        el("div", { className: "td-actions" }, [
          el("button", {
            type: "button",
            className: "td-btn",
            disabled: syncLocked,
            textContent: state.offlineMode ? "Go Online (Cloud)" : "Work Offline",
            onClick: async () => {
              busy = true;
              formError = null;
              renderAll();
              try {
                await desktopApi("POST", "/mode", { offlineMode: !state.offlineMode });
                reloadWorkspace();
              } catch (e) {
                formError = e.message;
                busy = false;
                renderAll();
              }
            },
          }),
          el("button", {
            type: "button",
            className: "td-btn td-btn--primary",
            disabled: syncLocked,
            textContent: activeSync ? "Syncing…" : "Sync Now",
            onClick: () => void runManualSyncAll({ pushLocal: true, pullCloud: true }),
          }),
        ]),
      ]),
    );
  } else if (mfaPending) {
    // Two-Step Verification prompt
    const codeInput = el("input", {
      className: "td-input",
      type: "text",
      inputmode: "numeric",
      autocomplete: "one-time-code",
      placeholder: "6-digit code or recovery code",
      required: true,
    });

    const form = el(
      "form",
      {
        onSubmit: async (e) => {
          e.preventDefault();
          busy = true;
          formError = null;
          renderAll();
          try {
            await desktopApi("POST", "/cloud/login-2fa", {
              url: mfaPending.url,
              pendingToken: mfaPending.pendingToken,
              code: codeInput.value,
              autoSync: mfaPending.autoSync,
              pushLocal: mfaPending.autoSync,
            });
            reloadWorkspace();
          } catch (err) {
            formError = err.message;
            busy = false;
            renderAll();
          }
        },
      },
      [
        el("p", {
          className: "td-lead",
          textContent: "Enter the 6-digit verification code from your authenticator app (or a recovery code) to finish signing in.",
        }),
        formError ? el("div", { className: "td-alert", textContent: formError }) : null,
        el("div", { className: "td-field", style: "margin-top:10px" }, [
          el("label", { className: "td-label", textContent: "Verification code" }),
          codeInput,
        ]),
        el("div", { className: "td-actions td-actions--split", style: "margin-top:14px" }, [
          el("button", {
            type: "button",
            className: "td-btn",
            disabled: busy,
            textContent: "Back",
            onClick: () => {
              mfaPending = null;
              formError = null;
              renderModal();
            },
          }),
          el("button", {
            type: "submit",
            className: "td-btn td-btn--primary",
            disabled: busy,
            textContent: busy ? "Verifying…" : mfaPending.autoSync ? "Verify & Auto-sync" : "Verify & Sign in",
          }),
        ]),
      ],
    );
    body.append(form);
    setTimeout(() => codeInput.focus(), 20);
  } else {
    // Signed-out Local Mode -> Cloud Sign-In Form
    body.append(
      el("p", {
        className: "td-lead",
        textContent:
          "Your documents currently stay local on this computer with full offline CAD modeling. Sign in to connect your Thrivima Cloud account.",
      }),
      state.localDocCount > 0
        ? el("div", {
            className: "td-notice",
            textContent: `${state.localDocCount} local ${state.localDocCount === 1 ? "document" : "documents"} on this computer — choose Auto-sync or Manual sync below.`,
          })
        : null,
      el("div", { className: "td-tabs", role: "tablist" }, [
        el("button", {
          type: "button",
          role: "tab",
          className: "td-tab",
          "aria-selected": String(authMethod === "password"),
          textContent: "Email & Password",
          onClick: () => {
            authMethod = "password";
            formError = null;
            renderModal();
          },
        }),
        el("button", {
          type: "button",
          role: "tab",
          className: "td-tab",
          "aria-selected": String(authMethod === "token"),
          textContent: "Access Token / SSO",
          onClick: () => {
            authMethod = "token";
            formError = null;
            renderModal();
          },
        }),
      ]),
    );

    if (formError) {
      body.append(el("div", { className: "td-alert", textContent: formError }));
    }

    const urlInput = el("input", {
      className: "td-input",
      type: "url",
      value: state.cloudUrl || "https://thrivima.com",
      placeholder: "https://thrivima.com",
      required: true,
      onInput: (e) => {
        state.cloudUrl = e.target.value;
      },
    });
    const emailInput = el("input", {
      className: "td-input",
      type: "email",
      value: draftEmail,
      autocomplete: "username",
      placeholder: "you@company.com",
      required: authMethod === "password",
      onInput: (e) => {
        draftEmail = e.target.value;
      },
    });
    const passInput = el("input", {
      className: "td-input",
      type: "password",
      autocomplete: "current-password",
      placeholder: "••••••••",
      required: authMethod === "password",
    });
    const tokenInput = el("input", {
      className: "td-input",
      type: "password",
      value: draftToken,
      placeholder: "gcp_…",
      required: authMethod === "token",
      onInput: (e) => {
        draftToken = e.target.value;
      },
    });

    const formFields = [
      el("div", { className: "td-field" }, [
        el("label", { className: "td-label", textContent: "Cloud server" }),
        urlInput,
      ]),
    ];

    if (authMethod === "password") {
      formFields.push(
        el("div", { className: "td-field", style: "margin-top:10px" }, [
          el("label", { className: "td-label", textContent: "Email" }),
          emailInput,
        ]),
        el("div", { className: "td-field", style: "margin-top:10px" }, [
          el("label", { className: "td-label", textContent: "Password" }),
          passInput,
        ]),
      );
    } else {
      formFields.push(
        el("div", { className: "td-field", style: "margin-top:10px" }, [
          el("label", { className: "td-label", textContent: "Personal access token (for SSO or API accounts)" }),
          tokenInput,
        ]),
        el("button", {
          type: "button",
          className: "td-link-btn",
          style: "margin-top:6px",
          textContent: "Open Cloud Account Settings in browser to create a token →",
          onClick: () => {
            const target = `${(urlInput.value || "https://thrivima.com").replace(/\/+$/, "")}/#/account/tokens`;
            if (window.thrivimaDesktop?.openExternal) {
              window.thrivimaDesktop.openExternal(target);
            } else {
              window.open(target, "_blank", "noopener");
            }
          },
        }),
      );
    }

    formFields.push(
      el("div", { className: "td-field", style: "margin-top:12px" }, [
        el("label", { className: "td-label", textContent: "Local documents sync preference" }),
        renderSyncModeSwitch(draftAutoSync, (nextAuto) => {
          draftAutoSync = nextAuto;
          draftAutoSyncTouched = true;
          renderModal();
        }),
        el("div", {
          className: "td-card-meta",
          textContent: draftAutoSync
            ? "Automatically sync local documents to Cloud on sign-in and while online."
            : "Keep local documents on this computer and show a manual Sync to Cloud button.",
        }),
      ]),
      el("div", { className: "td-actions td-actions--split", style: "margin-top:14px" }, [
        el("button", {
          type: "button",
          className: "td-btn",
          disabled: busy,
          textContent: "Stay Local",
          onClick: () => closeModal(),
        }),
        el("button", {
          type: "submit",
          className: "td-btn td-btn--primary",
          disabled: busy,
          textContent: busy ? "Signing in…" : draftAutoSync ? "Sign in & Auto-sync" : "Sign in (Manual sync)",
        }),
      ]),
    );

    const form = el(
      "form",
      {
        onSubmit: async (e) => {
          e.preventDefault();
          busy = true;
          formError = null;
          state.cloudUrl = urlInput.value.trim();
          renderAll();
          try {
            if (authMethod === "password") {
              const r = await desktopApi("POST", "/cloud/login", {
                url: urlInput.value,
                email: emailInput.value,
                password: passInput.value,
                autoSync: draftAutoSync,
                pushLocal: draftAutoSync,
              });
              if (r.mfaRequired) {
                mfaPending = {
                  url: r.url,
                  pendingToken: r.pendingToken,
                  step: r.step,
                  requiredBy: r.requiredBy,
                  autoSync: draftAutoSync,
                };
                busy = false;
                renderAll();
                return;
              }
            } else {
              await desktopApi("POST", "/cloud/login-token", {
                url: urlInput.value,
                token: tokenInput.value,
                autoSync: draftAutoSync,
                pushLocal: draftAutoSync,
              });
            }
            reloadWorkspace();
          } catch (err) {
            formError = err.message;
            busy = false;
            renderAll();
          }
        },
      },
      formFields,
    );

    body.append(form);
    setTimeout(() => (authMethod === "password" ? emailInput : tokenInput).focus(), 20);
  }

  const modal = el("div", { className: "td-modal" }, [head, body]);
  scrimEl.append(modal);
}

function renderAll() {
  renderChip();
  renderBanner();
  renderProgressCard();
  if (modalOpen) renderModal();
}

// ---------- Lifecycle & Native Menu Integration ----------
async function refreshStatus() {
  if (statusFetchInFlight) return;
  statusFetchInFlight = true;
  try {
    const prevSignedIn = state.cloudSignedIn;
    const wasSyncing = Boolean(state.syncing);
    const prevFinishedAt = state.lastSummary?.finishedAt ?? null;

    state = await desktopApi("GET", "/status");

    if (state.syncing) {
      clearCompletionToast();
    } else if (wasSyncing) {
      handleSyncSettled(prevFinishedAt);
    }

    ensureProgressPoller();
    renderChip();
    renderBanner();

    if (modalOpen && !busy && (state.cloudSignedIn || prevSignedIn !== state.cloudSignedIn)) {
      if (wasSyncing && state.syncing && scrimEl?.querySelector("[data-td-live-progress]")) {
        updateLiveProgressDom();
      } else {
        renderProgressCard();
        renderModal();
      }
    } else {
      renderProgressCard();
    }
  } catch {
    // Gateway temporarily busy
  } finally {
    statusFetchInFlight = false;
  }
}

window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "c") {
    e.preventDefault();
    if (modalOpen) closeModal();
    else openModal();
  } else if (e.key === "Escape" && modalOpen && !busy) {
    e.preventDefault();
    closeModal();
  }
});

if (window.thrivimaDesktop?.onMenuAction) {
  window.thrivimaDesktop.onMenuAction(async (action) => {
    if (action === "open-cloud-dialog") {
      openModal();
    } else if (action === "sync-now") {
      if (!state.cloudSignedIn) {
        openModal();
        return;
      }
      await runManualSyncAll({ pushLocal: true, pullCloud: true });
    } else if (action === "toggle-autosync") {
      if (!state.cloudSignedIn) {
        openModal();
        return;
      }
      await setAutoSyncPreference(!state.autoSync, { syncNow: !state.autoSync });
    } else if (action === "toggle-offline") {
      if (!state.cloudSignedIn) {
        openModal();
        return;
      }
      await desktopApi("POST", "/mode", { offlineMode: !state.offlineMode });
      reloadWorkspace();
    }
  });
}

function boot() {
  renderChip();
  mountChip();
  const mo = new MutationObserver(() => mountChip());
  mo.observe(document.body, { childList: true, subtree: true });
  refreshStatus();
  setInterval(refreshStatus, 15_000);
  window.addEventListener("hashchange", () => {
    const h = window.location.hash || "";
    if (h === "" || h === "#" || h === "#/") {
      void refreshStatus();
    }
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
