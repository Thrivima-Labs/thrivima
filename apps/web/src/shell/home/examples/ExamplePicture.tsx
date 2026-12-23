/**
 * A ready-made design's own picture, in the place where the design will be, from the tap until the design is drawn: the
 * screen is never empty, and the first thing to see is the thing that was asked for. It lies under the header, on the home
 * and in the document alike, so nothing jumps on the way; taps on it do nothing, and the way back in the header works. Without internet the design is kept and its picture stays, with the card's words under it.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePhoneDesign } from "../../../ai/phoneChat";
import { phrase } from "../../../i18n";
import { onViewportModelReady } from "../../../viewport/active";
import { pictureOf, type SimpleExampleId } from "../make";
import { endOpening, openingExample, subscribeOpening } from "./opening";
import "./examples.css";

/** The Component every example is (data.ts). */
const TAB = "ps1";
/** The design is framed again once its card is measured (partstudio/SimpleDesign.tsx): it is shown where it stays. */
const SETTLE_MS = 200;
const FADE_MS = 200;
/** A page that shows no design at all after this has something else to say, and the picture must not hide it. */
const GIVE_UP_MS = 20_000;
/**
 * Where each picture lies in the largest square of free room, in percent of its side (left, top, width). A design is
 * framed by the ball around it, fitted into that same square, so on every screen the picture lies on the design to
 * come. Measured on the picture's render; made again with it (make.ts).
 */
const PLACE: Record<SimpleExampleId, readonly [number, number, number]> = {
  phone: [-27.6, 13.6, 154.7],
  pen: [-25.3, 10.1, 150.6],
  tag: [2.9, 26.7, 97.1],
  hook: [-32.1, -3, 174.9],
};

export function ExamplePicture({ route }: { route: readonly string[] }) {
  const o = useSyncExternalStore(subscribeOpening, openingExample, () => null);
  const design = usePhoneDesign(o?.docId ? TAB : undefined);
  const state = design?.state ?? null;
  const [drawn, setDrawn] = useState(false);
  const [going, setGoing] = useState(false);
  useEffect(() => {
    setDrawn(false);
    setGoing(false);
    return o ? onViewportModelReady(() => setDrawn(true)) : undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o?.id, !o]);
  useEffect(() => {
    if (!o || !drawn || state !== "ready") return;
    const go = setTimeout(() => setGoing(true), SETTLE_MS);
    const end = setTimeout(endOpening, SETTLE_MS + FADE_MS);
    return () => (clearTimeout(go), clearTimeout(end));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!o, drawn, state]);
  useEffect(() => {
    if (!o || state) return;
    const t = setTimeout(endOpening, GIVE_UP_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!o, state]);
  // Back, or another page: it was for this document only.
  const inside = !!o?.docId && route[0] === "d" && route[1] === o.docId;
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !inside) endOpening();
    was.current = inside;
  }, [inside]);
  if (!o) return null;
  const [left, top, width] = PLACE[o.id].map((x) => `${x}%`);
  return (
    <div className={`sh-example${going ? " is-going" : ""}`} role="status">
      <div>
        <img key={o.id} src={pictureOf(o.id)} alt="" draggable={false} style={{ left, top, width }} />
      </div>
      {/* Seen only when it takes a while; heard at once. Without internet the card under it speaks. */}
      <p>{state === "failed" ? "" : `${phrase("Opening your design")}…`}</p>
    </div>
  );
}
