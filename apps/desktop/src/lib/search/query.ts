// Phase 8 search query parser + matcher (mirrors crates/kestrel-search/src/query.rs).
// Used by the mock backend and the search UI for validation, filter chips,
// autocomplete hints and match highlighting.

import type { MessageKey } from "@/i18n";

export type DefaultOp = "and" | "or";

export interface SizeComparison {
  kind: "simple";
  op: "lt" | "le" | "eq" | "ge" | "gt";
  bytes: number;
}

export interface SizeRange {
  kind: "range";
  min: number;
  max: number;
}

export type DatePreset =
  "today" | "yesterday" | "last7days" | "last30days" | "thisyear" | "thisweek";

export type DateRange =
  | { kind: "preset"; preset: DatePreset }
  | { kind: "calendar"; from?: [number, number, number]; to?: [number, number, number] };

export type Filter =
  | { type: "text"; value: string }
  | { type: "phrase"; value: string }
  | { type: "kind"; values: string[] }
  | { type: "ext"; values: string[] }
  | { type: "name"; value: string }
  | { type: "tag"; value: string }
  | { type: "size"; comparison: SizeComparison | SizeRange }
  | { type: "modified"; range: DateRange }
  | { type: "created"; range: DateRange }
  | { type: "folder"; value: string }
  | { type: "path"; value: string }
  | { type: "content"; value: string }
  | { type: "comment"; value: string }
  | { type: "hidden"; value: boolean }
  | { type: "system"; value: boolean };

export type Expr =
  | { type: "and"; parts: Expr[] }
  | { type: "or"; parts: Expr[] }
  | { type: "not"; inner: Expr }
  | { type: "filter"; filter: Filter };

export class SearchQueryError extends Error {
  readonly position: number;
  constructor(message: string, position: number) {
    super(message);
    this.name = "SearchQueryError";
    this.position = position;
  }
}

export interface MatchRow {
  name: string;
  path: string;
  folder: string;
  kind: string;
  extension: string;
  size: number;
  modifiedMs?: number;
  createdMs?: number;
  tags: string[];
  comment: string;
  content?: string;
  hidden: boolean;
  system: boolean;
}

export interface EvalContext {
  nowMs: number;
}

const DIACRITIC_MAP: Record<string, string> = {
  à: "a",
  á: "a",
  â: "a",
  ã: "a",
  ä: "a",
  å: "a",
  ā: "a",
  ă: "a",
  ą: "a",
  ç: "c",
  ć: "c",
  ĉ: "c",
  ċ: "c",
  č: "c",
  ď: "d",
  đ: "d",
  è: "e",
  é: "e",
  ê: "e",
  ë: "e",
  ē: "e",
  ĕ: "e",
  ė: "e",
  ę: "e",
  ě: "e",
  ĝ: "g",
  ğ: "g",
  ġ: "g",
  ģ: "g",
  ĥ: "h",
  ħ: "h",
  ì: "i",
  í: "i",
  î: "i",
  ï: "i",
  ĩ: "i",
  ī: "i",
  ĭ: "i",
  į: "i",
  ı: "i",
  ĵ: "j",
  ķ: "k",
  ĺ: "l",
  ļ: "l",
  ľ: "l",
  ŀ: "l",
  ł: "l",
  ñ: "n",
  ń: "n",
  ņ: "n",
  ň: "n",
  ò: "o",
  ó: "o",
  ô: "o",
  õ: "o",
  ö: "o",
  ø: "o",
  ō: "o",
  ŏ: "o",
  ő: "o",
  ŕ: "r",
  ŗ: "r",
  ř: "r",
  ś: "s",
  ŝ: "s",
  ş: "s",
  š: "s",
  ţ: "t",
  ť: "t",
  ŧ: "t",
  ù: "u",
  ú: "u",
  û: "u",
  ü: "u",
  ũ: "u",
  ū: "u",
  ŭ: "u",
  ů: "u",
  ű: "u",
  ų: "u",
  ŵ: "w",
  ý: "y",
  ÿ: "y",
  ŷ: "y",
  ź: "z",
  ż: "z",
  ž: "z",
  æ: "ae",
  œ: "oe",
};

/** Case- and diacritic-insensitive fold (matches the Rust fold helper). */
export function fold(input: string): string {
  let out = "";
  for (const ch of input.toLowerCase()) {
    out += DIACRITIC_MAP[ch] ?? ch;
  }
  return out;
}

