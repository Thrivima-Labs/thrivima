// Runs the e2e suite against a local-mode and a server-mode dev server, prints
// one table and exits non-zero if any script failed.
//
//   node e2e/run-all.mjs --server <url> --local <url> --out <dir>
//                        [--server-log <path>] [--only smoke,review] [--jobs 1] [--timeout 300]
//                        [--checks [--stream sN] [--base main]]
//
// Each script writes to <out>/<mode>/<script>/ (screenshots, downloads,
// summary.json) and its console output to <out>/<mode>/<script>.log.
// A stream's own v2 script joins the run by declaring its modes on a line of
// its own near the top, e.g. `// @e2e-modes: local server`.
// A script that needs longer than --timeout says so the same way: `// @e2e-timeout: 1500` (seconds).
//
// --checks first runs the guardrails from the definition of done (plan §4.0):
// tools/check-ui.mjs --strict, where any finding fails the run (integration
// week, plan §4.11; the notes say what is new since --base), and
// tools/check-ownership.mjs for --stream (default: the stream in the branch
// name). Their output goes to <out>/checks/.
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// Plan §4.3: which of the eight F0a scripts run in which mode.
const CORE = [
  ["local", "smoke"],
  ["local", "sketch"],
  ["local", "learn"],
  ["server", "server"],
  ["server", "drawing"],
  ["server", "review"],
  ["server", "follow"],
  ["server", "enterprise"],
  ["server", "sketch"],
];

const opts = parseArgs(process.argv.slice(2));
const out = resolve(opts.out ?? "e2e-out");
const only = opts.only ? new Set(opts.only.split(",").map((s) => s.trim())) : null;
const jobs = Math.max(1, Number(opts.jobs ?? 1));
const timeoutMs = Number(opts.timeout ?? 300) * 1000;
const urls = { local: opts.local, server: opts.server };
const serverLog = opts["server-log"] ? resolve(opts["server-log"]) : null;

if (!urls.local && !urls.server) {
  console.error("usage: node e2e/run-all.mjs --server <url> --local <url> --out <dir> [--server-log <path>] [--only a,b] [--jobs n] [--timeout s] [--checks [--stream sN] [--base ref]]");
  process.exit(2);
}
if (serverLog && !existsSync(serverLog)) {
  console.error(`--server-log ${serverLog} does not exist`);
  process.exit(2);
}

const core = new Set(CORE.map(([, name]) => name));
const extra = readdirSync(here)
  .filter((f) => f.endsWith(".mjs") && f !== "run-all.mjs" && !core.has(f.slice(0, -4)))
  .sort()
  .map((f) => ({ name: f.slice(0, -4), modes: declaredModes(join(here, f)) }));
const plan = [...CORE, ...extra.flatMap((s) => (s.modes ?? []).map((m) => [m, s.name]))].filter(([, name]) => !only || only.has(name));

const rows = [];
const skipped = [];
for (const [mode, name] of plan) {
  if (!urls[mode]) skipped.push(`${mode}/${name} (no --${mode} URL)`);
  else rows.push({ mode, name });
}
for (const s of extra) if (!s.modes) skipped.push(`${s.name} (no "// @e2e-modes:" line)`);

mkdirSync(out, { recursive: true });
const started = Date.now();
const checks = opts.checks ? await preChecks() : [];
await pool(rows, jobs, runOne);

printTable(rows);
if (checks.length) printChecks(checks);
if (skipped.length) console.log(`\nnot run: ${skipped.join(", ")}`);
const failed = rows.filter((r) => !r.ok);
const failedChecks = checks.filter((c) => c.result === "FAIL");
console.log(`\n${rows.length - failed.length}/${rows.length} passed${checks.length ? `, ${checks.length - failedChecks.length}/${checks.length} pre-checks passed` : ""} in ${((Date.now() - started) / 1000).toFixed(0)} s · details in ${out}`);
writeFileSync(join(out, "run-all.json"), `${JSON.stringify({ urls, serverLog, rows, skipped, ...(checks.length ? { checks } : {}) }, null, 2)}\n`);
process.exit(failed.length || failedChecks.length || !rows.length ? 1 : 0);

// ---------------------------------------------------------------- helpers

