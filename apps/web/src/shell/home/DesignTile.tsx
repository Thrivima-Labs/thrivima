/** One of the person's designs on a phone's simple home: its picture, its name, when it was last changed, its menu. */
import { EllipsisVertical } from "lucide-react";
import type { MouseEvent } from "react";
import { useI18n } from "../../i18n";
import { relativeTime } from "../../ui";
import { DesignPicture } from "./DesignPicture";
import type { HomeDoc } from "./types";

export function DesignTile({ doc, onMenu }: { doc: HomeDoc; onMenu: () => void }) {
  const { t } = useI18n();
  // Someone else's design with nothing to do to it: no menu that opens empty.
  const canDo = !doc.can.rename || !doc.can.duplicate || !doc.can.trash;
  const onContextMenu = (e: MouseEvent) => {
    if (!canDo) return;
    e.preventDefault();
    onMenu();
  };
  return (
    <li className="sh-tile" data-doc-id={doc.id} onContextMenu={onContextMenu}>
      <DesignPicture doc={doc} />
      <span className="sh-tile-words">
        <a className="sh-tile-name sh-name" href={`#/${doc.path}`} draggable={false}><DesignName name={doc.name} /></a>
        <span className="sh-tile-when">{sentence(relativeTime(doc.updated))}</span>
      </span>
      {canDo && (
        <button type="button" className="sh-tile-more" aria-label={t("doc.actionsFor", { name: doc.name })} aria-haspopup="dialog" onClick={onMenu}>
          <EllipsisVertical size={22} aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

/** "Box for gran… 2": a name cut short keeps the number that tells a copy from its first (make.ts, copyName). In a `.sh-name`. */
export function DesignName({ name }: { name: string }) {
  const [, first = name, number] = /^(.*\S)(\s\d{1,2})$/.exec(name) ?? [];
  return <><span>{first}</span>{number && <span>{number}</span>}</>;
}

/** "just now" stands on a line of its own here. */
export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
