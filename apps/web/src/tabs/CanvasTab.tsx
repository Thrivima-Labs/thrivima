/** Free-space ideation Canvas tab, loaded lazily on first open. */
import { lazyTab } from "./lazyTab";
import type { CanvasTabProps } from "./canvas/CanvasStudio";

export type { CanvasTabProps };
export const CanvasTab = lazyTab<CanvasTabProps>(() => import("./canvas/CanvasStudio").then((m) => m.CanvasStudio), "Canvas");
