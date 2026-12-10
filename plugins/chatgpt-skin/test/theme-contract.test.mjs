import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const cssPath = path.join(pluginRoot, "themes/chatgpt.css");
const packagePath = path.join(pluginRoot, "package.json");
const lightCodeThemePath = path.join(
  pluginRoot,
  "themes/chatgpt-code-light.json",
);
const darkCodeThemePath = path.join(pluginRoot, "themes/chatgpt-code-dark.json");

const [css, packageJsonText, lightCodeThemeText, darkCodeThemeText] =
  await Promise.all([
    readFile(cssPath, "utf8"),
    readFile(packagePath, "utf8"),
    readFile(lightCodeThemePath, "utf8"),
    readFile(darkCodeThemePath, "utf8"),
  ]);
const packageJson = JSON.parse(packageJsonText);
const lightCodeTheme = JSON.parse(lightCodeThemeText);
const darkCodeTheme = JSON.parse(darkCodeThemeText);

const sharedSectionStart = css.indexOf("/* 1. Mode-independent");
const lightSectionStart = css.indexOf("/* 2. Light mode");
const darkSectionStart = css.indexOf("/* 3. Dark mode");
assert.notEqual(sharedSectionStart, -1, "missing mode-independent section");
assert.notEqual(lightSectionStart, -1, "missing light mode section");
assert.notEqual(darkSectionStart, -1, "missing dark mode section");

function modeBlock(selector, from = 0) {
  const start = css.indexOf(selector, from);
  assert.notEqual(start, -1, `missing theme block: ${selector}`);
  const bodyStart = css.indexOf("{", start);
  const bodyEnd = css.indexOf("\n}", bodyStart);
  assert.notEqual(bodyStart, -1, `missing opening brace: ${selector}`);
  assert.notEqual(bodyEnd, -1, `missing closing brace: ${selector}`);
  return css.slice(bodyStart + 1, bodyEnd);
}

function assertDeclarations(block, names, mode) {
  for (const name of names) {
    assert.match(
      block,
      new RegExp(`(?:^|\\n)\\s*${name}\\s*:`),
      `${mode} must declare ${name}`,
    );
  }
}

test("manifest points at existing theme assets", async () => {
  const themes = packageJson.bb?.themes ?? [];
  assert.equal(themes.length, 1);

  const [theme] = themes;
  assert.equal(theme.id, "chatgpt");
  assert.equal(theme.css, "./themes/chatgpt.css");

  for (const relativePath of [
    theme.css,
    theme.codeTheme?.dark,
    theme.codeTheme?.light,
  ]) {
    assert.equal(typeof relativePath, "string");
    await stat(path.resolve(pluginRoot, relativePath));
  }
});

test("code theme files conform to VS Code / TextMate & Monaco contract", () => {
  const hexColor = /^#([0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

  for (const [label, expectedType, doc] of [
    ["light", "light", lightCodeTheme],
    ["dark", "dark", darkCodeTheme],
  ]) {
    assert.equal(typeof doc.name, "string");
    assert.ok(doc.name.length > 0, `${label} code theme needs a non-empty name`);
    assert.equal(doc.type, expectedType, `${label} code theme type mismatch`);
    assert.ok(
      doc.colors && typeof doc.colors === "object",
      `${label} code theme must define colors`,
    );
    assert.match(
      doc.colors["editor.background"] ?? "",
      hexColor,
      `${label} editor.background must be hex`,
    );
    assert.match(
      doc.colors["editor.foreground"] ?? "",
      hexColor,
      `${label} editor.foreground must be hex`,
    );
    for (const [key, value] of Object.entries(doc.colors)) {
      assert.match(
        String(value),
        hexColor,
        `${label} colors[${key}] must be a valid hex color`,
      );
    }

    assert.ok(
      Array.isArray(doc.tokenColors) && doc.tokenColors.length >= 8,
      `${label} tokenColors must have rules`,
    );
    for (const [index, rule] of doc.tokenColors.entries()) {
      assert.equal(
        Object.hasOwn(rule, "fg"),
        false,
        `${label} tokenColors[${index}] must use settings.foreground, not bare fg`,
      );
      assert.ok(
        rule.settings && typeof rule.settings === "object",
        `${label} tokenColors[${index}] must define settings object`,
      );
      if (rule.settings.foreground !== undefined) {
        assert.match(
          rule.settings.foreground,
          hexColor,
          `${label} tokenColors[${index}].settings.foreground must be hex`,
        );
      }
    }
  }
});

