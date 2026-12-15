import { Fragment, type ReactNode } from "react";
import { parseTex, type TexNode } from "./latex";
import { parseMarkdown, type MdBlock, type MdInline, type MdItem, type MdList } from "./markdownParse";

export function Markdown({ text }: { text: string }) {
  const blocks = parseMarkdown(text);
  if (!blocks.length) return null;
  return <div className="ai-md">{blocks.map((b, i) => <Block key={i} node={b} />)}</div>;
}

function Block({ node }: { node: MdBlock }) {
  if (node.t === "p") return <p>{inlines(node.c)}</p>;
  if (node.t === "h") {
    const Tag = (`h${node.n}` as "h1" | "h2" | "h3");
    return <Tag>{inlines(node.c)}</Tag>;
  }
  if (node.t === "pre") return <pre className="code"><code>{node.v}</code></pre>;
  if (node.t === "math") return <Latex tex={node.v} display />;
  if (node.t === "table") {
    return (
      <table className="md-table">
        <thead><tr>{node.head.map((c, j) => <th key={j}>{inlines(c)}</th>)}</tr></thead>
        <tbody>
          {node.rows.map((r, j) => (
            <tr key={j}>{r.map((c, k) => <td key={k}>{inlines(c)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    );
  }
  return <List node={node} />;
}

function List({ node }: { node: MdList }) {
  const Tag = node.t === "ol" ? "ol" : "ul";
  return (
    <Tag>
      {node.items.map((item, i) => <Item key={i} item={item} />)}
    </Tag>
  );
}

function Item({ item }: { item: MdItem }) {
  return (
    <li>
      {inlines(item.c)}
      {item.nested ? <List node={item.nested} /> : null}
    </li>
  );
}

function inlines(nodes: MdInline[]): ReactNode {
  return nodes.map((n, i) => {
    if (n.t === "text") return <Fragment key={i}>{n.v}</Fragment>;
    if (n.t === "code") return <code key={i}>{n.v}</code>;
    if (n.t === "strong") return <strong key={i}>{inlines(n.c)}</strong>;
    if (n.t === "em") return <em key={i}>{inlines(n.c)}</em>;
    return <Latex key={i} tex={n.v} />;
  });
}

export function Latex({ tex, display = false }: { tex: string; display?: boolean }) {
  const nodes = parseTex(tex);
  const inner = texNodes(nodes);
  if (display) return <div className="ai-tex ai-tex--display">{inner}</div>;
  return <span className="ai-tex">{inner}</span>;
}

function texNodes(nodes: TexNode[]): ReactNode {
  return nodes.map((n, i) => {
    if (n.t === "t") return <Fragment key={i}>{n.v}</Fragment>;
    if (n.t === "it") return <span key={i} className="ai-tex-it">{n.v}</span>;
    if (n.t === "rm") return <span key={i} className="ai-tex-rm">{texNodes(n.c)}</span>;
    if (n.t === "sup") return <sup key={i}>{texNodes(n.c)}</sup>;
    if (n.t === "sub") return <sub key={i}>{texNodes(n.c)}</sub>;
    if (n.t === "sqrt") return <span key={i} className="ai-tex-sqrt">{texNodes(n.c)}</span>;
    return (
      <span key={i} className="ai-tex-frac">
        <span className="ai-tex-frac-num">{texNodes(n.n)}</span>
        <span className="ai-tex-frac-den">{texNodes(n.d)}</span>
      </span>
    );
  });
}
