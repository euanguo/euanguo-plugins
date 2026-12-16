import { isCategoryColorDefault } from "./config.ts";
import { ICON_SUBTYPE_COLORS, MENTION_CATEGORY_IDS } from "./constants.ts";
import {
  MENTION_ICON_IDS,
  MULTI_COLOR_BADGE_IDS,
  createMultiColorBadgeUrl,
  getMentionIconMaskUrl,
  type MultiColorBadgeId,
} from "./icons.ts";
import type {
  InlineMentionsConfig,
  MentionCategoryId,
  MentionIconId,
  MentionStylePreset,
} from "./types.ts";

type SurfaceKind = "timeline" | "composer" | "title" | "compact" | "swatch";

function buildSurfaceSelectors(kind: SurfaceKind): string[] {
  switch (kind) {
    case "timeline":
      return [
        `body.bb-app-shell .prompt-mention-pill[data-im-surface="timeline"]`,
        `body.bb-app-shell [data-message-column] .prompt-mention-pill:not([data-im-surface="title"]):not([data-im-surface="compact"]):not([data-im-surface="composer"])`,
        `[data-im-preview-root] [data-im-preview-surface="timeline"] .prompt-mention-pill`,
      ];
    case "composer":
      return [
        `body.bb-app-shell .prompt-mention-pill[data-im-surface="composer"]`,
        `body.bb-app-shell [data-promptbox] .prompt-mention-pill`,
        `[data-im-preview-root] [data-im-preview-surface="composer"] .prompt-mention-pill`,
      ];
    case "title":
      return [
        `body.bb-app-shell .bb-thread-title .prompt-mention-pill`,
        `body.bb-app-shell [data-tab-pill] .prompt-mention-pill`,
        `body.bb-app-shell [data-harbor-workspace-header] .prompt-mention-pill`,
        `body.bb-app-shell .prompt-mention-pill[data-im-surface="title"]`,
        `[data-im-preview-root] [data-im-preview-surface="title"] .prompt-mention-pill`,
      ];
    case "compact":
      return [
        `body.bb-app-shell [data-promptbox-compact-content] .prompt-mention-pill`,
        `body.bb-app-shell [data-follow-up-composer] .prompt-mention-pill`,
        `body.bb-app-shell .prompt-mention-pill[data-im-surface="compact"]`,
      ];
    case "swatch":
      return [
        `[data-im-preview-root] [data-im-preview-surface="swatch"] .prompt-mention-pill`,
      ];
  }
}

const ALL_BB_PILL_SELECTORS = [
  `body.bb-app-shell .prompt-mention-pill`,
  `[data-im-preview-root] .prompt-mention-pill`,
] as const;

const PILL_SCOPE_PREFIX = `:is(body.bb-app-shell, [data-im-preview-root])`;
const MENU_SCOPE_PREFIX = `:is(body.bb-app-shell [class~="@container/mention-menu"], [data-im-preview-root] [data-im-preview-surface="menu"])`;

const DEFAULT_ICON_CATEGORIES: Partial<Record<MentionIconId, MentionCategoryId>> = {
  skill: "skill",
  thread: "thread",
  project: "project",
  folder: "folder",
  pdf: "pdf",
  text: "file",
  code: "code",
  yaml: "config",
  image: "image",
  archive: "archive",
  command: "command",
  plugin: "plugin",
  attachment: "attachment",
};

function buildInteractiveHoverSelectors(selectors: readonly string[]): string {
  return selectors
    .map(
      (sel) =>
        `${sel}:is(a, button, [role="link"], [role="button"], [data-im-interactive="true"]):hover`,
    )
    .join(",\n");
}

function buildSelectedSelectors(selectors: readonly string[]): string {
  return selectors
    .map((sel) => `${sel}.prompt-mention-pill--selected`)
    .join(",\n");
}

function buildIconBeforeSelectors(selectors: readonly string[]): string {
  return selectors
    .map((sel) => `${sel}:not([data-im-has-custom-icon="true"])::before`)
    .join(",\n");
}

function buildLegacyIconHideSelectors(selectors: readonly string[]): string {
  return selectors
    .map(
      (sel) =>
        `${sel}:not([data-im-has-custom-icon="true"]) > :is([data-icon-root], svg, img)`,
    )
    .join(",\n");
}

