/**
 * R7-G: attachments as chips, in the composer (removable) and in sent
 * messages. A chip names the file, its kind and size, a thumbnail for
 * images, pages for PDFs and what it costs the model; clicking it opens the
 * preview (AttachmentPreview, loaded on first use).
 *
 * R7-G2: several files per message. In the composer each chip has its own
 * state (uploading with progress, read, refused or failed with the reason),
 * its own cost and how it reaches this model; every chip has the same size,
 * so chips do not move as they finish. Delete or Backspace on a chip
 * removes it (Gmail's and Claude's composers do the same).
 */
import { phrase } from "../../i18n";
import { Box, CircleAlert, FileImage, FileSpreadsheet, FileText, Info, Pencil, Shapes, X } from "lucide-react";
import { lazy, Suspense, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
import { formatBytes } from "../../import/upload";
import { IconButton, ProgressBar } from "../../ui";
import { ICON_STROKE } from "../../ui/components/cx";
import { kindLabel, type AttachmentKind, type ChatAttachment } from "./attachments";
import type { ChipPlan, PendingAttachment } from "./attachPlan";

const Preview = lazy(() => import("./AttachmentPreview"));

const ICON: Record<AttachmentKind, ComponentType<{ size?: number; "aria-hidden"?: boolean }>> = {
  image: FileImage, pdf: FileText, sheet: FileSpreadsheet, text: FileText, cad: Box, mesh: Shapes,
};

export const tokensText = (n: number) => (n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));

/** Kind, size, pages or pixels, rows or parts. */
export function chipFacts(a: ChatAttachment): string {
  const i = a.info;
  return [
    kindLabel(a),
    formatBytes(a.size),
    i?.pages ? `${a.pages?.trim() ? `pages ${a.pages.trim()} of ` : ""}${i.pages} page${i.pages === 1 ? "" : "s"}` : null,
    i?.width ? `${i.width}×${i.height} px` : null,
    i?.rows != null ? `${i.rows} rows` : null,
    i?.parts != null ? `${i.parts} part${i.parts === 1 ? "" : "s"}` : null,
  ].filter(Boolean).join(" · ");
}

/** The chip's whole description: what the tooltip and a screen reader get. */
export function chipMeta(a: ChatAttachment, native: boolean): string {
  const t = a.info?.tokens ? (native ? a.info.tokens.native : a.info.tokens.text) : null;
  return [chipFacts(a), t != null ? `≈${tokensText(t)} tokens` : null].filter(Boolean).join(" · ");
}

type Item = ChatAttachment | PendingAttachment;
const keyOf = (a: Item) => ("key" in a ? a.key : `${a.id}-${a.hash}`);
const statusOf = (a: Item) => ("status" in a ? a.status : "ready");

