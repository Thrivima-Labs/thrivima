/** Physics Simulation tab powered by MuJoCo 4.1 WASM (sim/SimStudio.tsx), loaded lazily on first open. */
import { lazyTab } from "./lazyTab";
import type { SimTabProps } from "./sim/SimStudio";

export type { SimTabProps };
export const SimTab = lazyTab<SimTabProps>(() => import("./sim/SimStudio").then((m) => m.SimStudio), "Simulation");