function buildLegacyIconTintSelectors(selectors: readonly string[]): string {
  return selectors
    .map((sel) => `${sel} > :is([data-icon-root], svg, img)`)
    .join(",\n");
}

function buildCustomIconTintSelectors(selectors: readonly string[]): string {
  return selectors
    .map(
      (sel) =>
        `${sel}[data-im-has-custom-icon="true"] > :is([data-icon-root], svg, img)`,
    )
    .join(",\n");
}

function buildCustomComponentIconBoxSelectors(
  selectors: readonly string[],
): string {
  return selectors
    .map(
      (sel) =>
        `${sel}[data-im-has-custom-icon="true"] > span[data-icon-root]:not([data-plugin-icon-asset])`,
    )
    .join(",\n");
}

function buildLegacyComponentIconBoxSelectors(
  selectors: readonly string[],
): string {
  return selectors
    .map(
      (sel) =>
        `${sel} > span[data-icon-root]:not([data-plugin-icon-asset])`,
    )
    .join(",\n");
}

function buildInnerSpanSelectors(selectors: readonly string[]): string {
  return selectors
    .map(
      (sel) =>
        `${sel} > span:not([data-icon-root]):not([data-plugin-icon-asset])`,
    )
    .join(",\n");
}

function emitPresetRules(
  preset: Exclude<MentionStylePreset, "native">,
  selectors: readonly string[],
): string[] {
  if (selectors.length === 0) return [];
  const joined = selectors.join(",\n");

  if (preset === "inline") {
    return [
      `${joined} {
  color: var(--im-color, inherit) !important;
  background: transparent !important;
  border: 0 solid transparent !important;
  box-shadow: none !important;
  border-radius: 0.375rem !important;
  padding: 0.04em 0.32em !important;
  margin: 0 !important;
  font-size: inherit !important;
  line-height: inherit !important;
  font-weight: 500 !important;
  vertical-align: baseline !important;
  text-decoration: none !important;
  box-decoration-break: clone !important;
  -webkit-box-decoration-break: clone !important;
  display: inline-flex !important;
  align-items: baseline !important;
  gap: 0.28em !important;
}`,
      `${buildInteractiveHoverSelectors(selectors)} {
  background: color-mix(in oklab, var(--im-color, var(--primary)) 12%, transparent) !important;
  text-decoration: none !important;
}`,
      `${buildSelectedSelectors(selectors)} {
  background: var(--surface-selected, color-mix(in oklab, var(--primary, currentColor) 16%, transparent)) !important;
}`,
    ];
  }

  if (preset === "soft-tint") {
    return [
      `${joined} {
  color: var(--im-color, inherit) !important;
  background: color-mix(in oklab, var(--im-color, var(--primary)) 11%, transparent) !important;
  border: 0 solid transparent !important;
  box-shadow: none !important;
  border-radius: 0.35em !important;
  padding: 0.02em 0.36em !important;
  margin: 0 !important;
  font-size: inherit !important;
  line-height: inherit !important;
  font-weight: 500 !important;
  vertical-align: baseline !important;
  text-decoration: none !important;
  box-decoration-break: clone !important;
  -webkit-box-decoration-break: clone !important;
  display: inline-flex !important;
  align-items: baseline !important;
  gap: 0.28em !important;
}`,
      `${buildInteractiveHoverSelectors(selectors)} {
  background: color-mix(in oklab, var(--im-color, var(--primary)) 18%, transparent) !important;
}`,
      `${buildSelectedSelectors(selectors)} {
  background: var(--surface-selected, color-mix(in oklab, var(--primary, currentColor) 18%, transparent)) !important;
}`,
    ];
  }

  return [
    `${joined} {
  color: var(--im-color, inherit) !important;
  background: color-mix(in oklab, var(--im-color, var(--primary)) 8%, transparent) !important;
  border: 1px solid color-mix(in oklab, var(--im-color, var(--primary)) 32%, transparent) !important;
  box-shadow: none !important;
  border-radius: 9999px !important;
  padding: 0 0.44em !important;
  margin: 0 !important;
  font-size: 0.92em !important;
  line-height: 1.45 !important;
  font-weight: 500 !important;
  vertical-align: baseline !important;
  text-decoration: none !important;
  display: inline-flex !important;
  align-items: center !important;
  gap: 0.28em !important;
}`,
    `${buildInteractiveHoverSelectors(selectors)} {
  background: color-mix(in oklab, var(--im-color, var(--primary)) 15%, transparent) !important;
  border-color: color-mix(in oklab, var(--im-color, var(--primary)) 46%, transparent) !important;
}`,
    `${buildSelectedSelectors(selectors)} {
  background: var(--surface-selected, color-mix(in oklab, var(--primary, currentColor) 16%, transparent)) !important;
  border-color: var(--surface-selected-border, color-mix(in oklab, var(--primary, currentColor) 38%, transparent)) !important;
}`,
  ];
}