export function classifyKind(name: string, mime: string | undefined, isFolder: boolean): string {
  if (isFolder) return "folder";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  const image = new Set([
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "bmp",
    "svg",
    "tif",
    "tiff",
    "avif",
    "heic",
    "heif",
    "ico",
    "raw",
    "cr2",
    "nef",
    "arw",
    "dng",
  ]);
  const audio = new Set(["mp3", "wav", "flac", "ogg", "oga", "m4a", "aac", "wma", "opus", "aiff"]);
  const video = new Set([
    "mp4",
    "mkv",
    "avi",
    "mov",
    "webm",
    "m4v",
    "wmv",
    "mpg",
    "mpeg",
    "flv",
    "3gp",
  ]);
  const document = new Set([
    "pdf",
    "doc",
    "docx",
    "xls",
    "xlsx",
    "ppt",
    "pptx",
    "odt",
    "ods",
    "odp",
    "rtf",
    "pages",
    "numbers",
    "key",
    "epub",
    "tex",
  ]);
  const archive = new Set(["zip", "7z", "rar", "tar", "gz", "bz2", "xz", "tgz", "iso", "cab"]);
  const code = new Set([
    "rs",
    "ts",
    "tsx",
    "js",
    "jsx",
    "mjs",
    "cjs",
    "py",
    "java",
    "kt",
    "go",
    "c",
    "h",
    "cpp",
    "hpp",
    "cs",
    "rb",
    "php",
    "swift",
    "sh",
    "bash",
    "zsh",
    "ps1",
    "bat",
    "cmd",
    "json",
    "yaml",
    "yml",
    "toml",
    "xml",
    "html",
    "htm",
    "css",
    "scss",
    "sql",
    "lua",
    "r",
    "vue",
    "svelte",
    "dart",
    "scala",
  ]);
  const text = new Set(["txt", "md", "markdown", "log", "csv", "tsv", "ini", "cfg", "conf", "rst"]);
  const executable = new Set([
    "exe",
    "msi",
    "dll",
    "so",
    "dylib",
    "appimage",
    "deb",
    "rpm",
    "app",
    "com",
  ]);
  const font = new Set(["ttf", "otf", "woff", "woff2", "ttc"]);
  if (image.has(ext)) return "image";
  if (audio.has(ext)) return "audio";
  if (video.has(ext)) return "video";
  if (document.has(ext)) return "document";
  if (archive.has(ext)) return "archive";
  if (code.has(ext)) return "code";
  if (text.has(ext)) return "text";
  if (executable.has(ext)) return "executable";
  if (font.has(ext)) return "font";
  if (mime?.startsWith("image/")) return "image";
  if (mime?.startsWith("audio/")) return "audio";
  if (mime?.startsWith("video/")) return "video";
  if (mime?.startsWith("text/")) return "text";
  return "other";
}

type Token =
  | { kind: "lparen"; pos: number }
  | { kind: "rparen"; pos: number }
  | { kind: "or"; pos: number }
  | { kind: "and"; pos: number }
  | { kind: "not"; pos: number }
  | { kind: "field"; name: string; value: string; quoted: boolean; pos: number }
  | { kind: "quoted"; value: string; pos: number }
  | { kind: "word"; value: string; pos: number; escaped: boolean[] };

function readQuoted(input: string, start: number): [string, number] {
  let i = start + 1;
  let out = "";
  while (i < input.length) {
    const ch = input[i];
    if (ch === "\\") {
      const next = input[i + 1];
      if (next === undefined) {
        throw new SearchQueryError("Query ends with an incomplete escape.", i);
      }
      if (next === "n") out += "\n";
      else if (next === "t") out += "\t";
      else if (next === "r") out += "\r";
      else out += next;
      i += 2;
      continue;
    }
    if (ch === '"') return [out, i + 1];
    out += ch;
    i += 1;
  }
  throw new SearchQueryError("Unterminated quote in query.", start);
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i] ?? "";
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", pos: i });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", pos: i });
      i += 1;
      continue;
    }
    if (ch === '"') {
      const [value, next] = readQuoted(input, i);
      tokens.push({ kind: "quoted", value, pos: i });
      i = next;
      continue;
    }
    const start = i;
    let word = "";
    const escaped: boolean[] = [];
    let quotedAfterColon = false;
    while (i < input.length) {
      const c = input[i] ?? "";
      if (/\s/.test(c) || c === "(" || c === ")") break;
      if (c === "\\") {
        const next = input[i + 1];
        if (next === undefined) {
          throw new SearchQueryError("Query ends with an incomplete escape.", i);
        }
        escaped[word.length] = true;
        word += next;
        i += 2;
        continue;
      }
      if (c === '"') {
        const prefix = word.endsWith(":") ? word.slice(0, -1) : "";
        if (prefix && /^[A-Za-z]+$/.test(prefix) && !escaped[word.length - 1]) {
          const [value, next] = readQuoted(input, i);
          tokens.push({
            kind: "field",
            name: prefix.toLowerCase(),
            value,
            quoted: true,
            pos: start,
          });
          i = next;
          while (
            i < input.length &&
            !/\s/.test(input[i] ?? "") &&
            input[i] !== "(" &&
            input[i] !== ")"
          ) {
            throw new SearchQueryError("Unexpected characters after quoted value.", i);
          }
          quotedAfterColon = true;
          word = value;
          break;
        }
        word += c;
        i += 1;
        continue;
      }
      word += c;
      escaped[word.length - 1] = false;
      i += 1;
    }
    if (quotedAfterColon) continue;
    const colon = word.indexOf(":");
    if (colon > 0 && !escaped[colon] && /^[A-Za-z]+$/.test(word.slice(0, colon))) {
      tokens.push({
        kind: "field",
        name: word.slice(0, colon).toLowerCase(),
        value: word.slice(colon + 1),
        quoted: false,
        pos: start,
      });
      continue;
    }
    const lower = word.toLowerCase();
    if (lower === "or" && word.length === 2) tokens.push({ kind: "or", pos: start });
    else if (lower === "and" && word.length === 3) tokens.push({ kind: "and", pos: start });
    else if (lower === "not" && word.length === 3) tokens.push({ kind: "not", pos: start });
    else tokens.push({ kind: "word", value: word, pos: start, escaped });
  }
  return tokens;
}

