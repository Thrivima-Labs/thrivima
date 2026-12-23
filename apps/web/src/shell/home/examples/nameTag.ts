/**
 * The key ring tag's own name: typed into its card, or alone into the message box, it goes on the tag at once and
 * free, because it is one change to the text in the design and nothing the Assistant has to think about.
 *
 * The letters are cut out of the kernel's one typeface, Liberation Sans (gc-features regen/form.rs). It has Latin and
 * Cyrillic letters, and none for Malayalam, Hindi, Japanese or Chinese: those would come out as empty boxes.
 * nameTag.test.ts reads that font, so what is said here stays true of it.
 */
import { summarizeChanges, type ChangeSummary } from "../../../ai/agent/changes";
import type { Document, Op, PartStudio } from "../../../doc/types";
import { local } from "../../../kernel/local";
import { RESERVED } from "./nameWords";

/** Letters and spaces together. */
export const NAME_MAX = 14;
/** The features of tag.json: its outline, and its letters. */
const OUTLINE = "tag1", LETTERS = "tag4";
/** What the tag needs beside the letters, mm: the ring and the room round it on the left, a rim on the right. */
const BESIDE = 17;
/** The middle of what is left, from the middle of the tag: the ring stays 8 mm from its end however long the tag is. */
const MIDDLE = 5.5;
/** Lower than this, mm, and a printer runs the letters together: the tag gets longer instead. */
const LOWEST = 6;

/** As it is cut out: one form for each letter (a Japanese keyboard types "Ａ" for A), and single spaces. */
export const tidyName = (s: string): string => s.normalize("NFKC").replace(/\s+/g, " ").trim();

/** Latin with its accents (Vietnamese and Romanian too), and Russian, Ukrainian, Serbian and their neighbours. */
const LETTER = /[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u017EƠơƯưȘșȚț\u1EA0-\u1EF9\u0400-\u045FҐґ]/;
const OTHER = /[0-9 .,'’&!+-]/;
export const canCut = (name: string): boolean => [...tidyName(name)].every((c) => LETTER.test(c) || OTHER.test(c));

/** The widest a letter can be, in ems: groups, not each letter's own width, and never less than it. */
const GROUPS: readonly [number, string][] = [
  [0.34, "ftijlIı .,'’!-ІЇії"],
  [0.39, "r"],
  [0.56, "aceksvxyzJ0123456789асеухзтгѕј"],
  [0.98, "MWmwæœМЖФЪЫЂЋфъыюжмшщњћ"],
  [1.13, "ÆŒШЩЮЊЉљ"],
];
function widest(c: string): number {
  const own = GROUPS.find(([, l]) => l.includes(c)) ?? GROUPS.find(([, l]) => l.includes(c.normalize("NFD")[0]));
  // These four carry a mark beside the letter, not over it, and so do ơ and ư.
  if (own) return own[0] + (/[ľťŀĿ]/.test(c) ? 0.15 : 0);
  return (c === c.toLowerCase() && c !== "&" ? 0.65 : 0.79) + (/[ďĽƠơƯư]/.test(c) || c.normalize("NFD").includes("\u031B") ? 0.12 : 0);
}
/** How long the name is for each mm of letter height: the kernel's em is height / 0.72, and it steps 1000/1024 of a width. */
export const lengthOf = (name: string): number => ([...name].reduce((w, c) => w + widest(c), 0) / 0.72) * (1000 / 1024);

export interface NameTag {
  tab: string;
  /** What it says now. */
  says: string;
  /** mm. */
  width: number;
  depth: number;
}

const mm = (v: string | undefined): number | null => {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(mm|cm)?\s*$/.exec(v ?? "");
  return m ? Number(m[1]) * (m[2] === "cm" ? 10 : 1) : null;
};

/** The ready-made tag in this Component, whatever was done to it since; null when it is another design, or its letters are gone. */
export function nameTagOf(tab: string, ps: Pick<PartStudio, "features" | "variables"> | null | undefined): NameTag | null {
  const letters = ps?.features[LETTERS];
  const width = mm(ps?.variables.width), depth = mm(ps?.variables.depth);
  if (letters?.kind !== "wrap" || letters.suppressed || letters.params.text?.t !== "text" || ps?.features[OUTLINE]?.kind !== "sketch" || !width || !depth) return null;
  return { tab, says: letters.params.text.v, width, depth };
}

const round = (n: number, d: number) => Number(n.toFixed(d));

/** `name` on the tag, as one op: the text, letters low enough to fit, and a longer tag where they would be too low to print. */
export function nameOp(tag: NameTag, name: string): { op: Op; /** The tag's new length, mm, when it had to grow. */ grown: number | null } {
  const long = lengthOf(name);
  const need = Math.ceil(long * LOWEST + BESIDE);
  const width = Math.max(tag.width, need);
  const height = Math.min(tag.depth * 0.4, (width - BESIDE) / long);
  const set = (key: string, value: { t: "text" | "expr"; v: string }): Op => ({ op: "set_param", tab: tag.tab, feature: LETTERS, key, value });
  return {
    op: {
      op: "batch",
      ops: [
        ...(width > tag.width ? [{ op: "set_variable", tab: tag.tab, name: "width", expr: `${width} mm` } as Op] : []),
        set("text", { t: "text", v: name }),
        // Hung on the tag's length, as before: a tag made longer later gets bigger letters.
        set("size", { t: "expr", v: `(width - ${BESIDE} mm) / ${round((width - BESIDE) / height + 0.0005, 3)}` }),
        set("x", { t: "expr", v: `${MIDDLE} mm` }),
      ],
    },
    grown: width > tag.width ? width : null,
  };
}

/** The same with what the chat keeps of it, so that Undo there takes it back like any change. */
export function nameChange(doc: Document, tag: NameTag, name: string): { op: Op; grown: number | null; changes: ChangeSummary } {
  const { op, grown } = nameOp(tag, name);
  const after = local.docApply<Document, Op>(doc, op).doc;
  return { op, grown, changes: { ...summarizeChanges([op], doc, after, tag.tab), title: `Name on the tag: ${name}` } };
}

/**
 * The name in what was typed into the message box, or null when it is more than a name. A wrong guess costs nothing (the
 * button says "Put it on" before it is pressed), but it stands in the way of the Assistant, so it is a narrow one: one
 * word, or two or three that all start with a capital, and none that people use to ask for a change.
 */
export function asName(typed: string): string | null {
  const name = tidyName(typed);
  const words = name.split(" ");
  if (!name || name.length > NAME_MAX || words.length > 3 || !canCut(name)) return null;
  if (!words.every((w) => /^\p{L}[\p{L}'’-]*\.?$/u.test(w) && !RESERVED.has(w.toLowerCase().replace(/\.$/, "")))) return null;
  return words.length === 1 || words.every((w) => /^\p{Lu}/u.test(w)) ? name : null;
}
