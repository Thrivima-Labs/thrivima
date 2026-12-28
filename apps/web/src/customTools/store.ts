/**
 * Client-side Custom Tools store for GraphiCAD Web.
 *
 * Persists personal user custom tools and pin preferences in `localStorage`
 * (`graphicad.customTools.v1`) and merges them cleanly with:
 *   1. Built-in `STARTER_CUSTOM_TOOLS`
 *   2. Document-saved `collections["custom_tools"]`
 *   3. Personal local custom tools
 *
 * Exposes `useCustomTools(doc?)` and `getPinnedCustomTools(doc?)` so both the
 * Custom Tools Panel and the Studio Toolbar stay reactively synchronized.
 */
import type { Document } from "@graphicad/ai-core";
import {
  STARTER_CUSTOM_TOOLS,
  documentCustomTools,
  type CustomToolDef,
} from "@graphicad/ai-core/src/customTools";
import { useCallback, useEffect, useMemo, useState } from "react";

export const LOCAL_CUSTOM_TOOLS_KEY = "graphicad.customTools.v1";

export type CustomToolSource = "builtin" | "document" | "local";

export interface CustomToolEntry extends CustomToolDef {
  source: CustomToolSource;
  pinned: boolean;
}

interface PersistedPayload {
  version: 1;
  tools: CustomToolDef[];
  /** Explicit per-id pin overrides (allows pinning/unpinning starter and document tools locally). */
  pinOverrides: Record<string, boolean>;
}

const EMPTY_PAYLOAD: PersistedPayload = {
  version: 1,
  tools: [],
  pinOverrides: {},
};

const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) fn();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readPayload(): PersistedPayload {
  if (typeof window === "undefined" || !window.localStorage) {
    return EMPTY_PAYLOAD;
  }
  try {
    const raw = window.localStorage.getItem(LOCAL_CUSTOM_TOOLS_KEY);
    if (!raw) return EMPTY_PAYLOAD;
    const parsed = JSON.parse(raw) as Partial<PersistedPayload> | CustomToolDef[];
    if (Array.isArray(parsed)) {
      return { version: 1, tools: parsed.filter(isValidStoredTool), pinOverrides: {} };
    }
    if (parsed && typeof parsed === "object") {
      return {
        version: 1,
        tools: Array.isArray(parsed.tools) ? parsed.tools.filter(isValidStoredTool) : [],
        pinOverrides:
          parsed.pinOverrides && typeof parsed.pinOverrides === "object"
            ? { ...parsed.pinOverrides }
            : {},
      };
    }
  } catch {
    // Ignore malformed localStorage entries or privacy-mode storage errors.
  }
  return EMPTY_PAYLOAD;
}

function writePayload(payload: PersistedPayload): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(LOCAL_CUSTOM_TOOLS_KEY, JSON.stringify(payload));
  } catch {
    // Storage quota or restricted mode: fail silently without breaking the UI.
  }
  notify();
}

function isValidStoredTool(value: unknown): value is CustomToolDef {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof (value as CustomToolDef).id === "string" &&
      typeof (value as CustomToolDef).name === "string" &&
      typeof (value as CustomToolDef).mode === "string" &&
      Array.isArray((value as CustomToolDef).inputs),
  );
}

/** Returns only the personal custom tools saved in localStorage. */
export function readLocalCustomTools(): CustomToolDef[] {
  return readPayload().tools;
}

/** Inserts or updates a personal custom tool in localStorage. */
export function saveLocalCustomTool(tool: CustomToolDef): CustomToolDef[] {
  const payload = readPayload();
  const next = payload.tools.filter((t) => t.id !== tool.id);
  next.push({ ...tool, created_by: tool.created_by ?? "user", version: tool.version ?? "1.0.0" });
  const pinOverrides = { ...payload.pinOverrides };
  if (tool.pinned !== undefined) {
    pinOverrides[tool.id] = Boolean(tool.pinned);
  }
  writePayload({ version: 1, tools: next, pinOverrides });
  return next;
}

