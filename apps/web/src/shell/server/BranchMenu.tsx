/**
 * The branch chip in a server document's header (plan W1): the branch you
 * are on; its menu switches branch, makes a new branch from here in one step
 * (F34, the `branch.create` command: name it, and you are on it), or opens
 * Versions & history, where branches are merged. Right-click (or Shift+F10)
 * offers the same and a link to the branch (UX-B).
 */
import { ChevronDown, CircleHelp, GitBranch, GitBranchPlus, History, Link } from "lucide-react";
import type { MouseEvent } from "react";
import type { Branch } from "../../api/types";
import { openHelp } from "../../learn/help";
import { Button, commandItem, Menu, type MenuActionItem, type MenuItem, useDock } from "../../ui";
import { copyAndSay, openShellContextMenu } from "../contextMenu";

export function BranchMenu({ branch, branches, onSwitch }: { branch: string; branches: readonly Branch[]; onSwitch: (name: string) => void }) {
  const dock = useDock();
  // The command says why it is off (viewers); before it is registered, the panel that makes branches.
  const newBranch = (): MenuActionItem =>
    commandItem("branch.create", { label: "New branch from here…" }) ?? { label: "New branch from here…", icon: GitBranchPlus, onSelect: () => dock.open("versions") };
  const items = (): MenuItem[] => [
    { kind: "label", label: "Switch branch" },
    ...(branches.length ? branches : [{ name: branch, protected: false } as Branch]).map(
      (b): MenuItem => ({
        kind: "radio",
        group: "branch",
        value: b.name,
        label: b.protected ? `${b.name} (protected)` : b.name,
        checked: b.name === branch,
        onSelect: () => b.name !== branch && onSwitch(b.name),
      }),
    ),
    { kind: "separator" },
    newBranch(),
    { label: "Branches and versions", icon: History, onSelect: () => dock.open("versions") },
  ];
  const copyLink = () => copyAndSay(window.location.href, `Link to ${branch} copied`);
  const onContextMenu = (e: MouseEvent<HTMLElement>) => {
    const main = branches.find((b) => b.name === "main") ?? branches[0];
    const menu: MenuItem[] = [
      ...(main && main.name !== branch ? [{ label: `Switch to ${main.name}`, icon: GitBranch, onSelect: () => onSwitch(main.name) }] : []),
      newBranch(),
      { label: "Versions & history", icon: History, onSelect: () => dock.open("versions") },
      { label: "Copy link to this branch", icon: Link, onSelect: () => void copyLink() },
      { kind: "separator" },
      { label: "How branches work", icon: CircleHelp, onSelect: () => openHelp("guide:versions") },
    ];
    openShellContextMenu(e, menu, `Branch ${branch}`);
  };
  return (
    <Menu
      trigger={
        <Button variant="ghost" size="sm" icon={GitBranch} trailingIcon={ChevronDown} className="sh-branch" aria-label={`Branch: ${branch}`} title={`Branch: ${branch}`} onContextMenu={onContextMenu}>
          {branch}
        </Button>
      }
      items={items}
      label="Branch"
    />
  );
}
