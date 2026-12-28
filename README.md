<p align="center">
  <img src="docs/assets/readme/banner.svg" alt="Thrivima: open-source parametric CAD with AI" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="Licence: Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-1f6fe6?style=for-the-badge"></a>
  <img alt="Runs in the browser, on macOS, Windows and Linux" src="https://img.shields.io/badge/runs_on-browser_·_macOS_·_Windows_·_Linux-0b2f88?style=for-the-badge">
  <img alt="Built with Rust, WebAssembly and React" src="https://img.shields.io/badge/built_with-Rust_·_WebAssembly_·_React-13dcf5?style=for-the-badge&labelColor=081d5e">
  <a href="https://discord.gg/muRhCxBGG"><img alt="Join Discord server" src="https://img.shields.io/badge/Discord-Join_server-5865F2?style=for-the-badge&logo=discord&logoColor=white"></a>
</p>

<p align="center">
  <b><a href="https://thrivima.com">Try it online</a></b> ·
  <b><a href="https://thrivima.com/download">Download</a></b> ·
  <b><a href="https://discord.gg/muRhCxBGG">Join Discord</a></b> ·
  <a href="#-run-it-on-your-own-computer">Run it yourself</a> ·
  <a href="docs/features.md">All features</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

<p align="center">
  <img src="docs/assets/readme/part-studio.jpg" alt="A desk organiser modelled in Thrivima: the feature tree on the left, the solid part in the 3D view, its weight in PLA below" width="100%">
</p>

**Thrivima is a CAD tool for designing real, manufacturable parts.** Sketch a shape, turn it into a solid, assemble parts, make engineering drawings and plan the machining, all in your web browser or on your desktop. An AI assistant works alongside you, building and changing the model through the same steps you would. Every change is recorded, so you can branch, compare and merge designs like code, and work on them together in real time.

It's free and open source, and it runs on your own computer as happily as in the cloud.

## ✨ What you can do with it

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>📐 Design precise parts</h3>
      Sketch with constraints that keep their shape, then extrude, revolve, sweep, loft, fillet, shell and pattern. Holes and threads to ISO and UNC, sheet metal, weldments and surfaces. Change one number and the whole part rebuilds.
    </td>
    <td width="50%" valign="top">
      <h3>🤖 Model with AI</h3>
      Describe a part in plain words and watch the assistant build it as an editable feature tree, step by step. Bring your own AI keys, or let other AI agents drive Thrivima through its MCP server.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h3>🧩 Code your models in OpenSCAD</h3>
      A clean-room OpenSCAD interpreter with live preview and sliders for every parameter, matching the official <code>openscad</code> program within 0.1% of volume. Mix code and clicks in the same design.
    </td>
    <td valign="top">
      <h3>⚙️ Assemble and animate</h3>
      Join parts with mates, drive mechanisms and robot arms, explode the view, check for collisions, and get a live bill of materials.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h3>📄 Engineering drawings</h3>
      Views, sections and details straight from the 3D model, with dimensions and GD&amp;T. Export to PDF, SVG and DXF.
    </td>
    <td valign="top">
      <h3>🏭 Make it real</h3>
      Plan 2.5D and 3D milling with simulation and machine post-processors, check manufacturability, run stress analysis (FEA), explore generative design, and design enclosures around a circuit board.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h3>🌿 Version control for CAD</h3>
      Every edit can be undone and is kept in history. Branch, merge, request reviews, release revisions with approvals, and compare versions in 3D.
    </td>
    <td valign="top">
      <h3>👥 Work together</h3>
      See each other's cursors and edits live, comment with @mentions, organise documents in teams and projects, and share view-only links.
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/assets/readme/openscad.jpg" alt="An electronics enclosure written in OpenSCAD: the code on the right, the 3D preview with its lid on the left" width="100%">
  <br><sub>An electronics enclosure written in OpenSCAD: edit the code or the sliders, and the 3D view follows.</sub>
</p>

## 🚀 Three ways to use Thrivima

