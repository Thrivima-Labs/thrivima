/**
 * Persistent client-side cache of regenerated body geometry (IndexedDB), keyed
 * by `(hash, quality)` and indexed by `(docId, branch, tab, cfg, quality)`.
 *
 * When a large assembly reloads after a page refresh, pre-warming `BodyCache`
 * from IndexedDB lets `known_bodies` match the server's hashes immediately so
 * unchanged parts come back as tiny `{id, name, hash, unchanged: true}` markers
 * instead of re-transferring hundreds of megabytes of meshes.
 *
 * Missing or evicted entries are safe: `serverRegen` detects `missing` from
 * `mergeBodies` and refetches that tab in full automatically.
 */
import type { MeshQuality, RegenBody } from "./regen";
import type { BodyCache } from "./regenCache";

const DB_NAME = "graphicad-body-cache";
const DB_VERSION = 1;
const STORE_BODIES = "bodies";
const STORE_TABS = "tabs";
const MAX_DISK_BODIES = 3000;

interface StoredEdge {
  ref: string;
  points: ArrayBuffer;
  free?: boolean;
}

interface StoredBody {
  key: string;
  id: string;
  name?: string;
  kind: RegenBody["kind"];
  hash: string;
  quality: MeshQuality;
  positions: ArrayBuffer;
  normals?: ArrayBuffer;
  indices: ArrayBuffer;
  faces: RegenBody["faces"];
  faceInfo: RegenBody["faceInfo"];
  edges?: StoredEdge[];
  mass?: RegenBody["mass"];
  sheet?: RegenBody["sheet"];
  color?: RegenBody["color"];
  faceTints?: RegenBody["faceTints"];
  facePlanes?: RegenBody["facePlanes"];
  lod?: { positions: ArrayBuffer; normals: ArrayBuffer; indices: ArrayBuffer; triangles: number };
  updatedAt: number;
}

interface StoredTabRefs {
  key: string;
  hashes: string[];
  updatedAt: number;
}

const bodyKey = (hash: string, quality: MeshQuality) => `${hash}|${quality}`;
const tabKey = (docId: string, branch: string, tab: string, cfg: string | null, quality: MeshQuality) =>
  `${docId}|${branch}|${tab}|${cfg ?? ""}|${quality}`;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_BODIES)) {
          const s = db.createObjectStore(STORE_BODIES, { keyPath: "key" });
          s.createIndex("updatedAt", "updatedAt");
        }
        if (!db.objectStoreNames.contains(STORE_TABS)) {
          db.createObjectStore(STORE_TABS, { keyPath: "key" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(undefined);
  });
}

function copyBuf(view: Float32Array | Uint32Array): ArrayBuffer {
  const out = new Uint8Array(view.byteLength);
  out.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return out.buffer;
}

function serializeBody(b: RegenBody, quality: MeshQuality, now: number): StoredBody | null {
  if (!b.hash) return null;
  return {
    key: bodyKey(b.hash, quality),
    id: b.id,
    name: b.name,
    kind: b.kind,
    hash: b.hash,
    quality,
    positions: copyBuf(b.positions),
    ...(b.normals ? { normals: copyBuf(b.normals) } : {}),
    indices: copyBuf(b.indices),
    faces: b.faces,
    faceInfo: b.faceInfo ?? [],
    ...(b.edges ? { edges: b.edges.map((e) => ({ ref: e.ref, points: copyBuf(e.points), ...(e.free ? { free: true } : {}) })) } : {}),
    ...(b.mass ? { mass: b.mass } : {}),
    ...(b.sheet ? { sheet: b.sheet } : {}),
    ...(b.color ? { color: b.color } : {}),
    ...(b.faceTints ? { faceTints: b.faceTints } : {}),
    ...(b.facePlanes ? { facePlanes: b.facePlanes } : {}),
    ...(b.lod ? { lod: { positions: copyBuf(b.lod.positions), normals: copyBuf(b.lod.normals), indices: copyBuf(b.lod.indices), triangles: b.lod.triangles } } : {}),
    updatedAt: now,
  };
}

function hydrateBody(s: StoredBody): RegenBody {
  return {
    id: s.id,
    name: s.name,
    kind: s.kind,
    hash: s.hash,
    positions: new Float32Array(s.positions),
    ...(s.normals ? { normals: new Float32Array(s.normals) } : {}),
    indices: new Uint32Array(s.indices),
    faces: s.faces,
    faceInfo: s.faceInfo ?? [],
    ...(s.edges ? { edges: s.edges.map((e) => ({ ref: e.ref, points: new Float32Array(e.points), ...(e.free ? { free: true } : {}) })) } : {}),
    ...(s.mass ? { mass: s.mass } : {}),
    ...(s.sheet ? { sheet: s.sheet } : {}),
    ...(s.color ? { color: s.color } : {}),
    ...(s.faceTints ? { faceTints: s.faceTints } : {}),
    ...(s.facePlanes ? { facePlanes: s.facePlanes } : {}),
    ...(s.lod ? { lod: { positions: new Float32Array(s.lod.positions), normals: new Float32Array(s.lod.normals), indices: new Uint32Array(s.lod.indices), triangles: s.lod.triangles } } : {}),
  };
}

