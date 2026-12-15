/**
 * One spelling for "which tab": `tab` is the canonical argument on every tool
 * that works on a tab, and the older per-tool spellings keep working.
 *
 * The tools grew up in different places (ai-core's engine, the manufacture
 * tools, drawings, BOMs, drives), so the tab a tool works on is called
 * `tab`, `studio`, `part_studio`, `assembly` or `drawing` depending
 * on where it came from, and an agent learnt each spelling from a rejected
 * call. Rather than rename anything (clients and prompts already use the old
 * names), every tool accepts both: the alias is added to the schema so clients
 * that validate client-side see it, renamed to the tool's own argument before
 * validation (so the value is checked against the real schema), and two
 * different values for the same argument are refused rather than one silently
 * winning.
 *
 * Which pairs apply is decided from the schema, not a hand-kept list, so a new
 * tool gets the same treatment; `aliases.test.ts` walks the whole catalogue.
 */
import type { JsonSchema, ToolDef, ToolResult } from "@graphicad/ai-core";

export const CANONICAL_TAB = "tab";

export interface AliasRule {
  /** The argument the tool itself reads. */
  native: string;
  /** The other spelling it now accepts. */
  alias: string;
}

/**
 * When a tool has no `tab`, the argument that names the tab it works on, in
 * priority order. add_cut_list_table has both `drawing` (where the table goes)
 * and `part_studio` (what it lists); like add_drawing_view, its `tab` is the drawing.
 */
const TARGET_ORDER = ["drawing", "studio", "assembly", "part_studio"] as const;

/**
 * Arguments that name a Component, so `studio` is a natural spelling for them.
 *
 * Not here on purpose: the enclosure tools' `tab_id` (with `tab_name`) is a generator parameter, the id of the
 * Component to create or replace, sent to the server as is. `tab` elsewhere looks up an existing tab by id or
 * name, so an alias would turn `tab: "Enclosure"` into a second Component with that id.
 */
const STUDIO_TARGETS = new Set(["part_studio"]);

/**
 * Tools whose tab-like argument is not the tab they work on. create_tab makes a
 * tab; its `assembly` is only what a new BOM lists.
 */
const NO_TAB_ALIAS = new Set(["create_tab"]);

/**
 * Tools that take either of two tab-like arguments, whose `tab` stays the one it
 * always was: create_drawing draws a Component (part_studio) or an Assembly
 * (assembly), and its part_studio accepts an Assembly too.
 */
const TARGET_OVERRIDE: Record<string, (typeof TARGET_ORDER)[number]> = { create_drawing: "part_studio" };

/** Other argument pairs, per tool: the same thing under two names in different tools. */
const EXTRA: Record<string, AliasRule[]> = {
  // print_check, run_dfm, cut_list and nest_sheets call their part filter `parts`.
  mass_properties: [{ native: "items", alias: "parts" }],
};

/** True when a `tab` description names a Component as what the tool works on. */
const tabIsStudio = (s: JsonSchema | undefined) => /Component/.test(s?.description ?? "");

/** The alias pairs that apply to one tool, from its schema. */
export function aliasRules(tool: Pick<ToolDef, "name" | "parameters">): AliasRule[] {
  const props = tool.parameters.properties ?? {};
  const out: AliasRule[] = [];
  if (!NO_TAB_ALIAS.has(tool.name)) {
    if (props.tab) {
      // `studio` for `tab` only where the tab is a Component and no other argument already names one
      // (insert_instance's `part_studio` is its source; `studio` there would read as that).
      if (!props.studio && !props.part_studio && !props.part_tab && tabIsStudio(props.tab)) out.push({ native: "tab", alias: "studio" });
    } else {
      const native = TARGET_OVERRIDE[tool.name] ?? TARGET_ORDER.find((k) => props[k]);
      if (native) {
        out.push({ native, alias: "tab" });
        if (STUDIO_TARGETS.has(native) && !props.studio) out.push({ native, alias: "studio" });
      }
    }
  }
  for (const r of EXTRA[tool.name] ?? []) if (props[r.native] && !props[r.alias]) out.push(r);
  return out;
}

/** Moves each alias the caller used onto the tool's own argument; leaves a conflicting pair as it is for `run` to refuse. */
function rename(rules: readonly AliasRule[], args: Record<string, unknown>): Record<string, unknown> {
  let out = args;
  for (const { native, alias } of rules) {
    if (!(alias in out) || out[alias] === undefined) continue;
    if (native in out && out[native] !== undefined && JSON.stringify(out[native]) !== JSON.stringify(out[alias])) continue;
    const { [alias]: value, ...restArgs } = out;
    out = { ...restArgs, [native]: value };
  }
  return out;
}

function conflict(rules: readonly AliasRule[], args: Record<string, unknown>): string | null {
  for (const { native, alias } of rules) {
    if (args[alias] !== undefined && args[native] !== undefined && JSON.stringify(args[native]) !== JSON.stringify(args[alias])) {
      return `${native} and ${alias} are the same argument, and they were given different values (${JSON.stringify(args[native])} and ${JSON.stringify(args[alias])}). Pass one.`;
    }
  }
  return null;
}

/** The schema of an alias: the native argument's own, with a description that says which is which. */
function aliasSchema(native: string, alias: string, s: JsonSchema): JsonSchema {
  const { description, ...shape } = s;
  if (alias === CANONICAL_TAB) return { ...shape, description: `${(description ?? "Tab id or name").replace(/\.$/, "")}. The canonical name, accepted by every tool; same as ${native}` };
  return { ...shape, description: `Same as ${native}${native === CANONICAL_TAB ? " (the canonical name)" : ""}; pass one of the two` };
}

const APPLIED = new WeakMap<ToolDef, readonly AliasRule[]>();

/** The aliases a tool built by `withAliases` documents (none for any other tool). */
export const aliasesOf = (tool: ToolDef): readonly AliasRule[] => APPLIED.get(tool) ?? [];

/** The tool with its aliases in the schema and accepted by run. A tool with no rules is returned as is. */
export function withAliases(tool: ToolDef): ToolDef {
  if (APPLIED.has(tool)) return tool;
  const rules = aliasRules(tool);
  if (!rules.length) return tool;
  const props = tool.parameters.properties ?? {};
  // Each alias sits just after its native argument, so the listed schema reads in pairs.
  const next: Record<string, JsonSchema> = {};
  for (const [k, s] of Object.entries(props)) {
    const r = rules.find((x) => x.native === k && x.alias === CANONICAL_TAB);
    next[k] = r ? { ...s, description: `${(s.description ?? "").replace(/\.$/, "")}${s.description ? ". " : ""}Also accepted as tab (the canonical name)` } : s;
    for (const x of rules.filter((y) => y.native === k)) next[x.alias] = aliasSchema(x.native, x.alias, s);
  }
  const inner = tool.normalize;
  const out: ToolDef = {
    ...tool,
    parameters: { ...tool.parameters, properties: next },
    normalize: (args) => {
      const renamed = rename(rules, args);
      return inner ? inner(renamed) : renamed;
    },
    async run(args): Promise<ToolResult> {
      const bad = conflict(rules, args);
      if (bad) return { ok: false, error: `${tool.name} was not run: ${bad}` };
      return tool.run(rename(rules, args));
    },
  };
  APPLIED.set(out, rules);
  return out;
}
