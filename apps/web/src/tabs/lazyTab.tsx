/**
 * The data tabs load when they are first opened, not with the app: none of
 * them is on the first screen, and the OpenSCAD editor and the mate tools are
 * large (plan section 5.1, first-load budget). Each tab module keeps its name
 * and props, so the document pages that mount them do not change.
 */
import { lazy, Suspense, type ComponentType } from "react";
import { Spinner } from "../ui";

export function lazyTab<P extends object>(load: () => Promise<ComponentType<P>>, label: string): ComponentType<P> {
  const Loaded = lazy(async () => ({ default: await load() }));
  function LazyTab(props: P) {
    return (
      <Suspense fallback={<TabLoading label={label} />}>
        <Loaded {...props} />
      </Suspense>
    );
  }
  LazyTab.displayName = `Lazy(${label})`;
  return LazyTab;
}

/** What shows for the moment a tab takes to load: a quiet spinner where the tab will be. */
function TabLoading({ label }: { label: string }) {
  return (
    <div className="dt-tab-loading">
      <Spinner size={24} label={`Loading ${label}`} />
    </div>
  );
}
