/** Parameter labels from the feature catalogue, which the wasm kernel provides. */
import { isLocalKernelReady } from "../kernel/local";
import { featureDef } from "../partstudio/catalog";
import { humanize, type ParamLabeler } from "./format";

/** "depth" of an extrude reads "Depth"; before the kernel has loaded, the key made readable. */
export const paramLabel: ParamLabeler = (kind, key) => {
  if (kind && isLocalKernelReady()) {
    try {
      const label = featureDef(kind)?.params.find((p) => p.key === key)?.label;
      if (label) return label;
    } catch {
      // A catalogue the kernel cannot produce leaves the readable key.
    }
  }
  return humanize(key);
};