function normalizeKind(value: string): string | null {
  switch (value.trim().toLowerCase()) {
    case "image":
    case "images":
    case "photo":
    case "photos":
    case "picture":
    case "pictures":
      return "image";
    case "audio":
    case "music":
    case "sound":
      return "audio";
    case "video":
    case "videos":
    case "movie":
    case "movies":
      return "video";
    case "document":
    case "documents":
    case "doc":
    case "docs":
    case "office":
      return "document";
    case "archive":
    case "archives":
    case "zip":
      return "archive";
    case "code":
    case "source":
    case "script":
      return "code";
    case "text":
    case "txt":
      return "text";
    case "executable":
    case "executables":
    case "app":
    case "apps":
    case "application":
    case "program":
      return "executable";
    case "font":
    case "fonts":
      return "font";
    case "folder":
    case "folders":
    case "directory":
    case "directories":
      return "folder";
    case "file":
    case "files":
      return "file";
    case "media":
      return "media";
    case "other":
    case "unknown":
      return "other";
    default:
      return null;
  }
}

export function parseSizeBytes(value: string, position = 0): number {
  const trimmed = value.trim();
  if (!trimmed) throw new SearchQueryError("Size value is empty.", position);
  const split = trimmed.search(/[^0-9.,]/);
  const numberPart = (split < 0 ? trimmed : trimmed.slice(0, split)).replace(/,/g, "");
  const unitPart = (split < 0 ? "" : trimmed.slice(split)).trim().toLowerCase();
  const number = Number(numberPart);
  if (!Number.isFinite(number) || number < 0 || numberPart === "") {
    throw new SearchQueryError(`Invalid size value "${value}".`, position);
  }
  const multipliers: Record<string, number> = {
    "": 1,
    b: 1,
    byte: 1,
    bytes: 1,
    k: 1024,
    kb: 1024,
    kib: 1024,
    m: 1024 ** 2,
    mb: 1024 ** 2,
    mib: 1024 ** 2,
    g: 1024 ** 3,
    gb: 1024 ** 3,
    gib: 1024 ** 3,
    t: 1024 ** 4,
    tb: 1024 ** 4,
    tib: 1024 ** 4,
  };
  const multiplier = multipliers[unitPart];
  if (multiplier === undefined) {
    throw new SearchQueryError(
      `Unknown size unit "${unitPart}". Use B, KB, MB, GB or TB.`,
      position,
    );
  }
  return Math.round(number * multiplier);
}

function parseSizeComparison(value: string, position: number): SizeComparison | SizeRange {
  if (value.includes("..")) {
    const [left, right] = value.split("..");
    const min = left?.trim() ? parseSizeBytes(left, position) : 0;
    const max = right?.trim() ? parseSizeBytes(right, position) : Number.MAX_SAFE_INTEGER;
    if (min > max) {
      throw new SearchQueryError("Size range start must be smaller than its end.", position);
    }
    return { kind: "range", min, max };
  }
  const trimmed = value.trim();
  const ops: Array<[string, SizeComparison["op"]]> = [
    [">=", "ge"],
    ["<=", "le"],
    [">", "gt"],
    ["<", "lt"],
    ["=", "eq"],
    [":", "eq"],
  ];
  for (const [prefix, op] of ops) {
    if (trimmed.startsWith(prefix)) {
      return { kind: "simple", op, bytes: parseSizeBytes(trimmed.slice(prefix.length), position) };
    }
  }
  return { kind: "simple", op: "eq", bytes: parseSizeBytes(trimmed, position) };
}

