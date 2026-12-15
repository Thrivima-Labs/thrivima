/**
 * Tabs inside panels (Code / Customizer, Conversation / Changes / 3D) on
 * Radix Tabs (D-11): arrow keys move between tabs, Home and End jump, and the
 * focused tab is shown at once. "underline" (default) for panel sections,
 * "pills" for compact switches. A trigger's accessible name is its label
 * (plus its count when one is shown).
 */
import * as RTabs from "@radix-ui/react-tabs";
import { forwardRef } from "react";
import type { IconComponent } from "../icons/types";
import { Badge } from "./Badge";
import { cx, ICON_STROKE } from "./cx";
import "./Tabs.css";

export type TabsProps = RTabs.TabsProps;

export const Tabs = /* @__PURE__ */ forwardRef<HTMLDivElement, TabsProps>(function Tabs({ className, ...rest }, ref) {
  return <RTabs.Root ref={ref} className={cx("ui-tabs", className)} {...rest} />;
});

export interface TabsListProps extends RTabs.TabsListProps {
  variant?: "underline" | "pills";
  /** "sm" 28 px rows with 12 px text, "md" (default) 32 px with 13 px. */
  size?: "sm" | "md";
  /** Tabs share the full width (two or three short labels). */
  fill?: boolean;
}

export const TabsList = /* @__PURE__ */ forwardRef<HTMLDivElement, TabsListProps>(function TabsList({ variant = "underline", size = "md", fill, className, ...rest }, ref) {
  return (
    <RTabs.List
      ref={ref}
      className={cx("ui-tabs-list", `ui-tabs-list--${variant}`, `ui-tabs-list--${size}`, fill && "is-fill", "ui-focus-inset", className)}
      {...rest}
    />
  );
});

export interface TabsTriggerProps extends RTabs.TabsTriggerProps {
  icon?: IconComponent;
  /** A count after the label ("Comments 3"); null or undefined hides it. */
  count?: number | null;
}

export const TabsTrigger = /* @__PURE__ */ forwardRef<HTMLButtonElement, TabsTriggerProps>(function TabsTrigger({ icon: Icon, count, className, children, ...rest }, ref) {
  return (
    <RTabs.Trigger ref={ref} className={cx("ui-tabs-trigger", className)} {...rest}>
      {Icon && <Icon size={16} {...ICON_STROKE} />}
      <span className="ui-tabs-label">{children}</span>
      {count != null && <Badge size="sm" className="ui-tabs-count">{count}</Badge>}
    </RTabs.Trigger>
  );
});

export type TabsContentProps = RTabs.TabsContentProps;

export const TabsContent = /* @__PURE__ */ forwardRef<HTMLDivElement, TabsContentProps>(function TabsContent({ className, ...rest }, ref) {
  return <RTabs.Content ref={ref} className={cx("ui-tabs-content", className)} {...rest} />;
});
