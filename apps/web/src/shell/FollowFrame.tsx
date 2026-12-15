/**
 * Follow mode, made visible (plan M3 task 11, SH-23): while you follow
 * someone, the open tab is framed in their presence colour and a chip at its
 * top says whose view it is and how to stop. The frame never takes a click;
 * the chip's Stop button and Esc (handled by the page) end it.
 */
import { phrase } from "../i18n";
import { X } from "lucide-react";
import { Avatar, IconButton, Kbd } from "../ui";

export interface FollowFrameProps {
  /** The person being followed. */
  name: string;
  /** Their presence colour: a `var(--presence-n)` token, as the avatars use. */
  color: string;
  onStop: () => void;
}

/** "Ada" from "Ada Lovelace": the chip has room for a first name. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

export function FollowFrame({ name, color, onStop }: FollowFrameProps) {
  return (
    <div className="sh-follow" style={{ ["--sh-follow-color" as string]: color }}>
      <div className="sh-follow-chip" role="status">
        <Avatar name={name} color={color} size={20} />
        <span className="sh-follow-text">
          {phrase("Viewing with")} <strong>{firstName(name)}</strong>
          <span className="sh-follow-sep" aria-hidden="true">
            ·
          </span>
          <Kbd shortcut="Escape" /> {phrase("to stop")}
        </span>
        <IconButton label={`Stop following ${name}`} icon={X} size={24} shortcut="Escape" onClick={onStop} />
      </div>
    </div>
  );
}
