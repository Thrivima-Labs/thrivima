/**
 * The Component status bar (plan W2, §4.6 item 9; PS-13, RS-21, PS-22;
 * addendum UX-C and UX-E). 24 px, on S0's StatusBar:
 * - left: the rebuild state and its time ("Up to date · 13 ms"; the e2e reads
 *   "Up to date" and "Rebuilding…"); with errors, "N feature errors · Show".
 *   The time runs from the request to the frame that drew the result; a click
 *   shows where it went (server, transfer, decode, draw; regenTiming.ts);
 *   then the mass of every part that has a material (partProps.ts);
 * - centre: what is selected, with quick measure (area, length, size, the
 *   distance between two), or what the pointer is over;
 * - right: a quiet "Next step" chip and the unit switch.
 * Every item has a context menu (UX-B).
 */
import { phrase } from "../i18n";
import { Lightbulb } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes, type ReactElement } from "react";
import { ContextMenu, plural, Popover, StatusBar, StatusDivider, StatusItem, Tooltip, type LengthUnit, type MenuItem } from "../ui";
import type { Readout } from "./measure";
import type { BreakdownView } from "./regenTiming";
import { useLooking } from "../viewport/looking";

export interface StudioStatusProps {
  state: "busy" | "ok" | "errors" | "offline" | "failed";
  /** The short text for "offline"/"failed"; its sentence goes in `stateDetail`. */
  stateText?: string;
  stateDetail?: string;
  /** The server's time only: what a provider without client times reports. */
  ms?: number | null;
  /** The rebuild's time from request to drawn, and where it went; wins over `ms`. */
  timing?: BreakdownView | null;
  previewing: boolean;
  errors: number;
  onShowErrors(): void;
  /** "Planar face · Extrude 1" and its readouts; or the hovered thing when nothing is selected. */
  subject: { label: string; readouts: Readout[]; hover: boolean } | null;
  next: { label: string; run(): void } | null;
  /** The parts' total mass ("56.7 g"), and how many parts have no material yet. */
  mass?: { text: string; unweighed: number } | null;
  units: LengthUnit;
  menu(item: "rebuild" | "errors" | "selection" | "units" | "next"): MenuItem[];
  /**
   * Phones (docs/design/mobile-chat.md §4.5): a chip over the canvas that
   * speaks only when it has something to say (a rebuild, errors, the
   * selection); units, Looking at, the next step and times are left out.
   */
  chip?: boolean;
}

/** A status item with a context menu: Radix needs a DOM child, so the item sits in a span. */
function WithMenu({ items, children }: { items: () => MenuItem[]; children: ReactElement }) {
  return (
    <ContextMenu items={items}>
      <span className="ps-status-slot">{children}</span>
    </ContextMenu>
  );
}

