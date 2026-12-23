/** The box on the key ring tag's card: a name goes on the tag itself, at once and free (nameTag.ts). */
import { type FormEvent, useRef, useState } from "react";
import { phrase, phraseWith } from "../../../i18n";
import { Button } from "../../../ui";
import { canCut, NAME_MAX, tidyName } from "./nameTag";
import "./nameTag.css";

export function NameBox({ onPut }: { onPut: (name: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  /** Pressed with nothing in it. */
  const [asked, setAsked] = useState(false);
  const name = tidyName(typed);
  const why = !canCut(name) ? phrase("It can't make these letters yet. Write the name in English letters.")
    : asked && !name ? phrase("First type your name.")
    : typed.length >= NAME_MAX ? phraseWith("{n} letters at most.", { n: NAME_MAX }) : null;
  const put = (e: FormEvent) => {
    e.preventDefault();
    if (name && canCut(name)) return onPut(name);
    setAsked(true);
    input.current?.focus();
  };
  return (
    <form className="ex-name" onSubmit={put}>
      <div className="ex-name-row">
        <input ref={input} type="text" value={typed} maxLength={NAME_MAX} aria-label={phrase("Your name")} placeholder={phrase("Your name")} aria-invalid={!canCut(name) || undefined} autoComplete="off" autoCapitalize="words" autoCorrect="off" spellCheck={false} enterKeyHint="done" onChange={(e) => (setTyped(e.target.value), setAsked(false))} />
        <Button className="ai-card-act" type="submit" variant="primary">{phrase("Put it on")}</Button>
      </div>
      {why && <p className="ex-name-why">{why}</p>}
    </form>
  );
}