function parseArgs(argv) {
  const flags = new Set(["checks"]); // take no value
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([^=]+)(?:=(.*))?$/);
    if (!m) continue;
    o[m[1]] = m[2] ?? (flags.has(m[1]) ? "true" : argv[++i]);
  }
  return o;
}

/** The guardrail scripts, run once before the e2e scripts; either fails the run. */
async function preChecks() {
  const root = resolve(here, "../../..");
  const dir = join(out, "checks");
  mkdirSync(dir, { recursive: true });
  const base = opts.base ?? "main";
  const done = [];

  let t0 = Date.now();
  // Reported against --base for the notes; the verdict is on every finding, whatever the base had.
  let ui = await tool(root, "tools/check-ui.mjs", ["--json", "--warn", "--base", base]);
  // Without that base (a shallow clone, another default branch) still report the totals.
  const noBase = ui.code === 2 ? lastLine(ui.stderr) : null;
  if (noBase) ui = await tool(root, "tools/check-ui.mjs", ["--json", "--warn"]);
  writeFileSync(join(dir, "check-ui.json"), ui.stdout);
  let r = null;
  try {
    r = ui.code === 0 ? JSON.parse(ui.stdout) : null;
  } catch {
    ui.stderr += "\ncheck-ui printed no JSON";
  }
  if (r) {
    const total = Object.values(r.rules).reduce((n, x) => n + x.total, 0);
    const added = Object.entries(r.rules).filter(([, x]) => x.new).map(([k, x]) => `+${x.new} ${k}`);
    const byRule = Object.entries(r.rules).filter(([, x]) => x.total).map(([k, x]) => `${x.total} ${k}`);
    const notes = [`${total} findings${r.base ? `, ${r.base.newTotal} new since ${base}` : ""}`, ...(total ? byRule : []), ...added];
    if (noBase) notes.push(noBase);
    if (r.dependencies?.note) notes.push(r.dependencies.note);
    done.push({ name: "check-ui", result: total ? "FAIL" : "pass", seconds: secs(t0), notes });
  } else done.push({ name: "check-ui", result: "FAIL", seconds: secs(t0), notes: [`exit ${ui.code}: ${lastLine(ui.stderr)}`] });

  t0 = Date.now();
  const own = await tool(root, "tools/check-ownership.mjs", [...(opts.stream ? [opts.stream] : []), "--base", base]);
  writeFileSync(join(dir, "check-ownership.txt"), `${own.stdout}${own.stderr}`);
  const lines = own.stdout.trim().split("\n");
  const err = lastLine(own.stderr);
  if (own.code === 0) done.push({ name: "check-ownership", result: "pass", seconds: secs(t0), notes: [lines[0].replace(/^check-ownership: /, "")] });
  else if (own.code === 2 && /which stream/.test(err)) {
    // Not on a stream branch (e.g. main during integration) and no --stream given.
    done.push({ name: "check-ownership", result: "skip", seconds: secs(t0), notes: [`${err} (pass --stream sN)`] });
  } else {
    const bad = lines.filter((l) => l.includes("NOT OWNED")).map((l) => l.trim().replace(/^NOT OWNED\s+/, "").replace(/\s+\(.*\)$/, ""));
    done.push({ name: "check-ownership", result: "FAIL", seconds: secs(t0), notes: bad.length ? [`${bad.length} not owned: ${bad.slice(0, 5).join(", ")}${bad.length > 5 ? ", ..." : ""}`] : [err] });
  }
  for (const c of done) process.stderr.write(`${c.result === "FAIL" ? "✗" : "✓"} check/${c.name} (${c.result})\n`);
  return done;
}

function tool(cwd, script, args) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(cwd, script), ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

// Function declarations, not consts: preChecks() runs before this point of the module is evaluated.
function secs(t0) {
  return +((Date.now() - t0) / 1000).toFixed(1);
}

function lastLine(s) {
  return String(s).trim().split("\n").at(-1).replace(/^check-[a-z]+: /, "");
}

function printChecks(list) {
  console.log("\npre-check        result  time    notes");
  for (const c of list) console.log(`${c.name.padEnd(17)}${c.result.padEnd(8)}${`${c.seconds} s`.padEnd(8)}${c.notes.join(" · ")}`);
}

