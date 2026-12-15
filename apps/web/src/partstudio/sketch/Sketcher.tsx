/**
 * The Sketcher (contract C3), as the Component mounts it. The session itself
 * (SketchSession.tsx: tools, annotations, readout, menus) loads on demand, so
 * none of it weighs on the first load; a sketch is never the first screen.
 */
import { lazy, Suspense, useState } from "react";
import { getActiveViewport } from "../../viewport/active";
import type { SketcherProps } from "./SketchSession";

export type { SketcherProps };

const SketchSession = lazy(() => import("./SketchSession"));

export function Sketcher(props: SketcherProps) {
  // The view to go back to when the sketch closes (C11). The host turns the
  // camera to the plane as it mounts the Sketcher, so this first render still
  // sees the view the user had, before the session has loaded.
  const [cameraBefore] = useState(() => getActiveViewport()?.getCamera() ?? null);
  return (
    <Suspense fallback={null}>
      <SketchSession {...props} cameraBefore={cameraBefore} />
    </Suspense>
  );
}