test("theme stays within BB's stylesheet limit", async () => {
  const { size } = await stat(cssPath);
  assert.ok(size < 256 * 1024, `theme CSS is ${size} bytes`);
});

test("mode-independent typography and radius apply to dark scopes too", () => {
  const shared = modeBlock(":root,\n.light,\n.dark", sharedSectionStart);
  assertDeclarations(
    shared,
    ["--font-sans", "--font-mono", "--font-terminal", "--radius"],
    "shared",
  );
  assert.doesNotMatch(
    shared,
    /(?:^|\n)\s*--ring\s*:/,
    "--ring must live in symmetric light/dark blocks for per-mode contrast derivation",
  );
});

test("light and dark blocks cover BB semantic, shadow, and accent roles", () => {
  const required = [
    "--canvas",
    "--ink",
    "--primary",
    "--primary-foreground",
    "--popover",
    "--destructive",
    "--destructive-foreground",
    "--destructive-text",
    "--secondary",
    "--accent",
    "--muted",
    "--surface-recessed-solid",
    "--surface-recessed-soft-solid",
    "--surface-raised-solid",
    "--surface-selected",
    "--surface-selected-border",
    "--border-hairline",
    "--border-seam",
    "--sidebar",
    "--sidebar-border",
    "--sidebar-ring",
    "--ring",
    "--timeline-accent",
    "--version-upgrade",
    "--shadow-2xs",
    "--shadow-xs",
    "--shadow-sm",
    "--shadow",
    "--shadow-md",
    "--shadow-lift",
    "--shadow-lg",
    "--shadow-xl",
    "--shadow-2xl",
  ];

  const light = modeBlock(":root,\n.light", lightSectionStart);
  const dark = modeBlock(".dark", darkSectionStart);
  assertDeclarations(light, [...required, "--success-foreground", "--warning-text"], "light");
  assertDeclarations(dark, [...required, "--success-foreground", "--warning-text"], "dark");

  // Keep light and dark token sets strictly symmetric so `:root, .light` never
  // shadows BB's base `.dark` tokens and nested `.light`/`.dark` previews never bleed.
  const extractNames = (block) =>
    new Set([...block.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const lightNames = extractNames(light);
  const darkNames = extractNames(dark);
  const onlyInLight = [...lightNames].filter((name) => !darkNames.has(name));
  const onlyInDark = [...darkNames].filter((name) => !lightNames.has(name));
  assert.deepEqual(onlyInLight, [], `tokens only in light block: ${onlyInLight.join(", ")}`);
  assert.deepEqual(onlyInDark, [], `tokens only in dark block: ${onlyInDark.join(", ")}`);
});

test("markdown fenced code blocks (.bb-code-highlight) define light and dark ChatGPT syntax colors with shell specificity", () => {
  const required = [
    "--sh-comment",
    "--sh-keyword",
    "--sh-string",
    "--sh-class",
    "--sh-property",
    "--sh-entity",
    "--sh-jsxliterals",
  ];
  assertDeclarations(
    modeBlock(".bb-app-shell .bb-code-highlight,\n.bb-app-shell .light .bb-code-highlight"),
    required,
    "light code",
  );
  assertDeclarations(
    modeBlock(".dark .bb-app-shell .bb-code-highlight,\n.bb-app-shell .dark .bb-code-highlight"),
    required,
    "dark code",
  );
});

test("ANSI foreground pairs stay complete in both modes", () => {
  for (const [mode, block] of [
    ["light", modeBlock(":root,\n.light", lightSectionStart)],
    ["dark", modeBlock(".dark", darkSectionStart)],
  ]) {
    for (let index = 0; index < 16; index += 1) {
      assert.match(block, new RegExp(`--ansi-${index}\\s*:`), `${mode} ansi-${index}`);
      assert.match(
        block,
        new RegExp(`--ansi-bg-fg-${index}\\s*:`),
        `${mode} ansi-bg-fg-${index}`,
      );
    }
  }
});

test("uses only real Radix & BB DOM hooks without phantom or obsolete selectors", () => {
  const requiredHooks = [
    "[data-bb-portaled-overlay]",
    "[data-radix-popper-content-wrapper]",
    "[data-radix-menu-content]",
    "[data-radix-menubar-content]",
    "[data-persistent-drawer-content]",
    "[data-persistent-drawer-handle]",
    '[data-testid="command-palette"]',
    "[data-palette-input-band]",
    "[data-palette-results-clip]",
    "[data-promptbox-typeahead-menu]",
    "[data-promptbox]",
    "[data-promptbox-shell]",
    "[data-promptbox-submit-label]",
    "[data-tab-pill]",
    "[data-page-scroll-viewport].thread-scrollbar",
    ".text-destructive",
  ];

  for (const hook of requiredHooks) {
    assert.ok(css.includes(hook), `missing source hook: ${hook}`);
  }

  const forbidden = [
    // Phantom Radix attributes that never exist in @radix-ui or BB DOM
    "data-radix-dropdown-menu-content",
    "data-radix-context-menu-content",
    "data-radix-select-content",
    "data-radix-popover-content",
    "data-radix-hover-card-content",
    "data-radix-dialog-content",
    "data-radix-alert-dialog-content",
    "data-radix-tooltip-content",
    // Obsolete / dead BB & deprecated Nest selectors
    "form.group\\/promptbox",
    ".group\\/tab-pill",
    "[data-radix-select-trigger]",
    "#thread-detail-secondary-panel aside",
    'button[class*="border-border bg-transparent',
    'button[class*="w-fit max-w-full min-w-0"]',
    "[data-bb-portaled-overlay].w-72.rounded-lg",
    '[data-testid="app-window-title-bar"] > div',
    '[class~="@container/page"].flex.min-h-full.flex-col',
    '[data-promptbox] button[data-promptbox-project-control]',
    '[cmdk-root] [class~="rounded-t-[inherit]"]',
    // Global menu :hover rule that breaks BB's MenuHoverProvider single-highlight
    '[data-radix-menu-content] [role=menuitem]:hover',
    ':hover:not([data-disabled]):not([aria-disabled=true])',
  ];

  for (const selector of forbidden) {
    assert.ok(!css.includes(selector), `stale/phantom selector remains: ${selector}`);
  }
});

test("floating dialog rules exclude ImageLightbox, CompactSecondaryPanelShelf, and edge Sheets", () => {
  assert.match(
    css,
    /\[data-bb-portaled-overlay\]\[role="dialog"\]:where\([\s\S]*?:not\(\s*\[data-persistent-drawer-content\]\s*\)[\s\S]*?:not\(\s*\[data-vaul-drawer-direction\]\s*\)[\s\S]*?:not\(\s*\[data-testid="secondary-panel-shelf"\]\s*\)[\s\S]*?:not\(\s*\[class~="inset-0"\]\s*\)[\s\S]*?:not\(\s*\[class~="inset-y-0"\]\s*\)[\s\S]*?:not\(\s*\[class~="inset-x-0"\]\s*\)/,
  );
  // Edge Sheet rule must exclude mobile bottom drawers (which also carry role="dialog" + inset-x-0).
  assert.match(
    css,
    /\[data-bb-portaled-overlay\]\[role="dialog"\]:is\(\s*\[class~="inset-y-0"\],\s*\[class~="inset-x-0"\]\s*\):not\(\[data-testid="secondary-panel-shelf"\]\):not\(\s*\[data-persistent-drawer-content\]\s*\):not\(\[data-vaul-drawer-direction\]\)/,
  );
  // Menus, cmdk, and composer popups nested inside a bottom drawer must not paint a nested floating card/curve.
  assert.match(
    css,
    /\.bb-app-shell\s+:is\(\[data-persistent-drawer-content\],\s*\[data-vaul-drawer-direction\]\)\s+:is\(\[data-radix-menu-content\],\s*\[data-radix-menubar-content\],\s*\[cmdk-root\]\)\s*\{[\s\S]*?border-radius:\s*0\s*!important;[\s\S]*?background-color:\s*transparent\s*!important;[\s\S]*?box-shadow:\s*none\s*!important;/,
  );
  assert.match(
    css,
    /\.bb-app-shell\s+:is\(\[data-persistent-drawer-content\],\s*\[data-vaul-drawer-direction\]\)\s+\[data-promptbox-typeahead-menu\]\s*>\s*\*\s*\{[\s\S]*?border:\s*0\s*!important;[\s\S]*?border-radius:\s*0\s*!important;[\s\S]*?background-color:\s*transparent\s*!important;[\s\S]*?box-shadow:\s*none\s*!important;/,
  );
  assert.match(
    css,
    /\[data-bb-portaled-overlay\]\[data-persistent-drawer-content\]\[class~="p-0"\]\s*\{[\s\S]*?padding-bottom:\s*var\(\s*--bb-safe-area-bottom,\s*env\(safe-area-inset-bottom\)\s*\)\s*!important;/,
  );
});

test("tooltip styling matches both Radix VisuallyHidden child and direct role=tooltip shapes", () => {
  assert.doesNotMatch(css, /(?:^|\n)\[role="?tooltip"?\]\s*\{/);
  assert.doesNotMatch(css, /\.bb-app-shell\s+\[role="?tooltip"?\]/);
  assert.match(
    css,
    /\.bb-app-shell\s+\[data-radix-popper-content-wrapper\]\s+>\s+:is\(\[role="tooltip"\],\s*:has\(>\s*\[role="tooltip"\]\)\)/,
  );
  assert.match(css, /\[data-bb-portaled-overlay\]\[role="tooltip"\]/);
});

test("desktop sizing preserves touch targets, labeled submit pills, and compact follow-up collapse", () => {
  const desktopGate = "@media (min-width: 48rem), (pointer: fine)";
  assert.ok(css.includes(desktopGate), "desktop-only sizing gate is missing");

  // Only icon-only submit buttons are forced to 28x28 width/padding.
  assert.match(
    css,
    /\[data-promptbox-submit-action\]:not\(:has\(\[data-promptbox-submit-label\]\)\)\s*\{\s*width:\s*1\.75rem\s*!important;\s*min-width:\s*1\.75rem\s*!important;\s*padding:\s*0\s*!important;/,
  );

  // Follow-up footer respects BB's compact-container collapse.
  assert.match(
    css,
    /@container follow-up-composer style\(--follow-up-composer-container-compact: true\)\s*\{\s*\.bb-app-shell\s+\[data-follow-up-composer\]:not\(\[data-follow-up-composer-footer-visible\]\)\s+\[data-follow-up-composer-footer\]\s*\{\s*min-height:\s*0\s*!important;\s*max-height:\s*0\s*!important;/,
  );
});

test("split toolbar buttons keep a flat shared seam", () => {
  assert.ok(
    css.includes(
      'button[class~="h-7"][class~="rounded-md"][class~="bg-transparent"].rounded-r-none',
    ),
    "left SplitButton half is missing its joined outer-radius rule",
  );
  assert.ok(
    css.includes(
      'button[class~="h-7"][class~="rounded-md"][class~="bg-transparent"].rounded-l-none',
    ),
    "right SplitButton half is missing its joined outer-radius rule",
  );
  assert.match(
    css,
    /\.rounded-r-none\s*\{\s*border-radius:\s*var\(--chatgpt-radius-lg\)\s+0\s+0\s+var\(--chatgpt-radius-lg\)\s*!important;/,
  );
  assert.match(
    css,
    /\.rounded-l-none\s*\{\s*border-radius:\s*0\s+var\(--chatgpt-radius-lg\)\s+var\(--chatgpt-radius-lg\)\s+0\s*!important;/,
  );
});

test("prompt-stack rule covers both PromptStackCard and rounded-xl queued/edit cards and syncs inner --surface-raised-solid", () => {
  assert.match(
    css,
    /\.rounded-lg\.border\.border-border\.bg-surface-raised-solid,\s*\.rounded-xl\.bg-surface-raised-solid\.shadow-lift/,
  );
  const stackBlock = css.match(
    /\[data-promptbox-shell\]\s+:is\(\s*\.rounded-lg\.border\.border-border\.bg-surface-raised-solid,[\s\S]*?\)\s*\{([^}]*)\}/,
  );
  assert.ok(stackBlock, "prompt-stack rule block not found");
  assert.match(
    stackBlock[1],
    /--surface-raised-solid:\s*color-mix\(\s*in oklab,\s*var\(--popover\)\s+90%,\s*var\(--canvas\)\s*\);/,
    "prompt-stack / queued card must re-declare --surface-raised-solid so action docks and OverflowFade match the frosted card surface",
  );
});

test("promptbox, prompt-stack cards, and focused inputs draw a single crisp border without double-ring seams", () => {
  assert.doesNotMatch(css, /inset\s+0\s+0\s+1px\s+0\s+#fff3/);
  assert.match(
    css,
    /\.bb-app-shell\s+\[data-promptbox\]\s*\{[\s\S]*?border:\s*1px\s+solid\s+var\(--chatgpt-elevated-ring\)\s*!important;[\s\S]*?background-clip:\s*padding-box;/,
  );

  const stackBlock = css.match(
    /\[data-promptbox-shell\]\s+:is\(\s*\.rounded-lg\.border\.border-border\.bg-surface-raised-solid,[\s\S]*?\)\s*\{([^}]*)\}/,
  );
  assert.ok(stackBlock, "prompt-stack rule block not found");
  assert.doesNotMatch(stackBlock[1], /0\s+0\s+0\s+0\.5px/);

  assert.match(
    css,
    /\.bb-app-shell\s+textarea:focus-visible\s*\{\s*border-color:\s*var\(--ring\)\s*!important;\s*box-shadow:\s*none\s*!important;\s*\}/,
  );
});

test("full pills are exempt from superellipse corner shaping at zero specificity", () => {
  assert.match(
    css,
    /@supports \(corner-shape: superellipse\(1\.5\)\)[\s\S]*?:where\(\s*\.bb-app-shell\s+\[class\*="rounded"\]:not\(\[class~="rounded-full"\]\)/,
  );
});

test("switch styling targets only Radix data-state switches with single thumb child", () => {
  assert.match(
    css,
    /\.bb-app-shell \[role="switch"\]:is\(\[data-state="checked"\], \[data-state="unchecked"\]\)/,
  );
  assert.match(
    css,
    /\.bb-app-shell\s+\[role="switch"\]:is\(\[data-state="checked"\], \[data-state="unchecked"\]\)\s+> span:only-child/,
  );
  assert.doesNotMatch(
    css,
    /\[role="?switch"?\]\s*(?:\{|\s*> span(?!:only-child))/,
    "unscoped [role=switch] rules break aria-checked-only plugin and genui toggles",
  );
});

test("circular pill overrides reset superellipse corner shaping", () => {
  for (const selector of [
    ".bb-app-shell [data-promptbox] [data-promptbox-submit-action] {",
    ".bb-app-shell [data-promptbox] [data-promptbox-send-menu] {",
    '.bb-app-shell [role="switch"]:is([data-state="checked"], [data-state="unchecked"]) {',
    "> span:only-child {",
    'button:is([aria-label="Enhance prompt"], [aria-label="Cancel enhancement"]) {',
    'button:is([aria-label="Skills"], [aria-label^="Skills: "]) {',
  ]) {
    const start = css.indexOf(selector);
    assert.notEqual(start, -1, `missing pill selector: ${selector}`);
    const blockEnd = css.indexOf("}", start);
    const block = css.slice(start, blockEnd);
    assert.match(block, /border-radius:\s*9999px\s*!important;/);
    assert.match(block, /corner-shape:\s*round\s*!important;/);
  }
});

test("app toasts and tab-pill close glyphs stay centered", () => {
  assert.match(
    css,
    /\[data-sonner-toast\]\.bb-app-toast > div\s*\{\s*border:\s*0\s*!important;\s*border-radius:\s*var\(--chatgpt-radius-2xl\)\s*!important;\s*background-color:\s*var\(--chatgpt-elevated\)\s*!important;/,
  );
  assert.match(
    css,
    /\[data-sonner-toast\]\.bb-app-toast \[aria-label="Dismiss notification"\]\s*\{\s*display:\s*inline-flex\s*!important;\s*align-items:\s*center\s*!important;\s*justify-content:\s*center\s*!important;\s*gap:\s*0\s*!important;\s*padding:\s*0\s*!important;/,
  );
  assert.match(
    css,
    /\.bb-app-shell \[data-tab-pill-close\] \[data-icon-root\]\s*\{[\s\S]*?margin:\s*0\s*!important;[\s\S]*?width:\s*0\.875rem\s*!important;[\s\S]*?flex:\s*0 0 auto\s*!important;/,
  );
});

test("surface washes stay translucent and light sidebar recedes below canvas", () => {
  for (const [mode, block] of [
    ["light", modeBlock(":root,\n.light", lightSectionStart)],
    ["dark", modeBlock(".dark", darkSectionStart)],
  ]) {
    const recessed = block.match(/--surface-recessed:\s*([^;]+);/)?.[1] ?? "";
    const raised = block.match(/--surface-raised:\s*([^;]+);/)?.[1] ?? "";
    assert.match(
      recessed,
      /transparent|rgba\(/,
      `${mode} --surface-recessed must stay translucent so linear-gradient overlays composite cleanly over bg-sidebar`,
    );
    assert.match(
      raised,
      /transparent|rgba\(/,
      `${mode} --surface-raised must stay translucent so FilePreviewHeaderFrame composites cleanly over bg-sidebar`,
    );
  }

  const light = modeBlock(":root,\n.light", lightSectionStart);
  const canvasHex = light.match(/--canvas:\s*(#[0-9a-f]{6});/i)?.[1];
  const sidebarHex = light.match(/--sidebar:\s*(#[0-9a-f]{6});/i)?.[1];
  assert.ok(canvasHex && sidebarHex, "light --canvas and --sidebar must be opaque hex");
  const lum = (hex) =>
    Number.parseInt(hex.slice(1, 3), 16) * 0.2126 +
    Number.parseInt(hex.slice(3, 5), 16) * 0.7152 +
    Number.parseInt(hex.slice(5, 7), 16) * 0.0722;
  assert.ok(
    lum(sidebarHex) <= lum(canvasHex),
    `light --sidebar (${sidebarHex}) must not be brighter than --canvas (${canvasHex})`,
  );
});

test("CSS braces are balanced", () => {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  for (const character of withoutComments) {
    if (character === "{") depth += 1;
    if (character === "}") depth -= 1;
    assert.ok(depth >= 0, "unexpected closing brace");
  }
  assert.equal(depth, 0, "unbalanced CSS braces");
});

test("generated token section markers exist and sticky overlay headers stay opaque", () => {
  assert.ok(
    css.includes("/* @generated:tokens:begin */") &&
      css.includes("/* @generated:tokens:end */"),
    "themes/chatgpt.css must contain @generated:tokens markers for single-source sync",
  );
  const stickyBlock = css.match(
    /\.sticky\.top-0\.bg-background\s*\{([^}]*)\}/,
  );
  assert.ok(stickyBlock, "sticky overlay header rule not found");
  assert.match(
    stickyBlock[1],
    /background-color:\s*var\(--chatgpt-elevated\)\s*!important;/,
    "sticky overlay headers (BranchPicker / ModelReasoningMenu / MentionMenu) must use --chatgpt-elevated instead of transparent",
  );
  assert.doesNotMatch(
    stickyBlock[1],
    /background-color:\s*transparent/,
  );
});

test("composer 3-class pill rule is scoped to promptbox and never overrides semantic text colors", () => {
  assert.doesNotMatch(
    css,
    /\.bb-app-shell\s+button\[class~="w-fit"\]\[class~="max-w-full"\]\[class~="min-w-0"\]/,
    "unscoped 3-class button rule spills onto ParentThreadPicker and non-composer OptionPickers",
  );
  const scopedMatches = [
    ...css.matchAll(
      /\.bb-app-shell\s+:is\(\[data-promptbox\],\s*\[data-promptbox-shell\],\s*\[data-new-thread-footer\]\)\s+button\[class~="w-fit"\]\[class~="max-w-full"\]\[class~="min-w-0"\][^{]*\{([^}]*)\}/g,
    ),
  ];
  assert.ok(
    scopedMatches.length >= 2,
    "both base and desktop scoped composer 3-class pill rules must exist",
  );
  for (const match of scopedMatches) {
    assert.doesNotMatch(
      match[1],
      /\bcolor\s*:\s*var\(--ink\)/,
      "composer pill rule must not wipe semantic text colors like text-warning-text",
    );
  }
});

test("compact icon buttons do not override Enhance prompt pills, color inputs, sm switches, or Harbor icon buttons", () => {
  const compactIdx = css.indexOf(
    'button[class~="h-7"][class~="w-7"]:not([role])',
  );
  const enhanceIdx = css.indexOf(
    'button:is([aria-label="Enhance prompt"], [aria-label="Cancel enhancement"])',
  );
  assert.notEqual(compactIdx, -1, "compact 28px icon button rule missing");
  assert.notEqual(enhanceIdx, -1, "Enhance prompt pill rule missing");
  assert.ok(
    compactIdx < enhanceIdx,
    "compact 28px icon button rule must appear before Enhance prompt pill rule",
  );
  const compactSelectorLine = css.slice(compactIdx, css.indexOf("{", compactIdx));
  assert.ok(
    compactSelectorLine.includes('[aria-label="Enhance prompt"]') &&
      compactSelectorLine.includes('[aria-label="Cancel enhancement"]'),
    "compact icon button selector must exclude Enhance prompt / Cancel enhancement",
  );

  assert.match(
    css,
    /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="range"\]\):not\(\s*\[type="file"\]\s*\):not\(\[type="color"\]\)/,
    "text input rule must exclude input[type=color]",
  );
  assert.match(
    css,
    /button\.border-input\.bg-transparent:not\(\[role="combobox"\]\):not\(\s*\[data-state="on"\]\s*\)/,
    "border-input toggle rule must preserve active data-state=on toggles",
  );
  assert.match(
    css,
    /\[role="switch"\]:is\(\[data-state="checked"\], \[data-state="unchecked"\]\)\[class~="h-4"\]\[class~="w-7"\]\s*\{[\s\S]*?width:\s*1\.75rem\s*!important;[\s\S]*?height:\s*1rem\s*!important;/,
    "Radix Switch sm variant (h-4 w-7) must preserve compact dimensions",
  );
  assert.match(
    css,
    /\[data-bb-icon-button\]:is\(\[class~="size-5"\], \[class~="size-6"\]\)\s*\{[\s\S]*?border-radius:\s*var\(--chatgpt-radius-sm\)\s*!important;/,
    "Harbor/compact [data-bb-icon-button] size-5/size-6 must use --chatgpt-radius-sm",
  );
});

test("composer mention pills and plugin composer popups have elevated contrast and crisp spacing", () => {
  assert.match(
    css,
    /\.bb-app-shell\s+\[data-promptbox-typeahead-menu\]\s*>\s*:has\(>\s*\[data-bb-plugin-root\]\)/,
  );
  assert.match(
    css,
    /\.bb-app-shell\s+\.prompt-mention-pill\s*\{[\s\S]*?--chatgpt-composer[\s\S]*?border-color:\s*color-mix\(/,
  );
  assert.match(
    css,
    /\.bb-app-shell\s+\.prompt-mention-pill\.prompt-mention-pill--selected\s*\{[\s\S]*?--primary/,
  );
});
