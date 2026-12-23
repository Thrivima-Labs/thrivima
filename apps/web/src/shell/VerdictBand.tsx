/**
 * The verdict band (docs/design/DESIGN-SYSTEM.md section 1.4): a strip in the
 * centre of the top bar that states what the open model amounts to. Each
 * cell is plain words with the numbers beneath; a cell that can be opened is
 * a button that goes to where its numbers come from. State is never colour
 * alone: every cell has a glyph for its tone and says it in words.
 */
import { phrase } from "../i18n";
import { ChevronRight, Circle, CircleAlert, CircleCheck, CircleX, LoaderCircle } from "lucide-react";
import { Tooltip } from "../ui";
import type { VerdictBandState, VerdictCell, VerdictTone } from "./verdictBandState";

const GLYPH = { ok: CircleCheck, warn: CircleAlert, bad: CircleX, none: Circle, busy: LoaderCircle } as const;
const TONE_WORD: Record<VerdictTone, string> = { ok: "all right", warn: "needs a look", bad: "a problem", none: "not known yet", busy: "working" };

function Cell({ cell }: { cell: VerdictCell }) {
  const Glyph = GLYPH[cell.tone];
  // The cell is named by what it shows (WCAG 2.5.3): the topic and the tone are added for a screen reader, in the reading order.
  const body = (
    <>
      <Glyph className="sh-verdict-glyph" size={16} aria-hidden="true" />
      <span className="sh-verdict-text">
        <span className="ui-sr-only">{phrase(cell.topic)}: </span>
        <span className="sh-verdict-words ui-truncate">{phrase(cell.words)}</span>{" "}
        <span className="sh-verdict-numbers ui-num ui-truncate">{typeof cell.numbers === "string" ? phrase(cell.numbers) : cell.numbers}</span>
        <span className="ui-sr-only"> ({TONE_WORD[cell.tone]})</span>
      </span>
      {cell.act && <ChevronRight className="sh-verdict-go" size={16} aria-hidden="true" />}
    </>
  );
  const cls = `sh-verdict-cell${cell.act ? " is-act" : ""}`;
  if (!cell.open) {
    return (
      <div className={cls} data-tone={cell.tone} data-rank={cell.rank} data-cell={cell.id}>
        {body}
      </div>
    );
  }
  return (
    <Tooltip content={`${phrase(cell.topic)}: ${phrase(cell.words)}`} description={phrase(cell.hint)}>
      <button type="button" className={cls} data-tone={cell.tone} data-rank={cell.rank} data-cell={cell.id} onClick={cell.open}>
        {body}
      </button>
    </Tooltip>
  );
}

export function VerdictBand({ state }: { state: VerdictBandState }) {
  return (
    <div className="sh-verdict" role="group" aria-label={phrase("Verdict: what this model amounts to")}>
      {state.cells.map((c) => <Cell key={c.id} cell={c} />)}
    </div>
  );
}
