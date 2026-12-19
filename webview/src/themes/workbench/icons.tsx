import type { ReactNode } from "react";

const icons: Record<string, ReactNode> = {
  workspaces: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.2" />
      <path d="M6.2 3v10" />
    </>
  ),
  search: (
    <>
      <circle cx="7.2" cy="7.2" r="4.5" />
      <path d="M10.8 10.8L14 14" />
    </>
  ),
  board: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.2" />
      <path d="M6.2 3v10M9.8 3v10" />
    </>
  ),
  hosts: (
    <>
      <rect x="2.5" y="2.5" width="11" height="4.2" rx="1" />
      <rect x="2.5" y="9.3" width="11" height="4.2" rx="1" />
      <circle cx="5" cy="4.6" r=".6" fill="currentColor" />
      <circle cx="5" cy="11.4" r=".6" fill="currentColor" />
    </>
  ),
  settings: (
    <>
      <path d="M2 4h2.5m3 0H14M2 8h6.5m3 0H14M2 12h3.5m3 0H14" />
      <circle cx="6" cy="4" r="1.3" />
      <circle cx="10" cy="8" r="1.3" />
      <circle cx="7" cy="12" r="1.3" />
    </>
  ),
  files: <path d="M3.5 2.5h5.2l3.3 3.3v7.7h-8.5zM8.7 2.5v3.3H12" />,
  changes: <path d="M8 2.8v5.4M5.3 5.5h5.4M5.3 12.2h5.4" />,
  tasks: (
    <>
      <path d="M3 4.5h10M3 8h7M3 11.5h5" />
      <circle cx="12" cy="10.5" r="2" />
    </>
  ),
  plus: <path d="M8 3.2v9.6M3.2 8h9.6" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  chevron: <path d="M6 3.5L10.5 8 6 12.5" />,
  chevronDown: <path d="M3.5 6L8 10.5 12.5 6" />,
  branch: (
    <>
      <circle cx="5" cy="4" r="1.5" />
      <circle cx="5" cy="12" r="1.5" />
      <circle cx="11.5" cy="6.2" r="1.5" />
      <path d="M5 5.5v5M11.5 7.7c0 2.3-2 2.8-6.5 2.8" />
    </>
  ),
  pr: (
    <>
      <circle cx="4.8" cy="4.2" r="1.4" />
      <circle cx="4.8" cy="11.8" r="1.4" />
      <circle cx="11.4" cy="11.8" r="1.4" />
      <path d="M4.8 5.6v4.8M11.4 10.4V6.8c0-1.6-1-2.5-2.8-2.5H7.6" />
    </>
  ),
  sidebar: (
    <>
      <rect x="2" y="2.8" width="12" height="10.4" rx="1.2" />
      <path d="M6 2.8v10.4" />
    </>
  ),
  inspector: (
    <>
      <rect x="2" y="2.8" width="12" height="10.4" rx="1.2" />
      <path d="M10 2.8v10.4" />
    </>
  ),
  maximize: <path d="M2.8 6V2.8H6M10 2.8h3.2V6M13.2 10v3.2H10M6 13.2H2.8V10" />,
  restore: <path d="M6 2.8V6H2.8M10 2.8V6h3.2M10 13.2V10h3.2M6 13.2V10H2.8" />,
  play: <path d="M5 3.4l7.4 4.6L5 12.6z" />,
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1" fill="currentColor" stroke="none" />,
  send: <path d="M8 12.6V3.5M4.4 7.1L8 3.5l3.6 3.6" />,
  attach: (
    <path d="M11.5 7.2l-4.6 4.6a2.3 2.3 0 0 1-3.3-3.3l5.3-5.3a1.5 1.5 0 0 1 2.1 2.1L6 10.3a.8.8 0 0 1-1.1-1.1l4.1-4.1" />
  ),
  copy: (
    <>
      <rect x="5.2" y="5.2" width="7.8" height="8.3" rx="1" />
      <path d="M3.2 10.5V3.4a1 1 0 0 1 1-1h6.4" />
    </>
  ),
  quote: (
    <path d="M3.2 7.5h3.2v3.8H3.2zM9.6 7.5h3.2v3.8H9.6zM4.8 7.5c0-2 1-3 2.4-3.3M11.2 7.5c0-2 1-3 2.4-3.3" />
  ),
  terminal: <path d="M3.2 5l3 3-3 3M8 11.2h4.8" />,
  edit: <path d="M9.8 3.2l3 3-6.6 6.6H3.2V9.8z" />,
  spark: (
    <path
      d="M8 2.2C8.4 5.4 10.6 7.6 13.8 8C10.6 8.4 8.4 10.6 8 13.8C7.6 10.6 5.4 8.4 2.2 8C5.4 7.6 7.6 5.4 8 2.2Z"
      fill="currentColor"
      stroke="none"
    />
  ),
  archive: (
    <>
      <rect x="2.2" y="3" width="11.6" height="3" rx="1" />
      <path d="M3.4 6v6.5a1 1 0 0 0 1 1h7.2a1 1 0 0 0 1-1V6M6.4 9.2h3.2" />
    </>
  ),
  cloud: <path d="M4.6 12h7a2.5 2.5 0 0 0 .5-4.9A3.8 3.8 0 0 0 4.8 6 2.8 2.8 0 0 0 4.6 12z" />,
  check: <path d="M3.5 8.3l2.8 2.8 6.2-6.2" />,
  chat: (
    <path d="M3 4.2a1.2 1.2 0 0 1 1.2-1.2h7.6A1.2 1.2 0 0 1 13 4.2v5.4a1.2 1.2 0 0 1-1.2 1.2H6.4L3.6 13v-2.2H3z" />
  ),
  layers: <path d="M8 2.8l5.5 3-5.5 3-5.5-3zM2.5 8.5L8 11.5l5.5-3" />,
  brand: <path d="M3.33 13 8 3l4.67 10M5.47 9.47h5.06" />,
  more: <path d="M3.5 8h.1m4.35 0h.1m4.35 0h.1" strokeWidth="2" />,
  trash: <path d="M2.8 4.6h10.4m-7-2h3.6m2.4 2-.8 8.7H4.6l-.8-8.7M6.6 6.6v4.6m2.8-4.6v4.6" />,
};

export function WbIcon({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {Object.hasOwn(icons, name) ? icons[name] : icons.spark}
    </svg>
  );
}
