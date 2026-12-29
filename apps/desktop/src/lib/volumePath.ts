// Phase 15 volume provider path helpers. Mirrors the Rust
// `VolumeLocationPath` (`<stable-id>/<partition-index>/<inner>`) and opaque
// `volume-entry:<hex>` ids so the webview never handles raw device paths.

export const VOLUME_ENTRY_PREFIX = "volume-entry:";

export interface VolumeLocationParts {
  deviceId: string;
  partition: number;
  inner: string;
}

const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function normalizeVolumeInner(value: string): string | null {
  if (value.includes("\0")) return null;
  const parts: string[] = [];
  for (const part of value.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    parts.push(part);
  }
  return parts.join("/");
}

export function parseVolumeLocationPath(path: string): VolumeLocationParts | null {
  const first = path.indexOf("/");
  if (first <= 0) return null;
  const deviceId = path.slice(0, first);
  if (!DEVICE_ID_PATTERN.test(deviceId)) return null;
  const rest = path.slice(first + 1);
  const second = rest.indexOf("/");
  const partitionText = second >= 0 ? rest.slice(0, second) : rest;
  if (!/^\d+$/.test(partitionText)) return null;
  const innerRaw = second >= 0 ? rest.slice(second + 1) : "";
  const inner = normalizeVolumeInner(innerRaw);
  if (inner === null) return null;
  return { deviceId, partition: Number(partitionText), inner };
}

export function formatVolumeLocationPath(deviceId: string, partition: number, inner = ""): string {
  const normalizedInner = normalizeVolumeInner(inner) ?? "";
  return `${deviceId}/${partition}/${normalizedInner}`;
}

export function formatVolumeLocationFromParts(parts: VolumeLocationParts): string {
  return formatVolumeLocationPath(parts.deviceId, parts.partition, parts.inner);
}

export function volumeStableIdOfPath(path: string): string | null {
  return parseVolumeLocationPath(path)?.deviceId ?? null;
}

/** True for `<stable-id>/<partition>(/<inner>)?` provider paths. */
export function isVolumeLocationPath(path: string): boolean {
  return parseVolumeLocationPath(path) !== null;
}

export function encodeVolumeEntryId(fullLocationPath: string): string {
  const bytes = new TextEncoder().encode(fullLocationPath);
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return `${VOLUME_ENTRY_PREFIX}${hex}`;
}

export function decodeVolumeEntryId(
  id: string,
): { locationPath: string; inner: string; parts: VolumeLocationParts } | null {
  if (!id.startsWith(VOLUME_ENTRY_PREFIX)) return null;
  const hex = id.slice(VOLUME_ENTRY_PREFIX.length);
  if (hex.length === 0 || hex.length % 2 !== 0 || /[^0-9a-fA-F]/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < hex.length; index += 2) {
    bytes[index / 2] = Number.parseInt(hex.slice(index, index + 2), 16);
  }
  let locationPath: string;
  try {
    locationPath = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const parts = parseVolumeLocationPath(locationPath);
  if (!parts) return null;
  return { locationPath, inner: parts.inner, parts };
}

export function volumeEntryLocationPath(parentPath: string, name: string): string | null {
  const parts = parseVolumeLocationPath(parentPath);
  if (!parts) return null;
  const inner = normalizeVolumeInner(parts.inner ? `${parts.inner}/${name}` : name);
  if (inner === null || !inner) return null;
  return formatVolumeLocationPath(parts.deviceId, parts.partition, inner);
}

export function volumeEntryIdForPath(parentPath: string, name: string): string | null {
  const full = volumeEntryLocationPath(parentPath, name);
  return full ? encodeVolumeEntryId(full) : null;
}

export function volumeUriForPath(path: string): string {
  return `kestrel://volume/${encodeURIComponent(path)}`;
}

export function parseVolumeUri(input: string): VolumeLocationParts | null {
  const trimmed = input.trim();
  if (!trimmed.toLowerCase().startsWith("kestrel://volume/")) return null;
  const encoded = trimmed.slice("kestrel://volume/".length);
  let decoded: string;
  try {
    decoded = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  return parseVolumeLocationPath(decoded);
}

export interface VolumeBreadcrumb {
  label: string;
  path: string;
}

export function volumeBreadcrumbs(
  locationPath: string,
  rootLabel: string,
  display: string,
): VolumeBreadcrumb[] {
  const parts = parseVolumeLocationPath(locationPath);
  if (!parts) return [];
  const crumbs: VolumeBreadcrumb[] = [
    {
      label: rootLabel || display || parts.deviceId,
      path: formatVolumeLocationPath(parts.deviceId, parts.partition, ""),
    },
  ];
  if (!parts.inner) return crumbs;
  let cumulative = "";
  for (const segment of parts.inner.split("/")) {
    cumulative = cumulative ? `${cumulative}/${segment}` : segment;
    crumbs.push({
      label: segment,
      path: formatVolumeLocationPath(parts.deviceId, parts.partition, cumulative),
    });
  }
  return crumbs;
}
