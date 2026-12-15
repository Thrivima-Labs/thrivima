/**
 * The gearbox as a front-view drawing: what phones, browsers without WebGL and
 * the moment before the 3D scene loads show instead of the scene. Same part,
 * same numbers (gearbox.ts), drawn the way a sheet would draw it.
 */
import { CENTRE_DISTANCE, gearOutline, outlinePath, PLANET_COUNT, PLANET_TEETH, planetAngle, planetPhase, RING_OUTER_RADIUS, ringToothSpaces, SUN_TEETH } from "./gearbox";

const R = RING_OUTER_RADIUS;
const sun = outlinePath(gearOutline(SUN_TEETH));
const ring = outlinePath(ringToothSpaces());
const planets = Array.from({ length: PLANET_COUNT }, (_, i) => {
  const a = planetAngle(i) + Math.PI / 2;
  return outlinePath(gearOutline(PLANET_TEETH, undefined, { phase: planetPhase(i) + Math.PI / 2 }), CENTRE_DISTANCE * Math.cos(a), -CENTRE_DISTANCE * Math.sin(a));
});

export function GearboxDrawing({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox={`${-R - 14} ${-R - 14} ${2 * R + 28} ${2 * R + 40}`} aria-hidden="true" focusable="false">
      <g className="gd-center">
        <line x1={-R - 10} y1={0} x2={R + 10} y2={0} />
        <line x1={0} y1={-R - 10} x2={0} y2={R + 10} />
        <circle r={CENTRE_DISTANCE} />
      </g>
      <g className="gd-part">
        <circle r={R} />
        <path d={ring} />
        {planets.map((d, i) => (
          <path key={i} d={d} />
        ))}
        <path d={sun} transform="rotate(-90)" />
        <circle r={4.5} />
      </g>
      <g className="gd-dim">
        <line x1={-R} y1={R + 4} x2={-R} y2={R + 20} />
        <line x1={R} y1={R + 4} x2={R} y2={R + 20} />
        <line x1={-R + 1} y1={R + 16} x2={R - 1} y2={R + 16} markerStart="url(#gd-arrow)" markerEnd="url(#gd-arrow)" />
        <text x={0} y={R + 13}>Ø116</text>
      </g>
      <defs>
        <marker id="gd-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M0 1 L7 4 L0 7" />
        </marker>
      </defs>
    </svg>
  );
}
