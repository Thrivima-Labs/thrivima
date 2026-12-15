/**
 * Preferences, Keyboard: push to talk (pushToTalk.ts) and the way into the
 * shortcut editor, which loads only when opened.
 */
import { phrase } from "../i18n";
import { Keyboard } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { PTT_DEFAULT, setPushToTalk, usePushToTalk } from "../ai/voice/pushToTalk";
import { Button, formatShortcut, Toggle } from "../ui";

const ShortcutsEditor = lazy(() => import("./ShortcutsEditor"));

export function KeyboardPrefs() {
  const ptt = usePushToTalk();
  const [editing, setEditing] = useState(false);
  const key = formatShortcut(ptt.binding ?? PTT_DEFAULT);
  return (
    <section className="sh-prefs-section" aria-labelledby="sh-prefs-keyboard">
      <h3 id="sh-prefs-keyboard" className="sh-prefs-title">
        {phrase("Keyboard")}
      </h3>
      <Toggle
        checked={ptt.enabled}
        onCheckedChange={setPushToTalk}
        label={`Hold ${key} to talk`}
        description={
          ptt.binding
            ? `In a Component or an Assembly, hold ${key} to speak to Gemini and let go for the answer. Not while you type in a field.`
            : "Push to talk has no key: give it one in the shortcuts."
        }
        labelPosition="start"
      />
      <div>
        <Button icon={Keyboard} onClick={() => setEditing(true)}>
          {phrase("Customize shortcuts…")}
        </Button>
      </div>
      {editing && (
        <Suspense fallback={null}>
          <ShortcutsEditor open={editing} onOpenChange={setEditing} />
        </Suspense>
      )}
    </section>
  );
}
