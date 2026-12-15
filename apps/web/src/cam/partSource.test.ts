import { beforeEach, describe, expect, it, vi } from "vitest";

const evaluateMock = vi.fn();

vi.mock("../kernel/client", () => ({
  KernelClient: class {
    ready = Promise.resolve();
    evaluate = evaluateMock;
  },
}));

describe("scadMesh overrides and error cache eviction (5.38)", () => {
  beforeEach(() => {
    evaluateMock.mockReset();
  });

  it("passes Customizer overrides into evaluate() and caches separately per override set", async () => {
    const { scadMesh } = await import("./partSource");
    const makePart = (v: number) => ({
      ok: true,
      diagnostics: [],
      parts: [{ is2d: false, positions: new Float32Array([0, 0, 0, v, 0, 0, 0, v, 0]), indices: new Uint32Array([0, 1, 2]) }],
    });
    evaluateMock.mockResolvedValueOnce(makePart(10)).mockResolvedValueOnce(makePart(25));

    const m1 = await scadMesh("cube(w);", { w: 10 });
    const m1Again = await scadMesh("cube(w);", { w: 10 });
    const m2 = await scadMesh("cube(w);", { w: 25 });

    expect(evaluateMock).toHaveBeenCalledTimes(2);
    expect(evaluateMock).toHaveBeenNthCalledWith(1, "cube(w);", { w: 10 });
    expect(evaluateMock).toHaveBeenNthCalledWith(2, "cube(w);", { w: 25 });
    expect(m1.positions[3]).toBe(10);
    expect(m1Again).toBe(m1);
    expect(m2.positions[3]).toBe(25);
  });

  it("evicts rejected promises from scadCache so subsequent retries succeed", async () => {
    const { scadMesh } = await import("./partSource");
    evaluateMock
      .mockResolvedValueOnce({ ok: false, diagnostics: [{ message: "transient error" }], parts: [] })
      .mockResolvedValueOnce({
        ok: true,
        diagnostics: [],
        parts: [{ is2d: false, positions: new Float32Array([0, 0, 0, 5, 0, 0, 0, 5, 0]), indices: new Uint32Array([0, 1, 2]) }],
      });

    await expect(scadMesh("cube(size);", { size: 5 })).rejects.toThrow("transient error");
    const recovered = await scadMesh("cube(size);", { size: 5 });

    expect(evaluateMock).toHaveBeenCalledTimes(2);
    expect(recovered.positions[3]).toBe(5);
  });
});
