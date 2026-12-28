/**
 * Unit tests for interopMcpTools (export_glb, import_kicad_pcb, import_mesh,
 * import_autodesk, export_dwg) against a mocked InteropRest client.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { Document } from "@graphicad/ai-core";
import { interopMcpTools, type InteropRest } from "./interopTools";

interface RecordedCall {
  kind: "request" | "binary" | "uploadBlob";
  method?: string;
  path: string;
  body?: unknown;
  name?: string;
}

const calls: RecordedCall[] = [];

const sampleDoc: Document = {
  id: "d1",
  name: "RobotArm",
  tabs: {
    ps1: {
      id: "ps1",
      name: "Chassis",
      order: "V",
      kind: { type: "part_studio", variables: {}, features: {} },
    },
    drw1: {
      id: "drw1",
      name: "Sheet 1",
      order: "W",
      kind: { type: "drawing", sheets: [] } as unknown as Document["tabs"][string]["kind"],
    },
  },
};

const fakeRest: InteropRest = {
  async document(id) {
    return {
      id,
      name: "RobotArm",
      default_branch: "main",
      branches: [{ id: "b1", name: "main" }],
      role: "owner",
    };
  },
  async head(_id, branch) {
    return { id: "b1", name: branch, seq: 1, doc: sampleDoc };
  },
  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    calls.push({ kind: "request", method, path, body });
    if (path.endsWith("/electronics")) {
      return { ok: true, board: "Controller", connectors: 2, holes: 4 } as T;
    }
    if (path.endsWith("/import-mesh")) {
      return { ok: true, summary: { triangle_count: 12, watertight: true } } as T;
    }
    if (path.endsWith("/autodesk/convert")) {
      return { ok: true, format: "f3d", output_format: "step", part_count: 1 } as T;
    }
    return { ok: true } as T;
  },
  async binary(method, path, body) {
    calls.push({ kind: "binary", method, path, body });
    const fmt = (body as { format?: string } | undefined)?.format;
    if (fmt === "glb") {
      return { bytes: new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]), filename: "Chassis.glb", type: "model/gltf-binary" };
    }
    return { bytes: new Uint8Array([0x41, 0x43, 0x31, 0x30, 0x30, 0x39]), filename: "Sheet1.dwg", type: "application/acad" };
  },
  async uploadBlob(_id, name, bytes) {
    calls.push({ kind: "uploadBlob", path: "/blobs", name, body: bytes.byteLength });
    return { hash: `blake3-${name}`, size: bytes.byteLength, name, mime: "application/octet-stream" };
  },
};

const tools = new Map(interopMcpTools(fakeRest).map((t) => [t.name, t] as const));
const exec = (name: string, args: Record<string, unknown>) =>
  tools.get(name)!.run(args) as Promise<Record<string, unknown> & { ok: boolean }>;

beforeEach(() => {
  calls.length = 0;
});

describe("interopMcpTools", () => {
  it("registers all 5 interop tools with correct mutation flags", () => {
    expect([...tools.keys()].sort()).toEqual([
      "export_dwg",
      "export_glb",
      "import_autodesk",
      "import_kicad_pcb",
      "import_mesh",
    ]);
    expect(tools.get("export_glb")!.mutates).toBeFalsy();
    expect(tools.get("export_dwg")!.mutates).toBeFalsy();
    expect(tools.get("import_kicad_pcb")!.mutates).toBe(true);
    expect(tools.get("import_mesh")!.mutates).toBe(true);
    expect(tools.get("import_autodesk")!.mutates).toBe(true);
  });

  it("export_glb writes binary .glb to output_path or returns base64", async () => {
    const dir = mkdtempSync(join(tmpdir(), "interop-glb-"));
    const outPath = join(dir, "chassis.glb");
    const r = await exec("export_glb", { document_id: "d1", output_path: outPath, scale_to_meters: true });
    expect(r.ok).toBe(true);
    expect(r.tab_id).toBe("ps1");
    expect(r.bytes).toBe(8);
    expect(readFileSync(outPath).subarray(0, 4).toString("ascii")).toBe("glTF");

    const inline = await exec("export_glb", { document_id: "d1", tab: "Chassis" });
    expect(inline.ok).toBe(true);
    expect(typeof inline.content_base64).toBe("string");
  });

  it("import_kicad_pcb validates extension, uploads blob, and invokes electronics endpoint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "interop-kicad-"));
    const pcbPath = join(dir, "ctrl.kicad_pcb");
    writeFileSync(pcbPath, "(kicad_pcb (general (thickness 1.6)))");

    const r = await exec("import_kicad_pcb", { document_id: "d1", path: pcbPath, name: "Controller", dry_run: true });
    expect(r.ok).toBe(true);
    expect(r.blob_hash).toBe("blake3-ctrl.kicad_pcb");
    expect(calls.find((c) => c.path.endsWith("/electronics"))?.body).toEqual({
      action: "import_kicad_pcb",
      kicad_pcb: { hash: "blake3-ctrl.kicad_pcb", name: "ctrl.kicad_pcb" },
      name: "Controller",
      dry_run: true,
    });

    const bad = await exec("import_kicad_pcb", { document_id: "d1", path: join(dir, "wrong.dxf") });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/kicad_pcb/);
  });

  it("import_mesh uploads .obj/.3mf and calls /import-mesh", async () => {
    const dir = mkdtempSync(join(tmpdir(), "interop-mesh-"));
    const objPath = join(dir, "part.obj");
    writeFileSync(objPath, "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");

    const r = await exec("import_mesh", { document_id: "d1", path: objPath, unit: "in", tab: "ps1" });
    expect(r.ok).toBe(true);
    expect(r.format).toBe("obj");
    expect(calls.find((c) => c.path.endsWith("/import-mesh"))?.body).toEqual({
      blob_hash: "blake3-part.obj",
      filename: "part.obj",
      format: "obj",
      dry_run: false,
      tab_id: "ps1",
      unit: "in",
    });

    const bad = await exec("import_mesh", { document_id: "d1", path: join(dir, "model.step") });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/OBJ.*3MF/i);
  });

  it("import_autodesk validates extension and posts to /autodesk/convert", async () => {
    const dir = mkdtempSync(join(tmpdir(), "interop-adsk-"));
    const f3dPath = join(dir, "bracket.f3d");
    writeFileSync(f3dPath, "PK\x03\x04dummy");

    const r = await exec("import_autodesk", { document_id: "d1", path: f3dPath });
    expect(r.ok).toBe(true);
    expect(r.output_format).toBe("step");
    expect(calls.find((c) => c.path.endsWith("/autodesk/convert"))?.body).toEqual({
      blob_hash: "blake3-bracket.f3d",
      filename: "bracket.f3d",
    });

    const bad = await exec("import_autodesk", { document_id: "d1", path: join(dir, "not_adsk.stl") });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/Fusion.*Inventor/i);
  });

  it("export_dwg writes binary .dwg starting with AC1009", async () => {
    const dir = mkdtempSync(join(tmpdir(), "interop-dwg-"));
    const dwgPath = join(dir, "sheet1.dwg");
    const r = await exec("export_dwg", { document_id: "d1", output_path: dwgPath });
    expect(r.ok).toBe(true);
    expect(r.tab_id).toBe("drw1");
    expect(readFileSync(dwgPath).subarray(0, 6).toString("ascii")).toBe("AC1009");
  });
});
