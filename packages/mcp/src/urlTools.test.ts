import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ToolDef } from "@graphicad/ai-core";
import { readMemoryFile } from "./localFiles";
import type { Rest } from "./rest";
import { download, fileNameOf, isPublicAddress, rawLink, urlMcpTools } from "./urlTools";

const STEP = "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n";

let server: Server;
let base = "";
beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/part.step") return res.end(STEP);
    if (u.pathname === "/hop") return res.writeHead(302, { location: "/part.step" }).end();
    if (u.pathname === "/inward") return res.writeHead(302, { location: `http://[::1]:${(server.address() as AddressInfo).port}/part.step` }).end();
    if (u.pathname === "/named") return res.writeHead(200, { "content-disposition": 'attachment; filename="Bracket v2.stp"' }).end(STEP);
    if (u.pathname === "/blob") return res.end(STEP); // no extension in the link
    if (u.pathname === "/page.step") return res.writeHead(200, { "content-type": "text/html" }).end("<!DOCTYPE html><title>Sign in</title>");
    if (u.pathname === "/plate.dxf") return res.end("0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n");
    if (u.pathname === "/big.stl") return res.end(Buffer.alloc(4096));
    if (u.pathname === "/parts.zip") return res.end("PK\u0003\u0004");
    res.writeHead(404).end();
  });
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((go) => server.close(() => go())));

/** This machine stands in for the internet: its IPv4 loopback counts as public, any port is allowed. */
const here = { address: (ip: string) => ip === "127.0.0.1", port: () => true };

describe("which addresses a link may reach", () => {
  it("only public ones", () => {
    for (const ip of ["8.8.8.8", "140.82.112.3", "2606:4700::6810:84e5", "2a00:1450:4001:82a::200e"]) expect(isPublicAddress(ip), ip).toBe(true);
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.9", "172.31.255.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
      "::1", "::", "fe80::1", "fd00::5", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254", "64:ff9b::10.0.0.1", "2002:a00:1::", "2001:db8::1", "localhost", "metadata.google.internal"]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });
});

describe("links and names", () => {
  it("reads a GitHub file page as the raw file", () => {
    expect(rawLink(new URL("https://github.com/VoronDesign/Voron-2/blob/Voron2.4/CAD/Voron2.4r2.step")).href).toBe("https://raw.githubusercontent.com/VoronDesign/Voron-2/Voron2.4/CAD/Voron2.4r2.step");
    expect(rawLink(new URL("https://example.com/a/blob/b.step")).href).toBe("https://example.com/a/blob/b.step");
  });
  it("names the file from the server, else from the link", () => {
    expect(fileNameOf(new URL("https://x.org/dl?id=4"), "attachment; filename*=UTF-8''Gear%20%C3%A9.stl")).toBe("Gear é.stl");
    expect(fileNameOf(new URL("https://x.org/files/Base%20plate.step"))).toBe("Base plate.step");
    expect(fileNameOf(new URL("https://x.org/"), 'attachment; filename="../../etc/passwd"')).toBe("passwd");
  });
});

describe("download", () => {
  it("refuses this machine and private networks, by name or by number", async () => {
    await expect(download(`${base}/part.step`, { port: () => true })).rejects.toThrow(/private network/);
    await expect(download(base.replace("127.0.0.1", "localhost") + "/part.step", { port: () => true })).rejects.toThrow(/private network/);
    await expect(download(`${base}/part.step`)).rejects.toThrow(/port/);
    await expect(download("file:///etc/passwd")).rejects.toThrow(/http/);
    await expect(download("https://user:pw@example.com/a.step")).rejects.toThrow(/password/);
  });
  it("follows redirects, checking each one again", async () => {
    const got = await download(`${base}/hop`, here);
    expect(got.name).toBe("part.step");
    expect(new TextDecoder().decode(got.bytes)).toBe(STEP);
    await expect(download(`${base}/inward`, here)).rejects.toThrow(/private network/);
  });
  it("stops at the size limit", async () => {
    await expect(download(`${base}/big.stl`, { ...here, maxBytes: 1000 })).rejects.toThrow(/MB/);
  });
});

describe("import_url", () => {
  const uploads: string[] = [];
  const imports: { name: string; text: string; mode?: unknown }[] = [];
  const rest = { uploadBlob: async (_id: string, name: string, bytes: Uint8Array) => (uploads.push(name), { hash: "h".repeat(16), size: bytes.length, name, mime: "" }) } as unknown as Rest;
  const importFile: ToolDef = {
    name: "import_file",
    description: "",
    parameters: { type: "object", properties: { document_id: { type: "string" }, path: { type: "string" }, mode: { type: "string" } }, required: ["document_id", "path"] },
    async run(args) {
      const f = readMemoryFile(String(args.path))!;
      imports.push({ name: f.name, text: new TextDecoder().decode(f.bytes), mode: args.mode });
      return { ok: true, file: f.name };
    },
  };
  const tool = urlMcpTools(rest, [importFile], here)[0];
  const run = (url: string, more: Record<string, unknown> = {}) => tool.run({ document_id: "d1", url, ...more });

  it("imports a STEP from a link as import_file would, its options passed on", async () => {
    expect(await run(`${base}/named`, { mode: "part" })).toMatchObject({ ok: true, file: "Bracket v2.stp", from: `${base}/named` });
    expect(imports.at(-1)).toEqual({ name: "Bracket v2.stp", text: STEP, mode: "part" });
    expect(tool.parameters.properties).not.toHaveProperty("path");
  });
  it("knows a STEP by its content when the link has no file name", async () => {
    expect(await run(`${base}/blob`)).toMatchObject({ ok: true, file: "blob.step" });
  });
  it("stores a DXF, or anything with upload_only, and says what to do next", async () => {
    expect(await run(`${base}/plate.dxf`)).toMatchObject({ ok: true, file: "plate.dxf", next: expect.stringMatching(/insert_dxf_into_sketch/) });
    expect(await run(`${base}/part.step`, { upload_only: true })).toMatchObject({ ok: true, next: expect.stringMatching(/import_attachment/) });
    expect(uploads).toEqual(["plate.dxf", "part.step"]);
  });
  it("says why when the link is not a file it can take", async () => {
    expect(await run(`${base}/page.step`)).toMatchObject({ ok: false, error: expect.stringMatching(/web page/) });
    expect(await run(`${base}/parts.zip`)).toMatchObject({ ok: false, error: expect.stringMatching(/zip/) });
    expect(await run(`${base}/missing.step`)).toMatchObject({ ok: false, error: expect.stringMatching(/404/) });
  });
});
