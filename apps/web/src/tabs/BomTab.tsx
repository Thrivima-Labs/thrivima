/** Bill of materials tab (bom/BomStudio.tsx), loaded when first opened. */
import { lazyTab } from "./lazyTab";
import type { BomTabProps } from "./bom/BomStudio";

export type { BomTabProps };
export const BomTab = lazyTab<BomTabProps>(() => import("./bom/BomStudio").then((m) => m.BomStudio), "bill of materials");
