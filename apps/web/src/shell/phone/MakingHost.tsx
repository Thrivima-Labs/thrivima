/**
 * Where the card of a design on its way (MakingStage.tsx) lives: beside the app and not in it, so it stays while the
 * home goes, the kernel loads and the design's screen is built under it. Its code comes with the first things the home
 * fetches ahead (warm.ts), and is there at the tap.
 */
import { type ComponentType, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { part } from "../../ui/lib/parts";
import { endMaking, type Making, makingNow, subscribeMaking } from "./making";
import { leaveMaking } from "./makingStop";

let Stage: ComponentType<{ making: Making }> | null = null;
/** Not lazy(): that shows its fallback first, and React waits 300 ms before it takes a fallback away again. */
const stage = part(() => import("./MakingStage"), { ahead: true });
export const loadMakingStage = (): Promise<void> => stage().then((m) => void (Stage = m.MakingStage), () => undefined);

export function MakingHost({ route }: { route: readonly string[] }) {
  const making = useSyncExternalStore(subscribeMaking, makingNow, () => null);
  const [, came] = useState(0);
  const missing = !!making && !Stage;
  useEffect(() => {
    if (missing) void loadMakingStage().then(() => came((n) => n + 1));
  }, [missing]);
  const inside = !!making?.docId && route[0] === "d" && route[1] === making.docId;
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !inside && making) {
      if (making.over) endMaking();
      // The phone's own Back, before the design's screen has the request: it has to be there to take it, so once more
      // there, and home from there.
      else if (route[0]) endMaking();
      else if (!leaveMaking()) window.history.forward();
    }
    was.current = inside;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inside]);
  // The request goes on without this page from here (shell/heldSessions.ts).
  const leave = !!making?.over && !!making.home;
  useEffect(() => {
    if (leave) window.history.back();
  }, [leave]);
  return making && Stage ? <Stage making={making} /> : null;
}
