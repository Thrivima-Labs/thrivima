/**
 * What is on a phone's screen from the tap on "Make it" until the design's own page shows the request at work
 * (making.ts): that page as it will look, header, stage and box, so that nothing changes when it takes over. It is made
 * of the page's own parts (SimpleStage, the header) and its own classes; what is not there yet is left out, and what is
 * there works: the way back, the coins and Stop.
 */
import { Square } from "lucide-react";
import { useEffect, useRef } from "react";
import { SimpleStage, useFresh } from "../../ai/agent/SimpleStage";
import { sendWord, simplePlaceholder } from "../../ai/agent/simpleTalk";
import { phrase } from "../../i18n";
import { Spinner } from "../../ui";
import { ICON_STROKE } from "../../ui/components/cx";
import { lineLost, watchLine } from "../../ui/lib/parts";
import { SimplePlace } from "../AppHeader";
import { CoinButton } from "./CoinButton";
import { type Making, noteMaking } from "./making";
import { leaveMaking, stopMakingByHand } from "./makingStop";
// The chat's sheets, all of them and in its order (AgentPanel.tsx): they are one file, which the first to ask puts in place.
import "../../ai/voice/voice.css";
import "../../ai/ads/ads.css";
import "../../ai/agent/agent.css";
import "../../ai/agent/phone.css";
import "./messageBox.css";
import "./phone.css";
import "./making.css";

export function MakingStage({ making }: { making: Making }) {
  const box = useRef<HTMLDivElement>(null);
  const { docId, started } = making;
  // Stop comes up under the thumb that has just pressed "Make it": a second tap of a double tap must not land on it.
  const fresh = useFresh(started, 1500);
  useEffect(() => {
    // The button that was pressed is gone, and with it the focus and the keyboard.
    (document.activeElement as HTMLElement | null)?.blur?.();
    box.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const say = () => noteMaking(docId, { offline: lineLost() });
    if (lineLost()) say();
    return watchLine(say);
  }, [docId]);
  return (
    <div className="sh-doc sh-making" data-simple="" data-over={making.over ? "" : undefined} inert={making.over || undefined}>
      <header className="sh-header is-compact is-simple" aria-label={phrase("Design")}>
        {/* Heard at once, done in a moment (makingStop.ts leaveMaking). */}
        <div className="sh-header-start" aria-busy={making.home || undefined} onClickCapture={(e) => (e.preventDefault(), leaveMaking())}>
          <SimplePlace name={making.name} />
        </div>
        <CoinButton />
        <span className="sh-making-more" />
      </header>
      <div className="sh-making-view">
        <div ref={box} role="status" tabIndex={-1}>
          <SimpleStage mode="working" live={making.live} prompt={making.words} />
        </div>
      </div>
      <div className="phone-chat" data-compact="phone" data-state="collapsed">
        <div className="phone-chat-layer">
          <div className="ai-panel ai-agent is-phone is-simple">
            <div className="ai-composer ai-phone-dock">
              <div className="ai-phone-row">
                <div className="ai-phone-pill tv-box is-rest ai-phone-overlay">
                  <div className="ai-phone-box sh-making-words"><span className="ai-phone-ph">{simplePlaceholder({ empty: true, picked: false, readOnly: false, busy: true })}</span></div>
                  <div className="tv-box-foot">
                    {fresh ? (
                      <button key="busy" type="button" className="tv-send has-word is-busy" aria-busy="true" aria-disabled="true"><Spinner size={20} label="" />{phrase(sendWord({ empty: true, asks: false, readOnly: false }))}</button>
                    ) : (
                      <button key="stop" type="button" className="tv-send has-word is-quiet" onClick={() => stopMakingByHand()}><Square size={14} fill="currentColor" {...ICON_STROKE} aria-hidden="true" />{phrase("Stop")}</button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
