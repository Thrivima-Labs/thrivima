import { useId } from "react";

/**
 * The Thrivima mark: an isometric block T, a slab with a notch over a stem
 * (scratch geometry: arms of length 100, slab and stem side a third of it).
 * The product is called Thrivima wherever people see it; the code keeps the
 * name GraphiCAD.
 */
const TOP = "M86.6 100 L173.21 50 L144.34 33.33 L70.73 75.83 L41.86 59.17 L115.47 16.67 L86.6 0 L0 50 Z";
const LEFT = "M0 50 L0 83.33 L57.74 116.67 L57.74 183.33 L86.6 200 L86.6 100 Z";
const RIGHT = "M86.6 100 L86.6 200 L115.47 183.33 L115.47 116.67 L173.21 83.33 L173.21 50 Z";

export function Logo({ size = 22 }: { size?: number }) {
  // Gradient ids must be unique: the mark can be on the page more than once.
  const id = useId().replace(/:/g, "");
  return (
    <svg width={Math.round(size * 0.866)} height={size} viewBox="0 0 173.21 200" aria-hidden>
      <defs>
        <linearGradient id={`${id}t`} gradientUnits="userSpaceOnUse" x1="0" y1="50" x2="173" y2="83">
          <stop offset="0" style={{ stopColor: "var(--brand-top-a)" }} />
          <stop offset="1" style={{ stopColor: "var(--brand-top-b)" }} />
        </linearGradient>
        <linearGradient id={`${id}l`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: "var(--brand-left-a)" }} />
          <stop offset="1" style={{ stopColor: "var(--brand-left-b)" }} />
        </linearGradient>
        <linearGradient id={`${id}r`} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" style={{ stopColor: "var(--brand-right-a)" }} />
          <stop offset="1" style={{ stopColor: "var(--brand-right-b)" }} />
        </linearGradient>
      </defs>
      <path d={LEFT} fill={`url(#${id}l)`} />
      <path d={RIGHT} fill={`url(#${id}r)`} />
      <path d={TOP} fill={`url(#${id}t)`} />
    </svg>
  );
}
