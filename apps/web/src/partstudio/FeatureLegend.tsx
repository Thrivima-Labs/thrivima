/**
 * "What do the colours mean?" (docs/design/feature-icon-language.md): a
 * small card above the feature list, shown by itself once per viewer, the
 * first time a tree has features to colour, and again from the list's menu.
 * Each class is named in words with an example glyph, so the card itself
 * never relies on colour.
 */
import { phrase } from "../i18n";
import { X } from "lucide-react";
import { useState } from "react";
import { IconButton } from "../ui";
import { featureKindIcon } from "../ui/icons/cad/core";
import { FEATURE_CLASSES, featureClassName, type FeatureClass } from "../ui/icons/featureClass";
import { usePersistentState } from "../ui/lib/persist";

/** A glyph that stands for the class in the legend: its most common member. */
const SAMPLE: Record<FeatureClass, [string, string?]> = {
  sketch: ["sketch"],
  add: ["extrude"],
  cut: ["hole"],
  pattern: ["linear_pattern"],
  modify: ["fillet"],
  assembly: ["mate", "revolute"],
  reference: ["plane"],
};

export const LEGEND_SEEN_KEY = "featureLegend.dismissed";

/** Whether the card shows: once by itself while the tree has features, and whenever the menu asks. */
export function useFeatureLegend(hasFeatures: boolean) {
  const [dismissed, setDismissed] = usePersistentState<boolean>(LEGEND_SEEN_KEY, false);
  const [asked, setAsked] = useState(false);
  return {
    open: asked || (!dismissed && hasFeatures),
    show: () => setAsked(true),
    dismiss: () => {
      setAsked(false);
      setDismissed(true);
    },
  };
}

export function FeatureLegend({ onDismiss }: { onDismiss: () => void }) {
  return (
    <section className="ps-legend" aria-labelledby="ps-legend-title">
      <header className="ps-legend-head">
        <h3 id="ps-legend-title" className="ps-legend-title">{phrase("What the colours mean")}</h3>
        <IconButton size={24} icon={X} label="Close the colour key" description="Open it again from the Features list's view menu." onClick={onDismiss} />
      </header>
      <ul className="ps-legend-list">
        {FEATURE_CLASSES.map((c) => {
          const [kind, op] = SAMPLE[c.id];
          const Glyph = featureKindIcon(kind, op);
          return (
            <li key={c.id} className={`ps-legend-item ${featureClassName(c.id)}`}>
              <Glyph className="fc-glyph" size={16} aria-hidden="true" />
              <span className="ps-legend-text">
                <span className="ps-legend-label fc-label">{c.label}</span>
                <span className="ps-legend-examples">{c.examples}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="ps-legend-foot">{phrase("Each feature also keeps its own glyph and its type in words, so colour is never the only clue.")}</p>
    </section>
  );
}
