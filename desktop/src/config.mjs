/**
 * Persistent desktop configuration, credentials vault, and sync ledger.
 * Stored in the OS application data directory (mode 0600 on Unix) so
 * nothing sensitive touches the git repository or browser localStorage.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

export const DEFAULT_CLOUD_URL = "https://thrivima.com";

export function defaultDataDir() {
  if (process.env.THRIVIMA_DESKTOP_DATA_DIR) return process.env.THRIVIMA_DESKTOP_DATA_DIR;
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "Thrivima");
  }
  if (process.platform === "win32") {
    return join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "Thrivima");
  }
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "thrivima-desktop");
}

export function normalizeServerUrl(raw) {
  const trimmed = String(raw || DEFAULT_CLOUD_URL).trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  const u = new URL(trimmed);
  return `${u.protocol}//${u.host}`;
}

/**
 * The server a `thrivima://auth` sign-in link names, as an origin, or null when
 * it may not be used: a link must name an HTTPS server (plain HTTP only on this
 * computer, for local development), so its token never travels in the clear.
 */
export function linkServerUrl(raw) {
  let url;
  try {
    url = new URL(normalizeServerUrl(raw));
  } catch {
    return null;
  }
  if (url.protocol === "https:") return url.origin;
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  return url.protocol === "http:" && loopback ? url.origin : null;
}

