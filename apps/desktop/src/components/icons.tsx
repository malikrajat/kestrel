import type { ReactNode, SVGProps } from "react";

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  size?: number;
}

function Icon({ size = 16, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export function KestrelLogo({ size = 20, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <defs>
        <linearGradient
          id="kestrelTile"
          x1="14"
          y1="1"
          x2="18"
          y2="31"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#164262" />
          <stop offset="1" stopColor="#07182c" />
        </linearGradient>
        <linearGradient
          id="kestrelFolder"
          x1="17"
          y1="11.5"
          x2="17"
          y2="26"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#7ed9ff" />
          <stop offset="1" stopColor="#1970e6" />
        </linearGradient>
        <linearGradient
          id="kestrelTab"
          x1="10"
          y1="8"
          x2="10"
          y2="13.5"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#ffdb70" />
          <stop offset="1" stopColor="#f09c1c" />
        </linearGradient>
      </defs>
      {/* Rounded tile fills ~93% of the canvas so the taskbar icon reads large, like Explorer/Finder. */}
      <rect x="1.1" y="1.1" width="29.8" height="29.8" rx="6.9" fill="url(#kestrelTile)" />
      <path
        d="M2.6 13.6C2.6 9 5.9 5.4 10.3 4.6"
        stroke="#7cc4e8"
        strokeOpacity="0.32"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      {/* Warm folder tab (Windows cue) + Finder-blue folder front (large glyph). */}
      <rect x="4.8" y="8.2" width="12.2" height="6.2" rx="1.7" fill="url(#kestrelTab)" />
      <rect x="4.8" y="11.5" width="22.4" height="14.4" rx="2.5" fill="url(#kestrelFolder)" />
      <path
        d="M6.2 13.4c.3-.8 1-1.2 1.9-1.2h15.8c.9 0 1.6.4 1.9 1.2"
        stroke="#c7efff"
        strokeOpacity="0.38"
        strokeWidth="0.9"
        strokeLinecap="round"
      />
      {/* Bold kestrel wing "K" + golden eye accent. */}
      <path
        d="M13 14.8v8.2M13.5 18.9l8-4.6M13.5 18.6l8 4.3"
        stroke="#ffffff"
        strokeWidth="2.95"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="18.1" cy="18.6" r="1.15" fill="#ffcd54" />
    </svg>
  );
}

export const ChevronLeftIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M10 3.5 5.5 8l4.5 4.5" />
  </Icon>
);

export const ChevronRightIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 3.5 10.5 8 6 12.5" />
  </Icon>
);

export const ChevronUpIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 10 8 5.5l4.5 4.5" />
  </Icon>
);

export const ChevronDownIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 6 8 10.5 12.5 6" />
  </Icon>
);

export const FolderIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2 4.5c0-.6.4-1 1-1h3.2l1.4 1.5H13c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1v-7.5Z" />
  </Icon>
);

export const FileIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 2.5h5.2l3.3 3.3v7.2a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-10a.5.5 0 0 1 .5-.5Z" />
    <path d="M8.5 2.7v3.3h3.2" />
  </Icon>
);

export const PencilIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m10.8 2.8 2.4 2.4-7.6 7.6-2.9.5.5-2.9 7.6-7.6Z" />
  </Icon>
);

export const CloudIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4.6 12.5h7a2.7 2.7 0 0 0 .4-5.4A4 4 0 0 0 4.2 6.4a3.1 3.1 0 0 0 .4 6.1Z" />
  </Icon>
);

export const NetworkIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="4" r="1.6" />
    <circle cx="3.5" cy="12" r="1.6" />
    <circle cx="12.5" cy="12" r="1.6" />
    <path d="M8 5.6v3.2M8 8.8 4.6 10.8M8 8.8l3.4 2" />
  </Icon>
);

export const GitBranchIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="5" r="1.5" />
    <path d="M4.5 5v6M11.5 6.5c0 2.4-2 3.8-5.2 3.8" />
  </Icon>
);

export const GitMergeIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="12.5" r="1.5" />
    <path d="M4.5 5v6M4.5 8.2c0-2.2 1.9-3.4 4.3-3.4 1.5 0 2.7.9 2.7 2.4v3.8" />
  </Icon>
);

export const SearchIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="7" cy="7" r="4.2" />
    <path d="m10.2 10.2 3.3 3.3" />
  </Icon>
);

