/**
 * Shared copyable value row for organisation settings (Webhooks, and cloud SSO/SCIM cards).
 */
import { Copy } from "lucide-react";
import { IconButton } from "../../ui";
import { copyText } from "../copy";

/** A value to copy, with its Copy button (each copy says so in a toast). */
export function Copyable({ value, what }: { value: string; what: string }) {
  return (
    <div className="ad-copy">
      <code className="copyable">{value}</code>
      <IconButton label={`Copy ${what.toLowerCase()}`} icon={Copy} size={28} onClick={() => void copyText(value, what)} />
    </div>
  );
}
