/** OpenSCAD tab: the code editor, Customizer and model (scad/ScadStudio.tsx), loaded when first opened. */
import { lazyTab } from "./lazyTab";
import type { ScadTabProps } from "./scad/ScadStudio";

export type { ScadTabProps };
export const ScadTab = lazyTab<ScadTabProps>(() => import("./scad/ScadStudio").then((m) => m.ScadStudio), "OpenSCAD file");