export const RefreshIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M13 8a5 5 0 1 1-1.5-3.6" />
    <path d="M13 3v2.4h-2.4" />
  </Icon>
);

export const PlusIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 3v10M3 8h10" />
  </Icon>
);

export const MoreHorizontalIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="3.5" cy="8" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="12.5" cy="8" r="0.9" fill="currentColor" stroke="none" />
  </Icon>
);

export const SidebarIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M6 2.5v11" />
  </Icon>
);

export const PanelRightIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M10 2.5v11" />
  </Icon>
);

export const PreviewPaneIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M6.5 2.5v11" />
    <path d="M8.4 8s1.1-1.6 2.3-1.6S13 8 13 8s-1.1 1.6-2.3 1.6S8.4 8 8.4 8Z" />
    <circle cx="10.7" cy="8" r="0.55" fill="currentColor" stroke="none" />
  </Icon>
);

export const DetailsPaneIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M8.5 2.5v11M10.5 6h1.5M10.5 8h1.5M10.5 10h1.5" />
  </Icon>
);

export const SplitPanesIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="2.5" width="5" height="11" rx="1.2" />
    <rect x="9" y="2.5" width="5" height="11" rx="1.2" />
  </Icon>
);

export const ViewMenuIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M2 6h12M6.5 6v7.5" />
  </Icon>
);

export const LayoutGridIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2.2" y="2.2" width="4.8" height="4.8" rx="1" />
    <rect x="9" y="2.2" width="4.8" height="4.8" rx="1" />
    <rect x="2.2" y="9" width="4.8" height="4.8" rx="1" />
    <rect x="9" y="9" width="4.8" height="4.8" rx="1" />
  </Icon>
);

export const SortIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 4h6M2.5 8h4M2.5 12h2.5" />
    <path d="M11 3.2v9.6M8.9 5.3 11 3.2l2.1 2.1M8.9 10.7 11 12.8l2.1-2.1" />
  </Icon>
);

export const CompassIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.8" />
    <path d="m10.4 5.6-1.5 3.3-3.3 1.5 1.5-3.3 3.3-1.5Z" />
  </Icon>
);

export const CommandIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M10 4v8a2 2 0 1 0 2-2H4a2 2 0 1 0 2 2V4a2 2 0 1 0-2 2h8a2 2 0 1 0-2-2Z" />
  </Icon>
);

export const BatchRenameIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 4h5M2.5 7.5h3.5M2.5 11h2.5" />
    <path d="m10.2 3.2 2.6 2.6-5.4 5.4-3.1.5.5-3.1 5.4-5.4Z" />
  </Icon>
);

export const CopyPathIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2 5c0-.5.4-.9.9-.9h3l1.2 1.4h5.9c.5 0 .9.4.9.9v1.2" />
    <path d="M2 5v6.6c0 .5.4.9.9.9h4.1" />
    <rect x="8" y="7.8" width="6" height="6" rx="1.1" />
    <path d="M10 10h2M10 11.7h1.4" />
  </Icon>
);

export const ZapIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9.2 1.8 3.2 9h4l-.6 5.2L12.8 7h-4l.4-5.2Z" />
  </Icon>
);

export const HistoryIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 8a5 5 0 1 0 1.5-3.6" />
    <path d="M3 3.2v2.6h2.6" />
    <path d="M8 5.2V8l2.1 1.2" />
  </Icon>
);

export const InfoIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.8" />
    <path d="M8 7.4v3.4M8 5.2h.01" />
  </Icon>
);

export const SettingsIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="2.2" />
    <path d="M8 1.8v1.5M8 12.7v1.5M1.8 8h1.5M12.7 8h1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1" />
  </Icon>
);

export const SunIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="2.8" />
    <path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1" />
  </Icon>
);

export const MoonIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12.8 9.6A5.4 5.4 0 0 1 6.4 3.2a5.4 5.4 0 1 0 6.4 6.4Z" />
  </Icon>
);

export const MonitorIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="3" width="12" height="8" rx="1.3" />
    <path d="M5.5 13.2h5M8 11v2.2" />
  </Icon>
);

export const XIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Icon>
);

export const MinusIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 8h10" />
  </Icon>
);

export const SquareIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3.2" y="3.2" width="9.6" height="9.6" rx="1" />
  </Icon>
);