function emitInlineWrapLayoutRules(
  selectors: readonly string[],
  preset: Exclude<MentionStylePreset, "native">,
  coloredIcons: boolean,
): string[] {
  if (selectors.length === 0) return [];
  const rules: string[] = [
    `${selectors.join(",\n")} {
  display: inline !important;
  max-width: none !important;
  ${preset === "inline" ? "padding: 0.06em 0.26em !important;" : ""}
  ${preset === "outline-tint" ? "box-decoration-break: clone !important;\n  -webkit-box-decoration-break: clone !important;" : ""}
}`,
    `${buildInnerSpanSelectors(selectors)} {
  display: inline !important;
  white-space: normal !important;
  overflow: visible !important;
  text-overflow: clip !important;
}`,
  ];

  if (coloredIcons) {
    rules.push(
      `${buildIconBeforeSelectors(selectors)} {
  margin-right: 0.26em !important;
  vertical-align: -0.17em !important;
  align-self: initial !important;
  transform: none !important;
}`,
      `${buildCustomIconTintSelectors(selectors)} {
  display: inline-block !important;
  vertical-align: -0.15em !important;
  align-self: initial !important;
  margin-right: 0.26em !important;
}`,
      `${buildCustomComponentIconBoxSelectors(selectors)} {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}`,
    );
  } else {
    rules.push(
      `${buildLegacyIconTintSelectors(selectors)} {
  display: inline-block !important;
  vertical-align: -0.15em !important;
  align-self: initial !important;
  margin-right: 0.26em !important;
}`,
      `${buildLegacyComponentIconBoxSelectors(selectors)} {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}`,
    );
  }

  return rules;
}

function emitTitleSingleLineRules(
  selectors: readonly string[],
  preset: MentionStylePreset,
  coloredIcons: boolean,
): string[] {
  if (selectors.length === 0) return [];
  const joined = selectors.join(",\n");
  const presetRules =
    preset === "inline"
      ? "\n  padding: 0.02em 0.18em !important;"
      : preset === "soft-tint"
        ? "\n  padding: 0.02em 0.24em !important;\n  box-decoration-break: clone !important;\n  -webkit-box-decoration-break: clone !important;"
        : preset === "outline-tint"
          ? "\n  padding: 0 0.28em !important;\n  line-height: inherit !important;\n  box-decoration-break: clone !important;\n  -webkit-box-decoration-break: clone !important;"
          : "";

  const rules: string[] = [
    `${joined} {
  display: inline !important;
  white-space: nowrap !important;
  max-width: none !important;${presetRules}
}`,
    `${buildInnerSpanSelectors(selectors)} {
  display: inline !important;
  white-space: nowrap !important;
  overflow: visible !important;
  text-overflow: clip !important;
}`,
  ];

  if (coloredIcons) {
    rules.push(
      `${buildIconBeforeSelectors(selectors)} {
  margin-right: 0.24em !important;
  vertical-align: -0.17em !important;
  align-self: initial !important;
  transform: none !important;
}`,
      `${buildCustomIconTintSelectors(selectors)} {
  display: inline-block !important;
  vertical-align: -0.15em !important;
  align-self: initial !important;
  margin-right: 0.24em !important;
}`,
      `${buildCustomComponentIconBoxSelectors(selectors)} {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}`,
    );
  } else {
    rules.push(
      `${buildLegacyIconTintSelectors(selectors)} {
  display: inline-block !important;
  vertical-align: -0.15em !important;
  align-self: initial !important;
  margin-right: 0.24em !important;
}`,
      `${buildLegacyComponentIconBoxSelectors(selectors)} {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}`,
    );
  }

  return rules;
}

