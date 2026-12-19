// Phase 14.02 command palette registry and fuzzy matching helpers.

export interface PaletteCommand {
  id: string;
  title: string;
  subtitle?: string;
  /** Group label shown as a subtle badge (Commands, Settings, Folders, ...). */
  category: string;
  shortcut?: string;
  keywords?: string[];
  run: () => void | Promise<void>;
}

/**
 * Registers external palette commands (plugins, future features). Built-in
 * commands are assembled by the palette component from the shared stores;
 * `registerPaletteCommand` lets later features contribute without touching it.
 */
const registeredCommands: PaletteCommand[] = [];

export function registerPaletteCommand(command: PaletteCommand): () => void {
  const index = registeredCommands.findIndex((item) => item.id === command.id);
  if (index >= 0) registeredCommands[index] = command;
  else registeredCommands.push(command);
  return () => {
    const current = registeredCommands.findIndex((item) => item.id === command.id);
    if (current >= 0) registeredCommands.splice(current, 1);
  };
}

export function getRegisteredPaletteCommands(): PaletteCommand[] {
  return [...registeredCommands];
}

/** Returns a match score (higher is better) or null when not a subsequence. */
export function fuzzyScore(query: string, candidate: string): number | null {
  const q = query.trim().toLowerCase();
  const c = candidate.toLowerCase();
  if (!q) return 1;
  if (c.startsWith(q)) return 1000 - c.length;
  const index = c.indexOf(q);
  if (index >= 0) return 800 - index * 2 - c.length * 0.1;
  let qi = 0;
  let score = 0;
  let lastMatch = -1;
  for (let ci = 0; ci < c.length && qi < q.length; ci += 1) {
    if (c[ci] !== q[qi]) continue;
    score += 10;
    if (lastMatch + 1 === ci) score += 6;
    if (ci === 0 || /[\s/_.-]/.test(c[ci - 1] ?? "")) score += 8;
    lastMatch = ci;
    qi += 1;
  }
  return qi === q.length ? score - c.length * 0.05 : null;
}

export function filterPaletteCommands(
  commands: PaletteCommand[],
  query: string,
  limit = 80,
): PaletteCommand[] {
  const trimmed = query.trim();
  if (!trimmed) return commands.slice(0, limit);
  const scored: { command: PaletteCommand; score: number; order: number }[] = [];
  commands.forEach((command, order) => {
    const haystacks = [
      command.title,
      command.subtitle ?? "",
      command.category,
      ...(command.keywords ?? []),
    ];
    let best: number | null = null;
    for (const haystack of haystacks) {
      const score = fuzzyScore(trimmed, haystack);
      if (score !== null && (best === null || score > best)) best = score;
    }
    if (best !== null) scored.push({ command, score: best, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, limit).map((item) => item.command);
}

export function loadRecentCommandIds(): string[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem("kestrel.palette.recent.v1");
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string").slice(0, 8)
      : [];
  } catch {
    return [];
  }
}

export function saveRecentCommandId(id: string): string[] {
  const current = loadRecentCommandIds().filter((item) => item !== id);
  const next = [id, ...current].slice(0, 8);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("kestrel.palette.recent.v1", JSON.stringify(next));
    }
  } catch {
    // best-effort persistence
  }
  return next;
}
