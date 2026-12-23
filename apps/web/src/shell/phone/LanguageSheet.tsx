/**
 * The languages, one tap into the Menu: each by its own name in its own letters, so that someone who cannot read the
 * one that is on still finds theirs.
 */
import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { currentLanguage, type Language, LANGUAGES, languageInfo, phrase, useI18n } from "../../i18n";
import { Spinner } from "../../ui";
import { ActionSheet } from "../../ui/components/ActionSheet";

/** Under the Menu's row: the language that is on, then two others, so that the row says what it is in more than one script. */
export const languageHint = (on: Language): string => `${[languageInfo(on), ...LANGUAGES.filter((l) => l.code !== on)].slice(0, 3).map((l) => l.native).join(" · ")} …`;

export function LanguageSheet({ open, onOpenChange, onClosed }: { open: boolean; onOpenChange: (open: boolean) => void; onClosed?: () => void }) {
  const { language, setLanguage } = useI18n();
  const [loading, setLoading] = useState<Language | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (open) setFailed(false);
  }, [open]);
  const pick = async (code: Language) => {
    if (loading) return;
    setFailed(false);
    setLoading(code);
    // Its words come over the internet the first time.
    await setLanguage(code);
    setLoading(null);
    if (currentLanguage() === code) onOpenChange(false);
    else setFailed(true);
  };
  return (
    <ActionSheet open={open} onOpenChange={onOpenChange} title="Language" onClosed={onClosed}>
      {LANGUAGES.map((l) => (
        <button key={l.code} type="button" lang={l.code} className="ui-asheet-row" aria-pressed={l.code === language} aria-busy={l.code === loading || undefined} onClick={() => void pick(l.code)}>
          <span className="ui-asheet-icon" aria-hidden="true">{l.code === loading ? <Spinner size={24} label="" /> : l.code === language && <Check size={24} />}</span>
          <span className="ui-asheet-words">{l.native}</span>
        </button>
      ))}
      <p className={failed ? "ui-asheet-wait" : "ui-sr-only"} role="status">{failed && phrase("Check your internet, then try again.")}</p>
    </ActionSheet>
  );
}
