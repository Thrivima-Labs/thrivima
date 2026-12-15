/** Drawing tab: sheets, views and annotations (DrawingStudio.tsx), loaded when first opened. */
import { lazyTab } from "../tabs/lazyTab";
import type { DrawingTabProps } from "./DrawingStudio";

export type { Drawing, Sheet, SourceRef, ViewGeometry, ViewsProvider } from "./model";
export type { DrawingTabProps };
export const DrawingTab = lazyTab<DrawingTabProps>(() => import("./DrawingStudio").then((m) => m.DrawingStudio), "drawing");
