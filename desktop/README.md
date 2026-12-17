# Thrivima Desktop (`desktop/`)

Cross-platform desktop application for **Thrivima** on **Linux (Ubuntu/Debian/Fedora/Arch)**, **Windows 10/11**, and **macOS (Apple Silicon & Intel)**.

Isolated from the web monorepo (`pnpm-workspace.yaml`, `apps/web`, `tools/check-bundle.mjs`, `.github/workflows/ci.yml`, and `deploy/docker/Dockerfile` remain 100% untouched).

---

## Architecture & Modes

1. **Local Mode by Default (Offline-Capable, No Sign-In Wall)**
   - Spawns a supervised native `gc-server` sidecar (`desktop/bin/gc-server`) dynamically linked against bundled OpenCASCADE (`libTK*.so` / `libTK*.dylib` / `TK*.dll`) and backed by an OS app-data SQLite vault:
     - **Linux**: `~/.local/share/thrivima-desktop/`
     - **macOS**: `~/Library/Application Support/Thrivima/`
     - **Windows**: `%APPDATA%\Thrivima\`
   - Auto-provisions a transparent `"Local Workspace"` session so users get **100% full parametric B-rep solids (OCCT), Sketcher, OpenSCAD, Assemblies/Robotics, HLR Drawings, BOM, Manufacture/CAM, FEA, and Generative Design** locally on disk.

2. **Optional Cloud Sign-In & Bidirectional Sync**
   - Click **`Local · Sign in to Cloud`** in the header bar (`Ctrl+Shift+C` / `⌘+Shift+C`) to sign in to `https://thrivima.com` (or any self-hosted server URL) via **Email & Password (+ 2FA TOTP)** or **Personal Access Token (`gcp_…`)**.
   - Local documents upload to Cloud via `thrivima-document-archive`, Cloud documents mirror down to the local offline vault, and live multiplayer WebSockets (`/api/ws/*`) stream directly to the Cloud workspace.
   - Toggle **Work Offline** anytime to work against your local synced vault and sync incremental ops back when online, or click **Sign out (Stay Local)** to return to purely local mode.

3. **Native OS Integration**
   - File association for `.thrivima` parametric archive files (`Ctrl+O` to open, `Ctrl+Shift+S` to save).
   - `thrivima://` deep-link URI protocol (`thrivima://d/<docId>`, `thrivima://cloud`, `thrivima://auth?url=...&token=...`).

---

## Update Notifications

At start (after 15 seconds) and once a day, the app asks GitHub for the latest desktop release (`src/updates.mjs`). When it is newer than the running version:

- a **system notification** says so; clicking it opens the update dialog,
- an **Update x.y.z** pill appears in the header, and **Help › Update to Thrivima x.y.z…** in the menu,
- the dialog shows the release notes with **Download** (the installer for this computer: the Apple Silicon or Intel `.dmg`, the Windows installer, or the AppImage or `.deb` it was installed from), **Skip This Version** and **Remind Me Later**.

Nothing installs by itself: there is no auto-updater yet (`"publish": null` in `electron-builder.json`). **Help › Check for Updates…** checks at once, and **Check for Updates Automatically** turns the daily check off. The check is a single GET to `api.github.com` with no identifiers; development builds (`npm start`) never check by themselves.

`RELEASES_REPO` in `src/updates.mjs` points to `Thrivima-Labs/thrivima` (where official installers are published). A release tag `desktop-vX.Y.Z` sets the app's version to `X.Y.Z` when it is built (`.github/workflows/desktop.yml`), so the version people see and the version the check compares are the tag's.

## Developer & Packaging Commands

```bash
cd desktop
npm install

# Run in development (auto-builds local gc-server if needed):
npm run launch

# Run end-to-end local <-> cloud sync & WebSocket integration suite:
npm test

# One-command full native installer build for your current OS:
# (compiles gc-server -> bundles & relinks OCCT shared libs + LGPL notices -> runs sync tests -> runs electron-builder)
npm run package
```

### Platform Output Artifacts (`desktop/dist/`)

| Platform | Command | Output Installers |
|---|---|---|
| **Ubuntu / Linux** | `npm run package` (or `npm run dist:linux`) | `Thrivima-linux-amd64.deb`, `Thrivima-linux-x86_64.AppImage` (one build for Ubuntu 22.04+, Debian 12+, Mint 21+, Pop!_OS 22.04+, Fedora, Arch) |
| **Windows 10 / 11** | `npm run package` (or `npm run dist:win`) | `Thrivima-Setup-win-x64.exe` (NSIS), `Thrivima-Setup-win-x64.zip` |
| **macOS (arm64 / x64)** | `npm run package` (or `npm run dist:mac`) | `Thrivima-mac-arm64.dmg`, `Thrivima-mac-x64.dmg`, `.zip` |

---

## Automated 3-Platform CI/CD Release Workflow

[`.github/workflows/desktop.yml`](../.github/workflows/desktop.yml) builds all 4 targets (`linux-x64`, `windows-x64`, `macos-arm64`, `macos-x64`) in parallel:
- **Manual run**: Trigger **Desktop Release (Linux, Windows, macOS)** from the GitHub Actions tab.
- **File names carry no version** (the release does), so `releases/latest/download/<file>` always gets the newest build on `https://github.com/Thrivima-Labs/thrivima/releases`, and `thrivima.com/download` links directly to those exact filenames.
- **Tagged release**: Push a tag matching `desktop-v*` (e.g. `git tag desktop-v0.1.0 && git push origin desktop-v0.1.0`) to automatically attach `.deb`, `.AppImage`, `.exe`, `.dmg`, `.zip`, and `SHA256SUMS.txt` to a GitHub Release. A tag with a suffix (`desktop-v0.2.0-rc.1`) becomes a pre-release, which the in-app update check ignores.
- **Adding a missing platform later**: if one platform failed or its hosted runner never arrived (macOS runners can queue out with *"The job was not acquired by Runner of type hosted"*), run the workflow manually with `platforms: macos` (or `linux` / `windows`) and `release_tag: desktop-v0.2.0`. The new installers are added to that release and `SHA256SUMS.txt` is regenerated over every file on it.

### Linux compatibility (glibc baseline)

The AppImage and `.deb` take glibc and libstdc++ from the host system (the AppImage rules forbid bundling them), and both are only forward compatible. CI therefore builds the Linux sidecar and OCCT 7.9.3 inside an `ubuntu:22.04` container, so one build needs at most `GLIBC_2.35` / `GLIBCXX_3.4.30` and runs on Ubuntu 22.04 and everything newer. A build made directly on Ubuntu 24.04 would need `GLIBC_2.38` and refuse to start on 22.04.

`node scripts/check-glibc.mjs` checks `desktop/bin` (the sidecar and every bundled `.so`) against that baseline and fails the release job if anything newer slips in. Override the limits with `THRIVIMA_MAX_GLIBC`, `THRIVIMA_MAX_GLIBCXX` and `THRIVIMA_MAX_CXXABI`.
