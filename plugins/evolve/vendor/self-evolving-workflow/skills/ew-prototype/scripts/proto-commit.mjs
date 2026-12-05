#!/usr/bin/env node
/**
 * Materialize approved architecture or frontend prototype decisions into canonical downstream contracts:
 * - Frontend: DESIGN.md (8-section + YAML tokens, source: ew-prototype), .impeccable/design.json (v2),
 *             PRODUCT.md (if missing or --update-product), design-ref/MASTER.md, design-ref/tokens.{json,css}
 * - Arch:     docs/adr/ADR-NNN-<slug>.md, architecture-decision.json (for ew-analyze / ew-plan)
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  applyBrandAndPresetToDesignSystem,
  generateDesignSystem,
  readJsonStripped,
  sanitizeCssComment,
  sanitizeCssFontFamily,
  sanitizeCssValue,
} from './lib/uipro-engine.mjs';

function requireArg(argv, idx, flag) {
  const val = argv[idx];
  if (val === undefined) throw new Error(`Missing value for option ${flag}`);
  return val;
}

const VALID_MODES = new Set(['frontend', 'arch', 'fullstack']);
const RTL_LEVELS = new Set(['all', 'full', 'partial', 'caveats']);

function parseArgs(argv) {
  const opts = {
    mode: 'frontend',
    root: process.cwd(),
    query: '',
    force: false,
    updateProduct: false,
    platform: 'web',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode' || a === '-m') opts.mode = requireArg(argv, ++i, a);
    else if (a === '--root' || a === '-r') opts.root = path.resolve(requireArg(argv, ++i, a));
    else if (a === '--project-name' || a === '-p') opts.projectName = requireArg(argv, ++i, a);
    else if (a === '--query' || a === '-q') opts.query = requireArg(argv, ++i, a);
    else if (a === '--brand') opts.brand = requireArg(argv, ++i, a);
    else if (a === '--preset') opts.preset = requireArg(argv, ++i, a);
    else if (a === '--stack' || a === '-s') opts.stack = requireArg(argv, ++i, a);
    else if (a === '--arch-stack') opts.archStack = requireArg(argv, ++i, a);
    else if (a === '--platform') opts.platform = requireArg(argv, ++i, a);
    else if (a === '--design-system-json') opts.dsJson = requireArg(argv, ++i, a);
    else if (a === '--arch-json') opts.archJson = requireArg(argv, ++i, a);
    else if (a === '--adr-title') opts.adrTitle = requireArg(argv, ++i, a);
    else if (a === '--adr-slug') opts.adrSlug = requireArg(argv, ++i, a);
    else if (a === '--prototype-branch') opts.protoBranch = requireArg(argv, ++i, a);
    else if (a === '--status') opts.status = requireArg(argv, ++i, a);
    else if (a === '--variance') opts.variance = requireArg(argv, ++i, a);
    else if (a === '--motion') opts.motion = requireArg(argv, ++i, a);
    else if (a === '--density') opts.density = requireArg(argv, ++i, a);
    else if (a === '--rtl') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-') && RTL_LEVELS.has(next.toLowerCase())) {
        opts.rtl = next.toLowerCase();
        i++;
      } else {
        opts.rtl = 'all';
      }
      opts.direction = 'rtl';
    } else if (a === '--dark') opts.colorMode = 'dark';
    else if (a === '--light') opts.colorMode = 'light';
    else if (a === '--force') opts.force = true;
    else if (a === '--update-product') opts.updateProduct = true;
    else if (a === '--out-json') opts.outJson = requireArg(argv, ++i, a);
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return opts;
}

function yamlScalar(val) {
  const s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
  return `"${s.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function slugify(s) {
  return String(s || 'architecture-decision')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'decision';
}

function buildDtcgTokens(ds, refData) {
  const colors = ds.colors || {};
  const primary = colors.primary || '#2563EB';
  const secondary = colors.secondary || primary;
  const accent = colors.accent || primary;
  const bg = colors.background || '#F8FAFC';
  const fg = colors.foreground || '#0F172A';
  const card = colors.card || '#FFFFFF';
  const cardFg = colors.card_foreground || fg;
  const muted = colors.muted || '#E2E8F0';
  const mutedFg = colors.muted_foreground || '#334155';
  const border = colors.border || '#CBD5E1';
  const onPrimary = colors.on_primary || '#FFFFFF';
  const onSecondary = colors.on_secondary || '#FFFFFF';
  const onAccent = colors.on_accent || '#FFFFFF';
  const destructive = colors.destructive || '#DC2626';
  const onDestructive = colors.on_destructive || '#FFFFFF';
  const ring = colors.ring || primary;
  const sp = ds.spacing_scale || {};

  return {
    $schema: 'https://tr.designtokens.org/format/',
    primitive: {
      color: {
        primary: { $type: 'color', $value: primary },
        'on-primary': { $type: 'color', $value: onPrimary },
        secondary: { $type: 'color', $value: secondary },
        'on-secondary': { $type: 'color', $value: onSecondary },
        accent: { $type: 'color', $value: accent },
        'on-accent': { $type: 'color', $value: onAccent },
        bg: { $type: 'color', $value: bg },
        fg: { $type: 'color', $value: fg },
        card: { $type: 'color', $value: card },
        'card-fg': { $type: 'color', $value: cardFg },
        muted: { $type: 'color', $value: muted },
        'muted-fg': { $type: 'color', $value: mutedFg },
        border: { $type: 'color', $value: border },
        destructive: { $type: 'color', $value: destructive },
        'on-destructive': { $type: 'color', $value: onDestructive },
        ring: { $type: 'color', $value: ring },
      },
      radius: {
        sm: { $type: 'dimension', $value: refData?.rounded?.sm || '4px' },
        md: { $type: 'dimension', $value: refData?.rounded?.md || '8px' },
        lg: { $type: 'dimension', $value: refData?.rounded?.lg || '12px' },
      },
      space: {
        xs: { $type: 'dimension', $value: '4px' },
        sm: { $type: 'dimension', $value: refData?.spacing?.sm || sp.sm || '8px' },
        md: { $type: 'dimension', $value: refData?.spacing?.md || sp.md || '16px' },
        lg: { $type: 'dimension', $value: refData?.spacing?.lg || sp.lg || '24px' },
      },
      font: {
        heading: { $type: 'fontFamily', $value: ds.typography?.heading || 'system-ui' },
        body: { $type: 'fontFamily', $value: ds.typography?.body || 'system-ui' },
      },
    },
    semantic: {
      color: {
        'bg-canvas': { $type: 'color', $value: '{primitive.color.bg}' },
        'bg-surface': { $type: 'color', $value: '{primitive.color.card}' },
        'text-primary': { $type: 'color', $value: '{primitive.color.fg}' },
        'text-on-card': { $type: 'color', $value: '{primitive.color.card-fg}' },
        'text-muted': { $type: 'color', $value: '{primitive.color.muted-fg}' },
        'action-primary': { $type: 'color', $value: '{primitive.color.primary}' },
        'on-action-primary': { $type: 'color', $value: '{primitive.color.on-primary}' },
        'action-cta': { $type: 'color', $value: '{primitive.color.accent}' },
        'border-subtle': { $type: 'color', $value: '{primitive.color.border}' },
      },
    },
    component: {
      button: {
        primary: {
          bg: { $type: 'color', $value: '{semantic.color.action-primary}' },
          fg: { $type: 'color', $value: '{semantic.color.on-action-primary}' },
          radius: { $type: 'dimension', $value: '{primitive.radius.md}' },
        },
      },
    },
  };
}

function buildTokensCss(dtcg, ds) {
  const p = dtcg.primitive;
  const s = dtcg.semantic;
  const resolveVal = (v) => {
    if (typeof v !== 'string' || !v.startsWith('{')) return v;
    const keys = v.slice(1, -1).split('.');
    let cur = dtcg;
    for (const k of keys) cur = cur?.[k];
    return cur?.$value !== undefined ? resolveVal(cur.$value) : v;
  };
  return [
    `/* Design Tokens - Generated by ew-prototype (${sanitizeCssComment(ds.project_name)}) */`,
    `:root {`,
    ...Object.entries(p.color).map(([k, v]) => `  --color-${k}: ${sanitizeCssValue(v.$value, '#000000')};`),
    ...Object.entries(p.radius).map(([k, v]) => `  --radius-${k}: ${sanitizeCssValue(v.$value, '4px')};`),
    ...Object.entries(p.space).map(([k, v]) => `  --space-${k}: ${sanitizeCssValue(v.$value, '8px')};`),
    `  --font-heading: ${sanitizeCssFontFamily(p.font.heading.$value, 'system-ui')}, system-ui, sans-serif;`,
    `  --font-body: ${sanitizeCssFontFamily(p.font.body.$value, 'system-ui')}, system-ui, sans-serif;`,
    ...Object.entries(s.color).map(([k, v]) => `  --semantic-${k}: ${sanitizeCssValue(resolveVal(v.$value), '#000000')};`),
    `}`,
    '',
  ].join('\n');
}

function buildDesignMd(ds, dtcg, opts) {
  const c = dtcg.primitive.color;
  const onPrimary = ds.colors?.on_primary || '#FFFFFF';
  const headingFont = dtcg.primitive.font.heading.$value;
  const bodyFont = dtcg.primitive.font.body.$value;
  const rSm = dtcg.primitive.radius.sm.$value;
  const rMd = dtcg.primitive.radius.md.$value;
  const sSm = dtcg.primitive.space.sm.$value;
  const sMd = dtcg.primitive.space.md.$value;
  const sLg = dtcg.primitive.space.lg.$value;
  const tagline = `Approved prototype visual system (${ds.style?.name || 'Custom'} · ${ds.color_mode} mode${opts.brand ? ` · inspired by ${opts.brand}` : ''})`;

  const dos = [
    `Use \`${c.primary.$value}\` for primary actions paired with \`${onPrimary}\` foreground text.`,
    `Maintain semantic spacing rhythm (\`${sSm}\`, \`${sMd}\`, \`${sLg}\`) and token variables from \`design-ref/tokens.css\`.`,
  ];
  const donts = [
    ...(ds.reasoning?.anti_patterns ? [`use ${ds.reasoning.anti_patterns.replace(/^avoid\s+/i, '')}.`] : []),
    'hardcode one-off hex colors or drop reduced-motion / keyboard focus visibility.',
  ];

  return `---
name: ${yamlScalar(ds.project_name)}
description: ${yamlScalar(tagline)}
source: "ew-prototype"
${opts.brand ? `referenceBrand: ${yamlScalar(opts.brand)}\n` : ''}${opts.preset ? `referencePreset: ${yamlScalar(opts.preset)}\n` : ''}colorMode: ${yamlScalar(ds.color_mode)}
direction: ${yamlScalar(ds.direction || 'ltr')}
colors:
  primary: ${yamlScalar(c.primary.$value)}
  on-primary: ${yamlScalar(onPrimary)}
  secondary: ${yamlScalar(c.secondary.$value)}
  accent: ${yamlScalar(c.accent.$value)}
  neutral-bg: ${yamlScalar(c.bg.$value)}
  neutral-fg: ${yamlScalar(c.fg.$value)}
  surface-card: ${yamlScalar(c.card.$value)}
  card-fg: ${yamlScalar(c['card-fg'].$value)}
  surface-muted: ${yamlScalar(c.muted.$value)}
  muted-fg: ${yamlScalar(c['muted-fg'].$value)}
  border-subtle: ${yamlScalar(c.border.$value)}
  destructive: ${yamlScalar(c.destructive.$value)}
typography:
  display:
    fontFamily: ${yamlScalar(`${headingFont}, system-ui, sans-serif`)}
    fontSize: "2.25rem"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  body:
    fontFamily: ${yamlScalar(`${bodyFont}, system-ui, sans-serif`)}
    fontSize: "0.95rem"
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "0em"
rounded:
  sm: ${yamlScalar(rSm)}
  md: ${yamlScalar(rMd)}
  lg: ${yamlScalar(dtcg.primitive.radius.lg.$value)}
spacing:
  sm: ${yamlScalar(sSm)}
  md: ${yamlScalar(sMd)}
  lg: ${yamlScalar(sLg)}
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.md}"
    padding: "10px 18px"
  card-surface:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.card-fg}"
    rounded: "{rounded.lg}"
    padding: "20px"
---

## Overview

**Creative North Star: "${ds.style?.name || ds.project_name} Workspace"**

${tagline}. Inherited directly from an approved \`/ew-prototype\` decision so \`ew-plan\`, \`ew-execute\`, \`ew-impeccable\`, and \`ew-odyssey-ui\` enforce one coherent visual contract.

## Colors

- **Primary**: \`${c.primary.$value}\` (foreground \`${onPrimary}\`)
- **Accent / CTA**: \`${c.accent.$value}\` (foreground \`${ds.colors?.on_accent || '#FFFFFF'}\`)
- **Surface & Text**: canvas \`${c.bg.$value}\`, card \`${c.card.$value}\`, ink \`${c.fg.$value}\`, border \`${c.border.$value}\`
- **Notes**: ${ds.colors?.notes || 'WCAG 4.5:1 foreground contrast enforced at synthesis time.'}

## Typography

- **Heading**: \`${headingFont}\` (600 weight, tight display tracking)
- **Body**: \`${bodyFont}\` (400 weight, high scanability)
${ds.typography?.css_import ? `- **Import**: \`${ds.typography.css_import}\`\n` : ''}
## Layout

