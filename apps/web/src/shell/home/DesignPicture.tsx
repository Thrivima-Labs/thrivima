/**
 * A design's picture on a phone's simple home. Three things a person must be able to tell apart at a glance: it is
 * being made (the cube with a light going round it, as on the design's own page, and "Making…"), it is made (its real
 * picture, found again if it was lost: missingPicture.ts), or nothing is made in it ("Nothing here yet").
 */
import { type CSSProperties, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { busyDocIds, subscribeRuns } from "../../ai/agent/runs";
import { phrase } from "../../i18n";
import { cx } from "../../ui/components/cx";
import { loadThumbnail, serverHasNoPicture, useThumbnail } from "../thumbnails";
import { findPicture, type Found } from "./missingPicture";
import { frameOfPicture } from "./tilePicture";
import type { HomeDoc } from "./types";

/** The picture's part of a tile, 173 × 116. */
const ASPECT = 1.5;

export function DesignPicture({ doc, small }: { doc: HomeDoc; /** In a row of a list: no room for words. */ small?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const near = useNear(ref);
  const making = useSyncExternalStore(subscribeRuns, () => busyDocIds().includes(doc.id), () => false);
  const src = useThumbnail(doc.thumbKey, { serverUrl: doc.thumbUrl, serverUpdatedAt: doc.thumbUpdatedAt, load: near });
  const [seen, setSeen] = useState<{ src: string; style: CSSProperties | null } | null>(null);
  useEffect(() => {
    if (!src) return setSeen(null);
    let current = true;
    void frameOfPicture(src, ASPECT).then((f) => {
      if (!current) return;
      const pc = (n: number) => `${(n * 100).toFixed(2)}%`;
      setSeen({ src, style: f && { width: pc(f.width / f.w), height: pc(f.height / f.h), left: pc(-f.x / f.w), top: pc(-f.y / f.h) } });
    });
    return () => {
      current = false;
    };
  }, [src]);
  const picture = !doc.empty && src && seen?.src === src ? seen.style : null;
  // No picture, or one of the bare floor. While the server is asked for it, that is not known yet.
  const bare = src ? seen?.src === src && !seen.style : !doc.thumbUrl || serverHasNoPicture(doc.thumbKey);
  const found = useMissing(doc, near && !making && !doc.empty && bare, !!src);
  const nothing = !making && (doc.empty || found === "nothing");
  return (
    <span ref={ref} className={cx("sh-tile-pic", making && "is-making", !making && !nothing && !picture && "is-unseen")}>
      {picture && <img src={src!} alt="" style={picture} draggable={false} />}
      {/* While a made design is changed, its picture stays under the words. */}
      {!picture && (
        <svg className="sh-tile-cube" viewBox="0 0 96 104" aria-hidden="true">
          <path d="M48 4 90 28v48L48 100 6 76V28Z M6 28l42 24 42-24 M48 52v48" />
          {making && <path className="sh-tile-draw" pathLength={1} d="M48 4 90 28v48L48 100 6 76V28L48 4" />}
        </svg>
      )}
      {!small && (making || nothing) && <span className="sh-tile-say">{phrase(making ? "Making…" : "Nothing here yet")}</span>}
    </span>
  );
}

/** What became of a picture that is not there, once `wanted`; null until it is known. */
function useMissing(doc: HomeDoc, wanted: boolean, stored: boolean): Found | null {
  const [found, setFound] = useState<Found | null>(null);
  const { id, updated, thumbKey } = doc;
  useEffect(() => {
    setFound(null);
    if (!wanted) return;
    let current = true;
    // One that is stored but not read yet is on its way to the tile.
    void (stored ? Promise.resolve(null) : loadThumbnail(thumbKey)).then((blob) => {
      if (current && !blob) void findPicture({ id, updated }).then((f) => current && setFound(f));
    });
    return () => {
      current = false;
    };
  }, [id, updated, thumbKey, wanted, stored]);
  return found;
}

/** Whether the element has come near the screen: a long list asks the server for its pictures as it is scrolled to. */
function useNear(ref: { current: HTMLElement | null }): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (near || !el) return;
    const io = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near, ref]);
  return near;
}
