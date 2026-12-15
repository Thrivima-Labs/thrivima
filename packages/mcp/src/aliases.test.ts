/**
 * One spelling for "which tab" (aliases.ts): a walk over the whole catalogue
 * that every documented alias is in the schema and accepted, coverage rules
 * that keep a new tool from growing its own spelling, and real calls through
 * the MCP server (mocked REST) with each spelling.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { validate, type JsonSchema } from "@graphicad/ai-core";
import { beforeAll, describe, expect, it } from "vitest";
import { aliasesOf, CANONICAL_TAB } from "./aliases";
import { loadKernel } from "./kernel";
import { mockServer } from "./mockServer";
import { Rest } from "./rest";
import { createServer } from "./server";
import { buildTools, type McpTools } from "./tools";

let built: McpTools;
let client: Client;
let docId: string;

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0].text;
  return { isError: !!r.isError, ...(JSON.parse(text) as Record<string, unknown>) } as Record<string, unknown> & { ok: boolean; isError: boolean };
}

/** A value the schema accepts, enough to see the argument itself is not refused. */
function sample(s: JsonSchema): unknown {
  if (s.enum?.length) return s.enum[0];
  if (s.type === "array") return s.items ? [sample(s.items)] : [];
  if (s.type === "number" || s.type === "integer") return s.minimum ?? 1;
  if (s.type === "boolean") return true;
  if (s.type === "object") return {};
  return "Component 1";
}

beforeAll(async () => {
  loadKernel();
  const mock = mockServer();
  const rest = new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch });
  built = buildTools(rest);
  const server = createServer({ url: "http://gc.test", token: "gcp_test" }, built);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  docId = ((await call("create_document", { name: "Aliases" })).document as { id: string }).id;
  const sk = await call("create_sketch", { document_id: docId, plane: "top", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] });
  await call("add_extrude", { document_id: docId, profiles: [(sk.regions as { ref: string }[])[0].ref], depth: 10, name: "Plate" });
});

describe("tab argument aliases", () => {
  it("every tool accepts every alias it documents, renamed to its own argument before validation", async () => {
    const { tools: listed } = await client.listTools();
    let checked = 0;
    for (const t of built.tools) {
      const props = t.parameters.properties ?? {};
      const wire = listed.find((x) => x.name === t.name)!;
      for (const { native, alias } of aliasesOf(t)) {
        // Documented: in the listed schema, saying what it stands for.
        expect(wire.inputSchema.properties, `${t.name}.${alias}`).toHaveProperty(alias);
        expect(props[alias].description, `${t.name}.${alias}`).toMatch(new RegExp(`same as ${native}`, "i"));
        // Accepted: normalize moves it onto the native argument, and validation has nothing to say about either.
        const value = sample(props[native]);
        const args = t.normalize ? t.normalize({ document_id: "d1", [alias]: value }) : { document_id: "d1", [alias]: value };
        expect(args, `${t.name}: ${alias} → ${native}`).toMatchObject({ [native]: value });
        expect(args, `${t.name}: ${alias} → ${native}`).not.toHaveProperty(alias);
        const issues = validate(t.parameters, args).filter((i) => i.path === alias || i.path === native || i.path.startsWith(`${native}.`) || i.path.startsWith(`${native}[`));
        expect(issues, `${t.name}: ${alias}`).toEqual([]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(140);
  });

  it("no per-tab tool lacks the canonical tab, and every Component tool takes studio", () => {
    const family = ["tab", "studio", "part_studio", "assembly", "drawing"];
    // create_tab makes a tab (its assembly is what a new BOM lists); the enclosure tools' tab_id is the id they create.
    const exempt = new Set(["create_tab"]);
    for (const t of built.tools) {
      const props = t.parameters.properties ?? {};
      if (exempt.has(t.name) || !props.document_id || !family.some((k) => props[k])) continue;
      expect(props, `${t.name} takes ${CANONICAL_TAB}`).toHaveProperty(CANONICAL_TAB);
      if (/Component/.test(props.tab.description ?? "") && !props.part_studio && !props.part_tab) expect(props, `${t.name} takes studio`).toHaveProperty("studio");
    }
  });

  it("the tools of the original report: print_check and friends take tab, and the Component tools take studio", () => {
    const by = (n: string) => aliasesOf(built.tools.find((t) => t.name === n)!);
    for (const n of ["print_check", "nest_sheets", "frame_cut_list"]) expect(by(n)).toContainEqual({ native: "studio", alias: "tab" });
    for (const n of ["create_bom", "instructions_pdf", "set_drive_velocity", "read_odometry", "create_mobile_base"]) expect(by(n)).toContainEqual({ native: "assembly", alias: "tab" });
    expect(by("add_cut_list_table")).toEqual([{ native: "drawing", alias: "tab" }]);
    expect(by("create_drawing")).toEqual(expect.arrayContaining([{ native: "part_studio", alias: "tab" }, { native: "part_studio", alias: "studio" }]));
    expect(by("mass_properties")).toEqual(expect.arrayContaining([{ native: "tab", alias: "studio" }, { native: "items", alias: "parts" }]));
    for (const n of ["add_extrude", "regenerate", "export", "capture_view", "list_bodies"]) expect(by(n)).toContainEqual({ native: "tab", alias: "studio" });
    // Two different tabs in one call: no alias, the names keep their meanings.
    expect(by("insert_instance")).toEqual([]);
    expect(by("insert_subassembly")).toEqual([]);
    expect(by("cut_list")).toEqual([]); // takes both natively
  });

  it("print_check gives the same answer for tab and studio, and refuses two different values", async () => {
    const byStudio = await call("print_check", { document_id: docId, studio: "Component 1" });
    const byTab = await call("print_check", { document_id: docId, tab: "Component 1" });
    expect(byStudio.ok).toBe(true);
    expect(byTab).toEqual(byStudio);
    expect(await call("print_check", { document_id: docId, tab: "Component 1", studio: "Component 1" })).toMatchObject({ ok: true });
    const both = await call("print_check", { document_id: docId, tab: "Component 1", studio: "Other" });
    expect(both).toMatchObject({ ok: false, isError: true });
    expect(String(both.error)).toMatch(/studio and tab are the same argument/);
  });

  it("an engine tool takes studio for tab: it reads and saves in that Component", async () => {
    const list = await call("list_bodies", { document_id: docId, studio: "Component 1" });
    expect(list).toMatchObject({ ok: true, document: { tab: expect.any(String) } });
    const sk = await call("create_sketch", { document_id: docId, studio: "Component 1", plane: "top", entities: [{ type: "circle", id: "c", center: [100, 0], radius: 5, fixed: true }] });
    expect(sk).toMatchObject({ ok: true });
    expect((sk.document as { tab: string }).tab).toBe((list.document as { tab: string }).tab);
  });

  it("cut_list kind frame reads studio too (it used to read only tab)", async () => {
    const r = await call("cut_list", { document_id: docId, kind: "frame", studio: "Nope" });
    expect(r).toMatchObject({ ok: false });
    expect(String(r.error)).toMatch(/Nope/);
  });
});
