import type { IconComponent } from "../icons/types";

// One icon type for commands and components: Lucide icons and createCadIcon glyphs.
export type { IconComponent };

export type CommandGroup = "edit" | "view" | "select" | "feature" | "sketch" | "panel" | "export" | "navigate" | "help" | "settings";

/**
 * Where a command was registered. When several scopes define the same id or
 * key, the innermost wins: sketch, then dialog, then tab, then document, then
 * app (plan D-19), so the header Undo undoes a sketch step while a sketch is open.
 */
export type Scope = "app" | "document" | "tab" | "dialog" | "sketch";

/**
 * One selected or targeted thing, as an area describes it to `when` and
 * `suggest` (UX-C). `kind` is a C1 PickKind ("face", "edge", "vertex", "body",
 * "plane", "sketch-region", "sketch-curve", "sketch-point") or an area's own
 * noun ("feature", "part", "instance", "mate", "view", "dimension", "comment").
 * Extra facts ride along as fields: `surface: "cylinder"`, `closed: true`,
 * `failing: "Fillet 1 needs a smaller radius"`.
 */
export interface SelectionItem {
  kind: string;
  /** A C1 ref or the area's id for it. */
  ref?: string;
  /** What people read: "Top face · Extrude 1". */
  label?: string;
  [fact: string]: unknown;
}

/**
 * What the user is looking at, built by the area that asks for suggestions
 * or a context menu: the selection plus any facts the area's commands read
 * ("sketch.dof": 2, "studio.empty": true). Keep it cheap to build and memoise
 * it; commands must treat unknown fields as absent.
 */
export interface CommandContext {
  selection?: readonly SelectionItem[];
  [fact: string]: unknown;
}

/** A suggestion with more to say than a score (UX-C). */
export interface Suggestion {
  /** 0 to 1; 0 means "do not suggest". */
  score: number;
  /** Replaces the command's label in suggestion surfaces: "Start your part: Sketch on Top", "2 DOF left: add a dimension". */
  label?: string;
  /** Why it is suggested, one short sentence for the tooltip: "The profile is closed". */
  reason?: string;
  /** Passed to run(): a guessed mate type, the picked face. */
  args?: unknown;
  /** The one action to emphasise in a mini-toolbar ("Extrude" after a closed profile). */
  primary?: boolean;
}

/**
 * One argument of `run(args)`, described for agents and MCP clients (UX-D):
 * a JSON Schema subset, so a catalog entry can be handed on as a tool's input
 * schema. `format` names GraphiCAD value kinds: "ref" (a C1 ref such as
 * "face:…"), "expression" (a gc-core expression such as "10 mm"), "id".
 * Deliberately loose (any `type` string, extra keywords allowed) so the
 * schemas areas already write type-check unchanged.
 */
export interface ParamSchema {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object" | (string & {});
  description?: string;
  enum?: readonly (string | number | boolean | null)[];
  format?: "ref" | "expression" | "id" | (string & {});
  default?: unknown;
  /** The unit a bare number is read in ("mm", "deg"). */
  unit?: string;
  minimum?: number;
  maximum?: number;
  /** For arrays. */
  items?: ParamSchema;
  minItems?: number;
  maxItems?: number;
  /** For objects. */
  properties?: Readonly<Record<string, ParamSchema>>;
  required?: readonly string[];
}

/** A full object schema: what the catalog hands agents. */
export interface ObjectParamSchema extends ParamSchema {
  type: "object";
  properties: Readonly<Record<string, ParamSchema>>;
}

/**
 * A command's arguments: an object schema (`{ type: "object", properties,
 * required }`), or just its `properties` map as shorthand. Either way agents
 * send named arguments; `listCommands` always reports the object form.
 */
export type CommandParams = ObjectParamSchema | Readonly<Record<string, ParamSchema>>;

export interface Command {
  /** Standard ids are listed in plan section 4.2 (C4), e.g. "edit.undo", "view.fit", "feature.extrude". */
  id: string;
  label: string;
  group: CommandGroup;
  /** Shown beside the label in toolbars, menus, the palette and suggestions (UX-A). */
  icon?: IconComponent;
  /** One sentence: what it does. The palette shows it and agents read it (UX-D). */
  description?: string;
  keywords?: string[];
  /** The binding shown in menus and tooltips: "Mod+Z", "Shift+E", "F", "Shift+Digit1". `Mod` is ⌘ on macOS and Ctrl elsewhere. */
  shortcut?: string;
  /** Extra bindings that are never displayed, such as Mod+Y for redo. */
  keys?: string[];
  /**
   * Set by the registry only when the user changed this command's keys
   * (keymap.ts): the built-in `shortcut` and `keys`, so the editor can show
   * them and Reset can bring them back. Commands never set it themselves.
   */
  defaults?: { shortcut?: string; keys?: string[] };
  enabled?: () => boolean;
  disabledReason?: () => string | null;
  /** Off by default so text fields keep their own editing keys (Ctrl+Z, Delete, Esc). */
  allowInInput?: boolean;
  /** Destructive (Delete, Discard): menus draw it in the danger colour. */
  danger?: boolean;
  /**
   * Whether the command applies to this context at all (UX-C). One that does
   * not apply is left out of context menus and suggestions; one that applies
   * but cannot run now shows disabled with its reason. Absent: it applies
   * wherever it is registered.
   */
  when?: (ctx: CommandContext) => boolean;
  /** How strongly to suggest it here: a score from 0 to 1, or a Suggestion. Absent or 0: never suggested. */
  suggest?: (ctx: CommandContext) => number | Suggestion | null | undefined;
  /** The arguments `run` accepts (UX-D). Absent: it takes none. */
  params?: CommandParams;
  run: (args?: unknown) => void;
}
