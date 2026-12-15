/**
 * Visual branch & version DAG rail list (`VersionsPanel.tsx`).
 *
 * Rendering architecture:
 * - Each row splits its graph rail into two aligned SVGs inside `.co-graph-rail`:
 *   1. A fixed-height 1:1 head SVG (`TOP_H` px, NO `preserveAspectRatio="none"`)
 *      holding the crisp circle/diamond marker, C1-continuous cubic fork curve,
 *      and top rail segments aligned optically with the title line.
 *   2. A pure-vertical tail SVG stretching from `TOP_H` to `100%` of the row height
 *      so multi-line descriptions, review lines, or wrapped branch names NEVER
 *      stretch circles/diamonds and NEVER leave vertical gaps between rows.
 */
import { phrase } from "../i18n";
import { Archive, Ellipsis, GitBranch, GitCompare, GitMerge, GitPullRequestArrow, Lock, Milestone } from "lucide-react";
import type { MouseEvent } from "react";
import type { Version } from "../api/types";
import { Badge, Button, IconButton, type MenuItem, openContextMenuAt, plural, runCommand, Tooltip } from "../ui";
import { RelTime } from "./bits";
import type { BranchMeta, GraphBranch, GraphNode, PassLane } from "./branchGraph";
import { cx } from "./cx";
import { rovingKeys, rowMenu } from "./rowMenu";

export interface BranchGraphProps {
  nodes: readonly GraphNode[];
  maxLane: number;
  currentBranch: string;
  reviews: ReadonlyMap<string, { id: string; title: string }>;
  activity: ReadonlyMap<string, BranchMeta>;
  hasFilter: boolean;
  onClearFilter: () => void;
  menuForBranch: (b: GraphBranch) => () => MenuItem[];
  menuForVersion: (v: Version) => () => MenuItem[];
  onOpenVersion: (v: Version) => void;
}

const LANE_W = 14;
const PAD_X = 11;
/** Fixed 1:1 head box height; aligns the node center cleanly with the row title line. */
const TOP_H = 44;
const NODE_Y = 20;
const laneX = (lane: number) => PAD_X + lane * LANE_W;

const moreAt = (items: () => MenuItem[]) => (e: MouseEvent<HTMLButtonElement>) => {
  e.stopPropagation();
  const r = e.currentTarget.getBoundingClientRect();
  openContextMenuAt(Math.round(r.right - 8), Math.round(r.bottom + 4), items());
};

/**
 * Renders the 1:1 head SVG (node marker + fork curve + top lines) and the
 * flex-stretched pure-vertical tail SVG (zero distortion, zero gaps at any height).
 */
