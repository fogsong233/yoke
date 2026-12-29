import type { ReactNode } from "react";

const icons: Record<string, ReactNode> = {
  split: (
    <>
      <rect x="2" y="2.6" width="12" height="10.8" rx="1.6" />
      <path d="M8 2.6v10.8" />
    </>
  ),
  pause: <path d="M5.5 3.5v9m5-9v9" strokeWidth="2" />,
  sort: <path d="m5 6 3-3 3 3m-6 4 3 3 3-3" />,
  shield: (
    <path d="M8 1.5c1.8 1.25 3.8 1.9 5.25 2.15V7c0 3.35-2 5.9-5.25 7.5C4.75 12.9 2.75 10.35 2.75 7V3.65C4.2 3.4 6.2 2.75 8 1.5Zm-2.5 6L7.2 9.2l3.35-3.35" />
  ),
  open: (
    <path d="M8 2.5 13.75 5.5 8 8.5 2.25 5.5 8 2.5zM2.25 8.5l5.75 3 5.75-3M2.25 11.25l5.75 3 5.75-3" />
  ),
  projectTree: (
    <>
      <rect x="2" y="2.25" width="5.5" height="3.75" rx="1" />
      <rect x="8.75" y="6.25" width="5.25" height="3.5" rx="1" />
      <rect x="8.75" y="10.5" width="5.25" height="3.5" rx="1" />
      <path d="M4.25 6v6.25h4.5M4.25 8h4.5" />
    </>
  ),
  folder: (
    <path d="M2 4.4A1.4 1.4 0 0 1 3.4 3h2.45c.4 0 .78.18 1.03.5l.52.66c.14.18.36.29.6.29h4.6A1.4 1.4 0 0 1 14 5.85v5.75A1.4 1.4 0 0 1 12.6 13H3.4A1.4 1.4 0 0 1 2 11.6z" />
  ),
  device: (
    <path d="M3.25 2.75h9.5a1.5 1.5 0 0 1 1.5 1.5V9.5a1.5 1.5 0 0 1-1.5 1.5h-9.5a1.5 1.5 0 0 1-1.5-1.5V4.25a1.5 1.5 0 0 1 1.5-1.5zM5.25 13.25h5.5M8 11v2.25" />
  ),
  screen: <rect x="4" y="1.75" width="8" height="12.5" rx="1.75" />,
  sun: (
    <>
      <circle cx="8" cy="8" r="2.75" />
      <path d="M8 1.75v1.3M8 12.95v1.3M1.75 8h1.3M12.95 8h1.3M3.58 3.58l.92.92M11.5 11.5l.92.92M12.42 3.58l-.92.92M4.5 11.5l-.92.92" />
    </>
  ),
  moon: <path d="M12.75 9.85A5.15 5.15 0 0 1 6.15 3.25a5.2 5.2 0 1 0 6.6 6.6z" />,
  usage: <path d="M8 2.5A5.5 5.5 0 1 1 3.1 10.5M8 5.5V8l2 1.5" />,
  menu: <path d="M2.5 4.25h11M2.5 8h11M2.5 11.75h11" />,
  back: <path d="M10 3.5 5.5 8 10 12.5" />,
  swap: (
    <path d="m10.75 2.75 2.5 2.5-2.5 2.5M13.25 5.25H2.75M5.25 13.25l-2.5-2.5 2.5-2.5M2.75 10.75h10.5" />
  ),
  pin: <path d="M8 10.5v3.75M5.25 3h5.5l-.6 3.6 1.6 1.9v1.5h-7.5V8.5l1.6-1.9z" />,
  external: (
    <path d="M9.25 2.75h4v4M13.25 2.75 7.75 8.25M6.75 3.75H4a1.25 1.25 0 0 0-1.25 1.25v7A1.25 1.25 0 0 0 4 13.25h7a1.25 1.25 0 0 0 1.25-1.25V9.25" />
  ),
  tree: <path d="M2.5 3.5h4.5M5 6.5h6M5 9.5h6M5 12.5h4.5M3 3.5v9" />,
  list: <path d="M2.75 4h.5M5.75 4h7.5M2.75 8h.5M5.75 8h7.5M2.75 12h.5M5.75 12h7.5" />,
  refresh: <path d="M13 4v3h-3M13 7a5.4 5.4 0 1 0-.4 3.5" />,
  tool: (
    <path d="M2.5 2.5h4.5v4.5H2.5zM9 9h4.5v4.5H9zM7 4.75h2.25a2 2 0 0 1 2 2V9M9 11.25H6.75a2 2 0 0 1-2-2V7" />
  ),
  projects: (
    <path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.7H13a1 1 0 0 1 1 1v5.3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" />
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
  view: (
    <>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.75" />
      <path d="M2.25 6.25h11.5M7.5 6.25v7" />
    </>
  ),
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
  more: <path d="M3.5 8h.1m4.35 0h.1m4.35 0h.1" strokeWidth="2" />,
  trash: <path d="M2.8 4.6h10.4m-7-2h3.6m2.4 2-.8 8.7H4.6l-.8-8.7M6.6 6.6v4.6m2.8-4.6v4.6" />,
};

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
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
