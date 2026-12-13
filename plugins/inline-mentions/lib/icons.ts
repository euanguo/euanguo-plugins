import type { MentionIconId } from "./types.ts";

export const MENTION_ICON_IDS: readonly MentionIconId[] = [
  "skill",
  "thread",
  "project",
  "section",
  "folder",
  "pdf",
  "word",
  "sheet",
  "slide",
  "markdown",
  "text",
  "ts",
  "js",
  "python",
  "rust",
  "go",
  "java",
  "swift",
  "c-cpp",
  "html",
  "css",
  "code",
  "json",
  "yaml",
  "sql",
  "shell",
  "docker",
  "git",
  "lock",
  "font",
  "image",
  "svg",
  "video",
  "audio",
  "archive",
  "command",
  "command-plan",
  "command-goal",
  "plugin",
  "attachment",
] as const;

function svgToCssUrl(svg: string): string {
  const compact = svg.replace(/\s+/gu, " ").trim();
  const encoded = encodeURIComponent(compact)
    .replace(/%20/gu, " ")
    .replace(/%3D/gu, "=")
    .replace(/%3A/gu, ":")
    .replace(/%2F/gu, "/");
  return `url("data:image/svg+xml,${encoded}")`;
}

function sanitizeHex(hex: string, fallback: string): string {
  return /^#[0-9a-fA-F]{6}$/u.test(hex) ? hex : fallback;
}

/**
 * Monochrome 24x24 vector shapes rendered via CSS `mask` so every icon adopts
 * the active category or theme accent color automatically.
 */
