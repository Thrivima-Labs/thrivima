/**
 * Document thumbnails for the home page (plan 4.8 M2 task 7, SH-20): a
 * picture of the model, taken while the document is open, cached in IndexedDB
 * AND synced with the Thrivima server (`/api/documents/:id/thumbnail`) so
 * every document with a Component shows a real 3D preview across devices and
 * sessions (including existing documents rendered on-demand server-side).
 */
import { useEffect, useState } from "react";
import { busyDocIds, subscribeRuns } from "../ai/agent/runs";
import type { RegenBody } from "../partstudio/regen";
import { isSimpleView } from "../ui/layout/simpleView";
import { getActiveViewport, onViewportModelReady } from "../viewport/active";
import { BLANK_RETRY_MS, captureDue, captureSize, FULL, legacySchedule, SETTLE_MS, type ThumbnailState } from "./thumbnailSchedule";

const DB_NAME = "graphicad-thumbnails";
const STORE = "thumbs";

interface Stored {
  key: string;
  blob: Blob;
  at: number;
}

export interface ThumbnailUploadTarget {
  docId: string;
  branch?: string;
  tabId?: string | null;
  canEdit: boolean;
}

let db: Promise<IDBDatabase | null> | null = null;
function openDb(): Promise<IDBDatabase | null> {
  db ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "key" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return db;
}

const listeners = new Set<(key: string) => void>();
/** Session cache of server thumbnail URLs that returned 204 No Content (blank doc). */
const serverEmpty = new Set<string>();
const inflightServerFetch = new Map<string, Promise<Blob | null>>();

