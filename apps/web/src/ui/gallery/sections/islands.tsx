/**
 * Anchored islands (UX-E; requested by S3): boxes pinned to a point on the
 * canvas. A read-only "label" island is the live readout that follows the
 * cursor while drawing and the value at a 3D point; a "panel" island holds a
 * field at the geometry (the dimension editor, the fillet radius box). Both
 * stay inside the canvas, flipping to the other side of the point first.
 */
import { Check, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { AnchoredIsland, type AnchoredIslandHandle } from "../../components/AnchoredIsland";
import { Button } from "../../components/Button";
import { IconButton } from "../../components/IconButton";
import { NumberInput } from "../../components/NumberInput";
import { toast } from "../../components/Toast";
import { formatLength } from "../../format";
import sectionCss from "./islands.css?inline";

export const title = "Anchored islands";
export const order = 74;

const START = { x: 120, y: 220 };

export default function IslandsSection() {
  const canvas = useRef<HTMLDivElement>(null);
  const cursor = useRef<{ x: number; y: number } | null>(null);
  const readout = useRef<AnchoredIslandHandle>(null);
  const [text, setText] = useState<{ len: string; angle: string } | null>(null);
  const [editing, setEditing] = useState(true);
  const [value, setValue] = useState<string | number>("80 mm");
  const [corner, setCorner] = useState(0);

  // Canvas-relative points become viewport points on every reposition, so scrolling the gallery keeps them attached.
  const at = useCallback((p: { x: number; y: number }) => {
    const r = canvas.current?.getBoundingClientRect();
    return r ? { x: r.left + p.x, y: r.top + p.y } : null;
  }, []);
  const boundary = useCallback(() => canvas.current, []);

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const p = { x: e.clientX - r.left, y: e.clientY - r.top };
    cursor.current = { x: e.clientX, y: e.clientY };
    const dx = p.x - START.x;
    const dy = START.y - p.y;
    // 4 px per mm, as a sketch at this zoom might be.
    const len = Math.hypot(dx, dy) / 4;
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    setText({ len: formatLength(len, "mm"), angle: `${angle.toFixed(1)}°` });
    // The island moves without waiting for React; the text follows on the next render.
    readout.current?.reposition();
  };

  const corners = [
    { x: 560, y: 60 },
    { x: 600, y: 290 },
    { x: 24, y: 300 },
  ];
  const pinned = corners[corner % corners.length];

  return (
    <div className="gi">
      <style>{sectionCss}</style>
      <p className="gi-note">
        <code>&lt;AnchoredIsland anchor={"{point | () => point}"} boundary={"{canvas}"} subscribe={"{ctx.onCameraChange}"}&gt;</code> renders into the body with fixed
        positioning, so no panel clips it; <code>ref.reposition()</code> moves it without a React render (pointer moves, camera frames). Labels ignore the pointer and
        stay out of the accessibility tree unless <code>live</code>; panels take focus, keep their keys and give focus back.
      </p>
      <div
        ref={canvas}
        className="gi-canvas"
        data-testid="gi-canvas"
        onPointerMove={onMove}
        onPointerLeave={() => {
          cursor.current = null;
          setText(null);
        }}
      >
        <svg className="gi-svg" aria-hidden="true">
          <circle cx={START.x} cy={START.y} r={4} />
          <line x1={240} y1={110} x2={560} y2={110} className="gi-dim" />
          <line x1={240} y1={100} x2={240} y2={140} />
          <line x1={560} y1={100} x2={560} y2={140} />
          <circle cx={pinned.x} cy={pinned.y} r={3} className="gi-pin" />
        </svg>
        <span className="gi-hint">Move the pointer: a line from the dot, with its live length and angle.</span>
      </div>

      {/* The live readout beside the cursor (UX-E): read-only, never in the way. */}
      <AnchoredIsland ref={readout} variant="label" label="Line length and angle" anchor={() => cursor.current} boundary={boundary}>
        {text && (
          <>
            <span className="ui-island-value num">{text.len}</span>
            <span className="ui-island-sep"> ∠ </span>
            <span className="ui-island-value num">{text.angle}</span>
          </>
        )}
      </AnchoredIsland>

      {/* A value at a point near the canvas edge: it flips to stay inside. */}
      <AnchoredIsland variant="label" label="Pinned label" anchor={() => at(pinned)} boundary={boundary} placement="below" hideWhenOutside={false}>
        <span className="ui-island-value num">Ø 8.00</span>
        <span className="ui-island-unit"> mm</span>
      </AnchoredIsland>

      {/* The dimension editor at its label (S3): a panel island with a field. */}
      {editing && (
        <AnchoredIsland
          label="Length"
          anchor={() => at({ x: 400, y: 110 })}
          boundary={boundary}
          placement="below"
          initialFocus={false}
          onEscape={() => setEditing(false)}
        >
          <form
            className="gi-editor"
            onSubmit={(e) => {
              e.preventDefault();
              setEditing(false);
              toast({ title: `Length set to ${String(value)}`, tone: "success" });
            }}
          >
            <NumberInput aria-label="Length" value={value} unit="mm" size={24} onChange={(t, n) => setValue(n ?? t)} />
            <IconButton type="submit" label="Apply" icon={Check} size={24} variant="primary" />
            <IconButton label="Cancel" icon={X} size={24} onClick={() => setEditing(false)} />
          </form>
        </AnchoredIsland>
      )}

      <div className="gi-row">
        <Button size="sm" variant="subtle" onClick={() => setEditing(true)} disabled={editing} disabledReason="The editor is open">
          Edit the dimension again
        </Button>
        <Button size="sm" variant="subtle" onClick={() => setCorner((c) => c + 1)}>
          Move the pinned point (it flips at the edges)
        </Button>
      </div>
    </div>
  );
}
