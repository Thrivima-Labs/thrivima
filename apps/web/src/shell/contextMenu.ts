/**
 * The shell's context menus open the same way everywhere (UX-B): at the
 * pointer for a right-click or a long-press, at the element for Shift+F10
 * or the context-menu key (the kit tells the two apart), with a name for
 * screen readers.
 */
import type { MouseEvent } from "react";
import { copyText, isKeyboardContextMenu, type MenuItem, openContextMenuAt, openContextMenuFor, toast } from "../ui";

export function openShellContextMenu(e: MouseEvent<HTMLElement>, items: MenuItem[], label: string, at: Element = e.currentTarget): void {
  e.preventDefault();
  e.stopPropagation();
  if (isKeyboardContextMenu(e.nativeEvent)) openContextMenuFor(at, items, { label });
  else openContextMenuAt(e.clientX, e.clientY, items, { label });
}

/** Copies `text` and says so in a toast, or shows it to copy by hand when the clipboard is blocked. */
export async function copyAndSay(text: string, title: string): Promise<void> {
  if (await copyText(text)) toast({ tone: "success", title });
  else toast({ tone: "warning", title: "Couldn't copy to the clipboard", description: text });
}