const ICON_MASK_SVGS: Record<MentionIconId, string> = {
  // ChatGPT-style isometric 3D cube
  skill: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3L19.5 7.2V16.8L12 21L4.5 16.8V7.2L12 3Z"/><path d="M4.5 7.2L12 11.5L19.5 7.2"/><path d="M12 11.5V21"/></svg>`,

  // Conversation speech bubble
  thread: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4H17.5A2.5 2.5 0 0 1 20 6.5V14.5A2.5 2.5 0 0 1 17.5 17H9L4.5 20.5V6.5Z"/><path d="M8.5 9H15.5"/><path d="M8.5 12.5H13"/></svg>`,

  // Project workspace box
  project: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9.5H21"/><path d="M8 14.5H16"/></svg>`,

  // Sidebar section stacked rows
  section: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="4" rx="1.2"/><rect x="3" y="10.5" width="12" height="3.5" rx="1.2"/><rect x="3" y="16.5" width="15" height="3.5" rx="1.2"/></svg>`,

  // Directory folder
  folder: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7A2 2 0 0 1 5 5H9.5L11.5 7.5H19A2 2 0 0 1 21 9.5V18A2 2 0 0 1 19 20H5A2 2 0 0 1 3 18V7Z"/></svg>`,

  // Monochrome PDF doc outline (fallback in accent mode)
  pdf: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3H14L19 8V19A2 2 0 0 1 17 21H6A2 2 0 0 1 4 19V5A2 2 0 0 1 6 3Z"/><path d="M14 3V8H19"/><path d="M7.5 17V12.5H9.3A1.4 1.4 0 0 1 9.3 15.2H7.5"/><path d="M12.2 12.5H13.5C14.7 12.5 15.4 13.4 15.4 14.75C15.4 16.1 14.7 17 13.5 17H12.2V12.5Z"/></svg>`,

  // Word document (W)
  word: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3.5"/><path d="M7 8.5L9.2 16L12 10.5L14.8 16L17 8.5"/></svg>`,

  // Spreadsheet table grid
  sheet: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3.5" width="18" height="17" rx="3"/><path d="M3 9.5H21"/><path d="M3 15H21"/><path d="M9.5 9.5V20.5"/></svg>`,

  // Slide / presentation screen
  slide: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="13" rx="2.5"/><path d="M12 17V21"/><path d="M8 21H16"/><path d="M8.5 13V10.5"/><path d="M12 13V8.5"/><path d="M15.5 13V11.5"/></svg>`,

  // Markdown M↓ mark
  markdown: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M6 15V9L9 12.5L12 9V15"/><path d="M16.5 9V15"/><path d="M14.5 13L16.5 15L18.5 13"/></svg>`,

  // Standard document
  text: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3H14L19 8V19A2 2 0 0 1 17 21H6A2 2 0 0 1 4 19V5A2 2 0 0 1 6 3Z"/><path d="M14 3V8H19"/><path d="M8 13H15"/><path d="M8 16.5H13"/></svg>`,

  // TypeScript (TS)
  ts: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3.5"/><path d="M6.5 10H11.5"/><path d="M9 10V17"/><path d="M17.5 10.6C17.1 10.1 16.3 9.9 15.5 9.9C14.3 9.9 13.6 10.6 13.6 11.5C13.6 13.5 17.7 13 17.7 15.2C17.7 16.3 16.8 17 15.5 17C14.5 17 13.7 16.6 13.3 16"/></svg>`,

  // JavaScript (JS)
  js: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3.5"/><path d="M10.5 10V15.3C10.5 16.5 9.8 17.1 8.8 17.1C8 17.1 7.4 16.7 7.1 16"/><path d="M17.5 10.6C17.1 10.1 16.3 9.9 15.5 9.9C14.3 9.9 13.6 10.6 13.6 11.5C13.6 13.5 17.7 13 17.7 15.2C17.7 16.3 16.8 17 15.5 17C14.5 17 13.7 16.6 13.3 16"/></svg>`,

  // Python interlocking loops
  python: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3H9.5A2.5 2.5 0 0 0 7 5.5V8H12V9.5H5.5A2.5 2.5 0 0 0 3 12V14.5A2.5 2.5 0 0 0 5.5 17H7V14.5A2.5 2.5 0 0 1 9.5 12H14.5A2 2 0 0 0 16.5 10V5.5A2.5 2.5 0 0 0 14 3H12Z"/><path d="M12 21H14.5A2.5 2.5 0 0 0 17 18.5V16H12V14.5H18.5A2.5 2.5 0 0 0 21 12V9.5A2.5 2.5 0 0 0 18.5 7H17V9.5A2.5 2.5 0 0 1 14.5 12H9.5A2 2 0 0 0 7.5 14V18.5A2.5 2.5 0 0 0 10 21H12Z"/></svg>`,

  // Rust gear / RS mark
  rust: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="6.5"/><path d="M12 2.5V5.5M12 18.5V21.5M2.5 12H5.5M18.5 12H21.5M5.3 5.3L7.4 7.4M16.6 16.6L18.7 18.7M18.7 5.3L16.6 7.4M7.4 16.6L5.3 18.7"/><path d="M9.8 15V9.5H12.5C13.6 9.5 14.3 10.1 14.3 11.1C14.3 12 13.6 12.6 12.5 12.6H9.8M12.6 12.6L14.5 15"/></svg>`,

  // Go G-O capsule
  go: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 9.2C9.8 8.4 8.8 8 7.6 8C5.3 8 3.6 9.7 3.6 12C3.6 14.3 5.3 16 7.6 16C9.6 16 11 14.7 11 12.7H8.2"/><ellipse cx="16.8" cy="12" rx="3.6" ry="4"/></svg>`,

  // Java / Kotlin coffee & diamond
  java: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 10H16V15A4.5 4.5 0 0 1 11.5 19.5H9.5A4.5 4.5 0 0 1 5 15V10Z"/><path d="M16 11H18A2 2 0 0 1 18 15H16"/><path d="M8 6.5C8 5 9.5 5 9.5 3.5"/><path d="M12 6.5C12 5 13.5 5 13.5 3.5"/></svg>`,

  // Swift swift-bird wing
  swift: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6C17.5 11.5 12.5 14.5 6.5 13.5C9.5 12 11.5 9.5 13 6C10.5 9 8 10.5 4.5 10.5C8.5 15 13 17.5 18.5 17C19.5 18.2 20.3 19.2 21 20C20.5 16 20.2 11 20 6Z"/></svg>`,

  // C / C++ hexagon
  "c-cpp": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.8L20 7.4V16.6L12 21.2L4 16.6V7.4L12 2.8Z"/><path d="M13 9.5A3.2 3.2 0 1 0 13 14.5"/><path d="M15.5 12H18.5M17 10.5V13.5"/></svg>`,

  // HTML / UI components </>
  html: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 8L3.5 12L7.5 16"/><path d="M16.5 8L20.5 12L16.5 16"/><path d="M13.5 6.5L10.5 17.5"/></svg>`,

  // CSS stylesheet #
  css: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4L8 20"/><path d="M16 4L14 20"/><path d="M4.5 9.5H20"/><path d="M3.5 14.5H19"/></svg>`,

  // Generic code file
  code: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3H14L19 8V19A2 2 0 0 1 17 21H6A2 2 0 0 1 4 19V5A2 2 0 0 1 6 3Z"/><path d="M14 3V8H19"/><path d="M9.5 13L7.5 15L9.5 17"/><path d="M13.5 13L15.5 15L13.5 17"/></svg>`,

  // JSON curly braces {}
  json: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 4.5C6.8 4.5 6 5.4 6 7V10C6 11.1 5.3 11.7 4 12C5.3 12.3 6 12.9 6 14V17C6 18.6 6.8 19.5 8.5 19.5"/><path d="M15.5 4.5C17.2 4.5 18 5.4 18 7V10C18 11.1 18.7 11.7 20 12C18.7 12.3 18 12.9 18 14V17C18 18.6 17.2 19.5 15.5 19.5"/></svg>`,

  // YAML / config sliders
  yaml: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7H14M18 7H20"/><circle cx="16" cy="7" r="2"/><path d="M4 12H8M12 12H20"/><circle cx="10" cy="12" r="2"/><path d="M4 17H13M17 17H20"/><circle cx="15" cy="17" r="2"/></svg>`,

  // SQL / database cylinder
  sql: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6V18C4.5 19.55 7.85 20.8 12 20.8C16.15 20.8 19.5 19.55 19.5 18V6"/><path d="M4.5 12C4.5 13.55 7.85 14.8 12 14.8C16.15 14.8 19.5 13.55 19.5 12"/></svg>`,

  // Shell script $_
  shell: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7.5 9.5L10.5 12L7.5 14.5"/><path d="M12.5 15H16.5"/></svg>`,

  // Docker container blocks
  docker: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 13.5H20.5C20 17.5 16.5 20 11.5 20C6.5 20 3.2 17.2 3 13.5Z"/><rect x="6" y="9.5" width="3" height="2.5"/><rect x="10" y="9.5" width="3" height="2.5"/><rect x="14" y="9.5" width="3" height="2.5"/><rect x="10" y="6" width="3" height="2.5"/></svg>`,

  // Git branch graph
  git: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6.5" cy="6" r="2.2"/><circle cx="17.5" cy="8" r="2.2"/><circle cx="6.5" cy="18" r="2.2"/><path d="M6.5 8.2V15.8"/><path d="M17.5 10.2C17.5 13.5 13.5 14 8.7 14"/></svg>`,

  // Lock / cert / lockfile
  lock: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="11" width="15" height="9.5" rx="2.5"/><path d="M8 11V7.5A4 4 0 0 1 16 7.5V11"/></svg>`,

  // Font Aa
  font: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 17.5L8.2 6.5L12 17.5"/><path d="M5.7 14H10.8"/><path d="M19.5 17.5V12.2A2.5 2.5 0 0 0 14.6 11.7"/><path d="M19.5 14.5H16.8C15.2 14.5 14.4 15.3 14.4 16.2C14.4 17 15.2 17.6 16.6 17.6C18.1 17.6 19.5 16.6 19.5 15.4"/></svg>`,

  // Image frame
  image: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5" fill="black" stroke="none"/><path d="M21 15.5L16.5 11L9 18.5"/><path d="M12 15.5L9.5 13L4.5 18"/></svg>`,

  // SVG vector pen / bezier nodes
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17C6 9 18 9 20 17"/><rect x="3" y="16" width="3" height="3"/><rect x="18" y="16" width="3" height="3"/><circle cx="12" cy="8.5" r="2"/><path d="M4 8.5H10M14 8.5H20"/></svg>`,

  // Video play frame
  video: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M10 9L15.5 12L10 15V9Z" fill="black"/></svg>`,

  // Audio waveform
  audio: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10V14"/><path d="M8 7V17"/><path d="M12 4V20"/><path d="M16 8V16"/><path d="M20 10V14"/></svg>`,

  // Archive zip box
  archive: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3.5" width="16" height="17" rx="3"/><path d="M12 4V14.5"/><path d="M10 6.5H12M12 9H14M10 11.5H12"/><rect x="9.5" y="14.5" width="5" height="3" rx="1"/></svg>`,

  // Slash command
  command: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M14.5 7.5L9.5 16.5"/></svg>`,

  // /plan checklist
  "command-plan": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7L6.2 8.7L9 5.5"/><path d="M12 7.5H20"/><path d="M4.5 13L6.2 14.7L9 11.5"/><path d="M12 13.5H20"/><path d="M4.5 19H20"/></svg>`,

  // /goal target
  "command-goal": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.2" fill="black" stroke="none"/></svg>`,

  // Plugin sparkle
  plugin: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3L14.2 9.8L21 12L14.2 14.2L12 21L9.8 14.2L3 12L9.8 9.8L12 3Z"/></svg>`,

  // Generic attachment paperclip
  attachment: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5L11.8 20.7A4.5 4.5 0 0 1 5.4 14.3L14.6 5.1A3 3 0 0 1 18.8 9.3L9.6 18.5A1.5 1.5 0 0 1 7.5 16.4L15.6 8.3"/></svg>`,
};