function GraphRail({
  railW,
  node,
  current,
}: {
  railW: number;
  node: GraphNode;
  current?: boolean;
}) {
  const cxX = laneX(node.lane);
  const dashed = node.kind === "archived" || (node.kind === "version" && node.archived);
  const fork = node.kind === "branch" ? node.forkFrom : null;
  const tailLines: PassLane[] = [...node.passLanes];
  if (node.lineBelow) {
    tailLines.push({ lane: node.lane, color: node.color, dashed });
  }

  return (
    <div className="co-graph-rail" style={{ width: railW }} aria-hidden="true">
      <svg
        className="co-graph-svg-head"
        width={railW}
        height={TOP_H}
        viewBox={`0 0 ${railW} ${TOP_H}`}
      >
        {node.passLanes.map((pl) => {
          const x = laneX(pl.lane);
          return (
            <line
              key={`p-${pl.lane}`}
              x1={x}
              y1={0}
              x2={x}
              y2={TOP_H}
              stroke={pl.color}
              strokeWidth={2}
              strokeOpacity={0.5}
              strokeDasharray={pl.dashed ? "3 3" : undefined}
            />
          );
        })}
        {fork && (
          <path
            d={`M ${laneX(fork.lane)} 0 C ${laneX(fork.lane)} ${NODE_Y * 0.65}, ${cxX} ${NODE_Y * 0.35}, ${cxX} ${NODE_Y}`}
            fill="none"
            stroke={fork.color}
            strokeWidth={2}
            strokeOpacity={0.85}
          />
        )}
        {node.lineAbove && (
          <line
            x1={cxX}
            y1={0}
            x2={cxX}
            y2={NODE_Y}
            stroke={node.color}
            strokeWidth={2}
            strokeOpacity={dashed ? 0.55 : 0.9}
            strokeDasharray={dashed ? "3 3" : undefined}
          />
        )}
        {node.lineBelow && (
          <line
            x1={cxX}
            y1={NODE_Y}
            x2={cxX}
            y2={TOP_H}
            stroke={node.color}
            strokeWidth={2}
            strokeOpacity={dashed ? 0.55 : 0.9}
            strokeDasharray={dashed ? "3 3" : undefined}
          />
        )}
        {node.kind === "branch" && (
          <>
            {current && <circle cx={cxX} cy={NODE_Y} r={8.5} fill={node.color} fillOpacity={0.18} />}
            <circle
              cx={cxX}
              cy={NODE_Y}
              r={current ? 5 : 4.25}
              fill={current ? node.color : "var(--bg-panel)"}
              stroke={node.color}
              strokeWidth={2}
            />
            {!current && node.mergedInto?.tipMerged && (
              <circle cx={cxX} cy={NODE_Y} r={1.8} fill="var(--merged)" />
            )}
          </>
        )}
        {node.kind === "version" && (
          <rect
            x={cxX - 3.75}
            y={NODE_Y - 3.75}
            width={7.5}
            height={7.5}
            rx={1.25}
            transform={`rotate(45 ${cxX} ${NODE_Y})`}
            fill="var(--bg-panel)"
            stroke={node.color}
            strokeWidth={1.9}
          />
        )}
        {node.kind === "archived" && (
          <circle
            cx={cxX}
            cy={NODE_Y}
            r={4}
            fill="var(--bg-panel)"
            stroke={node.color}
            strokeWidth={1.75}
            strokeDasharray="2.5 2"
          />
        )}
      </svg>
      {tailLines.length > 0 && (
        <svg
          className="co-graph-svg-tail"
          width={railW}
          viewBox={`0 0 ${railW} 10`}
          preserveAspectRatio="none"
        >
          {tailLines.map((tl, idx) => {
            const x = laneX(tl.lane);
            const isOwn = tl.lane === node.lane;
            return (
              <line
                key={`t-${tl.lane}-${idx}`}
                x1={x}
                y1={0}
                x2={x}
                y2={10}
                stroke={tl.color}
                strokeWidth={2}
                strokeOpacity={isOwn ? (tl.dashed ? 0.55 : 0.9) : 0.5}
                strokeDasharray={tl.dashed ? "3 3" : undefined}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
      )}
    </div>
  );
}

export function BranchGraph({
  nodes,
  maxLane,
  currentBranch,
  reviews,
  activity,
  hasFilter,
  onClearFilter,
  menuForBranch,
  menuForVersion,
  onOpenVersion,
}: BranchGraphProps) {
  if (!nodes.length) {
    return (
      <div className="co-graph-empty">
        <p className="co-hint">{phrase("Nothing matches your search or filter.")}</p>
        {hasFilter && (
          <Button size="sm" variant="ghost" onClick={onClearFilter}>
            {phrase("Clear filter")}
          </Button>
        )}
      </div>
    );
  }

  const railW = PAD_X * 2 + maxLane * LANE_W;

  return (
    <ul className="co-list co-graph-list" aria-label={phrase("Branch and version tree")} onKeyDown={rovingKeys(".co-graph-focus")}>
      {nodes.map((node, i) => {
        if (node.kind === "branch") {
          const b = node.branch;
          const current = b.name === currentBranch;
          const meta = activity.get(b.name);
          const rev = reviews.get(b.id) ?? reviews.get(b.name);
          const items = menuForBranch(b);
          const lastEditor = meta?.lastEditor ?? b.last_editor?.name;
          const lastAt = meta?.lastAt ?? b.last_op_at ?? undefined;
          const merged = node.mergedInto;

          return (
            <li
              key={node.key}
              className={cx("co-graph-item", current && "is-selected", hasFilter && !node.matched && "is-dimmed")}
            >
              <GraphRail railW={railW} node={node} current={current} />

              <div className="co-graph-row-wrap">
                <button
                  type="button"
                  className={cx("ui-row ui-row--flat co-row-button co-branch-row co-graph-focus", current && "is-selected")}
                  aria-current={current || undefined}
                  tabIndex={i === 0 ? 0 : -1}
                  {...rowMenu(items)}
                  onClick={() => !current && runCommand("branch.switch", { name: b.name })}
                >
                  <GitBranch className="co-row-icon" size={14} aria-hidden="true" />
                  <span className="co-row-main">
                    <span className="co-row-titleline">
                      <span className="co-row-title" title={b.name}>
                        {b.name}
                      </span>
                      {b.protected && (
                        <Tooltip content="Protected: changes arrive through reviews">
                          <span className="co-row-flag" role="img" aria-label={phrase("Protected")}>
                            <Lock size={12} aria-hidden="true" />
                          </span>
                        </Tooltip>
                      )}
                      {current && (
                        <Badge tone="accent" size="sm">
                          {phrase("Current")}
                        </Badge>
                      )}
                      {!current && merged?.tipMerged && (
                        <Tooltip content={`Merged into ${merged.targetName}`}>
                          <Badge tone="merged" size="sm" icon={GitMerge}>
                            {phrase("Merged")}
                          </Badge>
                        </Tooltip>
                      )}
                    </span>
                    <span className="co-row-meta">
                      <span className="num">{plural(b.head_seq, "change", "changes")}</span>
                      {lastEditor ? (
                        <>
                          {" · "}
                          {lastEditor}
                          {lastAt ? (
                            <>
                              {" · "}
                              <RelTime t={lastAt} />
                            </>
                          ) : null}
                        </>
                      ) : node.parentName ? (
                        <>
                          {" · from "}
                          {node.parentName}
                          {node.parentDeleted ? " (deleted)" : ""}
                          {b.base_seq != null ? ` #${b.base_seq}` : ""}
                        </>
                      ) : null}
                    </span>
                    {rev && (
                      <span className="co-row-meta co-graph-rev-inline">
                        <GitPullRequestArrow size={11} aria-hidden="true" />
                        <span className="co-row-desc-inline">{phrase("Review:")} {rev.title}</span>
                      </span>
                    )}
                    {!rev && merged && (
                      <span className="co-row-meta co-graph-merged-inline">
                        <GitMerge size={11} aria-hidden="true" />
                        <span className="co-row-desc-inline">
                          {merged.tipMerged
                            ? `Merged into ${merged.targetName}`
                            : `Last merged into ${merged.targetName} at #${merged.sourceSeq}`}
                        </span>
                      </span>
                    )}
                  </span>
                </button>
                <IconButton
                  label={`Actions for ${b.name}`}
                  icon={Ellipsis}
                  size={24}
                  tooltipSide="left"
                  className="co-row-more"
                  tabIndex={-1}
                  onClick={moreAt(items)}
                />
              </div>
            </li>
          );
        }

        if (node.kind === "archived") {
          return (
            <li key={node.key} className="co-graph-item co-graph-archived">
              <GraphRail railW={railW} node={node} />
              <div className="co-graph-row-wrap">
                <div className="co-row co-graph-archived-row">
                  <Archive className="co-row-icon" size={14} aria-hidden="true" />
                  <span className="co-row-main">
                    <span className="co-row-titleline">
                      <span className="co-row-title co-branch-gone" title={`${node.branchName} (deleted branch)`}>
                        {node.branchName}
                      </span>
                      <Badge tone="neutral" size="sm">
                        {phrase("Deleted")}
                      </Badge>
                    </span>
                    <span className="co-row-meta">
                      {plural(node.versionCount, "saved version", "saved versions")} preserved
                    </span>
                  </span>
                </div>
              </div>
            </li>
          );
        }

        const v = node.version;
        const items = menuForVersion(v);
        return (
          <li
            key={node.key}
            className={cx("co-graph-item co-graph-version", hasFilter && !node.matched && "is-dimmed")}
          >
            <GraphRail railW={railW} node={node} />

            <div className="co-graph-row-wrap">
              <div
                className="co-row co-version-row co-graph-focus"
                tabIndex={i === 0 ? 0 : -1}
                aria-label={`${v.name}, ${v.created_by.name}. Enter opens it read-only`}
                {...rowMenu(items)}
                onClick={(e) => {
                  if (!(e.target as HTMLElement).closest("button")) onOpenVersion(v);
                }}
                onKeyDown={(e) => {
                  rowMenu(items).onKeyDown(e);
                  if (!e.defaultPrevented && e.key === "Enter" && e.target === e.currentTarget) {
                    e.preventDefault();
                    onOpenVersion(v);
                  }
                }}
              >
                <Milestone className="co-row-icon" size={14} aria-hidden="true" />
                <span className="co-row-main">
                  <span className="co-row-titleline">
                    <span className="co-row-title" title={v.name}>
                      {v.name}
                    </span>
                    <IconButton
                      label={`Compare ${v.name} with ${currentBranch}`}
                      icon={GitCompare}
                      size={24}
                      tooltipSide="left"
                      className="co-graph-compare-btn"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation();
                        runCommand("version.compare", { versionId: v.id });
                      }}
                    />
                    <IconButton
                      label={`Actions for ${v.name}`}
                      icon={Ellipsis}
                      size={24}
                      tooltipSide="left"
                      className="co-row-more"
                      tabIndex={-1}
                      onClick={moreAt(items)}
                    />
                  </span>
                  {v.description && <span className="co-row-desc">{v.description}</span>}
                  <span className="co-row-meta">
                    {v.created_by.name} · <RelTime t={v.created_at} /> · #{v.seq}
                  </span>
                </span>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
