import { cloud } from "../cloud/registry";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

const ROUTE_EVENT = "graphicad:route-change";

/** Server-only full paths that must bypass an active Guest session and mount `ServerApp`. */
export function isServerOnlyPath(pathname: string): boolean {
  return pathname === "/reset-password" || Boolean(cloud.isServerOnlyPath?.(pathname));
}

/** Navigate to a hash route, resetting a cloud billing-return pathname back to `/` so `<SignedIn>` mounts normally. */
export function navigateHash(path: string): void {
  const target = `#/${path}`;
  if (cloud.isBillingReturnPath?.(window.location.pathname)) {
    window.history.replaceState(null, "", `/${target}`);
    window.dispatchEvent(new Event(ROUTE_EVENT));
    return;
  }
  window.location.hash = target;
}

/** Goes to `path` in place of the current address: one that Back must not return to. */
export function replaceHash(path: string): void {
  window.history.replaceState(window.history.state, "", `#/${path}`);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

const onHash = (f: () => void) => {
  window.addEventListener("hashchange", f);
  return () => window.removeEventListener("hashchange", f);
};
const routeText = () => window.location.hash.replace(/^#\/?/, "").split("?")[0];
/** Whether the address asks for `name` after its route (`#/share/<token>?copy`). */
export const askedFor = (name: string) => new URLSearchParams(window.location.hash.split("?")[1] ?? "").has(name);

/**
 * A page's form that has its place in the address, after the route: it shows while `?name` is there. So the phone's
 * Back closes it and nothing else, and a sign-in that leaves the site comes back to it. `back` is the form's own way
 * back; `drop` takes the wish away once it is done, so that Back and a reload don't ask again.
 */
export function useAsk(name: string): { asked: boolean; ask: () => void; back: () => void; drop: () => void } {
  const asked = useSyncExternalStore(onHash, () => askedFor(name));
  return useMemo(() => {
    const drop = () => replaceHash(routeText());
    return {
      asked,
      ask: () => {
        navigateHash(`${routeText()}?${name}`);
        // Told apart from an address they arrived on, which has no page of ours behind it to go back to.
        window.history.replaceState({ ...window.history.state, askedHere: true }, "");
      },
      back: () => ((window.history.state as { askedHere?: boolean } | null)?.askedHere ? window.history.back() : drop()),
      drop,
    };
  }, [asked, name]);
}

/**
 * Hash routes, so the app works from a static file server and deep links survive reloads.
 * A query after the path (`#/__ui?section=forms`) is not part of the route; pages read it themselves.
 */
export function useRoute(): [string[], (path: string) => void] {
  const parse = () => window.location.hash.replace(/^#\/?/, "").split("?")[0].split("/").filter(Boolean);
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => {
      // Plain `<a href="#/…">` clicks (e.g. Brand) or openHelp() from a cloud return path fire hashchange directly.
      if (cloud.isBillingReturnPath?.(window.location.pathname) && window.location.hash) {
        window.history.replaceState(null, "", `/${window.location.hash}`);
      }
      setRoute(parse());
    };
    window.addEventListener("hashchange", on);
    window.addEventListener(ROUTE_EVENT, on);
    return () => {
      window.removeEventListener("hashchange", on);
      window.removeEventListener(ROUTE_EVENT, on);
    };
  }, []);
  const go = useCallback((p: string) => navigateHash(p), []);
  return [route, go];
}
