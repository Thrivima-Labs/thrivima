/**
 * Opens and closes the chat from the phone's and the tablet's bar. On a phone it is a speech bubble with its word, the
 * twin of Tools at the other end of the box; the dot on it is a reply that came while the chat was closed. The names stay
 * "Show chat" and "Hide chat" (docs/design/mobile-chat.md §5.1).
 */
import { ChevronDown, ChevronUp, MessageCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { phrase } from "../../i18n";
import { IconButton, usePhone } from "../../ui";

export function ChatToggle({ expanded, messages, busy, onToggle }: { expanded: boolean; /** How many the chat holds. */ messages: number; busy: boolean; onToggle: () => void }) {
  const phone = usePhone();
  const [seen, setSeen] = useState(messages);
  // What is in the chat when it is open, or was before this page, has been seen; so have the person's own words.
  useEffect(() => {
    if (expanded || busy || messages < seen) setSeen(messages);
  }, [expanded, busy, messages, seen]);
  const label = expanded ? "Hide chat" : "Show chat";
  if (phone)
    return (
      <button type="button" className="phone-chat-tab ai-phone-toggle-tab" data-phone-chat-toggle="" data-unseen={!expanded && messages > seen ? "" : undefined} aria-label={phrase(label)} aria-expanded={expanded} onClick={onToggle}>
        <MessageCircle size={20} aria-hidden="true" />
        <span>{phrase("Chat")}</span>
      </button>
    );
  return (
    <IconButton
      className="ai-phone-toggle"
      data-phone-chat-toggle=""
      data-has-msgs={messages > 0 || busy ? "" : undefined}
      label={label}
      icon={expanded ? ChevronDown : ChevronUp}
      aria-expanded={expanded}
      onClick={onToggle}
    />
  );
}
