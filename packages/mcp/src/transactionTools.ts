/**
 * The transactional agent API: undo/redo, `batch` (steps that roll back
 * together on a failed step or a failed expectation) and `try_variables`
 * (a what-if that is measured, then reverted), plus whole-document archives
 * (export to a ZIP, import as a new document).
 *
 * Rollback is the server's own undo (`POST …/branches/{b}/undo` with
 * `to_seq`, services/gc-server api/vc.rs): every edit is an op with a stored
 * exact inverse, and the server refuses (409) rather than half-reverting when
 * someone else edited the branch in the meantime. History is append-only, so
 * a rolled-back batch stays visible there as its steps and their undos.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { partStudio, statusMessage, summarizeBodies, withPartNames, type Document, type JsonSchema, type Op, type ToolDef, type ToolResult } from "@graphicad/ai-core";
import { toRegenView } from "./host";
import { kernel } from "./kernel";
import { localPath } from "./localFiles";
import { RestError, type Rest } from "./rest";

const DOC: Record<string, JsonSchema> = {
  document_id: { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" },
  branch: { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" },
};
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });

/** Most steps one batch may run. */
export const MAX_STEPS = 32;

/**
 * Tools a batch cannot hold: they change things outside the branch's op log
 * (documents, branches, versions, reviews, merges), so undo cannot take them
 * back, or they are transactions themselves.
 */
export const NOT_IN_BATCH = new Set([
  "batch", "undo", "redo", "try_variables", "export_document_archive", "import_document_archive",
  "create_document", "create_branch", "create_version", "merge_branch", "request_review", "review_verdict", "merge_review",
]);

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function branchOf(rest: Rest, id: string, branch: string | undefined): Promise<string> {
  if (branch) return branch;
  const info = await rest.document(id);
  return info.default_branch ?? "main";
}

async function headSeq(rest: Rest, id: string, branch: string): Promise<number> {
  return (await rest.head(id, branch)).seq;
}

// ------------------------------------------------------------------ expect

/** Operators an expectation may use; any other object is compared as a value. */
const OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "approx", "tol", "contains", "exists", "length", "matches"] as const;

/** `a.b[0].c`, `a.b.0.c`, `a.b[*].c` (array projection) or `$.a.b`; undefined when any step is missing. */
export function getPath(v: unknown, path: string): unknown {
  const parts = path.replace(/^\$\.?/, "").replace(/\[(\d+|\*)\]/g, ".$1").split(".").filter(Boolean);
  const walk = (cur: unknown, idx: number): unknown => {
    if (idx >= parts.length) return cur;
    if (cur == null || typeof cur !== "object") return undefined;
    const p = parts[idx];
    if (p === "*") {
      if (!Array.isArray(cur)) return undefined;
      return cur.map((item) => walk(item, idx + 1));
    }
    return walk((cur as Record<string, unknown>)[p], idx + 1);
  };
  return walk(v, 0);
}

/**
 * Resolve `$alias.path`, `$0.path`, `$alias.arr[*].field` and inline `${alias.path}`
 * templates against earlier step results in a batch.
 */
export function resolveBatchRefs(v: unknown, env: Record<string, unknown>, stepIdx: number): { value: unknown } | { error: string } {
  const lookupRef = (ref: string): { found: true; value: unknown } | { found: false; why: string } => {
    const dot = ref.search(/[.[]/);
    const head = dot < 0 ? ref : ref.slice(0, dot);
    const tail = dot < 0 ? "" : ref.slice(dot).replace(/^\./, "");
    if (!(head in env)) return { found: false, why: `step ${stepIdx}: unknown ref $${ref} (no prior step "${head}")` };
    const val = tail ? getPath(env[head], tail) : env[head];
    if (val === undefined) return { found: false, why: `step ${stepIdx}: ref $${ref} resolved to nothing` };
    return { found: true, value: val };
  };
  if (typeof v === "string") {
    // Exact full-value ref: "$sk.regions[0].ref", "$pts.points[*].ref", "$0.feature.id"
    if (/^\$[A-Za-z0-9_]+(?:(?:\.[A-Za-z0-9_]+|\[\d+\]|\[\*\])+)?$/.test(v)) {
      const r = lookupRef(v.slice(1));
      return r.found ? { value: r.value } : { error: r.why };
    }
    // Inline template interpolation: "face:${base.feature.id}.end"
    if (v.includes("${")) {
      let err: string | null = null;
      const out = v.replace(/\$\{([A-Za-z0-9_]+(?:(?:\.[A-Za-z0-9_]+|\[\d+\]|\[\*\])+)?)\}/g, (_, expr: string) => {
        const r = lookupRef(expr);
        if (!r.found) {
          err = r.why;
          return "";
        }
        return typeof r.value === "string" || typeof r.value === "number" || typeof r.value === "boolean" ? String(r.value) : JSON.stringify(r.value);
      });
      return err ? { error: err } : { value: out };
    }
    return { value: v };
  }
  if (Array.isArray(v)) {
    const out: unknown[] = [];
    for (const item of v) {
      const r = resolveBatchRefs(item, env, stepIdx);
      if ("error" in r) return r;
      out.push(r.value);
    }
    return { value: out };
  }
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      const r = resolveBatchRefs(val, env, stepIdx);
      if ("error" in r) return r;
      out[k] = r.value;
    }
    return { value: out };
  }
  return { value: v };
}