function emitPillIconRules(
  allStyledSelectors: readonly string[],
  nativeIconSelectors: readonly string[],
  coloredIcons: boolean,
): string[] {
  const iconSelectors = [...allStyledSelectors, ...nativeIconSelectors];
  if (iconSelectors.length === 0) return [];

  if (!coloredIcons) {
    return [
      `${buildLegacyIconTintSelectors(allStyledSelectors)} {
  color: var(--im-color, currentColor) !important;
  width: 1em !important;
  height: 1em !important;
  flex: 0 0 auto !important;
  align-self: center !important;
  margin-left: 0 !important;
}`,
    ];
  }

  return [
    `${buildLegacyIconHideSelectors(iconSelectors)} {
  display: none !important;
}`,
    `${buildIconBeforeSelectors(iconSelectors)} {
  content: "" !important;
  display: inline-block !important;
  width: 1.04em !important;
  height: 1.04em !important;
  flex: 0 0 auto !important;
  margin-right: 0 !important;
  align-self: center !important;
  transform: translateY(0.03em) !important;
  background-color: var(--im-color, currentColor) !important;
  -webkit-mask-image: var(--im-custom-icon, var(--im-icon)) !important;
  mask-image: var(--im-custom-icon, var(--im-icon)) !important;
  -webkit-mask-repeat: no-repeat !important;
  mask-repeat: no-repeat !important;
  -webkit-mask-position: center !important;
  mask-position: center !important;
  -webkit-mask-size: contain !important;
  mask-size: contain !important;
}`,
    `${buildCustomIconTintSelectors(iconSelectors)} {
  color: var(--im-color, currentColor) !important;
  width: 1em !important;
  height: 1em !important;
  flex: 0 0 auto !important;
  align-self: center !important;
  margin-left: 0 !important;
}`,
  ];
}

function emitMentionMenuRules(): string[] {
  return [
    `${MENU_SCOPE_PREFIX} button[data-im-menu-kind]:not([data-im-menu-preserve-icon="true"]) > div > :is([data-icon-root], svg, img) {
  display: none !important;
}`,
    `${MENU_SCOPE_PREFIX} button[data-im-menu-kind]:not([data-im-menu-preserve-icon="true"]) > div::before {
  content: "" !important;
  display: inline-block !important;
  width: 0.9375rem !important;
  height: 0.9375rem !important;
  flex: 0 0 auto !important;
  background-color: var(--im-color, currentColor) !important;
  -webkit-mask-image: var(--im-custom-icon, var(--im-icon)) !important;
  mask-image: var(--im-custom-icon, var(--im-icon)) !important;
  -webkit-mask-repeat: no-repeat !important;
  mask-repeat: no-repeat !important;
  -webkit-mask-position: center !important;
  mask-position: center !important;
  -webkit-mask-size: contain !important;
  mask-size: contain !important;
}`,
    `${MENU_SCOPE_PREFIX} button[data-im-menu-kind][data-im-menu-preserve-icon="true"] > div > :is([data-icon-root], svg, img) {
  color: var(--im-color, currentColor) !important;
  width: 0.9375rem !important;
  height: 0.9375rem !important;
}`,
  ];
}

