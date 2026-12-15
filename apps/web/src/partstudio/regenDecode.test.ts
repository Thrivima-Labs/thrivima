import { describe, expect, it } from "vitest";
import { f32, u32 } from "../api/http";
import { base64ToBytes, decodeRegen, decodeRegenText, handleDecodeRequest, isUnchanged, transferablesOf, type DecodedRegen } from "./regenDecode";
import { response, serverBody, unchanged } from "./regenFixtures";

const viaAtob = (s: string) => {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

describe("base64ToBytes", () => {
  it("matches atob for every length and with or without padding", () => {
    let seed = 7;
    for (let n = 0; n < 70; n++) {
      const bytes = new Uint8Array(n);
      for (let i = 0; i < n; i++) bytes[i] = seed = (seed * 1103515245 + 12345) & 255;
      let bin = "";
      for (const b of bytes) bin += String.fromCharCode(b);
      const s = btoa(bin);
      expect(base64ToBytes(s, false)).toEqual(viaAtob(s));
      expect(base64ToBytes(s.replace(/=+$/, ""), false)).toEqual(bytes);
      expect(base64ToBytes(s)).toEqual(bytes);
    }
  });

  it("gives a buffer of exactly the decoded size, so typed arrays view it without copying", () => {
    const b = base64ToBytes(btoa("\x00\x00\x80\x3f\x00\x00\x00\x40"), false);
    expect(b.buffer.byteLength).toBe(8);
    expect([...new Float32Array(b.buffer)]).toEqual([1, 2]);
  });
});

describe("decodeRegen", () => {
  it("decodes bodies as the main-thread decoder did before", () => {
    const s = serverBody("a", 3, "00000000000000aa");
    const d = decodeRegen(response([s]));
    const b = d.bodies[0];
    if (isUnchanged(b)) throw new Error("full body expected");
    expect(b.hash).toBe("00000000000000aa");
    expect(b.positions).toEqual(f32(s.positions));
    expect(b.normals).toEqual(f32(s.normals));
    expect(b.indices).toEqual(u32(s.indices));
    expect(b.edges).toEqual([{ ref: "edge:a:1", points: f32(s.edges[0].points) }, { ref: "edge:a:2", points: f32(s.edges[1].points), free: true }]);
    expect(b.faces).toEqual([{ ref: "face:a:1", start: 0, count: 3 }]);
    expect(b.faceInfo).toBe(s.faces);
    expect(b.lod?.indices).toEqual(u32(s.lod!.indices));
    expect(d.rest.curves?.[0].points).toEqual(new Float32Array([0, 1, 2, 3, 4, 5]));
    expect(d.rest.aliases).toEqual({ "face:a": "face:b" });
    expect(d.rest.timings?.features_reused).toBe(4);
  });

  it("keeps unchanged bodies as markers", () => {
    const d = decodeRegen(response([unchanged("a", "00000000000000aa")]));
    expect(d.bodies).toEqual([{ id: "a", name: "Part a", hash: "00000000000000aa", unchanged: true }]);
    // Only the response's curve is left to hand over.
    expect(transferablesOf(d)).toHaveLength(1);
  });

  it("lists every typed array's buffer once for the transfer", () => {
    const d = decodeRegen(response([serverBody("a", 1), serverBody("b", 2)]));
    // Per body: positions, normals, indices, two edges, three LOD arrays; plus one curve.
    expect(transferablesOf(d)).toHaveLength(2 * 8 + 1);
  });
});

describe("the decode worker", () => {
  it("returns what the main thread decodes, after the transfer", async () => {
    const text = JSON.stringify(response([serverBody("a", 1, "00000000000000aa"), unchanged("b", "00000000000000bb"), serverBody("c", 5)]));
    const main = decodeRegenText(text);
    const { reply, transfer } = await handleDecodeRequest({ id: 3, body: new Blob([text]) });
    // What postMessage does: a structured clone that moves the buffers instead of copying them.
    const received = structuredClone(reply, { transfer });
    expect(transfer.every((b) => b.byteLength === 0)).toBe(true);
    expect(received.ok).toBe(true);
    expect(received.id).toBe(3);
    expect((received as { result: DecodedRegen }).result).toEqual(main);
  });

  it("answers a bad body with its error instead of throwing", async () => {
    const { reply } = await handleDecodeRequest({ id: 4, body: new Blob(["{not json"]) });
    expect(reply.ok).toBe(false);
    expect(reply.id).toBe(4);
  });
});
