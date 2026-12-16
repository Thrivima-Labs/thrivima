/**
 * The assistant in an OpenSCAD tab: it reads and edits the program through
 * a few validated tools, every edit is rendered by the same interpreter the
 * tab uses, and the request ends as one `set_scad_source` (one undo step) or
 * leaves the code as it was.
 *
 * An edit that makes the program fail (a syntax or evaluation error the code
 * did not have before) is not kept, as a Component change that does not
 * rebuild is not kept: the model gets the errors and tries again.
 */
import { asFunctionTool, runTool, type JsonSchema, type ToolDef, type ToolResult } from "@graphicad/ai-core";
import type { Diagnostic, Part } from "@graphicad/geometry";
import { orderedTabs, type Document } from "../../../doc/types";
import type { EvaluateResult } from "../../../kernel/protocol";
import { readAttachmentTools, type ChatAttachment } from "../attachments";
import type { ChangeSummary } from "../changes";
import type { AgentWorkspace, WorkspaceFactory } from "../loop";
import { openTabTool } from "../openTabTool";
import { scadFingerprint } from "./fingerprint";
import { scadSystemPrompt } from "./prompt";

export interface ScadAgentHost {
  tabId: string;
  tabName(): string;
  /** The program as the user sees it now (the editor's text, saved or about to be). */
  source(): string;
  readOnlyReason(): string | null;
  /** Render a program with the tab's interpreter and the Customizer values in effect; never shown or saved. */
  evaluate(source: string): Promise<EvaluateResult>;
  /** Save `source` as one step named `label`; false when the document refused it. */
  commit(source: string, label: string): boolean;
  /** Draw this render (the assistant's work in progress) instead of the tab's; null puts the tab's back. */
  showPreview(preview: { source: string; result: EvaluateResult } | null): void;
  /** Names for the objects a render made (the Objects list's), in order. */
  nameParts?(parts: readonly Part[], source: string): string[];
  /** The Objects list's selection, by name. */
  selection?(): string[];
  /** The Customizer values the user changed in the panel (not in the code). */
  overrides?(): Record<string, unknown>;
  /** Files uploaded to the tab, for import(), surface(), include and use. */
  files?(): string[];
  /** The view as an image (PNG, base64), after framing the model. */
  viewImage?(): Promise<{ media_type: string; data: string } | null>;
  /** The document holding this tab, for cross-tab navigation (`open_tab`). */
  doc?(): Document;
}

/** Lines of code the context carries whole; longer programs are outlined and read with read_code. */
const INLINE_LINES = 300;
const INLINE_CHARS = 14_000;
/** Lines one read_code returns at most. */
const READ_LINES = 400;

const TITLES: Record<string, string> = {
  read_code: "Read the code",
  write_code: "Write the code",
  edit_code: "Edit the code",
  insert_code: "Insert code",
  render: "Render",
  view_model: "Look at the model",
  open_tab: "Open tab",
};

const SCAD_VOICE_RULES = `## Voice
You are talking with the user out loud while they look at their OpenSCAD program and 3D preview.
- Answer in one or two short spoken sentences. Never read out raw code, line numbers or JSON; describe the model changes, sizes and any render errors plainly.
- Numbers you heard may be misheard: when a dimension sounds unusual, confirm it before applying.
- Use read_code, edit_code, insert_code, write_code, render, view_model and open_tab, then say what you did in one sentence. Only say it is done when the tool returned ok.`;

const SCAD_VOICE_OFF = /^(list_attachments|read_attachment)$/;
export const scadVoiceTool = (name: string) => !SCAD_VOICE_OFF.test(name);

const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const numbered = (lines: readonly string[], from: number) => lines.map((l, i) => `${String(from + i).padStart(4)}| ${l}`).join("\n");

/** The changed block between two programs: line range in `after` and how many lines went and came. */
export function lineChange(before: string, after: string): { from: number; to: number; added: number; removed: number } | null {
  if (before === after) return null;
  const a = before.split("\n"), b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const removed = a.length - head - tail, added = b.length - head - tail;
  return { from: head + 1, to: Math.max(head + 1, head + added), added, removed };
}


