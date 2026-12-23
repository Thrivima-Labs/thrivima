/**
 * The story's part as a front-view drawing, for phones and browsers without a
 * fast WebGL: the same pillow block (bracket.ts) going through the same steps
 * (story.ts), drawn the way a sheet draws it. Hidden holes are dashed, centre
 * lines dash-dot, the section hatched, the newest feature in preview blue.
 */
import { phrase } from "../../../i18n";
import { BASE, BORE, HOLES, HOUSING_RADIUS, massProperties, POCKET, RIB, roundedRect, SHAFT_HEIGHT, type Point } from "./bracket";
import { SLOT_KG } from "./storyData";

const T = BASE.thickness;
const L = BASE.length / 2;
const R = HOUSING_RADIUS;
const H = SHAFT_HEIGHT + R;
const COM_Y = massProperties("v1").com[1];

/** SVG path data with y up. */
const d = (pts: readonly Point[], close = true) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)} ${(-y).toFixed(2)}`).join(" ") + (close ? " Z" : "");
const circle = (cx: number, cy: number, r: number) => `M${cx - r} ${-cy} a${r} ${r} 0 1 0 ${2 * r} 0 a${r} ${r} 0 1 0 ${-2 * r} 0 Z`;

/** The part's outline: plate, housing (round about the shaft), and the ribs when they exist. */
function silhouette(housing: boolean, ribs: boolean): string {
  if (!housing) return d([[-L, 0], [L, 0], [L, T], [-L, T]]);
  const top = Array.from({ length: 33 }, (_, i): Point => [R * Math.cos((Math.PI * i) / 32), SHAFT_HEIGHT + R * Math.sin((Math.PI * i) / 32)]);
  const side = (s: 1 | -1): Point[] => (ribs ? [[s * (R + RIB.reach), T], [s * R, T + RIB.height]] : [[s * R, T]]);
  const right = side(1);
  const left = side(-1).reverse();
  return d([[-L, 0], [L, 0], [L, T], ...right, ...top, ...left, [-L, T]]);
}

export interface DrawingAt {
  /** 0–2: a chapter; 3: the closing section (the merged part). */
  chapter: number;
  /** The chapter's last step reached, −1 before the first. */
  step: number;
}

export function PartDrawing({ at, className }: { at: DrawingAt; className?: string }) {
  const { chapter: c, step: s } = at;
  const built = (k: number) => c > 0 || s >= k;
  const fresh = (k: number) => (c === 0 && s === k ? " is-new" : "");
  const housing = built(2);
  const ribs = built(5);
  const measured = c === 1;
  const slot = (c === 2 && s >= 1) || c >= 3;
  const nipple = (c === 2 && s >= 2) || c >= 3;
  const merged = (c === 2 && s >= 4) || c >= 3;
  const section = measured && s >= 3;
  const outline = silhouette(housing, ribs);
  const bore = circle(0, SHAFT_HEIGHT, BORE / 2);
  const slotPath = d(roundedRect(POCKET.width, POCKET.height, POCKET.corner, 0, POCKET.centreY));
  const holeX = [-HOLES.pitchX / 2, HOLES.pitchX / 2];
  return (
    <svg className={["pd", className].filter(Boolean).join(" ")} viewBox="-104 -112 208 142" aria-hidden="true" focusable="false">
      <defs>
        <pattern id="pd-hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="4" />
        </pattern>
        <marker id="pd-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0 1 L7 4 L0 7" />
        </marker>
      </defs>
      {/* Centre lines: the shaft, and the holes once they exist. */}
      <g className="pd-centre">
        {housing && <path d={`M-46 ${-SHAFT_HEIGHT} H46 M0 ${-SHAFT_HEIGHT + 46} V${-SHAFT_HEIGHT - 46}`} />}
        {built(4) && holeX.map((x) => <path key={x} d={`M${x} 4 V${-T - 4}`} />)}
      </g>
      {/* Sketch 1 alone is a construction outline; then the solid. */}
      {s === 0 && c === 0 ? (
        <path className="pd-sketch" d={d([[-L, 0], [L, 0], [L, T], [-L, T]])} />
      ) : (
        built(1) && <path className={`pd-part${section ? " is-section" : ""}${fresh(1)}`} d={`${outline}${built(3) ? ` ${bore}` : ""}${slot ? ` ${slotPath}` : ""}`} fillRule="evenodd" />
      )}
      {c === 0 && s === 2 && <path className="pd-part is-new" d={silhouette(true, false)} />}
      {c === 0 && s === 3 && <path className="pd-part is-new" d={bore} />}
      {built(4) && holeX.map((x) => <path key={x} className={`pd-hidden${fresh(4)}`} d={`M${x - HOLES.d / 2} 0 V${-T} M${x + HOLES.d / 2} 0 V${-T}`} />)}
      {slot && <path className={merged ? "pd-part" : "pd-remove"} d={slotPath} />}
      {nipple && <path className={merged ? "pd-part" : "pd-add"} d={`M-5.5 ${-H} V${-H - 4} H5.5 V${-H} Z M-2.2 ${-H - 4} V${-H - 9} H2.2 V${-H - 4} M0 ${-H - 9.5} m-3 0 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0`} />}

      {measured && (
        <g className="pd-dim">
          <path d={`M${-L} 2 V16 M${L} 2 V16`} className="pd-ext" />
          <path d={`M${-L + 0.6} 12 H${L - 0.6}`} markerStart="url(#pd-arrow)" markerEnd="url(#pd-arrow)" />
          <text x="0" y="22">{BASE.length}</text>
          <path d={`M${-L - 2} ${-H} H${-R - 4} M${-L - 2} 0 H${-L - 14}`} className="pd-ext" />
          <path d={`M${-L - 10} -0.6 V${-H + 0.6}`} markerStart="url(#pd-arrow)" markerEnd="url(#pd-arrow)" />
          <text x={-L - 15} y={-H / 2} transform={`rotate(-90 ${-L - 15} ${-H / 2})`}>
            {H}
          </text>
          {s >= 1 && (
            <>
              <path d={`M${14} ${-SHAFT_HEIGHT - 14} L34 ${-H - 8} H52`} />
              <text x="66" y={-H - 6.5}>{`Ø${BORE} H7`}</text>
            </>
          )}
          {s >= 2 && (
            <>
              <path d={`M${HOLES.pitchX / 2} ${-T} L64 -40 H76`} />
              <text x="89" y="-38.5">{`4 × Ø${HOLES.d}`}</text>
            </>
          )}
          {s >= 4 && (
            <>
              <path d={`M-6 ${-COM_Y} H6 M0 ${-COM_Y - 6} V${-COM_Y + 6}`} />
              {/* Up and left, into the free corner above the plate: clear of the height dimension. */}
              <path d={`M-4 ${-COM_Y - 3} L-40 -70 H-46`} />
              <text x="-60" y="-68.5">{`CoM ${COM_Y.toFixed(1)}`}</text>
            </>
          )}
        </g>
      )}
      {c === 2 && slot && !merged && (
        <g className="pd-dim">
          {/* Below the base, led from the slot: the space under the part is free in this chapter. */}
          <path d={`M-12 ${-POCKET.centreY + 4} L-30 10 H-36`} />
          <text className="pd-note is-remove" x="-50" y="11.5">{`−${SLOT_KG.toFixed(2)} kg`}</text>
        </g>
      )}
      {c === 2 && nipple && !merged && (
        <text className="pd-note is-add" x="34" y={-H - 4}>
          {phrase("Grease nipple")}
        </text>
      )}
    </svg>
  );
}
