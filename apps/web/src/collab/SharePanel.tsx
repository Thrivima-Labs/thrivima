/**
 * Share, as the page opens it (S4's header and palette): the dialog itself
 * (ShareDialog.tsx, plan 4.10 task 6) loads on first use. Every role may
 * open it: owners manage access and links, everyone else gets the read-only
 * view with who to ask. `readOnly` forces that view.
 */
import { lazy, Suspense } from "react";
import type { Me } from "../api/types";

const ShareDialog = lazy(() => import("./ShareDialog"));

export function SharePanel({ docId, onClose, me, readOnly }: { docId: string; onClose: () => void; me?: Me; readOnly?: boolean }) {
  return (
    <Suspense fallback={null}>
      <ShareDialog docId={docId} me={me} onClose={onClose} readOnly={readOnly} />
    </Suspense>
  );
}