function buildCategoryFallbackSelectors(
  category: MentionCategoryId,
  includeMenu: boolean,
): string[] {
  // Lower specificity via :where() so exact [data-im-icon] / [data-im-menu-icon] rules always win regardless of loop order.
  const scope = `:where(body.bb-app-shell, [data-im-preview-root])`;
  const out = [`${scope} .prompt-mention-pill:where([data-im-kind="${category}"])`];
  switch (category) {
    case "thread":
      out.push(`${scope} .prompt-mention-pill:where([data-prompt-mention-resource*='"kind":"thread"'])`);
      break;
    case "skill":
      out.push(`${scope} .prompt-mention-pill:where([data-prompt-mention-resource*='"source":"skill"'])`);
      break;
    case "command":
      out.push(`${scope} .prompt-mention-pill:where([data-prompt-mention-resource*='"source":"command"'])`);
      break;
    case "project":
      out.push(
        `${scope} .prompt-mention-pill:where([data-prompt-mention-resource*='"kind":"project"'])`,
        `${scope} .prompt-mention-pill:where([data-prompt-mention-resource*='"kind":"section"'])`,
      );
      break;
    case "folder":
      out.push(`${scope} .prompt-mention-pill:where([data-prompt-mention-resource*='"entryKind":"directory"'])`);
      break;
    case "plugin":
      out.push(`${scope} .prompt-mention-pill:where([data-prompt-mention-resource*='"kind":"plugin"'])`);
      break;
    case "pdf":
      out.push(`${scope} .prompt-mention-pill:where([data-prompt-mention-resource*='.pdf"' i])`);
      break;
    case "file":
      out.push(`${scope} .prompt-mention-pill:where([data-prompt-mention-resource*='"entryKind":"file"']:not([data-im-kind]))`);
      break;
    case "attachment":
      out.push(`${scope} .prompt-mention-pill:where([data-prompt-mention-resource*='"kind":"attachment"']:not([data-im-kind]))`);
      break;
    default:
      break;
  }
  if (includeMenu) {
    out.push(`:where(body.bb-app-shell [class~="@container/mention-menu"], [data-im-preview-root] [data-im-preview-surface="menu"]) button:where([data-im-menu-kind="${category}"])`);
  }
  return out;
}

function getBadgeFillColor(
  config: InlineMentionsConfig,
  badge: MultiColorBadgeId,
  variant: "light" | "dark",
): string {
  if (badge === "pdf") {
    return config.colors.pdf[variant];
  }
  const subtype = ICON_SUBTYPE_COLORS[badge];
  if (!subtype) return config.colors.code[variant];
  if (isCategoryColorDefault(config, subtype.category)) {
    return subtype.colors[variant];
  }
  return config.colors[subtype.category][variant];
}

function emitMultiColorBadgeRules(config: InlineMentionsConfig): string[] {
  if (!config.coloredIcons || config.colorMode !== "semantic") return [];
  const rules: string[] = [];

  const badgeAttrList = MULTI_COLOR_BADGE_IDS.map((id) => `[data-im-icon="${id}"]`).join(", ");
  const menuAttrList = MULTI_COLOR_BADGE_IDS.map((id) => `[data-im-menu-icon="${id}"]`).join(", ");

  rules.push(`${PILL_SCOPE_PREFIX} .prompt-mention-pill:not([data-im-has-custom-icon="true"]):is(${badgeAttrList}, [data-prompt-mention-resource*='.pdf"' i])::before,
${MENU_SCOPE_PREFIX} button[data-im-menu-kind]:is(${menuAttrList}):not([data-im-menu-preserve-icon="true"]) > div::before {
  background-color: transparent !important;
  background-repeat: no-repeat !important;
  background-position: center !important;
  background-size: contain !important;
  -webkit-mask-image: none !important;
  mask-image: none !important;
}`);

  const darkScope = `:is(html.dark body.bb-app-shell, [data-im-preview-root][data-im-preview-variant="dark"])`;

  for (const badge of MULTI_COLOR_BADGE_IDS) {
    const lightUrl = createMultiColorBadgeUrl(
      badge,
      getBadgeFillColor(config, badge, "light"),
    );
    const darkUrl = createMultiColorBadgeUrl(
      badge,
      getBadgeFillColor(config, badge, "dark"),
    );

    const lightSelectors = [
      `${PILL_SCOPE_PREFIX} .prompt-mention-pill[data-im-icon="${badge}"]::before`,
      ...(badge === "pdf"
        ? [`${PILL_SCOPE_PREFIX} .prompt-mention-pill[data-prompt-mention-resource*='.pdf"' i]:not([data-im-has-custom-icon="true"])::before`]
        : []),
      `${MENU_SCOPE_PREFIX} button[data-im-menu-icon="${badge}"]:not([data-im-menu-preserve-icon="true"]) > div::before`,
    ];

    rules.push(`${lightSelectors.join(",\n")} {
  background-image: ${lightUrl} !important;
}`);

    if (darkUrl !== lightUrl) {
      const darkSelectors = [
        `${darkScope} .prompt-mention-pill[data-im-icon="${badge}"]::before`,
        ...(badge === "pdf"
          ? [`${darkScope} .prompt-mention-pill[data-prompt-mention-resource*='.pdf"' i]:not([data-im-has-custom-icon="true"])::before`]
          : []),
        `${darkScope} :is([class~="@container/mention-menu"], [data-im-preview-surface="menu"]) button[data-im-menu-icon="${badge}"]:not([data-im-menu-preserve-icon="true"]) > div::before`,
      ];
      rules.push(`${darkSelectors.join(",\n")} {
  background-image: ${darkUrl} !important;
}`);
    }
  }

  return rules;
}

