// Type-ahead matching with prefix buffering and cycling (Phase 4, item 4.03).

export interface TypeAheadResult {
  index: number;
  text: string;
}

/**
 * Finds the next matching entry for a type-ahead buffer.
 * - Buffers accumulate for ~1s (`timeoutMs`).
 * - Repeated single-character buffers (`aaa`) cycle through entries starting
 *   with that character.
 * - Repeated prefix with newer buffer updates selects the first match.
 */
export function matchTypeAhead(
  labels: string[],
  buffer: string,
  previousIndex: number,
  options: { cycleSingleChar?: boolean } = {},
): TypeAheadResult {
  const query = buffer.toLocaleLowerCase();
  if (!query) return { index: previousIndex, text: buffer };
  const cycle = options.cycleSingleChar ?? true;
  const singleChar = query.length === 1 || /^(.)\1+$/u.test(query);
  if (cycle && singleChar) {
    const char = query[0] ?? "";
    const matches: number[] = [];
    labels.forEach((label, index) => {
      if (label.toLocaleLowerCase().startsWith(char)) matches.push(index);
    });
    if (matches.length > 0) {
      const currentPos = matches.indexOf(previousIndex);
      const next = matches[(currentPos + 1) % matches.length] ?? matches[0];
      return { index: next ?? -1, text: buffer };
    }
  }
  let index = labels.findIndex((label) => label.toLocaleLowerCase().startsWith(query));
  if (index < 0) {
    // Fall back to a contained match, then to no change.
    index = labels.findIndex((label) => label.toLocaleLowerCase().includes(query));
  }
  return { index, text: buffer };
}

export const TYPE_AHEAD_TIMEOUT_MS = 1000;