export const RestoreIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2.5" y="4.5" width="8" height="8" rx="1" />
    <path d="M5.5 4.5v-1a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1" />
  </Icon>
);

export const CheckIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m3.2 8.4 3 3 6.6-6.8" />
  </Icon>
);

export const AlertTriangleIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 2.2 14 13H2L8 2.2Z" />
    <path d="M8 6.3v3.2M8 11.2h.01" />
  </Icon>
);

export const AlertCircleIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.8" />
    <path d="M8 5v3.4M8 10.8h.01" />
  </Icon>
);

export const BugIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="4.5" y="4.5" width="7" height="9" rx="3.2" />
    <path d="M6 2.5 7 4.5M10 2.5 9 4.5M2 7.5h2.5M11.5 7.5H14M2.2 11h2.3M11.5 11h2.3" />
  </Icon>
);

export const GaugeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 11.5a6 6 0 1 1 11 0" />
    <path d="m8 9 2.5-3.2M8 9h.01" />
  </Icon>
);

export const PlayIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4.5 3.2v9.6L12.5 8 4.5 3.2Z" fill="currentColor" stroke="none" />
  </Icon>
);

export const StopIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" stroke="none" />
  </Icon>
);

export const CopyIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
    <path d="M3.5 10.5h-.8a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v.8" />
  </Icon>
);

export const ScissorsIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="4" cy="11.5" r="2" />
    <circle cx="4" cy="4.5" r="2" />
    <path d="M5.7 5.6 14 11.5M5.7 10.4 14 4.5" />
  </Icon>
);

export const PasteIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3" y="3.2" width="8.2" height="10.3" rx="1.2" />
    <path d="M5.6 3.2V2.3c0-.4.3-.7.7-.7h2.2c.4 0 .7.3.7.7v.9" />
    <path d="M5.4 7.2h4.4M5.4 9.6h4.4" />
  </Icon>
);

export const StarIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m8 2 1.8 3.7 4.1.6-3 2.9.7 4.1L8 11.4 4.4 13.3l.7-4.1-3-2.9 4.1-.6L8 2Z" />
  </Icon>
);

export const ClockIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.8" />
    <path d="M8 4.8V8l2.2 1.3" />
  </Icon>
);

export const HomeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m2.3 7.6 5.7-5 5.7 5" />
    <path d="M4 6.6v6.4h8V6.6" />
  </Icon>
);

export const ImageIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="2.8" width="12" height="10.4" rx="1.5" />
    <circle cx="5.6" cy="6.2" r="1" />
    <path d="m2.6 11 3.2-3 2.3 2.2 2-1.8 3.2 2.8" />
  </Icon>
);

export const DocumentIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 2.5h5.2l3.3 3.3v7.2a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-10a.5.5 0 0 1 .5-.5Z" />
    <path d="M8.5 2.7v3.3h3.2" />
    <path d="M5.2 8.1h5M5.2 10.1h5M5.2 12h3.2" />
  </Icon>
);

export const PdfIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 2.5h5.2l3.3 3.3v7.2a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-10a.5.5 0 0 1 .5-.5Z" />
    <path d="M8.5 2.7v3.3h3.2" />
    <path d="M4.7 8h6.6v4.6H4.7z" />
    <text
      x="8"
      y="11.3"
      textAnchor="middle"
      fontSize="3.4"
      fontWeight="700"
      fontFamily="sans-serif"
      fill="currentColor"
      stroke="none"
    >
      PDF
    </text>
  </Icon>
);

export const SpreadsheetIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 2.5h5.2l3.3 3.3v7.2a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-10a.5.5 0 0 1 .5-.5Z" />
    <path d="M8.5 2.7v3.3h3.2" />
    <path d="M4.7 7.4h6.6v5H4.7zM4.7 9.1h6.6M4.7 10.8h6.6M6.9 7.4v5M9.1 7.4v5" />
  </Icon>
);

export const PresentationIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="2.8" width="12" height="8.4" rx="1.3" />
    <path d="M5.2 9V7.1M8 9V5.5M10.8 9V6.3M4.8 13.1h6.4M8 11.2v1.9" />
  </Icon>
);

export const ExecutableIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="2.8" width="12" height="10.4" rx="1.4" />
    <path d="M2 5.7h12" />
    <path d="m4.8 8 1.3 1.1-1.3 1.1M7.2 10.2h2.4" />
  </Icon>
);

