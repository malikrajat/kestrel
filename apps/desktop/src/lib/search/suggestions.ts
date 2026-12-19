// Lightweight search field autocomplete/suggestions (item 8.05).

export interface SearchSuggestion {
  label: string;
  token: string;
}

const FIELD_TOKENS = [
  "kind:",
  "ext:",
  "tag:",
  "size:",
  "modified:",
  "created:",
  "name:",
  "content:",
  "comment:",
  "folder:",
  "path:",
  "hidden:",
  "system:",
];

const VALUE_SUGGESTIONS: Record<string, string[]> = {
  kind: ["image", "document", "audio", "video", "folder", "archive", "code", "text"],
  ext: ["pdf", "jpg", "png", "docx", "xlsx", "mp3", "mp4", "txt", "md", "zip"],
  modified: ["today", "yesterday", "last7days", "last30days", "thisyear"],
  created: ["today", "yesterday", "last7days", "last30days", "thisyear"],
  size: [">10MB", "<1MB", "1MB..100MB", ">100MB", ">1GB"],
  hidden: ["true", "false"],
  system: ["true", "false"],
};

export interface SuggestionResult {
  tokenStart: number;
  items: SearchSuggestion[];
}

/** Computes field/value completions for the token currently being typed. */
export function getSearchSuggestions(input: string, tags: string[]): SuggestionResult {
  if (!input || /\s$/.test(input)) return { tokenStart: input.length, items: [] };
  const tokenStart = input.lastIndexOf(" ") + 1;
  const token = input.slice(tokenStart);
  if (!token || token.startsWith('"')) return { tokenStart, items: [] };
  const colon = token.indexOf(":");
  if (colon > 0) {
    const field = token.slice(0, colon).toLowerCase();
    const value = token.slice(colon + 1).toLowerCase();
    let values: string[] = VALUE_SUGGESTIONS[field] ?? [];
    if (field === "tag") values = tags;
    const items = values
      .filter((candidate) => candidate.toLowerCase().startsWith(value))
      .slice(0, 8)
      .map((candidate) => {
        const needsQuotes = /\s/.test(candidate);
        return {
          label: `${field}:${candidate}`,
          token: needsQuotes ? `${field}:"${candidate}"` : `${field}:${candidate}`,
        };
      });
    return { tokenStart, items };
  }
  const lower = token.toLowerCase();
  const fields = FIELD_TOKENS.filter((field) => field.startsWith(lower)).map((field) => ({
    label: field,
    token: field,
  }));
  const tagSuggestions = tags
    .filter((tag) => tag.toLowerCase().startsWith(lower))
    .slice(0, 4)
    .map((tag) => ({
      label: `tag:${tag}`,
      token: /\s/.test(tag) ? `tag:"${tag}"` : `tag:${tag}`,
    }));
  return { tokenStart, items: [...fields, ...tagSuggestions].slice(0, 8) };
}

/** Applies a suggestion to the query, replacing the token being typed. */
export function applySuggestion(input: string, tokenStart: number, token: string): string {
  const prefix = input.slice(0, tokenStart);
  return `${prefix}${token}${token.endsWith(":") ? "" : " "}`;
}
