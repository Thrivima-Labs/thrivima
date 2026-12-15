#!/usr/bin/env node
// Geometry snapshot of Component tabs, for checking that a speed-up changes no geometry.
//
// For each named tab: a cold regenerate through the server (its per-feature ms and timings), the
// STL export (volume, bounding box and triangle count computed from the file, the file kept), and
// every body's mass properties, face refs (in order, with area and type) and edge refs.
//
//   node examples/perf/snapshot.mjs --url http://127.0.0.1:8197 --token gcp_… --doc <id> \
//        --tabs dog_body_lower,dog_body_upper --out /tmp/perf/golden
//   node examples/perf/snapshot.mjs --compare /tmp/perf/golden /tmp/perf/after [--tol 1e-6] [--json]
//
// The comparison exits 1 when a volume or bounding box differs by more than --tol (relative for
// volume, absolute mm for the box), and lists every triangle-count, face-name and edge-name change.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";

const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};

/** Volume (divergence theorem), bounding box and triangle count of a binary or ASCII STL. */
export function stlStats(buf) {
  const tris = [];
  const ascii = buf.subarray(0, 6).toString() === "solid " && !(buf.length >= 84 && 84 + buf.readUInt32LE(80) * 50 === buf.length);
  if (ascii) {
    const v = [...buf.toString().matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].map((m) => [+m[1], +m[2], +m[3]]);
    for (let i = 0; i + 2 < v.length; i += 3) tris.push([v[i], v[i + 1], v[i + 2]]);
  } else {
    const n = buf.readUInt32LE(80);
    for (let t = 0; t < n; t++) {
      const o = 84 + t * 50 + 12;
      const p = (k) => [buf.readFloatLE(o + k * 12), buf.readFloatLE(o + k * 12 + 4), buf.readFloatLE(o + k * 12 + 8)];
      tris.push([p(0), p(1), p(2)]);
    }
  }
  let vol = 0;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const [a, b, c] of tris) {
    vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    for (const p of [a, b, c]) for (let i = 0; i < 3; i++) (min[i] = Math.min(min[i], p[i])), (max[i] = Math.max(max[i], p[i]));
  }
  return { triangles: tris.length, volume: vol, bbox: { min, max } };
}

/** A JSON (or, for exports, binary) request with no timeout: a slow rebuild takes minutes. */
export function request(url, token, path, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(`${url}/api${path}`);
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(data ? { "Content-Length": Buffer.byteLength(data) } : {}) } },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          if (res.statusCode >= 300) return reject(new Error(`${path}: ${res.statusCode} ${buf.toString().slice(0, 2000)}`));
          resolve({ buf, headers: res.headers });
        });
      },
    );
    req.setTimeout(0);
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

async function api(url, token, path, body) {
  const { buf } = await request(url, token, path, body);
  return body?.format ? buf : JSON.parse(buf.toString());
}

export async function snapshot({ url, token, doc, tabs, out, branch = "main", force = true }) {
  mkdirSync(out, { recursive: true });
  const head = await api(url, token, `/documents/${doc}/branches/${branch}`);
  const all = Object.values(head.doc.tabs);
  const result = { url, doc, branch, seq: head.seq, taken_at: new Date().toISOString(), tabs: {} };
  for (const name of tabs) {
    const tab = all.find((t) => t.name === name || t.id === name);
    if (!tab) throw new Error(`no tab ${name}`);
    const one = join(out, `${tab.name}.json`);
    if (!force && existsSync(one)) {
      result.tabs[tab.name] = JSON.parse(readFileSync(one, "utf8"));
      continue;
    }
    const names = Object.fromEntries(Object.values(tab.kind.features ?? {}).map((f) => [f.id, f.name]));
    const t0 = performance.now();
    const regen = await api(url, token, `/documents/${doc}/branches/${branch}/regenerate`, { tab_id: tab.id });
    const wall = performance.now() - t0;
    const stl = await api(url, token, `/documents/${doc}/branches/${branch}/export`, { tab_id: tab.id, format: "stl" });
    writeFileSync(join(out, `${tab.name}.stl`), stl);
    result.tabs[tab.name] = {
      tab_id: tab.id,
      wall_ms: wall,
      timings: regen.timings,
      features: Object.entries(regen.features ?? {}).map(([id, f]) => ({ id, name: names[id] ?? id, ms: f.ms, status: f.status, message: f.message })),
      stl: stlStats(stl),
      bodies: (regen.bodies ?? []).map((b) => ({
        id: b.id,
        name: b.name,
        mass: b.mass,
        faces: (b.faces ?? []).map((f) => ({ ref: f.ref, type: f.type, area: f.area })),
        edges: (b.edges ?? []).map((e) => e.ref),
        triangles: b.indices ? Buffer.from(b.indices, "base64").length / 12 : undefined,
      })),
    };
    writeFileSync(one, JSON.stringify(result.tabs[tab.name]));
  }
  writeFileSync(join(out, "snapshot.json"), JSON.stringify(result, null, 1));
  return result;
}