/** Tiny receipt for an intermediate step when return_mode is "summary". */
function summarizeStepResult(r: ToolResult): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const f = (r.feature ?? r.sketch) as { id?: string; name?: string; status?: string } | undefined;
  if (f?.id) out.id = f.id;
  if (f?.name) out.name = f.name;
  if (f?.status) out.status = f.status;
  if (Array.isArray(r.regions)) out.regions = (r.regions as { ref?: string }[]).map((x) => x.ref).filter(Boolean);
  if (Array.isArray(r.points)) out.points_count = r.points.length;
  if (r.solve && typeof r.solve === "object") out.solve = (r.solve as { status?: string }).status;
  if (typeof r.count === "number") out.count = r.count;
  if (r.folder && typeof r.folder === "object") out.folder = (r.folder as { name?: string }).name;
  if (r.variable && typeof r.variable === "object") out.variable = (r.variable as { name?: string; expr?: string }).name;
  return out;
}

/** The first `parts` array anywhere in a result (tools nest it differently). */
function partsOf(v: unknown): Record<string, unknown>[] | undefined {
  const queue: unknown[] = [v];
  while (queue.length) {
    const x = queue.shift();
    if (!x || typeof x !== "object") continue;
    if (Array.isArray(x)) {
      queue.push(...x);
      continue;
    }
    const parts = (x as Record<string, unknown>).parts;
    if (Array.isArray(parts) && parts.every((p) => p && typeof p === "object")) return parts as Record<string, unknown>[];
    queue.push(...Object.values(x));
  }
  return undefined;
}

/** A path's value, or the derived conveniences `part_count` and `body_volume_mm3` when the result has no such field. */
function lookup(result: unknown, path: string): unknown {
  const direct = getPath(result, path);
  if (direct !== undefined) return direct;
  const parts = partsOf(result);
  if (!parts) return undefined;
  if (path === "part_count") return parts.length;
  if (path === "body_volume_mm3") return Math.round(parts.reduce((s, p) => s + (typeof p.volume_mm3 === "number" ? p.volume_mm3 : 0), 0) * 1000) / 1000;
  return undefined;
}

function same(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  return JSON.stringify(a) === JSON.stringify(b);
}

const show = (v: unknown) => (v === undefined ? "nothing (no such field)" : JSON.stringify(v)?.slice(0, 200));

