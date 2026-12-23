/** Opens the coins page from anywhere (the header's coins, "See coins" in the message box); CoinsSheetHost shows it. */
const listeners = new Set<() => void>();

export function openCoins(): void {
  for (const f of [...listeners]) f();
}

export function onOpenCoins(f: () => void): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}