function validDateParts(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function parseCalendarDate(value: string, position: number): [number, number, number] {
  const parts = value.split("-");
  if (parts.length !== 3) {
    throw new SearchQueryError(
      `Invalid date "${value}". Use YYYY-MM-DD or today/yesterday/last7days/last30days/thisyear.`,
      position,
    );
  }
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !validDateParts(year, month, day)
  ) {
    throw new SearchQueryError(
      `Invalid date "${value}". Use YYYY-MM-DD or today/yesterday/last7days/last30days/thisyear.`,
      position,
    );
  }
  return [year, month, day];
}

function addDays(parts: [number, number, number], delta: number): [number, number, number] {
  const date = new Date(parts[0], parts[1] - 1, parts[2] + delta);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()];
}

function parseDateRange(value: string, position: number): DateRange {
  const lower = value.trim().toLowerCase();
  const presets: Record<string, DatePreset> = {
    today: "today",
    yesterday: "yesterday",
    last7days: "last7days",
    last7: "last7days",
    "last-7-days": "last7days",
    week: "last7days",
    lastweek: "last7days",
    "last-week": "last7days",
    last30days: "last30days",
    last30: "last30days",
    "last-30-days": "last30days",
    month: "last30days",
    lastmonth: "last30days",
    "last-month": "last30days",
    thisyear: "thisyear",
    "this-year": "thisyear",
    year: "thisyear",
    thisweek: "thisweek",
    "this-week": "thisweek",
  };
  if (presets[lower]) return { kind: "preset", preset: presets[lower] as DatePreset };
  if (value.includes("..")) {
    const [left, right] = value.split("..");
    const from = left?.trim() ? parseCalendarDate(left.trim(), position) : undefined;
    const to = right?.trim() ? parseCalendarDate(right.trim(), position) : undefined;
    if (from && to) {
      const a = new Date(from[0], from[1] - 1, from[2]).getTime();
      const b = new Date(to[0], to[1] - 1, to[2]).getTime();
      if (a > b) throw new SearchQueryError("Date range start must be before its end.", position);
    }
    return { kind: "calendar", from, to };
  }
  if (value.startsWith(">=")) {
    return { kind: "calendar", from: parseCalendarDate(value.slice(2).trim(), position) };
  }
  if (value.startsWith(">")) {
    return {
      kind: "calendar",
      from: addDays(parseCalendarDate(value.slice(1).trim(), position), 1),
    };
  }
  if (value.startsWith("<=")) {
    return { kind: "calendar", to: parseCalendarDate(value.slice(2).trim(), position) };
  }
  if (value.startsWith("<")) {
    return {
      kind: "calendar",
      to: addDays(parseCalendarDate(value.slice(1).trim(), position), -1),
    };
  }
  const date = parseCalendarDate(value.trim(), position);
  return { kind: "calendar", from: date, to: date };
}

function buildField(name: string, value: string, position: number): Filter {
  const trimmed = value.trim();
  if (!trimmed) throw new SearchQueryError(`Filter "${name}:" needs a value.`, position);
  switch (name) {
    case "kind": {
      const values: string[] = [];
      for (const part of trimmed.split(",")) {
        const normalized = normalizeKind(part);
        if (!normalized) throw new SearchQueryError(`Unknown kind "${part.trim()}".`, position);
        values.push(normalized);
      }
      return { type: "kind", values };
    }
    case "ext":
    case "type": {
      if (name === "type") {
        const parts = trimmed.split(",").map((part) => part.trim());
        const kinds = parts.map((part) => normalizeKind(part));
        if (kinds.every((kind) => kind !== null)) {
          return { type: "kind", values: kinds as string[] };
        }
      }
      const values: string[] = [];
      for (const part of trimmed.split(",")) {
        const ext = part.trim().replace(/^\./, "").toLowerCase();
        if (!ext || !/^[a-z0-9+_-]+$/.test(ext)) {
          throw new SearchQueryError(`Invalid extension "${part.trim()}".`, position);
        }
        values.push(ext);
      }
      return { type: "ext", values };
    }
    case "name":
      return { type: "name", value: trimmed };
    case "tag":
      return { type: "tag", value: trimmed };
    case "size":
      return { type: "size", comparison: parseSizeComparison(trimmed, position) };
    case "modified":
      return { type: "modified", range: parseDateRange(trimmed, position) };
    case "created":
      return { type: "created", range: parseDateRange(trimmed, position) };
    case "folder":
    case "path": {
      const normalized = trimmed === "/" ? "/" : trimmed.replace(/[\\/]+$/, "");
      return { type: name, value: normalized || trimmed };
    }
    case "content":
      return { type: "content", value: trimmed };
    case "comment":
      return { type: "comment", value: trimmed };
    case "hidden":
      return { type: "hidden", value: parseBool(trimmed, position) };
    case "system":
      return { type: "system", value: parseBool(trimmed, position) };
    default:
      throw new SearchQueryError(
        `Unknown filter "${name}:". Use quotes to search for literal text containing a colon.`,
        position,
      );
  }
}

