/**
 * Comment bodies as a small, safe Markdown (plan 4.10 task 5): paragraphs,
 * "- " lists, **bold**, *italic*, `code`, [links](https://…) and mentions
 * (`@[Name](user:<id>)`) as chips. Text becomes React nodes, never HTML.
 */
import { Fragment, type ReactNode } from "react";

const INLINE = /(@\[([^\]\n]{1,100})\]\(user:[^)\s]{1,100}\))|(`([^`\n]+)`)|(\*\*([^*\n]+)\*\*)|(\*([^*\n]+)\*|_([^_\n]+)_)|(\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\))/g;

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE)) {
    const start = m.index ?? 0;
    if (start > at) out.push(text.slice(at, start));
    const k = `${key}-${i++}`;
    if (m[1]) out.push(<span key={k} className="co-mention">@{m[2]}</span>);
    else if (m[3]) out.push(<code key={k} className="co-md-code">{m[4]}</code>);
    else if (m[5]) out.push(<strong key={k}>{inline(m[6], k)}</strong>);
    else if (m[7]) out.push(<em key={k}>{inline(m[8] ?? m[9], k)}</em>);
    else if (m[10]) {
      out.push(
        <a key={k} className="co-md-link" href={m[12]} target="_blank" rel="noopener noreferrer">
          {m[11]}
        </a>,
      );
    }
    at = start + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** A comment body. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = text.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  return (
    <div className={className ? `co-body co-md ${className}` : "co-body co-md"}>
      {blocks.map((b, bi) => {
        const lines = b.split("\n");
        if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
          return (
            <ul key={bi}>
              {lines.map((l, li) => (
                <li key={li}>{inline(l.replace(/^\s*[-*]\s+/, ""), `${bi}.${li}`)}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={bi}>
            {lines.map((l, li) => (
              <Fragment key={li}>
                {li > 0 && <br />}
                {inline(l, `${bi}.${li}`)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
