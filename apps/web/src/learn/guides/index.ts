/**
 * The tracks' guides (in-depth reading: design rules, how-tos), one module
 * per track so tracks are written independently. Imported only by Learn's
 * pages (Learn, the Help panel, topic pages and search), which load lazily,
 * so long guides never reach the first load. The short general guides stay
 * in content.ts (the palette lists them).
 */
import { currentLanguage, phrase } from "../../i18n";
import { GUIDES as BASE, type Guide } from "../content";
import { GUIDES as sheetMetal } from "./sheet-metal";
import { GUIDES as cnc } from "./cnc";
import { GUIDES as solid } from "./solid";
import { GUIDES as patterns } from "./patterns";
import { GUIDES as surfaces } from "./surfaces";
import { GUIDES as assemblies } from "./assemblies";
import { GUIDES as drawings } from "./drawings";
import { GUIDES as projects } from "./projects";
import { GUIDES as versions } from "./versions";
import { GUIDES as mbd } from "./mbd";
import { GUIDES as sculpt } from "./sculpt";
import { GUIDES as capstone } from "./capstone";

export const TRACK_GUIDES: readonly Guide[] = [...sheetMetal, ...cnc, ...solid, ...patterns, ...surfaces, ...assemblies, ...drawings, ...projects, ...versions, ...mbd, ...sculpt, ...capstone];

/** Every guide: the general ones, then the tracks'. */
export const ALL_GUIDES: readonly Guide[] = [...BASE, ...TRACK_GUIDES];

export const guideById = (id: string): Guide | undefined => ALL_GUIDES.find((g) => g.id === id);

/** A guide's text: its own body, else public/learn/guides/<id>.md (served next to the app). */
export async function guideBody(id: string): Promise<string> {
  const g = guideById(id);
  // A body kept in code is English text: the phrasebook has its translation, if any (i18n/learn).
  if (g?.body) return phrase(g.body);
  // A translated guide is public/learn/guides/<language>/<id>.md; until one exists, the English.
  const lang = currentLanguage();
  if (lang !== "en") {
    const own = await fetchGuide(`${lang}/${id}`).catch(() => null);
    if (own) return own;
  }
  return fetchGuide(id);
}

async function fetchGuide(path: string): Promise<string> {
  const r = await fetch(`${import.meta.env.BASE_URL ?? "/"}learn/guides/${path.split("/").map(encodeURIComponent).join("/")}.md`);
  const t = r.ok ? await r.text() : "";
  // A missing file comes back as the app's index.html (the SPA fallback): that is not a guide.
  if (!t.trim() || /^\s*<!doctype html/i.test(t)) throw new Error(`guide ${path} not found`);
  return t;
}