// A long script (so101 drives a 266-part robot through the UI) states its own
// budget near the top, e.g. `// @e2e-timeout: 1500` (seconds). It wins over
// --timeout when it is longer: a flat cap killed so101 mid-run every time.
function declaredTimeout(name) {
  try {
    const head = readFileSync(join(here, `${name}.mjs`), "utf8").split("\n").slice(0, 40).join("\n");
    const m = head.match(/^\/\/\s*@e2e-timeout:\s*(\d+)/m);
    return m ? Number(m[1]) * 1000 : 0;
  } catch {
    return 0;
  }
}

function declaredModes(file) {
  const head = readFileSync(file, "utf8").split("\n").slice(0, 40).join("\n");
  const m = head.match(/^\/\/\s*@e2e-modes:\s*(.+)$/m);
  return m ? m[1].split(/[\s,]+/).filter((x) => x === "local" || x === "server") : null;
}

async function pool(items, n, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

function runOne(row) {
  const dir = join(out, row.mode, row.name);
  // A stale FAIL screenshot or summary must not survive into this run.
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const argv = [join(here, `${row.name}.mjs`), urls[row.mode], dir];
  if (row.mode === "server" && serverLog) argv.push(serverLog);
  const log = createWriteStream(`${dir}.log`);
  const t0 = Date.now();
  process.stderr.write(`▶ ${row.mode}/${row.name}\n`);
  // The script's own watchdog fires first, so a hung script still reports its step and screenshot.
  const limit = Math.max(timeoutMs, declaredTimeout(row.name));
  row.limit = limit;
  const env = { ...process.env, E2E_SCRIPT_TIMEOUT_MS: String(Math.max(30000, limit - 30000)) };
  return new Promise((done) => {
    const child = spawn(process.execPath, argv, { cwd: resolve(here, ".."), env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    const timer = setTimeout(() => {
      row.timedOut = true;
      child.kill("SIGKILL");
    }, limit);
    child.on("close", (code) => {
      clearTimeout(timer);
      log.end();
      row.code = code;
      row.seconds = +((Date.now() - t0) / 1000).toFixed(1);
      try {
        row.summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
      } catch {
        row.summary = null;
      }
      // Both must agree: a script that exits 0 without a passing summary did not run its checks.
      row.ok = code === 0 && !!row.summary?.ok;
      process.stderr.write(`${row.ok ? "✓" : "✗"} ${row.mode}/${row.name} (${row.seconds} s)\n`);
      done();
    });
  });
}

function notesOf(r) {
  const s = r.summary;
  if (r.timedOut) return [`killed after ${(r.limit ?? timeoutMs) / 1000} s`];
  if (!s) return [`exit ${r.code}, no summary (see ${r.mode}/${r.name}.log)`];
  const n = [];
  if (s.crash) n.push(`crash in "${s.crash.step ?? "setup"}": ${s.crash.error.split("\n")[0].slice(0, 120)}`);
  if (s.failed.length) n.push(`failed: ${s.failed.join("; ")}`);
  if (s.pageErrors.length) n.push(`${s.pageErrors.length} page error(s): ${s.pageErrors[0].slice(0, 100)}`);
  if (s.consoleErrors.length) n.push(`${s.consoleErrors.length} console error(s): ${s.consoleErrors[0].slice(0, 100)}`);
  if (s.externalRequests.length) n.push(`${s.externalRequests.length} external request(s): ${s.externalRequests[0].slice(0, 100)}`);
  for (const [k, v] of Object.entries(s.result ?? {})) if (typeof v === "string" && v.startsWith("skipped")) n.push(`${k}: ${v}`);
  if (r.ok && !n.length && s.tolerated?.externalHosts?.length) n.push(`tolerated: ${s.tolerated.externalHosts.join(", ")}`);
  return n;
}

function printTable(list) {
  const table = list.map((r) => {
    const a = r.summary?.assertions ?? [];
    return [r.mode, r.name, r.ok ? "pass" : "FAIL", `${r.seconds ?? "-"} s`, `${a.filter((x) => x.ok).length}/${a.length}`, notesOf(r).join(" · ")];
  });
  const head = ["mode", "script", "result", "time", "checks", "notes"];
  const width = head.map((h, i) => Math.max(h.length, ...table.map((t) => t[i].length)));
  const line = (cells) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(width[i]))).join("  ");
  console.log(`\n${line(head)}\n${line(width.map((w) => "-".repeat(w)))}`);
  for (const t of table) console.log(line(t));
}
