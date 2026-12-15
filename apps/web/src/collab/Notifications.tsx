/**
 * The notification bell in the header (plan W1 and 4.10 task 7, CO-8). Its
 * list is an S0 Popover, portalled to the body, so no header or panel can
 * clip it; the list itself loads on first open (NotificationCenter.tsx).
 * The bell keeps its count fresh every 20 s and when the window returns.
 * Opening the list and marking everything read are commands too (UX-D).
 */
import { Bell, CheckCheck } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api/http";
import { type Command, friendlyError, IconButton, Popover, toast, useCommands } from "../ui";
import { RowSkeletons } from "./bits";
import { changed } from "./bus";

const NotificationCenter = lazy(() => import("./NotificationCenter"));

export function NotificationBell({ go }: { go: (p: string) => void }) {
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  const poll = useCallback(
    () =>
      api<{ count: number }>("GET", "/notifications/unread-count")
        .then((r) => setCount(r.count))
        .catch(() => undefined),
    [],
  );
  useEffect(() => {
    void poll();
    const t = setInterval(poll, 20_000);
    const back = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", back);
    };
  }, [poll]);
  const commands = useMemo(
    (): (Command & { description: string })[] => [
      {
        id: "notifications.open",
        label: "Open notifications",
        group: "navigate",
        icon: Bell,
        keywords: ["notifications", "inbox", "mentions", "bell"],
        description: "Opens the notification list: mentions, review requests, shares and releases, grouped by document.",
        run: () => setOpen(true),
      },
      {
        id: "notifications.markAllRead",
        label: "Mark all notifications read",
        group: "navigate",
        icon: CheckCheck,
        description: "Marks every notification as read.",
        run: () =>
          void api("POST", "/notifications/read-all").then(
            () => {
              setCount(0);
              changed("notifications");
              toast({ title: "All notifications marked read", tone: "success" });
            },
            (e) => toast({ title: "Couldn't mark the notifications read", description: friendlyError(e), tone: "danger" }),
          ),
      },
    ],
    [],
  );
  useCommands("app", commands, [commands]);
  return (
    <span className="notif">
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) void poll();
        }}
        align="end"
        label="Notifications"
        className="co-notif-popover"
        trigger={<IconButton label="Notifications" icon={Bell} size={32} badge={count} className="co-bell" />}
      >
        <Suspense fallback={<RowSkeletons n={3} />}>
          <NotificationCenter go={go} onUnread={setCount} totalUnread={count} onRefreshCount={() => void poll()} onClose={() => setOpen(false)} />
        </Suspense>
      </Popover>
    </span>
  );
}
