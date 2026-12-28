/**
 * The everyday tool list (tiers.ts): what it lists and how small it is, and
 * that every other tool is still found, described and run through the same
 * checked path, over the MCP server with mocked REST.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { loadKernel } from "./kernel";
import { mockServer } from "./mockServer";
import { Rest } from "./rest";
import { createServer, INSTRUCTIONS } from "./server";
import { EVERYDAY_INSTRUCTIONS, everydayTools, MCP_CORE, SEARCH_TOOL } from "./tiers";
import { buildTools, type McpTools } from "./tools";

let all: McpTools;
let client: Client;
let docId: string;

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0].text;
  return { isError: !!r.isError, ...(JSON.parse(text) as Record<string, unknown>) } as Record<string, unknown> & { ok: boolean; isError: boolean };
}

beforeAll(async () => {
  loadKernel();
  const mock = mockServer();
  all = buildTools(new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch }));
  const server = createServer({ url: "http://gc.test", token: "gcp_test" }, everydayTools(all), INSTRUCTIONS + EVERYDAY_INSTRUCTIONS);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  docId = ((await call("create_document", { name: "Everyday" })).document as { id: string }).id;
});

describe("everyday tool list", () => {
  it("lists the core tools and the three that reach the rest, at a fraction of the full list", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of MCP_CORE) expect(names, n).toContain(n);
    expect(names).toEqual(expect.arrayContaining([SEARCH_TOOL, "tool_schema", "use_tool"]));
    expect(names).toHaveLength(MCP_CORE.size + 3);
    const size = (xs: { name: string; description?: string; inputSchema?: unknown }[]) => JSON.stringify(xs.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }))).length;
    const full = JSON.stringify(all.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }))).length;
    // The point of the mode: what a client resends on every step. 100 KB is ~25k tokens, under any long-prompt price tier.
    expect(size(tools)).toBeLessThan(100_000);
    expect(size(tools)).toBeLessThan(full / 6);
  });

  it("lists the same bytes every time, so a provider's prompt cache can serve the list", async () => {
    const again = everydayTools(all).tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters }));
    const { tools } = await client.listTools();
    expect(JSON.stringify(tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })))).toBe(JSON.stringify(again));
  });

  it("says once, in the instructions, what every listed tool used to repeat", async () => {
    const { tools } = await client.listTools();
    const text = JSON.stringify(tools);
    expect(text).not.toContain("Saved straight to the document");
    expect(text).not.toContain("The rebuild is checked before the change is kept");
    expect(text).not.toContain("Same as tab");
    expect(client.getInstructions()).toContain("Every change is rebuilt and checked before it is saved");
    expect(client.getInstructions()).toContain("use_tool");
  });

  it("search_tools finds an unlisted tool by what it does and shows its own parameters", async () => {
    const r = await call(SEARCH_TOOL, { query: "sheet metal flanges" });
    expect(r.ok).toBe(true);
    const lines = r.tools as string[];
    const flange = lines.find((l) => l.startsWith("add_flange("));
    expect(flange).toBeDefined();
    expect(flange).toContain("edges");
    expect(flange).not.toContain("document_id");
    expect((await call(SEARCH_TOOL, { query: "extrude" })).tools).toEqual(expect.arrayContaining([expect.stringContaining("(listed: call it directly)")]));
    expect((await call(SEARCH_TOOL, { query: "sculpt car hood crown bulge organic" })).tools).toEqual(expect.arrayContaining([expect.stringContaining("deform(")]));
    expect((await call(SEARCH_TOOL, { query: "class a boundary surface patch" })).tools).toEqual(expect.arrayContaining([expect.stringContaining("add_boundary_surface(")]));
    expect((await call(SEARCH_TOOL, { query: "trace reference photo blueprint" })).tools).toEqual(expect.arrayContaining([expect.stringContaining("add_canvas(")]));
    expect((await call(SEARCH_TOOL, { query: "zzzz" })).ok).toBe(false);
  });

  it("exposes reusable MCP workflow prompts without adding tool-list tokens", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(expect.arrayContaining(["design_from_reference_image", "sculpt_organic_form", "surface_freeform_body"]));
    const p = await client.getPrompt({ name: "design_from_reference_image", arguments: { subject: "Mini Cooper", length_mm: "3050" } });
    const text = (p.messages[0].content as { type: string; text: string }).text;
    expect(text).toContain("Mini Cooper");
    expect(text).toContain("3050");
    expect(text).toContain("deform");
    expect(text).toContain("add_loft");
    expect(text).toContain("capture_view");
  });

  it("tool_schema gives an unlisted tool's full parameters, and the full create_sketch", async () => {
    const r = await call("tool_schema", { names: ["add_flange", "create_sketch"] });
    expect(r.ok).toBe(true);
    const tools = r.tools as { name: string; parameters: { properties: Record<string, unknown> } }[];
    expect(tools.map((t) => t.name)).toEqual(["add_flange", "create_sketch"]);
    expect(tools[0].parameters.properties).toHaveProperty("edges");
    const listed = (await client.listTools()).tools.find((t) => t.name === "create_sketch")!;
    expect(JSON.stringify(tools[1].parameters).length).toBeGreaterThan(JSON.stringify(listed.inputSchema).length * 2);
  });

  it("answers the spellings agents guessed in the benchmark", async () => {
    // tool_schema's names as `tools`, and one name as text.
    expect(((await call("tool_schema", { tools: ["add_flange"] })).tools as unknown[]).length).toBe(1);
    expect(((await call("tool_schema", { name: "add_flange" })).tools as unknown[]).length).toBe(1);
    // A basic shape or constraint asked of sketch_vocabulary gives its fields, not "not a topic".
    const poly = await call("sketch_vocabulary", { topic: "polyline" });
    expect(poly.ok).toBe(true);
    expect((poly.fields as string[])[0]).toMatch(/^polyline: points \[closed\]/);
    expect((await call("sketch_vocabulary", { topic: "horizontal_distance" })).ok).toBe(true);
    expect((await call("sketch_vocabulary", { topic: "constraints" })).ok).toBe(true);
    expect((await call("sketch_vocabulary", { topic: "no_such_shape" })).ok).toBe(false);
  });

  it("use_tool runs an unlisted tool through the same checks, and a call by its own name is served too", async () => {
    const viaUse = await call("use_tool", { name: "list_variables", arguments: { document_id: docId } });
    expect(viaUse.ok).toBe(true);
    // The Assistant's form, arguments as JSON text, is accepted too.
    expect((await call("use_tool", { name: "list_variables", arguments: JSON.stringify({ document_id: docId }) })).ok).toBe(true);
    const direct = await call("list_variables", { document_id: docId });
    expect(direct.ok).toBe(true);
    const misfit = await call("use_tool", { name: "add_flange", arguments: JSON.stringify({ document_id: docId, lenght: 3 }) });
    expect(misfit.ok).toBe(false);
    expect(String(misfit.error)).toContain("lenght");
    // The parameters come back with the first misfit, so the next call fits.
    expect(misfit.parameters).toBeDefined();
    const again = await call("use_tool", { name: "add_flange", arguments: JSON.stringify({ document_id: docId, lenght: 3 }) });
    expect(again.parameters).toBeUndefined();
    expect((await call("use_tool", { name: "use_tool", arguments: "{}" })).ok).toBe(false);
  });

  it("a listed tool works as before: a sketch and an extrude", async () => {
    const sk = await call("create_sketch", { document_id: docId, plane: "plane:top", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] });
    expect(sk.ok).toBe(true);
    const ex = await call("add_extrude", { document_id: docId, profiles: [(sk.regions as { ref: string }[])[0].ref], depth: 10 });
    expect(ex.ok).toBe(true);
  });

  it("search_tools discovers direct-edit, defeaturing, draft, and whole-solid offset tools", async () => {
    const def = await call(SEARCH_TOOL, { query: "defeature remove fillet", include_schema: true });
    expect(def.ok).toBe(true);
    expect(def.tools).toEqual(expect.arrayContaining([expect.stringContaining("add_delete_face(")]));

    const draft = await call(SEARCH_TOOL, { query: "molding draft taper" });
    expect(draft.ok).toBe(true);
    expect(draft.tools).toEqual(expect.arrayContaining([expect.stringContaining("add_draft(")]));

    const off = await call(SEARCH_TOOL, { query: "grow shrink solid offset" });
    expect(off.ok).toBe(true);
    expect(off.tools).toEqual(expect.arrayContaining([expect.stringContaining("add_offset("), expect.stringContaining("add_offset_face(")]));

    const dom = await call(SEARCH_TOOL, { domain: "direct", limit: 15 });
    expect(dom.ok).toBe(true);
    expect(dom.tools).toEqual(
      expect.arrayContaining([
        expect.stringContaining("add_delete_face("),
        expect.stringContaining("add_offset_face("),
        expect.stringContaining("add_move_face("),
        expect.stringContaining("add_offset("),
        expect.stringContaining("add_draft("),
      ]),
    );
  });

  it("search_tools discovers verify_geometry for watertightness, manifold, brep health and betti queries", async () => {
    for (const query of ["verify brep watertight manifold", "betti topology cavity genus", "check solid health open edges"]) {
      const r = await call(SEARCH_TOOL, { query, include_schema: true });
      expect(r.ok, query).toBe(true);
      expect(r.tools, query).toEqual(expect.arrayContaining([expect.stringContaining("verify_geometry(")]));
    }
  });

  it("search_tools discovers add_height_field_slab, add_full_round, and add_face_fillet", async () => {
    const hf = await call(SEARCH_TOOL, { query: "height field slab terrain relief grid", include_schema: true });
    expect(hf.ok).toBe(true);
    expect(hf.tools).toEqual(expect.arrayContaining([expect.stringContaining("add_height_field_slab(")]));

    const fr = await call(SEARCH_TOOL, { query: "full round fillet rib top tangent", include_schema: true });
    expect(fr.ok).toBe(true);
    expect(fr.tools).toEqual(expect.arrayContaining([expect.stringContaining("add_full_round(")]));

    const ff = await call(SEARCH_TOOL, { query: "face fillet rolling ball across chamfer", include_schema: true });
    expect(ff.ok).toBe(true);
    expect(ff.tools).toEqual(expect.arrayContaining([expect.stringContaining("add_face_fillet(")]));
  });
});