/** Pre-warm RAM `BodyCache` from IndexedDB for tabs that do not yet have in-memory hashes. */
export async function warmBodyCacheFromDisk(
  cache: BodyCache,
  docId: string,
  branch: string,
  slots: readonly { tab: string; configuration: string | null; quality: MeshQuality }[],
): Promise<void> {
  const missingSlots = slots.filter((s) => cache.known(s.tab, s.configuration, "model", s.quality).size === 0);
  if (!missingSlots.length) return;
  const db = await openDb();
  if (!db) return;
  try {
    const txTabs = db.transaction(STORE_TABS, "readonly");
    const tabStore = txTabs.objectStore(STORE_TABS);
    const tabRows = await Promise.all(
      missingSlots.map((s) => idbReq<StoredTabRefs>(tabStore.get(tabKey(docId, branch, s.tab, s.configuration, s.quality)))),
    );
    const neededBodyKeys = new Map<string, { hash: string; quality: MeshQuality }>();
    const slotHashes: { slot: (typeof missingSlots)[number]; hashes: string[] }[] = [];
    for (let i = 0; i < missingSlots.length; i++) {
      const row = tabRows[i];
      if (!row?.hashes.length) continue;
      slotHashes.push({ slot: missingSlots[i], hashes: row.hashes });
      for (const h of row.hashes) {
        const bk = bodyKey(h, missingSlots[i].quality);
        if (!neededBodyKeys.has(bk)) neededBodyKeys.set(bk, { hash: h, quality: missingSlots[i].quality });
      }
    }
    if (!neededBodyKeys.size) return;

    const txBodies = db.transaction(STORE_BODIES, "readonly");
    const bodyStore = txBodies.objectStore(STORE_BODIES);
    const keys = [...neededBodyKeys.keys()];
    const storedBodies = await Promise.all(keys.map((k) => idbReq<StoredBody>(bodyStore.get(k))));
    const hydrated = new Map<string, RegenBody>();
    for (let i = 0; i < keys.length; i++) {
      const sb = storedBodies[i];
      if (sb) hydrated.set(keys[i], hydrateBody(sb));
    }
    for (const { slot, hashes } of slotHashes) {
      const bodies: RegenBody[] = [];
      for (const h of hashes) {
        const b = hydrated.get(bodyKey(h, slot.quality));
        if (b) bodies.push(b);
      }
      if (bodies.length) {
        cache.store(slot.tab, slot.configuration, "model", bodies, slot.quality);
      }
    }
  } catch {
    /* IndexedDB unavailable or closed: continue without disk cache */
  }
}

const pendingBodies = new Map<string, { body: RegenBody; quality: MeshQuality }>();
const pendingTabs = new Map<string, string[]>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/** Queue newly decoded bodies & tab hash mappings for asynchronous IndexedDB persistence. */
export function persistBodiesToDisk(
  docId: string,
  branch: string,
  tab: string,
  configuration: string | null,
  quality: MeshQuality,
  bodies: readonly RegenBody[],
): void {
  if (typeof indexedDB === "undefined") return;
  const hashes: string[] = [];
  for (const b of bodies) {
    if (!b.hash) continue;
    hashes.push(b.hash);
    pendingBodies.set(bodyKey(b.hash, quality), { body: b, quality });
  }
  if (!hashes.length) return;
  pendingTabs.set(tabKey(docId, branch, tab, configuration, quality), hashes);
  if (flushTimer === null) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushDiskWrites();
    }, 300);
  }
}

async function flushDiskWrites(): Promise<void> {
  if (!pendingBodies.size && !pendingTabs.size) return;
  const bodiesBatch = [...pendingBodies.values()];
  const tabsBatch = [...pendingTabs.entries()];
  pendingBodies.clear();
  pendingTabs.clear();
  const db = await openDb();
  if (!db) return;
  try {
    const now = Date.now();
    const tx = db.transaction([STORE_BODIES, STORE_TABS], "readwrite");
    const bStore = tx.objectStore(STORE_BODIES);
    const tStore = tx.objectStore(STORE_TABS);
    for (const { body, quality } of bodiesBatch) {
      const rec = serializeBody(body, quality, now);
      if (rec) bStore.put(rec);
    }
    for (const [key, hashes] of tabsBatch) {
      tStore.put({ key, hashes, updatedAt: now } satisfies StoredTabRefs);
    }
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
    void pruneIfNeeded(db);
  } catch {
    /* ignore quota or transaction errors */
  }
}

async function pruneIfNeeded(db: IDBDatabase): Promise<void> {
  try {
    const tx = db.transaction(STORE_BODIES, "readwrite");
    const store = tx.objectStore(STORE_BODIES);
    const count = await idbReq<number>(store.count());
    if (!count || count <= MAX_DISK_BODIES) return;
    let toDelete = count - Math.floor(MAX_DISK_BODIES * 0.85);
    const idx = store.index("updatedAt");
    await new Promise<void>((resolve) => {
      const curReq = idx.openCursor();
      curReq.onsuccess = () => {
        const cur = curReq.result;
        if (!cur || toDelete <= 0) {
          resolve();
          return;
        }
        cur.delete();
        toDelete--;
        cur.continue();
      };
      curReq.onerror = () => resolve();
    });
  } catch {
    /* ignore */
  }
}
