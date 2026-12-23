/**
 * The parts of the app that come after the first page (a design's screen, its chat, the kernel), asked for until they
 * are here.
 *
 * React's lazy() keeps a failed download for as long as the page lives. A line that dropped for a moment while the
 * home was still loading then left "This page didn't finish loading" behind, with the request already paid for. Here a
 * part that did not come is asked for again: at once when the line is back, and after short waits in between, because
 * a phone often says it is online when nothing gets through.
 *
 * A part can also be gone: a new version has been released, and the files of this one with it. The server answers for
 * a missing file as it does for a page, so the start page is asked which version it is. Then only a reload helps, once.
 */

/** Part of the app did not download: a lost connection or a new version, not a fault in what the person did. */
export const isLoadFailure = (e: unknown): boolean =>
  e instanceof Error && /dynamically imported module|unable to preload|importing a module script failed|loading chunk/i.test(e.message);

/** Between two tries (ms); the last one goes on for as long as it takes. */
const WAITS = [300, 1000, 2000, 4000, 8000, 15_000];
/** The site answers, has this version and yet the part does not come: after this many tries only a fresh page can help. */
const ANSWERED_TRIES = 4;

// ---------------------------------------------------------------- the line

let held = 0;
const watchers = new Set<() => void>();
const tell = () => {
  for (const w of [...watchers]) w();
};
/** Something here waits for the internet: `f`, false once it is through. */
export function holdUp(): () => void {
  held++;
  tell();
  let over = false;
  return () => {
    if (over) return;
    over = true;
    held--;
    tell();
  };
}
/** A part of the app is being asked for again. */
export const partsHeldUp = (): boolean => held > 0;
/** Nothing gets through: the phone says so, or a part did not come. */
export const lineLost = (): boolean => held > 0 || (typeof navigator !== "undefined" && navigator.onLine === false);
export function watchLine(f: () => void): () => void {
  watchers.add(f);
  addEventListener("online", f);
  addEventListener("offline", f);
  return () => {
    watchers.delete(f);
    removeEventListener("online", f);
    removeEventListener("offline", f);
  };
}

/** The wait before try `n`, or less: true if the line came back meanwhile. */
export const lineOrWait = (n: number): Promise<boolean> =>
  new Promise((done) => {
    const end = (back: boolean) => {
      clearTimeout(timer);
      removeEventListener("online", online);
      done(back);
    };
    const online = () => end(true);
    const timer = setTimeout(() => end(false), WAITS[Math.min(n, WAITS.length - 1)]);
    addEventListener("online", online);
  });

// ------------------------------------------------------------- the version

const ENTRY = /<script[^>]+type="module"[^>]+src="([^"]+)"/;
const ownEntry = () => document.querySelector('script[type="module"][src]')?.getAttribute("src") ?? null;

export type Site = "same" | "new" | "silent";
let asking: Promise<Site> | null = null;
/** Whether the site answers, and still has the version this page is of. */
export function askSite(): Promise<Site> {
  asking ??= (async (): Promise<Site> => {
    const quit = new AbortController();
    const timer = setTimeout(() => quit.abort(), 10_000);
    try {
      const r = await fetch(import.meta.env.BASE_URL, { cache: "no-store", signal: quit.signal });
      const entry = r.ok ? ENTRY.exec(await r.text())?.[1] : undefined;
      // No page of this app: a hotel's sign-in page, or a server that is starting.
      if (!entry) return "silent";
      return entry === ownEntry() ? "same" : "new";
    } catch {
      return "silent";
    } finally {
      clearTimeout(timer);
      asking = null;
    }
  })();
  return asking;
}

const RENEWED = "graphicad.renewed";
/** Reloads the page, once for each version and reason: false if that has been tried. */
export function renewPage(why: Site): boolean {
  const mark = `${why} ${ownEntry()}`;
  try {
    // Without a note of it the page could reload for ever.
    if (sessionStorage.getItem(RENEWED) === mark) return false;
    sessionStorage.setItem(RENEWED, mark);
  } catch {
    return false;
  }
  location.reload();
  return true;
}

// ------------------------------------------------------------ the parts

/** Style sheets that did not come. The loader of a part takes them for fetched the next time, and the part would stand there bare. */
const bare = new Set<HTMLLinkElement>();
if (typeof document !== "undefined") {
  document.addEventListener(
    "error",
    (e) => {
      const l = e.target;
      if (l instanceof HTMLLinkElement && l.rel === "stylesheet") bare.add(l);
    },
    true,
  );
}
let dressing: Promise<unknown> | null = null;
/** Fetches them again, each into its own place: the order of the sheets decides which rule wins. */
const dress = (): Promise<unknown> =>
  (dressing ??= Promise.all(
    [...bare].map(
      (old) =>
        new Promise<void>((done, fail) => {
          bare.delete(old);
          if (!old.isConnected) return done();
          const link = old.cloneNode() as HTMLLinkElement;
          link.onload = () => done();
          // The listener above has noted the new one by then.
          link.onerror = () => fail(new Error(`Unable to preload CSS for ${link.href}`));
          old.replaceWith(link);
        }),
    ),
  ).finally(() => (dressing = null)));

export interface PartOptions {
  /** Every failure is one of the line (the kernel's binary says it in words of its own). */
  any?: boolean;
  /** Nobody waits for it yet: it says nothing of the line, and never reloads the page. */
  ahead?: boolean;
}

/** `load`, for lazy() and the like: asked again until it is here. Fails only for a fault in the part, or if it is gone for good. */
export function part<T>(load: () => Promise<T>, { any = false, ahead = false }: PartOptions = {}): () => Promise<T> {
  let going: Promise<T> | null = null;
  const run = async (): Promise<T> => {
    let through: (() => void) | null = null;
    let answered = 0;
    let wait = 0;
    try {
      for (let again = false; ; again = true) {
        try {
          if (again) await dress();
          return await load();
        } catch (e) {
          if (!any && !isLoadFailure(e)) throw e;
          // The first hiccup is over before anyone has read a word about it.
          if (!ahead && (again || !navigator.onLine)) through ??= holdUp();
          if (again && navigator.onLine) {
            const site = await askSite();
            if (site === "same") answered++;
            if (site === "new" || answered >= ANSWERED_TRIES) {
              if (ahead || !renewPage(site)) throw e;
              // The page is on its way out: whoever waits sees no failure any more.
              return await new Promise<T>(() => undefined);
            }
          }
          wait = (await lineOrWait(wait)) ? 0 : wait + 1;
        }
      }
    } finally {
      through?.();
    }
  };
  return () => {
    going ??= run().catch((e: unknown) => {
      going = null;
      throw e;
    });
    return going;
  };
}
