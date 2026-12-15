/**
 * Standard hardware (fasteners, spacers, pins, bearings) recognised from a
 * part's name, as imported files and supplier libraries name them:
 * "Pan Head Screw DIN EN ISO 7045 - M3 x 6 - H Steel 4.6 Plain",
 * "Hexagon Nut DIN 934 - M3 x 0.5 Steel 6 Plain",
 * "hexagonal_spacer_FF_M2.5_H06_HEX5_pass_through".
 *
 * Recognition is deliberately conservative: calling a printed bracket
 * "hardware" (and so purchased) is worse than missing a screw, which the user
 * can still mark by hand. A name counts when it has a fastener noun that is the
 * head of the name ("M3 nut trap" and "screw holder" are not hardware) backed
 * by a size, a standard or a qualifier ("hex nut", not just "nut"), or a
 * standard number known to be a fastener standard (DIN 912, ISO 4762…).
 *
 * Used by the BOM (Type column, default names, purchased by default) and by
 * the assembly (rigid groups, "Mark as hardware"); keep the signatures stable.
 */

export type HardwareKind = "screw" | "bolt" | "nut" | "washer" | "spacer" | "insert" | "pin" | "rivet" | "bearing" | "other";

export interface FastenerInfo {
  kind: HardwareKind;
  /** "M3 × 6", "M3", "#1-42 × 3/16″"; absent when the name has no size. */
  size?: string;
  /** The standard, ISO preferred when a name gives several: "ISO 7045", "DIN 934", "ANSI B18.6.4". */
  standard?: string;
  /** A short description for a BOM line: "M3 × 6 pan head screw". */
  label: string;
}

/** The BOM property that says a part is hardware (true) or a made part (false), overriding the name. */
export const HARDWARE_PROP = "hardware";

// ---------------------------------------------------------------- vocabulary

/** Fastener nouns, singular and plural, to their kind. */
const NOUNS: Record<string, HardwareKind> = {
  screw: "screw", screws: "screw", bolt: "bolt", bolts: "bolt", nut: "nut", nuts: "nut", locknut: "nut", nyloc: "nut", "t-nut": "nut",
  washer: "washer", washers: "washer", spacer: "spacer", spacers: "spacer", standoff: "spacer", standoffs: "spacer",
  insert: "insert", inserts: "insert", pin: "pin", pins: "pin", rivet: "rivet", rivets: "rivet", bearing: "bearing", bearings: "bearing",
  circlip: "other", circlips: "other",
};

/**
 * Words that, after the fastener noun, make the name something else: the
 * head of an English compound comes last, so "screw holder" is a holder and
 * "holder screw" a screw.
 */
const NOT_HARDWARE = new Set([
  "holder", "holders", "mount", "bracket", "housing", "plate", "cover", "case", "enclosure", "support", "base", "arm", "adapter", "adaptor",
  "block", "frame", "jig", "tool", "driver", "hole", "holes", "boss", "pocket", "slot", "trap", "cutout", "clearance", "template", "guide",
  "print", "printed", "body", "shell", "lid", "cap", "seat", "carrier", "retainer", "clip", "socket", "header", "connector", "pad", "footprint",
  "test", "gauge", "gage", "assembly", "sketch", "pattern", "feature", "cut",
]);

/**
 * Qualifiers that make a bare noun specific enough to count: "hex nut",
 * "dowel pin", "ball bearing". Ordered pairs for the label's wording.
 */
