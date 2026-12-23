/**
 * Save or send, on a phone (docs/design/mobile-chat.md §7): each choice said by what it is for. The sheet stays open
 * and the tapped row says how it went, so there is no toast to catch. "Print it for me" becomes a first row here when
 * it exists; the button that opens this sheet stays the only one.
 */
import { Box, ImageDown, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FileSent } from "../../ai/phoneChat";
import { phrase } from "../../i18n";
import { ActionSheet, SheetRow } from "../../ui/components/ActionSheet";

type Which = "share" | "file" | "picture";
type State = "idle" | "busy" | "done" | "saved" | "failed";

export interface SaveSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Hands a picture to the phone's share sheet; whether it was sent. Leave it out where the phone can't share files. */
  onShare?: () => Promise<boolean>;
  /** Shares the file for a 3D printer, or saves it where the phone does not share such files. */
  onFile: () => Promise<FileSent>;
  /** It starts with the phone's share sheet. */
  sharesFile?: boolean;
  /** Keeps a picture on this phone; whether it worked. */
  onPicture: () => Promise<boolean>;
  /** Somebody else's design: it is not kept among this person's. */
  notYours?: boolean;
}

const ROWS = [
  { which: "file", icon: Box, label: "File for 3D printing", hint: "A 3MF file. Most 3D print shops can open it.", done: "Done" },
  { which: "share", icon: Send, label: "Send a picture", hint: "To family or friends", done: "Done" },
  { which: "picture", icon: ImageDown, label: "Picture", hint: "Keep it on this phone", done: "Picture saved" },
] as const;

const FILE_STATE: Record<FileSent, State> = { shared: "done", saved: "saved", closed: "idle", failed: "failed" };

const IDLE: Record<Which, State> = { share: "idle", file: "idle", picture: "idle" };

export function SaveSheet({ open, onOpenChange, onShare, onFile, sharesFile, onPicture, notYours }: SaveSheetProps) {
  const [state, setState] = useState(IDLE);
  const [said, setSaid] = useState("");
  const visit = useRef(0);
  // Each opening starts clean: the last visit's ticks would say this design is saved when it has changed since.
  useEffect(() => {
    if (!open) return;
    visit.current++;
    setState(IDLE);
    setSaid("");
  }, [open]);
  const words = (r: (typeof ROWS)[number], s: State) => (s === "busy" ? "One moment…" : s === "done" ? r.done : s === "saved" ? "Saved to your downloads. Send it from there." : s === "failed" ? "That didn't work. Tap to try again." : r.which === "file" && sharesFile ? "Send it to a 3D print shop, or save it" : r.hint);
  const start = async (r: (typeof ROWS)[number]) => {
    const mine = visit.current;
    const set = (s: State) => {
      if (mine !== visit.current) return;
      setState((all) => ({ ...all, [r.which]: s }));
      setSaid(s === "idle" ? "" : words(r, s));
    };
    set("busy");
    // Closing the phone's share sheet without picking anyone is a change of mind, not a failure.
    if (r.which === "file") return set(FILE_STATE[await onFile().catch(() => "failed" as const)]);
    const ok = await ((r.which === "share" ? onShare : onPicture)?.() ?? Promise.resolve(false)).catch(() => false);
    set(ok ? "done" : r.which === "share" ? "idle" : "failed");
  };
  return (
    <ActionSheet open={open} onOpenChange={onOpenChange} title="Save or send" note={notYours ? undefined : "Your design is already kept here."}>
      {ROWS.filter((r) => r.which !== "share" || onShare).map((r) => (
        <SheetRow key={r.which} tile icon={r.icon} label={r.label} hint={words(r, state[r.which])} busy={state[r.which] === "busy"} done={state[r.which] === "done" || state[r.which] === "saved"} onSelect={() => void start(r)} />
      ))}
      <p className="ui-sr-only" role="status">{phrase(said)}</p>
    </ActionSheet>
  );
}
