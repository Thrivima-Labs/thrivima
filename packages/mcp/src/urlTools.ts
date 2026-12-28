/**
 * Files fetched from a link: `import_url` downloads a STEP, IGES or STL file (or a DXF) from a public web address and
 * imports it as import_file does. On the hosted endpoint an agent cannot hand over a file from its own machine; a link
 * it can give. The download runs on the server, so it is kept off the server's own network: every address a name
 * resolves to (and every redirect's) must be a public one, checked when the connection is made, so a name that
 * re-resolves between a check and the connect cannot point it inward.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { basename } from "node:path";
import type { JsonSchema, ToolDef, ToolResult } from "@graphicad/ai-core";
import { memoryFile } from "./localFiles";
import type { Rest } from "./rest";

const MB = 1 << 20;
/** The download is held in memory before it is sent on: big enough for a printer's whole assembly, small enough for a shared server. */
export const MAX_DOWNLOAD = 150 * MB;
const REDIRECTS = 5;
const TIMEOUT_MS = 120_000;
const IDLE_MS = 30_000;
/** Downloads at once in this process: each may hold MAX_DOWNLOAD. */
const AT_ONCE = 2;

const CAD = /\.(step|stp|p21|iges|igs|stl)$/i;
const DXF = /\.dxf$/i;

const v4 = (s: string): number[] | null => {
  const p = s.split(".").map(Number);
  return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null;
};

/** Whether `ip` is an address on the public internet: not loopback, private, link-local (cloud metadata), shared, multicast or reserved. */
export function isPublicAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const [a, b, c] = v4(ip)!;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
    if (a === 169 && b === 254) return false; // link-local, the cloud metadata server
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
    if ((a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return false; // documentation
    return true;
  }
  if (kind !== 6) return false;
  const s = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  // An IPv4 address written as IPv6 (mapped, or NAT64's well-known prefix) is judged as that IPv4 address.
  const tail = /^(?:::ffff:|::ffff:0:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) return isPublicAddress(tail[1]);
  const groups = expand6(s);
  if (!groups) return false;
  if (groups.every((g) => g === 0)) return false; // ::
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return false; // ::1
  if (groups.slice(0, 5).every((g) => g === 0) && (groups[5] === 0xffff || groups[5] === 0)) return false; // mapped / compatible, hex form
  if (groups[0] === 0x64 && groups[1] === 0xff9b) return false; // NAT64, hex form
  const g0 = groups[0];
  if ((g0 & 0xfe00) === 0xfc00) return false; // unique local
  if ((g0 & 0xffc0) === 0xfe80) return false; // link-local
  if ((g0 & 0xff00) === 0xff00) return false; // multicast
  if (g0 === 0x2001 && groups[1] === 0x0db8) return false; // documentation
  if (g0 === 0x2002) return false; // 6to4 wraps an IPv4 address that may be private
  return true;
}

function expand6(s: string): number[] | null {
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const part = (x: string) => (x ? x.split(":") : []);
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  // A dotted IPv4 tail fills the last two groups.
  const last = (tail.length ? tail : head).at(-1);
  const dotted = last && last.includes(".") ? v4(last) : null;
  if (last?.includes(".") && !dotted) return null;
  const list = dotted ? (tail.length ? tail : head) : null;
  if (list && dotted) list.splice(-1, 1, ((dotted[0] << 8) | dotted[1]).toString(16), ((dotted[2] << 8) | dotted[3]).toString(16));
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array<string>(fill).fill("0"), ...tail].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return all.length === 8 && all.every((n) => !Number.isNaN(n)) ? all : null;
}

/** A GitHub page for a file is read as the file itself (`/blob/` → raw.githubusercontent.com); other links are kept. */
export function rawLink(url: URL): URL {
  if (url.hostname === "github.com" || url.hostname === "www.github.com") {
    const m = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/.exec(url.pathname);
    if (m) return new URL(`https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`);
  }
  return url;
}

