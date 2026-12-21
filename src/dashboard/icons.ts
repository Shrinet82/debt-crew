/** Inline SVG icons: one line set drawn on a 24-unit grid, shown at 16px with a 1.5px stroke. */
const PATHS = {
  overview: `<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>`,
  live: `<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>`,
  runs: `<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>`,
  bench: `<path d="M9 3h6M10 3v6.5L4.6 18.4A1.8 1.8 0 0 0 6.1 21h11.8a1.8 1.8 0 0 0 1.5-2.6L14 9.5V3M7.5 15h9"/>`,
  touch: `<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M10 12.5 8 14.5l2 2M14 12.5l2 2-2 2"/>`,
  ask: `<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>`,
  repo: `<circle cx="6" cy="18" r="2.5"/><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M6 8.5v7M18 8.5a7 7 0 0 1-7 7H8.5"/>`,
  back: `<path d="M19 12H5M11 18l-6-6 6-6"/>`,
  reports: `<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>`,
  usage: `<path d="M3 3v18h18"/><path d="M7 16v-4M11 16V8M15 16v-6M19 16V5"/>`,
} as const;

export type IconName = keyof typeof PATHS;

/** An icon as trusted SVG markup; decorative, so hidden from assistive tech. */
export const iconSvg = (name: IconName): string =>
  `<svg class="icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">${PATHS[name]}</svg>`;

/** The mark: a rounded primary block with a crescent cut out of it (a night, a block of debt). */
export const LOGO_SVG =
  `<svg class="logo" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false">` +
  `<rect class="blk" width="20" height="20" rx="5"/><circle class="cut" cx="9" cy="10.5" r="5.5"/><circle class="blk" cx="11.6" cy="8.4" r="4.7"/></svg>`;
