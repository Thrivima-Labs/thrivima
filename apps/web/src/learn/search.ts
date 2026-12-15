/** Learn's search (plan M3 task 9): every topic whose words contain each word typed. Pure, for tests. */
import { t as tr } from "../i18n";
import { ALL_GUIDES as GUIDES } from "./guides/index";
import { LESSON_INDEX } from "./lessons/index";
import { TAB_TOPICS } from "./tabTopics";

export interface TopicHit {
  topic: string;
  title: string;
  sub: string;
}

interface ToolLike {
  kind: string;
  label: string;
  summary: string;
  category: string;
}

/** Tools first, then the tabs' tools, guides and lessons; a title match ranks above a body match within each. */
export function searchTopics(q: string, tools: readonly ToolLike[]): TopicHit[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const has = (text: string) => {
    const t = text.toLowerCase();
    return words.every((w) => t.includes(w));
  };
  const byTitle = (hits: (TopicHit & { titleHit: boolean })[]) => hits.sort((a, b) => Number(b.titleHit) - Number(a.titleHit)).map(({ titleHit: _t, ...h }) => h);
  return [
    ...byTitle(tools.filter((t) => has(`${t.label} ${t.summary} ${t.category}`)).map((t) => ({ topic: `tool:${t.kind}`, title: t.label, sub: t.summary, titleHit: has(t.label) }))),
    ...Object.entries(TAB_TOPICS)
      .filter(([, t]) => has(`${t.title} ${t.summary} ${t.kicker} ${t.steps.join(" ")}`))
      .map(([id, t]) => ({ topic: `tool:${id}`, title: t.title, sub: t.summary })),
    ...byTitle(GUIDES.filter((g) => has(`${g.title} ${g.body ?? ""} ${g.tags.join(" ")}`)).map((g) => ({ topic: `guide:${g.id}`, title: g.title, sub: tr("palette.guideSub", { minutes: g.minutes }), titleHit: has(g.title) }))),
    ...LESSON_INDEX.filter((l) => has(`${l.title} ${l.summary}`)).map((l) => ({ topic: `lesson:${l.id}`, title: l.title, sub: tr("palette.lessonSub", { minutes: l.minutes }) })),
  ];
}