/** Why `got` does not satisfy `want`, or null when it does. */
function judgeOne(got: unknown, want: unknown): string | null {
  const isOps = want != null && typeof want === "object" && !Array.isArray(want) && Object.keys(want).length > 0 && Object.keys(want).every((k) => (OPS as readonly string[]).includes(k));
  if (!isOps) return same(got, want) ? null : `wanted ${show(want)}, got ${show(got)}`;
  const w = want as Record<string, unknown>;
  const num = (k: string) => {
    if (typeof got !== "number") return `${k} needs a number, got ${show(got)}`;
    return null;
  };
  if ("exists" in w && (got !== undefined) !== w.exists) return w.exists ? "is missing" : `should be absent, got ${show(got)}`;
  if ("eq" in w && !same(got, w.eq)) return `wanted ${show(w.eq)}, got ${show(got)}`;
  if ("ne" in w && same(got, w.ne)) return `should not be ${show(w.ne)}`;
  for (const [k, ok] of [["gt", (a: number, b: number) => a > b], ["gte", (a: number, b: number) => a >= b], ["lt", (a: number, b: number) => a < b], ["lte", (a: number, b: number) => a <= b]] as const) {
    if (!(k in w)) continue;
    const bad = num(k);
    if (bad) return bad;
    if (!ok(got as number, Number(w[k]))) return `wanted ${k} ${w[k]}, got ${show(got)}`;
  }
  if ("approx" in w) {
    const bad = num("approx");
    if (bad) return bad;
    const tol = typeof w.tol === "number" ? w.tol : 1e-6 * Math.max(1, Math.abs(Number(w.approx)));
    if (Math.abs((got as number) - Number(w.approx)) > tol) return `wanted ${w.approx} ± ${tol}, got ${show(got)}`;
  }
  if ("contains" in w) {
    const hit = typeof got === "string" ? got.includes(String(w.contains)) : Array.isArray(got) ? got.some((x) => same(x, w.contains)) : false;
    if (!hit) return `should contain ${show(w.contains)}, got ${show(got)}`;
  }
  if ("matches" in w) {
    let re: RegExp;
    try {
      re = new RegExp(String(w.matches));
    } catch (e) {
      return `invalid regex /${w.matches}/: ${errText(e)}`;
    }
    if (!(typeof got === "string" && re.test(got))) return `should match /${w.matches}/, got ${show(got)}`;
  }
  if ("length" in w) {
    const n = Array.isArray(got) || typeof got === "string" ? got.length : got && typeof got === "object" ? Object.keys(got).length : undefined;
    if (n === undefined) return `has no length (got ${show(got)})`;
    const inner = judgeOne(n, w.length);
    if (inner) return `length: ${inner}`;
  }
  return null;
}

/** Every failed expectation of `expect` against a step's result. */
export function checkExpect(result: unknown, expect: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [path, want] of Object.entries(expect)) {
    const why = judgeOne(lookup(result, path), want);
    if (why) out.push(`${path}: ${why}`);
  }
  return out;
}

/** A step's result for the batch reply: long strings (pictures, meshes) cut short. */
function compact(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return v.length > 2000 ? `(${v.length} characters omitted)` : v;
  if (!v || typeof v !== "object" || depth > 12) return v;
  if (Array.isArray(v)) return v.map((x) => compact(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, compact(x, depth + 1)]));
}

// ------------------------------------------------------------------ tools

type Call = (name: string, args: unknown) => Promise<ToolResult>;

const EXPECT_SCHEMA: JsonSchema = {
  type: "object",
  description:
    'Checked against this step\'s result: {path: value} or {path: {eq|ne|gt|gte|lt|lte|approx (+tol)|contains|matches|exists|length}}. Paths are dotted (rebuild.parts[0].volume_mm3). part_count and body_volume_mm3 are derived from the result\'s parts when it has no such field. Example: {"part_count": 3, "body_volume_mm3": {"gt": 5000}}',
};

function stepsSchema(): JsonSchema {
  return {
    type: "array",
    minItems: 1,
    maxItems: MAX_STEPS,
    description: `The steps, run in order (at most ${MAX_STEPS}). Give a step an "as" alias so later steps can pipe its outputs via "$alias.path", "$alias.points[*].ref" or inline "face:\${alias.feature.id}.end".`,
    items: obj(
      {
        as: { type: "string", minLength: 1, description: 'Optional step alias for later steps to reference via "$<alias>.<path>" (steps are also addressable by index "$0", "$1", …)' },
        tool: { type: "string", minLength: 1, description: "Any tool of this server that works on the document, by name (not batch, undo, redo, try_variables, or tools that create documents, branches, versions or reviews)" },
        args: { type: "object", description: 'Its arguments; document_id and branch default to the batch\'s. Supports "$<alias>.<path>", "$<alias>.arr[*].field", and "${<alias>.<path>}" references to earlier steps.' },
        expect: EXPECT_SCHEMA,
      },
      ["tool"],
    ),
  };
}

