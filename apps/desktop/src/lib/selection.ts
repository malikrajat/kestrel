// Unified selection helpers shared by all views (Phase 4, item 4.01).
// Pure functions so selection rules are easy to property-test.

export function clampIndex(index: number, length: number): number {
  if (length <= 0) return -1;
  return Math.max(0, Math.min(length - 1, index));
}

/** Returns all ids in `orderedIds` that are not currently selected. */
export function invertSelection(orderedIds: string[], currentSelection: string[]): string[] {
  const selected = new Set(currentSelection);
  return orderedIds.filter((id) => !selected.has(id));
}

/** Unions two selection sets and returns them in the view's visual order. */
export function unionOrderedSelection(
  orderedIds: string[],
  currentSelection: string[],
  addition: string[],
): string[] {
  const chosen = new Set([...currentSelection, ...addition]);
  return orderedIds.filter((id) => chosen.has(id));
}

/** Contiguous range selection between anchor and target in visual order. */
export function rangeSelection(
  orderedIds: string[],
  anchorId: string | null,
  targetId: string,
): { selection: string[]; anchorId: string } {
  const targetIndex = orderedIds.indexOf(targetId);
  if (targetIndex < 0) return { selection: [targetId], anchorId: targetId };
  const anchor = anchorId ?? targetId;
  const anchorIndex = orderedIds.indexOf(anchor);
  if (anchorIndex < 0) return { selection: [targetId], anchorId: targetId };
  const [from, to] =
    anchorIndex <= targetIndex ? [anchorIndex, targetIndex] : [targetIndex, anchorIndex];
  return { selection: orderedIds.slice(from, to + 1), anchorId: anchor };
}

export function toggleSelection(
  currentSelection: string[],
  id: string,
): { selection: string[]; selected: boolean } {
  if (currentSelection.includes(id)) {
    return { selection: currentSelection.filter((item) => item !== id), selected: false };
  }
  return { selection: [...currentSelection, id], selected: true };
}

/** Drops selection ids that no longer exist after refresh/rename (preserving order). */
export function reconcileSelection(
  selection: string[],
  existingIds: Iterable<string>,
): { selection: string[]; changed: boolean } {
  const existing = existingIds instanceof Set ? existingIds : new Set(existingIds);
  const next = selection.filter((id) => existing.has(id));
  return { selection: next, changed: next.length !== selection.length };
}

/** Computes a single range-aware movement target for list/grid navigation. */
export function moveSelectionTo(
  tab: {
    selection: string[];
    anchorId: string | null;
    activeId: string | null;
  },
  orderedIds: string[],
  targetId: string | null,
  mode: { extend: boolean; focusOnly?: boolean },
): { selection: string[]; anchorId: string | null; activeId: string | null } {
  if (!targetId) {
    return {
      selection: mode.focusOnly || mode.extend ? tab.selection : tab.selection,
      anchorId: tab.anchorId,
      activeId: tab.activeId,
    };
  }
  const targetIndex = orderedIds.indexOf(targetId);
  if (mode.focusOnly) {
    // Ctrl+movement moves the active focus without touching selection.
    return {
      selection: tab.selection,
      anchorId: tab.anchorId,
      activeId: targetIndex >= 0 ? targetId : tab.activeId,
    };
  }
  if (mode.extend) {
    const range = rangeSelection(orderedIds, tab.anchorId ?? tab.activeId ?? targetId, targetId);
    return { selection: range.selection, anchorId: range.anchorId, activeId: targetId };
  }
  return { selection: [targetId], anchorId: targetId, activeId: targetId };
}

/** Rectangle intersection used by marquee/rubber-band selection. */
export interface MarqueeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function normalizeRect(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
): MarqueeRect {
  return {
    left: Math.min(startX, currentX),
    top: Math.min(startY, currentY),
    right: Math.max(startX, currentX),
    bottom: Math.max(startY, currentY),
  };
}

export function rectsIntersect(a: MarqueeRect, b: MarqueeRect): boolean {
  return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
}

export interface RectLike {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function itemsInMarquee(rect: MarqueeRect, itemRects: RectLike[]): string[] {
  if (rect.right - rect.left < 2 && rect.bottom - rect.top < 2) return [];
  return itemRects.filter((item) => rectsIntersect(rect, item)).map((item) => item.id);
}
