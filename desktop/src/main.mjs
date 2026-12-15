/**
 * Thrivima Desktop — Electron Main Process (Linux, Windows, macOS).
 *
 * Boots:
 *  1. Single-instance lock + OS file associations (`.thrivima`) + `thrivima://` deep links
 *  2. Local `gc-server` sidecar (full OCCT solid CAD kernel + local SQLite DB)
 *  3. Bidirectional Local <-> Cloud Sync Engine
 *  4. Desktop Loopback Gateway (`127.0.0.1:<port>`) serving unmodified `apps/web/dist`
 *  5. Native Desktop Window and Application Menus
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, net, Notification, safeStorage, session, shell } from "electron";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CLOUD_URL, DesktopConfigStore, linkServerUrl } from "./config.mjs";
import { DesktopGateway, SESSION_COOKIE } from "./gateway.mjs";
import { LocalSidecar } from "./localServer.mjs";
import { SyncEngine } from "./syncEngine.mjs";
import { installerFor, UpdateChecker } from "./updates.mjs";

const srcDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = join(srcDir, "..");

app.setName("Thrivima");
if (process.platform === "win32") {
  app.setAppUserModelId("com.thrivima.desktop");
}

let configStore = null;
let localSidecar = null;
let syncEngine = null;
let gateway = null;
let updates = null;
const windows = new Set();
const queuedOpenPaths = [];
const queuedOpenUrls = [];

// Ensure single desktop instance so opening `.thrivima` files or `thrivima://` URLs
// focuses the existing window on Windows & Linux instead of spawning a duplicate server.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

if (app.isPackaged) {
  app.setAsDefaultProtocolClient("thrivima");
}

function resolveWindowIcon() {
  const candidates = [
    process.resourcesPath ? join(process.resourcesPath, "icon.png") : null,
    join(desktopDir, "build", "icon.png"),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p));
}

function primaryWindow() {
  for (const w of windows) {
    if (!w.isDestroyed()) return w;
  }
  return null;
}

function focusWindow(win) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.focus();
}

function extractDocIdFromUrl(urlStr) {
  const m = /#\/d\/([^/?]+)/.exec(urlStr || "");
  return m ? decodeURIComponent(m[1]) : null;
}

function parseArgvTargets(argv) {
  const files = [];
  const urls = [];
  for (const arg of argv.slice(1)) {
    if (!arg || arg.startsWith("-")) continue;
    if (/^thrivima:\/\//i.test(arg)) {
      urls.push(arg);
    } else if (/\.(thrivima|zip)$/i.test(arg) && existsSync(resolve(arg))) {
      files.push(resolve(arg));
    }
  }
  return { files, urls };
}

/**
 * Ask before a link signs the app in. A hostile link can carry its sender's own
 * token, on thrivima.com as much as on a server of their own, so the dialog
 * names both the server and the account, defaults to Cancel, and leaves the
 * upload of this computer's documents unticked.
 */
