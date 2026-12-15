/**
 * Avatar and AvatarStack: a person as initials on their presence colour
 * (plan section 2.5). The colour comes from the server as data, normally one
 * of --presence-1 to --presence-8 (tokens.css), never a status colour. The
 * disc is a tint of it under --text, so the initials stay readable whatever
 * colour a person gets, and a ring in the full colour matches their cursor in
 * the viewport. `following` adds an outer ring. A tooltip shows the name and,
 * when given, what the person is doing ("Component 1"). 20 px avatars show
 * one initial: two do not fit at the smallest text size.
 */
import { Eye } from "lucide-react";
import { type CSSProperties, forwardRef, type HTMLAttributes, type MouseEvent, type Ref } from "react";
import { cx, ICON_STROKE } from "./cx";
import { Tooltip } from "./Tooltip";
import "./Avatar.css";

export type AvatarSize = 20 | 24 | 28 | 32 | 40;

export interface AvatarProps extends Omit<HTMLAttributes<HTMLElement>, "color" | "title"> {
  name: string;
  /** Presence colour, any CSS colour. Without one the avatar is neutral. */
  color?: string;
  size?: AvatarSize;
  following?: boolean;
  /** Tooltip text; defaults to the name. */
  title?: string;
  /** Makes the avatar a button (its name is the person's name; `following` becomes aria-pressed). */
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
}

/** "Ana López" gives "AL", "ana" gives "A", "hello@example.com" gives "H". */
export function initials(name: string): string {
  const local = name.includes("@") ? name.slice(0, name.indexOf("@")) : name;
  const words = local.trim().split(/[\s._-]+/).filter(Boolean);
  if (!words.length) return "?";
  const first = Array.from(words[0])[0] ?? "";
  const last = words.length > 1 ? (Array.from(words[words.length - 1])[0] ?? "") : "";
  return (first + last).toLocaleUpperCase();
}

const colorStyle = (color: string | undefined, style: CSSProperties | undefined): CSSProperties | undefined =>
  color ? ({ ...style, "--ui-avatar-color": color } as CSSProperties) : style;

export const Avatar = /* @__PURE__ */ forwardRef<HTMLElement, AvatarProps>(function Avatar(
  { name, color, size = 24, following, title, onClick, className, style, ...rest },
  ref,
) {
  const classes = cx("ui-avatar", `ui-avatar--${size}`, color ? "has-color" : "is-neutral", following && "is-following", className);
  const all = initials(name);
  const text = size === 20 ? (Array.from(all)[0] ?? "?") : all;
  const badge = following ? (
    <span className="ui-avatar-badge" aria-hidden="true">
      <Eye size={size <= 24 ? 8 : 10} {...ICON_STROKE} strokeWidth={2} />
    </span>
  ) : null;
  // A button is named by hidden text, not aria-label: an aria-label that differs from the initials
  // it shows fails WCAG 2.5.3 (label in name) as axe reads it, and the initials are a picture, not a label.
  const { "aria-label": label, ...buttonRest } = rest as typeof rest & { "aria-label"?: string };
  const el = onClick ? (
    <button
      ref={ref as Ref<HTMLButtonElement>}
      type="button"
      className={classes}
      style={colorStyle(color, style)}
      aria-pressed={following ?? undefined}
      onClick={onClick}
      {...buttonRest}
    >
      <span aria-hidden="true">{text}</span>
      <span className="ui-sr-only">{label ?? name}</span>
      {badge}
    </button>
  ) : (
    <span ref={ref as Ref<HTMLSpanElement>} role="img" aria-label={following ? `${name}, following` : name} className={classes} style={colorStyle(color, style)} {...rest}>
      <span aria-hidden="true">{text}</span>
      {badge}
    </span>
  );
  // A tooltip that only repeats the name adds no description.
  return <Tooltip content={title ?? name} ariaLabel={(title ?? name) === name ? "" : undefined}>{el}</Tooltip>;
});

export interface AvatarPerson {
  id: string;
  name: string;
  color?: string;
  /** Shown after the name in the tooltip, such as the tab they are on. */
  detail?: string;
  following?: boolean;
}

export interface AvatarStackProps {
  people: AvatarPerson[];
  /** Avatars shown before the "+N" count (default 4). */
  max?: number;
  size?: AvatarSize;
  onClickPerson?: (person: AvatarPerson) => void;
  "aria-label"?: string;
  className?: string;
}

export function AvatarStack({ people, max = 4, size = 28, onClickPerson, "aria-label": label = "People", className }: AvatarStackProps) {
  // Show all of them when only one would hide behind a "+1".
  const shown = people.length > max + 1 ? people.slice(0, max) : people;
  const rest = people.slice(shown.length);
  const restNames = rest.map((p) => p.name).join(", ");
  return (
    <div role="group" aria-label={label} className={cx("ui-avatar-stack", `ui-avatar-stack--${size}`, className)}>
      {shown.map((p) => (
        <Avatar
          key={p.id}
          name={p.name}
          color={p.color}
          size={size}
          following={p.following}
          title={p.detail ? `${p.name} · ${p.detail}` : p.name}
          onClick={onClickPerson ? () => onClickPerson(p) : undefined}
        />
      ))}
      {rest.length > 0 && (
        <Tooltip content={restNames} ariaLabel="">
          <span role="img" aria-label={`${rest.length} more: ${restNames}`} className={cx("ui-avatar", `ui-avatar--${size}`, "ui-avatar-more")}>
            <span aria-hidden="true">+{rest.length}</span>
          </span>
        </Tooltip>
      )}
    </div>
  );
}