function parseBool(value: string, position: number): boolean {
  switch (value.toLowerCase()) {
    case "true":
    case "yes":
    case "1":
    case "include":
    case "only":
      return true;
    case "false":
    case "no":
    case "0":
    case "exclude":
      return false;
    default:
      throw new SearchQueryError(
        `Expected true/false for filter value (got "${value}").`,
        position,
      );
  }
}

class Parser {
  private index = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly defaultOp: DefaultOp,
  ) {}

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private next(): Token | undefined {
    const token = this.tokens[this.index];
    if (token) this.index += 1;
    return token;
  }

  private startsOperand(): boolean {
    const token = this.peek();
    return token !== undefined && ["word", "quoted", "field", "lparen", "not"].includes(token.kind);
  }

  private prevPosition(): number {
    return this.tokens[this.index - 1]?.pos ?? 0;
  }

  parse(): Expr | null {
    if (this.tokens.length === 0) return null;
    const expr = this.parseOr();
    const remaining = this.peek();
    if (remaining) {
      if (remaining.kind === "rparen") {
        throw new SearchQueryError("Unexpected closing parenthesis.", remaining.pos);
      }
      if (remaining.kind === "lparen") {
        throw new SearchQueryError("Unexpected opening parenthesis.", remaining.pos);
      }
      if (remaining.kind === "or") {
        throw new SearchQueryError("OR needs a term before and after it.", remaining.pos);
      }
      if (remaining.kind === "and") {
        throw new SearchQueryError("AND needs a term before and after it.", remaining.pos);
      }
      if (remaining.kind === "not") {
        throw new SearchQueryError("NOT needs a term after it.", remaining.pos);
      }
      throw new SearchQueryError("Could not parse the query near this term.", remaining.pos);
    }
    return expr;
  }

  private parseOr(): Expr {
    const parts: Expr[] = [this.parseAnd()];
    for (;;) {
      const token = this.peek();
      if (token?.kind === "or") {
        this.next();
        if (!this.startsOperand()) {
          throw new SearchQueryError("OR needs a term after it.", this.prevPosition());
        }
        parts.push(this.parseAnd());
        continue;
      }
      if (this.defaultOp === "or" && this.startsOperand()) {
        parts.push(this.parseAnd());
        continue;
      }
      break;
    }
    return parts.length === 1 ? (parts[0] as Expr) : { type: "or", parts };
  }

  private parseAnd(): Expr {
    const parts: Expr[] = [this.parseNot()];
    for (;;) {
      const token = this.peek();
      if (token?.kind === "and") {
        this.next();
        if (!this.startsOperand()) {
          throw new SearchQueryError("AND needs a term after it.", this.prevPosition());
        }
        parts.push(this.parseNot());
        continue;
      }
      if (this.defaultOp === "and" && this.startsOperand()) {
        parts.push(this.parseNot());
        continue;
      }
      break;
    }
    return parts.length === 1 ? (parts[0] as Expr) : { type: "and", parts };
  }

  private parseNot(): Expr {
    const token = this.peek();
    if (token?.kind === "not") {
      this.next();
      if (!this.startsOperand()) {
        throw new SearchQueryError("NOT needs a term after it.", token.pos);
      }
      return { type: "not", inner: this.parseNot() };
    }
    if (token?.kind === "word" && token.value.startsWith("-") && token.value.length > 1) {
      const rest = token.value.slice(1);
      this.next();
      if (/^[A-Za-z]+:/.test(rest)) {
        const colon = rest.indexOf(":");
        return {
          type: "not",
          inner: {
            type: "filter",
            filter: buildField(
              rest.slice(0, colon).toLowerCase(),
              rest.slice(colon + 1),
              token.pos,
            ),
          },
        };
      }
      return { type: "not", inner: { type: "filter", filter: { type: "text", value: rest } } };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Expr {
    const token = this.next();
    if (!token) throw new SearchQueryError("Expected a search term.", 0);
    switch (token.kind) {
      case "lparen": {
        if (this.peek()?.kind === "rparen") {
          throw new SearchQueryError("Empty parentheses in query.", token.pos);
        }
        const inner = this.parseOr();
        const close = this.next();
        if (close?.kind !== "rparen") {
          throw new SearchQueryError("Missing closing parenthesis.", token.pos);
        }
        return inner;
      }
      case "quoted":
        if (!token.value) throw new SearchQueryError("Empty phrase in query.", token.pos);
        return { type: "filter", filter: { type: "phrase", value: token.value } };
      case "word":
        if (!token.value) throw new SearchQueryError("Empty term in query.", token.pos);
        return { type: "filter", filter: { type: "text", value: token.value } };
      case "field":
        return { type: "filter", filter: buildField(token.name, token.value, token.pos) };
      case "rparen":
        throw new SearchQueryError("Unexpected closing parenthesis.", token.pos);
      case "or":
      case "and":
        throw new SearchQueryError("Operator needs a term before it.", token.pos);
      case "not":
        throw new SearchQueryError("NOT needs a term after it.", token.pos);
    }
  }
}

/** Parses a query string. Returns null for an empty query. Throws SearchQueryError. */
export function parseQuery(input: string, defaultOp: DefaultOp = "and"): Expr | null {
  const tokens = tokenize(input);
  return new Parser(tokens, defaultOp).parse();
}

/** Returns a user-facing validation message, or null when the query is valid. */
export function validateQuery(input: string, defaultOp: DefaultOp = "and"): string | null {
  try {
    parseQuery(input, defaultOp);
    return null;
  } catch (error) {
    if (error instanceof SearchQueryError) return error.message;
    return error instanceof Error ? error.message : "Invalid query.";
  }
}

function localDayStart(year: number, month: number, day: number): number {
  return new Date(year, month - 1, day, 0, 0, 0, 0).getTime();
}

function todayParts(nowMs: number): [number, number, number] {
  const date = new Date(nowMs);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()];
}