export async function saveThumbnail(
  key: string,
  blob: Blob,
  opts?: { at?: number; upload?: ThumbnailUploadTarget },
): Promise<void> {
  // Clear any cached "empty" marker for this document so cards refresh immediately.
  for (const k of [...serverEmpty]) {
    if (k.startsWith(`${key}|`)) serverEmpty.delete(k);
  }
  const d = await openDb();
  if (d) {
    await new Promise<void>((resolve) => {
      try {
        const tx = d.transaction(STORE, "readwrite");
        tx.objectStore(STORE).put({ key, blob, at: opts?.at ?? Date.now() } satisfies Stored);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
  for (const l of [...listeners]) l(key);
  if (opts?.upload?.canEdit) {
    void uploadThumbnailToServer(opts.upload, blob);
  }
}

async function uploadThumbnailToServer(target: ThumbnailUploadTarget, blob: Blob): Promise<void> {
  try {
    const qs = new URLSearchParams();
    if (target.tabId) qs.set("tab_id", target.tabId);
    if (target.branch) qs.set("branch", target.branch);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    await fetch(`/api/documents/${encodeURIComponent(target.docId)}/thumbnail${suffix}`, {
      method: "PUT",
      credentials: "include",
      headers: { "content-type": blob.type || "image/webp" },
      body: blob,
      keepalive: blob.size <= 60_000,
    });
  } catch {
    /* best effort — local IndexedDB copy is already saved */
  }
}

/** Drops a document's picture; the returned function puts it back (the trash's Undo). */
export function forgetThumbnail(key: string): () => void {
  const kept = loadThumbnail(key);
  void kept.then(() => removeStored(key));
  forgetLegacy(key);
  return () => {
    void kept.then((blob) => blob && saveThumbnail(key, blob));
  };
}

async function removeStored(key: string): Promise<void> {
  const d = await openDb();
  if (!d) return;
  try {
    d.transaction(STORE, "readwrite").objectStore(STORE).delete(key);
  } catch {
    /* nothing stored */
  }
}

// Pictures from the build that kept them in localStorage, by bare document id.
const LEGACY = "graphicad.thumbs.v1";
const bareId = (key: string) => key.replace(/^local:/, "");

function readLegacy(): { id: string; url: string }[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LEGACY) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((e): e is { id: string; url: string } => typeof e?.id === "string" && typeof e?.url === "string") : [];
  } catch {
    return [];
  }
}

function legacyThumbnail(key: string): string | null {
  const url = readLegacy().find((e) => e.id === bareId(key))?.url;
  return url?.startsWith("data:image/") ? url : null;
}

function forgetLegacy(key: string) {
  const all = readLegacy();
  const rest = all.filter((e) => e.id !== bareId(key));
  if (rest.length === all.length) return;
  try {
    if (rest.length) localStorage.setItem(LEGACY, JSON.stringify(rest));
    else localStorage.removeItem(LEGACY);
  } catch {
    /* blocked storage */
  }
}

async function loadThumbnailRecord(key: string): Promise<Stored | null> {
  const d = await openDb();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const req = d.transaction(STORE, "readonly").objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as Stored | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadThumbnail(key: string): Promise<Blob | null> {
  return (await loadThumbnailRecord(key))?.blob ?? null;
}

async function fetchServerThumbnail(key: string, serverUrl: string, serverUpdatedAt?: number | null): Promise<Blob | null> {
  const cacheKey = `${key}|${serverUrl}`;
  if (serverEmpty.has(cacheKey)) return null;
  const inflight = inflightServerFetch.get(cacheKey);
  if (inflight) return inflight;
  const p = (async () => {
    try {
      const r = await fetch(serverUrl, { credentials: "include" });
      if (r.status === 204 || r.status === 404) {
        serverEmpty.add(cacheKey);
        // A card that waited for this can now look further (home/missingPicture.ts).
        for (const l of [...listeners]) l(key);
        return null;
      }
      if (!r.ok) return null;
      const ct = r.headers.get("content-type") ?? "";
      if (!ct.startsWith("image/")) return null;
      const blob = await r.blob();
      if (!blob.size) return null;
      await saveThumbnail(key, blob, { at: serverUpdatedAt ?? Date.now() });
      return blob;
    } catch {
      return null;
    } finally {
      inflightServerFetch.delete(cacheKey);
    }
  })();
  inflightServerFetch.set(cacheKey, p);
  return p;
}

/** The server was asked for this document's picture and has none: there is nothing in it, or it could not be drawn just now. */
export const serverHasNoPicture = (key: string): boolean => [...serverEmpty].some((k) => k.startsWith(`${key}|`));

/** The key a document's picture is kept under: a guest's documents are this browser's own (local/localDocs.ts `newLocalId`). */
export const thumbnailKeyOf = (docId: string): string => (docId.startsWith("local-") ? `local:${docId}` : docId);

/**
 * Pictures a design from its finished bodies when no view of it is open: a request that carried on after the design was
 * left, or a picture that was lost. Returns whether there is one now; never throws.
 */
export async function savePictureOf(docId: string, result: { bodies: readonly RegenBody[] }): Promise<boolean> {
  try {
    const { pictureOfBodies } = await import("../viewport/bodyPicture");
    const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
    // Twice the size: a phone's renderer draws without smoothing, and the card scales it down.
    const blob = await pictureOfBodies(result.bodies, { w: FULL.w * 2, h: FULL.h * 2 }, theme);
    if (!blob) return false;
    const key = thumbnailKeyOf(docId);
    await saveThumbnail(key, blob, key === docId ? { upload: { docId, canEdit: true } } : undefined);
    return true;
  } catch {
    return false;
  }
}

/**
 * An object URL for a document's thumbnail, or null; follows new captures,
 * hydrates from the server when missing or newer on the server, and revokes
 * object URLs cleanly on unmount.
 */
export function useThumbnail(
  key: string | null,
  opts?: { serverUrl?: string | null; serverUpdatedAt?: number | null; load?: boolean },
): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const serverUrl = opts?.serverUrl ?? null;
  const serverUpdatedAt = opts?.serverUpdatedAt ?? null;
  const shouldLoad = opts?.load ?? true;

  useEffect(() => {
    if (!key) return;
    const on = (k: string) => k === key && setVersion((v) => v + 1);
    listeners.add(on);
    return () => {
      listeners.delete(on);
    };
  }, [key]);

  useEffect(() => {
    if (!key) return;
    let current = true;
    void loadThumbnailRecord(key).then((rec) => {
      if (!current) return;
      if (rec?.blob) {
        setUrl(URL.createObjectURL(rec.blob));
      } else {
        setUrl(legacyThumbnail(key));
      }
      const needsServer =
        Boolean(serverUrl && shouldLoad) &&
        (!rec?.blob || (serverUpdatedAt != null && serverUpdatedAt > rec.at));
      if (needsServer && serverUrl) {
        void fetchServerThumbnail(key, serverUrl, serverUpdatedAt).then((blob) => {
          if (current && blob) setUrl(URL.createObjectURL(blob));
        });
      }
    });
    return () => {
      current = false;
    };
  }, [key, version, serverUrl, serverUpdatedAt, shouldLoad]);

  // An object URL goes once the picture showing it has been replaced or the card has gone, never while an <img> still loads it.
  useEffect(
    () => () => {
      if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
    },
    [url],
  );
  return key ? url : null;
}

/** A picture of the active viewport (C1 captureThumbnail), or null when there is none or it has no visible geometry yet. */
export async function captureActiveThumbnail(size: { w: number; h: number } = FULL): Promise<Blob | null> {
  try {
    return (await getActiveViewport()?.captureThumbnail(size.w, size.h)) ?? null;
  } catch {
    return null;
  }
}

// Per-document schedule state (so one slow document never starves another).
const schedByKey = new Map<string, ThumbnailState>();
const opened: Record<string, number> = {};
let watchingInput = false;
let lastGlobalInputAt = 0;

function schedFor(key: string): ThumbnailState {
  let s = schedByKey.get(key);
  if (!s) {
    s = { cost: null, lastAt: -Infinity, lastInputAt: lastGlobalInputAt, lastChangeAt: 0, dirty: false };
    schedByKey.set(key, s);
  }
  s.lastInputAt = Math.max(s.lastInputAt, lastGlobalInputAt);
  return s;
}

function watchInput() {
  if (watchingInput || typeof window === "undefined") return;
  watchingInput = true;
  const seen = () => {
    lastGlobalInputAt = performance.now();
    for (const s of schedByKey.values()) s.lastInputAt = lastGlobalInputAt;
  };
  for (const t of ["pointerdown", "pointermove", "keydown", "wheel"] as const) window.addEventListener(t, seen, { capture: true, passive: true });
}
const idle = (cb: () => void) => (typeof requestIdleCallback === "function" ? requestIdleCallback(cb, { timeout: 3000 }) : setTimeout(cb, 0));

/**
 * Keeps `key`'s thumbnail fresh while its document is open: after opening,
 * once 3D geometry finishes rendering, after edits, on tab switches, and as a
 * quick last-chance capture when closing/navigating away. Saves locally to
 * IndexedDB and uploads to the server when `upload.canEdit` is true.
 */
export function useThumbnailCapture(
  key: string | null,
  version: unknown,
  tabId?: string | null,
  upload?: ThumbnailUploadTarget,
): void {
  const uploadDocId = upload?.docId;
  const uploadBranch = upload?.branch;
  const uploadCanEdit = upload?.canEdit ?? false;

  useEffect(() => {
    if (!key) return;
    let current = true;
    const uploadTarget: ThumbnailUploadTarget | undefined =
      uploadDocId && uploadCanEdit
        ? { docId: uploadDocId, branch: uploadBranch, tabId, canEdit: true }
        : undefined;

    if (legacySchedule()) {
      const shoot = () => {
        if (document.visibilityState !== "visible") return;
        void captureActiveThumbnail().then((blob) => {
          if (current && blob) void saveThumbnail(key, blob, { upload: uploadTarget });
        });
      };
      const settled = setTimeout(shoot, 2000);
      const refresh = setInterval(shoot, 12_000);
      return () => {
        current = false;
        clearTimeout(settled);
        clearInterval(refresh);
      };
    }

    watchInput();
    const sched = schedFor(key);
    opened[key] ??= performance.now();
    sched.dirty = true;
    sched.lastChangeAt = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let blanks = 0;
    const running = () => isSimpleView() && busyDocIds().includes(bareId(key));
    sched.held = running();
    // A phone's design with no picture at all is owed one as soon as there is something to see.
    let pictured = true;
    let seen = false;
    const owe = () => {
      if (pictured || !seen || !isSimpleView()) return;
      sched.owed = true;
      check();
    };
    void loadThumbnail(key).then((blob) => {
      pictured = !!blob;
      if (current) owe();
    });

    /** Draws it now and keeps it. The change counts as pictured only when nothing has changed since. */
    const shoot = (scheduled: boolean): Promise<Blob | null> => {
      const changeAt = sched.lastChangeAt;
      const t0 = performance.now();
      const pending = captureActiveThumbnail(isSimpleView() ? FULL : captureSize(sched.cost));
      const t1 = performance.now();
      return pending.then((blob) => {
        // A try that found nothing is no picture: were it to count as one, a design made right after it was opened
        // would wait 20 s or more for its first, and by then its maker has left.
        if (!blob) return null;
        if (scheduled) {
          sched.cost = t1 - t0;
          sched.lastAt = t1;
        }
        if (sched.lastChangeAt === changeAt) {
          sched.dirty = false;
          sched.owed = false;
        }
        pictured = true;
        void saveThumbnail(key, blob, { upload: uploadTarget });
        return blob;
      });
    };

    const runCapture = () => {
      if (!current) return;
      void shoot(true).then((blob) => {
        if (blob || !current || performance.now() - opened[key] >= 45_000) return;
        // The model was still empty or loading: again once its geometry settles (onModelReady), or in a while.
        sched.dirty = true;
        clearTimeout(timer);
        timer = setTimeout(check, BLANK_RETRY_MS * 2 ** Math.min(blanks++, 4));
      });
    };

    const check = () => {
      if (!current) return;
      const due = captureDue(sched, performance.now());
      if (!due.due) {
        if (Number.isFinite(due.retryIn)) {
          clearTimeout(timer);
          timer = setTimeout(check, due.retryIn);
        }
        return;
      }
      if (document.visibilityState !== "visible") return;
      // Owed: whoever made it may be gone before the browser is idle.
      if (sched.owed) return runCapture();
      idle(() => {
        if (!current || !captureDue(sched, performance.now()).due) return check();
        runCapture();
      });
    };

    const onModelReady = () => {
      if (!current) return;
      sched.dirty = true;
      sched.lastChangeAt = performance.now();
      seen = true;
      clearTimeout(timer);
      timer = setTimeout(check, SETTLE_MS);
      owe();
    };
    // The request that was making it has ended: what is there now is what the person gets.
    const onRuns = () => {
      const held = running();
      if (held === sched.held) return;
      sched.held = held;
      if (held) return;
      sched.dirty = true;
      sched.owed = true;
      sched.lastChangeAt = performance.now();
      check();
    };

    timer = setTimeout(check, SETTLE_MS);
    const last = () => {
      if (sched.dirty && !sched.held && getActiveViewport()) void shoot(false);
    };
    const onShow = () => {
      if (document.visibilityState === "visible") check();
      // A phone puts the page away and may never bring it back: this is the last chance.
      else if (isSimpleView()) last();
    };
    document.addEventListener("visibilitychange", onShow);
    const unsubModelReady = onViewportModelReady(onModelReady);
    const unsubRuns = subscribeRuns(onRuns);

    return () => {
      // Best-effort capture before leaving the document/tab if edits haven't been pictured yet.
      if (document.visibilityState === "visible") last();
      current = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShow);
      unsubModelReady();
      unsubRuns();
    };
  }, [key, version, tabId, uploadDocId, uploadBranch, uploadCanEdit]);
}
