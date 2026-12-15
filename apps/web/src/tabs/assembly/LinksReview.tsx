/**
 * Review of "Group into links" (proposeLinks.ts): each proposed rigid group
 * with a swatch matching its tint in the view, how many parts and fasteners
 * it holds, and a checkbox. Done makes the ticked groups in one undoable step.
 * Hovering a row highlights its parts; the view shows every link in its tint
 * while the review is open, so a wrong grouping is visible before it is made.
 */
import { phrase } from "../../i18n";
import { Anchor, Link2, Scan } from "lucide-react";
import { Badge, Checkbox, FloatingPanel, IconButton, Spinner } from "../../ui";
import type { Proposal } from "./proposeLinks";

export interface LinksReviewProps {
  proposal: Proposal | null;
  /** While contacts are being computed: what is happening. */
  busy: string | null;
  error: string | null;
  accepted: ReadonlySet<number>;
  tint: (k: number) => string;
  /** Whether the proposal cuts at joints (they exist) or only follows fasteners. */
  joints: number;
  onToggle: (k: number) => void;
  onHover: (k: number | null) => void;
  onZoom: (k: number) => void;
  onDone: () => void;
  onCancel: () => void;
}

export function LinksReview(p: LinksReviewProps) {
  const n = p.proposal ? [...p.accepted].length : 0;
  return (
    <FloatingPanel title={phrase("Group into links")} icon={Link2} persistKey="assembly.links" className="dt-links-review" width={340}
      onDone={p.onDone} onCancel={p.onCancel}
      doneDisabledReason={p.busy ? "Still finding which parts touch" : !p.proposal ? p.error ?? "No proposal yet" : n ? undefined : "Tick at least one link"}>
      <div className="dt-links-body">
        {p.busy && (
          <p className="dt-links-note" role="status"><Spinner size={16} /> {p.busy}</p>
        )}
        {p.error && <p className="dt-links-note dt-links-error" role="alert">{p.error}</p>}
        {p.proposal && (
          <>
            <p className="dt-links-note">
              {p.joints
                ? `Parts that touch are one link unless one of the ${p.joints} joints lies between them. Fasteners join what they hold.`
                : "Fasteners join the parts they hold, and loose parts join what they sit in. Add joints, then group again, to merge each link's remaining pieces."}
              {" "}Untick a link to leave its parts as they are.
            </p>
            <ul className="list dt-list dt-links-list" aria-label={phrase("Proposed links")}>
              {p.proposal.links.map((l, k) => (
                <li key={k} className="list-row dt-row dt-link-row" data-link-index={k} onMouseEnter={() => p.onHover(k)} onMouseLeave={() => p.onHover(null)}>
                  <span className="dt-link-swatch" style={{ background: p.tint(k) }} aria-hidden="true" />
                  <Checkbox checked={p.accepted.has(k)} onCheckedChange={() => p.onToggle(k)} className="dt-grow"
                    label={l.name} description={`${l.instances.length} parts${l.hardware ? ` · ${l.hardware} fasteners` : ""}${l.keep ? " · as it is" : ""}`} />
                  {l.fixed && <Badge size="sm" tone="neutral" icon={Anchor}>{phrase("Fixed")}</Badge>}
                  <IconButton size={24} icon={Scan} label={`Zoom to ${l.name}`} onClick={() => p.onZoom(k)} />
                </li>
              ))}
            </ul>
            <p className="dt-links-note">
              {p.proposal.loose.length ? `${p.proposal.loose.length} parts touch nothing they could join and stay as they are.` : "Every part is in a link."}
              {p.proposal.blocked ? ` ${p.proposal.blocked} joins were refused because a joint lies between.` : ""}
            </p>
          </>
        )}
      </div>
    </FloatingPanel>
  );
}
