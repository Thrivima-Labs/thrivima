import { cloud } from "../cloud/registry";
import { useCallback, useEffect, useState } from "react";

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