/** The file's name: the server's Content-Disposition, else the link's last path segment. */
export function fileNameOf(url: URL, disposition?: string): string {
  const star = disposition && /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(disposition);
  const plain = disposition && /filename\s*=\s*"?([^";]+)"?/.exec(disposition);
  let name = star ? safeDecode(star[1]) : plain ? plain[1] : safeDecode(url.pathname.split("/").filter(Boolean).at(-1) ?? "");
  name = basename(name.replace(/\\/g, "/")).trim();
  return name || "download";
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export interface DownloadPolicy {
  /** Which resolved addresses may be connected to (default: public ones only). */
  address?: (ip: string) => boolean;
  /** Which ports (default: 80 and 443). */
  port?: (port: number) => boolean;
  maxBytes?: number;
}

export interface Downloaded {
  name: string;
  bytes: Uint8Array;
  contentType: string;
  url: string;
}

let running = 0;

/** Downloads `link` under `policy`, following up to five redirects, each one checked like the first. */
export async function download(link: string, policy: DownloadPolicy = {}): Promise<Downloaded> {
  const allowAddress = policy.address ?? isPublicAddress;
  const allowPort = policy.port ?? ((p: number) => p === 80 || p === 443);
  const max = policy.maxBytes ?? MAX_DOWNLOAD;
  if (running >= AT_ONCE) throw new Error("Another download is running on this server; try again in a minute.");
  running++;
  try {
    let url = parseLink(link);
    for (let hop = 0; ; hop++) {
      const res = await open(url, allowAddress, allowPort);
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (hop >= REDIRECTS) throw new Error("The link redirects too many times.");
        url = parseLink(new URL(res.headers.location, url).href);
        continue;
      }
      if (status !== 200) {
        res.resume();
        throw new Error(`The link answered ${status}${status === 404 ? " (not found)" : status === 403 || status === 401 ? " (it needs a sign-in: give a public link)" : ""}.`);
      }
      const length = Number(res.headers["content-length"] ?? NaN);
      if (length > max) {
        res.destroy();
        throw new Error(`The file is ${Math.round(length / MB)} MB; links are read up to ${Math.round(max / MB)} MB.`);
      }
      const bytes = await readAll(res, max);
      return { name: fileNameOf(url, header(res, "content-disposition")), bytes, contentType: header(res, "content-type") ?? "", url: url.href };
    }
  } finally {
    running--;
  }
}