/** The change card and history title for one request's edit. */
export function scadChangeSummary(before: string, after: string): ChangeSummary | null {
  const c = lineChange(before, after);
  if (!c) return null;
  const fresh = !before.trim();
  const lines = after.split("\n").length;
  const title = fresh ? `Assistant: wrote the OpenSCAD code (${lines} lines)` : `Assistant: edited the OpenSCAD code (+${c.added} −${c.removed} lines)`;
  const name = c.added === 0 ? `Line ${c.from}` : c.from === c.to ? `Line ${c.from}` : `Lines ${c.from}–${c.to}`;
  return {
    title,
    items: [{ verb: fresh ? "added" : "changed", name, detail: fresh ? `${lines} lines` : `+${c.added} −${c.removed}` }],
    featureIds: [],
    fingerprint: scadFingerprint(after),
    line: c.from,
  };
}

const errorsOf = (r: EvaluateResult): Diagnostic[] => r.diagnostics.filter((d) => d.severity === "error");
const diag = (d: Diagnostic) => `line ${d.line}${d.col ? `:${d.col}` : ""}: ${d.message}`;

/** A render as the model reads it: did it work, what it made, how big. */
export function renderReport(r: EvaluateResult, source: string, names?: string[]): Record<string, unknown> {
  const errors = errorsOf(r);
  const warnings = [...r.diagnostics.filter((d) => d.severity === "warning").map(diag), ...r.warnings];
  const objects = r.parts.map((p, i) => {
    const size = p.bbox.max.map((v, k) => round(v - p.bbox.min[k], 2));
    return {
      name: names?.[i] ?? `Object ${i + 1}`,
      ...(p.is2d ? { "2d": true } : { volume_mm3: round(p.volume, 1) }),
      size_mm: size,
      min: p.bbox.min.map((v) => round(v, 2)),
      max: p.bbox.max.map((v) => round(v, 2)),
      ...(p.color ? { color: p.color.map((c) => round(c, 2)) } : {}),
    };
  });
  let box: { min: number[]; max: number[] } | null = null;
  for (const p of r.parts) {
    box = box
      ? { min: box.min.map((v, k) => Math.min(v, p.bbox.min[k])), max: box.max.map((v, k) => Math.max(v, p.bbox.max[k])) }
      : { min: [...p.bbox.min], max: [...p.bbox.max] };
  }
  const out: Record<string, unknown> = {
    rendered: r.ok && !errors.length,
    lines: source.split("\n").length,
    ...(errors.length ? { errors: errors.slice(0, 12).map(diag) } : {}),
    ...(!r.ok && !errors.length ? { errors: ["The program did not render (no message)."] } : {}),
    ...(warnings.length ? { warnings: warnings.slice(0, 12) } : {}),
    ...(r.echoes.length ? { echo: r.echoes.slice(0, 30) } : {}),
    objects: objects.slice(0, 40),
    ...(objects.length > 40 ? { more_objects: objects.length - 40 } : {}),
  };
  if (box) {
    out.overall = { size_mm: box.max.map((v, k) => round(v - box!.min[k], 2)), min: box.min.map((v) => round(v, 2)), max: box.max.map((v) => round(v, 2)) };
    const vol = r.parts.filter((p) => !p.is2d).reduce((s, p) => s + p.volume, 0);
    if (vol) out.volume_mm3 = round(vol, 1);
  } else if (r.ok && !errors.length) {
    out.note = "The program rendered but made no geometry.";
  }
  if (r.params.length) {
    out.customizer = r.params.slice(0, 40).map((p) => {
      const range = "min" in p && p.min != null ? { min: p.min, max: p.max, ...(p.step != null ? { step: p.step } : {}) } : {};
      return { name: p.name, default: p.default, widget: p.widget, ...range, ...(p.group ? { group: p.group } : {}), ...(p.description ? { description: p.description } : {}) };
    });
  }
  out.ms = Math.round(r.timings.interpret + r.timings.geometry);
  return out;
}

/**
 * The outline of a long program: every module and function with its line,
 * and the first top-level variables (a long table of values must not crowd
 * out the modules).
 */
