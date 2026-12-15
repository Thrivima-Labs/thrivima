/**
 * The people in this document, as an avatar stack in the header: each
 * avatar's tooltip says where they are, and clicking one follows their tab
 * and camera (Esc or a second click stops).
 */
import { phrase } from "../i18n";
import type { RemoteSession } from "../doc/session";
import { AvatarStack } from "../ui";
import { presenceColor } from "./format";

export function Presence({ session, following, onFollow }: { session: RemoteSession; following: number | null; onFollow: (client: number | null) => void }) {
  const people = session.collaborators().map((u) => {
    const on = following === u.client;
    return {
      id: String(u.client),
      name: u.name,
      // The design system's presence tokens, by user id, so a person has one colour in every panel.
      color: presenceColor(u.id),
      following: on,
      detail: on ? "Following · click or Esc to stop" : "Click to follow their view",
    };
  });
  return (
    <AvatarStack
      className="presence"
      aria-label={phrase("People in this document")}
      size={28}
      people={people}
      onClickPerson={(p) => {
        const client = Number(p.id);
        onFollow(following === client ? null : client);
      }}
    />
  );
}