- **Pattern**: ${ds.pattern?.name || 'Structured application shell'}
- **Sections / Sequence**: ${ds.pattern?.sections || 'Header > Primary Workspace > Contextual Inspector'}
- **Density Dial**: ${ds.dials?.density_label || 'balanced-workspace'}

## Elevation & Depth

- Subtle border separation (\`1px solid ${c.border.$value}\`) over heavy shadow clutter; reserve elevation shadows strictly for transient overlays and dialogs.

## Shapes

- Unified radii scale (\`sm: ${rSm}\`, \`md: ${rMd}\`, \`lg: ${dtcg.primitive.radius.lg.$value}\`).

## Components

- Primary actions use \`button-primary\`; content groups use \`card-surface\` with explicit hover, \`focus-visible\`, loading, empty, and error states.

## Do's and Don'ts

### Do:
${dos.map(d => `- **Do** ${d}`).join('\n')}

### Don't:
${donts.map(d => `- **Don't** ${d}`).join('\n')}
`;
}

function buildImpeccableSidecar(ds, dtcg, opts) {
  const c = dtcg.primitive.color;
  return {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    source: 'ew-prototype',
    title: `Design System: ${ds.project_name}`,
    extensions: {
      colorMeta: {
        primary: { role: 'primary', displayName: 'Primary Action', canonical: c.primary.$value, tonalRamp: [c.primary.$value] },
        'neutral-bg': { role: 'neutral', displayName: 'Canvas Ground', canonical: c.bg.$value, tonalRamp: [c.bg.$value, c.card.$value, c.muted.$value] },
      },
      typographyMeta: {
        display: { displayName: 'Display', purpose: 'Top-level page/section headings.' },
        body: { displayName: 'Body', purpose: 'Workspace controls, tables, and prose.' },
      },
      shadows: [
        { name: 'ambient-low', value: '0 2px 10px rgba(0, 0, 0, 0.08)', purpose: 'Transient popover or active card lift.' },
      ],
      motion: [
        { name: 'ease-standard', value: 'cubic-bezier(0.2, 0.8, 0.2, 1)', purpose: 'Subtle state transitions (disabled under reduced-motion).' },
      ],
      breakpoints: [
        { name: 'sm', value: '640px' },
        { name: 'md', value: '768px' },
        { name: 'lg', value: '1024px' },
      ],
    },
    components: [
      {
        name: 'Primary Button',
        kind: 'button',
        refersTo: 'button-primary',
        description: 'Primary task trigger honoring WCAG foreground contrast.',
        html: '<button class="ds-btn-primary">Execute Action</button>',
        css: `.ds-btn-primary { background: ${c.primary.$value}; color: ${ds.colors?.on_primary || '#FFFFFF'}; border: none; border-radius: ${dtcg.primitive.radius.md.$value}; padding: 10px 18px; font-weight: 600; cursor: pointer; transition: opacity 0.15s ease; } .ds-btn-primary:hover { opacity: 0.92; } .ds-btn-primary:focus-visible { outline: 2px solid ${ds.colors?.ring || c.primary.$value}; outline-offset: 2px; }`,
      },
      {
        name: 'Surface Card',
        kind: 'card',
        refersTo: 'card-surface',
        description: 'Primary grouped container.',
        html: '<div class="ds-card"><h4>Workspace Panel</h4><p>Domain content</p></div>',
        css: `.ds-card { background: ${c.card.$value}; color: ${c['card-fg'].$value}; border: 1px solid ${c.border.$value}; border-radius: ${dtcg.primitive.radius.lg.$value}; padding: 20px; }`,
      },
    ],
    narrative: {
      northStar: `${ds.style?.name || ds.project_name} Workspace`,
      overview: `Prototype-approved visual contract${opts.brand ? ` grounded in ${opts.brand}` : ''}.`,
      keyCharacteristics: [
        `Mode: ${ds.color_mode}`,
        `Pattern: ${ds.pattern?.name || 'Workspace'}`,
        `Style: ${ds.style?.name || 'Minimal'}`,
      ],
      rules: [],
      dos: [`Use CSS tokens from design-ref/tokens.css`],
      donts: [ds.reasoning?.anti_patterns || 'Avoid off-token hardcoded colors'],
    },
  };
}

function buildMasterMd(ds, dtcg, opts) {
  const c = dtcg.primitive.color;
  return `# MASTER Design System — ${ds.project_name}

> Generated by \`ew-prototype\` (${new Date().toISOString()}). Downstream \`ew-plan\` UI tasks MUST include \`DESIGN.md\` and \`design-ref/MASTER.md\` in \`read_first[]\`.

- **Source**: \`ew-prototype\`${opts.brand ? ` (reference brand: \`${opts.brand}\`)` : ''}${opts.preset ? ` (preset: \`${opts.preset}\`)` : ''}
- **Category**: ${ds.category}
- **Style**: ${ds.style?.name} (\`${ds.style?.id}\`)
- **Color Mode**: ${ds.color_mode}
- **Layout Pattern**: ${ds.pattern?.name}

## Token Files
- CSS Custom Properties: \`design-ref/tokens.css\`
- W3C DTCG JSON: \`design-ref/tokens.json\`
- Canonical Spec & Rules: \`DESIGN.md\` + \`.impeccable/design.json\`

## Quick Palette Reference
- \`--color-primary\`: \`${c.primary.$value}\` (on-primary: \`${ds.colors?.on_primary || '#FFFFFF'}\`)
- \`--color-accent\`: \`${c.accent.$value}\`
- \`--color-bg\`: \`${c.bg.$value}\` / \`--color-card\`: \`${c.card.$value}\` / \`--color-fg\`: \`${c.fg.$value}\`
- \`--font-heading\`: \`${dtcg.primitive.font.heading.$value}\` / \`--font-body\`: \`${dtcg.primitive.font.body.$value}\`

## UX & Implementation Guardrails
${(ds.ux_guidelines || []).map(u => `- **${u.category} — ${u.issue}** (${u.severity}): Do: ${u.do} | Don't: ${u.dont}`).join('\n') || '- Enforce WCAG 4.5:1 text contrast, keyboard navigation, and reduced-motion fallbacks.'}
`;
}

function buildProductMd(ds, opts) {
  const stackName = opts.stack || ds.stack;
  return `# Product

<!-- impeccable:product-schema 1 -->

## Platform

${opts.platform}

${stackName ? `## Stack\n\n${stackName}\n\n` : ''}## Users

Primary operator / end-user for ${ds.project_name} (${ds.category}).

## Product Purpose

${opts.query || `Deliver ${ds.project_name} workflows using the prototype-approved interaction and visual contract.`}

## Capabilities and Constraints

- Inherit approved visual tokens from \`DESIGN.md\` and \`design-ref/tokens.css\`.
- Honor interactive, loading, empty, and error states validated during prototyping.

## Brand Commitments

- Design system locked by \`ew-prototype\`; downstream edits preserve palette, typography, and layout hierarchy without drifting to generic templates.
`;
}

function nextAdrNumber(adrDir) {
  if (!fs.existsSync(adrDir)) return 1;
  let max = 0;
  for (const name of fs.readdirSync(adrDir)) {
    const m = /^ADR-(\d+)/i.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

function writeArchArtifacts(opts) {
  const written = [];
  let archData;
  if (opts.archJson) {
    if (!fs.existsSync(opts.archJson)) {
      throw new Error(`Architecture decision JSON file not found: ${opts.archJson}`);
    }
    const parsed = readJsonStripped(opts.archJson);
    archData = {
      ...parsed,
      decision: opts.adrTitle || parsed.decision || parsed.title || opts.query || 'Selected Application Architecture & Stack',
      chosen_stack: opts.archStack || parsed.chosen_stack || parsed.stack || parsed.winner || opts.stack || 'Confirmed in ew-prototype architecture evaluation',
      context: parsed.context || opts.query || 'Architecture decision derived from weighted stack evaluation and technical Spike.',
      fitness_checks: Array.isArray(parsed.fitness_checks) && parsed.fitness_checks.length > 0
        ? parsed.fitness_checks
        : ['Run arch-scan.mjs / evolve code boundary check before merge'],
    };
  } else {
    archData = {
      decision: opts.adrTitle || opts.query || 'Selected Application Architecture & Stack',
      chosen_stack: opts.archStack || opts.stack || 'Confirmed in ew-prototype architecture evaluation',
      domain: 'general',
      context: opts.query || 'Architecture decision derived from weighted stack evaluation and technical Spike.',
      alternatives: [],
      tradeoffs: [],
      fitness_checks: ['Run arch-scan.mjs / evolve code boundary check before merge'],
      operational_readiness: { failure_modes: 'Documented', rollback: 'Revertible via feature/branch boundary' },
    };
  }

  const adrDir = path.join(opts.root, 'docs', 'adr');
  fs.mkdirSync(adrDir, { recursive: true });
  const num = String(nextAdrNumber(adrDir)).padStart(3, '0');
  const slug = slugify(opts.adrSlug || opts.adrTitle || archData.decision);
  const adrRel = `docs/adr/ADR-${num}-${slug}.md`;
  const adrPath = path.join(opts.root, adrRel);

  const adrBody = `# ADR-${num}: ${archData.decision}

- **Status:** Accepted (via \`ew-prototype\` architecture prototype)
- **Date:** ${new Date().toISOString().slice(0, 10)}
- **Selected Stack / Topology:** ${archData.chosen_stack || 'N/A'}

## Context

${archData.context || 'Architecture constraints and quality scenarios framed during prototype evaluation.'}

## Decision

Adopt **${archData.chosen_stack || archData.decision}**.

## Alternatives Considered

${(archData.alternatives || []).map(a => `- **${a.name || a}**: ${a.reason || a.pros || 'Evaluated via stack-eval matrix'}`).join('\n') || '- Baseline monolithic / alternative stack options evaluated in prototype matrix.'}

## Consequences & Trade-offs

${(archData.tradeoffs || []).map(t => `- ${t}`).join('\n') || '- Complexity isolated behind explicit module seams; reversible boundary documented.'}

## Fitness Functions & Operational Readiness

${(archData.fitness_checks || []).map(c => `- [ ] ${c}`).join('\n')}
- **Failure Modes / Rollback:** ${archData.operational_readiness?.failure_modes || 'Bounded failure isolation'}; ${archData.operational_readiness?.rollback || 'Rollback path verified'}.
`;
  fs.writeFileSync(adrPath, adrBody, 'utf8');
  written.push(adrRel);

  const evidenceObj = {
    schema_version: 'architecture-decision/1.0',
    source: 'ew-prototype',
    generated_at: new Date().toISOString(),
    adr_path: adrRel,
    architecture_template_evidence: [
      {
        template_id: `proto-adr-${num}-${slug}`,
        kind: 'template',
        reference_only: true,
        title: archData.decision,
        chosen_stack: archData.chosen_stack || '',
        adr_path: adrRel,
        fitness_checks: archData.fitness_checks || [],
      },
    ],
    decision: archData,
  };
  const decisionRel = 'architecture-decision.json';
  fs.writeFileSync(path.join(opts.root, decisionRel), JSON.stringify(evidenceObj, null, 2) + '\n', 'utf8');
  written.push(decisionRel);
  return {
    written,
    evidenceObj,
    summary: {
      chosen_stack: archData.chosen_stack || archData.decision || '',
      adr_path: adrRel,
      decision_path: decisionRel,
      architecture_template_evidence: evidenceObj.architecture_template_evidence,
      spike_evidence: archData.spike_evidence || [],
    },
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(`Usage:
  node scripts/proto-commit.mjs --mode <frontend|arch|fullstack> --query "<brief>" [options]

Options:
  --mode, -m <mode>           Target contract track: frontend, arch, or fullstack (default: frontend)
  --root, -r <dir>            Workspace root directory (default: cwd)
  --project-name, -p <name>   Project title for DESIGN.md / MASTER.md / tokens
  --query, -q <brief>         Design/architecture intent query
  --brand <slug>              Reference commercial brand from data/design-md
  --preset <slug>             Reference style preset from data/style-presets.json
  --stack, -s <stack>         Frontend UI stack (or arch fallback when --arch-json omits stack)
  --arch-stack <stack>        Explicit architecture stack override (independent of UI --stack in fullstack)
  --platform <name>           Target platform in PRODUCT.md (default: web)
  --design-system-json <path> Pre-computed ui-search --design-system JSON input
  --arch-json <path>          Pre-computed architecture decision/eval JSON input
  --adr-title <title>         ADR title (overrides or fills missing --arch-json decision)
  --adr-slug <slug>           Custom filename slug for docs/adr/ADR-NNN-<slug>.md
  --prototype-branch <name>   Source prototype branch reference recorded in output JSON
  --status <status>           Decision status: approved, provisional, or deferred
  --variance <1..10>          Visual expressiveness dial
  --motion <1..10>            Motion intensity dial
  --density <1..10>           Information density dial
  --rtl [all|full|partial|caveats]
  --dark / --light            Force dark or light color mode
  --force                     Overwrite existing DESIGN.md, .impeccable/design.json, and design-ref/*
  --update-product            Overwrite existing PRODUCT.md
  --out-json <path>           Write prototype-decision/1.0 JSON (with Evolve _meta)
`);
    return;
  }

  if (!VALID_MODES.has(opts.mode)) {
    throw new Error(`Invalid --mode '${opts.mode}'. Expected one of: frontend, arch, fullstack`);
  }

  const result = {
    ok: true,
    mode: opts.mode,
    status: opts.status || 'approved',
    question: opts.query || opts.adrTitle || 'Primary architectural or UI decision settled by ew-prototype',
    prototype_branch: opts.protoBranch || null,
    root: opts.root,
    written: [],
    skipped: [],
  };

  if (opts.mode === 'frontend' || opts.mode === 'fullstack') {
    let rawDs;
    if (opts.dsJson) {
      if (!fs.existsSync(opts.dsJson)) {
        throw new Error(`Design system JSON file not found: ${opts.dsJson}`);
      }
      const parsedDs = readJsonStripped(opts.dsJson);
      rawDs = parsedDs.design_system || parsedDs;
      if (opts.projectName) rawDs.project_name = opts.projectName;
      if (opts.brand || opts.preset || opts.colorMode) {
        rawDs = applyBrandAndPresetToDesignSystem(rawDs, {
          brand: opts.brand,
          preset: opts.preset,
          colorMode: opts.colorMode || null,
        });
      }
      if (opts.direction) rawDs.direction = opts.direction;
    } else {
      rawDs = generateDesignSystem(opts.query || opts.brand || opts.preset || 'application workspace', opts);
    }

    const applied = (opts.brand || opts.preset)
      ? applyBrandAndPresetToDesignSystem(rawDs, { brand: opts.brand, preset: opts.preset, colorMode: opts.colorMode || null })
      : rawDs;
    if (applied._brandData) opts.brand = applied._brandData.slug;
    if (applied._presetData) opts.preset = applied._presetData.slug;
    const refData = applied._brandData || applied._presetData?.tokens || null;
    delete applied._brandData;
    delete applied._presetData;
    rawDs = applied;

    const dtcg = buildDtcgTokens(rawDs, refData);
    const css = buildTokensCss(dtcg, rawDs);
    const masterMd = buildMasterMd(rawDs, dtcg, opts);
    const designMd = buildDesignMd(rawDs, dtcg, opts);
    const sidecar = buildImpeccableSidecar(rawDs, dtcg, opts);

    const designPath = path.join(opts.root, 'DESIGN.md');
    const designExists = fs.existsSync(designPath);
    if (!designExists || opts.force) {
      const designRefDir = path.join(opts.root, 'design-ref');
      fs.mkdirSync(designRefDir, { recursive: true });
      fs.writeFileSync(path.join(designRefDir, 'tokens.json'), JSON.stringify(dtcg, null, 2) + '\n', 'utf8');
      fs.writeFileSync(path.join(designRefDir, 'tokens.css'), css, 'utf8');
      fs.writeFileSync(path.join(designRefDir, 'MASTER.md'), masterMd, 'utf8');
      fs.writeFileSync(designPath, designMd, 'utf8');

      const impDir = path.join(opts.root, '.impeccable');
      fs.mkdirSync(impDir, { recursive: true });
      fs.writeFileSync(path.join(impDir, 'design.json'), JSON.stringify(sidecar, null, 2) + '\n', 'utf8');
      result.written.push('design-ref/tokens.json', 'design-ref/tokens.css', 'design-ref/MASTER.md', 'DESIGN.md', '.impeccable/design.json');
    } else {
      result.skipped.push(
        'DESIGN.md (already exists; pass --force to update DESIGN.md, .impeccable/design.json, and design-ref/* atomically)',
      );
    }

    const productPath = path.join(opts.root, 'PRODUCT.md');
    if (!fs.existsSync(productPath) || opts.updateProduct) {
      fs.writeFileSync(productPath, buildProductMd(rawDs, opts), 'utf8');
      result.written.push('PRODUCT.md');
    } else {
      result.skipped.push('PRODUCT.md (already exists)');
    }

    const existingRelOrNull = rel => (fs.existsSync(path.join(opts.root, rel)) ? rel : null);
    result.frontend = {
      reference_brand: opts.brand || null,
      reference_preset: opts.preset || null,
      color_mode: rawDs.color_mode || opts.colorMode || 'light',
      stack: rawDs.stack || opts.stack || null,
      design_md: existingRelOrNull('DESIGN.md'),
      design_sidecar: existingRelOrNull('.impeccable/design.json'),
      master_md: existingRelOrNull('design-ref/MASTER.md'),
      tokens_css: existingRelOrNull('design-ref/tokens.css'),
      tokens_json: existingRelOrNull('design-ref/tokens.json'),
      product_md: existingRelOrNull('PRODUCT.md'),
    };
  }

  if (opts.mode === 'arch' || opts.mode === 'fullstack') {
    const archRes = writeArchArtifacts(opts);
    result.written.push(...archRes.written);
    result.architecture = archRes.summary;
  }

  if (opts.outJson) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outJson)), { recursive: true });
    const artifactPayload = {
      _meta: {
        kind: 'prototype-decision',
        schema: 'prototype-decision/1.0',
        role: 'primary',
        alias: 'current-prototype',
      },
      ...result,
    };
    fs.writeFileSync(opts.outJson, JSON.stringify(artifactPayload, null, 2) + '\n', 'utf8');
  }

  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

try {
  main();
} catch (err) {
  process.stderr.write(`proto-commit error: ${err.message}\n`);
  process.exit(1);
}