const MASK_URL_CACHE = new Map<MentionIconId, string>();

export function getMentionIconMaskUrl(icon: MentionIconId): string {
  let cached = MASK_URL_CACHE.get(icon);
  if (cached === undefined) {
    cached = svgToCssUrl(ICON_MASK_SVGS[icon]);
    MASK_URL_CACHE.set(icon, cached);
  }
  return cached;
}

/**
 * Rich multi-color ChatGPT-style filled badges for iconic file formats (when
 * `coloredIcons` + `semantic` mode are active). Uses crisp vector paths only.
 */
export type MultiColorBadgeId =
  | "pdf"
  | "word"
  | "sheet"
  | "slide"
  | "ts"
  | "js"
  | "python"
  | "rust"
  | "go";

export const MULTI_COLOR_BADGE_IDS: readonly MultiColorBadgeId[] = [
  "pdf",
  "word",
  "sheet",
  "slide",
  "ts",
  "js",
  "python",
  "rust",
  "go",
] as const;

export function createMultiColorBadgeUrl(
  badge: MultiColorBadgeId,
  fillHex: string,
): string {
  const hex = sanitizeHex(fillHex, "#e5484d");
  let svg = "";
  switch (badge) {
    case "pdf":
      svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4.5 2H14.5L21 8.5V19A3 3 0 0 1 18 22H4.5A3 3 0 0 1 1.5 19V5A3 3 0 0 1 4.5 2Z" fill="${hex}"/><path d="M14.5 2V7A1.5 1.5 0 0 0 16 8.5H21Z" fill="#ffffff" fill-opacity="0.38"/><path d="M4.3 18V11.6H6.5C7.6 11.6 8.3 12.25 8.3 13.25C8.3 14.25 7.6 14.9 6.5 14.9H4.3" fill="none" stroke="#ffffff" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.1 11.6H11.7C13.05 11.6 13.85 12.75 13.85 14.8C13.85 16.85 13.05 18 11.7 18H10.1V11.6Z" fill="none" stroke="#ffffff" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/><path d="M15.7 18V11.6H19M15.7 14.7H18.3" fill="none" stroke="#ffffff" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      break;
    case "word":
      svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4.5 2H14.5L21 8.5V19A3 3 0 0 1 18 22H4.5A3 3 0 0 1 1.5 19V5A3 3 0 0 1 4.5 2Z" fill="${hex}"/><path d="M14.5 2V7A1.5 1.5 0 0 0 16 8.5H21Z" fill="#ffffff" fill-opacity="0.35"/><path d="M6.3 10.8L8.4 17.5L11.2 12.2L14 17.5L16.1 10.8" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      break;
    case "sheet":
      svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4.5 2H14.5L21 8.5V19A3 3 0 0 1 18 22H4.5A3 3 0 0 1 1.5 19V5A3 3 0 0 1 4.5 2Z" fill="${hex}"/><path d="M14.5 2V7A1.5 1.5 0 0 0 16 8.5H21Z" fill="#ffffff" fill-opacity="0.35"/><path d="M6 11H16.5M6 14.5H16.5M6 18H16.5M10.2 11V18" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round"/></svg>`;
      break;
    case "slide":
      svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4.5 2H14.5L21 8.5V19A3 3 0 0 1 18 22H4.5A3 3 0 0 1 1.5 19V5A3 3 0 0 1 4.5 2Z" fill="${hex}"/><path d="M14.5 2V7A1.5 1.5 0 0 0 16 8.5H21Z" fill="#ffffff" fill-opacity="0.35"/><path d="M8.5 18V10.5H11.8C13.2 10.5 14.1 11.4 14.1 12.65C14.1 13.9 13.2 14.8 11.8 14.8H8.5" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      break;
    case "ts":
      svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="4.5" fill="${hex}"/><path d="M5.5 10.2H11.5M8.5 10.2V18" fill="none" stroke="#ffffff" stroke-width="1.9" stroke-linecap="round"/><path d="M18.2 10.8C17.6 10.2 16.7 9.9 15.8 9.9C14.4 9.9 13.5 10.7 13.5 11.8C13.5 14.1 18.4 13.4 18.4 15.9C18.4 17.2 17.4 18 15.8 18C14.6 18 13.7 17.5 13.1 16.8" fill="none" stroke="#ffffff" stroke-width="1.9" stroke-linecap="round"/></svg>`;
      break;
    case "js":
      svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="4.5" fill="${hex}"/><path d="M10.6 10V15.6C10.6 17 9.7 17.8 8.4 17.8C7.4 17.8 6.7 17.3 6.3 16.5" fill="none" stroke="#18181b" stroke-width="1.9" stroke-linecap="round"/><path d="M18.2 10.8C17.6 10.2 16.7 9.9 15.8 9.9C14.4 9.9 13.5 10.7 13.5 11.8C13.5 14.1 18.4 13.4 18.4 15.9C18.4 17.2 17.4 18 15.8 18C14.6 18 13.7 17.5 13.1 16.8" fill="none" stroke="#18181b" stroke-width="1.9" stroke-linecap="round"/></svg>`;
      break;
    case "python":
      svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2.5C8.5 2.5 7 4 7 6.2V8.8H12V10H5.5C3.5 10 2.5 11.6 2.5 14.2C2.5 16.8 3.6 18 5.6 18H7.5V15.3C7.5 13.3 9 11.8 11 11.8H15.2C16.6 11.8 17.5 10.8 17.5 9.4V6.2C17.5 4 15.8 2.5 12 2.5Z" fill="#3776ab"/><path d="M12 21.5C15.5 21.5 17 20 17 17.8V15.2H12V14H18.5C20.5 14 21.5 12.4 21.5 9.8C21.5 7.2 20.4 6 18.4 6H16.5V8.7C16.5 10.7 15 12.2 13 12.2H8.8C7.4 12.2 6.5 13.2 6.5 14.6V17.8C6.5 20 8.2 21.5 12 21.5Z" fill="#ffd343"/><circle cx="9.5" cy="5.8" r="1.1" fill="#ffffff"/><circle cx="14.5" cy="18.2" r="1.1" fill="#ffffff"/></svg>`;
      break;
    case "rust":
      svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="5" fill="${hex}"/><path d="M7.5 16.8V7.8H11.2C12.7 7.8 13.7 8.6 13.7 10C13.7 11.2 12.8 12 11.4 12.1H7.5M11.6 12.1L14.2 16.8" fill="none" stroke="#ffffff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M18.6 9.3C18.2 8.8 17.6 8.5 16.9 8.5C15.8 8.5 15.1 9.1 15.1 9.9C15.1 11.6 18.8 11.2 18.8 13.3C18.8 14.3 18 15 16.8 15C16 15 15.3 14.7 14.9 14.2" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round"/></svg>`;
      break;
    case "go":
      svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="3.5" width="20" height="17" rx="5" fill="${hex}"/><path d="M10.8 9.2C10.1 8.4 9.2 8 8 8C5.9 8 4.4 9.6 4.4 12C4.4 14.4 5.9 16 8 16C9.8 16 11.1 14.8 11.1 12.8H8.3" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="16.4" cy="12" rx="3.1" ry="3.8" fill="none" stroke="#ffffff" stroke-width="1.8"/></svg>`;
      break;
  }
  return svgToCssUrl(svg);
}

const SAFE_SVG_TAGS = new Set([
  "svg",
  "g",
  "path",
  "circle",
  "rect",
  "line",
  "polyline",
  "polygon",
  "ellipse",
  "defs",
  "mask",
  "clippath",
  "use",
]);

const SAFE_SVG_ATTRS = new Set([
  "viewbox",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-miterlimit",
  "stroke-opacity",
  "fill-opacity",
  "fill-rule",
  "clip-rule",
  "opacity",
  "d",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "width",
  "height",
  "points",
  "transform",
  "id",
  "mask",
  "clip-path",
  "maskunits",
  "href",
  "xlink:href",
]);

function escapeAttrValue(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/"/gu, "&quot;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;");
}

function normalizeSvgPaintAttr(name: string, value: string): string {
  const lower = value.trim().toLowerCase();
  if ((name === "fill" || name === "stroke") && lower === "currentcolor") {
    return "black";
  }
  return value;
}

function serializeSafeSvgNode(
  node: Element,
  isRoot: boolean,
  hasExplicitPaint: { value: boolean },
): string {
  const tag = node.tagName.toLowerCase();
  if (!SAFE_SVG_TAGS.has(tag)) return "";
  const canonicalTag = tag === "clippath" ? "clipPath" : tag;

  const attrs: string[] = [];
  if (isRoot) {
    attrs.push('xmlns="http://www.w3.org/2000/svg"');
    const viewBox = node.getAttribute("viewBox")?.trim() || "0 0 24 24";
    attrs.push(`viewBox="${escapeAttrValue(viewBox)}"`);
  }

  for (const attr of Array.from(node.attributes)) {
    const lowerName = attr.name.toLowerCase();
    if (!SAFE_SVG_ATTRS.has(lowerName)) continue;
    if (isRoot && (lowerName === "width" || lowerName === "height" || lowerName === "viewbox")) {
      continue;
    }
    if (
      (lowerName === "href" || lowerName === "xlink:href") &&
      !attr.value.trim().startsWith("#")
    ) {
      continue;
    }
    const normalizedVal = normalizeSvgPaintAttr(lowerName, attr.value);
    if (
      (lowerName === "fill" || lowerName === "stroke") &&
      normalizedVal.trim().toLowerCase() !== "none"
    ) {
      hasExplicitPaint.value = true;
    }
    const outName = lowerName === "viewbox" ? "viewBox" : lowerName === "maskunits" ? "maskUnits" : attr.name;
    attrs.push(`${outName}="${escapeAttrValue(normalizedVal)}"`);
  }

  let childrenMarkup = "";
  for (const child of Array.from(node.children)) {
    childrenMarkup += serializeSafeSvgNode(child, false, hasExplicitPaint);
  }

  if (isRoot && !hasExplicitPaint.value) {
    attrs.push('fill="black"');
  }

  const openTag = attrs.length > 0 ? `<${canonicalTag} ${attrs.join(" ")}>` : `<${canonicalTag}>`;
  return `${openTag}${childrenMarkup}</${canonicalTag}>`;
}

/**
 * Validate and format a plugin icon URL or asset path into a CSS `url(...)` value.
 */
export function toSafeCssMaskUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/u.test(trimmed)) return null;
  const isSafeOriginPath = trimmed.startsWith("/") && !trimmed.startsWith("//");
  const isSafeHttp = /^https?:\/\//iu.test(trimmed);
  const isSafeDataImage = /^data:image\/(?:svg\+xml|png|webp|jpeg)[;,]/iu.test(trimmed);
  if (!isSafeOriginPath && !isSafeHttp && !isSafeDataImage) return null;
  const escaped = trimmed.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"');
  return `url("${escaped}")`;
}

/**
 * Serialize a live `<svg>` icon node into a normalized monochrome CSS `mask-image` URL.
 */
export function serializeSvgElementToMaskUrl(svgEl: Element): string | null {
  if (svgEl.tagName.toLowerCase() !== "svg") return null;
  const hasExplicitPaint = { value: false };
  const markup = serializeSafeSvgNode(svgEl, true, hasExplicitPaint);
  if (!markup || !markup.includes("<svg")) return null;
  return svgToCssUrl(markup);
}