/** Removes a personal custom tool from localStorage. */
export function deleteLocalCustomTool(toolId: string): CustomToolDef[] {
  const payload = readPayload();
  const next = payload.tools.filter((t) => t.id !== toolId);
  const pinOverrides = { ...payload.pinOverrides };
  delete pinOverrides[toolId];
  writePayload({ version: 1, tools: next, pinOverrides });
  return next;
}

/** Merges built-in starters, document tools, and local personal tools (local > document > starter). */
export function getAllCustomTools(doc?: Document | null): CustomToolEntry[] {
  const payload = readPayload();
  const byId = new Map<string, CustomToolEntry>();

  for (const def of STARTER_CUSTOM_TOOLS) {
    byId.set(def.id, { ...def, source: "builtin", pinned: Boolean(def.pinned) });
  }
  for (const def of documentCustomTools(doc)) {
    byId.set(def.id, { ...def, source: "document", pinned: Boolean(def.pinned) });
  }
  for (const def of payload.tools) {
    byId.set(def.id, { ...def, source: "local", pinned: Boolean(def.pinned) });
  }

  // Apply local pin preferences across all sources.
  for (const [id, pinned] of Object.entries(payload.pinOverrides)) {
    const entry = byId.get(id);
    if (entry) {
      byId.set(id, { ...entry, pinned: Boolean(pinned) });
    }
  }

  return Array.from(byId.values());
}

/** Returns all custom tools currently pinned for quick 1-click access in the Studio Toolbar. */
export function getPinnedCustomTools(doc?: Document | null): CustomToolEntry[] {
  return getAllCustomTools(doc).filter((t) => t.pinned);
}

/** Toggles whether a custom tool is pinned to the Studio Toolbar and returns its new pinned state. */
export function togglePinCustomTool(toolId: string, doc?: Document | null): boolean {
  const current = getAllCustomTools(doc).find((t) => t.id === toolId);
  const nextPinned = !(current?.pinned ?? false);
  const payload = readPayload();
  const nextTools = payload.tools.map((t) => (t.id === toolId ? { ...t, pinned: nextPinned } : t));
  writePayload({
    version: 1,
    tools: nextTools,
    pinOverrides: {
      ...payload.pinOverrides,
      [toolId]: nextPinned,
    },
  });
  return nextPinned;
}

export interface UseCustomToolsResult {
  tools: CustomToolEntry[];
  pinnedTools: CustomToolEntry[];
  saveTool: (tool: CustomToolDef) => void;
  deleteTool: (toolId: string) => void;
  togglePin: (toolId: string) => boolean;
}

/** Reactive React hook subscribing to localStorage + document custom tools. */
export function useCustomTools(doc?: Document | null): UseCustomToolsResult {
  const [rev, setRev] = useState(0);

  useEffect(() => {
    const bump = () => setRev((n) => n + 1);
    const unsubscribe = subscribe(bump);
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === null || ev.key === LOCAL_CUSTOM_TOOLS_KEY) bump();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("storage", onStorage);
    }
    return () => {
      unsubscribe();
      if (typeof window !== "undefined") {
        window.removeEventListener("storage", onStorage);
      }
    };
  }, []);

  const tools = useMemo(() => {
    void rev;
    return getAllCustomTools(doc);
  }, [doc, rev]);

  const pinnedTools = useMemo(() => tools.filter((t) => t.pinned), [tools]);

  const saveTool = useCallback((tool: CustomToolDef) => {
    saveLocalCustomTool(tool);
  }, []);

  const deleteTool = useCallback((toolId: string) => {
    deleteLocalCustomTool(toolId);
  }, []);

  const togglePin = useCallback((toolId: string) => togglePinCustomTool(toolId, doc), [doc]);

  return { tools, pinnedTools, saveTool, deleteTool, togglePin };
}
