import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const sourceRoot = process.argv[2] ?? process.env.BB_SOURCE;
if (sourceRoot === undefined) {
  console.error(
    "Usage: npm run audit:source -- /absolute/path/to/get-bb/bb",
  );
  process.exit(2);
}

const root = path.resolve(sourceRoot);
const checks = [
  {
    label: "app shell body hook",
    file: "apps/app/index.html",
    needles: ['<body class="bb-app-shell">'],
  },
  {
    label: "theme tokens & dark re-declarations",
    file: "apps/app/src/components/ui/theme.css",
    needles: [
      "--surface-selected:",
      "--surface-selected-border:",
      "--surface-recessed-solid:",
      "--surface-recessed-soft-solid:",
      "--surface-raised-solid:",
      "--border-hairline:",
      "--border-seam:",
      "--sidebar-ring:",
      "--timeline-accent:",
      "--success-foreground:",
      "--warning-text:",
      "--shadow-sm:",
      "--shadow-lift:",
    ],
  },
  {
    label: "markdown fenced code highlight tokens",
    file: "apps/app/src/components/ui/markdown-code-highlight.css",
    needles: [
      ".bb-code-highlight",
      "--sh-keyword:",
      "--sh-string:",
      "--sh-class:",
      "--sh-property:",
      "--sh-entity:",
      "--sh-jsxliterals:",
    ],
  },
  {
    label: "code theme TextMate settings contract",
    file: "plugins/monaco-editor/lib/monaco-theme.ts",
    needles: ["rule.settings.foreground", "rule.settings.background"],
  },
  {
    label: "portal scope",
    file: "packages/shared-ui/src/lib/portal-scope.ts",
    needles: ['"data-bb-portaled-overlay"', '"data-bb-plugin-root"'],
  },
  {
    label: "tooltip & hover-card primitives",
    file: "packages/shared-ui/src/components/ui/tooltip.tsx",
    needles: ["TooltipPrimitive.Content", "usePortalScopeProps()"],
  },
  {
    label: "hover-card primitive",
    file: "packages/shared-ui/src/components/ui/hover-card.tsx",
    needles: ["HoverCardPrimitive.Content", "usePortalScopeProps()"],
  },
  {
    label: "edge-to-edge sheet primitive",
    file: "packages/shared-ui/src/components/ui/sheet.tsx",
    needles: ["SheetPrimitive.Content", "inset-y-0", "inset-x-0"],
  },
  {
    label: "full-screen image lightbox exclusion",
    file: "apps/app/src/components/ui/image-lightbox.tsx",
    needles: ['role="dialog"', "fixed inset-0", "bg-black/70"],
  },
  {
    label: "mobile secondary panel shelf exclusion",
    file: "apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.tsx",
    needles: [
      'role="dialog"',
      'data-bb-portaled-overlay=""',
      'data-testid="secondary-panel-shelf"',
      "inset-y-0",
    ],
  },
  {
    label: "responsive overlay & drawer handle",
    file: "packages/shared-ui/src/components/ui/responsive-overlay.tsx",
    needles: [
      'data-persistent-drawer-content=""',
      'data-persistent-drawer-handle=""',
      'role="dialog"',
    ],
  },
  {
    label: "menubar & navigation menu primitives",
    file: "packages/shared-ui/src/components/ui/menubar.tsx",
    needles: ["MenubarPrimitive.Content", "MenubarPrimitive.SubContent"],
  },
  {
    label: "navigation menu viewport",
    file: "packages/shared-ui/src/components/ui/navigation-menu.tsx",
    needles: ["NavigationMenuPrimitive.Viewport", "origin-top-center"],
  },
  {
    label: "menu primitives & single-highlight hover",
    file: "packages/shared-ui/src/components/ui/dropdown-menu.tsx",
    needles: [
      "DropdownMenuPrimitive.Content",
      "MENU_ITEM_LAST_HOVERED_CLASS",
      'variant === "destructive"',
    ],
  },
  {
    label: "timeline selection menu",
    file: "apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx",
    needles: ["PopoverPrimitive.Content", 'role="group"'],
  },
  {
    label: "composer root, submit label & send menu",
    file: "plugins/composer/src/PromptBoxInternal.tsx",
    needles: [
      'data-promptbox=""',
      'data-promptbox-submit-action=""',
      'data-promptbox-submit-label=""',
      'data-promptbox-submit-group=""',
    ],
  },
  {
    label: "composer send menu",
    file: "plugins/composer/src/ComposerSendMenu.tsx",
    needles: ['data-promptbox-send-menu=""', 'aria-label="Send options"'],
  },
  {
    label: "new thread footer outside promptbox",
    file: "apps/app/src/components/promptbox/NewThreadPromptBox.tsx",
    needles: ['data-promptbox-shell=""', 'data-new-thread-footer=""'],
  },
  {
    label: "follow-up compact container collapse",
    file: "apps/app/src/app.css",
    needles: [
      "@container follow-up-composer style(--follow-up-composer-container-compact: true)",
      "[data-follow-up-composer]:not([data-follow-up-composer-footer-visible])",
      "[data-follow-up-composer-footer]",
    ],
  },
  {
    label: "queued message & inline edit cards",
    file: "apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx",
    needles: ["bg-surface-raised-solid shadow-lift", "rounded-xl"],
  },
  {
    label: "composer typeahead",
    file: "plugins/composer/src/ComposerPopupHost.tsx",
    needles: ['data-promptbox-typeahead-menu=""'],
  },
  {
    label: "tab pill",
    file: "apps/app/src/components/ui/tab-pill.tsx",
    needles: ['data-tab-pill=""', "data-tab-pill-close"],
  },
  {
    label: "command palette & async placeholders",
    file: "apps/app/src/components/commands/CommandPalette.tsx",
    needles: ['data-testid="command-palette"', "DialogContent"],
  },
  {
    label: "command palette bands",
    file: "apps/app/src/components/commands/PaletteInputBand.tsx",
    needles: ["data-palette-input-band", "rounded-t-[inherit]"],
  },
  {
    label: "command palette results",
    file: "apps/app/src/components/commands/PaletteShell.tsx",
    needles: ["data-palette-results-clip", "rounded-b-[inherit]"],
  },
  {
    label: "command palette lazy placeholder",
    file: "apps/app/src/components/commands/LazyCommandPaletteBody.tsx",
    needles: ["rounded-b-[inherit] bg-background"],
  },
  {
    label: "resource browse card",
    file: "packages/shared-ui/src/components/ui/resource/collection.tsx",
    needles: [
      "hover:border-foreground/30",
      "hover:shadow-sm",
      "absolute inset-0 cursor-pointer rounded-md",
    ],
  },
  {
    label: "app toast",
    file: "apps/app/src/components/ui/app-toast.tsx",
    needles: [
      'className: cn("bb-app-toast", className)',
      "rounded-md border border-border bg-popover",
      "shadow-sm",
    ],
  },
  {
    label: "conversation scroll",
    file: "apps/app/src/components/ui/bottom-anchored-scroll-body.tsx",
    needles: ['data-page-scroll-viewport=""', '"thread-scrollbar'],
  },
];

let commit = "unknown";
try {
  commit = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
} catch (error) {
  console.error(`Cannot read git revision from ${root}`);
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
}

const failures = [];
for (const check of checks) {
  const filePath = path.join(root, check.file);
  let text;
  try {
    text = await readFile(filePath, "utf8");
  } catch {
    failures.push(`${check.label}: missing ${check.file}`);
    continue;
  }

  for (const needle of check.needles) {
    if (!text.includes(needle)) {
      failures.push(`${check.label}: ${check.file} no longer contains ${needle}`);
    }
  }
}

console.log(`BB source: ${root}`);
console.log(`Commit: ${commit}`);
console.log(`Checks: ${checks.length}`);

if (failures.length > 0) {
  console.error("\nSelector contract failures:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log("Selector contract: ok");
