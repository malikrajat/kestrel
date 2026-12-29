/** Splits "Cut (Ctrl+X)" style tooltip text into label and shortcut parts. */
export function splitTooltipText(text: string): { content: string; shortcut?: string } {
  const match = /^(.*\S)\s+\(([^()]+)\)$/.exec(text.trim());
  if (!match) return { content: text };
  return { content: match[1] ?? text, shortcut: match[2] };
}