export function AttachmentChips({ items, native, vision, plan, onRemove, onPages, onAnnotate }: {
  items: readonly Item[];
  /** The provider reads images and PDFs natively (Claude): costs differ. */
  native: boolean;
  vision: boolean;
  /** Composer: each chip's cost, how it is sent and whether it fits (attachPlan.planMessage). */
  plan?: Map<string, ChipPlan>;
  /** Composer only: remove a chip (by its key). */
  onRemove?: (key: string) => void;
  /** Composer only: change the PDF pages sent. */
  onPages?: (id: string, pages: string) => void;
  /** Composer only: annotate regions on a pending image attachment. */
  onAnnotate?: (item: PendingAttachment) => void;
}) {
  const [open, setOpen] = useState<Item | null>(null);
  const list = useRef<HTMLUListElement>(null);
  if (!items.length) return null;
  const composer = !!onRemove;

  /** Remove a chip; from the keyboard, focus moves to the next chip, else the previous, else the message box. */
  const removeByKey = (key: string, e?: KeyboardEvent) => {
    if (!onRemove) return;
    e?.preventDefault();
    const at = items.findIndex((x) => keyOf(x) === key);
    const next = items[at + 1] ?? items[at - 1];
    onRemove(key);
    requestAnimationFrame(() => {
      const el = next ? list.current?.querySelector<HTMLElement>(`[data-chip="${CSS.escape(keyOf(next))}"] .ai-chip-main`) : null;
      (el ?? document.querySelector<HTMLElement>(".ai-composer textarea"))?.focus();
    });
  };
  const keys = (key: string) => (e: KeyboardEvent) => {
    if (e.key === "Delete" || e.key === "Backspace") removeByKey(key, e);
  };

  return (
    <>
      <ul ref={list} className={`ai-chips${composer ? " ai-chips--composer" : ""}`} aria-label={composer ? `Attachments to send (${items.length})` : "Attachments"}>
        {items.map((a) => {
          const key = keyOf(a);
          const status = statusOf(a);
          const Icon = ICON[a.kind];
          const p = plan?.get(key);
          const remove = onRemove && <IconButton size={24} icon={X} label={`Remove ${a.name}`} onClick={() => removeByKey(key)} />;
          if (status === "error") {
            const why = (a as PendingAttachment).error ?? "Not attached.";
            return (
              <li key={key} data-chip={key} className="ai-chip is-error" title={`${a.name}: ${why}`}>
                <span className="ai-chip-main" tabIndex={0} role="group" aria-label={`${a.name} not attached: ${why} Press Delete to remove.`} onKeyDown={keys(key)}>
                  <span className="ai-chip-icon"><CircleAlert size={16} {...ICON_STROKE} aria-hidden /></span>
                  <span className="ai-chip-text">
                    <span className="ai-chip-name">{a.name}</span>
                    <span className="ai-chip-why">{why}</span>
                  </span>
                </span>
                {remove}
              </li>
            );
          }
          if (status === "uploading") {
            const prog = (a as PendingAttachment).progress;
            const doing = prog == null ? "Reading…" : `Uploading ${Math.round(prog * 100)}%`;
            return (
              <li key={key} data-chip={key} className="ai-chip is-busy" aria-busy="true">
                <span className="ai-chip-main" tabIndex={0} role="group" aria-label={`${a.name}: ${doing}`} onKeyDown={keys(key)}>
                  <span className="ai-chip-icon"><Icon size={16} {...ICON_STROKE} aria-hidden /></span>
                  <span className="ai-chip-text">
                    <span className="ai-chip-head">
                      <span className="ai-chip-name">{a.name}</span>
                      <span className="ai-chip-cost">{prog == null ? "" : `${Math.round(prog * 100)}%`}</span>
                    </span>
                    <span className="ai-chip-meta">{prog == null ? "Reading" : "Uploading"} · {kindLabel(a)} · {formatBytes(a.size)}</span>
                  </span>
                </span>
                {remove}
                <ProgressBar className="ai-chip-progress" value={prog == null ? null : prog * 100} label={`${a.name}: ${doing}`} />
              </li>
            );
          }
          const t = p?.tokens ?? (a.info?.tokens ? (native ? a.info.tokens.native : a.info.tokens.text) : null);
          const cost = t != null ? `≈${tokensText(t)} tokens` : "";
          const off = p && !p.sent;
          const note = off ? p.reason : p?.note;
          const describe = [`${a.id} · ${chipFacts(a)}`, cost, note].filter(Boolean).join(" · ");
          return (
            <li key={key} data-chip={key} className={`ai-chip${off ? " is-off" : ""}`} title={`${a.name}\n${describe}`}>
              <button type="button" className="ai-chip-main" onClick={() => setOpen(a)} onKeyDown={composer ? keys(key) : undefined} aria-label={`Preview ${a.name} (${a.id}): ${describe}`}>
                {a.thumb ? <img className="ai-chip-thumb" src={a.thumb} alt="" /> : <span className="ai-chip-icon"><Icon size={16} {...ICON_STROKE} aria-hidden /></span>}
                <span className="ai-chip-text">
                  <span className="ai-chip-head">
                    <span className="ai-chip-name">{a.name}</span>
                    <span className="ai-chip-cost">{off ? "Not sent" : cost}</span>
                  </span>
                  <span className={`ai-chip-meta${note ? " has-note" : ""}`}>
                    {note && <Info size={12} {...ICON_STROKE} aria-hidden="true" />}
                    {off ? "Over the token budget" : [p?.short, `${a.id} · ${chipFacts(a)}`].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </button>
              <span className="ai-chip-actions">
                {composer && a.kind === "image" && onAnnotate && (
                  <IconButton
                    size={24}
                    icon={Pencil}
                    label={`Annotate regions on ${a.name}`}
                    onClick={() => onAnnotate(a as PendingAttachment)}
                  />
                )}
                {remove}
              </span>
            </li>
          );
        })}
      </ul>
      {!composer && !vision && items.some((a) => a.kind === "image") && (
        <p className="ai-note ai-note--warn" role="note">{phrase("This model does not take images: it is told an image is attached but cannot see it. Choose a vision model, or set Images to Yes in the assistant settings.")}</p>
      )}
      {open && (
        <Suspense fallback={null}>
          <Preview
            attachment={open}
            native={native}
            vision={vision}
            onClose={() => setOpen(null)}
            onPages={onPages ? (pages) => onPages(open.id, pages) : undefined}
            onAnnotate={
              composer && open.kind === "image" && onAnnotate && "key" in open
                ? () => {
                    const target = open as PendingAttachment;
                    setOpen(null);
                    onAnnotate(target);
                  }
                : undefined
            }
          />
        </Suspense>
      )}
    </>
  );
}