export const VideoIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M6.5 5.7v4.6L10.4 8 6.5 5.7Z" fill="currentColor" stroke="none" />
  </Icon>
);

export const AudioIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6.2 11.2V4.3l6-1.1v6.3" />
    <circle cx="4.4" cy="11.2" r="1.8" />
    <circle cx="10.4" cy="9.5" r="1.8" />
  </Icon>
);

export const HardDriveIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="4" width="12" height="8" rx="1.8" />
    <path d="M4.5 8h.01M11.2 8h.3" />
    <path d="M4.5 11.8v1.4M11.5 11.8v1.4" />
  </Icon>
);

export const TagIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 7.2V3.2a.7.7 0 0 1 .7-.7h4l6.3 6.3a1 1 0 0 1 0 1.4l-3.6 3.6a1 1 0 0 1-1.4 0L2.5 7.2Z" />
    <circle cx="5.3" cy="5.3" r="0.8" fill="currentColor" stroke="none" />
  </Icon>
);

export const SlidersIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 4.5h6M11 4.5h2.5M2.5 8h2.2M6.8 8h6.7M2.5 11.5h5.5M10.5 11.5h3" />
    <circle cx="10" cy="4.5" r="1.2" />
    <circle cx="5.6" cy="8" r="1.2" />
    <circle cx="9.3" cy="11.5" r="1.2" />
  </Icon>
);

export const TrashIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 4.5h10M6 4.5V3h4v1.5M4.2 4.5l.6 8.2a1 1 0 0 0 1 .8h4.4a1 1 0 0 0 1-.8l.6-8.2" />
  </Icon>
);

export const TerminalIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="m4.8 6.3 2 1.9-2 1.9M8.2 10.2h3" />
  </Icon>
);

export const CodeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m5.3 4.5-3.2 3.5 3.2 3.5M10.7 4.5l3.2 3.5-3.2 3.5M9.2 3.1 6.8 12.9" />
  </Icon>
);

export const MailIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="3.5" width="12" height="9" rx="1.3" />
    <path d="m2.7 4.6 5.3 4 5.3-4" />
  </Icon>
);

export const DatabaseIcon = (p: IconProps) => (
  <Icon {...p}>
    <ellipse cx="8" cy="4" rx="5" ry="2" />
    <path d="M3 4v4c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8v4c0 1.1 2.2 2 5 2s5-.9 5-2V8" />
  </Icon>
);

export const DownloadIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 2.2v7.4M4.9 6.8 8 9.9l3.1-3.1" />
    <path d="M2.8 11.2v1.6c0 .5.4.8.9.8h8.6c.5 0 .9-.3.9-.8v-1.6" />
  </Icon>
);

export const ExternalLinkIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9.2 2.5h4.3v4.3M13.5 2.5 7.4 8.6" />
    <path d="M11.7 9.1v3.2c0 .6-.5 1.1-1.1 1.1H3.4c-.6 0-1.1-.5-1.1-1.1V5.1c0-.6.5-1.1 1.1-1.1h3.2" />
  </Icon>
);

export const GlobeIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.8" />
    <path d="M2.4 8h11.2M8 2.2c1.6 1.6 2.4 3.5 2.4 5.8S9.6 12.2 8 13.8C6.4 12.2 5.6 10.3 5.6 8S6.4 3.8 8 2.2Z" />
  </Icon>
);

export const StoreIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.2 5.3h9.6l-.6 8a1 1 0 0 1-1 .9H4.8a1 1 0 0 1-1-.9l-.6-8Z" />
    <path d="M5.7 5.3V4a2.3 2.3 0 0 1 4.6 0v1.3" />
  </Icon>
);

export const GitHubIcon = ({ size = 16, ...rest }: IconProps) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
    <path d="M8 .5a7.5 7.5 0 0 0-2.37 14.62c.38.07.52-.16.52-.36v-1.28c-2.1.46-2.54-1.01-2.54-1.01-.34-.87-.84-1.1-.84-1.1-.69-.47.05-.46.05-.46.76.05 1.16.78 1.16.78.68 1.16 1.78.83 2.21.63.07-.49.27-.83.48-1.02-1.68-.19-3.44-.84-3.44-3.74 0-.83.29-1.5.78-2.03-.08-.19-.34-.96.07-2 0 0 .63-.2 2.07.77a7.2 7.2 0 0 1 3.77 0c1.44-.97 2.07-.77 2.07-.77.41 1.04.15 1.81.07 2 .49.53.78 1.2.78 2.03 0 2.91-1.77 3.55-3.45 3.74.27.23.51.69.51 1.4v2.07c0 .2.14.44.52.36A7.5 7.5 0 0 0 8 .5Z" />
  </svg>
);

