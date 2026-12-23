/**
 * "Deleted designs" on a phone's simple home: what Undo no longer reaches ten seconds after a design was deleted. Each
 * can be put back. One kept on this phone can also be deleted for good, because phones are shared and a design may be
 * nobody else's business; an account's stay in its trash. It opens from the end of the home's list and from the Menu
 * (deletedBus.ts).
 */
import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { phrase } from "../../i18n";
import { Button, relativeTime, Skeleton } from "../../ui";
import { ActionSheet } from "../../ui/components/ActionSheet";
import { onOpenDeleted } from "./deletedBus";
import { undoIsOver } from "./deletedToast";
import { deleteForGood } from "./deleteForGood";
import { DesignName, sentence } from "./DesignTile";
import { DesignPicture } from "./DesignPicture";
import type { HomeDoc, HomeSource } from "./types";

export interface DeletedSheetProps {
  source: Pick<HomeSource, "mode" | "list" | "restore" | "deleteForever">;
  /** One came back, or went for good: the home reads its list again. */
  onChange(): void;
}

export function DeletedSheet({ source, onChange }: DeletedSheetProps) {
  const [open, setOpen] = useState(false);
  const [docs, setDocs] = useState<HomeDoc[] | null>(null);
  const [failed, setFailed] = useState(false);
  /** The last thing that happened here, in words. */
  const [said, setSaid] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const words = useRef<HTMLParagraphElement>(null);

  const load = useCallback(() => {
    setFailed(false);
    setDocs(null);
    source
      .list({ kind: "trash" })
      .then((d) => setDocs([...d].sort((a, b) => (b.trashedAt ?? b.updated) - (a.trashedAt ?? a.updated))))
      .catch(() => setFailed(true));
  }, [source]);
  useEffect(
    () =>
      onOpenDeleted(() => {
        setSaid(null);
        setAsking(null);
        setOpen(true);
        load();
      }),
    [load],
  );

  const act = async (d: HomeDoc, what: () => Promise<unknown>, done: string) => {
    if (busy) return;
    setBusy(d.id);
    try {
      await what();
      undoIsOver(d.id);
      setDocs((list) => list?.filter((x) => x.id !== d.id) ?? list);
      setSaid(done);
      onChange();
      // Its buttons are gone with it: the words that say what became of it are next.
      requestAnimationFrame(() => words.current?.focus({ preventScroll: true }));
    } catch {
      setSaid("That didn't work. Try again.");
    } finally {
      setBusy(null);
      setAsking(null);
    }
  };
  const forGood = source.deleteForever;
  return (
    <ActionSheet open={open} onOpenChange={setOpen} title="Deleted designs" note={forGood ? "They stay on this phone until you delete them for good." : "Put one back to use it again."} full>
      {/* There from the start, or a screen reader misses its words. */}
      <p ref={words} tabIndex={-1} className="sh-deleted-said" role="status">{said && phrase(said)}</p>
      {failed ? (
        <div className="sh-simple-failed" role="alert">
          <p>{phrase("This list did not load.")}</p>
          <Button className="sh-deleted-act" onClick={load}>{phrase("Try again")}</Button>
        </div>
      ) : !docs ? (
        <div className="sh-deleted" aria-hidden="true">{[0, 1].map((n) => <Skeleton key={n} height={132} />)}</div>
      ) : !docs.length ? (
        !said && <p className="sh-deleted-none">{phrase("Nothing here. A design you delete comes here first.")}</p>
      ) : (
        <ul className="sh-deleted">
          {docs.map((d) => (
            <Row
              key={d.id}
              doc={d}
              busy={busy === d.id}
              asking={asking === d.id}
              onBack={d.can.trash ? undefined : () => void act(d, () => source.restore(d), "It is back in Your designs.")}
              onAsk={forGood && ((on) => setAsking(on ? d.id : null))}
              onForGood={() => forGood && void act(d, () => deleteForGood(source, d), "Deleted for good.")}
            />
          ))}
        </ul>
      )}
    </ActionSheet>
  );
}

function Row({ doc, busy, asking, onBack, onAsk, onForGood }: { doc: HomeDoc; busy: boolean; asking: boolean; onBack?: () => void; onAsk?: (on: boolean) => void; onForGood: () => void }) {
  const id = useId();
  const keep = useRef<HTMLButtonElement>(null);
  const ask = useRef<HTMLButtonElement>(null);
  const was = useRef(asking);
  // The question takes the place of the buttons: focus goes to the safe answer, and back to where it was asked.
  useEffect(() => {
    if (asking !== was.current) (asking ? keep : ask).current?.focus({ preventScroll: true });
    was.current = asking;
  }, [asking]);
  return (
    <li className="sh-deleted-row" role="group" aria-labelledby={`${id}n`}>
      <DesignPicture doc={doc} small />
      <span className="sh-deleted-words">
        <span id={`${id}n`} className="sh-deleted-name sh-name"><DesignName name={doc.name} /></span>
        <span className="sh-tile-when">{sentence(relativeTime(doc.trashedAt ?? doc.updated))}</span>
      </span>
      {asking ? (
        <>
          <p id={`${id}q`} className="sh-deleted-ask">{phrase("Delete it for good? You can't get it back.")}</p>
          <Button ref={keep} className="sh-deleted-act" aria-describedby={`${id}q`} onClick={() => onAsk?.(false)}>{phrase("No, keep it")}</Button>
          <Button className="sh-deleted-act" variant="danger" loading={busy} aria-describedby={`${id}q`} onClick={onForGood}>{phrase("Yes, delete it")}</Button>
        </>
      ) : (
        <>
          {onBack && <Button className="sh-deleted-act" icon={RotateCcw} loading={busy} aria-describedby={`${id}n`} onClick={onBack}>{phrase("Put it back")}</Button>}
          {onAsk && <Button ref={ask} className="sh-deleted-act is-quiet" aria-describedby={`${id}n`} onClick={() => onAsk(true)}>{phrase("Delete for good")}</Button>}
        </>
      )}
    </li>
  );
}
