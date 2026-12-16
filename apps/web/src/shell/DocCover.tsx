/**
 * The picture on a document card or row: the model as it was last seen
 * (thumbnails.ts — cached locally in IndexedDB and synced/auto-rendered from
 * the server), otherwise an illustration of the kinds of tab the document holds.
 * Rendered inside the card's media box, so the picture is its direct child; a
 * card also gets a chip with the tab kinds, a list row (`compact`) does not.
 */
import { useEffect, useRef, useState } from "react";
import { Tooltip } from "../ui";
import { elementKindIcon } from "../ui/icons/cad/core";
import { useThumbnail } from "./thumbnails";

const KIND_NAME: Record<string, string> = {
  part_studio: "Component",
  assembly: "Assembly",
  drawing: "Drawing",
  bom: "Bill of materials",
  scad: "OpenSCAD",
  cam: "Manufacture",
  sim: "Simulation",
};

export function kindName(kind: string): string {
  return KIND_NAME[kind] ?? "Document";
}

export function DocCover({
  thumbKey,
  thumbUrl,
  thumbUpdatedAt,
  kinds = [],
  compact = false,
}: {
  thumbKey: string;
  thumbUrl?: string;
  thumbUpdatedAt?: number | null;
  kinds?: readonly string[];
  compact?: boolean;
}) {
  const sentinelRef = useRef<HTMLSpanElement | null>(null);
  const [visible, setVisible] = useState(() => !thumbUrl || typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (visible || !thumbUrl) return;
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible, thumbUrl]);

  const src = useThumbnail(thumbKey, {
    serverUrl: thumbUrl,
    serverUpdatedAt: thumbUpdatedAt,
    load: visible,
  });
  const summary = kinds.length ? kinds.map(kindName).join(", ") : "Document";
  return (
    <>
      {!visible && <span ref={sentinelRef} className="doc-thumb-sentinel" aria-hidden="true" />}
      {src ? <img className="doc-thumb-img" alt="" src={src} draggable={false} /> : <CoverArt kinds={kinds} />}
      {!compact && kinds.length > 0 && (
        <Tooltip content={summary} description={src ? "The view when you last had this document open." : "Opens on the first tab."} side="bottom">
          <span className="doc-kind-row">
            {kinds.map((k) => {
              const Icon = elementKindIcon(k);
              return <Icon key={k} size={14} />;
            })}
            <span className="ui-sr-only">{summary}</span>
          </span>
        </Tooltip>
      )}
    </>
  );
}

/** Flat illustration. Colour comes from the surrounding text and accent tokens. */
function CoverArt({ kinds }: { kinds: readonly string[] }) {
  const drawing = kinds.includes("drawing") && !kinds.includes("part_studio") && !kinds.includes("assembly");
  const code = kinds.includes("scad") && kinds.length === 1;
  const assembly = kinds.includes("assembly");
  return (
    <svg className="doc-cover-art" viewBox="0 0 160 96" aria-hidden="true">
      {code ? <CodeArt /> : drawing ? <SheetArt /> : assembly ? <AssemblyArt /> : <PartArt />}
    </svg>
  );
}

function PartArt() {
  return (
    <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M80 22 L116 40 L80 58 L44 40 Z" fill="var(--cover-top)" />
      <path d="M44 40 L80 58 L80 82 L44 64 Z" fill="var(--cover-side)" />
      <path d="M116 40 L80 58 L80 82 L116 64 Z" fill="var(--cover-side)" />
      <path d="M80 22 L116 40 L80 58 L44 40 Z" />
      <path d="M44 40 V64 L80 82 V58" />
      <path d="M116 40 V64 L80 82" />
    </g>
  );
}

function AssemblyArt() {
  return (
    <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M58 28 L86 42 L58 56 L30 42 Z" fill="var(--cover-top)" />
      <path d="M30 42 L58 56 L58 74 L30 60 Z" fill="var(--cover-side)" />
      <path d="M86 42 L58 56 L58 74 L86 60 Z" />
      <path d="M102 36 L130 50 L102 64 L74 50 Z" fill="var(--cover-top)" />
      <path d="M74 50 L102 64 L102 82 L74 68 Z" fill="var(--cover-side)" />
      <path d="M130 50 L102 64 L102 82 L130 68 Z" />
    </g>
  );
}

function SheetArt() {
  return (
    <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <rect x="46" y="16" width="68" height="64" rx="3" fill="var(--cover-top)" />
      <path d="M58 32 H102 M58 44 H102 M58 56 H86" />
      <rect x="58" y="62" width="22" height="10" fill="var(--cover-side)" />
    </g>
  );
}

function CodeArt() {
  return (
    <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
      <rect x="40" y="20" width="80" height="56" rx="6" fill="var(--cover-top)" />
      <path d="M62 40 L52 48 L62 56" />
      <path d="M98 40 L108 48 L98 56" />
      <path d="M86 36 L74 60" />
    </g>
  );
}
