/**
 * Panel, PanelHeader and Collapsible (plan section 2.5): sections of a dock.
 * A header is 40 px with a 13/600 title, a count and actions, the same as the
 * right dock's (DockHost), so the two docks' headers line up. Collapsible
 * sections use a disclosure button (aria-expanded/aria-controls) and remember
 * their state per id. Bodies scroll inside the panel, never the page.
 */
import { phrase } from "../../i18n";
import { ChevronRight } from "lucide-react";
import { type HTMLAttributes, type ReactNode, useId } from "react";
import { usePersistentState } from "../lib/persist";
import { Badge } from "./Badge";
import "./Panel.css";
import { cx } from "./cx";

const domId = (raw: string) => raw.replace(/[^a-zA-Z0-9_-]/g, "");

/** Open/closed state remembered under `persistId` (none when absent), or controlled through `open`. */
function useDisclosure(persistId: string | undefined, defaultOpen: boolean, open: boolean | undefined, onOpenChange?: (o: boolean) => void) {
  const [stored, setStored] = usePersistentState<boolean>(persistId ? `collapsible.${persistId}.open` : null, defaultOpen);
  const value = open ?? stored;
  const set = (next: boolean) => {
    if (open === undefined) setStored(next);
    onOpenChange?.(next);
  };
  return [value, set] as const;
}

export interface PanelHeaderProps {
  title: ReactNode;
  /** A count beside the title ("Parts 3"); null or undefined shows none. */
  count?: number | null;
  /** IconButtons on the right. */
  actions?: ReactNode;
  /** Heading level for the title; panels in a dock are level 3 under the dock's h2. */
  level?: 2 | 3 | 4;
  /** Makes the title a disclosure button. */
  collapsible?: { open: boolean; onToggle: () => void; controls: string };
  id?: string;
  className?: string;
}

export function PanelHeader({ title, count, actions, level = 3, collapsible, id, className }: PanelHeaderProps) {
  const H = `h${level}` as "h2" | "h3" | "h4";
  return (
    <header className={cx("ui-panel-header", className)}>
      <H id={id} className="ui-panel-title">
        {collapsible ? (
          <button type="button" className="ui-panel-toggle" aria-expanded={collapsible.open} aria-controls={collapsible.controls} onClick={collapsible.onToggle}>
            <ChevronRight className="ui-disclosure-chevron" size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
            <span className="ui-panel-title-text">{title}</span>
            {count != null && <Badge size="sm">{count}</Badge>}
          </button>
        ) : (
          <>
            <span className="ui-panel-title-text">{title}</span>
            {count != null && <Badge size="sm">{count}</Badge>}
          </>
        )}
      </H>
      {actions && <div className="ui-panel-actions">{actions}</div>}
    </header>
  );
}

export interface PanelProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title?: ReactNode;
  count?: number | null;
  actions?: ReactNode;
  level?: 2 | 3 | 4;
  /** Lets the user collapse the panel; the state is remembered under `persistId` (else `id`). */
  collapsible?: boolean;
  persistId?: string;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Takes the remaining height of a column of panels. */
  grow?: boolean;
  bodyClassName?: string;
  children?: ReactNode;
}

export function Panel({
  title,
  count,
  actions,
  level = 3,
  collapsible = false,
  persistId,
  defaultOpen = true,
  open: openProp,
  onOpenChange,
  grow = false,
  className,
  bodyClassName,
  children,
  ...rest
}: PanelProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof title === "string") title = phrase(title);
  const uid = domId(useId());
  const [open, setOpen] = useDisclosure(persistId ?? (collapsible ? rest.id : undefined), defaultOpen, openProp, onOpenChange);
  const shown = !collapsible || open;
  const headingId = `${uid}-title`;
  const bodyId = `${uid}-body`;
  return (
    <section {...rest} className={cx("ui-panel", grow && shown && "is-grow", !shown && "is-collapsed", className)} aria-labelledby={title != null ? headingId : rest["aria-labelledby"]}>
      {title != null && (
        <PanelHeader
          id={headingId}
          title={title}
          count={count}
          actions={actions}
          level={level}
          collapsible={collapsible ? { open, onToggle: () => setOpen(!open), controls: bodyId } : undefined}
        />
      )}
      <div id={bodyId} className={cx("ui-panel-body", bodyClassName)} hidden={!shown}>
        {children}
      </div>
    </section>
  );
}

export interface CollapsibleProps {
  title: ReactNode;
  /** Remembers the open state under this id (it is not a DOM id). */
  id?: string;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  count?: number | null;
  /** Shown on the row's right, outside the disclosure button. */
  actions?: ReactNode;
  icon?: ReactNode;
  className?: string;
  children?: ReactNode;
}

/** A 28 px disclosure row with its content below ("Origin and planes", a properties group). */
export function Collapsible({ title, id, defaultOpen = true, open: openProp, onOpenChange, count, actions, icon, className, children }: CollapsibleProps) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  if (typeof title === "string") title = phrase(title);
  const uid = domId(useId());
  const [open, setOpen] = useDisclosure(id, defaultOpen, openProp, onOpenChange);
  const bodyId = `${uid}-content`;
  return (
    <div className={cx("ui-collapsible", open && "is-open", className)}>
      <div className="ui-collapsible-row">
        <button type="button" className="ui-collapsible-trigger" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
          <ChevronRight className="ui-disclosure-chevron" size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
          {icon}
          <span className="ui-collapsible-title">{title}</span>
          {count != null && <Badge size="sm">{count}</Badge>}
        </button>
        {actions && <div className="ui-collapsible-actions">{actions}</div>}
      </div>
      <div id={bodyId} className="ui-collapsible-content" hidden={!open}>
        {children}
      </div>
    </div>
  );
}