async function confirmLinkSignIn(win, res) {
  const host = new URL(res.url).host;
  const official = res.url === DEFAULT_CLOUD_URL;
  const who = res.user?.email || res.user?.name || "an unknown account";
  const current = configStore.state.cloud;
  const replacing = current ? `\n\nThis replaces your current sign-in (${current.user?.email || current.url}).` : "";
  const { response, checkboxChecked } = await dialog.showMessageBox(win, {
    type: official ? "question" : "warning",
    title: "Sign in from a link?",
    message: `A link wants to sign Thrivima Desktop in to ${host} as ${who}.`,
    detail:
      (official
        ? "Continue only if you started this sign-in yourself and this is your account."
        : `${host} is not thrivima.com. Continue only if you started this sign-in yourself and you trust this server.`) +
      replacing,
    buttons: ["Cancel", "Sign in"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    checkboxLabel: `Also upload the documents on this computer to ${host}`,
    checkboxChecked: false,
  });
  return response === 1 ? { pushLocal: checkboxChecked } : null;
}

async function handleProtocolUrl(rawUrl) {
  if (!gateway) {
    queuedOpenUrls.push(rawUrl);
    return;
  }
  try {
    const u = new URL(rawUrl);
    let win = primaryWindow() || createWindow();
    focusWindow(win);

    // `thrivima://auth?url=https://thrivima.com&token=gcp_...` (browser SSO / token handoff).
    // Any web page can open a thrivima:// link, so nothing is stored and nothing
    // is uploaded until the user has seen which server and account the link
    // names and said yes (see `confirmLinkSignIn`).
    if (u.hostname === "auth" || u.pathname.startsWith("/auth")) {
      const token = u.searchParams.get("token");
      if (token) {
        const cloudUrl = linkServerUrl(u.searchParams.get("url") || configStore.state.lastCloudUrl);
        if (!cloudUrl) {
          dialog.showErrorBox(
            "Sign-in link refused",
            "The link names a server that does not use HTTPS. Thrivima Desktop only signs in to HTTPS servers from a link.",
          );
          return;
        }
        let res;
        try {
          res = await syncEngine.loginWithToken(cloudUrl, token);
        } catch (err) {
          dialog.showErrorBox("Sign-in link did not work", err.message || String(err));
          return;
        }
        const choice = await confirmLinkSignIn(win, res);
        if (!choice) return;
        configStore.setCloudSession({
          url: res.url,
          token: res.token,
          user: res.user,
          orgs: res.orgs,
          offlineMode: false,
          autoSync: choice.pushLocal,
          syncModeChosen: true,
        });
        gateway.closeActiveWebSockets();
        buildMenu();
        if (choice.pushLocal) {
          syncEngine.syncAll({ pushLocal: true, pullCloud: true }).catch(() => null);
        } else {
          syncEngine.inspectPendingLocal({ force: true }).catch(() => null);
        }
        win.loadURL(`${gateway.origin()}/#/`);
        return;
      }
      win.webContents.send("thrivima:menu-action", "open-cloud-dialog");
      return;
    }

    // `thrivima://cloud` -> open Cloud Sign-In & Sync modal
    if (u.hostname === "cloud") {
      win.webContents.send("thrivima:menu-action", "open-cloud-dialog");
      return;
    }

    // `thrivima://d/<docId>/<branch>` or `thrivima://open/d/<docId>` -> navigate directly
    const route = `${u.hostname === "open" ? "" : u.hostname}${u.pathname}`.replace(/^\/+/, "");
    if (route) {
      win.loadURL(`${gateway.origin()}/#/${route}${u.search}`);
    }
  } catch (err) {
    console.warn("[thrivima-desktop] Invalid thrivima:// URL:", rawUrl, err);
  }
}

// macOS file association & custom protocol events (can fire before `ready`).
app.on("open-file", (event, filePath) => {
  event.preventDefault();
  if (!gateway) {
    queuedOpenPaths.push(filePath);
    return;
  }
  void importAndNavigate(primaryWindow(), filePath);
});

app.on("open-url", (event, url) => {
  event.preventDefault();
  void handleProtocolUrl(url);
});

// Windows & Linux second-instance handoff.
app.on("second-instance", (_event, argv) => {
  const win = primaryWindow() || (gateway ? createWindow() : null);
  focusWindow(win);
  const { files, urls } = parseArgvTargets(argv);
  for (const f of files) void importAndNavigate(win, f);
  for (const u of urls) void handleProtocolUrl(u);
});

function createWindow(hashRoute = "") {
  const icon = resolveWindowIcon();
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: "Thrivima",
    backgroundColor: "#0f100e",
    ...(icon && process.platform !== "darwin" ? { icon } : {}),
    autoHideMenuBar: false,
    webPreferences: {
      preload: join(srcDir, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  windows.add(win);
  win.on("closed", () => windows.delete(win));

  // Route internal `#/...` links into new desktop windows and external `https://` links into the OS browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(gateway.origin())) {
      const hashIdx = url.indexOf("#");
      const hash = hashIdx >= 0 ? url.slice(hashIdx) : "";
      createWindow(hash);
      return { action: "deny" };
    }
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  const updateTitle = () => {
    if (win.isDestroyed()) return;
    const snap = gateway?.statusSnapshot();
    const suffix =
      snap?.mode === "cloud"
        ? `Thrivima — Cloud (${snap.cloudUser?.email || snap.cloudUrl})`
        : snap?.cloudSignedIn && snap?.offlineMode
          ? `Thrivima — Local Offline Vault (${snap.cloudUser?.email})`
          : "Thrivima — Local";
    win.setTitle(suffix);
  };
  win.webContents.on("did-finish-load", updateTitle);

  const targetUrl = `${gateway.origin()}/${hashRoute.startsWith("#") ? hashRoute : hashRoute ? `#/${hashRoute}` : ""}`;
  win.loadURL(targetUrl);
  return win;
}

async function openArchiveInteractive(win) {
  const res = await dialog.showOpenDialog(win, {
    title: "Open Thrivima Document Archive",
    filters: [
      { name: "Thrivima Archive", extensions: ["thrivima", "zip"] },
      { name: "All Files", extensions: ["*"] },
    ],
    properties: ["openFile"],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  return importAndNavigate(win, res.filePaths[0]);
}

async function importAndNavigate(win, filePath) {
  try {
    const imported = await syncEngine.importArchiveFromFile(filePath);
    const targetWin = win && !win.isDestroyed() ? win : createWindow();
    focusWindow(targetWin);
    targetWin.loadURL(`${gateway.origin()}/#/d/${encodeURIComponent(imported.document_id)}`);
    return imported;
  } catch (err) {
    dialog.showErrorBox("Could not open archive", err.message || String(err));
    return null;
  }
}

async function saveArchiveInteractive(win, explicitDocId) {
  const currentUrl = win?.webContents.getURL() || "";
  const docId = explicitDocId || extractDocIdFromUrl(currentUrl);
  if (!docId) {
    dialog.showMessageBox(win, {
      type: "info",
      title: "Open a document first",
      message: "Open a document in Thrivima, then use File › Save Document Archive (.thrivima) to save a portable offline file.",
    });
    return null;
  }
  const res = await dialog.showSaveDialog(win, {
    title: "Save Thrivima Document Archive",
    defaultPath: "document.thrivima",
    filters: [{ name: "Thrivima Document Archive", extensions: ["thrivima", "zip"] }],
  });
  if (res.canceled || !res.filePath) return null;
  try {
    return await syncEngine.exportArchiveToFile(docId, res.filePath);
  } catch (err) {
    dialog.showErrorBox("Could not export archive", err.message || String(err));
    return null;
  }
}

/** The release notes, cut to fit a dialog: the first lines, without Markdown markers. */
function notesExcerpt(notes, max = 900) {
  const text = String(notes || "")
    .replace(/^#+\s*/gm, "")
    .replace(/\*\*/g, "")
    .trim();
  return text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, "")}…` : text;
}

/**
 * The update dialog: the new version and its notes, then Download (the right
 * installer for this computer, in the browser), Skip This Version or Remind Me
 * Later. Nothing installs by itself.
 */
async function promptUpdate(win = primaryWindow()) {
  const a = updates?.available;
  if (!a) return;
  const notes = notesExcerpt(a.notes);
  const { response } = await dialog.showMessageBox(win || undefined, {
    type: "info",
    title: "Update available",
    message: `Thrivima ${a.version} is available. You have ${updates.currentVersion}.`,
    detail: `${notes ? `${notes}\n\n` : ""}Download the new version and install it over this one: your documents stay as they are.`,
    buttons: ["Download", "Skip This Version", "Remind Me Later"],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  if (response === 0) void shell.openExternal(a.downloadUrl);
  else if (response === 1) updates.skip(a.version);
  else updates.later();
}

/** Help > Check for Updates: says what it found, even when there is nothing new. */
async function checkForUpdatesInteractive(win = primaryWindow()) {
  if (!updates) return;
  const result = await updates.check({ manual: true });
  if (result === "available") return promptUpdate(win);
  const messages = {
    none: [`You have the latest version of Thrivima (${updates.currentVersion}).`, ""],
    failed: ["Thrivima could not check for updates.", `${updates.lastError || "No connection"}. Check your internet connection and try again.`],
    unconfigured: ["Update checks are not set up for this build yet.", "They start once Thrivima's public releases are published."],
  };
  const [message, detail] = messages[result] || messages.failed;
  await dialog.showMessageBox(win || undefined, { type: result === "failed" ? "warning" : "info", title: "Check for Updates", message, detail, buttons: ["OK"], noLink: true });
}

/** A newly found version: a system notification that opens the dialog when clicked. */
function notifyUpdate(found) {
  if (!Notification.isSupported()) return;
  const n = new Notification({
    title: "Thrivima update available",
    body: `Version ${found.version} is ready to download. Click to see what's new.`,
    silent: false,
  });
  n.on("click", () => {
    const win = primaryWindow() || createWindow();
    focusWindow(win);
    void promptUpdate(win);
  });
  n.show();
}

/** The update entries for the Help menu (and the app menu on macOS). */
function updateMenuItems() {
  const snap = updates?.snapshot();
  return [
    ...(snap?.available
      ? [{ label: `Update to Thrivima ${snap.available.version}…`, click: (_item, win) => void promptUpdate(win || primaryWindow()) }]
      : []),
    {
      label: snap?.checking ? "Checking for Updates…" : "Check for Updates…",
      enabled: Boolean(snap) && !snap.checking,
      click: (_item, win) => void checkForUpdatesInteractive(win || primaryWindow()),
    },
    {
      label: "Check for Updates Automatically",
      type: "checkbox",
      checked: Boolean(snap?.auto),
      enabled: Boolean(snap?.configured),
      click: (item) => updates?.setAuto(item.checked),
    },
  ];
}

function buildMenu() {
  const snap = gateway?.statusSnapshot();
  const cloudLabel = snap?.cloudSignedIn
    ? `Cloud Account (${snap.cloudUser?.email || "Connected"})…`
    : "Sign in to Thrivima Cloud…";
  const isMac = process.platform === "darwin";

  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              ...updateMenuItems(),
              { type: "separator" },
              {
                label: cloudLabel,
                accelerator: "CmdOrCtrl+Shift+C",
                click: (_item, win) => (win || primaryWindow())?.webContents.send("thrivima:menu-action", "open-cloud-dialog"),
              },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "New Window",
          accelerator: "CmdOrCtrl+Shift+N",
          click: () => createWindow(),
        },
        { type: "separator" },
        {
          label: "Open Document Archive (.thrivima)…",
          accelerator: "CmdOrCtrl+O",
          click: (_item, win) => void openArchiveInteractive(win || primaryWindow()),
        },
        {
          label: "Save Document Archive (.thrivima)…",
          accelerator: "CmdOrCtrl+Shift+S",
          click: (_item, win) => void saveArchiveInteractive(win || primaryWindow()),
        },
        ...(isMac ? [] : [{ type: "separator" }, { role: "quit" }]),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "Cloud",
      submenu: [
        {
          label: cloudLabel,
          accelerator: "CmdOrCtrl+Shift+C",
          click: (_item, win) => (win || primaryWindow())?.webContents.send("thrivima:menu-action", "open-cloud-dialog"),
        },
        {
          label: "Sync Documents Now",
          accelerator: "CmdOrCtrl+Shift+R",
          enabled: Boolean(snap?.cloudSignedIn),
          click: (_item, win) => (win || primaryWindow())?.webContents.send("thrivima:menu-action", "sync-now"),
        },
        {
          label: "Auto-sync Local Documents to Cloud",
          type: "checkbox",
          checked: Boolean(snap?.autoSync),
          enabled: Boolean(snap?.cloudSignedIn),
          click: (_item, win) => (win || primaryWindow())?.webContents.send("thrivima:menu-action", "toggle-autosync"),
        },
        {
          label: snap?.offlineMode ? "Switch to Live Cloud Mode" : "Work Offline (Local Vault)",
          enabled: Boolean(snap?.cloudSignedIn),
          click: (_item, win) => (win || primaryWindow())?.webContents.send("thrivima:menu-action", "toggle-offline"),
        },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    ...(isMac
      ? [
          {
            label: "Window",
            submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }],
          },
        ]
      : []),
    {
      label: "Help",
      submenu: [
        {
          label: "Open Local Data Folder",
          click: () => configStore && shell.openPath(configStore.dataDir),
        },
        {
          label: "Thrivima Cloud (thrivima.com)",
          click: () => shell.openExternal("https://thrivima.com"),
        },
        ...(isMac ? [] : [{ type: "separator" }, ...updateMenuItems()]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpc() {
  ipcMain.handle("thrivima:open-external", (_ev, url) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      return shell.openExternal(url);
    }
    return false;
  });
  ipcMain.handle("thrivima:open-archive", (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    return openArchiveInteractive(win);
  });
  ipcMain.handle("thrivima:save-archive", (ev, docId) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    return saveArchiveInteractive(win, docId);
  });
}

