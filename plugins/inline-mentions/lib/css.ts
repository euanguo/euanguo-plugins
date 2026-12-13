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

function buildSurfaceSelectors(
  kind: "timeline" | "composer" | "title" | "compact",
): string[] {
  switch (kind) {
    case "timeline":
      return [
        `html body.bb-app-shell .prompt-mention-pill[data-im-surface="timeline"]`,
        `html body.bb-app-shell [data-message-column] .prompt-mention-pill`,
        `[data-im-preview-root] [data-im-preview-surface="timeline"] .prompt-mention-pill`,
      ];
    case "composer":
      return [
        `html body.bb-app-shell .prompt-mention-pill[data-im-surface="composer"]`,
        `html body.bb-app-shell [data-promptbox] .prompt-mention-pill`,
        `[data-im-preview-root] [data-im-preview-surface="composer"] .prompt-mention-pill`,
      ];
    case "title":
      return [
        `html body.bb-app-shell .bb-thread-title .prompt-mention-pill`,
        `html body.bb-app-shell .prompt-mention-pill[data-im-surface="title"]`,
      ];
    case "compact":
      return [
        `html body.bb-app-shell [data-promptbox-compact-content] .prompt-mention-pill`,
        `html body.bb-app-shell [data-follow-up-composer] .prompt-mention-pill`,
        `html body.bb-app-shell .prompt-mention-pill[data-im-surface="compact"]`,
      ];
  }
}

const SWATCH_PREVIEW_SELECTORS = [
  `[data-im-preview-root] [data-im-preview-surface="swatch"] .prompt-mention-pill`,
] as const;

function buildInteractiveHoverSelectors(selectors: readonly string[]): string {
  return selectors
    .flatMap((sel) => [
      `${sel.replace(/\.prompt-mention-pill/gu, "a.prompt-mention-pill")}:hover`,
      `${sel.replace(/\.prompt-mention-pill/gu, "button.prompt-mention-pill")}:hover`,
      `${sel}[role="link"]:hover`,
      `${sel}[role="button"]:hover`,
      `${sel}[data-im-interactive="true"]:hover`,
    ])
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
        `${sel}:not([data-im-has-custom-icon="true"]) > :is([data-icon-root], svg)`,
    )
    .join(",\n");
}

function buildLegacyIconTintSelectors(selectors: readonly string[]): string {
  return selectors
    .map((sel) => `${sel} > :is([data-icon-root], svg)`)
    .join(",\n");
}

function buildCustomIconTintSelectors(selectors: readonly string[]): string {
  return selectors
    .map((sel) => `${sel}[data-im-has-custom-icon="true"] > :is([data-icon-root], svg)`)
    .join(",\n");
}

function buildInnerSpanSelectors(selectors: readonly string[]): string {
  return selectors.map((sel) => `${sel} > span`).join(",\n");
}