| | Best for | How |
|---|---|---|
| 🌐 **Online** | Trying it right now | Open **[thrivima.com](https://thrivima.com)**: nothing to install. |
| 🖥️ **Desktop app** | Working offline on your own machine | **[Download](https://thrivima.com/download)** for macOS, Windows or Linux, or **[build an AppImage / installer from source](desktop/README.md)**. |
| 🏠 **On your own computer** | Running locally in Docker with no cloud account | Follow the steps below. |

## 💻 Run it on your own computer

No programming needed. You'll install one free program (Docker), download Thrivima, and type two commands. Thrivima then runs on your computer and opens in your web browser.

> **You'll need** a computer with Windows 10 or 11, macOS, or Linux, about **8 GB of memory** and **20 GB of free disk space**, and an internet connection for the first setup. The first setup takes **around 30 to 60 minutes**, most of it waiting; after that, Thrivima starts in seconds.

### Step 1: Install Docker

Docker runs Thrivima in a self-contained box, so you don't need to install anything else.

- **Windows or Mac:** download **[Docker Desktop](https://www.docker.com/products/docker-desktop/)**, install it, and open it. Wait until it says the engine is running.
- **Linux:** install **[Docker Engine](https://docs.docker.com/engine/install/)** for your distribution.

### Step 2: Download Thrivima

On this page, click the green **Code** button, then **Download ZIP**. Unzip it somewhere easy to find, such as your Desktop.

<sub>Comfortable with Git? `git clone` this repository instead.</sub>

### Step 3: Open a terminal in that folder

A terminal is a window where you type commands.

- **Windows:** open the unzipped folder in File Explorer, click the address bar at the top, type `powershell` and press **Enter**.
- **Mac:** open the **Terminal** app, type `cd ` (with a space after it), drag the unzipped folder into the window, and press **Return**.
- **Linux:** right-click inside the folder and choose **Open in Terminal**.

### Step 4: Build the geometry engine (only the first time)

Copy this line, paste it into the terminal and press **Enter**. It prepares Thrivima's 3D engine and takes about 20 minutes:

```sh
docker build -f deploy/docker/occt.Dockerfile -t graphicad-occt:7.9.3-p1 deploy/docker
```

### Step 5: Start Thrivima

```sh
docker compose -f deploy/docker/docker-compose.yml up -d
```

The first time, this builds Thrivima itself (another 15 to 40 minutes). When the terminal gives you back the prompt, it's running.

### Step 6: Open it

Go to **[http://localhost:8080](http://localhost:8080)** in your web browser and click **Create an account**. 🎉

The first account you create is the owner of this Thrivima. Everything you design is saved on your computer.

### Everyday use

Run these in a terminal opened in the Thrivima folder (as in step 3):

| To | Type |
|---|---|
| Stop Thrivima | `docker compose -f deploy/docker/docker-compose.yml down` |
| Start it again | `docker compose -f deploy/docker/docker-compose.yml up -d` |
| Update to a newer version | download the new ZIP (or `git pull`), then `docker compose -f deploy/docker/docker-compose.yml up -d --build` |
| See what it's doing | `docker compose -f deploy/docker/docker-compose.yml logs -f` |

Stopping keeps your designs: they live in a Docker volume called `graphicad-data` until you delete it yourself.

<details>
<summary><b>Something not working?</b></summary>

| What you see | What to do |
|---|---|
| `docker: command not found`, or "cannot connect to the Docker daemon" | Docker isn't installed or isn't running. Open Docker Desktop and wait until the engine is running, then try again. |
| "pull access denied for graphicad-occt" | Step 4 didn't finish. Run it again and wait for it to complete before step 5. |
| The build stops with "killed" or "out of memory" | Give Docker more memory: Docker Desktop, **Settings**, **Resources**, at least 6 GB. |
| "port is already allocated" | Something else uses port 8080. Pick another, for example 8090: on Mac or Linux run `GRAPHICAD_PORT=8090 GRAPHICAD_PUBLIC_URL=http://localhost:8090 docker compose -f deploy/docker/docker-compose.yml up -d`; on Windows PowerShell run `$env:GRAPHICAD_PORT=8090; $env:GRAPHICAD_PUBLIC_URL="http://localhost:8090"` first, then the usual start command. Open http://localhost:8090. |
| The page doesn't load right after starting | Give it a minute on the first start, then refresh. `logs -f` (above) shows its progress. |
| You forgot your password | Without email set up, the reset link appears in the logs (`logs -f`). |

Running behind HTTPS, setting up email or configuring backups is covered in **[docs/self-hosting.md](docs/self-hosting.md)**.

</details>

## 🧠 How it works

```mermaid
flowchart LR
  subgraph Browser["🌐 Browser or 🖥️ desktop app"]
    UI["Editor<br/>React + three.js"]
    W["WebAssembly engines<br/>sketch solver · OpenSCAD · drawings"]
  end
  subgraph Server["🦀 Thrivima server (Rust)"]
    API["Accounts · documents · history<br/>branches · reviews · live collaboration"]
    K["Exact geometry<br/>Open CASCADE kernel"]
    AI["AI assistant · MCP"]
  end
  DB[("SQLite")]
  UI <--> W
  UI <-->|REST + WebSocket| API
  API --> K
  API --> AI
  API --> DB
  Agents["🤖 AI agents · Python SDK"] -->|MCP · REST| API
```

The browser does the fast, interactive work: sketching, previews and OpenSCAD run in WebAssembly, right on your machine. The server builds exact solids with the Open CASCADE kernel, keeps every version, and syncs collaborators live. The desktop app bundles both, so it works offline.

## 🛠️ For developers

<details>
<summary><b>Build and run from source</b></summary>

You need:

- Rust (stable) with the `wasm32-unknown-unknown` target, and `wasm-bindgen-cli` 0.2.130
- Node 22 and pnpm 9
- the Open CASCADE (OCCT) development packages, for the server and exact geometry

```sh
sudo apt install libocct-foundation-dev libocct-modeling-algorithms-dev libocct-modeling-data-dev libocct-data-exchange-dev libocct-ocaf-dev
pnpm install
node tools/build-wasm.mjs                  # the WebAssembly modules the browser loads
pnpm dev                                   # local mode at http://localhost:5173: OpenSCAD and sketching, no server
cargo run -p gc-server -- --db gc.db       # server mode on :8080: accounts, exact geometry, collaboration
```

With the server running, `pnpm dev` proxies `/api` to it. `cargo run -p gc-server -- --help` lists every setting.

Tests and checks:

```sh
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cd apps/web && npx tsc --noEmit -p . && npx vitest run
```

[CONTRIBUTING.md](CONTRIBUTING.md) covers the rest: end-to-end suites, the OpenSCAD oracle, size budgets and the rules every change follows.

</details>

<details>
<summary><b>Repository layout</b></summary>

| Path | What it is |
|---|---|
| `crates/` | The Rust workspace: document model and ops (`gc-core`), OpenSCAD (`gc-scad`), the sketch solver (`gc-sketch`), the OCCT bridge (`gc-occt`), features and regeneration (`gc-features`), assemblies, drawings, CAM, FEA, generative design, electronics, and the WebAssembly facades |
| `services/gc-server` | The backend, and its REST and WebSocket protocol (`README.md` there) |
| `apps/web` | The React and three.js app; geometry runs in a Web Worker |
| `packages/` | Shared TypeScript: geometry evaluation, protocol types, AI tools, the MCP server |
| `desktop/` | The Electron desktop app (including Linux AppImage / `.deb`, macOS `.dmg`, and Windows installer packaging — see [desktop/README.md](desktop/README.md)) |
| `sdk/python` | The Python SDK |
| `deploy/` | Local Docker and Docker Compose setup |
| `docs/` | Guides and reference documentation (`features`, `self-hosting`, `mcp`, `ai`, `manufacture`, `electronics`) |

In the code, Thrivima keeps its working name, **GraphiCAD**: crates, packages, `GC_*` settings and file formats use that name.

</details>

## 🤝 Community

- 💬 **Join the Discord server:** chat with other users, share designs and get help at **[discord.gg/muRhCxBGG](https://discord.gg/muRhCxBGG)**.
- 💡 **Questions and ideas:** open a discussion or an issue.
- 🐛 **Found a bug?** Open an issue with the steps to reproduce it.
- 🔒 **Security problem?** Report it privately, as **[SECURITY.md](SECURITY.md)** explains. Never in a public issue.
- 🛠️ **Want to help?** Read **[CONTRIBUTING.md](CONTRIBUTING.md)**. Every commit is signed off (`git commit -s`) under the [DCO](https://developercertificate.org/).
- Everyone taking part follows our **[Code of Conduct](CODE_OF_CONDUCT.md)**.

## 📜 Licence

Thrivima's code is open source under the **[Apache License 2.0](LICENSE)**: use it, change it and build on it, for free, for any purpose. **[NOTICE](NOTICE)** lists the open-source work it is built on, including the Open CASCADE geometry kernel.

The **Thrivima name, logo and app icon** are not part of that licence. The **[Thrivima Brand Licence](LICENSE-BRAND)** lets you use them within Thrivima and to refer to it ("based on Thrivima"). If you share a changed version with others, please give it its own name and logo.

<p align="center"><sub>Made with care by the Thrivima authors and contributors.</sub></p>