export function composeCss(config: InlineMentionsConfig): string {
  if (!config.enabled) return "";
  if (
    config.timelineStyle === "native" &&
    config.composerStyle === "native" &&
    !config.coloredIcons
  ) {
    return "";
  }

  const lightVars = MENTION_CATEGORY_IDS.map((id) => {
    const val =
      config.colorMode === "accent" ? "var(--primary)" : config.colors[id].light;
    return `  --im-${id}: ${val};`;
  }).join("\n");

  const darkVars = MENTION_CATEGORY_IDS.map((id) => {
    const val =
      config.colorMode === "accent" ? "var(--primary)" : config.colors[id].dark;
    return `  --im-${id}: ${val};`;
  }).join("\n");

  const subtypeVarsLight = (
    Object.entries(ICON_SUBTYPE_COLORS) as Array<
      [MentionIconId, { category: MentionCategoryId; colors: { light: string; dark: string } }]
    >
  )
    .map(([iconId, entry]) => {
      if (config.colorMode === "accent") {
        return `  --im-sub-${iconId}: var(--primary);`;
      }
      const val = isCategoryColorDefault(config, entry.category)
        ? entry.colors.light
        : config.colors[entry.category].light;
      return `  --im-sub-${iconId}: ${val};`;
    })
    .join("\n");

  const subtypeVarsDark = (
    Object.entries(ICON_SUBTYPE_COLORS) as Array<
      [MentionIconId, { category: MentionCategoryId; colors: { light: string; dark: string } }]
    >
  )
    .map(([iconId, entry]) => {
      if (config.colorMode === "accent") {
        return `  --im-sub-${iconId}: var(--primary);`;
      }
      const val = isCategoryColorDefault(config, entry.category)
        ? entry.colors.dark
        : config.colors[entry.category].dark;
      return `  --im-sub-${iconId}: ${val};`;
    })
    .join("\n");

  // Keep only tiny hex color tokens on :root / html.dark; icon & badge URIs live directly on matched elements.
  const chunks: string[] = [
    `:root,
[data-im-preview-variant="light"] {
${lightVars}
${subtypeVarsLight}
}

html.dark,
[data-im-preview-variant="dark"] {
${darkVars}
${subtypeVarsDark}
}`,
  ];

  // Category base colors (small rules with no duplicate SVG payloads).
  for (const id of MENTION_CATEGORY_IDS) {
    const selectors = buildCategoryFallbackSelectors(id, config.coloredIcons).join(",\n");
    chunks.push(`${selectors} {
  --im-color: var(--im-${id});
}`);
  }

  // Emit each of the 40 icon SVG masks once, including category-fallback selectors for the 13 default icons.
  if (config.coloredIcons) {
    for (const iconId of MENTION_ICON_IDS) {
      const fallbackCat = DEFAULT_ICON_CATEGORIES[iconId];
      const iconSelectors = [
        ...(fallbackCat ? buildCategoryFallbackSelectors(fallbackCat, true) : []),
        `${PILL_SCOPE_PREFIX} .prompt-mention-pill[data-im-icon="${iconId}"]`,
        `${MENU_SCOPE_PREFIX} button[data-im-menu-icon="${iconId}"]`,
      ];
      chunks.push(`${iconSelectors.join(",\n")} {
  --im-icon: ${getMentionIconMaskUrl(iconId)};
}`);
    }
  }

  // Harmonized subtype text/icon colors in semantic mode.
  for (const iconId of Object.keys(ICON_SUBTYPE_COLORS) as MentionIconId[]) {
    const subtypeSelectors = [
      `${PILL_SCOPE_PREFIX} .prompt-mention-pill[data-im-icon="${iconId}"]`,
      ...(config.coloredIcons
        ? [`${MENU_SCOPE_PREFIX} button[data-im-menu-icon="${iconId}"]`]
        : []),
    ];
    chunks.push(`${subtypeSelectors.join(",\n")} {
  --im-color: var(--im-sub-${iconId});
}`);
  }

  const presetSelectors: Record<Exclude<MentionStylePreset, "native">, string[]> = {
    inline: [],
    "soft-tint": [],
    "outline-tint": [],
  };
  const allStyledSelectors: string[] = [];
  const nativeIconSelectors: string[] = [];

  if (
    config.timelineStyle !== "native" &&
    config.timelineStyle === config.composerStyle
  ) {
    if (config.timelineStyle === "inline") {
      presetSelectors.inline.push(...ALL_BB_PILL_SELECTORS);
      allStyledSelectors.push(...ALL_BB_PILL_SELECTORS);
    } else {
      const sharedLiveAndPreview = [
        `body.bb-app-shell .prompt-mention-pill`,
        `[data-im-preview-root] [data-im-preview-surface="timeline"] .prompt-mention-pill`,
        `[data-im-preview-root] [data-im-preview-surface="composer"] .prompt-mention-pill`,
      ];
      presetSelectors[config.timelineStyle].push(...sharedLiveAndPreview);
      presetSelectors.inline.push(...buildSurfaceSelectors("swatch"));
      allStyledSelectors.push(...sharedLiveAndPreview, ...buildSurfaceSelectors("swatch"));
    }
  } else {
    presetSelectors.inline.push(...buildSurfaceSelectors("swatch"));
    allStyledSelectors.push(...buildSurfaceSelectors("swatch"));

    if (config.timelineStyle !== "native") {
      const tSels = [
        ...buildSurfaceSelectors("timeline"),
        ...buildSurfaceSelectors("title"),
        ...buildSurfaceSelectors("compact"),
      ];
      presetSelectors[config.timelineStyle].push(...tSels);
      allStyledSelectors.push(...tSels);
    } else if (config.coloredIcons) {
      nativeIconSelectors.push(
        ...buildSurfaceSelectors("timeline"),
        ...buildSurfaceSelectors("title"),
        ...buildSurfaceSelectors("compact"),
      );
    }

    if (config.composerStyle !== "native") {
      const cSels = buildSurfaceSelectors("composer");
      presetSelectors[config.composerStyle].push(...cSels);
      allStyledSelectors.push(...cSels);
    } else if (config.coloredIcons) {
      nativeIconSelectors.push(...buildSurfaceSelectors("composer"));
    }
  }

  for (const preset of ["inline", "soft-tint", "outline-tint"] as const) {
    chunks.push(...emitPresetRules(preset, presetSelectors[preset]));
  }

  chunks.push(
    ...emitPillIconRules(
      allStyledSelectors,
      nativeIconSelectors,
      config.coloredIcons,
    ),
  );

  // Timeline wrap delta MUST follow emitPillIconRules so ::before spacing & alignment override flex defaults.
  if (config.timelineStyle !== "native" && config.wrapTimelineLongMentions) {
    chunks.push(
      ...emitInlineWrapLayoutRules(
        buildSurfaceSelectors("timeline"),
        config.timelineStyle,
        config.coloredIcons,
      ),
    );
  }

  if (config.timelineStyle !== "native" || config.coloredIcons) {
    chunks.push(
      ...emitTitleSingleLineRules(
        buildSurfaceSelectors("title"),
        config.timelineStyle,
        config.coloredIcons,
      ),
    );
  }

  if (config.coloredIcons) {
    chunks.push(...emitMentionMenuRules());
    chunks.push(...emitMultiColorBadgeRules(config));
  }

  return `${chunks.join("\n\n")}\n`;
}
