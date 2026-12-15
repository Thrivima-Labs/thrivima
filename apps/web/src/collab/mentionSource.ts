/**
 * Whom "@" offers in a composer (plan 4.10 task 5): everyone the document is
 * shared with, and the people in your organisations. A mention of someone
 * who cannot see the document notifies nobody, so the list says so.
 */
import { useEffect, useMemo, useState } from "react";
import { api } from "../api/http";
import type { User } from "../api/types";
import type { MentionSource } from "./Composer";
import type { Person } from "./mentions";

interface AclRow {
  principal_type: string;
  principal_id: string;
  principal_name: string;
}

export function useMentionSource(docId: string, meId: string): MentionSource {
  const [access, setAccess] = useState<{ users: Map<string, string>; teams: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ document: AclRow[]; project: AclRow[] }>("GET", `/documents/${docId}/permissions`).then(
      (p) => {
        if (!alive) return;
        const rows = [...p.document, ...p.project];
        setAccess({ users: new Map(rows.filter((r) => r.principal_type === "user").map((r) => [r.principal_id, r.principal_name])), teams: rows.some((r) => r.principal_type === "team") });
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [docId]);
  return useMemo<MentionSource>(
    () => ({
      search: async (q) => {
        const org = await api<User[]>("GET", `/users?q=${encodeURIComponent(q)}&limit=8`).catch(() => [] as User[]);
        const people = new Map<string, Person>();
        for (const [id, name] of access?.users ?? []) people.set(id, { id, name });
        for (const u of org) people.set(u.id, u);
        people.delete(meId);
        return [...people.values()];
      },
      // Team access cannot be checked here, so only a document shared with people alone gets the note.
      note: (p) => (access && !access.teams && !access.users.has(p.id) ? "Can't see this document" : null),
    }),
    [access, meId],
  );
}
