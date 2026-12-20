/**
 * Cross-tab navigation tool shared by every studio assistant (typed and voice).
 *
 * Lets a user say or type "open the Simulation tab", "switch to Wrist_Roll_08c",
 * or "go to the BOM". If a voice session is active when the tab switches, Talk
 * automatically reconnects on the newly opened tab so the conversation continues
 * hands-free with that workspace's tools.
 */
import type { ToolDef } from "@graphicad/ai-core";
import { orderedTabs, type Document, type Tab } from "../../doc/types";
import { runCommand } from "../../ui/commands";
import { requestVoice, voiceIsOn, voiceStatus } from "../voice/launch";

const KIND_ALIASES: Record<string, string> = {
  sim: "sim",
  simulation: "sim",
  physics: "sim",
  mujoco: "sim",
  canvas: "canvas",
  sketchpad: "canvas",
  whiteboard: "canvas",
  board: "canvas",
  assembly: "assembly",
  asm: "assembly",
  drawing: "drawing",
  drawings: "drawing",
  sheet: "drawing",
  bom: "bom",
  "bill of materials": "bom",
  cam: "cam",
  manufacture: "cam",
  manufacturing: "cam",
  machining: "cam",
  scad: "scad",
  openscad: "scad",
  component: "part_studio",
  part: "part_studio",
  "part studio": "part_studio",
  part_studio: "part_studio",
};

export interface OpenTabToolOptions {
  doc: () => Document;
  currentTabId: string | (() => string);
  /** Preferred tab-switch callback; falls back to the shell's `tab.open.<id>` command. */
  openTab?: (tabId: string) => void;
  /** Optional post-commit queue; when omitted, executes via `onCommit` or shortly after the tool returns. */
  after?: (() => void)[];
  /** Optional transaction post-commit hook so the UI only switches tabs after staged edits commit. */
  onCommit?: (fn: () => void) => void;
  /** Optional hook called when a tab is resolved (including the current tab) before returning. */
  onSelect?: (tab: Tab) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
}

export function openTabTool({ doc, currentTabId, openTab, after, onCommit, onSelect }: OpenTabToolOptions): ToolDef {
  return {
    name: "open_tab",
    description:
      "Switch the app to another tab in this document (Component, Assembly, Simulation, Canvas, Drawing, BOM, Manufacture, or OpenSCAD) by id, name, or tab kind (e.g. 'Simulation', 'Canvas', 'Assembly', 'Wrist_Roll_08c').",
    parameters: {
      type: "object",
      properties: {
        tab: {
          type: "string",
          minLength: 1,
          description: "Tab id, tab name, substring of name, or tab kind ('Simulation', 'Canvas', 'Assembly', 'Drawing', 'BOM', 'Manufacture', 'OpenSCAD', 'Component')",
        },
      },
      required: ["tab"],
      additionalProperties: false,
    },
    async run(args) {
      const raw = String(args.tab ?? "").trim();
      const q = raw.toLowerCase();
      const curId = typeof currentTabId === "function" ? currentTabId() : currentTabId;
      const tabs = orderedTabs(doc());
      const kindAlias = KIND_ALIASES[q];
      const otherFirst = (list: typeof tabs) => list.find((t) => t.id !== curId) ?? list[0];
      const hit =
        tabs.find((t) => t.id === raw) ??
        otherFirst(tabs.filter((t) => t.name.toLowerCase() === q)) ??
        (kindAlias ? otherFirst(tabs.filter((t) => t.kind.type === kindAlias)) : undefined) ??
        otherFirst(tabs.filter((t) => t.name.toLowerCase().includes(q)));
      if (!hit) {
        return {
          ok: false,
          error: `No tab matches ${JSON.stringify(raw)}. Available tabs: ${tabs.map((t) => `${t.name} (${t.kind.type})`).join(", ")}.`,
        };
      }
      const extra = (await onSelect?.(hit)) ?? {};
      if (hit.id === curId) {
        return { ok: true, summary: `Already viewing ${hit.name}.`, tab: { id: hit.id, name: hit.name, type: hit.kind.type }, ...extra };
      }
      const go = () => {
        const resumeVoice = voiceIsOn(voiceStatus());
        if (openTab) openTab(hit.id);
        else void runCommand(`tab.open.${hit.id}`);
        if (resumeVoice) {
          // Wait for the old tab's VoiceBar to unmount cleanly, then resume Talk on the new tab.
          setTimeout(() => requestVoice(), 220);
        }
      };
      if (after) after.push(go);
      else if (onCommit) onCommit(go);
      else setTimeout(go, 120);
      return { ok: true, summary: `Opening ${hit.name}.`, tab: { id: hit.id, name: hit.name, type: hit.kind.type }, ...extra };
    },
  };
}
