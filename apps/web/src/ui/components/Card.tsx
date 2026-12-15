/**
 * Card: a raised surface for documents, samples and lessons (plan section
 * 2.5). The styles live in card.css so markup that cannot use the component
 * can use the classes: .ui-card, .ui-card-media, .ui-card-body,
 * .ui-card-title, .ui-card-meta, .ui-card-actions, and .ui-card-link, a
 * link or button that makes the whole card clickable while other buttons on
 * it stay separate targets.
 */
import type { HTMLAttributes } from "react";
import { cx } from "./cx";
import "./card.css";

export interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: "div" | "article" | "section" | "li";
  /** Hover lift for cards that open something (pair with a .ui-card-link inside). */
  interactive?: boolean;
  selected?: boolean;
  padding?: "none" | "sm" | "md";
}

export function Card({ as: Tag = "div", interactive, selected, padding = "md", className, ...rest }: CardProps) {
  return <Tag className={cx("ui-card", `ui-card--pad-${padding}`, interactive && "is-interactive", selected && "is-selected", className)} {...rest} />;
}
