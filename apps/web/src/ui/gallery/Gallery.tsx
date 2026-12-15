/**
 * Dev-only component gallery (#/__ui). Each design-system area drops a
 * module into ./sections/ that exports `title`, `order` and a default
 * component; the gallery collects them, so parallel work never edits a
 * shared index file.
 */
import { type ComponentType, useEffect, useMemo, useState } from "react";
import type { AppPrefs } from "../../shell/prefs";
import "./gallery.css";

interface SectionModule {
  default: ComponentType;
  title?: string;
  order?: number;
}

const modules = import.meta.glob<SectionModule>("./sections/*.tsx", { eager: true });

export function Gallery({ prefs }: { prefs: AppPrefs }) {
  const sections = useMemo(
    () =>
      Object.entries(modules)
        .map(([path, m]) => ({ id: path.replace(/^.*\/(.*)\.tsx$/, "$1"), title: m.title ?? path, order: m.order ?? 100, Section: m.default }))
        .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)),
    [],
  );
  const [only, setOnlyState] = useState<string | null>(sectionFromHash);
  // A pasted or edited #/__ui?section=x link switches sections without a reload.
  useEffect(() => {
    const on = () => setOnlyState(sectionFromHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  // The address follows the nav, so a section can be linked; replaceState fires no hashchange.
  const setOnly = (id: string | null) => {
    setOnlyState(id);
    window.history.replaceState(null, "", id ? `#/__ui?section=${id}` : "#/__ui");
  };
  const shown = only ? sections.filter((s) => s.id === only) : sections;
  return (
    <div className="ui-gallery" data-testid="ui-gallery">
      <header className="ui-gallery-head">
        <strong>GraphiCAD UI gallery</strong>
        <nav aria-label="Gallery sections">
          <button type="button" className={only ? "" : "on"} onClick={() => setOnly(null)}>All</button>
          {sections.map((s) => (
            <button type="button" key={s.id} className={only === s.id ? "on" : ""} onClick={() => setOnly(s.id)}>{s.title}</button>
          ))}
        </nav>
        <button type="button" onClick={() => prefs.setTheme(prefs.theme === "dark" ? "light" : "dark")}>
          Theme: {prefs.theme === "dark" ? "Graphite" : "Paper"}
        </button>
      </header>
      <main className="ui-gallery-body">
        {shown.map(({ id, title, Section }) => (
          <section key={id} id={`gallery-${id}`} className="ui-gallery-section" aria-labelledby={`gallery-h-${id}`}>
            <h2 id={`gallery-h-${id}`}>{title}</h2>
            <Section />
          </section>
        ))}
        {!shown.length && <p>No gallery sections yet. Add a module to src/ui/gallery/sections/.</p>}
      </main>
    </div>
  );
}

function sectionFromHash(): string | null {
  return new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("section");
}