function emitSurfaceStyleRules(
  selectors: readonly string[],
  preset: MentionStylePreset,
  options: {
    allowInlineWrap: boolean;
    coloredIcons: boolean;
    keepCompactFlex: boolean;
  },
): string[] {
  if (preset === "native") return [];
  const joined = selectors.join(",\n");
  const lines: string[] = [];

  if (preset === "inline") {
    const paddingRule =
      options.allowInlineWrap && !options.keepCompactFlex
        ? "padding: 0.06em 0.26em !important;"
        : "padding: 0.04em 0.32em !important;";
    lines.push(`${joined} {
  color: var(--im-color, inherit) !important;
  background: transparent !important;
  border: 0 solid transparent !important;
  box-shadow: none !important;
  border-radius: 0.375rem !important;
  ${paddingRule}
  margin: 0 !important;
  font-size: inherit !important;
  line-height: inherit !important;
  font-weight: 500 !important;
  vertical-align: baseline !important;
  text-decoration: none !important;
  box-decoration-break: clone !important;
  -webkit-box-decoration-break: clone !important;
  ${
    options.allowInlineWrap && !options.keepCompactFlex
      ? "display: inline !important;\n  max-width: none !important;"
      : "display: inline-flex !important;\n  align-items: baseline !important;\n  gap: 0.28em !important;"
  }
}`);

    lines.push(`${buildInteractiveHoverSelectors(selectors)} {
  background: color-mix(in oklab, var(--im-color, var(--primary)) 12%, transparent) !important;
  text-decoration: none !important;
}`);

    lines.push(`${buildSelectedSelectors(selectors)} {
  background: var(--surface-selected, color-mix(in oklab, var(--primary, currentColor) 16%, transparent)) !important;
}`);
  } else if (preset === "soft-tint") {
    lines.push(`${joined} {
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
  ${
    options.allowInlineWrap && !options.keepCompactFlex
      ? "display: inline !important;\n  max-width: none !important;"
      : "display: inline-flex !important;\n  align-items: baseline !important;\n  gap: 0.28em !important;"
  }
}`);

    lines.push(`${buildInteractiveHoverSelectors(selectors)} {
  background: color-mix(in oklab, var(--im-color, var(--primary)) 18%, transparent) !important;
}`);

    lines.push(`${buildSelectedSelectors(selectors)} {
  background: var(--surface-selected, color-mix(in oklab, var(--primary, currentColor) 18%, transparent)) !important;
}`);
  } else if (preset === "outline-tint") {
    lines.push(`${joined} {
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
  ${
    options.allowInlineWrap && !options.keepCompactFlex
      ? "display: inline !important;\n  max-width: none !important;\n  box-decoration-break: clone !important;\n  -webkit-box-decoration-break: clone !important;"
      : "display: inline-flex !important;\n  align-items: center !important;\n  gap: 0.28em !important;"
  }
}`);

    lines.push(`${buildInteractiveHoverSelectors(selectors)} {
  background: color-mix(in oklab, var(--im-color, var(--primary)) 15%, transparent) !important;
  border-color: color-mix(in oklab, var(--im-color, var(--primary)) 46%, transparent) !important;
}`);

    lines.push(`${buildSelectedSelectors(selectors)} {
  background: var(--surface-selected, color-mix(in oklab, var(--primary, currentColor) 16%, transparent)) !important;
  border-color: var(--surface-selected-border, color-mix(in oklab, var(--primary, currentColor) 38%, transparent)) !important;
}`);
  }

  if (options.allowInlineWrap && !options.keepCompactFlex) {
    lines.push(`${buildInnerSpanSelectors(selectors)} {
  display: inline !important;
  white-space: normal !important;
  overflow: visible !important;
  text-overflow: clip !important;
}`);
  }

  if (options.coloredIcons) {
    lines.push(`${buildLegacyIconHideSelectors(selectors)} {
  display: none !important;
}`);
    const marginRule =
      options.allowInlineWrap && !options.keepCompactFlex
        ? "margin-right: 0.26em !important;\n  vertical-align: -0.17em !important;"
        : "margin-right: 0 !important;\n  align-self: center !important;\n  transform: translateY(0.03em) !important;";
    lines.push(`${buildIconBeforeSelectors(selectors)} {
  content: "" !important;
  display: inline-block !important;
  width: 1.04em !important;
  height: 1.04em !important;
  flex: 0 0 auto !important;
  ${marginRule}
  background-color: var(--im-color, currentColor) !important;
  -webkit-mask-image: var(--im-icon) !important;
  mask-image: var(--im-icon) !important;
  -webkit-mask-repeat: no-repeat !important;
  mask-repeat: no-repeat !important;
  -webkit-mask-position: center !important;
  mask-position: center !important;
  -webkit-mask-size: contain !important;
  mask-size: contain !important;
}`);
    lines.push(`${buildCustomIconTintSelectors(selectors)} {
  color: var(--im-color, currentColor) !important;
  width: 1em !important;
  height: 1em !important;
  margin-left: 0 !important;
}`);
  } else {
    lines.push(`${buildLegacyIconTintSelectors(selectors)} {
  color: var(--im-color, currentColor) !important;
  width: 1em !important;
  height: 1em !important;
  margin-left: 0 !important;
}`);
  }

  return lines;
}

