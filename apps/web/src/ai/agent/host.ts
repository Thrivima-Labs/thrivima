/**
 * What the assistant needs from the Component beyond the original
 * StudioApi (ai/tools.ts). Every member is optional, so an older host still
 * works: without `regenPreview` changes are not verified by the kernel,
 * without `showPreview` the work in progress is not drawn, and so on.
 */
import type { DocSession } from "../../doc/session";
import type { Document, Op } from "../../doc/types";
import { local } from "../../kernel/local";
import { OFFLINE_MESSAGE, type RegenProvider, type RegenResult } from "../../partstudio/regen";
import type { StudioApi } from "../tools";

export interface AgentHost extends StudioApi {
  /** The whole document as the session holds it. */
  doc?(): Document;
  /** Rebuild the tab with `ops` applied on top; never saved or broadcast. */
  regenPreview?(ops: Op[], signal?: AbortSignal): Promise<RegenResult>;
  /** Rebuild another Component of the document with `ops` on top (the document tools: assemblies, BOMs). */
  regenTab?(tab: string, configuration: string | null, ops: Op[], signal?: AbortSignal): Promise<RegenResult>;
  /** Whether `regenPreview` can check the next change (an assembly's can only once a Component is in focus); default true. */
  canVerify?(): boolean;
  /** Why solids cannot be built here (local mode), or null when a kernel is behind the Component. */
  kernelReason?(): string | null;
  /** Why the document cannot be edited, when it cannot ("This document is view only."). */
  readOnlyReason?(): string | null;
  /** Draw this rebuild (the assistant's work in progress) instead of the document's; null puts the document back. */
  showPreview?(result: RegenResult | null): void;
  /** The request committed: keep its preview until the studio's own rebuild replaces it. */
  settlePreview?(): void;
  /** Undo the newest change in the document's history. */
  undo?(): void;
  /**
   * Select these features in the tree and bring them into view. `openTree`: also open the tree where it is a closed
   * sheet (a phone), for Show in tree; an @-mention picked while writing only selects, so the chat stays in front.
   */
  revealFeatures?(ids: string[], opts?: { openTree?: boolean }): void;
  /** Select these refs (edges, faces, corners) in the view: voice shows what a drawn mark was read as. */
  selectRefs?(refs: readonly string[]): void;
  /** Identifies the document and tab, so each keeps its own conversation. */
  conversationKey?(): string;
  /** Active branch on a server document, or null in local mode (scopes live runs and previews). */
  branch?(): string | null;
  /** R7-B: the server's flat-pattern file of a sheet-metal part, with `ops` on top. */
  exportFlat?(format: "dxf" | "svg", part: string | undefined, ops: Op[], tab?: string): Promise<string>;
  /** The configuration the Component shows (null: Default), and showing another (R7-C design tables). */
  configuration?(): string | null;
  setConfiguration?(configuration: string | null): void;
  /** R7-F: analysis and PMI from the server's kernel (absent in local mode). */
  analyze?(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  pmiRequest?(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Structural analysis from the server (ai-core fea.ts). */
  feaRequest?(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** R7-I: manufacturability checks from the server's kernel (absent in local mode). */
  dfm?(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The server document generative-design studies run on (absent in local mode). */
  genServer?(): { docId: string; branch: string } | null;
  /** Hidden-line geometry of a drawing sheet from the server's kernel (absent in local mode). */
  drawingViews?(drawing: unknown, sheet: string | null, sources: unknown[]): Promise<Record<string, unknown>>;
}

export const asAgentHost = (api: StudioApi): AgentHost => api as AgentHost;

// ------------------------------------------------------------------ wiring helpers for the Component

export interface AgentWiring {
  session: Pick<DocSession, "doc" | "undo">;
  regen: RegenProvider;
  tabId: string;
  configuration: string | null;
  setConfiguration(configuration: string | null): void;
  readOnly: boolean;
  /** Draws the assistant's preview (null: the document's own rebuild). */
  setPreview(result: RegenResult | null): void;
  settlePreview(): void;
  setSelection(refs: Set<string>): void;
  /** Opens the feature list where it is closed by default (a phone's tree sheet), so Show in tree shows something. */
  revealTree?(): void;
}

/** The AgentHost members a Component adds to its assistant bag, from what it already has. */
export function agentExtras(w: AgentWiring): Required<Pick<AgentHost, "doc" | "regenPreview" | "regenTab" | "kernelReason" | "readOnlyReason" | "showPreview" | "settlePreview" | "undo" | "revealFeatures" | "selectRefs" | "conversationKey" | "branch" | "configuration" | "setConfiguration">> & Pick<AgentHost, "exportFlat" | "analyze" | "pmiRequest" | "feaRequest" | "dfm" | "drawingViews" | "genServer"> {
  return {
    genServer: w.regen.server ? () => w.regen.server ?? null : undefined,
    // R7-I
    dfm: w.regen.dfm ? (req) => w.regen.dfm!(req) : undefined,
    drawingViews: w.regen.drawingViews ? (drawing, sheet, sources) => w.regen.drawingViews!(drawing, sheet, sources) : undefined,
    // R7-F
    analyze: w.regen.analyze ? (req) => w.regen.analyze!(req) : undefined,
    pmiRequest: w.regen.pmi ? (req) => w.regen.pmi!(req) : undefined,
    feaRequest: w.regen.fea ? (req) => w.regen.fea!(req) : undefined,
    doc: () => w.session.doc(),
    regenPreview: (ops, signal) => previewRegen(w.regen, w.session.doc(), w.tabId, w.configuration, ops, signal),
    regenTab: (tab, configuration, ops, signal) => previewRegen(w.regen, w.session.doc(), tab, configuration, ops, signal),
    kernelReason: () => (w.regen.noKernel ? OFFLINE_MESSAGE : null),
    readOnlyReason: () => (w.readOnly ? "This document is view only." : null),
    showPreview: w.setPreview,
    settlePreview: w.settlePreview,
    undo: () => w.session.undo(),
    revealFeatures: (ids, opts) => {
      w.setSelection(new Set(ids.map((id) => `feature:${id}`)));
      if (opts?.openTree) w.revealTree?.();
      // After React has drawn the selection: bring the first selected row into view.
      requestAnimationFrame(() => document.querySelector(".ps-feat.is-selected")?.scrollIntoView({ block: "nearest" }));
    },
    selectRefs: (refs) => w.setSelection(new Set(refs)),
    conversationKey: () => `${w.session.doc().id}:${w.tabId}`,
    branch: () => w.regen.server?.branch ?? null,
    // R7-B: the server writes the flat pattern; local mode has no writer.
    ...(w.regen.flatFile ? { exportFlat: (format: "dxf" | "svg", part: string | undefined, ops: Op[], tab?: string) => w.regen.flatFile!(tab ?? w.tabId, format, part, ops) } : {}),
    configuration: () => w.configuration,
    setConfiguration: w.setConfiguration,
  };
}

/** Forwarders for a stable AgentHost whose implementation lives in a ref that changes every render. */
export function forwardAgent(bag: { current: AgentHost | null }): Pick<AgentHost, "doc" | "regenPreview" | "regenTab" | "kernelReason" | "readOnlyReason" | "showPreview" | "settlePreview" | "undo" | "revealFeatures" | "selectRefs" | "conversationKey" | "branch" | "configuration" | "setConfiguration" | "exportFlat" | "analyze" | "pmiRequest" | "feaRequest" | "dfm" | "drawingViews" | "genServer"> {
  return {
    genServer: () => bag.current!.genServer?.() ?? null,
    drawingViews: (drawing, sheet, sources) => (bag.current!.drawingViews ? bag.current!.drawingViews(drawing, sheet, sources) : Promise.reject(new Error("Drawings need a Thrivima server."))),
    // R7-I
    dfm: (req) => (bag.current!.dfm ? bag.current!.dfm(req) : Promise.reject(new Error("The manufacturability check needs a Thrivima server."))),
    // R7-F: present whenever the Component has a server; the tools say so when it has none.
    analyze: (req) => (bag.current!.analyze ? bag.current!.analyze(req) : Promise.reject(new Error("Analysis needs a Thrivima server."))),
    pmiRequest: (req) => (bag.current!.pmiRequest ? bag.current!.pmiRequest(req) : Promise.reject(new Error("PMI needs a Thrivima server."))),
    feaRequest: (req) => (bag.current!.feaRequest ? bag.current!.feaRequest(req) : Promise.reject(new Error("Structural analysis needs a Thrivima server."))),
    doc: () => bag.current!.doc!(),
    regenPreview: (ops, signal) => bag.current!.regenPreview!(ops, signal),
    regenTab: (tab, configuration, ops, signal) => bag.current!.regenTab!(tab, configuration, ops, signal),
    kernelReason: () => bag.current!.kernelReason?.() ?? null,
    readOnlyReason: () => bag.current!.readOnlyReason?.() ?? null,
    showPreview: (r) => bag.current!.showPreview?.(r),
    settlePreview: () => bag.current!.settlePreview?.(),
    undo: () => bag.current!.undo?.(),
    revealFeatures: (ids, opts) => bag.current!.revealFeatures?.(ids, opts),
    selectRefs: (refs) => bag.current!.selectRefs?.(refs),
    conversationKey: () => bag.current!.conversationKey?.() ?? "",
    branch: () => bag.current!.branch?.() ?? null,
    exportFlat: (format, part, ops, tab) => (bag.current!.exportFlat ? bag.current!.exportFlat(format, part, ops, tab) : Promise.reject(new Error("Flat-pattern files are written by a Thrivima server."))),
    configuration: () => bag.current!.configuration?.() ?? null,
    setConfiguration: (c) => bag.current!.setConfiguration?.(c),
  };
}

/**
 * Rebuild with `ops` on top of the document. A provider that previews
 * (the server) applies them to its own copy; any other gets a draft copy.
 */
export function previewRegen(regen: RegenProvider, doc: Document, tab: string, configuration: string | null, ops: Op[], signal?: AbortSignal): Promise<RegenResult> {
  if (regen.previews) return regen.regen(doc, tab, null, configuration, { preview: ops, signal });
  let draft = doc;
  for (const op of ops) draft = local.docApply<Document, Op>(draft, op).doc;
  return regen.regen(draft, tab, null, configuration, { signal });
}
