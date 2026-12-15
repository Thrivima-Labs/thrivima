/**
 * The assistant's tool schemas (JSON Schema, ai-core) in the OpenAPI subset
 * Gemini's function declarations accept. Gemini rejects keywords outside that
 * subset (additionalProperties, oneOf, const, type arrays), so they are
 * rewritten or dropped here; the engine still validates every call against
 * the full schema, so nothing dropped here goes unchecked.
 */
import type { JsonSchema } from "@graphicad/ai-core";

export interface GeminiSchema {
  type?: "STRING" | "NUMBER" | "INTEGER" | "BOOLEAN" | "ARRAY" | "OBJECT";
  description?: string;
  nullable?: boolean;
  enum?: string[];
  properties?: Record<string, GeminiSchema>;
  required?: string[];
  items?: GeminiSchema;
  minItems?: string;
  maxItems?: string;
  minimum?: number;
  maximum?: number;
  minLength?: string;
  pattern?: string;
  anyOf?: GeminiSchema[];
}

const TYPES: Record<string, GeminiSchema["type"]> = {
  string: "STRING",
  number: "NUMBER",
  integer: "INTEGER",
  boolean: "BOOLEAN",
  array: "ARRAY",
  object: "OBJECT",
};

/** Words for what a dropped keyword said, so the model still reads it. */
function note(s: JsonSchema): string {
  const bits: string[] = [];
  if (s.unit) bits.push(`unit: ${s.unit}`);
  if (s.enum && !s.enum.every((v) => typeof v === "string")) bits.push(`one of ${s.enum.map((v) => JSON.stringify(v)).join(", ")}`);
  if (s.const !== undefined && typeof s.const !== "string") bits.push(`always ${JSON.stringify(s.const)}`);
  if (s.exclusiveMinimum !== undefined) bits.push(`greater than ${s.exclusiveMinimum}`);
  return bits.join("; ");
}

export function toGeminiSchema(s: JsonSchema, depth = 0): GeminiSchema {
  // Deeply nested sketch entities add nothing a voice request needs; the engine still checks them.
  if (depth > 12) return { type: "OBJECT", description: s.description };
  const extra = note(s);
  const description = [s.description, extra].filter(Boolean).join(" (") + (s.description && extra ? ")" : "");
  const base: GeminiSchema = description ? { description } : {};

  const alternatives = s.anyOf ?? s.oneOf;
  if (alternatives?.length) {
    const nonNull = alternatives.filter((a) => a.type !== "null");
    const nullable = nonNull.length < alternatives.length;
    if (nonNull.length === 1) return { ...toGeminiSchema(nonNull[0], depth + 1), ...base, ...(nullable ? { nullable } : {}) };
    return { ...base, anyOf: nonNull.map((a) => toGeminiSchema(a, depth + 1)), ...(nullable ? { nullable } : {}) };
  }

  const types = (Array.isArray(s.type) ? s.type : s.type ? [s.type] : []) as string[];
  const nonNullTypes = types.filter((t) => t !== "null");
  const nullable = nonNullTypes.length < types.length;
  if (nonNullTypes.length > 1) {
    // ["number", "string"]: a length as a number or an expression.
    return { ...base, anyOf: nonNullTypes.map((t) => toGeminiSchema({ ...s, type: t, description: undefined }, depth + 1)), ...(nullable ? { nullable } : {}) };
  }

  let type = nonNullTypes[0] ? TYPES[nonNullTypes[0]] : undefined;
  if (!type && s.properties) type = "OBJECT";
  if (!type && s.items) type = "ARRAY";
  if (!type && typeof s.const === "string") type = "STRING";
  if (!type && s.enum?.every((v) => typeof v === "string")) type = "STRING";
  const out: GeminiSchema = { ...base, ...(type ? { type } : {}), ...(nullable ? { nullable } : {}) };

  if (type === "STRING") {
    if (s.enum?.every((v) => typeof v === "string")) out.enum = [...(s.enum as string[])];
    else if (typeof s.const === "string") out.enum = [s.const];
    if (s.minLength !== undefined) out.minLength = String(s.minLength);
    if (s.pattern) out.pattern = s.pattern;
  }
  if (type === "NUMBER" || type === "INTEGER") {
    if (s.minimum !== undefined) out.minimum = s.minimum;
    if (s.maximum !== undefined) out.maximum = s.maximum;
  }
  if (type === "ARRAY") {
    out.items = s.items ? toGeminiSchema(s.items, depth + 1) : { type: "STRING" };
    if (s.minItems !== undefined) out.minItems = String(s.minItems);
    if (s.maxItems !== undefined) out.maxItems = String(s.maxItems);
  }
  if (type === "OBJECT" && s.properties) {
    const props: Record<string, GeminiSchema> = {};
    for (const [k, v] of Object.entries(s.properties)) props[k] = toGeminiSchema(v, depth + 1);
    out.properties = props;
    const required = (s.required ?? []).filter((k) => k in props);
    if (required.length) out.required = required;
  }
  return out;
}

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters?: GeminiSchema;
  behavior: "BLOCKING";
}

/**
 * One declaration per tool. BLOCKING: the model waits for each result, as
 * the typed assistant does, so a change is verified before it says "done".
 */
export function toDeclaration(t: { name: string; description: string; parameters: JsonSchema }): GeminiFunctionDeclaration {
  const params = toGeminiSchema(t.parameters);
  const hasParams = params.type === "OBJECT" && params.properties && Object.keys(params.properties).length > 0;
  return { name: t.name, description: t.description, ...(hasParams ? { parameters: params } : {}), behavior: "BLOCKING" };
}