export function StudioStatus(p: StudioStatusProps) {
  // The orientation block's view, in words (DESIGN-SYSTEM.md section 3).
  const looking = useLooking();
  const state =
    p.state === "busy" ? <StatusItem tone="busy" live>Rebuilding…</StatusItem>
    : p.state === "offline" ? <StatusItem tone="warning" live title={p.stateDetail}>{p.stateText ?? "Sketches only: no kernel"}</StatusItem>
    : p.state === "failed" ? <StatusItem tone="warning" live title={p.stateDetail}>{p.stateText ?? "Geometry unavailable"}</StatusItem>
    : p.state === "errors" ? (
      <StatusItem tone="danger" live onClick={p.onShowErrors} title={phrase("Open the first failing feature")}>
        {`${plural(p.errors, "feature error", "feature errors")} · Show`}
      </StatusItem>
    )
    : <StatusItem tone="success" live>Up to date</StatusItem>;
  if (p.chip) {
    const quiet = p.state === "ok" && !p.previewing && !p.subject;
    return (
      <div className="ps-status ps-chip" role="group" aria-label={phrase("Component status")} data-quiet={quiet || undefined}>
        {/* "Up to date" stays for screen readers (and the e2e's waitIdle), out of sight. */}
        <span className={p.state === "ok" ? "ui-sr-only" : "ps-chip-state"}>{state}</span>
        {p.previewing && <StatusItem tone="busy" muted>Previewing…</StatusItem>}
        {/* The label already carries the main measure ("Planar face · Extrude 1 · 1,814 mm²"); the readouts need the room of the row. */}
        {p.subject && (
          <span className={`ps-status-subject${p.subject.hover ? " is-hover" : ""}`}>
            <span className="ps-status-what ui-truncate">{p.subject.label}</span>
          </span>
        )}
      </div>
    );
  }
  return (
    <StatusBar
      className="ps-status"
      aria-label={phrase("Component status")}
      left={
        <>
          <WithMenu items={() => p.menu(p.state === "errors" ? "errors" : "rebuild")}>{state}</WithMenu>
          {p.state !== "busy" && (p.timing ? <RebuildTime timing={p.timing} /> : p.ms != null && (
            <StatusItem muted numeric title={phrase("Time of the last rebuild")}>
              {`${Math.round(p.ms)} ms`}
            </StatusItem>
          ))}
          {p.mass && (
            <StatusItem muted numeric title={p.mass.unweighed ? `Mass of the parts with a material; ${plural(p.mass.unweighed, "part has", "parts have")} none yet` : "Mass of every part"}>
              {p.mass.text}
            </StatusItem>
          )}
          {p.previewing && <StatusItem tone="busy" muted>Previewing…</StatusItem>}
        </>
      }
      center={
        p.subject ? (
          <WithMenu items={() => p.menu("selection")}>
            <span className={`ps-status-subject${p.subject.hover ? " is-hover" : ""}`}>
              <span className="ps-status-what ui-truncate">{p.subject.label}</span>
              {p.subject.readouts.map((r) => (
                <span key={r.label} className="ps-status-readout">
                  <StatusDivider />
                  <span className="ps-status-key">{r.label}</span>
                  <span className="num">{r.value}</span>
                </span>
              ))}
            </span>
          </WithMenu>
        ) : null
      }
      right={
        <>
          {p.next && (
            <WithMenu items={() => p.menu("next")}>
              <StatusItem icon={Lightbulb} onClick={p.next.run} title={phrase("Next step: a suggestion from what you have built")} className="ps-next">
                {p.next.label}
              </StatusItem>
            </WithMenu>
          )}
          {looking && (
            <StatusItem muted title={phrase("The direction of view: the faces in sight, from the orientation block")} className="ps-looking">
              {`Looking at: ${looking}`}
            </StatusItem>
          )}
          <WithMenu items={() => p.menu("units")}>
            <StatusItem menu={() => p.menu("units")} title={phrase("Units for measurements")} aria-label={`Units: ${p.units}`}>
              {p.units}
            </StatusItem>
          </WithMenu>
        </>
      }
    />
  );
}

/** A status bar button that forwards its ref (a Popover trigger) and keeps its tooltip. */
const TimeButton = /* @__PURE__ */ forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { tip: string }>(function TimeButton({ tip, ...rest }, ref) {
  return (
    <Tooltip content={tip} side="top">
      <button ref={ref} type="button" {...rest} />
    </Tooltip>
  );
});

/** "184 ms"; a click lists where the time went, and what the server reused and sent. */
export function RebuildTime({ timing }: { timing: BreakdownView }) {
  return (
    <Popover
      side="top"
      align="start"
      label="Rebuild time"
      className="ps-timing"
      initialFocus={false}
      trigger={
        <TimeButton tip={timing.tooltip} className="ui-status-item is-action is-muted num ps-status-time">
          <span className="ui-status-text">{timing.label}</span>
        </TimeButton>
      }
    >
      <RebuildBreakdownTable timing={timing} />
    </Popover>
  );
}

/** The popover's content, on its own so tests and the gallery can render it. */
export function RebuildBreakdownTable({ timing }: { timing: BreakdownView }) {
  return (
    <div className="ps-timing-body">
      <div className="ui-caption">{phrase("Last rebuild")}</div>
      <table className="ps-timing-table">
        <tbody>
          {timing.rows.map((r) => (
            <tr key={r.label} className={r.sub ? "is-sub" : undefined}>
              <th scope="row">{r.label}</th>
              <td className="num">{r.value}</td>
            </tr>
          ))}
          <tr className="is-total">
            <th scope="row">{timing.totalLabel}</th>
            <td className="num">{timing.label}</td>
          </tr>
        </tbody>
      </table>
      {timing.notes.length > 0 && (
        <ul className="ps-timing-notes">
          {timing.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
    </div>
  );
}
