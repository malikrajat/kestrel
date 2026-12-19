// Shared tag assignment checklist used by Edit Tags and Get Info.
// Mixed states across a multi-selection render as indeterminate.

import { useEffect, useMemo, useState } from "react";
import { CheckIcon } from "@/components/icons";
import { Checkbox } from "@/components/ui";
import { DEFAULT_FOLDER_COLOR } from "@/config/colors";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { TagRecord } from "@/lib/ipc/types";
import { useTagsStore } from "@/stores/tags";

export interface TagChecklistProps {
  paths: string[];
  onAssignmentsChanged?: (assignments: Record<string, TagRecord[]>) => void;
}

export function TagChecklist({ paths, onAssignmentsChanged }: TagChecklistProps) {
  const tags = useTagsStore((state) => state.tags);
  const loadTags = useTagsStore((state) => state.loadTags);
  const setTagsForPaths = useTagsStore((state) => state.setTagsForPaths);
  const storeError = useTagsStore((state) => state.error);
  const [assignments, setAssignments] = useState<Record<string, TagRecord[]>>({});
  const [localError, setLocalError] = useState<string | null>(null);
  const [busyTag, setBusyTag] = useState<string | null>(null);
  const pathSignature = useMemo(() => [...paths].sort().join("\n"), [paths]);

  const reload = async () => {
    if (paths.length === 0) {
      setAssignments({});
      onAssignmentsChanged?.({});
      return;
    }
    try {
      const next = await api.getTagsForPaths(paths);
      setAssignments(next);
      setLocalError(null);
      onAssignmentsChanged?.(next);
    } catch (error) {
      setLocalError(toErrorEnvelope(error).message);
    }
  };

  useEffect(() => {
    void loadTags();
  }, [loadTags]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload only when target paths or known tags change
  useEffect(() => {
    void reload();
  }, [pathSignature, tags.length]);

  const tagState = (tagId: string): "all" | "some" | "none" => {
    if (paths.length === 0) return "none";
    let count = 0;
    for (const path of paths) {
      const list = assignments[path] ?? [];
      if (list.some((tag) => tag.id === tagId)) count += 1;
    }
    if (count === 0) return "none";
    if (count === paths.length) return "all";
    return "some";
  };

  const toggle = async (tag: TagRecord, nextChecked: boolean) => {
    if (paths.length === 0) return;
    setBusyTag(tag.id);
    setLocalError(null);
    const ok = await setTagsForPaths(
      paths,
      nextChecked ? [tag.id] : [],
      nextChecked ? [] : [tag.id],
    );
    if (ok) await reload();
    setBusyTag(null);
  };

  return (
    <div className="flex flex-col gap-1.5" data-testid="tag-checklist">
      {tags.length === 0 ? (
        <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          {t("tags.noTags")}
        </p>
      ) : (
        tags.map((tag) => {
          const state = tagState(tag.id);
          const checked = state === "all" ? true : state === "some" ? "indeterminate" : false;
          return (
            <div
              key={tag.id}
              className="flex items-center gap-2 rounded-[var(--radius-sm)] px-1 py-0.5 hover:bg-[var(--bg-hover)]"
            >
              <Checkbox
                id={`tag-assign-${tag.id}`}
                data-testid={`tag-assign-${tag.id}`}
                checked={checked}
                disabled={busyTag === tag.id}
                onCheckedChange={(value) => {
                  void toggle(tag, value === true);
                }}
              />
              <button
                type="button"
                onClick={() => void toggle(tag, state !== "all")}
                className="flex flex-1 cursor-pointer items-center gap-2 text-left"
              >
                <span
                  className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--accent-contrast)]"
                  style={{ backgroundColor: tag.color }}
                  aria-hidden="true"
                >
                  {state === "all" ? <CheckIcon size={10} strokeWidth={3} /> : null}
                  {state === "some" ? <span className="h-0.5 w-2 rounded-full bg-current" /> : null}
                </span>
                <span className="truncate-1 text-[length:var(--text-md)] text-[var(--text-primary)]">
                  {tag.name}
                </span>
              </button>
            </div>
          );
        })
      )}
      {(localError || storeError) && (
        <p role="alert" className="text-[length:var(--text-xs)] text-[var(--danger)]">
          {localError ?? storeError?.message}
        </p>
      )}
      {paths.length === 0 ? (
        <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("tags.editDescription", { count: 0 })}
        </p>
      ) : null}
    </div>
  );
}

/** Colored tag dots with an accessible text label (not color-only). */
export function EntryTagDots({ names, className }: { names?: string[]; className?: string }) {
  const tags = useTagsStore((state) => state.tags);
  if (!names || names.length === 0) return null;
  const label = names.join(", ");
  return (
    <span
      data-testid="entry-tag-dots"
      role="img"
      aria-label={label}
      title={label}
      className={cn("inline-flex shrink-0 items-center gap-0.5", className)}
    >
      {names.slice(0, 4).map((name) => {
        const color = tags.find((tag) => tag.name === name)?.color ?? DEFAULT_FOLDER_COLOR;
        return (
          <span
            key={name}
            className="inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: color }}
          />
        );
      })}
    </span>
  );
}

export function TagDot({ color, className }: { color: string; className?: string }) {
  return (
    <span
      className={cn("inline-block h-2.5 w-2.5 shrink-0 rounded-full", className)}
      style={{ backgroundColor: color }}
      aria-hidden="true"
    />
  );
}
