/** Manufacture tab (CAM), loaded when first opened: gc-cam's worker and the Component stay out of the first-load bundle. */
import { lazyTab } from "../tabs/lazyTab";
import type { CamTabProps } from "./CamStudio";

export type { CamTabProps };
export const CamTab = lazyTab<CamTabProps>(() => import("./CamStudio").then((m) => m.CamStudio), "Manufacture");