export const HeartIcon = ({ size = 16, ...rest }: IconProps) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
    <path d="M8 13.7 2.9 8.9C1.2 7.2 1.4 4.5 3.3 3.2a3.1 3.1 0 0 1 4.1.6l.6.7.6-.7a3.1 3.1 0 0 1 4.1-.6c1.9 1.3 2.1 4 .4 5.7L8 13.7Z" />
  </svg>
);

export const ShieldCheckIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 1.8 13 3.8v3.6c0 3-2.1 5.2-5 6.8-2.9-1.6-5-3.8-5-6.8V3.8L8 1.8Z" />
    <path d="m5.8 8 1.6 1.6 3-3.2" />
  </Icon>
);

export const RotateLeftIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4.2 6.2A4.6 4.6 0 1 1 4 9.5" />
    <path d="M2.5 3.5v3h3" />
  </Icon>
);

export const RotateRightIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M11.8 6.2A4.6 4.6 0 1 0 12 9.5" />
    <path d="M13.5 3.5v3h-3" />
  </Icon>
);

export const ZoomInIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="7" cy="7" r="4.2" />
    <path d="m10.2 10.2 3.3 3.3M7 5.2v3.6M5.2 7h3.6" />
  </Icon>
);

export const ZoomOutIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="7" cy="7" r="4.2" />
    <path d="m10.2 10.2 3.3 3.3M5.2 7h3.6" />
  </Icon>
);

export const MaximizeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 2.5H2.5V6M10 2.5h3.5V6M13.5 10v3.5H10M2.5 10v3.5H6" />
  </Icon>
);

export const MinimizeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 6H6V2.5M9.5 6h3.5V2.5M13 10H9.5v3.5M6.5 10H3v3.5" />
  </Icon>
);

export const ShareIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="11.5" cy="3.5" r="1.8" />
    <circle cx="4.5" cy="8" r="1.8" />
    <circle cx="11.5" cy="12.5" r="1.8" />
    <path d="m6.1 7.1 3.8-2.6M6.1 8.9l3.8 2.6" />
  </Icon>
);

export const SaveIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 2.5h8.2L13.5 4.8V13a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5Z" />
    <path d="M5 2.8v3.4h5V2.8M5 13.2V9.5h6v3.7" />
  </Icon>
);

export const EyeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4Z" />
    <circle cx="8" cy="8" r="1.8" />
  </Icon>
);

export const ArchiveIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2 4.5c0-.6.4-1 1-1h3.2l1.4 1.5H13c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1v-7.5Z" />
    <path d="M6.6 6.8h2.8M6.6 9h2.8M8 6.8v3.6" />
  </Icon>
);

export const LinkIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6.5 9.5 9.5 6.5" />
    <path d="M7.2 4.8 8.6 3.4a2.3 2.3 0 0 1 3.3 3.3L10.5 8.1M8.8 11.2l-1.4 1.4a2.3 2.3 0 0 1-3.3-3.3l1.4-1.4" />
  </Icon>
);

export const CompressIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 2.5h7l3 3v8a.5.5 0 0 1-.5.5h-9.5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5Z" />
    <path d="M8 3v3M8 6l-1.6-1.4M8 6l1.6-1.4M6.2 9.2h3.6M8 9.2v3.2" />
  </Icon>
);

export const ExtractIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 2.5h7l3 3v8a.5.5 0 0 1-.5.5h-9.5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5Z" />
    <path d="M8 6.2v5.4M5.8 9.5 8 11.7l2.2-2.2" />
  </Icon>
);

export const LockSmallIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3.5" y="7" width="9" height="6" rx="1" />
    <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" />
  </Icon>
);

export const PinIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9.5 2.5l4 4-1.5 1.5-1-1-2.5 2.5 1 3-1 1-3.2-4.2-3.3 3.2-0.8-.8 3.2-3.3L1.5 4.5l1-1 3 1 2.5-2.5-1-1z" />
  </Icon>
);
