import en from "./en.json";

type MessageLeaves<T> = {
  [K in Extract<keyof T, string>]: T[K] extends string ? K : `${K}.${MessageLeaves<T[K]>}`;
}[Extract<keyof T, string>];

/** Every dotted leaf key present in the shipped English catalog. */
export type MessageKey = MessageLeaves<typeof en>;

const catalogs: Record<string, unknown> = { en };
let activeLocale = "en";

function lookup(catalog: unknown, key: string): string | undefined {
  let node: unknown = catalog;
  for (const part of key.split(".")) {
    if (node === null || typeof node !== "object" || Array.isArray(node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" ? node : undefined;
}

/** Translate a dotted key, interpolating `{name}` placeholders. Falls back to the key. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const catalog = catalogs[activeLocale] ?? catalogs.en;
  const template = lookup(catalog, key) ?? lookup(catalogs.en, key) ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(vars, name) ? String(vars[name]) : match,
  );
}

/** Sets the active UI locale. Only English ships in v1.0 (D-17). */
export function setLocale(locale: string): void {
  activeLocale = Object.hasOwn(catalogs, locale) ? locale : "en";
}

export function getLocale(): string {
  return activeLocale;
}

const pluralRulesCache = new Map<string, Intl.PluralRules>();
function pluralRules(locale: string): Intl.PluralRules {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules;
}

/** English plural helper backed by `Intl.PluralRules` (ready for future locales). */
export function plural(
  count: number,
  keys: { one: MessageKey; other: MessageKey },
  vars?: Record<string, string | number>,
): string {
  const rule = pluralRules(activeLocale).select(count);
  const key = rule === "one" ? keys.one : keys.other;
  return t(key, { count, ...vars });
}

const numberFormatCache = new Map<string, Intl.NumberFormat>();
function numberFormatter(locale: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  // Stable cache keys are supplied by the few option shapes used below; fall
  // back to JSON only for callers with arbitrary options.
  let cacheKey: string | undefined;
  if (!options) cacheKey = `${locale}:int`;
  else if (options.style === "unit" && options.unit) {
    cacheKey = `${locale}:unit:${options.unit}:${options.unitDisplay ?? "short"}:${
      options.maximumFractionDigits ?? "auto"
    }`;
  } else cacheKey = `${locale}:${JSON.stringify(options)}`;
  let formatter = numberFormatCache.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options);
    numberFormatCache.set(cacheKey, formatter);
  }
  return formatter;
}

const dateFormatCache = new Map<string, Intl.DateTimeFormat>();
const DEFAULT_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
};

function dateFormatter(locale: string, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const isDefault =
    !options ||
    (options.dateStyle === "medium" &&
      options.timeStyle === "short" &&
      Object.keys(options).length === 2);
  const cacheKey = isDefault
    ? `${locale}:default`
    : `${locale}:${Object.entries(options ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => `${key}=${String(value)}`)
        .join(",")}`;
  let formatter = dateFormatCache.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, isDefault ? DEFAULT_DATE_OPTIONS : options);
    dateFormatCache.set(cacheKey, formatter);
  }
  return formatter;
}

const relativeFormatCache = new Map<string, Intl.RelativeTimeFormat>();
function relativeFormatter(locale: string): Intl.RelativeTimeFormat {
  const cacheKey = `${locale}:auto`;
  let formatter = relativeFormatCache.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    relativeFormatCache.set(cacheKey, formatter);
  }
  return formatter;
}

export function formatNumber(value: number, locale = activeLocale): string {
  return numberFormatter(locale).format(value);
}

const SIZE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

/** Locale-aware byte size formatting (1024-based, compact). */
export function formatBytes(bytes: number, locale = activeLocale): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) {
    return numberFormatter(locale, {
      style: "unit",
      unit: "byte",
      unitDisplay: "short",
      maximumFractionDigits: 0,
    }).format(bytes);
  }
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < SIZE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const maximumFractionDigits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return numberFormatter(locale, {
    style: "unit",
    unit: SIZE_UNITS[unitIndex] ?? "byte",
    unitDisplay: "short",
    maximumFractionDigits,
  }).format(value);
}

export function formatDate(
  ms: number,
  locale = activeLocale,
  options?: Intl.DateTimeFormatOptions,
): string {
  return dateFormatter(locale, options).format(new Date(ms));
}

export function formatRelativeTime(ms: number, nowMs = Date.now(), locale = activeLocale): string {
  const deltaSeconds = Math.round((ms - nowMs) / 1000);
  const abs = Math.abs(deltaSeconds);
  const rtf = relativeFormatter(locale);
  if (abs < 60) return rtf.format(deltaSeconds, "second");
  if (abs < 3600) return rtf.format(Math.round(deltaSeconds / 60), "minute");
  if (abs < 86_400) return rtf.format(Math.round(deltaSeconds / 3600), "hour");
  if (abs < 2_592_000) return rtf.format(Math.round(deltaSeconds / 86_400), "day");
  if (abs < 31_536_000) return rtf.format(Math.round(deltaSeconds / 2_592_000), "month");
  return rtf.format(Math.round(deltaSeconds / 31_536_000), "year");
}