function parseLink(link: string): URL {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new Error(`${link} is not a web address.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http and https links are read.");
  if (url.username || url.password) throw new Error("Links with a user name or password in them are not read.");
  return rawLink(url);
}

const header = (res: IncomingMessage, name: string) => {
  const v = res.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

function open(url: URL, allowAddress: (ip: string) => boolean, allowPort: (p: number) => boolean): Promise<IncomingMessage> {
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (!allowPort(port)) return Promise.reject(new Error(`Links to port ${port} are not read (only 80 and 443).`));
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !allowAddress(host)) return Promise.reject(new Error("That address is on a private network; give a public link."));
  // Checked at connect time, on every address the name resolves to: no window between a check and the connection.
  const lookup: LookupFunction = (hostname, options, cb) => {
    dnsLookup(hostname, { all: true, family: (options as { family?: number }).family ?? 0 }, (err, addresses: LookupAddress[]) => {
      if (err) return cb(err, "", 0);
      if (!addresses.length || addresses.some((a) => !allowAddress(a.address))) {
        return cb(Object.assign(new Error("That address is on a private network; give a public link."), { code: "EPRIVATE" }), "", 0);
      }
      if ((options as { all?: boolean }).all) (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
      else cb(null, addresses[0].address, addresses[0].family);
    });
  };
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(url, { method: "GET", agent: false, lookup, headers: { "user-agent": "Thrivima-import/1", accept: "*/*", "accept-encoding": "identity" }, timeout: IDLE_MS }, resolve);
    const overall = setTimeout(() => req.destroy(new Error("The download took too long.")), TIMEOUT_MS);
    req.on("response", (res) => res.on("close", () => clearTimeout(overall)));
    req.on("timeout", () => req.destroy(new Error("The server behind the link stopped answering.")));
    req.on("error", (e: Error & { code?: string }) => {
      clearTimeout(overall);
      reject(e.code === "EPRIVATE" || e.message.startsWith("The ") ? e : new Error(`The link could not be read: ${e.message}`));
    });
    req.end();
  });
}

function readAll(res: IncomingMessage, max: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    res.on("data", (c: Buffer) => {
      n += c.length;
      if (n > max) {
        res.destroy();
        reject(new Error(`The file is larger than ${Math.round(max / MB)} MB, the most a link is read up to.`));
        return;
      }
      chunks.push(c);
    });
    res.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks, n))));
    res.on("error", (e) => reject(new Error(`The download broke off: ${e.message}`)));
  });
}

/** A web page where a file was expected (a site's page for the file, not the file). */
function looksLikePage(d: Downloaded): boolean {
  if (/^text\/html/i.test(d.contentType)) return true;
  const head = new TextDecoder().decode(d.bytes.subarray(0, 256)).trimStart().toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html");
}

/** `policy` is for tests, which download from this machine; the tool itself reads public links only. */
export function urlMcpTools(rest: Rest, tools: ToolDef[], policy?: DownloadPolicy): ToolDef[] {
  const importFile = tools.find((t) => t.name === "import_file");
  const { path: _path, ...importProps } = (importFile?.parameters.properties ?? {}) as Record<string, JsonSchema>;
  void _path;
  return [
    {
      name: "import_url",
      description:
        "Download a STEP, IGES or STL file from a public web link and import it exactly as import_file does (the same modes and options, one undoable change). Works on the hosted endpoint, where import_file cannot read your computer. A GitHub file page (github.com/…/blob/…) is read as its raw file. A DXF link, or upload_only, only stores the file in the document and returns its hash: then import_attachment, or insert_dxf_into_sketch with hash. Up to 150 MB; sign-in pages, zip files and links into private networks are refused.",
      parameters: {
        type: "object",
        properties: {
          ...importProps,
          url: { type: "string", minLength: 8, pattern: "^https?://", description: "Public http(s) link to the .step, .stp, .iges, .igs, .stl or .dxf file" },
          upload_only: { type: "boolean", description: "Store the file and return its hash without importing (default false)" },
        },
        required: ["document_id", "url"],
        additionalProperties: false,
      },
      example: { document_id: "<document_id>", url: "https://raw.githubusercontent.com/<owner>/<repo>/main/parts/bracket.step", mode: "part" },
      mutates: true,
      async run(args): Promise<ToolResult> {
        const { url, upload_only, ...opts } = args as { url: string; upload_only?: boolean; document_id: string } & Record<string, unknown>;
        let got: Downloaded;
        try {
          got = await download(url, policy);
        } catch (e) {
          return { ok: false, error: `${e instanceof Error ? e.message : String(e)} Nothing was saved.` };
        }
        if (looksLikePage(got)) return { ok: false, error: `${got.url} is a web page, not the file. Give the file's own download link (on GitHub, the Raw button's link). Nothing was saved.` };
        let name = got.name;
        if (!CAD.test(name) && !DXF.test(name)) {
          if (/\.zip$/i.test(name)) return { ok: false, error: `${name} is a zip archive: give a link to the .step, .stl or .dxf inside it. Nothing was saved.` };
          // A download link with no file name in it: the content says what it is.
          const head = new TextDecoder().decode(got.bytes.subarray(0, 80)).trimStart();
          if (head.startsWith("ISO-10303-21")) name = `${name.replace(/\.[^.]*$/, "")}.step`;
          else if (/^solid\s/i.test(head) || (got.bytes.length >= 84 && got.bytes.length === 84 + 50 * new DataView(got.bytes.buffer, got.bytes.byteOffset).getUint32(80, true))) name = `${name.replace(/\.[^.]*$/, "")}.stl`;
          else return { ok: false, error: `${name} is not a STEP, IGES, STL or DXF file. Nothing was saved.` };
        }
        if (upload_only || DXF.test(name)) {
          const up = await rest.uploadBlob(String(opts.document_id), name, got.bytes);
          return {
            ok: true,
            hash: up.hash,
            file: up.name,
            size_bytes: up.size,
            from: got.url,
            next: DXF.test(name) ? "insert_dxf_into_sketch with this hash and a sketch puts the drawing in." : "import_attachment with this hash imports it.",
          };
        }
        if (!importFile) return { ok: false, error: "import_file is not available." };
        const mem = memoryFile(name, got.bytes);
        try {
          return { ...(await importFile.run({ ...opts, path: mem.path })), from: got.url };
        } finally {
          mem.release();
        }
      },
    },
  ];
}