/**
 * Encrypts the saved cloud token with the OS keychain (Keychain, DPAPI,
 * libsecret/kwallet). Null where Electron would fall back to a fixed key
 * ("basic_text" on Linux without a keyring), which protects nothing.
 */
function keychainProtector() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    if (process.platform === "linux" && safeStorage.getSelectedStorageBackend?.() === "basic_text") return null;
  } catch {
    return null;
  }
  return {
    encrypt: (text) => safeStorage.encryptString(text).toString("base64"),
    decrypt: (blob) => safeStorage.decryptString(Buffer.from(blob, "base64")),
  };
}

async function bootstrap() {
  configStore = new DesktopConfigStore(undefined, { protector: keychainProtector() });
  localSidecar = new LocalSidecar(configStore);
  await localSidecar.start();

  syncEngine = new SyncEngine(configStore, localSidecar);

  if (configStore.state.cloud && !configStore.state.cloud.offlineMode) {
    const probe = await syncEngine.probeCloud();
    if (!probe.reachable) {
      console.warn("[thrivima-desktop] Cloud unreachable at startup; opening in Offline Local Vault.");
      configStore.setOfflineMode(true);
    } else if (!probe.authenticated) {
      console.warn("[thrivima-desktop] Saved cloud session expired; returning to Local Mode.");
      configStore.clearCloudSession();
    } else {
      if (configStore.isAutoSync()) {
        syncEngine.syncAll({ pushLocal: true, pullCloud: true }).catch(() => null);
      } else {
        await syncEngine.inspectPendingLocal({ force: true });
      }
    }
  } else {
    await syncEngine.inspectPendingLocal({ force: true });
  }

  // Update notifications: off until updates.mjs names the public release repository.
  updates = new UpdateChecker({
    currentVersion: app.getVersion(),
    installer: installerFor(process.platform, process.arch, process.env),
    packaged: app.isPackaged,
    fetchImpl: (url, init) => net.fetch(url, init), // the system's proxy settings, like the browser
    prefs: { get: () => configStore.updatePrefs(), set: (patch) => configStore.setUpdatePrefs(patch) },
    onChange: () => {
      buildMenu();
      gateway?._notifyChange();
    },
    onNew: (found) => notifyUpdate(found),
  });

  gateway = new DesktopGateway({
    configStore,
    localSidecar,
    syncEngine,
    updates,
    onUpdatePrompt: () => void promptUpdate(),
    onStateChange: () => {
      buildMenu();
      for (const w of windows) {
        if (!w.isDestroyed()) w.emit("page-title-updated");
      }
    },
  });
  await gateway.start();
  // The gateway answers only requests that carry this cookie, and only
  // Electron's own cookie jar has it (see DesktopGateway._allowed).
  await session.defaultSession.cookies.set({
    url: gateway.origin(),
    name: SESSION_COOKIE,
    value: gateway.sessionSecret,
    httpOnly: true,
    sameSite: "strict",
  });
  syncEngine.startBackgroundLoop();

  registerIpc();
  buildMenu();
  const win = createWindow();
  updates.start();

  const initialTargets = parseArgvTargets(process.argv);
  for (const f of [...queuedOpenPaths.splice(0), ...initialTargets.files]) {
    await importAndNavigate(win, f);
  }
  for (const u of [...queuedOpenUrls.splice(0), ...initialTargets.urls]) {
    await handleProtocolUrl(u);
  }

  console.log(`[thrivima-desktop] Running — Gateway: ${gateway.origin()} | Local Sidecar: ${localSidecar.origin()} | Mode: ${configStore.activeMode()}`);
}

if (gotLock) {
  app.whenReady().then(() => {
    bootstrap().catch((err) => {
      console.error("[thrivima-desktop] Startup failed:", err);
      dialog.showErrorBox("Thrivima Desktop failed to start", err.stack || err.message || String(err));
      app.quit();
    });

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0 && gateway) {
        createWindow();
      }
    });
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

let cleanedUp = false;
app.on("before-quit", (e) => {
  if (cleanedUp) return;
  e.preventDefault();
  cleanedUp = true;
  Promise.resolve()
    .then(() => updates?.stop())
    .then(() => syncEngine?.stopBackgroundLoop())
    .then(() => gateway?.stop())
    .then(() => localSidecar?.stop())
    .finally(() => app.exit(0));
});
