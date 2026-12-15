import { phrase } from "../../i18n";
import { Sparkles } from "lucide-react";
import { useRef, useState } from "react";
import { Button, Textarea } from "../../ui";
import { MAKE_EXAMPLES } from "./make";
import "./home.css";

/**
 * Phones' Recent view (docs/design/mobile-chat.md §4.8): describe a part, and a new document
 * opens with its Component's chat already making it. The text is kept here, so a failed
 * create leaves it in the box to try again.
 */
export function MakeCard({ busy, blocked, onMake }: { busy: boolean; blocked: boolean; onMake: (prompt: string) => void }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const submit = () => {
    const prompt = text.trim();
    if (!prompt) box.current?.focus();
    else if (!busy && !blocked) onMake(prompt);
  };
  return (
    <section className="sh-make" aria-labelledby="sh-make-title">
      <h2 id="sh-make-title" className="sh-make-title">
        {phrase("What do you want to make?")}
      </h2>
      <form
        className="sh-make-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="sh-make-row">
          <Textarea
            ref={box}
            className="sh-make-box"
            rows={1}
            autoGrow
            maxRows={4}
            value={text}
            readOnly={busy}
            aria-labelledby="sh-make-title"
            placeholder={phrase("Describe a part")}
            enterKeyHint="go"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              submit();
            }}
          />
          <Button type="submit" variant="primary" icon={Sparkles} loading={busy} disabled={blocked} disabledReason="Another new document is opening">
            {phrase("Make it")}
          </Button>
        </div>
        <div className="sh-make-examples" role="group" aria-label={phrase("Examples")}>
          {MAKE_EXAMPLES.map((x) => (
            <button key={x.label} type="button" className="sh-make-chip" disabled={busy} onClick={() => setText(x.prompt)}>
              {x.label}
            </button>
          ))}
        </div>
      </form>
    </section>
  );
}
