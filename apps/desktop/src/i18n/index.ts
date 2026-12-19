import en from "./en.json";

type NestedRecord = { [key: string]: string | NestedRecord };

const EN_CATALOG: NestedRecord = en as unknown as NestedRecord;
const catalogs: Record<string, NestedRecord> = { en: EN_CATALOG };
let activeLocale = "en";

function lookup(catalog: NestedRecord, key: string): string | undefined {
  let node: string | NestedRecord | undefined = catalog;
  for (const part of key.split(".")) {
    if (node === undefined || typeof node === "string") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

/** Translate a dotted key, interpolating `{name}` placeholders. Falls back to the key. */
export function t(key: string, vars?: Record<string, string | number>): string {
  const catalog = catalogs[activeLocale] ?? EN_CATALOG;
  const template = lookup(catalog, key) ?? lookup(EN_CATALOG, key) ?? key;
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

/** English plural helper backed by `Intl.PluralRules` (ready for future locales). */
export function plural(
  count: number,
  keys: { one: string; other: string },
  vars?: Record<string, string | number>,
): string {
  const rule = new Intl.PluralRules(activeLocale).select(count);
  const key = rule === "one" ? keys.one : keys.other;
  return t(key, { count, ...vars });
}

const numberFormatCache = new Map<string, Intl.NumberFormat>();
function numberFormatter(locale: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  const cacheKey = `${locale}:${JSON.stringify(options ?? {})}`;
  let formatter = numberFormatCache.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options);
    numberFormatCache.set(cacheKey, formatter);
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
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
): string {
  return new Intl.DateTimeFormat(locale, options).format(new Date(ms));
}

export function formatRelativeTime(ms: number, nowMs = Date.now(), locale = activeLocale): string {
  const deltaSeconds = Math.round((ms - nowMs) / 1000);
  const abs = Math.abs(deltaSeconds);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (abs < 60) return rtf.format(deltaSeconds, "second");
  if (abs < 3600) return rtf.format(Math.round(deltaSeconds / 60), "minute");
  if (abs < 86_400) return rtf.format(Math.round(deltaSeconds / 3600), "hour");
  if (abs < 2_592_000) return rtf.format(Math.round(deltaSeconds / 86_400), "day");
  if (abs < 31_536_000) return rtf.format(Math.round(deltaSeconds / 2_592_000), "month");
  return rtf.format(Math.round(deltaSeconds / 31_536_000), "year");
}
