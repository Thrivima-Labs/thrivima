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
import { phrase } from "../i18n";
import { type Command, Dialog, friendlyError, IconButton, Popover, toast, useCommands } from "../ui";
import { RowSkeletons } from "./bits";
import { changed, useOnChanged } from "./bus";

const NotificationCenter = lazy(() => import("./NotificationCenter"));

/** How many notifications nobody has read, kept fresh every 20 s and when the window returns; `poll` asks at once. */
export function useUnreadCount() {
  const [count, setCount] = useState(0);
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
  // Read on one screen, the dot goes from every other that counts them.
  useOnChanged("notifications-read", useCallback(() => setCount(0), []));
  return { count, setCount, poll };
}

/**
 * The list as a page of its own: a phone's menu row opens it (the bell's popover hung from the menu it was in). On a
 * phone, having them on screen is reading them.
 */
export function NotificationsDialog({ open, onOpenChange, go }: { open: boolean; onOpenChange: (open: boolean) => void; go: (p: string) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={phrase("Notifications")} className="co-notif-dialog">
      <NotificationList go={go} onClose={() => onOpenChange(false)} />
    </Dialog>
  );
}

/** Its own count, asked for only while the list is on screen. */
function NotificationList({ go, onClose }: { go: (p: string) => void; onClose: () => void }) {
  const { count, setCount, poll } = useUnreadCount();
  return (
    <Suspense fallback={<RowSkeletons n={3} />}>
      <NotificationCenter readOnShow go={go} onUnread={setCount} totalUnread={count} onRefreshCount={() => void poll()} onClose={onClose} />
    </Suspense>
  );
}

export function NotificationBell({ go }: { go: (p: string) => void }) {
  const { count, setCount, poll } = useUnreadCount();
  const [open, setOpen] = useState(false);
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
    [setCount],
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
