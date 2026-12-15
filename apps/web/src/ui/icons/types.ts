import type { ComponentType, SVGProps } from "react";

/**
 * Props every icon accepts: Lucide icons (`lucide-react`) and `createCadIcon`
 * glyphs both satisfy them, so components take either through one type.
 * Plan section 2.4: 16, 20 or 24 px, `strokeWidth={1.75}` with
 * `absoluteStrokeWidth`, colour from `currentColor`.
 */
export interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number | string;
  strokeWidth?: number | string;
  absoluteStrokeWidth?: boolean;
}

export type IconComponent = ComponentType<IconProps>;
