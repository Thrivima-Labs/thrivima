/**
 * StatusBar and StatusItem (plan section 2.5): a 24 px footer with left,
 * centre and right slots. Items that can be acted on are buttons ("1 error ·
 * Show"), or menu buttons with a small chevron (the unit switch, "mm ▾").
 * Mark the one item whose text is the tab's state (`live`): it becomes the
 * role=status region screen readers follow, so keep changing numbers such as
 * timings out of it.
 */
import { ChevronDown } from "lucide-react";
import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";
import type { IconComponent } from "../icons/types";
import { Menu, type MenuItemsSource } from "./Menu";
import { StatusMark } from "./StatusDot";
import { Tooltip } from "./Tooltip";
import "./StatusBar.css";
import { cx } from "./cx";


export interface StatusBarProps {
  left?: ReactNode;
  center?: ReactNode;
  right?: ReactNode;
  className?: string;
  "aria-label"?: string;
}

export function StatusBar({ left, center, right, className, ...aria }: StatusBarProps) {
  return (
    <footer className={cx("ui-statusbar", className)} aria-label={aria["aria-label"] ?? "Status"}>
      <div className="ui-statusbar-slot ui-statusbar-left">{left}</div>
      <div className="ui-statusbar-slot ui-statusbar-center">{center}</div>
      <div className="ui-statusbar-slot ui-statusbar-right">{right}</div>
    </footer>
  );
}

export type StatusTone = "neutral" | "accent" | "success" | "warning" | "danger" | "busy";

export interface StatusItemProps {
  /** StatusDot's mark before the text, a shape per tone; "busy" is a spinning ring. Never the only signal: the text says it too. */
  tone?: StatusTone;
  icon?: IconComponent;
  children?: ReactNode;
  /** Makes the item a button. */
  onClick?: () => void;
  /** Makes the item a menu button with a small chevron, such as the unit switch ("mm ▾"); opens upwards. */
  menu?: MenuItemsSource;
  /** Tooltip text (and the shortcut chip, when given). */
  title?: string;
  shortcut?: string;
  /** The state text screen readers follow (role=status). One per bar. */
  live?: boolean;
  /** Tabular numbers for readouts that update in place. */
  numeric?: boolean;
  /** Secondary text colour (timings, units). */
  muted?: boolean;
  /** Accessible name when the visible text is not enough (an icon-only button). */
  "aria-label"?: string;
  className?: string;
}

/** A status bar button that forwards its ref, so it can be a Menu trigger with its tooltip still attached. */
const StatusAction = /* @__PURE__ */ forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { tip?: string; shortcut?: string }>(function StatusAction(
  { tip, shortcut, type = "button", ...rest },
  ref,
) {
  const button = <button ref={ref} type={type} {...rest} />;
  return tip ? <Tooltip content={tip} shortcut={shortcut} side="top">{button}</Tooltip> : button;
});

export function StatusItem({ tone, icon: Icon, children, onClick, menu, title, shortcut, live, numeric, muted, className, ...aria }: StatusItemProps) {
  const content = (
    <>
      {tone === "busy" ? <span className="ui-status-busy" aria-hidden="true" /> : tone ? <StatusMark tone={tone} /> : null}
      {Icon && <Icon className="ui-status-icon" size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />}
      {children != null && <span className="ui-status-text">{children}</span>}
    </>
  );
  const cls = cx("ui-status-item", (onClick || menu) && "is-action", numeric && "num", muted && "is-muted", className);
  if (menu) {
    return (
      <Menu
        trigger={
          <StatusAction className={cx(cls, "has-menu")} aria-label={aria["aria-label"]} tip={title} shortcut={shortcut}>
            {content}
            <ChevronDown className="ui-status-caret" size={12} strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
          </StatusAction>
        }
        items={menu}
        side="top"
        align="end"
        label={aria["aria-label"] ?? title}
      />
    );
  }
  let node = onClick ? (
    <button type="button" className={cls} aria-label={aria["aria-label"]} onClick={onClick}>
      {content}
    </button>
  ) : (
    // aria-label is not allowed on a plain span; only the status region takes a name.
    <span className={cls} aria-label={live ? aria["aria-label"] : undefined} role={live ? "status" : undefined}>
      {content}
    </span>
  );
  if (title) node = <Tooltip content={title} shortcut={shortcut} side="top">{node}</Tooltip>;
  // A button cannot also be the status region; wrap it.
  if (live && onClick) node = <span role="status" className="ui-status-live">{node}</span>;
  return node;
}

/** A hairline between status items. */
export function StatusDivider() {
  return <span className="ui-status-divider" aria-hidden="true" />;
}