function buildCategoryFallbackSelectors(category: MentionCategoryId): string[] {
  const base = (suffix: string) => [
    `html body.bb-app-shell .prompt-mention-pill${suffix}`,
    `[data-im-preview-root] .prompt-mention-pill${suffix}`,
  ];
  switch (category) {
    case "thread":
      return [
        ...base(`[data-im-kind="thread"]`),
        ...base(`[data-prompt-mention-resource*='"kind":"thread"']`),
      ];
    case "skill":
      return [
        ...base(`[data-im-kind="skill"]`),
        ...base(`[data-prompt-mention-resource*='"source":"skill"']`),
      ];
    case "command":
      return [
        ...base(`[data-im-kind="command"]`),
        ...base(`[data-prompt-mention-resource*='"source":"command"']`),
      ];
    case "project":
      return [
        ...base(`[data-im-kind="project"]`),
        ...base(`[data-prompt-mention-resource*='"kind":"project"']`),
        ...base(`[data-prompt-mention-resource*='"kind":"section"']`),
      ];
    case "folder":
      return [
        ...base(`[data-im-kind="folder"]`),
        ...base(`[data-prompt-mention-resource*='"entryKind":"directory"']`),
      ];
    case "plugin":
      return [
        ...base(`[data-im-kind="plugin"]`),
        ...base(`[data-prompt-mention-resource*='"kind":"plugin"']`),
      ];
    case "pdf":
      return [
        ...base(`[data-im-kind="pdf"]`),
        ...base(`[data-prompt-mention-resource*='.pdf"' i]`),
      ];
    case "code":
      return base(`[data-im-kind="code"]`);
    case "config":
      return base(`[data-im-kind="config"]`);
    case "image":
      return base(`[data-im-kind="image"]`);
    case "archive":
      return base(`[data-im-kind="archive"]`);
    case "file":
      return [
        ...base(`[data-im-kind="file"]`),
        ...base(`[data-prompt-mention-resource*='"entryKind":"file"']:not([data-im-kind])`),
      ];
    case "attachment":
      return [
        ...base(`[data-im-kind="attachment"]`),
        ...base(`[data-prompt-mention-resource*='"kind":"attachment"']:not([data-im-kind])`),
      ];
  }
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

  const iconVars = MENTION_ICON_IDS.map(
    (id) => `  --im-icon-${id}: ${getMentionIconMaskUrl(id)};`,
  ).join("\n");

  const badgeVarsLight = MULTI_COLOR_BADGE_IDS.map(
    (id) =>
      `  --im-badge-${id}: ${createMultiColorBadgeUrl(
        id,
        getBadgeFillColor(config, id, "light"),
      )};`,
  ).join("\n");

  const badgeVarsDark = MULTI_COLOR_BADGE_IDS.map(
    (id) =>
      `  --im-badge-${id}: ${createMultiColorBadgeUrl(
        id,
        getBadgeFillColor(config, id, "dark"),
      )};`,
  ).join("\n");

  const chunks: string[] = [
    `:root,
[data-im-preview-variant="light"] {
${lightVars}
${subtypeVarsLight}
${iconVars}
${badgeVarsLight}
}

html.dark,
[data-im-preview-variant="dark"] {
${darkVars}
${subtypeVarsDark}
${badgeVarsDark}
}`,
  ];

  // Category base colors + default icon masks.
  for (const id of MENTION_CATEGORY_IDS) {
    const defaultIcon: MentionIconId =
      id === "file" ? "text" : id === "archive" ? "archive" : (id as MentionIconId);
    const selectors = buildCategoryFallbackSelectors(id).join(",\n");
    chunks.push(`${selectors} {
  --im-color: var(--im-${id});
  --im-icon: var(--im-icon-${defaultIcon});
}`);
  }

  // Exact icon shapes for all 40 built-in icon kinds.
  for (const iconId of MENTION_ICON_IDS) {
    chunks.push(`html body.bb-app-shell .prompt-mention-pill[data-im-icon="${iconId}"],
[data-im-preview-root] .prompt-mention-pill[data-im-icon="${iconId}"] {
  --im-icon: var(--im-icon-${iconId});
}`);
  }

  // Harmonized subtype text/icon colors in semantic mode.
  for (const iconId of Object.keys(ICON_SUBTYPE_COLORS) as MentionIconId[]) {
    chunks.push(`html body.bb-app-shell .prompt-mention-pill[data-im-icon="${iconId}"],
[data-im-preview-root] .prompt-mention-pill[data-im-icon="${iconId}"] {
  --im-color: var(--im-sub-${iconId});
}`);
  }

  // Surface presets.
  chunks.push(
    ...emitSurfaceStyleRules(
      buildSurfaceSelectors("timeline"),
      config.timelineStyle,
      {
        allowInlineWrap: config.wrapTimelineLongMentions,
        coloredIcons: config.coloredIcons,
        keepCompactFlex: false,
      },
    ),
  );

  chunks.push(
    ...emitSurfaceStyleRules(
      buildSurfaceSelectors("composer"),
      config.composerStyle,
      {
        allowInlineWrap: false,
        coloredIcons: config.coloredIcons,
        keepCompactFlex: false,
      },
    ),
  );

  if (config.timelineStyle !== "native") {
    chunks.push(
      ...emitSurfaceStyleRules(
        buildSurfaceSelectors("title"),
        config.timelineStyle,
        {
          allowInlineWrap: false,
          coloredIcons: config.coloredIcons,
          keepCompactFlex: true,
        },
      ),
    );
    chunks.push(
      ...emitSurfaceStyleRules(
        buildSurfaceSelectors("compact"),
        config.timelineStyle,
        {
          allowInlineWrap: false,
          coloredIcons: config.coloredIcons,
          keepCompactFlex: true,
        },
      ),
    );
  }

  chunks.push(
    ...emitSurfaceStyleRules(SWATCH_PREVIEW_SELECTORS, "inline", {
      allowInlineWrap: false,
      coloredIcons: config.coloredIcons,
      keepCompactFlex: true,
    }),
  );

  // Multi-color vector badges when semantic mode and custom icons are active.
  if (config.coloredIcons && config.colorMode === "semantic") {
    const activeSurfaces: string[] = [
      `[data-im-preview-root] [data-im-preview-surface="swatch"] .prompt-mention-pill`,
    ];
    if (config.timelineStyle !== "native") {
      activeSurfaces.push(
        `html body.bb-app-shell .prompt-mention-pill[data-im-surface="timeline"]`,
        `html body.bb-app-shell .prompt-mention-pill[data-im-surface="title"]`,
        `html body.bb-app-shell .prompt-mention-pill[data-im-surface="compact"]`,
        `[data-im-preview-root] [data-im-preview-surface="timeline"] .prompt-mention-pill`,
      );
    }
    if (config.composerStyle !== "native") {
      activeSurfaces.push(
        `html body.bb-app-shell .prompt-mention-pill[data-im-surface="composer"]`,
        `[data-im-preview-root] [data-im-preview-surface="composer"] .prompt-mention-pill`,
      );
    }

    for (const badge of MULTI_COLOR_BADGE_IDS) {
      const sels = activeSurfaces.map(
        (s) => `${s}[data-im-icon="${badge}"]::before`,
      );
      if (badge === "pdf") {
        if (config.timelineStyle !== "native") {
          sels.push(
            `html body.bb-app-shell [data-message-column] .prompt-mention-pill[data-prompt-mention-resource*='.pdf"' i]::before`,
          );
        }
        if (config.composerStyle !== "native") {
          sels.push(
            `html body.bb-app-shell [data-promptbox] .prompt-mention-pill[data-prompt-mention-resource*='.pdf"' i]::before`,
          );
        }
      }
      chunks.push(`${sels.join(",\n")} {
  background-color: transparent !important;
  background-image: var(--im-badge-${badge}) !important;
  background-repeat: no-repeat !important;
  background-position: center !important;
  background-size: contain !important;
  -webkit-mask-image: none !important;
  mask-image: none !important;
}`);
    }
  }

  // When a surface stays native with coloredIcons on, still apply custom icon masks/badges.
  if (config.coloredIcons) {
    const nativeWithIcons: Array<"timeline" | "composer" | "title" | "compact"> = [];
    if (config.timelineStyle === "native") {
      nativeWithIcons.push("timeline", "title", "compact");
    }
    if (config.composerStyle === "native") {
      nativeWithIcons.push("composer");
    }
    for (const surface of nativeWithIcons) {
      const sels = buildSurfaceSelectors(surface);
      chunks.push(`${buildLegacyIconHideSelectors(sels)} {
  display: none !important;
}
${buildIconBeforeSelectors(sels)} {
  content: "" !important;
  display: inline-block !important;
  width: 1em !important;
  height: 1em !important;
  flex: 0 0 auto !important;
  align-self: center !important;
  background-color: var(--im-color, currentColor) !important;
  -webkit-mask-image: var(--im-icon) !important;
  mask-image: var(--im-icon) !important;
  -webkit-mask-repeat: no-repeat !important;
  mask-repeat: no-repeat !important;
  -webkit-mask-position: center !important;
  mask-position: center !important;
  -webkit-mask-size: contain !important;
  mask-size: contain !important;
}
${buildCustomIconTintSelectors(sels)} {
  color: var(--im-color, currentColor) !important;
}`);
      if (config.colorMode === "semantic") {
        for (const badge of MULTI_COLOR_BADGE_IDS) {
          const badgeNative = sels
            .map((s) => `${s}[data-im-icon="${badge}"]::before`)
            .join(",\n");
          chunks.push(`${badgeNative} {
  background-color: transparent !important;
  background-image: var(--im-badge-${badge}) !important;
  background-repeat: no-repeat !important;
  background-position: center !important;
  background-size: contain !important;
  -webkit-mask-image: none !important;
  mask-image: none !important;
}`);
        }
      }
    }
  }

  return `${chunks.join("\n\n")}\n`;
}
