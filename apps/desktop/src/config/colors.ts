// Central palette configuration for user-content identity colors (tags,
// folders, cloud providers, tools). Theme/surface colors live in
// `styles/tokens.css`; these values are stored in user data or provider
// metadata and cannot be expressed as semantic tokens, so every surface that
// edits or renders them imports them from this single module.

/** Default tag color swatches (also used by the tag manager and pickers). */
export const TAG_COLORS = [
  "#ff3b30",
  "#ff9500",
  "#ffcc00",
  "#34c759",
  "#007aff",
  "#af52de",
  "#8e8e93",
  "#ff2d55",
  "#00c7be",
] as const;

export const DEFAULT_TAG_COLOR = TAG_COLORS[0];

/** Neutral gray used when a folder/tag has no custom color. */
export const DEFAULT_FOLDER_COLOR = "#8e8e93";

/** Smart folder default accent. */
export const DEFAULT_SMART_FOLDER_COLOR = "#007aff";

/** Pen color default for the image markup tool. */
export const DEFAULT_PEN_COLOR = "#e11d48";

/** Fallback accent shown in the color input when following the OS accent. */
export const DEFAULT_ACCENT_COLOR = "#0a7cff";

/** Folder appearance swatches: `value === ""` means "no custom color". */
export const FOLDER_COLOR_OPTIONS = [
  { value: "", labelKey: "phase14.appearance.none" },
  { value: "#ef4444", labelKey: "phase14.appearance.red" },
  { value: "#f97316", labelKey: "phase14.appearance.orange" },
  { value: "#eab308", labelKey: "phase14.appearance.yellow" },
  { value: "#22c55e", labelKey: "phase14.appearance.green" },
  { value: "#3b82f6", labelKey: "phase14.appearance.blue" },
  { value: "#a855f7", labelKey: "phase14.appearance.purple" },
  { value: "#ec4899", labelKey: "phase14.appearance.pink" },
  { value: "#6b7280", labelKey: "phase14.appearance.gray" },
] as const;

/** Provider brand tints for the shared cloud icon. */
export const CLOUD_PROVIDER_COLORS: Record<string, string> = {
  onedrive: "#0a64c2",
  "onedrive-business": "#0a64c2",
  dropbox: "#0061ff",
  "google-drive": "#1a73e8",
  icloud: "#3693f3",
  nextcloud: "#0082c9",
  owncloud: "#1d5d95",
  generic: "var(--text-tertiary)",
};
