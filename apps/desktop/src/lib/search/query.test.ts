import { describe, expect, it } from "vitest";
import {
  appendToken,
  buildFilterToken,
  classifyKind,
  collectHighlightTerms,
  fold,
  highlightParts,
  type MatchRow,
  matchesRow,
  parseQuery,
  queryChips,
  removeChip,
  SearchQueryError,
  validateQuery,
} from "./query";

const NOW = new Date(2026, 11, 16, 12, 0, 0).getTime();

function row(name: string, patch: Partial<MatchRow> = {}): MatchRow {
  const dot = name.lastIndexOf(".");
  return {
    name,
    path: `/home/u/Documents/${name}`,
    folder: "/home/u/Documents",
    kind: classifyKind(name, undefined, false),
    extension: dot > 0 ? name.slice(dot + 1).toLowerCase() : "",
    size: 1000,
    modifiedMs: NOW,
    createdMs: NOW,
    tags: ["Work"],
    comment: "Quarterly report",
    content: "The quick brown fox",
    hidden: false,
    system: false,
    ...patch,
  };
}

describe("Phase 8 search query parser and matcher", () => {
  it("parses terms, quoted phrases, escapes and rejects invalid tokens", () => {
    expect(parseQuery('report "annual budget" name:"my file" tag:Work')).not.toBeNull();
    expect(() => parseQuery("bogus:value")).toThrow(SearchQueryError);
    expect(validateQuery("kind:nope")).toContain("Unknown kind");
    expect(validateQuery("size:>ten")).toContain("Invalid size");
    expect(validateQuery('"unterminated')).toContain("Unterminated quote");
    expect(validateQuery("(a OR b")).toContain("closing parenthesis");
    expect(validateQuery("a OR")).toContain("OR needs");
    expect(validateQuery("size:10MB..5MB")).toContain("range");
    expect(validateQuery("modified:2026-13-01")).toContain("Invalid date");
    expect(validateQuery("")).toBeNull();
    const escaped = parseQuery("10\\:30");
    expect(escaped).toEqual({ type: "filter", filter: { type: "text", value: "10:30" } });
  });

  it("handles precedence, OR/AND/NOT and Any mode", () => {
    const or = parseQuery("a OR b c", "and");
    expect(or?.type).toBe("or");
    if (or?.type === "or") {
      expect(or.parts[0]).toEqual({ type: "filter", filter: { type: "text", value: "a" } });
      expect(or.parts[1]?.type).toBe("and");
    }
    const any = parseQuery("a b c", "or");
    expect(any?.type).toBe("or");
    const negated = parseQuery("-draft NOT final");
    expect(negated?.type).toBe("and");
    const grouped = parseQuery("(a OR b) AND -c");
    expect(grouped?.type).toBe("and");
  });

  it("matches case/diacritics, fields, sizes and dates", () => {
    const expr = parseQuery("cafe resume");
    expect(expr).not.toBeNull();
    if (expr) {
      expect(matchesRow(row("Café Résumé.PDF", { tags: ["Travail"] }), expr, { nowMs: NOW })).toBe(
        true,
      );
    }
    const fields = parseQuery("tag:travail comment:quarterly content:FOX", "and");
    const cafe = row("Café Résumé.PDF", { tags: ["Travail"] });
    if (fields) expect(matchesRow(cafe, fields, { nowMs: NOW })).toBe(true);

    const sizeRange = parseQuery("size:1MB..100MB");
    const big = row("video.mp4", { size: 5 * 1024 * 1024, kind: "video" });
    if (sizeRange) expect(matchesRow(big, sizeRange, { nowMs: NOW })).toBe(true);
    const sizeSmall = parseQuery("size:<1MB");
    if (sizeSmall) expect(matchesRow(big, sizeSmall, { nowMs: NOW })).toBe(false);

    const yesterday = parseQuery("modified:yesterday");
    const item = row("today.txt", { modifiedMs: NOW - 86_400_000 });
    if (yesterday) expect(matchesRow(item, yesterday, { nowMs: NOW })).toBe(true);
    const calendar = parseQuery("created:2026-12-16");
    if (calendar) expect(matchesRow(row("today.txt"), calendar, { nowMs: NOW })).toBe(true);
    const last7 = parseQuery("modified:last7days");
    if (last7) expect(matchesRow(item, last7, { nowMs: NOW })).toBe(true);
  });

  it("classifies kinds and folds diacritics", () => {
    expect(classifyKind("photo.JPG", undefined, false)).toBe("image");
    expect(classifyKind("song.flac", undefined, false)).toBe("audio");
    expect(classifyKind("clip.mp4", undefined, false)).toBe("video");
    expect(classifyKind("report.pdf", undefined, false)).toBe("document");
    expect(classifyKind("archive.zip", undefined, false)).toBe("archive");
    expect(classifyKind("main.rs", undefined, false)).toBe("code");
    expect(classifyKind("notes.txt", undefined, false)).toBe("text");
    expect(classifyKind("setup.exe", undefined, false)).toBe("executable");
    expect(classifyKind("folder", undefined, true)).toBe("folder");
    expect(fold("Café Résumé Œuvre")).toBe("cafe resume oeuvre");
  });

  it("extracts chips, removes tokens, builds filters and collects highlight terms", () => {
    const query = 'report kind:image tag:"Work Stuff" -ext:tmp';
    const chips = queryChips(query);
    expect(chips.map((chip) => chip.raw)).toEqual([
      "report",
      "kind:image",
      'tag:"Work Stuff"',
      "-ext:tmp",
    ]);
    expect(chips[2]?.field).toBe("tag");
    expect(chips[2]?.value).toBe("Work Stuff");
    expect(chips[3]?.negated).toBe(true);
    const second = chips[1];
    if (!second) throw new Error("expected second chip");
    const removed = removeChip(query, second);
    expect(removed).toBe('report tag:"Work Stuff" -ext:tmp');
    const withFilter = appendToken(removed, buildFilterToken("size", ">10MB"));
    expect(withFilter).toContain("size:>10MB");
    expect(buildFilterToken("name", "my file")).toBe('name:"my file"');

    const expr = parseQuery('hello "big world" kind:image content:needle -skip');
    expect(collectHighlightTerms(expr)).toEqual(["hello", "big world", "needle"]);
  });

  it("highlights matched parts preserving accents and original casing", () => {
    const parts = highlightParts("Café Résumé report", ["cafe", "REPORT"]);
    expect(parts.filter((part) => part.match).map((part) => part.text)).toEqual(["Café", "report"]);
    const noMatch = highlightParts("nothing here", ["zzz"]);
    expect(noMatch).toEqual([{ text: "nothing here", match: false }]);
  });
});
