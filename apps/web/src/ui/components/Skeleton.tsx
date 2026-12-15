/**
 * Skeleton placeholders that replace "Opening…" text while content loads
 * (plan section 2.3, motion rules). Hidden from assistive technology: mark
 * the loading region with aria-busy and give it a label instead.
 */
import type { CSSProperties, HTMLAttributes } from "react";
import { cx } from "./cx";
import "./Skeleton.css";

export interface SkeletonProps extends HTMLAttributes<HTMLSpanElement> {
  width?: number | string;
  height?: number | string;
  radius?: "xs" | "sm" | "md" | "lg" | "full";
  circle?: boolean;
}

const px = (v: number | string | undefined) => (typeof v === "number" ? `${v}px` : v);

export function Skeleton({ width, height, radius = "sm", circle, className, style, ...rest }: SkeletonProps) {
  const s: CSSProperties = { width: px(width), height: px(circle ? (height ?? width) : height), ...style };
  return <span aria-hidden="true" className={cx("ui-skeleton", `ui-skeleton--r-${circle ? "full" : radius}`, className)} style={s} {...rest} />;
}

export interface SkeletonTextProps {
  lines?: number;
  /** Width of the last line, so the block reads as a paragraph. */
  lastWidth?: string;
  className?: string;
}

export function SkeletonText({ lines = 3, lastWidth = "60%", className }: SkeletonTextProps) {
  return (
    <span aria-hidden="true" className={cx("ui-skeleton-text", className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className="ui-skeleton-line" width={i === lines - 1 && lines > 1 ? lastWidth : "100%"} />
      ))}
    </span>
  );
}
