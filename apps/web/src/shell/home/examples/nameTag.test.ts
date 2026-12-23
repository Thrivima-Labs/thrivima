/** The key ring tag's own name: what can be cut out, how it fits, and what counts as a name in the message box. */
import { beforeAll, describe, expect, it } from "vitest";
import { loadWasm } from "../../../ai/agent/fakeStudio";
import { NEXT_CHIPS } from "../../../ai/agent/simpleTalk";
import type { Document, Op, PartStudio, Tab } from "../../../doc/types";
import { local } from "../../../kernel/local";
import { exampleTab } from "./data";
import { asName, canCut, lengthOf, NAME_MAX, nameChange, nameOp, nameTagOf, tidyName } from "./nameTag";

const FS: string = "node:fs";
/** Each letter the kernel's font has, and its width in ems. */
async function kernelFont(): Promise<Map<number, number>> {
  const fs = (await import(/* @vite-ignore */ FS)) as { readFileSync(p: URL): Uint8Array };
  const bytes = fs.readFileSync(new URL("../../../../public/fonts/LiberationSans-Bold.ttf", import.meta.url));
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o: number) => d.getUint16(o), u32 = (o: number) => d.getUint32(o);
  const at: Record<string, number> = {};
  for (let i = 0; i < u16(4); i++) at[String.fromCharCode(...bytes.slice(12 + i * 16, 16 + i * 16))] = u32(20 + i * 16);
  const em = u16(at.head + 18), widths = u16(at.hhea + 34);
  const font = new Map<number, number>();
  for (let i = 0; i < u16(at.cmap + 2); i++) {
    const s = at.cmap + u32(at.cmap + 8 + i * 8);
    if (u16(s) !== 4) continue;
    const n = u16(s + 6);
    for (let k = 0; k < n; k += 2) {
      const end = u16(s + 14 + k), start = u16(s + 16 + n + k), delta = u16(s + 16 + 2 * n + k), here = s + 16 + 3 * n + k, off = u16(here);
      for (let c = start; c <= end && c < 0xffff; c++) {
        const g = off ? u16(here + off + 2 * (c - start)) : c;
        const glyph = off && !g ? 0 : (g + delta) & 0xffff;
        if (glyph) font.set(c, u16(at.hmtx + 4 * Math.min(glyph, widths - 1)) / em);
      }
    }
  }
  return font;
}

let tab: Tab;
let doc: Document;
beforeAll(async () => {
  await loadWasm();
  tab = await exampleTab("tag");
  doc = { id: "doc1", name: "Key ring tag", units: "mm", tabs: { [tab.id]: tab } };
});
const studio = (d: Document = doc) => d.tabs[tab.id].kind as PartStudio;
const tag = (d?: Document) => nameTagOf(tab.id, studio(d))!;
const named = (name: string, d: Document = doc) => local.docApply<Document, Op>(d, nameOp(tag(d), name).op);

describe("letters", () => {
  it("are taken only where the kernel's font has them, and are never wider than thought", async () => {
    const font = await kernelFont();
    expect(font.size).toBeGreaterThan(1000);
    const missing: string[] = [], wider: string[] = [];
    for (let c = 0x20; c < 0x3000; c++) {
      const s = String.fromCharCode(c);
      // As tidyName leaves it: other forms of a letter never reach the kernel.
      if (tidyName(s) !== s || !canCut(s)) continue;
      const real = font.get(c);
      if (real === undefined) missing.push(s);
      else if ((real / 0.72) * (1000 / 1024) > lengthOf(s) + 1e-9) wider.push(`${s} ${real.toFixed(3)}`);
    }
    expect(missing).toEqual([]);
    expect(wider).toEqual([]);
  });

  it("are not taken where it would cut out empty boxes", () => {
    for (const s of ["മീര", "मीरा", "ミーラ", "美拉", "みら", "Meera ❤"]) expect(canCut(s), s).toBe(false);
    for (const s of ["Meera", "Мира", "Zoë", "Nguyễn", "O'Brien", "Ａｎｎａ", "Ґанна", "Ștefan", "Room 12"]) expect(canCut(s), s).toBe(true);
  });
});

describe("a name on the tag", () => {
  it("is one change that its inverse takes back", () => {
    const { doc: after, inverse } = named("Meera");
    expect(studio(after).features.tag4.params).toMatchObject({ text: { t: "text", v: "Meera" }, x: { t: "expr", v: "5.5 mm" } });
    expect(studio(after).variables.width).toBe("60 mm");
    expect(local.docApply<Document, Op>(after, inverse).doc).toEqual(doc);
  });

  it("fits: letters get smaller first, and then the tag gets longer", () => {
    /** The letters' height the change asks for, mm. */
    const height = (d: Document) => {
      const [, k] = /^\(width - 17 mm\) \/ ([\d.]+)$/.exec(String(studio(d).features.tag4.params.size.v))!;
      return (tag(d).width - 17) / Number(k);
    };
    for (const [name, width] of [["Al", 60], ["Meera", 60], ["Alexander", 60], ["Thiruvananth", 0], ["WWWWWWWWWWWWWW", 0], ["ЩЩЩЩЩЩЩЩЩЩЩЩЩЩ", 0]] as const) {
      const now = named(name).doc;
      const h = height(now);
      expect(h, name).toBeGreaterThanOrEqual(5.99);
      expect(h, name).toBeLessThanOrEqual(10);
      expect(h * lengthOf(name), name).toBeLessThanOrEqual(tag(now).width - 17 + 0.01);
      if (width) expect(tag(now).width, name).toBe(width);
      else expect(tag(now).width, name).toBeGreaterThan(60);
    }
    expect(height(named("Meera").doc)).toBeGreaterThan(8);
    expect(nameOp(tag(), "Meera").grown).toBeNull();
    expect(nameOp(tag(), "Thiruvananth").grown).toBe(tag(named("Thiruvananth").doc).width);
  });

  it("goes over a name that is there, and on a tag that was changed", () => {
    const bigger = structuredClone(doc);
    studio(bigger).variables = { ...studio(bigger).variables, width: "9 cm", depth: "30 mm" };
    expect(tag(named("Mira", named("Meera", bigger).doc).doc)).toMatchObject({ says: "Mira", width: 90 });
  });

  it("is kept in the chat as a change of its own", () => {
    const { changes } = nameChange(doc, tag(), "Meera");
    expect(changes).toMatchObject({ title: "Name on the tag: Meera", featureIds: ["tag4"] });
    expect(changes.items.every((i) => i.verb !== "added")).toBe(true);
  });

  it("is for this tag alone", async () => {
    const pen = await exampleTab("pen");
    expect(nameTagOf(pen.id, pen.kind as PartStudio)).toBeNull();
    const plain = structuredClone(doc);
    delete studio(plain).features.tag4;
    expect(nameTagOf(tab.id, studio(plain))).toBeNull();
  });
});

describe("asName", () => {
  it("takes a name alone", () => {
    for (const s of ["Meera", "meera", " MEERA ", "Zoë", "Мира", "Anne-Marie", "Meera Nair", "Meera K.", "Rosa"]) expect(asName(s), s).toBe(s.trim());
  });
  it("leaves everything else to the Assistant", () => {
    for (const s of ["", "bigger", "Thicker", "Yes", "red", "make it blue", "Make bigger", "add a hole", "Meera please", "10 cm", "Meera?", "Bartholomewiana", "മീര", "Más", "Больше", "A Big Red Star"]) expect(asName(s), s).toBeNull();
    for (const c of NEXT_CHIPS) expect(asName(c.prompt)).toBeNull();
    expect(NAME_MAX).toBe(14);
  });
});
