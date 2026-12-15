/**
 * Fill's open loops (R7-A): every closed loop of open edges on the surfaces,
 * each with Use, which puts that loop in Boundary. The keyboard's way to pick
 * a hole's edges, and the same loops surface_info gives agents (ai-core
 * surfaces.ts). Modelled on SolidWorks' Filled Surface, which takes a loop.
 */
import { phrase } from "../../i18n";
import { freeLoops } from "@graphicad/ai-core/src/surfaces";
import { Button } from "../../ui";
import { VIEW_ONLY, why } from "../disabled";
import type { RegenBody } from "../regen";
import "./r7surf.css";

interface Props {
  bodies: readonly RegenBody[];
  /** The Boundary field's refs now. */
  current: readonly string[];
  readOnly: boolean;
  describe(ref: string): string;
  onUse(edges: string[]): void;
}

export function FillLoopsPanel(p: Props) {
  const loops = p.bodies
    .filter((b) => b.kind !== "solid")
    .flatMap((b) => freeLoops({ id: b.id, faces: [], edges: b.edges ?? [] }).filter((l) => l.closed).map((l) => ({ body: b.id, ...l })));
  if (!loops.length) return null;
  const same = (edges: string[]) => edges.length === p.current.length && edges.every((e) => p.current.includes(e));
  return (
    <fieldset className="ps-r7s-pieces">
      <legend>{phrase("Open loops")}</legend>
      <ul className="ps-r7s-list">
        {loops.map((l, i) => {
          const on = same(l.edges);
          return (
            <li key={`${l.body}:${i}`} className="ps-r7s-loop">
              <span>{`${p.describe(`body:${l.body}`)} · ${l.edges.length} edges · ${Math.round(l.length_mm)} mm`}</span>
              <Button size="sm" variant={on ? "secondary" : "ghost"} aria-pressed={on} {...why(p.readOnly && VIEW_ONLY)} onClick={() => p.onUse(l.edges)}>
                {on ? "In use" : "Use"}
              </Button>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
