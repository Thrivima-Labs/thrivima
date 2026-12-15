/**
 * A Generate image card in the Assistant's chat: four product pictures of a
 * part made with Google's image model (or one picture the user described) to
 * choose from; the chosen one opens large, with Download. Pictures fill in as
 * they arrive; one that failed can be retried on its own, and a description
 * typed under the card makes another picture of the same part.
 */
import { phrase } from "../../i18n";
import { CircleAlert, Download, ImagePlus, LayoutGrid, RotateCcw, Sparkles } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { Button, Input, Spinner } from "../../ui";
import { ICON_STROKE } from "../../ui/components/cx";
import { download, safeFileName } from "../../tabs/exports";
import { adImagesVersion, getAdImage, isAdLive, subscribeAdImages } from "./adStore";
import type { AdEntry } from "./runAd";
import "./ads.css";

export interface AdCardProps {
  /** The chat entry's id: where its pictures are kept (adStore). */
  id: string;
  ad: AdEntry;
  onChoose(i: number | null): void;
  onRetry(i: number): void;
  /** Make a new set (the pictures are gone, or the user wants others). */
  onAgain(): void;
  /** Make a picture of the same part as described. */
  onDescribe?(prompt: string): void;
}

export function AdCard({ id, ad, onChoose, onRetry, onAgain, onDescribe }: AdCardProps) {
  useSyncExternalStore(subscribeAdImages, adImagesVersion);
  const [words, setWords] = useState("");
  const pic = (i: number) => getAdImage(id, i);
  const many = ad.tiles.length > 1;
  const what = ad.prompt ? `Picture of ${ad.name}` : `Images of ${ad.name}`;
  const head = (
    <p className="ai-ad-head">
      <Sparkles size={14} {...ICON_STROKE} aria-hidden="true" />
      <span>Google AI · {ad.prompt ? `“${ad.prompt}”` : ad.name}</span>
    </p>
  );
  const describe = onDescribe && (
    <form
      className="ai-ad-describe"
      onSubmit={(e) => {
        e.preventDefault();
        const w = words.trim();
        if (!w) return;
        onDescribe(w);
        setWords("");
      }}
    >
      <Input aria-label={`Describe a picture of ${ad.name}`} placeholder={phrase("Describe a picture: on an oak desk, in blue…")} value={words} onChange={(e) => setWords(e.target.value)} />
      <Button type="submit" size="sm" variant="secondary" icon={ImagePlus} disabled={!words.trim()} disabledReason="Describe the picture first.">{phrase("Generate")}</Button>
    </form>
  );

  // Made in an earlier session: the chat kept the card, not the pictures (nor the requests that were making them).
  if (!isAdLive(id)) {
    return (
      <section className="ai-ad" aria-label={what}>
        {head}
        <p className="ai-ad-note">{many ? "These pictures were" : "This picture was"} made in an earlier session and {many ? "were" : "was"} not kept.</p>
        <div className="ai-ad-actions"><Button size="sm" variant="primary" icon={RotateCcw} onClick={onAgain}>{many ? "Make new ones" : "Make it again"}</Button></div>
      </section>
    );
  }

  const chosen = ad.chosen ?? null;
  const big = chosen != null ? pic(chosen) : null;
  if (chosen != null && big) {
    const t = ad.tiles[chosen];
    return (
      <section className="ai-ad ai-ad--open" aria-label={`${t.label} image of ${ad.name}`}>
        {head}
        <img className="ai-ad-big" src={big.url} alt={`${t.label} image of ${ad.name}`} />
        <div className="ai-ad-actions">
          <span className="ai-ad-label">{t.label}</span>
          {many && <Button size="sm" variant="secondary" icon={LayoutGrid} onClick={() => onChoose(null)}>{phrase("See all")} {ad.tiles.length}</Button>}
          <Button size="sm" variant="primary" icon={Download} onClick={() => download(big.blob, `${safeFileName(`${ad.name} - ${t.label}`, "product")}.png`)}>{phrase("Download")}</Button>
        </div>
      </section>
    );
  }

  const working = ad.tiles.some((t) => t.status === "working");
  // Why pictures failed, once each: a key or billing problem fails all four with the same words.
  const errors = [...new Set(ad.tiles.filter((t) => t.status === "error" && t.error).map((t) => t.error as string))];
  return (
    <section className="ai-ad" aria-label={what} aria-busy={working}>
      {head}
      <ul className={`ai-ad-grid${many ? "" : " is-single"}`}>
        {ad.tiles.map((t, i) => {
          const p = pic(i);
          return (
            <li key={t.style} className={`ai-ad-tile is-${t.status}`}>
              {t.status === "done" && p ? (
                <button type="button" className="ai-ad-pick" onClick={() => onChoose(i)} aria-label={`Open the ${t.label} image`}>
                  <img src={p.url} alt={`${t.label} image of ${ad.name}`} />
                </button>
              ) : t.status === "error" ? (
                <div className="ai-ad-fail">
                  <CircleAlert size={16} {...ICON_STROKE} aria-hidden="true" />
                  <span>{phrase("Not made")}</span>
                  <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => onRetry(i)} aria-label={`Retry the ${t.label} image`}>{phrase("Retry")}</Button>
                </div>
              ) : (
                <div className="ai-ad-wait"><Spinner size={16} label={`Making the ${t.label} image`} /></div>
              )}
              <span className="ai-ad-tile-label">{t.label}</span>
            </li>
          );
        })}
      </ul>
      {errors.map((e) => (
        <p key={e} className="ai-ad-error" role="alert"><CircleAlert size={14} {...ICON_STROKE} aria-hidden="true" />{e}</p>
      ))}
      <p className="ai-ad-note">
        {working
          ? `Making ${many ? `${ad.tiles.length} pictures` : "the picture"} with Nano Banana, Google's image model, from your model…`
          : `Click ${many ? "a picture" : "the picture"} to open it. Check that it matches the real part before you use it.`}
      </p>
      {!working && (
        <div className="ai-ad-actions"><Button size="sm" variant="ghost" icon={RotateCcw} onClick={onAgain}>{many ? `Make ${ad.tiles.length} new ones` : "Make another"}</Button></div>
      )}
      {!working && describe}
    </section>
  );
}
