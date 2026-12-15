/** Small pieces the collaboration panels share: times, people, mentions and radio cards. */
import { absoluteTime, Avatar, type AvatarSize, relativeTime, Skeleton, Tooltip } from "../ui";
import { parseMentions } from "./format";
import { useNow } from "./hooks";

/** "2 min ago" with the absolute time in a tooltip (plan section 2.6). Re-renders once a minute. */
export function RelTime({ t, className }: { t: number; className?: string }) {
  const now = useNow();
  if (!Number.isFinite(t)) return null;
  return (
    <Tooltip content={absoluteTime(t)}>
      <time className={className ? `co-time ${className}` : "co-time"} dateTime={new Date(t).toISOString()}>
        {relativeTime(t, now)}
      </time>
    </Tooltip>
  );
}

/** A person: avatar and name. */
export function Person({ name, size = 20, color }: { name: string; size?: AvatarSize; color?: string }) {
  return (
    <span className="co-person">
      <Avatar name={name} size={size} color={color} />
      <span className="co-person-name">{name}</span>
    </span>
  );
}

/** A comment body with `@[Name](user:<id>)` mentions shown as "@Name" chips. */
export function CommentBody({ body, className }: { body: string; className?: string }) {
  return (
    <p className={className ? `co-body ${className}` : "co-body"}>
      {parseMentions(body).map((p, i) =>
        "mention" in p ? (
          <span key={i} className="co-mention">
            @{p.mention}
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </p>
  );
}

/** Placeholder rows while a list loads. */
export function RowSkeletons({ n }: { n: number }) {
  return (
    <div className="co-skeletons" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <Skeleton key={i} height={20} width={i % 2 ? "70%" : "100%"} />
      ))}
    </div>
  );
}
