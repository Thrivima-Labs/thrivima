/**
 * The way back from the expert view (docs/design/mobile-chat.md §7), in words, wherever a phone shows all the tools: first
 * in the header's panel, and on the home page. The way there is the last row of the simple view's Menu (MoreSheet.tsx).
 */
import { ChevronLeft } from "lucide-react";
import { Button, setPhoneView, usePhone, useSimpleView } from "../../ui";

/** `onSimple` also takes the person to a page that has a simple view, where this one has none. */
export function ViewSwitch({ onSimple }: { onSimple?: () => void }) {
  const phone = usePhone();
  const simple = useSimpleView();
  // Chosen already, on a page (a Drawing) that has no simple view.
  if (!phone || simple) return null;
  return (
    <Button className="sh-view-switch" icon={ChevronLeft} onClick={() => (setPhoneView("simple"), onSimple?.())}>
      Back to simple view
    </Button>
  );
}