export function compare(a, b, tol = 1e-6) {
  const report = { ok: true, tabs: {} };
  for (const [name, ta] of Object.entries(a.tabs)) {
    const tb = b.tabs[name];
    const r = (report.tabs[name] = { problems: [], notes: [] });
    if (!tb) {
      r.problems.push("missing in second snapshot");
      report.ok = false;
      continue;
    }
    const dv = Math.abs(ta.stl.volume - tb.stl.volume) / Math.max(1e-12, Math.abs(ta.stl.volume));
    const db = Math.max(...[0, 1, 2].flatMap((i) => [Math.abs(ta.stl.bbox.min[i] - tb.stl.bbox.min[i]), Math.abs(ta.stl.bbox.max[i] - tb.stl.bbox.max[i])]));
    r.stl = { volume: [ta.stl.volume, tb.stl.volume], rel_volume_diff: dv, bbox_max_diff_mm: db, triangles: [ta.stl.triangles, tb.stl.triangles] };
    if (dv > tol) r.problems.push(`STL volume differs by ${dv.toExponential(2)} (relative)`);
    if (db > tol) r.problems.push(`STL bounding box differs by ${db.toExponential(2)} mm`);
    if (ta.stl.triangles !== tb.stl.triangles) r.notes.push(`triangles ${ta.stl.triangles} → ${tb.stl.triangles}`);
    for (const ba of ta.bodies) {
      const bb = tb.bodies.find((x) => x.id === ba.id);
      if (!bb) {
        r.problems.push(`body ${ba.id} missing`);
        continue;
      }
      const mv = Math.abs(ba.mass.volume - bb.mass.volume) / Math.max(1e-12, Math.abs(ba.mass.volume));
      if (mv > tol) r.problems.push(`body ${ba.id} B-rep volume differs by ${mv.toExponential(2)}`);
      const fa = ba.faces.map((f) => f.ref);
      const fb = bb.faces.map((f) => f.ref);
      const sa = new Set(fa);
      const sb = new Set(fb);
      const gone = fa.filter((x) => !sb.has(x));
      const added = fb.filter((x) => !sa.has(x));
      if (gone.length || added.length) r.problems.push(`body ${ba.id}: face names changed: -${JSON.stringify(gone)} +${JSON.stringify(added)}`);
      else if (fa.join() !== fb.join()) r.notes.push(`body ${ba.id}: same face names, different order`);
      const ea = new Set(ba.edges);
      const eb = new Set(bb.edges);
      const egone = ba.edges.filter((x) => !eb.has(x));
      const eadd = bb.edges.filter((x) => !ea.has(x));
      if (egone.length || eadd.length) r.problems.push(`body ${ba.id}: edge names changed: -${egone.length} +${eadd.length} (${JSON.stringify(egone.slice(0, 5))} → ${JSON.stringify(eadd.slice(0, 5))})`);
      // Faces by name: area and type must match.
      const byRef = new Map(bb.faces.map((f) => [f.ref, f]));
      for (const f of ba.faces) {
        const g = byRef.get(f.ref);
        if (g && (g.type !== f.type || Math.abs(g.area - f.area) > 1e-6 * Math.max(1, f.area))) r.problems.push(`face ${f.ref}: ${f.type}/${f.area} → ${g.type}/${g.area}`);
      }
    }
    const fa = Object.fromEntries(ta.features.map((f) => [f.id, f]));
    for (const f of tb.features) if (fa[f.id] && fa[f.id].status !== f.status) r.problems.push(`feature ${f.name}: status ${fa[f.id].status} → ${f.status}`);
    if (r.problems.length) report.ok = false;
  }
  return report;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  if (argv.includes("--compare")) {
    const i = argv.indexOf("--compare");
    const [da, db] = [argv[i + 1], argv[i + 2]];
    const rep = compare(JSON.parse(readFileSync(join(da, "snapshot.json"), "utf8")), JSON.parse(readFileSync(join(db, "snapshot.json"), "utf8")), +opt("tol", "1e-6"));
    console.log(JSON.stringify(rep, null, 1));
    process.exit(rep.ok ? 0 : 1);
  }
  const res = await snapshot({
    url: opt("url", "http://127.0.0.1:8197"),
    token: opt("token", process.env.GC_TOKEN),
    doc: opt("doc"),
    branch: opt("branch", "main"),
    tabs: opt("tabs", "").split(",").filter(Boolean),
    out: opt("out", "/tmp/perf/snapshot"),
    force: !argv.includes("--resume"),
  });
  const brief = Object.fromEntries(
    Object.entries(res.tabs).map(([n, t]) => [n, { regen_ms: t.timings?.regen_ms, total_ms: t.timings?.total_ms, faces: t.bodies.reduce((s, b) => s + b.faces.length, 0), volume: t.stl.volume, triangles: t.stl.triangles, slowest: [...t.features].sort((x, y) => (y.ms ?? 0) - (x.ms ?? 0)).slice(0, 4).map((f) => `${f.name} ${f.ms} ms`) }]),
  );
  console.log(JSON.stringify(brief, null, 1));
}
