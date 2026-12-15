import { toast } from "../ui";

/** Copy `text` to the clipboard and confirm with a toast. */
export async function copyText(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast({ title: `${what} copied`, tone: "success" });
  } catch {
    toast({ title: `Couldn't copy the ${what.toLowerCase()}`, description: "The browser blocked the clipboard. Select the text and copy it by hand.", tone: "danger" });
  }
}
