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

const [css, packageJsonText] = await Promise.all([
  readFile(cssPath, "utf8"),
  readFile(packagePath, "utf8"),
]);
const packageJson = JSON.parse(packageJsonText);

const lightSectionStart = css.indexOf("/* 2. Light mode");
const darkSectionStart = css.indexOf("/* 3. Dark mode");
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

test("theme stays within BB's stylesheet limit", async () => {
  const { size } = await stat(cssPath);
  assert.ok(size < 256 * 1024, `theme CSS is ${size} bytes`);
});

test("light and dark blocks cover BB's current semantic roles", () => {
  const required = [
    "--background",
    "--foreground",
    "--primary-foreground",
    "--destructive-foreground",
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
    "--sidebar-border",
    "--sidebar-ring",
    "--timeline-accent",
    "--version-upgrade",
  ];

  assertDeclarations(
    modeBlock(":root,\n.light", lightSectionStart),
    required,
    "light",
  );
  assertDeclarations(modeBlock(".dark", darkSectionStart), required, "dark");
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

test("source-owned hooks replace stale class-string selectors", () => {
  const requiredHooks = [
    "[data-bb-portaled-overlay]",
    "[data-radix-menu-content]",
    "[data-radix-context-menu-content]",
    "[data-radix-hover-card-content]",
    "[data-persistent-drawer-content]",
    "[data-testid=\"command-palette\"]",
    "[data-palette-input-band]",
    "[data-promptbox-typeahead-menu]",
    "[data-promptbox]",
    "[data-tab-pill]",
    "[data-page-scroll-viewport].thread-scrollbar",
    ".text-destructive",
    "[data-highlighted]",
    ".text-destructive:hover",
  ];

  for (const hook of requiredHooks) {
    assert.ok(css.includes(hook), `missing source hook: ${hook}`);
  }

  const forbidden = [
    "form.group\\/promptbox",
    ".group\\/tab-pill",
    "[data-radix-select-trigger]",
    "#thread-detail-secondary-panel aside",
    'button[class*="border-border bg-transparent',
    'button[class*="w-fit max-w-full min-w-0"]',
    '[data-radix-menu-content] [role=menuitem]:hover',
  ];

  for (const selector of forbidden) {
    assert.ok(!css.includes(selector), `stale selector remains: ${selector}`);
  }
});

test("desktop sizing does not erase coarse-pointer targets", () => {
  assert.match(
    css,
    /@media \(min-width: 48rem\), \(pointer: fine\)/,
    "desktop-only sizing gate is missing",
  );

  const footerRule =
    ".bb-app-shell [data-follow-up-composer-footer] {\n    min-height: 1.75rem !important;";
  const footerIndex = css.indexOf(footerRule);
  assert.notEqual(footerIndex, -1, "desktop footer sizing rule is missing");
  const mediaIndex = css.lastIndexOf(
    "@media (min-width: 48rem), (pointer: fine)",
    footerIndex,
  );
  assert.notEqual(mediaIndex, -1, "footer sizing must be inside a desktop gate");
  assert.ok(
    !css.slice(mediaIndex, footerIndex).includes("\n}\n"),
    "footer sizing escaped its desktop media query",
  );

  const promptActionRule =
    "button:is(\n      [class~=\"size-auto\"][class~=\"h-8\"],\n      [class~=\"size-8\"][class~=\"p-0\"]\n    ):not([data-promptbox-submit-action]) {\n    width: 1.75rem !important;";
  const promptActionIndex = css.indexOf(promptActionRule);
  assert.notEqual(
    promptActionIndex,
    -1,
    "desktop composer action sizing rule is missing",
  );
  const promptActionMediaIndex = css.lastIndexOf(
    "@media (min-width: 48rem), (pointer: fine)",
    promptActionIndex,
  );
  assert.notEqual(
    promptActionMediaIndex,
    -1,
    "composer action sizing must be inside a desktop gate",
  );
  assert.ok(
    !css
      .slice(promptActionMediaIndex, promptActionIndex)
      .includes("\n}\n"),
    "composer action sizing escaped its desktop media query",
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

test("menu selection backgrounds use the 10px control radius", () => {
  assert.match(
    css,
    /\[role=menuitemradio\]\s*\)\s*\{\s*border-radius:\s*var\(--chatgpt-radius-md\)\s*!important;/,
  );
  assert.match(
    css,
    /\[cmdk-root\] \[cmdk-item\],\s*\[cmdk-root\] \[cmdk-group-heading\]\s*\{\s*border-radius:\s*var\(--chatgpt-radius-md\)\s*!important;/,
  );
});

test("full pills are exempt from superellipse corner shaping", () => {
  assert.match(
    css,
    /\.bb-app-shell \[class\*="rounded"\]:not\(\[class~="rounded-full"\]\)/,
  );
  assert.match(
    css,
    /\[data-bb-portaled-overlay\] \[class\*="rounded"\]:not\(\[class~="rounded-full"\]\)/,
  );
});

test("resource browse cards use one card-radius interaction outline", () => {
  assert.match(
    css,
    /> button\[class~="absolute"\]\[class~="inset-0"\]\s*\{\s*border-radius:\s*inherit\s*!important;/,
  );
  assert.match(
    css,
    /:has\(\s*> button\[class~="absolute"\]\[class~="inset-0"\]\s*\):hover\s*\{\s*border-color:\s*var\(--border\)\s*!important;\s*box-shadow:\s*none\s*!important;/,
  );
  assert.match(
    css,
    /:has\(\s*> button\[class~="absolute"\]\[class~="inset-0"\]:focus-visible\s*\)\s*\{\s*border-color:\s*var\(--ring\)\s*!important;/,
  );
});

test("app toasts use the shared elevated surface", () => {
  assert.match(
    css,
    /\[data-sonner-toast\]\.bb-app-toast > div\s*\{\s*border:\s*0\s*!important;\s*border-radius:\s*var\(--chatgpt-radius-2xl\)\s*!important;\s*background-color:\s*var\(--chatgpt-elevated\)\s*!important;/,
  );
  assert.match(
    css,
    /\[data-sonner-toast\]\.bb-app-toast\[data-expanded="false"\]\[data-front="false"\]\s*\{\s*border-radius:\s*var\(--chatgpt-radius-2xl\)\s*!important;/,
  );
});

test("toast dismiss and tab-pill close glyphs stay centred", () => {
  assert.match(
    css,
    /\[data-sonner-toast\]\.bb-app-toast \[aria-label="Dismiss notification"\]\s*\{\s*display:\s*inline-flex\s*!important;\s*align-items:\s*center\s*!important;\s*justify-content:\s*center\s*!important;\s*gap:\s*0\s*!important;\s*padding:\s*0\s*!important;/,
  );
  assert.match(
    css,
    /\[data-sonner-toast\]\.bb-app-toast\s*\[aria-label="Dismiss notification"\]\s*\[data-icon-root\]\s*\{[\s\S]*?margin:\s*0\s*!important;[\s\S]*?width:\s*0\.875rem\s*!important;[\s\S]*?flex:\s*0 0 auto\s*!important;/,
  );
  assert.match(
    css,
    /\.bb-app-shell \[data-tab-pill-close\]\s*\{[\s\S]*?display:\s*inline-flex\s*!important;[\s\S]*?justify-content:\s*center\s*!important;[\s\S]*?gap:\s*0\s*!important;/,
  );
  assert.match(
    css,
    /\.bb-app-shell \[data-tab-pill-close\] \[data-icon-root\]\s*\{[\s\S]*?margin:\s*0\s*!important;[\s\S]*?width:\s*0\.875rem\s*!important;[\s\S]*?flex:\s*0 0 auto\s*!important;/,
  );
});

test("tooltip styling is scoped to host or source portal hooks", () => {
  assert.doesNotMatch(css, /(?:^|\n)\[role=tooltip\]\s*\{/);
  assert.doesNotMatch(css, /\.bb-app-shell\s+\[role=tooltip\]/);
  assert.match(css, /\[data-radix-popper-content-wrapper\]\s+\[role=tooltip\]/);
  assert.match(css, /\[data-bb-portaled-overlay\]\[role=tooltip\]/);
  assert.match(css, /\[data-radix-tooltip-content\]/);
});

test("switch and checked checkbox styling covers both app shell and portaled overlays without hitting non-Radix toggles", () => {
  assert.match(
    css,
    /\.bb-app-shell \[role=switch\]:is\(\[data-state=checked\], \[data-state=unchecked\]\),\s*\[data-bb-portaled-overlay\]\s+\[role=switch\]:is\(\[data-state=checked\], \[data-state=unchecked\]\)/,
  );
  assert.match(
    css,
    /\.bb-app-shell\s+\[role=switch\]:is\(\[data-state=checked\], \[data-state=unchecked\]\)\s+> span:only-child/,
  );
  assert.match(
    css,
    /\.bb-app-shell \[role=switch\]\[data-state=checked\] > span:only-child,\s*\[data-bb-portaled-overlay\] \[role=switch\]\[data-state=checked\] > span:only-child/,
  );
  assert.doesNotMatch(
    css,
    /\[role=switch\]\s*(?:,\s*(?:\[data-bb-portaled-overlay\]|\[class)|\{|\s*> span(?!:only-child))/,
    "unscoped [role=switch] rules break aria-checked-only plugin and genui toggles",
  );
  assert.match(
    css,
    /\.bb-app-shell \[role="checkbox"\]\[data-state="checked"\],\s*\[data-bb-portaled-overlay\] \[role="checkbox"\]\[data-state="checked"\]/,
  );
});

test("circular pill overrides reset superellipse corner shaping", () => {
  for (const selector of [
    ".bb-app-shell [data-promptbox] [data-promptbox-submit-action] {",
    ".bb-app-shell [data-promptbox] [data-promptbox-send-menu] {",
    ".bb-app-shell [role=switch]:is([data-state=checked], [data-state=unchecked]),",
    "> span:only-child {",
    'button[aria-label="Cancel enhancement"] {',
    'button[aria-label^="Skills: "] {',
  ]) {
    const start = css.indexOf(selector);
    assert.notEqual(start, -1, `missing pill selector: ${selector}`);
    const blockEnd = css.indexOf("}", start);
    const block = css.slice(start, blockEnd);
    assert.match(block, /border-radius:\s*9999px\s*!important;/);
    assert.match(block, /corner-shape:\s*round\s*!important;/);
  }
});

test("superellipse host fallback keeps zero specificity so circular pill overrides win", () => {
  assert.match(
    css,
    /@supports \(corner-shape: superellipse\(1\.5\)\)[\s\S]*?:where\(\s*\.bb-app-shell \[class\*="rounded"\]/,
  );
});

test("desktop send-menu wrapper keeps ChatGPT pill surface in active and disabled states", () => {
  assert.match(
    css,
    /\.bb-app-shell\s+\[data-promptbox\]\s+\[data-promptbox-send-menu\]:has\(\[data-promptbox-submit-action\]:disabled\)\s*\{[\s\S]*?background-color:\s*var\(--chatgpt-track-off\)\s*!important;[\s\S]*?color:\s*var\(--muted-foreground\)\s*!important;[\s\S]*?opacity:\s*1\s*!important;/,
  );
  assert.match(
    css,
    /\.bb-app-shell \[data-promptbox\] \[data-promptbox-send-menu\],\s*\.bb-app-shell \[data-promptbox\] \[data-promptbox-send-menu\] \[aria-label="Send options"\]\s*\{[\s\S]*?height:\s*1\.75rem\s*!important;/,
  );
});

test("third-party composer buttons match ChatGPT toolbar height and borderless pill treatment", () => {
  assert.match(
    css,
    /button\[aria-label="Enhance prompt"\]/,
  );
  assert.match(
    css,
    /button\[aria-label\^="Skills: "\]/,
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