export function resolveDateRange(range: DateRange, nowMs: number): [number | null, number | null] {
  if (range.kind === "calendar") {
    const start = range.from ? localDayStart(range.from[0], range.from[1], range.from[2]) : null;
    let end: number | null = null;
    if (range.to) {
      const next = addDays(range.to, 1);
      end = localDayStart(next[0], next[1], next[2]);
    }
    return [start, end];
  }
  const [y, m, d] = todayParts(nowMs);
  const todayStart = localDayStart(y, m, d);
  const day = 86_400_000;
  switch (range.preset) {
    case "today":
      return [todayStart, todayStart + day];
    case "yesterday":
      return [todayStart - day, todayStart];
    case "last7days":
      return [todayStart - 6 * day, todayStart + day];
    case "last30days":
      return [todayStart - 29 * day, todayStart + day];
    case "thisyear":
      return [localDayStart(y, 1, 1), localDayStart(y + 1, 1, 1)];
    case "thisweek": {
      const date = new Date(nowMs);
      const weekday = (date.getDay() + 6) % 7; // Monday = 0
      const start = todayStart - weekday * day;
      return [start, start + 7 * day];
    }
  }
}

function normalizePathCompare(value: string): string {
  const folded = fold(value.replace(/\\/g, "/"));
  const trimmed = folded.replace(/\/+$/, "");
  return trimmed === "" && folded !== "" ? "/" : trimmed;
}

export function matchesRow(row: MatchRow, expr: Expr, ctx: EvalContext): boolean {
  switch (expr.type) {
    case "and":
      return expr.parts.every((part) => matchesRow(row, part, ctx));
    case "or":
      return expr.parts.some((part) => matchesRow(row, part, ctx));
    case "not":
      return !matchesRow(row, expr.inner, ctx);
    case "filter":
      return matchesFilter(row, expr.filter, ctx);
  }
}

