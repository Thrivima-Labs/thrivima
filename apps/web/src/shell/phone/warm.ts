/**
 * The design's screen, fetched and made ready while the person is still on the home. On a slow line its code is ten
 * seconds away and on a slow phone it takes seconds more to run; after "Make it" both were spent looking at nothing.
 *
 * Only on a phone's simple home, whose one purpose is to lead there, and only when the browser has nothing better to
 * do: a file or a few small ones at a time, so typing never waits for more than that. Where data is
 * dear (Data Saver, 2G) nothing is fetched before it is asked for.
 *
 * The order is that of the need after the tap: the card, the question to the model (a few KB each), the document's page,
 * its chat and the kernel.
 */
import { loadLocalKernel } from "../../kernel/local";
import { askSite, holdUp, lineOrWait } from "../../ui/lib/parts";
import { makingNow, subscribeMaking } from "./making";
import { loadMakingStage } from "./MakingHost";

interface Files {
  js: string[];
  css: string[];
}
type Warm = Record<"stage" | "ask" | "page" | "server" | "chat", Files>;

/** Whether data is counted here, or so slow that what is asked for must have the line to itself. */
export function sparesData(): boolean {
  const c = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !!c?.saveData || /2g$/.test(c?.effectiveType ?? "");
}

const idle = () => new Promise<void>((f) => void (window.requestIdleCallback ? window.requestIdleCallback(() => f(), { timeout: 500 }) : setTimeout(f, 50)));
/** One turn of work at a time: small files run together, a big one has its turn for itself. */
const TURN_MS = 24;

/** Fetches a file and runs nothing. False: it did not come. */
const fetchFile = (href: string, css: boolean) =>
  new Promise<boolean>((done) => {
    const link = document.createElement("link");
    link.rel = css ? "preload" : "modulepreload";
    if (css) link.as = "style";
    link.fetchPriority = "low";
    link.crossOrigin = "";
    link.href = href;
    link.onload = () => done(true);
    link.onerror = () => (link.remove(), done(false));
    document.head.append(link);
  });

/** What the build wrote into the page (vite.config.ts); null in development, where files are not chunks. */
function files(): Warm | null {
  try {
    return JSON.parse(document.getElementById("warm-files")?.textContent ?? "null") as Warm | null;
  } catch {
    return null;
  }
}

let begun = false;
/** All of it is here: the design's screen opens without internet, too. */
let here = false;
/** Something did not come: the line drops here, or a new version is out and the files of this one are gone. */
let missed = false;

/** Once per page load. `server`: designs are the server's here, and not this browser's. */
export async function warmDesign(server: boolean): Promise<void> {
  if (begun || sparesData()) return;
  begun = true;
  if (document.readyState !== "complete") await new Promise((f) => addEventListener("load", f, { once: true }));
  await idle();
  const list = files();
  const base = import.meta.env.BASE_URL;
  // What is here, by name: the chat is made of much the same files as the page, and a second round asks for the rest only.
  const fetched = new Set<string>();
  const started = new Set<string>();
  const run = async (files: string[]): Promise<boolean> => {
    let since = 0;
    for (const f of files) {
      if (started.has(f)) continue;
      if (performance.now() - since > TURN_MS) {
        await idle();
        since = performance.now();
      }
      try {
        await import(/* @vite-ignore */ base + f);
        started.add(f);
      } catch {
        return false;
      }
    }
    return true;
  };
  const get = async ({ js, css }: Files): Promise<boolean> => {
    const one = async (f: string, isCss: boolean) => fetched.has(f) || ((await fetchFile(base + f, isCss)) && !!fetched.add(f));
    return (await Promise.all([...js.map((f) => one(f, false)), ...css.map((f) => one(f, true))])).every(Boolean);
  };
  const all = async (list: Warm): Promise<boolean> => {
    // Fetching one group and running the one before it go on side by side.
    let ran = Promise.resolve(true);
    for (const name of ["stage", "ask", server ? "server" : "page", "chat"] as const) {
      if (!(await get(list[name]))) {
        await ran;
        return false;
      }
      ran = ran.then(async (ok) => {
        if (!ok || !(await run(list[name].js))) return false;
        if (name === "stage") await loadMakingStage();
        return true;
      });
    }
    return ran;
  };
  for (let n = 0; ; n++) {
    const code = !list || (await all(list));
    await idle();
    const kernel = code && (await loadLocalKernel().then(() => true, () => false));
    // In development nothing says which files there are.
    if (kernel) return void (here = !!list);
    missed = true;
    if (navigator.onLine && (await askSite()) === "new") return;
    await lineOrWait(n + 1);
  }
}

/** A page this young is of the version the server has. */
const YOUNG_MS = 90_000;

/**
 * Whether the design's screen will come. It is asked after the tap on "Make it" and before anything is made or paid
 * for: a request nobody can take an answer of costs its coins, and one of the day's two refunds. Everything is here as
 * a rule, or on its way over a line that works. After trouble the site is asked first, for as long as it takes, with
 * the card saying so. False: there is a new version, and only a reload leads to it.
 */
export async function screenWillCome(): Promise<boolean> {
  if (here || (!missed && navigator.onLine && performance.now() < YOUNG_MS)) return true;
  let through: (() => void) | null = null;
  let over = false;
  const ask = async (): Promise<boolean> => {
    for (let n = 0; ; n++) {
      const site = await askSite();
      if (over || site !== "silent") return site !== "new";
      through ??= holdUp();
      await lineOrWait(n);
    }
  };
  // Stopped meanwhile: nothing has to come, and the home is there again at once.
  let unwatch: () => void = () => undefined;
  const stopped = new Promise<true>((f) => (unwatch = subscribeMaking(() => void (makingNow() || f(true)))));
  try {
    return await Promise.race([ask(), stopped]);
  } finally {
    over = true;
    unwatch();
    (through as (() => void) | null)?.();
  }
}
