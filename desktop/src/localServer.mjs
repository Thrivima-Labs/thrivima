/**
 * Spawns and supervises the local `gc-server` workstation sidecar process,
 * and auto-provisions the transparent "Local Workspace" session so local CAD
 * works out-of-the-box without requiring any account registration or cloud login.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { availableParallelism, homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export function findServerBinary() {
  if (process.env.THRIVIMA_GC_SERVER && existsSync(process.env.THRIVIMA_GC_SERVER)) {
    return process.env.THRIVIMA_GC_SERVER;
  }
  const binName = process.platform === "win32" ? "gc-server.exe" : "gc-server";
  const candidates = [
    join(desktopDir, "bin", binName),
    process.resourcesPath ? join(process.resourcesPath, "bin", binName) : null,
    join(desktopDir, "..", "target", "release", binName),
    join(desktopDir, "..", "target", "debug", binName),
    join("/tmp", "graphicad-desktop-target", "release", binName),
  ].filter(Boolean);

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error(
    `Local gc-server binary not found. Run \`node desktop/scripts/build-server.mjs\` first.`,
  );
}

export function findOcctShadowBinary() {
  if (process.env.THRIVIMA_DISABLE_OCCT_RS === "1") return null;
  if (process.env.THRIVIMA_OCCT_SHADOW && existsSync(process.env.THRIVIMA_OCCT_SHADOW)) {
    return process.env.THRIVIMA_OCCT_SHADOW;
  }
  const binName = process.platform === "win32" ? "occt-shadow.exe" : "occt-shadow";
  const candidates = [
    join(desktopDir, "bin", binName),
    process.resourcesPath ? join(process.resourcesPath, "bin", binName) : null,
    join(desktopDir, "..", "..", "OCCT-Rust", "target", "release", binName),
    join(desktopDir, "..", "..", "occt-rs-public", "target", "release", binName),
    join(desktopDir, "..", "..", "occt-rs", "target", "release", binName),
    join("/tmp", "occt-rs-desktop-target", "release", binName),
  ].filter(Boolean);

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

function buildLibraryEnv(binPath) {
  const env = { ...process.env };
  const binDir = dirname(binPath);
  const bundledLibDir = join(binDir, "lib");

  const extraLibs = [
    bundledLibDir,
    binDir,
    join(homedir(), ".local/opt/occt-7.9.3/lib"),
    "/opt/occt/lib",
  ].filter((d) => existsSync(d));

  if (extraLibs.length && process.platform === "linux") {
    env.LD_LIBRARY_PATH = [...extraLibs, env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  } else if (extraLibs.length && process.platform === "darwin") {
    env.DYLD_LIBRARY_PATH = [...extraLibs, env.DYLD_LIBRARY_PATH].filter(Boolean).join(":");
    env.DYLD_FALLBACK_LIBRARY_PATH = [...extraLibs, env.DYLD_FALLBACK_LIBRARY_PATH].filter(Boolean).join(":");
  } else if (extraLibs.length && process.platform === "win32") {
    const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "Path";
    env[pathKey] = [...extraLibs, env[pathKey]].filter(Boolean).join(";");
  }
  return env;
}

export class LocalSidecar {
  constructor(configStore) {
    this.configStore = configStore;
    this.port = 0;
    this.proc = null;
    this.kernelPort = 0;
    this.kernelProc = null;
    this.stopping = false;
    this.logs = [];
  }

  origin() {
    return `http://127.0.0.1:${this.port}`;
  }

  kernelOrigin() {
    return this.kernelPort ? `http://127.0.0.1:${this.kernelPort}` : null;
  }

  token() {
    return this.configStore.state.localAccount.token;
  }

  async _startKernel(jobs) {
    if (this.kernelProc) return;
    const kernelBin = findOcctShadowBinary();
    if (!kernelBin) return;

    const port = await getFreePort();
    const env = {
      ...process.env,
      OCCT_THREADS: String(jobs),
      OCCT_SHADOW_MAX_CONCURRENT: String(jobs),
      OCCT_SHADOW_TIMEOUT_MS: "10000",
      OCCT_WORKER_CACHE_MB: "256",
      OCCT_WORKER_BODY_CACHE_MB: "256",
    };

    const proc = spawn(kernelBin, ["--serve", `127.0.0.1:${port}`], {
      cwd: this.configStore.serverDataDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.kernelProc = proc;
    this.kernelPort = port;

    const record = (chunk) => {
      const lines = chunk.toString("utf8").split("\n").filter(Boolean);
      for (const l of lines) {
        this.logs.push(`[occt-rs] ${l}`);
        if (this.logs.length > 100) this.logs.shift();
      }
    };
    proc.stdout?.on("data", record);
    proc.stderr?.on("data", record);

    proc.on("exit", (code, sig) => {
      if (this.kernelProc === proc) {
        this.kernelProc = null;
        if (!this.stopping) {
          console.warn(`[thrivima-desktop] Local occt-shadow exited (code=${code}, sig=${sig}); restarting...`);
          setTimeout(() => {
            if (!this.stopping) {
              this._restartKernelOnPort(kernelBin, port, jobs).catch((e) =>
                console.error("Failed to restart occt-shadow:", e),
              );
            }
          }, 1000);
        }
      }
    });

    const ok = await this._waitForKernelHealth(port, 10_000);
    if (!ok) {
      console.warn("[thrivima-desktop] Local occt-shadow did not become healthy; falling back to OCCT 7.9.3.");
      await this._stopKernel();
    }
  }

  async _restartKernelOnPort(kernelBin, port, jobs) {
    if (this.stopping || this.kernelProc) return;
    const env = {
      ...process.env,
      OCCT_THREADS: String(jobs),
      OCCT_SHADOW_MAX_CONCURRENT: String(jobs),
      OCCT_SHADOW_TIMEOUT_MS: "10000",
      OCCT_WORKER_CACHE_MB: "256",
      OCCT_WORKER_BODY_CACHE_MB: "256",
    };
    const proc = spawn(kernelBin, ["--serve", `127.0.0.1:${port}`], {
      cwd: this.configStore.serverDataDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.kernelProc = proc;
    proc.on("exit", (code, sig) => {
      if (this.kernelProc === proc) {
        this.kernelProc = null;
        if (!this.stopping) {
          console.warn(`[thrivima-desktop] Local occt-shadow exited (code=${code}, sig=${sig}); restarting...`);
          setTimeout(() => {
            if (!this.stopping) {
              this._restartKernelOnPort(kernelBin, port, jobs).catch(() => {});
            }
          }, 1500);
        }
      }
    });
  }

  async _waitForKernelHealth(port, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!this.kernelProc) return false;
      try {
        const r = await fetch(`http://127.0.0.1:${port}/health`);
        if (r.ok) return true;
      } catch {
        // retry until ready
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }

  async _stopKernel() {
    const kp = this.kernelProc;
    this.kernelProc = null;
    this.kernelPort = 0;
    if (!kp) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          kp.kill("SIGKILL");
        } catch {
          // Process already gone.
        }
        resolve();
      }, 2000);
      kp.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        kp.kill(process.platform === "win32" ? undefined : "SIGINT");
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  async start() {
    if (this.proc) return;
    this.stopping = false;
    this.port = await getFreePort();
    const bin = findServerBinary();
    const cores = typeof availableParallelism === "function" ? availableParallelism() : 4;
    const jobs = Math.max(2, Math.min(4, Math.floor(cores / 2) || 2));

    await this._startKernel(jobs);

    const args = [
      "--bind",
      `127.0.0.1:${this.port}`,
      "--db",
      this.configStore.localDbPath,
      "--data-dir",
      this.configStore.serverDataDir,
      "--state-store",
      "memory",
      "--peer-poll-ms",
      "0",
      "--regen-cache-mb",
      "512",
      "--regen-disk-cache-mb",
      "1024",
      "--import-cache-mb",
      "2048",
      "--session-ttl-days",
      "3650",
      "--allow-stale-wasm",
    ];

    const env = {
      ...buildLibraryEnv(bin),
      GC_BILLING: "off",
      GC_GEOMETRY_JOBS: String(jobs),
      RUST_LOG: process.env.RUST_LOG || "gc_server=info",
      ...(this.kernelPort
        ? {
            GC_KERNEL_CANARY_URL: `http://127.0.0.1:${this.kernelPort}`,
            GC_KERNEL_CANARY_PERCENT: "100",
            GC_KERNEL_CANARY_TIMEOUT_MS: "10000",
          }
        : {}),
    };

    this.proc = spawn(bin, args, {
      cwd: this.configStore.serverDataDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const record = (chunk) => {
      const lines = chunk.toString("utf8").split("\n").filter(Boolean);
      for (const l of lines) {
        this.logs.push(l);
        if (this.logs.length > 100) this.logs.shift();
      }
    };
    this.proc.stdout?.on("data", record);
    this.proc.stderr?.on("data", record);

    this.proc.on("exit", (code, sig) => {
      this.proc = null;
      if (!this.stopping) {
        console.warn(`[thrivima-desktop] Local gc-server exited (code=${code}, sig=${sig}); restarting...`);
        setTimeout(() => {
          if (!this.stopping) this.start().catch((e) => console.error("Failed to restart sidecar:", e));
        }, 1000);
      }
    });

    await this._waitForHealth();
    await this.ensureLocalSession();
  }

  async _waitForHealth(timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs;
    let lastErr = null;
    while (Date.now() < deadline) {
      if (!this.proc) {
        throw new Error(`gc-server exited early:\n${this.logs.slice(-15).join("\n")}`);
      }
      try {
        const r = await fetch(`${this.origin()}/api/health`);
        if (r.ok) {
          const j = await r.json();
          if (j?.status === "ok") return j;
        }
      } catch (e) {
        lastErr = e;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(
      `Timed out waiting for local gc-server health (${lastErr?.message || "no response"}):\n${this.logs.slice(-15).join("\n")}`,
    );
  }

  async ensureLocalSession() {
    const acct = this.configStore.state.localAccount;

    // 1. Validate existing saved session token if present.
    if (acct.token) {
      const me = await fetch(`${this.origin()}/api/auth/me`, {
        headers: { authorization: `Bearer ${acct.token}` },
      }).catch(() => null);
      if (me?.ok) {
        const data = await me.json();
        this.configStore.updateLocalAccount({ userId: data.user.id });
        await this._ensureDefaultProject(acct.token, data.orgs);
        return acct.token;
      }
    }

    // 2. Try logging in to existing local account.
    let authResp = await fetch(`${this.origin()}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: acct.email, password: acct.password }),
    });

    // 3. First boot: register the local workstation owner account.
    if (authResp.status === 404 || authResp.status === 401) {
      authResp = await fetch(`${this.origin()}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: acct.name,
          email: acct.email,
          password: acct.password,
        }),
      });
    }

    if (!authResp.ok) {
      const text = await authResp.text().catch(() => "");
      throw new Error(`Could not initialize local workspace session (${authResp.status}): ${text}`);
    }

    const authed = await authResp.json();
    this.configStore.updateLocalAccount({
      token: authed.token,
      userId: authed.user.id,
    });
    await this._ensureDefaultProject(authed.token, authed.orgs);
    return authed.token;
  }

  async _ensureDefaultProject(token, orgs) {
    const pr = await fetch(`${this.origin()}/api/projects`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!pr.ok) return;
    const projects = await pr.json();
    if (projects.length > 0) return;

    const orgId = orgs?.[0]?.id;
    if (!orgId) return;
    await fetch(`${this.origin()}/api/projects`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        org_id: orgId,
        name: "Local Documents",
        description: "Documents stored locally on this computer",
      }),
    });
  }

  async stop() {
    this.stopping = true;
    const p = this.proc;
    this.proc = null;
    if (p) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            p.kill("SIGKILL");
          } catch {
            // Process already gone.
          }
          resolve();
        }, 3000);
        p.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          p.kill(process.platform === "win32" ? undefined : "SIGINT");
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    }
    await this._stopKernel();
  }
}
