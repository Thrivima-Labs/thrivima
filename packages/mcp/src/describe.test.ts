/**
 * `--describe` and `--list-tools --schemas`: every tool's example call passes
 * its own validator (so the examples cannot drift from the schemas), the
 * schema printed is the listed one with its aliases, and the plain
 * `--list-tools` keeps its columns for the scripts that parse it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validate } from "@graphicad/ai-core";
import { beforeAll, describe, expect, it } from "vitest";
import { describeTool, describeTools, exampleArgs, exampleCall } from "./describe";
import { loadKernel } from "./kernel";
import { Rest } from "./rest";
import { buildTools, type McpTools } from "./tools";

const BIN = fileURLToPath(new URL("../bin/graphicad-mcp.mjs", import.meta.url));
const cli = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", env: { ...process.env, GC_TOKEN: "" } });

let built: McpTools;
beforeAll(() => {
  loadKernel();
  built = buildTools(new Rest({ url: "http://gc.test", token: "t" }));
});

describe("tool contracts from the command line", () => {
  it("every tool's example call is valid against its own schema", () => {
    for (const t of built.tools) {
      const args = exampleArgs(t);
      expect(validate(t.parameters, t.normalize ? t.normalize(args) : args), t.name).toEqual([]);
      for (const k of t.parameters.required ?? []) expect(args, `${t.name}.${k}`).toHaveProperty(k);
    }
  });

  it("a tool's worked example is used and printed with its help (sketch vocabulary)", () => {
    const t = built.tools.find((x) => x.name === "sketch_section")!;
    expect(exampleArgs(t)).toMatchObject({ document_id: "<document_id>", sketch: "Sketch 2", mode: "curves", tolerance: 0.01 });
    const text = describeTool(t);
    expect(text).toMatch(/display mesh: on planar faces it is exact/);
    expect(text).toMatch(/worked example:\n\{"name":"sketch_section"/);
  });

  it("examples use the canonical tab, even where the tool's own argument is spelt differently", () => {
    const by = (n: string) => JSON.parse(exampleCall(built.tools.find((t) => t.name === n)!)) as { name: string; arguments: Record<string, unknown> };
    expect(by("print_check")).toEqual({ name: "print_check", arguments: { document_id: "<document_id>", tab: "Component 1" } });
    expect(by("create_bom").arguments.tab).toBe("Assembly 1");
    expect(by("add_cut_list_table").arguments).toMatchObject({ drawing: "<drawing>", tab: "Drawing 1" });
    expect(by("read_attachment").arguments.hash).toHaveLength(8);
  });

  it("describeTool prints the description, the whole schema and the example; unknown names get a suggestion", () => {
    const t = built.tools.find((x) => x.name === "print_check")!;
    const text = describeTool(t);
    expect(text).toMatch(/^## print_check \(read-only\)\n/);
    const schema = JSON.parse(text.slice(text.indexOf("input schema:\n") + 14, text.indexOf("\n\nexample call:")));
    expect(schema).toEqual(t.parameters);
    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(["studio", "tab", "parts", "printer"]));
    expect(describeTools(built.tools, ["print_chek"])).toEqual({ ok: false, error: expect.stringMatching(/did you mean "print_check"/) });
  });

  it("the CLI: --describe needs no token, --list-tools --schemas covers every tool, plain --list-tools is unchanged", () => {
    const d = cli("--describe", "print_check,mass_properties");
    expect(d.status).toBe(0);
    expect(d.stdout).toMatch(/## print_check/);
    expect(d.stdout).toMatch(/## mass_properties/);
    expect(d.stdout).toMatch(/"default_density"/);
    const bad = cli("--describe", "nope_tool");
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/no tool "nope_tool"/);
    const all = execFileSync(process.execPath, [BIN, "--list-tools", "--schemas"], { encoding: "utf8", maxBuffer: 64 << 20 });
    expect(all.match(/^## /gm)).toHaveLength(built.tools.length);
    expect(all.match(/^(example call|worked example):$/gm)).toHaveLength(built.tools.length);
    const plain = execFileSync(process.execPath, [BIN, "--list-tools"], { encoding: "utf8" }).trimEnd().split("\n");
    expect(plain.at(-1)).toBe(`${built.tools.length} tools`);
    for (const line of plain.slice(0, built.tools.length)) expect(line).toMatch(/^[a-z0-9_]+ +(read-only |changes   |destructive) \S/);
  });
});
