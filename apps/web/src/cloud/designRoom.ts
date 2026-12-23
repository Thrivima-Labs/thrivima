/**
 * What a free account can still make, in the words of the phone's simple view. Once it is full nothing makes room again:
 * deleted designs count too. Which designs can still be changed comes from the server's numbers, because "all you have"
 * is not true for everyone: a trial allows any number of them, and after it only the first ones can be changed.
 */
import { useEffect, useState } from "react";
import { PLAN_REQUIRED_EVENT } from "../api/http";
import { numText, phrase, t, tn } from "../i18n";
import { cloud } from "./registry";
import type { DesignRoom } from "./types";

export const FULL_TITLE = "Your free account is full";

export function fullText({ created, limit }: { created?: number; limit?: number }): string {
  if (!limit || created === undefined) return phrase("You can keep the designs you have, but not make new ones.");
  return created <= limit ? phrase("You can keep and change the designs you have, but not make new ones.") : tn("full.first", limit);
}

/** Said under the ready-made designs, before one is tapped; null when there is nothing to say. */
export function examplesNote({ full, limit, examples }: DesignRoom): string | null {
  if (examples === null) return null;
  if (full) return examples > 0 ? t("full.examples", { n: numText(examples) }) : null;
  return examples === 0 ? t("full.counts", { n: numText(limit) }) : null;
}

/** The signed-in account's room for designs, asked for again when the server has just refused one; null while there is no limit. */
export function useDesignRoom(wanted: boolean): DesignRoom | null {
  const [room, setRoom] = useState<DesignRoom | null>(null);
  useEffect(() => {
    if (!wanted) return setRoom(null);
    let live = true;
    const ask = () => void cloud.designRoom?.().then((r) => live && setRoom(r), () => undefined);
    ask();
    window.addEventListener(PLAN_REQUIRED_EVENT, ask);
    return () => {
      live = false;
      window.removeEventListener(PLAN_REQUIRED_EVENT, ask);
    };
  }, [wanted]);
  return room;
}
