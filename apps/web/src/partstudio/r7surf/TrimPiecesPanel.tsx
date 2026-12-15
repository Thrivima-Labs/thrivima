/**
 * Trim surface's pieces (R7-A): every piece the cut makes, with a checkbox
 * to keep it (the keyboard's way), and Pick on model to click pieces in the
 * canvas (the Component shows the untrimmed surfaces while it is on).
 * Modelled on SolidWorks' "Keep selections".
 */
import { phrase } from "../../i18n";
import type { ParamValue } from "../../doc/types";
import { Checkbox, Toggle } from "../../ui";
import { pieceLabel, trimPieces, setPieceKept } from "./trimPieces";
import "./r7surf.css";

interface Props {
  data: unknown;
  picking: boolean;
  readOnly: boolean;
  describe(ref: string): string;
  onPicking(on: boolean): void;
  onChangeParams(values: Record<string, ParamValue>): void;
}

export function TrimPiecesPanel(p: Props) {
  const pieces = trimPieces(p.data);
  const name = (id: string) => p.describe(`body:${id}`);
  const hint = p.picking
    ? "Click the pieces to keep on the model. The whole surfaces show while you pick."
    : pieces.length
      ? "Tick the pieces to keep, or turn on Pick on model."
      : "Pick the surfaces and the tool; the pieces appear here.";
  return (
    <fieldset className="ps-r7s-pieces">
      <legend>{phrase("Pieces")}</legend>
      <Toggle checked={p.picking} disabled={p.readOnly} onCheckedChange={p.onPicking} label="Pick on model" size="sm" />
      <p className="ps-r7s-hint" role="status">{hint}</p>
      {pieces.length > 0 && (
        <ul className="ps-r7s-list">
          {pieces.map((x, i) => (
            <li key={`${x.surface}:${x.piece}`}>
              <Checkbox
                id={`trim-piece-${i}`}
                label={pieceLabel(x, x.piece + 1, name)}
                checked={x.kept}
                disabled={p.readOnly}
                onCheckedChange={(on) => p.onChangeParams(setPieceKept(pieces, i, on))}
              />
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
