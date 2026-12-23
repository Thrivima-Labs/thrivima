/**
 * Help in the phone's simple view (docs/design/mobile-chat.md §7): the things people ask, answered in a few short
 * sentences each and all open, so finding an answer is reading, not tapping. No keys and no commands; anything else is
 * a question for the message box. At the end, a way to say that something went wrong.
 */
import { MessageCircleWarning } from "lucide-react";
import { cloud } from "../../cloud/registry";
import { phrase } from "../../i18n";
import { ActionSheet, SheetGroup, SheetRow } from "../../ui/components/ActionSheet";

export interface HelpFacts {
  /** This server counts coins. */
  coins: boolean;
  /** A guest's designs are on this phone; an account's are wherever they sign in. */
  guest: boolean;
}

export function helpAnswers({ coins, guest }: HelpFacts): { q: string; a: string; /** Ends with the address to write to. */ write?: boolean }[] {
  return [
    { q: "What can I make?", a: "Stands, boxes, hooks, tags, holders and much more. Write what it is for and how big it should be. Not sure? Just ask in the box." },
    { q: "How do I change it?", a: "Open your design and write what to change, like “Make it bigger”. To change one part only, tap that part first. Undo takes the last change back." },
    { q: "How do I print it?", a: "Tap Save, then File for 3D printing. Take that file to a 3D printing shop, or use your own 3D printer." },
    ...(coins ? [{ q: "What are coins?", a: "Making or changing a design uses coins. You see the price before you send. If nothing is made or changed, your coins come back. Tap the coins at the top to see more." }] : []),
    {
      q: "Where are my designs?",
      a: guest
        ? "On the first page, under Your designs. They are kept on this phone only. Sign up free to have them on every phone and computer."
        : "On the first page, under Your designs. Sign in on any phone or computer to see them there too.",
    },
    // The Terms are for people of 18 and over (cloud/web/site/PolicyPages.tsx, "Your account"), so nothing here may send a pupil
    // to sign up. A class on one Wi-Fi is one address to the server, which takes only so many guests' requests a day: the
    // address to write to is how a teacher gets more (cloud/server/src/api/class.rs).
    coins
      ? { q: "Can my class use it?", a: "Yes. Pupils use it as guests, without an account; only the teacher signs up. Many guests on one Wi-Fi may have to wait, so write to us before the lesson.", write: true }
      : { q: "Can my class use it?", a: "Yes. Pupils use it as guests, without an account; only the teacher signs up. A guest's designs stay on that phone." },
  ];
}

export function HelpSheet({ open, onOpenChange, coins, guest, onProblem, onClosed }: HelpFacts & { open: boolean; onOpenChange: (open: boolean) => void; /** Opens the form for telling what went wrong; absent where there is none. */ onProblem?: () => void; onClosed?: () => void }) {
  return (
    <ActionSheet open={open} onOpenChange={onOpenChange} title="Help" onClosed={onClosed}>
      <dl className="ui-asheet-answers">
        {helpAnswers({ coins, guest }).map(({ q, a, write }) => (
          <div key={q}>
            <dt>{phrase(q)}</dt>
            <dd>
              {phrase(a)}
              {/* The address in full: it can be read out or copied on a phone without a mail app. */}
              {write && cloud.supportEmail && <a className="ui-asheet-mail" href={`mailto:${cloud.supportEmail}`}>{cloud.supportEmail}</a>}
            </dd>
          </div>
        ))}
      </dl>
      {onProblem && (
        <SheetGroup>
          <SheetRow icon={MessageCircleWarning} label="Something went wrong" hint="Tell Thrivima what happened" onSelect={onProblem} />
        </SheetGroup>
      )}
    </ActionSheet>
  );
}