export function matchesFilter(row: MatchRow, filter: Filter, ctx: EvalContext): boolean {
  switch (filter.type) {
    case "text": {
      const needle = fold(filter.value);
      if (!needle) return true;
      return (
        fold(row.name).includes(needle) ||
        fold(row.comment).includes(needle) ||
        row.tags.some((tag) => fold(tag).includes(needle)) ||
        fold(row.path).includes(needle) ||
        Boolean(row.content && fold(row.content).includes(needle))
      );
    }
    case "phrase": {
      const needle = fold(filter.value);
      if (!needle) return true;
      return (
        fold(row.name).includes(needle) ||
        fold(row.comment).includes(needle) ||
        row.tags.some((tag) => fold(tag).includes(needle)) ||
        Boolean(row.content && fold(row.content).includes(needle))
      );
    }
    case "kind":
      return filter.values.some((kind) => {
        if (kind === "file") return row.kind !== "folder";
        if (kind === "media") return ["image", "audio", "video"].includes(row.kind);
        return row.kind === kind;
      });
    case "ext":
      return filter.values.includes(row.extension.toLowerCase());
    case "name":
      return fold(row.name).includes(fold(filter.value));
    case "tag": {
      const needle = fold(filter.value);
      return row.tags.some((tag) => fold(tag) === needle);
    }
    case "size": {
      const comparison = filter.comparison;
      if (comparison.kind === "range") {
        return row.size >= comparison.min && row.size <= comparison.max;
      }
      switch (comparison.op) {
        case "lt":
          return row.size < comparison.bytes;
        case "le":
          return row.size <= comparison.bytes;
        case "eq":
          return row.size === comparison.bytes;
        case "ge":
          return row.size >= comparison.bytes;
        case "gt":
          return row.size > comparison.bytes;
      }
      break;
    }
    case "modified":
    case "created": {
      const [start, end] = resolveDateRange(filter.range, ctx.nowMs);
      const value = filter.type === "created" ? row.createdMs : row.modifiedMs;
      if (value === undefined) return false;
      return (start === null || value >= start) && (end === null || value < end);
    }
    case "folder": {
      const folder = normalizePathCompare(row.folder);
      const needle = normalizePathCompare(filter.value);
      if (!needle) return true;
      return folder === needle || folder.startsWith(`${needle}/`);
    }
    case "path":
      return fold(row.path.replace(/\\/g, "/")).includes(fold(filter.value.replace(/\\/g, "/")));
    case "content":
      return Boolean(row.content && fold(row.content).includes(fold(filter.value)));
    case "comment":
      return fold(row.comment).includes(fold(filter.value));
    case "hidden":
      return row.hidden === filter.value;
    case "system":
      return row.system === filter.value;
  }
  return false;
}

export function collectHighlightTerms(expr: Expr | null): string[] {
  const terms: string[] = [];
  const visit = (node: Expr) => {
    if (node.type === "and" || node.type === "or") {
      node.parts.forEach(visit);
    } else if (node.type === "filter") {
      if (["text", "phrase", "name", "content"].includes(node.filter.type)) {
        const value = (node.filter as { value: string }).value;
        if (value.trim()) terms.push(value);
      }
    }
  };
  if (expr) visit(expr);
  return terms;
}

// ---------------------------------------------------------------------------
// UI helpers: chips, filter builder, highlighting
// ---------------------------------------------------------------------------

export interface QueryChip {
  raw: string;
  start: number;
  end: number;
  field: string | null;
  value: string;
  negated: boolean;
}

/** Splits the query into top-level token chips for the filter bar. */
export function queryChips(query: string): QueryChip[] {
  const chips: QueryChip[] = [];
  let i = 0;
  while (i < query.length) {
    while (i < query.length && /\s/.test(query[i] ?? "")) i += 1;
    if (i >= query.length) break;
    const start = i;
    let depth = 0;
    let raw = "";
    while (i < query.length) {
      const ch = query[i] ?? "";
      if (ch === '"') {
        const quoteStart = i;
        i += 1;
        let closed = false;
        while (i < query.length) {
          if (query[i] === "\\") {
            i += 2;
            continue;
          }
          if (query[i] === '"') {
            i += 1;
            closed = true;
            break;
          }
          i += 1;
        }
        if (!closed) i = quoteStart + 1;
        raw = query.slice(start, i);
        continue;
      }
      if (ch === "(") {
        depth += 1;
        i += 1;
        continue;
      }
      if (ch === ")") {
        depth = Math.max(0, depth - 1);
        i += 1;
        continue;
      }
      if (depth === 0 && /\s/.test(ch)) break;
      i += 1;
    }
    raw = query.slice(start, i).trim();
    if (!raw || raw === "(" || raw === ")" || ["AND", "OR", "NOT"].includes(raw.toUpperCase())) {
      continue;
    }
    let negated = false;
    let body = raw;
    if (body.startsWith("-") && body.length > 1) {
      negated = true;
      body = body.slice(1);
    } else if (body.toUpperCase().startsWith("NOT ")) {
      negated = true;
      body = body.slice(4).trim();
    }
    const match = /^([A-Za-z]+):(.*)$/.exec(body);
    chips.push({
      raw: query.slice(start, i).trim(),
      start,
      end: i,
      field: match ? (match[1]?.toLowerCase() ?? null) : null,
      value: match ? (match[2]?.replace(/^"(.*)"$/s, "$1") ?? "") : body.replace(/^"(.*)"$/s, "$1"),
      negated,
    });
  }
  return chips;
}