const QUALIFIERS: [RegExp, string][] = [
  [/\bsocket head cap\b|\bshcs\b/, "socket head cap"],
  [/\bbutton head\b|\bbhcs\b/, "button head"],
  [/\bpan head\b|\bpan\b/, "pan head"],
  [/\bcheese head\b/, "cheese head"],
  [/\bfillister head\b|\bfillister\b/, "fillister head"],
  [/\bcountersunk\b|\bflat head\b|\bcsk\b/, "countersunk"],
  [/\btruss head\b/, "truss head"],
  [/\bhex(?:agon(?:al)?)? (?:head|socket)\b/, "hex head"],
  [/\bsocket head\b/, "socket head"],
  [/\bheat[- ]?set\b|\bthreaded\b|\bknurled\b/, "threaded"],
  [/\bset\b|\bgrub\b/, "set"],
  [/\bshoulder\b/, "shoulder"],
  [/\bcarriage\b/, "carriage"],
  [/\bthumb\b/, "thumb"],
  [/\bwing\b/, "wing"],
  [/\bnyloc\b|\block(?:ing)?\b|\bself-locking\b/, "lock"],
  [/\bjam\b|\bthin\b/, "thin"],
  [/\bsquare\b/, "square"],
  [/\bflange[d]?\b/, "flange"],
  [/\bt-?slot\b|\bt-nut\b|\btee\b/, "T-slot"],
  [/\bacorn\b|\bdome\b/, "acorn"],
  [/\bhex(?:agon(?:al)?)?\b/, "hex"],
  [/\bspring\b|\bsplit\b/, "spring"],
  [/\bflat\b|\bplain washer\b/, "flat"],
  [/\bfender\b|\bpenny\b/, "fender"],
  [/\bdowel\b|\broll\b|\bcotter\b|\bclevis\b|\btaper\b/, "dowel"],
  [/\bpop\b|\bblind\b/, "blind"],
  [/\bself[- ]tapping\b|\btapping\b|\bthread[- ]forming\b/, "tapping"],
  [/\bwood\b/, "wood"],
  [/\bmachine\b/, "machine"],
  [/\b(?:deep groove )?ball\b|\bneedle\b|\broller\b|\bthrust\b|\blinear\b/, "ball"],
];

/**
 * Fastener standards by number, for names that give the standard but no
 * noun ("DIN 912 M4x10"). DIN and ISO numbers, ANSI/ASME B18 families.
 */
const STANDARDS: Record<string, [HardwareKind, string?]> = {
  "DIN 912": ["screw", "socket head cap"], "ISO 4762": ["screw", "socket head cap"],
  "DIN 933": ["screw", "hex head"], "ISO 4017": ["screw", "hex head"], "DIN 931": ["bolt", "hex head"], "ISO 4014": ["bolt", "hex head"],
  "DIN 7985": ["screw", "pan head"], "ISO 7045": ["screw", "pan head"], "DIN 7991": ["screw", "countersunk"], "ISO 10642": ["screw", "countersunk"],
  "DIN 965": ["screw", "countersunk"], "ISO 7046": ["screw", "countersunk"], "ISO 7380": ["screw", "button head"], "DIN 84": ["screw", "cheese head"],
  "ISO 1207": ["screw", "cheese head"], "DIN 85": ["screw", "pan head"], "ISO 1580": ["screw", "pan head"], "DIN 7981": ["screw", "tapping"],
  "ISO 7049": ["screw", "tapping"], "DIN 7982": ["screw", "tapping"], "ISO 7050": ["screw", "tapping"],
  "DIN 913": ["screw", "set"], "DIN 914": ["screw", "set"], "DIN 915": ["screw", "set"], "DIN 916": ["screw", "set"],
  "ISO 4026": ["screw", "set"], "ISO 4027": ["screw", "set"], "ISO 4028": ["screw", "set"], "ISO 4029": ["screw", "set"],
  "DIN 934": ["nut", "hex"], "ISO 4032": ["nut", "hex"], "DIN 555": ["nut", "hex"], "ISO 4034": ["nut", "hex"], "DIN 439": ["nut", "thin"],
  "ISO 4035": ["nut", "thin"], "DIN 985": ["nut", "lock"], "ISO 10511": ["nut", "lock"], "DIN 982": ["nut", "lock"], "ISO 7040": ["nut", "lock"],
  "DIN 562": ["nut", "square"], "DIN 557": ["nut", "square"], "DIN 1587": ["nut", "acorn"], "DIN 6923": ["nut", "flange"],
  "DIN 125": ["washer", "flat"], "ISO 7089": ["washer", "flat"], "ISO 7090": ["washer", "flat"], "DIN 433": ["washer", "flat"], "ISO 7092": ["washer", "flat"],
  "DIN 9021": ["washer", "fender"], "ISO 7093": ["washer", "fender"], "DIN 127": ["washer", "spring"], "DIN 6798": ["washer", "lock"],
  "DIN 6325": ["pin", "dowel"], "ISO 8734": ["pin", "dowel"], "DIN 7": ["pin", "dowel"], "ISO 2338": ["pin", "dowel"], "DIN 1481": ["pin", "spring"],
  "ISO 8752": ["pin", "spring"], "DIN 94": ["pin", "cotter"], "ISO 1234": ["pin", "cotter"], "DIN 7337": ["rivet", "blind"], "ISO 15983": ["rivet", "blind"],
  "DIN 471": ["other", "retaining ring"], "DIN 472": ["other", "retaining ring"], "DIN 6799": ["other", "retaining ring"], "DIN 625": ["bearing", "ball"],
};
const ANSI_FAMILIES: [RegExp, HardwareKind][] = [[/^B18\.(?:2\.2|6\.3)\b/, "nut"], [/^B18\.(?:21|22)\b/, "washer"], [/^B18\.(?:8)\b/, "pin"], [/^B18\./, "screw"]];