export function outline(source: string): string[] {
  const defs: [number, string][] = [];
  const vars: [number, string][] = [];
  source.split("\n").forEach((l, i) => {
    const d = /^\s*(module|function)\s+([A-Za-z_$][\w$]*)/.exec(l);
    if (d) defs.push([i + 1, `${i + 1}: ${d[1]} ${d[2]}`]);
    else {
      const v = /^([A-Za-z_$][\w$]*)\s*=/.exec(l);
      if (v) vars.push([i + 1, `${i + 1}: ${v[1]} =`]);
    }
  });
  const kept = [...defs.slice(0, 150), ...vars.slice(0, 60)].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
  const dropped = Math.max(0, defs.length - 150) + Math.max(0, vars.length - 60);
  return dropped ? [...kept, `… and ${dropped} more definitions`] : kept;
}

/** Lines that look like `text` (same start, up to its first number): where to point a model that copied inexactly. */
function similarLines(src: string, text: string): number[] {
  const first = text.split("\n").find((l) => l.trim())?.trim();
  if (!first) return [];
  const digit = first.search(/\d/);
  const keys = [first.slice(0, digit >= 3 ? Math.min(digit, 24) : 24), first.slice(0, 8)];
  for (const key of keys) {
    const hits = src.split("\n").flatMap((l, i) => (l.includes(key) ? [i + 1] : []));
    if (hits.length) return hits.slice(0, 3);
  }
  return [];
}

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });

export class ScadWorkspace implements AgentWorkspace {
  /** The code when the request started (or after edits by others were taken in). */
  private base: string;
  private working: string;
  /** The last render of `working`. */
  private last: EvaluateResult | null = null;
  private closed = false;
  readonly system: string;
  readonly voice = { rules: SCAD_VOICE_RULES, tool: scadVoiceTool };
  readonly toolset: AgentWorkspace["toolset"];

  constructor(private readonly host: ScadAgentHost, private readonly opts: { allowDestructive: () => boolean; signal?: AbortSignal; attachments?: readonly ChatAttachment[] }) {
    this.base = this.working = host.source();
    this.system = scadSystemPrompt({ readOnly: !!host.readOnlyReason(), vision: !!host.viewImage });
    const tools = this.tools();
    const byName = new Map(tools.map((t) => [t.name, t] as const));
    const runHost = { readOnlyReason: () => host.readOnlyReason(), allowDestructive: () => opts.allowDestructive() };
    this.toolset = {
      functions: tools.map(asFunctionTool),
      isMutating: (name) => !!byName.get(name)?.mutates,
      run: async (name, args) => {
        const tool = byName.get(name);
        if (!tool) return { ok: false, error: `There is no tool ${JSON.stringify(name)} here. Tools: ${tools.map((t) => t.name).join(", ")}.` };
        return runTool(runHost, tool, args);
      },
    };
  }

  stepTitle = (tool: string): string => TITLES[tool] ?? tool.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

  context(prompt: string): string {
    const src = this.working;
    const lines = src.split("\n");
    const ctx: Record<string, unknown> = { tab: this.host.tabName(), lines: src.trim() ? lines.length : 0 };
    if (!src.trim()) ctx.code = "(empty)";
    else if (lines.length <= INLINE_LINES && src.length <= INLINE_CHARS) ctx.code = numbered(lines, 1);
    else {
      ctx.outline = outline(src);
      ctx.note = `The program is long: read the lines you need with read_code (up to ${READ_LINES} at a time).`;
    }
    const sel = this.host.selection?.() ?? [];
    if (sel.length) ctx.selected_objects = sel;
    const ov = this.host.overrides?.() ?? {};
    if (Object.keys(ov).length) ctx.customizer_overrides = ov;
    const files = this.host.files?.() ?? [];
    if (files.length) ctx.uploaded_files = files;
    const ro = this.host.readOnlyReason();
    if (ro) ctx.read_only = ro;
    if (this.host.doc) ctx.document_tabs = orderedTabs(this.host.doc()).map((t) => ({ id: t.id, name: t.name, type: t.kind.type }));
    return `${prompt}\n\n<model_context>\n${JSON.stringify(ctx)}\n</model_context>`;
  }

