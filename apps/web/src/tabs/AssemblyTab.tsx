/** Assembly tab: instances of Component parts positioned by mates (assembly/AssemblyStudio.tsx), loaded when first opened. */
import { lazyTab } from "./lazyTab";
import type { AssemblyTabProps } from "./assembly/AssemblyStudio";

export type { AssemblyTabProps };
export const AssemblyTab = lazyTab<AssemblyTabProps>(() => import("./assembly/AssemblyStudio").then((m) => m.AssemblyStudio), "Assembly");
