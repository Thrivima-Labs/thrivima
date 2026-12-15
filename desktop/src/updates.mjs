/**
 * Update notifications. At start and once a day the app asks GitHub for the
 * latest desktop release; when it is newer than this build, main.mjs shows a
 * system notification, the overlay shows an "Update" pill and Help gains an
 * entry. Download opens the right installer for this computer in the browser.
 *
 * Nothing installs itself: there is no auto-updater (electron-builder.json has
 * "publish": null), so an update is always the person's choice. The check is
 * one GET with no identifiers; a failed check (offline, rate limited) stays
 * silent and is retried at the next one.
 */

/**
 * The public repository whose GitHub Releases hold the installers, "owner/name";
 * null disables update checks. Keep it equal to DESKTOP_RELEASES_REPO on the
 * download page (test/updates.test.mjs checks when present): the download page
 * and the app must point at the same releases.
 */
export const RELEASES_REPO = "Thrivima-Labs/thrivima";

/** Where Download goes when no installer suits this computer. */
export const DOWNLOAD_PAGE = "https://thrivima.com/download";

const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 15_000;

/** "desktop-v0.2.0", "v0.2.0" or "0.2.0" → "0.2.0"; null for anything else. */
export function versionFromTag(tag) {
  const m = /^(?:desktop-)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(String(tag || "").trim());
  return m ? m[1] : null;
}

/** -1, 0 or 1. A pre-release ("0.2.0-rc.1") sorts before its release ("0.2.0"). */
export function compareVersions(a, b) {
  const split = (v) => {
    const [core, pre = ""] = String(v).split("-", 2);
    return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/**
 * The installer this computer would download, named as electron-builder.json
 * names it (the same names /download links to). A Linux copy started from its
 * AppImage gets the AppImage; any other Linux install gets the .deb.
 */
export function installerFor(platform, arch, env = {}) {
  if (platform === "darwin") return arch === "arm64" ? "Thrivima-mac-arm64.dmg" : "Thrivima-mac-x64.dmg";
  if (platform === "win32") return arch === "x64" ? "Thrivima-Setup-win-x64.exe" : null;
  if (platform === "linux" && arch === "x64") return env.APPIMAGE ? "Thrivima-linux-x86_64.AppImage" : "Thrivima-linux-amd64.deb";
  return null;
}

/**
 * Ask GitHub for the latest release and compare it with `currentVersion`.
 * Resolves to { version, notes, releaseUrl, downloadUrl, publishedAt } when the
 * release is newer, null when it is not (or is not a desktop release), and
 * throws when the check itself fails.
 */
export async function fetchNewerRelease({ repo, currentVersion, installer, fetchImpl = fetch }) {
  const r = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "Thrivima-Desktop" },
    signal: AbortSignal.timeout(15_000),
  });
  if (r.status === 404) return null; // no release yet
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  const rel = await r.json();
  if (rel.draft || rel.prerelease) return null;
  const version = versionFromTag(rel.tag_name);
  if (!version || compareVersions(version, currentVersion) <= 0) return null;
  // A release without this computer's installer is not one to offer (another
  // kind of release, or a platform it was not built for).
  const asset = installer ? (rel.assets || []).find((a) => a.name === installer) : null;
  if (installer && !asset) return null;
  return {
    version,
    notes: String(rel.body || "").trim(),
    releaseUrl: rel.html_url || `https://github.com/${repo}/releases`,
    downloadUrl: asset ? `https://github.com/${repo}/releases/latest/download/${installer}` : DOWNLOAD_PAGE,
    publishedAt: rel.published_at || null,
  };
}

/**
 * Runs the checks and remembers what it found. `prefs` reads and writes the
 * saved preferences ({ auto, skipped, lastCheckedAt }); `onChange` runs after
 * every check and dismissal; `onNew` runs once per newly found version that is
 * not skipped, for the notification.
 */
export class UpdateChecker {
  constructor({ currentVersion, repo = RELEASES_REPO, installer = null, prefs, onChange = () => {}, onNew = () => {}, fetchImpl, packaged = true }) {
    this.currentVersion = currentVersion;
    this.repo = repo;
    this.installer = installer;
    this.prefs = prefs;
    this.onChange = onChange;
    this.onNew = onNew;
    this.fetchImpl = fetchImpl;
    this.packaged = packaged;
    this.available = null;
    this.remindLater = false;
    this.lastError = null;
    this.checking = false;
    this.timers = [];
    this.notified = new Set();
  }

  /** Whether this build can check at all: a release repository is set. */
  get configured() {
    return Boolean(this.repo);
  }

  /** Automatic checks: configured, a packaged build, and not turned off. */
  get autoEnabled() {
    return this.configured && this.packaged && this.prefs.get().auto !== false;
  }

  /** What the overlay and the menu show. */
  snapshot() {
    const skipped = this.prefs.get().skipped;
    const a = this.available;
    return {
      current: this.currentVersion,
      configured: this.configured,
      auto: this.prefs.get().auto !== false,
      checking: this.checking,
      available: a
        ? { version: a.version, releaseUrl: a.releaseUrl, downloadUrl: a.downloadUrl, publishedAt: a.publishedAt }
        : null,
      // Shown as a pill unless skipped or put off until the next start.
      prompt: Boolean(a) && a.version !== skipped && !this.remindLater,
    };
  }

  start() {
    this.stop();
    if (!this.autoEnabled) return;
    this.timers.push(setTimeout(() => void this.check(), FIRST_CHECK_DELAY_MS));
    this.timers.push(setInterval(() => void this.check(), DAY_MS));
  }

  stop() {
    for (const t of this.timers) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.timers = [];
  }

  /**
   * One check. `manual` (Help > Check for Updates) also offers a version that
   * was skipped. Resolves to "unconfigured", "available", "none" or "failed".
   */
  async check({ manual = false } = {}) {
    if (!this.configured) return "unconfigured";
    if (this.checking) return this.available ? "available" : "none";
    this.checking = true;
    this.onChange();
    try {
      const found = await fetchNewerRelease({
        repo: this.repo,
        currentVersion: this.currentVersion,
        installer: this.installer,
        fetchImpl: this.fetchImpl,
      });
      this.available = found;
      this.lastError = null;
      this.prefs.set({ lastCheckedAt: Date.now() });
      if (!found) return "none";
      if (manual) this.remindLater = false;
      const skipped = this.prefs.get().skipped === found.version;
      if ((manual || !skipped) && !this.notified.has(found.version)) {
        this.notified.add(found.version);
        if (!manual) this.onNew(found);
      }
      return "available";
    } catch (err) {
      this.lastError = err?.message || String(err);
      return "failed";
    } finally {
      this.checking = false;
      this.onChange();
    }
  }

  /** Never offer this version again (a newer one is still offered). */
  skip(version = this.available?.version) {
    if (!version) return;
    this.prefs.set({ skipped: version });
    this.onChange();
  }

  /** Hide the pill until the app starts again; the daily check stays on. */
  later() {
    this.remindLater = true;
    this.onChange();
  }

  setAuto(auto) {
    this.prefs.set({ auto: Boolean(auto) });
    if (auto) this.start();
    else this.stop();
    this.onChange();
  }
}