function readJson(path, fallback) {
  try {
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonSecure(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  if (process.platform !== "win32") {
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Best-effort permissions.
    }
  }
  renameSync(tmp, path);
}

/** Prefix of a value encrypted by the store's protector, as written to disk. */
const SEALED = "keychain:v1:";

export class DesktopConfigStore {
  /**
   * `protector` ({ encrypt(text) → string, decrypt(string) → text }) seals the
   * cloud token on disk; main.mjs passes one backed by the OS keychain. The
   * local workstation password stays in the 0600 file: it only opens the
   * loopback sidecar, which anything able to read that file can reach anyway,
   * and losing it to a keychain reset would lock the user out of local data.
   */
  constructor(dataDir = defaultDataDir(), { protector = null } = {}) {
    this.dataDir = dataDir;
    this.protector = protector;
    this.serverDataDir = join(dataDir, "local-server");
    this.localDbPath = join(this.serverDataDir, "local.db");
    this.statePath = join(dataDir, "desktop-state.json");
    this.ledgerPath = join(dataDir, "sync-ledger.json");
    mkdirSync(this.serverDataDir, { recursive: true });
    this.state = this._loadOrInitState();
    this.ledger = readJson(this.ledgerPath, { schema: 1, scopes: {} });
  }

  _loadOrInitState() {
    const existing = readJson(this.statePath, null);
    if (existing && existing.localAccount?.email && existing.localAccount?.password) {
      const state = {
        lastCloudUrl: DEFAULT_CLOUD_URL,
        defaultAutoSync: true,
        syncModeChosen: false,
        cloud: null,
        ...existing,
      };
      if (state.cloud) {
        const token = this._unseal(state.cloud.token);
        // A token sealed by a keychain this run cannot open: sign out of the
        // cloud (local documents are untouched) rather than send garbage.
        state.cloud = token ? { ...state.cloud, token } : null;
      }
      if (this.protector && existing.cloud?.token && !String(existing.cloud.token).startsWith(SEALED)) {
        // Seal a token saved by an earlier version in plain text.
        writeJsonSecure(this.statePath, this._sealed(state));
      }
      return state;
    }
    const fresh = {
      schema: 1,
      lastCloudUrl: DEFAULT_CLOUD_URL,
      defaultAutoSync: true,
      syncModeChosen: false,
      localAccount: {
        name: "Local Workspace",
        email: "local@workstation.thrivima",
        password: randomBytes(24).toString("base64url"),
        token: null,
        userId: null,
      },
      cloud: null,
    };
    writeJsonSecure(this.statePath, fresh);
    return fresh;
  }

  _unseal(value) {
    if (typeof value !== "string" || !value.startsWith(SEALED)) return value ?? null;
    if (!this.protector) return null;
    try {
      return this.protector.decrypt(value.slice(SEALED.length));
    } catch {
      return null;
    }
  }

  /** The state as written to disk: the cloud token sealed when a protector is set. */
  _sealed(state) {
    if (!this.protector || !state.cloud?.token) return state;
    return { ...state, cloud: { ...state.cloud, token: SEALED + this.protector.encrypt(state.cloud.token) } };
  }

  saveState() {
    writeJsonSecure(this.statePath, this._sealed(this.state));
  }

  saveLedger() {
    writeJsonSecure(this.ledgerPath, this.ledger);
  }

  /**
   * Update-check preferences (updates.mjs): { auto, skipped, lastCheckedAt }.
   * `auto` is on unless turned off; `skipped` is a version not to offer again.
   */
  updatePrefs() {
    return { auto: true, skipped: null, lastCheckedAt: null, ...(this.state.updates || {}) };
  }

  setUpdatePrefs(patch) {
    this.state.updates = { ...this.updatePrefs(), ...patch };
    this.saveState();
  }

  updateLocalAccount(patch) {
    this.state.localAccount = { ...this.state.localAccount, ...patch };
    this.saveState();
  }

  setCloudSession(cloud) {
    if (cloud?.url) {
      this.state.lastCloudUrl = normalizeServerUrl(cloud.url);
    }
    if (cloud && typeof cloud.autoSync === "boolean") {
      this.state.defaultAutoSync = cloud.autoSync;
    }
    if (cloud && typeof cloud.syncModeChosen === "boolean") {
      this.state.syncModeChosen = cloud.syncModeChosen;
    }
    this.state.cloud = cloud
      ? {
          url: normalizeServerUrl(cloud.url),
          token: cloud.token,
          user: cloud.user,
          orgs: cloud.orgs ?? [],
          offlineMode: Boolean(cloud.offlineMode),
          autoSync:
            typeof cloud.autoSync === "boolean"
              ? cloud.autoSync
              : this.state.defaultAutoSync !== false,
          connectedAt: cloud.connectedAt ?? Date.now(),
        }
      : null;
    this.saveState();
  }

  /** Persists the user's Auto-sync vs Manual sync preference. */
  setAutoSync(autoSync) {
    const val = Boolean(autoSync);
    this.state.defaultAutoSync = val;
    this.state.syncModeChosen = true;
    if (this.state.cloud) {
      this.state.cloud.autoSync = val;
    }
    this.saveState();
  }

  /** Whether automatic local-to-cloud syncing is enabled for the active session. */
  isAutoSync() {
    if (this.state.cloud && typeof this.state.cloud.autoSync === "boolean") {
      return this.state.cloud.autoSync;
    }
    return this.state.defaultAutoSync !== false;
  }

  setOfflineMode(offlineMode) {
    if (!this.state.cloud) return;
    this.state.cloud.offlineMode = Boolean(offlineMode);
    this.saveState();
  }

  clearCloudSession() {
    this.state.cloud = null;
    this.saveState();
  }

  /** Active workspace mode: "cloud" when signed into Cloud and not toggled offline, else "local". */
  activeMode() {
    return this.state.cloud && !this.state.cloud.offlineMode ? "cloud" : "local";
  }

  scopeKey(cloudUrl, cloudUserId) {
    return `${normalizeServerUrl(cloudUrl)}|${cloudUserId}`;
  }

  getLinks(cloudUrl, cloudUserId) {
    const key = this.scopeKey(cloudUrl, cloudUserId);
    if (!this.ledger.scopes[key]) {
      this.ledger.scopes[key] = { links: [], lastSyncedAt: null };
    }
    return this.ledger.scopes[key];
  }

  upsertLink(cloudUrl, cloudUserId, link) {
    const scope = this.getLinks(cloudUrl, cloudUserId);
    const idx = scope.links.findIndex(
      (x) => x.localId === link.localId || x.cloudId === link.cloudId,
    );
    if (idx >= 0) {
      scope.links[idx] = { ...scope.links[idx], ...link };
    } else {
      scope.links.push(link);
    }
    scope.lastSyncedAt = Date.now();
    this.saveLedger();
  }
}
