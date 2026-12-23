/**
 * Export on a phone: a sheet instead of the header's menu, which opened on nine grey rows (docs/design/mobile-chat.md
 * §8). What works comes first; what doesn't is one row that says why, in words, when it is tapped.
 */
import { ChevronDown, Download, FileDown, LogIn } from "lucide-react";
import { useRef, useState } from "react";
import { phrase } from "../../i18n";
import { Button, type MenuItem } from "../../ui";
import { ActionSheet, SheetGroup, SheetRow } from "../../ui/components/ActionSheet";
import { endGuest, useGuestSession } from "../guest";
import { type ExportRow, otherReasons, phoneExports, type PhoneExports } from "./exportModel";

const isAction = (i: MenuItem): i is Extract<MenuItem, { onSelect: () => void }> & { kind?: "item" } => i.kind === undefined || i.kind === "item";

export function ExportSheet({ items }: { items: () => MenuItem[] }) {
  const guest = useGuestSession();
  // Taken as it opens: the sheet does not change under a finger while a rebuild runs.
  const [list, setList] = useState<PhoneExports | null>(null);
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState(false);
  const next = useRef<(() => void) | null>(null);
  const then = (run: () => void) => () => {
    next.current = run;
    setOpen(false);
  };
  const rows = (of: ExportRow[]) => of.map((r) => <SheetRow key={r.id} icon={r.icon ?? FileDown} label={r.label} hint={r.hint} onSelect={then(r.onSelect)} />);
  const later = list ? (guest ? otherReasons(list.later) : list.later) : [];
  const names = list?.signIn ?? [];
  return (
    <>
      <Button
        variant="ghost"
        icon={Download}
        className="sh-export"
        aria-haspopup="dialog"
        onClick={() => {
          setList(phoneExports(items().filter(isAction)));
          setWhy(false);
          setOpen(true);
        }}
      >
        Export
      </Button>
      <ActionSheet
        open={open}
        onOpenChange={setOpen}
        title="Export"
        onClosed={() => {
          const run = next.current;
          next.current = null;
          run?.();
        }}
      >
        {list && (
          <>
            {list.files.length > 0 && <SheetGroup label="Files">{rows(list.files)}</SheetGroup>}
            {list.pictures.length > 0 && <SheetGroup label="Pictures">{rows(list.pictures)}</SheetGroup>}
            {list.making.length > 0 && <SheetGroup label="For the workshop">{rows(list.making)}</SheetGroup>}
            {guest && names.length > 0 && (
              <SheetGroup>
                <SheetRow icon={LogIn} label="Sign in for more file types" hint={names.map((n) => phrase(n)).join(", ")} onSelect={then(() => endGuest())} />
              </SheetGroup>
            )}
            {later.length > 0 && (
              <SheetGroup>
                <button type="button" className="ui-asheet-row phone-export-why" aria-expanded={why} onClick={() => setWhy((w) => !w)}>
                  <span className="ui-asheet-icon" aria-hidden="true"><ChevronDown size={22} /></span>
                  <span className="ui-asheet-words"><span className="ui-asheet-label">{phrase("Not possible yet")}</span></span>
                </button>
                {why && (
                  <ul className="phone-export-later">
                    {later.map((r) => (
                      <li key={r.id}>
                        <span>{phrase(r.label)}</span>
                        <span className="ui-asheet-hint">{phrase(r.hint)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </SheetGroup>
            )}
          </>
        )}
      </ActionSheet>
    </>
  );
}