/** Removes one chip raw token from the query string. */
export function removeChip(query: string, chip: QueryChip): string {
  const before = query.slice(0, chip.start);
  const after = query.slice(chip.end);
  return `${before}${after}`.replace(/\s{2,}/g, " ").trim();
}

/** Appends a filter token to the query string. */
export function appendToken(query: string, token: string): string {
  const trimmed = query.trim();
  return trimmed ? `${trimmed} ${token}` : token;
}

function quoteTokenValue(value: string): string {
  if (/[\s()]/.test(value) || value === "") {
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return value;
}

export function buildFilterToken(
  field: string,
  value: string,
  options?: { negated?: boolean },
): string {
  const prefix = options?.negated ? "-" : "";
  if (!field || field === "term") return `${prefix}${quoteTokenValue(value)}`;
  return `${prefix}${field}:${quoteTokenValue(value)}`;
}

export const FILTER_FIELD_HINTS: Array<{ field: string; labelKey: MessageKey; example: string }> = [
  { field: "kind", labelKey: "search.filters.kind", example: "kind:image" },
  { field: "ext", labelKey: "search.filters.ext", example: "ext:pdf" },
  { field: "tag", labelKey: "search.filters.tag", example: "tag:Work" },
  { field: "size", labelKey: "search.filters.size", example: "size:>10MB" },
  { field: "modified", labelKey: "search.filters.modified", example: "modified:today" },
  { field: "created", labelKey: "search.filters.created", example: "created:last7days" },
  { field: "name", labelKey: "search.filters.name", example: "name:report" },
  { field: "content", labelKey: "search.filters.content", example: "content:budget" },
  { field: "comment", labelKey: "search.filters.comment", example: "comment:urgent" },
  { field: "folder", labelKey: "search.filters.folder", example: "folder:Documents" },
  { field: "path", labelKey: "search.filters.path", example: "path:Projects" },
];

export const QUERY_SYNTAX_HELP: Array<{ token: string; descriptionKey: MessageKey }> = [
  { token: '"annual budget"', descriptionKey: "search.syntax.phrases" },
  { token: "kind:image,document", descriptionKey: "search.syntax.kind" },
  { token: "ext:pdf,jpg", descriptionKey: "search.syntax.ext" },
  { token: "tag:Work", descriptionKey: "search.syntax.tag" },
  { token: "size:>10MB / 1MB..100MB", descriptionKey: "search.syntax.size" },
  {
    token: "modified:today / last7days / 2026-01-01..2026-12-31",
    descriptionKey: "search.syntax.modified",
  },
  { token: "name:report content:budget comment:urgent", descriptionKey: "search.syntax.fields" },
  { token: "folder:Documents path:Projects", descriptionKey: "search.syntax.location" },
  { token: "OR / AND / NOT / -term / (group)", descriptionKey: "search.syntax.operators" },
  { token: "hidden:true system:false", descriptionKey: "search.syntax.flags" },
];

export interface HighlightPart {
  text: string;
  match: boolean;
}

/** Splits text into highlighted/unhighlighted parts for the given terms. */
export function highlightParts(text: string, terms: string[]): HighlightPart[] {
  const needles = terms
    .map((term) => fold(term))
    .filter((term) => term.length > 0)
    .sort((a, b) => b.length - a.length);
  if (needles.length === 0 || !text) return [{ text, match: false }];
  const foldedChars: string[] = [];
  const origins: number[] = [];
  let offset = 0;
  for (const ch of text) {
    const folded = fold(ch);
    for (let i = 0; i < folded.length; i += 1) {
      foldedChars.push(folded[i] as string);
      origins.push(offset);
    }
    offset += ch.length;
  }
  const folded = foldedChars.join("");
  const ranges: Array<[number, number]> = [];
  for (const needle of needles) {
    let from = 0;
    for (;;) {
      const found = folded.indexOf(needle, from);
      if (found < 0) break;
      const startOrig = origins[found] ?? 0;
      const endIdx = found + needle.length - 1;
      const lastOrig = origins[endIdx] ?? startOrig;
      const endOrig = lastOrig + 1;
      ranges.push([startOrig, endOrig]);
      from = found + Math.max(1, needle.length);
    }
  }
  if (ranges.length === 0) return [{ text, match: false }];
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) {
      last[1] = Math.max(last[1], range[1]);
    } else {
      merged.push([...range]);
    }
  }
  const parts: HighlightPart[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) parts.push({ text: text.slice(cursor, start), match: false });
    parts.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
  return parts;
}