const STANDARD_RE = /\b(DIN(?: EN)?(?: ISO)?|ISO|ANSI|ASME|EN|JIS|GB(?:\/T)?|BS|UNI)[ -]?([A-Z]?\d+(?:\.\d+)*)\b/gi;

// ---------------------------------------------------------------- sizes

/** Coarse thread pitches, which a name may give after the diameter ("M3 x 0.5"). */
const isPitch = (diameter: number, v: number) => v <= Math.max(0.35, diameter * 0.3);
const num = (s: string) => Number(s.replace(",", "."));
const fmt = (v: number) => String(Number(v.toFixed(3)));

/** Inches as a fraction of 1/64 where they are one ("3/16″"), else decimals. */
function inches(v: number): string {
  const whole = Math.floor(v);
  const frac = v - whole;
  for (const d of [2, 4, 8, 16, 32, 64]) {
    const n = frac * d;
    if (Math.abs(n - Math.round(n)) < 1e-6) {
      const f = Math.round(n) ? `${Math.round(n)}/${d}` : "";
      return `${whole ? whole : ""}${whole && f ? "-" : ""}${f || (whole ? "" : "0")}″`;
    }
  }
  return `${fmt(v)}″`;
}

function metricSize(s: string, kind: HardwareKind | null): string | undefined {
  const m = /(?:^|[\s(])M(\d+(?:[.,]\d+)?)(?:\s*[x×*]\s*(\d+(?:[.,]\d+)?))?(?:\s*[x×*]\s*(\d+(?:[.,]\d+)?))?(?![\w.])/i.exec(s);
  if (!m) return undefined;
  const d = num(m[1]);
  if (!(d > 0 && d <= 64)) return undefined;
  const dia = `M${fmt(d)}`;
  // Nuts and washers are sized by thread alone; a second number is the pitch.
  if (kind === "nut" || kind === "washer" || kind === "insert") {
    return dia;
  }
  const rest = [m[2], m[3]].filter((x): x is string => !!x).map(num);
  let length = rest.length === 2 ? rest[1] : rest.length === 1 && !isPitch(d, rest[0]) ? rest[0] : undefined;
  // Spacers and inserts often give their length as H06 or L10.
  if (length == null && kind === "spacer") {
    const h = /(?:^|\s)[HL]0*(\d+(?:[.,]\d+)?)(?![\w.])/i.exec(s);
    if (h) length = num(h[1]);
  }
  return length != null && length > 0 ? `${dia} × ${fmt(length)}` : dia;
}

function imperialSize(s: string): string | undefined {
  // "#4-40 x 1/4", "1/4-20 x 1", "1-42 x 0.1875": a numbered or fractional size, then threads per inch.
  const m = /(?:^|\s)(#?\d{1,2}|\d\/\d{1,2})-(\d{2,3})(?:\s*[x×]\s*(\d+\/\d+|\d*\.\d+|\d+))?(?![\w-])/.exec(s);
  if (!m) return undefined;
  const sizeTxt = m[1].startsWith("#") || !m[1].includes("/") ? `#${m[1].replace("#", "")}` : m[1];
  const n = Number(m[1].replace("#", ""));
  if (!m[1].includes("/") && !(n >= 0 && n <= 14)) return undefined;
  const tpi = Number(m[2]);
  if (!(tpi >= 8 && tpi <= 120)) return undefined;
  let size = `${sizeTxt.includes("/") ? `${sizeTxt}″` : sizeTxt}-${tpi}`;
  if (m[3]) {
    const len = m[3].includes("/") ? m[3].split("/").map(Number).reduce((a, b) => a / b) : Number(m[3]);
    // check-ui-allow glyph-icon: the multiplication sign in a fastener size, text not an icon
    if (len > 0 && len < 40) size += ` × ${inches(len)}`;
  }
  return size;
}

// ---------------------------------------------------------------- recognition

function standardOf(name: string): { label?: string; known?: [HardwareKind, string?] } {
  const found: string[] = [];
  let known: [HardwareKind, string?] | undefined;
  for (const m of name.matchAll(STANDARD_RE)) {
    const body = m[1].toUpperCase();
    const no = m[2].toUpperCase();
    // "DIN EN ISO 7045" is ISO 7045 by another name; name it by the ISO number.
    const label = /ISO$/.test(body) ? `ISO ${no}` : `${body.split(" ")[0]} ${no}`;
    found.push(label);
    const family = body === "ANSI" || body === "ASME" ? ANSI_FAMILIES.find(([re]) => re.test(no)) : undefined;
    known ??= STANDARDS[label] ?? (family ? [family[1]] : undefined);
  }
  return { label: found.find((f) => f.startsWith("ISO ")) ?? found[0], known };
}

/**
 * What standard hardware a part's name describes, or null for an ordinary
 * part. See the module comment for what counts.
 */
export function fastenerInfo(name: string): FastenerInfo | null {
  if (!name) return null;
  // Underscores and repeated spaces are how CAD exports spell spaces.
  const text = name.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  if (!/[a-z]/i.test(text)) return null;
  const lower = text.toLowerCase();
  const words = lower.split(/[\s,;:()[\]/]+|\s-\s/).filter(Boolean);

  // The last fastener noun is the head of the name, unless a word after it is a different thing.
  let kind: HardwareKind | null = null;
  let at = -1;
  words.forEach((w, i) => {
    const k = NOUNS[w.replace(/[^a-z-]/g, "")];
    if (k) [kind, at] = [k, i];
  });
  if (kind && words.slice(at + 1).some((w) => NOT_HARDWARE.has(w.replace(/[^a-z]/g, "")))) return null;
  // Any of these anywhere means a model of a feature or a tool, not the part itself.
  if (kind && /\b(?:nut trap|screw hole|bolt hole|tap drill|counterbore|thread(?:ed)? hole)\b/.test(lower)) return null;

  const std = standardOf(text);
  if (!kind && std.known) kind = std.known[0];
  if (!kind) return null;

  const qualifier = QUALIFIERS.find(([re]) => re.test(lower))?.[1] ?? (std.known && std.known[0] === kind ? std.known[1] : undefined);
  // Bearings are sized by their designation: 608ZZ, 6202-2RS.
  const designation = kind === "bearing" ? /\b(\d{3,5}(?:-?2RS|-?RS|ZZ|-?2Z|-?Z)?)\b/i.exec(text)?.[1]?.toUpperCase() : undefined;
  const size = (kind === "bearing" ? designation : undefined) ?? metricSize(text, kind) ?? imperialSize(text);
  // A bare noun ("Nut", "Pin 2") is too weak to call a part purchased hardware.
  if (!size && !std.label && !qualifier) return null;
  // A pin or a bearing needs more than a size: "Pin M3" can be any shaft.
  if ((kind === "pin" || kind === "bearing" || kind === "insert") && !qualifier && !std.known && !(designation && /\D/.test(designation))) return null;

  const tapping = kind === "screw" && qualifier !== "tapping" && /\btapping\b/.test(lower) ? " tapping" : "";
  const noun = kind === "other" ? (std.known?.[1] ?? (/circlip/.test(lower) ? "circlip" : "fastener")) : kind;
  const qual = kind === "other" ? "" : qualifier ? `${qualifier}${tapping} ` : tapping.trim() ? "tapping " : "";
  const label = [size, `${qual}${noun}`].filter(Boolean).join(" ");
  const out: FastenerInfo = { kind, label: size ? label : label.charAt(0).toUpperCase() + label.slice(1) };
  if (size) out.size = size;
  if (std.label) out.standard = std.label;
  return out;
}

/**
 * Whether a part is hardware: its BOM property `hardware` (true or false, set
 * by "Mark as hardware" / "Mark as made part") wins; otherwise its name decides.
 */
export function isHardware(props: Record<string, unknown> | undefined, name: string): boolean {
  const own = props?.[HARDWARE_PROP];
  if (own === true || own === "true") return true;
  if (own === false || own === "false") return false;
  return fastenerInfo(name) != null;
}