  async syncExternal(): Promise<{ note?: string; conflict?: string }> {
    const now = this.host.source();
    if (now === this.base) return {};
    // The user typed in the editor while the request ran.
    if (this.working !== this.base) return { conflict: "The code was edited while the assistant worked, so its changes were not kept. Ask again to work on the new code." };
    this.base = this.working = now;
    this.last = null;
    return { note: "The user edited the code since your last call: read it again (read_code) before editing; line numbers and text may have changed." };
  }

  commit(): ChangeSummary | null | false {
    if (this.closed) return null;
    this.closed = true;
    const summary = scadChangeSummary(this.base, this.working);
    if (!summary) {
      this.host.showPreview(null);
      return null;
    }
    // The preview stays until the tab has rendered the saved code itself (no flash of the old model).
    if (!this.host.commit(this.working, summary.title)) {
      this.host.showPreview(null);
      return false;
    }
    return summary;
  }

  rollback(): void {
    if (this.closed) return;
    this.closed = true;
    this.host.showPreview(null);
  }

  private async render(source: string): Promise<EvaluateResult> {
    if (this.opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const r = await this.host.evaluate(source);
    if (this.opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return r;
  }

  private report(r: EvaluateResult, source: string): Record<string, unknown> {
    return renderReport(r, source, this.host.nameParts?.(r.parts, source));
  }

  /** Render `next`; keep it unless it brings errors the current code did not have. */
  private async propose(next: string, what: string): Promise<ToolResult> {
    if (next === this.working) return { ok: true, summary: `${what}: the code was already like this; nothing changed.`, ...this.report(this.last ?? (this.last = await this.render(next)), next) };
    const before = this.last ?? (this.last = await this.render(this.working));
    const r = await this.render(next);
    const errs = errorsOf(r);
    const broken = !r.ok || errs.length > 0;
    const wasBroken = !before.ok || errorsOf(before).length > 0;
    if (broken && !(wasBroken && errs.length < errorsOf(before).length)) {
      return {
        ok: false,
        error: `${what} was not kept: the program no longer renders. ${errs.length ? errs.slice(0, 6).map(diag).join("; ") : "The interpreter gave no message."} Fix the code and call again; the code is unchanged.`,
      };
    }
    this.working = next;
    this.last = r;
    this.host.showPreview({ source: next, result: r });
    const c = lineChange(this.base, next);
    return { ok: true, summary: `${what}.`, ...(c ? { changed_lines: c.from === c.to ? `${c.from}` : `${c.from}-${c.to}` } : {}), ...this.report(r, next) };
  }

  private tools(): ToolDef[] {
    const tools: ToolDef[] = [
      {
        name: "read_code",
        description: `The program with line numbers ("  12| cube(10);"), or a range of its lines (up to ${READ_LINES}). The context already holds a short program whole.`,
        parameters: obj({
          from_line: { type: "integer", minimum: 1, description: "First line, default 1" },
          to_line: { type: "integer", minimum: 1, description: "Last line, default the end" },
        }),
        run: async (a) => {
          const lines = this.working.split("\n");
          const from = Math.min(Number(a.from_line ?? 1), lines.length);
          const to = Math.min(Number(a.to_line ?? lines.length), lines.length, from + READ_LINES - 1);
          if (to < from) return { ok: false, error: `to_line (${a.to_line}) is before from_line (${from}).` };
          return { ok: true, lines: lines.length, from_line: from, to_line: to, code: numbered(lines.slice(from - 1, to), from), ...(to < lines.length ? { more: `Lines ${to + 1}-${lines.length} follow.` } : {}) };
        },
      },
      {
        name: "edit_code",
        description: "Replace one exact piece of the program (old_text, copied exactly from the code without the line-number prefix, whitespace included) with new_text. old_text must occur once, unless replace_all is true. Prefer this to write_code for changes to an existing program. The result is rendered; an edit that makes the program fail is not kept.",
        mutates: true,
        parameters: obj({
          old_text: { type: "string", minLength: 1, description: "Text to replace, exactly as in the code" },
          new_text: { type: "string", description: "Its replacement (empty deletes it)" },
          replace_all: { type: "boolean", description: "Replace every occurrence" },
        }, ["old_text", "new_text"]),
        run: async (a) => {
          const old = String(a.old_text), neu = String(a.new_text);
          const src = this.working;
          const at: number[] = [];
          for (let i = src.indexOf(old); i >= 0; i = src.indexOf(old, i + Math.max(1, old.length))) at.push(i);
          const lineAt = (i: number) => src.slice(0, i).split("\n").length;
          if (!at.length) {
            const near = similarLines(src, old);
            return { ok: false, error: `old_text was not found in the code.${near.length ? ` Similar text is on line ${near.join(", ")}: read those lines and copy them exactly.` : " Read the code (read_code) and copy the text exactly, without line numbers."}` };
          }
          if (at.length > 1 && !a.replace_all) return { ok: false, error: `old_text occurs ${at.length} times (lines ${at.slice(0, 8).map(lineAt).join(", ")}). Include more of the surrounding code so it occurs once, or set replace_all.` };
          const next = a.replace_all ? src.split(old).join(neu) : src.slice(0, at[0]) + neu + src.slice(at[0] + old.length);
          return this.propose(next, at.length > 1 ? `Replaced ${at.length} occurrences` : `Edited line ${lineAt(at[0])}`);
        },
      },
      {
        name: "insert_code",
        description: "Insert lines into the program: after line after_line (0 puts them at the top), or at the end when after_line is left out. The result is rendered; code that makes the program fail is not kept.",
        mutates: true,
        parameters: obj({
          code: { type: "string", minLength: 1, description: "The lines to insert" },
          after_line: { type: "integer", minimum: 0, description: "Insert after this line; omit for the end" },
        }, ["code"]),
        run: async (a) => {
          const lines = this.working.split("\n");
          const code = String(a.code).replace(/\n$/, "").split("\n");
          if (a.after_line == null) {
            const trimmed = this.working.replace(/\n+$/, "");
            return this.propose(`${trimmed}${trimmed ? "\n\n" : ""}${code.join("\n")}\n`, "Added code at the end");
          }
          const at = Math.min(Number(a.after_line), lines.length);
          return this.propose([...lines.slice(0, at), ...code, ...lines.slice(at)].join("\n"), `Inserted ${code.length} line${code.length === 1 ? "" : "s"} after line ${at}`);
        },
      },
      {
        name: "write_code",
        description: "Replace the whole program. Use it for a new model or a rewrite; use edit_code for changes to an existing program. The result is rendered; a program that fails is not kept.",
        mutates: true,
        parameters: obj({ code: { type: "string", description: "The whole OpenSCAD program" } }, ["code"]),
        run: async (a) => this.propose(String(a.code).replace(/\s*$/, "\n"), this.working.trim() ? "Rewrote the program" : "Wrote the program"),
      },
      {
        name: "render",
        description: "Render the current program (with your edits so far): whether it worked, errors and warnings by line, echo() output, each object's size, position and volume, the overall size, and the Customizer parameters. Edits already return this; call it to check the model before changing it.",
        parameters: obj({}),
        run: async () => {
          const r = this.last ?? (this.last = await this.render(this.working));
          return { ok: true, ...this.report(r, this.working) };
        },
      },
    ];
    if (this.host.viewImage) {
      tools.push({
        name: "view_model",
        description: "See the model as the user sees it in the view (with your edits so far), framed to fit: an image. Use it to check the shape when sizes alone do not tell (orientation, how parts meet).",
        parameters: obj({}),
        run: async () => {
          const img = await this.host.viewImage!();
          if (!img) return { ok: false, error: "The view could not be captured." };
          return { ok: true, summary: "The view, framed to fit.", image: img };
        },
      });
    }
    if (this.host.doc) {
      tools.push(openTabTool({ doc: () => this.host.doc!(), currentTabId: this.host.tabId }));
    }
    tools.push(...readAttachmentTools(this.opts.attachments ?? []));
    return tools;
  }
}

export const scadWorkspace = (host: ScadAgentHost): WorkspaceFactory => (o) => new ScadWorkspace(host, o);