export function transactionMcpTools(rest: Rest, call: () => Call, has: (name: string) => ToolDef | undefined): ToolDef[] {
  return [
    {
      name: "undo",
      description: "Undo your own most recent edits on a branch (count, default 1), newest first, as the app's Ctrl+Z does: each is reverted by its stored exact inverse as a new history record. All or nothing: if any one cannot be undone, none is. Other people's edits are never touched.",
      parameters: obj({ ...DOC, count: { type: "integer", minimum: 1, maximum: 500, description: "How many of your edits (default 1)" }, to_seq: { type: "integer", minimum: 0, description: "Instead of count: undo your edits back to the state at this seq. Refused if someone else edited after it" } }, ["document_id"]),
      mutates: true,
      async run(args) {
        const id = String(args.document_id);
        const branch = await branchOf(rest, id, args.branch as string | undefined);
        if (args.count != null && args.to_seq != null) return { ok: false, error: "Pass count or to_seq, not both." };
        try {
          const r = await rest.undo(id, branch, args.to_seq != null ? { to_seq: Number(args.to_seq) } : { count: Number(args.count ?? 1) });
          return { ok: true, undone: r.undone ?? r.ops.length, head_seq: r.head_seq, ops: r.ops, document: { id, branch } };
        } catch (e) {
          return { ok: false, error: errText(e), nothing_changed: true };
        }
      },
    },
    {
      name: "redo",
      description: "Redo your most recently undone edits on a branch (count, default 1). A new edit after an undo clears what can be redone. All or nothing.",
      parameters: obj({ ...DOC, count: { type: "integer", minimum: 1, maximum: 500, description: "How many (default 1)" } }, ["document_id"]),
      mutates: true,
      async run(args) {
        const id = String(args.document_id);
        const branch = await branchOf(rest, id, args.branch as string | undefined);
        try {
          const r = await rest.redo(id, branch, { count: Number(args.count ?? 1) });
          return { ok: true, redone: r.redone ?? r.ops.length, head_seq: r.head_seq, ops: r.ops, document: { id, branch } };
        } catch (e) {
          return { ok: false, error: errText(e), nothing_changed: true };
        }
      },
    },
    {
      name: "batch",
      description: `Run up to ${MAX_STEPS} tool calls on one document as ONE atomic transaction — dramatically cuts round-trips and tokens. Later steps can pipe outputs from earlier steps via "as" aliases ("$sk.regions[0].ref", "$pts.points[*].ref", "face:\${base.feature.id}.end"). Use return_mode: "summary" to omit bulky intermediate JSON (keeps final result + tiny receipts), and dry_run: true to test risky base-feature edits and automatically roll back without saving. If any step or expect fails, every change is rolled back (rollback: true, default).`,
      parameters: obj(
        {
          ...DOC,
          steps: stepsSchema(),
          rollback: { type: "boolean", description: "Undo the batch's changes when a step fails (default true)" },
          return_mode: { type: "string", enum: ["full", "summary"], description: 'full (default): every step\'s result; summary: compact 1-line receipts for intermediate steps + full final result (saves ~60-80% response tokens)' },
          dry_run: { type: "boolean", description: "true: run every step and check rebuilds/expectations, then ALWAYS roll back to leave the document untouched (impact preview for base-feature edits)" },
        },
        ["document_id", "steps"],
      ),
      mutates: true,
      async run(args) {
        const id = String(args.document_id);
        const steps = args.steps as { as?: string; tool: string; args?: Record<string, unknown>; expect?: Record<string, unknown> }[];
        const summaryMode = args.return_mode === "summary";
        const dryRun = !!args.dry_run;
        // Refuse anything that cannot run or roll back before touching the document.
        for (const [i, s] of steps.entries()) {
          if (NOT_IN_BATCH.has(s.tool)) return { ok: false, failed_step: i, reason: `${s.tool} cannot be a batch step (undo cannot take it back${s.tool === "batch" ? ", and batches do not nest" : ""}). Nothing was run.`, rolled_back: 0 };
          const tool = has(s.tool);
          if (!tool) return { ok: false, failed_step: i, reason: `There is no tool ${JSON.stringify(s.tool)}. Nothing was run.`, rolled_back: 0 };
          const other = s.args?.document_id;
          if (other !== undefined && other !== id) return { ok: false, failed_step: i, reason: `Step ${i} works on document ${JSON.stringify(other)}, but this batch is on ${id}: a batch is one document. Nothing was run.`, rolled_back: 0 };
          const props = tool.parameters.properties ?? {};
          if (!("document_id" in props) && tool.mutates) return { ok: false, failed_step: i, reason: `${s.tool} does not work on a document, so it cannot be a batch step. Nothing was run.`, rolled_back: 0 };
        }
        const branch = await branchOf(rest, id, args.branch as string | undefined);
        for (const [i, s] of steps.entries()) {
          const b = s.args?.branch;
          if (b !== undefined && b !== branch) return { ok: false, failed_step: i, reason: `Step ${i} is on branch ${JSON.stringify(b)}, but this batch is on ${JSON.stringify(branch)}: a batch is one branch. Nothing was run.`, rolled_back: 0 };
        }
        const start = await headSeq(rest, id, branch);
        const done: Record<string, unknown>[] = [];
        const env: Record<string, unknown> = {};
        const t0 = Date.now();
        let failure: { step: number; reason: string; result?: unknown } | null = null;
        for (const [i, s] of steps.entries()) {
          const props = has(s.tool)!.parameters.properties ?? {};
          const resolved = resolveBatchRefs(s.args ?? {}, env, i);
          if ("error" in resolved) {
            failure = { step: i, reason: resolved.error };
            done.push({ step: i, ...(s.as ? { as: s.as } : {}), tool: s.tool, ok: false, ms: 0 });
            break;
          }
          const resolvedArgs = resolved.value as Record<string, unknown>;
          const stepArgs = { ...resolvedArgs, ...("document_id" in props ? { document_id: id } : {}), ...("branch" in props ? { branch } : {}) };
          const ts = Date.now();
          let result: ToolResult;
          try {
            result = await call()(s.tool, stepArgs);
          } catch (e) {
            result = { ok: false, error: errText(e) };
          }
          const ms = Date.now() - ts;
          env[String(i)] = result;
          if (s.as) env[s.as] = result;
          if (!result.ok) {
            failure = { step: i, reason: `${s.tool} failed: ${String(result.error ?? "no reason given")}`, result };
            done.push({ step: i, ...(s.as ? { as: s.as } : {}), tool: s.tool, ok: false, ms });
            break;
          }
          const missed = s.expect ? checkExpect(result, s.expect) : [];
          const isLast = i === steps.length - 1;
          const payload = summaryMode && !isLast && missed.length === 0 ? summarizeStepResult(result) : compact(result);
          done.push({ step: i, ...(s.as ? { as: s.as } : {}), tool: s.tool, ok: missed.length === 0, ms, result: payload, ...(missed.length ? { expect_failed: missed } : {}) });
          if (missed.length) {
            failure = { step: i, reason: `expectation failed: ${missed.join("; ")}` };
            break;
          }
        }
        const now = await headSeq(rest, id, branch);
        if (dryRun) {
          let rolled = 0;
          let headSeqAfter = now;
          let rollbackErr: string | undefined;
          if (now > start) {
            try {
              const r = await rest.undo(id, branch, { to_seq: start });
              rolled = r.undone ?? r.ops.length;
              headSeqAfter = r.head_seq;
            } catch (e) {
              rollbackErr = errText(e);
            }
          }
          return {
            ok: !failure,
            dry_run: true,
            would_succeed: !failure,
            ...(failure ? { failed_step: failure.step, tool: steps[failure.step].tool, reason: failure.reason } : {}),
            steps: done,
            rolled_back: rolled,
            from_seq: start,
            head_seq: headSeqAfter,
            ...(rollbackErr ? { rollback_error: rollbackErr } : {}),
            ms: Date.now() - t0,
            document: { id, branch },
          };
        }
        if (!failure) return { ok: true, steps: done, changes: now - start, from_seq: start, head_seq: now, ms: Date.now() - t0, document: { id, branch } };
        const base = { ok: false, failed_step: failure.step, tool: steps[failure.step].tool, reason: failure.reason, steps: done, from_seq: start, ms: Date.now() - t0, document: { id, branch } };
        if (args.rollback === false) return { ...base, rolled_back: 0, head_seq: now, kept: now - start, note: "rollback: false, so the changes the steps before it made are kept." };
        if (now === start) return { ...base, rolled_back: 0, head_seq: now };
        try {
          const r = await rest.undo(id, branch, { to_seq: start });
          return { ...base, rolled_back: r.undone ?? r.ops.length, head_seq: r.head_seq };
        } catch (e) {
          const why = e instanceof RestError && e.status === 409 ? "someone else changed the branch during the batch, so undoing back to where it began would undo their work too" : errText(e);
          return { ...base, rolled_back: 0, head_seq: now, rollback_error: `Not rolled back: ${why}. The batch's changes (seq ${start + 1}..${now}) are still there; use undo to take back your own.` };
        }
      },
    },
    {
      name: "try_variables",
      description: "What if: set variables (a Component's, or the document's), rebuild, and report the parts (volume, bounding box), errors and, with capture_view, a picture; then put the old values back. NOTHING IS KEPT: the change is saved only for the moment it takes to measure, then reverted through undo (reverted: true). Collaborators may briefly see it, and history shows the try and its undo. Use set_variable to keep a value.",
      parameters: obj(
        {
          ...DOC,
          tab: { type: "string", minLength: 1, description: "Component tab id or name; default the first Component" },
          variables: { type: "object", additionalProperties: { type: ["number", "string"] }, description: 'Name → value: a number (in the unit the variable already uses, else the document\'s) or an expression with units ("42 mm", "2*wall")' },
          capture_view: { type: "boolean", description: "Also return a picture of the Component with the trial values (default false)" },
        },
        ["document_id", "variables"],
      ),
      mutates: true,
      async run(args) {
        const id = String(args.document_id);
        const branch = await branchOf(rest, id, args.branch as string | undefined);
        const head = await rest.head(id, branch);
        const doc = head.doc;
        const studios = Object.values(doc.tabs).filter((t) => t.kind.type === "part_studio").sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
        const want = args.tab as string | undefined;
        const tab = want ? studios.find((t) => t.id === want || t.name.toLowerCase() === want.toLowerCase()) : studios[0];
        if (!tab) return { ok: false, error: want ? `No Component ${JSON.stringify(want)}; Components: ${studios.map((t) => t.name).join(", ") || "none"}.` : "The document has no Component." };
        const ps = partStudio(doc, tab.id)!;
        const vars = args.variables as Record<string, number | string>;
        if (!Object.keys(vars).length) return { ok: false, error: "Pass at least one variable." };
        const ops: Op[] = [];
        const restore: Op[] = [];
        const changed: Record<string, { from: string; to: string; scope: string }> = {};
        for (const [name, value] of Object.entries(vars)) {
          const inTab = name in ps.variables;
          const docVars = (doc as Document & { variables?: Record<string, string> }).variables ?? {};
          const old = inTab ? ps.variables[name] : docVars[name];
          if (old === undefined) return { ok: false, error: `There is no variable ${JSON.stringify(name)} in ${tab.name} or the document. Variables: ${[...Object.keys(ps.variables), ...Object.keys(docVars)].join(", ") || "none"}. Nothing was changed.` };
          const unit = /^\s*-?[\d.]+(?:e-?\d+)?\s*([a-zA-Z°]+)\s*$/.exec(old)?.[1] ?? (/^\s*-?[\d.]+(?:e-?\d+)?\s*$/.test(old) ? "" : doc.units ?? "mm");
          const expr = typeof value === "number" ? `${value}${unit ? ` ${unit}` : ""}` : value;
          changed[name] = { from: old, to: expr, scope: inTab ? tab.name : "document" };
          ops.push(inTab ? { op: "set_variable", tab: tab.id, name, expr } : { op: "set_doc_variable", name, expr });
          restore.push(inTab ? { op: "set_variable", tab: tab.id, name, expr: old } : { op: "set_doc_variable", name, expr: old });
        }
        const op: Op = ops.length === 1 ? ops[0] : { op: "batch", ops };
        try {
          kernel.docApply(doc, op);
        } catch (e) {
          return { ok: false, error: `The values do not apply: ${errText(e)}. Nothing was changed.` };
        }
        const start = head.seq;
        await rest.postOp(id, branch, op, "Agent: trying variable values (reverted)");
        let measurements: Record<string, unknown> = {};
        let picture: ToolResult | undefined;
        let failure: string | undefined;
        try {
          const raw = await rest.regenerate(id, branch, tab.id);
          const regen = toRegenView(raw);
          if (regen) {
            const tried = kernel.docApply(doc, op);
            const tps = partStudio(tried, tab.id);
            const parts = summarizeBodies(withPartNames(regen.bodies, tps));
            const errors = Object.entries(regen.features)
              .filter(([fid, st]) => st.status === "error" && tps?.features[fid] && !tps.features[fid].suppressed)
              .map(([fid, st]) => ({ id: fid, name: tps?.features[fid]?.name, message: statusMessage(tps?.features[fid]?.name ?? fid, st) }));
            const vol = parts.reduce((s, p) => s + (p.volume_mm3 ?? 0), 0);
            measurements = { tab: { id: tab.id, name: tab.name }, part_count: parts.length, body_volume_mm3: Math.round(vol * 1000) / 1000, parts, errors };
          } else {
            measurements = { note: "This server has no geometry kernel configured." };
          }
          if (args.capture_view === true) picture = await call()("capture_view", { document_id: id, branch, tab: tab.id });
        } catch (e) {
          failure = errText(e);
        }
        // Revert whatever happened above.
        let reverted = false;
        let how = "undo";
        let revertError: string | undefined;
        try {
          await rest.undo(id, branch, { to_seq: start });
          reverted = true;
        } catch (e) {
          // Someone else edited meanwhile: set the old values back as a new edit instead.
          try {
            await rest.postOp(id, branch, restore.length === 1 ? restore[0] : { op: "batch", ops: restore }, "Agent: restored variable values after a what-if");
            reverted = true;
            how = "restore";
          } catch (e2) {
            revertError = `${errText(e)}; then ${errText(e2)}`;
          }
        }
        const result: ToolResult = {
          ok: !failure && reverted,
          variables: changed,
          measurements,
          reverted,
          ...(how === "restore" ? { reverted_by: "a new edit setting the old values (the branch moved, so undo was refused)" } : {}),
          ...(failure ? { error: `Measuring failed: ${failure}` } : {}),
          ...(revertError ? { error: `NOT REVERTED: ${revertError}. Set the old values back: ${JSON.stringify(Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.from])))}.` } : {}),
          document: { id, branch },
        };
        if (picture) {
          // The picture goes to the client as image content (server.ts), the view's context as data.
          const { ok: _ok, image, ...context } = picture;
          void _ok;
          result.view = context;
          if (image) result.image = image;
        }
        return result;
      },
    },
    {
      name: "export_document_archive",
      description: "Save a whole document to a ZIP on this machine: every change in its history (ops.ndjson, in order), the document's tabs and settings (document.json), the files it imported (blobs/<sha256>), and a manifest with a sha256 for each file. It is the parametric model, not just geometry: import_document_archive (here or on another server) recreates it. Needs export permission.",
      parameters: obj({ ...DOC, path: { type: "string", minLength: 1, description: "File to write, e.g. bracket.thrivima.zip (absolute, or relative to the working directory)" } }, ["document_id", "path"]),
      async run(args) {
        const path = localPath(String(args.path));
        const id = String(args.document_id);
        const file = await rest.archive(id, args.branch as string | undefined);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file.bytes);
        return { ok: true, path, bytes: file.bytes.byteLength, sha256: createHash("sha256").update(file.bytes).digest("hex"), server_filename: file.filename, document: { id, branch: (args.branch as string | undefined) ?? "default" } };
      },
    },
    {
      name: "import_document_archive",
      description: "Create a NEW document from a ZIP made by export_document_archive (or the server's GET /documents/{id}/archive): every file's sha256 is checked and every change is replayed in order; the reply says how many tabs, changes and files came in, and verified: true. Without project_id it goes in your first project. An archive from a newer format is refused, naming both versions.",
      parameters: obj({ path: { type: "string", minLength: 1, description: "The .zip on this machine" }, project_id: { type: "string", minLength: 1, description: "Project id from list_projects" }, name: { type: "string", minLength: 1, description: "Name for the new document (default: the archived name)" } }, ["path"]),
      mutates: true,
      async run(args) {
        const p = localPath(String(args.path));
        const st = statSync(p);
        if (!st.isFile()) return { ok: false, error: `${p} is not a file.` };
        let project = args.project_id as string | undefined;
        if (!project) {
          project = (await rest.projects())[0]?.id;
          if (!project) return { ok: false, error: "You have no project to import into; pass project_id (list_projects) or create a document first." };
        }
        const r = await rest.importArchive(project, new Uint8Array(readFileSync(p)), args.name as string | undefined);
        return { ok: r.verified === true, ...r, file: basename(p) };
      },
    },
  ];
}
