#!/usr/bin/env node
/**
 * Self-contained HTML preview generator for prototype design systems & ?variant= token boards.
 * Pure Node.js, zero external CDN dependencies (safe for offline/sandbox review).
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  applyBrandAndPresetToDesignSystem,
  generateDesignSystem,
  readJsonStripped,
  sanitizeCssFontFamily,
  sanitizeCssValue,
} from './lib/uipro-engine.mjs';

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function requireArg(argv, idx, flag) {
  const val = argv[idx];
  if (val === undefined) throw new Error(`Missing value for option ${flag}`);
  return val;
}

const RTL_LEVELS = new Set(['all', 'full', 'partial', 'caveats']);

function parseArgs(argv) {
  const opts = { queryParts: [], out: null, fromJson: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' || a === '-o') opts.out = requireArg(argv, ++i, a);
    else if (a === '--from-json') opts.fromJson = requireArg(argv, ++i, a);
    else if (a === '--project-name' || a === '-p') opts.projectName = requireArg(argv, ++i, a);
    else if (a === '--brand') opts.brand = requireArg(argv, ++i, a);
    else if (a === '--preset') opts.preset = requireArg(argv, ++i, a);
    else if (a === '--stack' || a === '-s') opts.stack = requireArg(argv, ++i, a);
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
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (!a.startsWith('-')) opts.queryParts.push(a);
    else throw new Error(`Unknown option: ${a}`);
  }
  opts.query = opts.queryParts.join(' ').trim();
  return opts;
}

export function renderPreviewHtml(ds) {
  const c = ds.colors || {};
  const cssBg = sanitizeCssValue(c.background, '#F8FAFC');
  const cssFg = sanitizeCssValue(c.foreground, '#0F172A');
  const cssCard = sanitizeCssValue(c.card, '#FFFFFF');
  const cssCardFg = sanitizeCssValue(c.card_foreground || c.foreground, '#0F172A');
  const cssMuted = sanitizeCssValue(c.muted, '#E2E8F0');
  const cssMutedFg = sanitizeCssValue(c.muted_foreground, '#334155');
  const cssBorder = sanitizeCssValue(c.border, '#CBD5E1');
  const cssPrimary = sanitizeCssValue(c.primary, '#2563EB');
  const cssOnPrimary = sanitizeCssValue(c.on_primary, '#FFFFFF');
  const cssAccent = sanitizeCssValue(c.accent, '#EA580C');
  const cssOnAccent = sanitizeCssValue(c.on_accent, '#FFFFFF');
  const cssFontHeading = sanitizeCssFontFamily(ds.typography?.heading, 'system-ui');
  const cssFontBody = sanitizeCssFontFamily(ds.typography?.body, 'system-ui');

  const swatches = [
    ['Primary', cssPrimary, cssOnPrimary],
    ['Secondary', sanitizeCssValue(c.secondary, cssPrimary), sanitizeCssValue(c.on_secondary, cssOnPrimary)],
    ['Accent / CTA', cssAccent, cssOnAccent],
    ['Background', cssBg, cssFg],
    ['Card', cssCard, cssCardFg],
    ['Muted', cssMuted, cssMutedFg],
    ['Destructive', sanitizeCssValue(c.destructive, '#DC2626'), sanitizeCssValue(c.on_destructive, '#FFFFFF')],
  ].filter(([, hex]) => hex);

  return `<!doctype html>
<html lang="${esc(ds.lang || 'en')}" dir="${esc(ds.direction || 'ltr')}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(ds.project_name)} — Prototype Design System Preview</title>
<style>
  :root {
    --bg: ${cssBg};
    --fg: ${cssFg};
    --card: ${cssCard};
    --card-fg: ${cssCardFg};
    --muted: ${cssMuted};
    --muted-fg: ${cssMutedFg};
    --border: ${cssBorder};
    --primary: ${cssPrimary};
    --on-primary: ${cssOnPrimary};
    --accent: ${cssAccent};
    --on-accent: ${cssOnAccent};
    --font-heading: ${cssFontHeading}, system-ui, sans-serif;
    --font-body: ${cssFontBody}, system-ui, sans-serif;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: var(--font-body); background: var(--bg); color: var(--fg); line-height: 1.55; padding: 32px 24px; }
  .shell { max-width: 1080px; margin: 0 auto; display: grid; gap: 24px; }
  .card { background: var(--card); color: var(--card-fg); border: 1px solid var(--border); border-radius: 12px; padding: 20px 24px; }
  h1, h2, h3 { font-family: var(--font-heading); margin: 0 0 12px; line-height: 1.2; }
  .meta { color: var(--muted-fg); font-size: 0.9rem; display: flex; flex-wrap: wrap; gap: 12px; }
  .pill { background: var(--muted); color: var(--muted-fg); border-radius: 999px; padding: 3px 10px; font-size: 0.8rem; }
  .swatches { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; }
  .swatch { border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
  .swatch-box { height: 58px; display: flex; align-items: end; padding: 8px; font-weight: 600; font-size: 0.82rem; }
  .swatch-label { padding: 8px 10px; font-size: 0.8rem; background: var(--card); }
  .actions { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 12px; }
  .btn-primary { background: var(--primary); color: var(--on-primary); border: none; border-radius: 8px; padding: 10px 18px; font-weight: 600; cursor: pointer; }
  .btn-accent { background: var(--accent); color: var(--on-accent); border: none; border-radius: 8px; padding: 10px 18px; font-weight: 600; cursor: pointer; }
  .btn-ghost { background: transparent; color: var(--fg); border: 1px solid var(--border); border-radius: 8px; padding: 10px 18px; cursor: pointer; }
  table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); }
</style>
</head>
<body>
  <main class="shell">
    <section class="card">
      <h1>${esc(ds.project_name)}</h1>
      <div class="meta">
        <span class="pill">Category: ${esc(ds.category)}</span>
        <span class="pill">Style: ${esc(ds.style?.name)}</span>
        <span class="pill">Mode: ${esc(ds.color_mode)}</span>
        <span class="pill">Heading: ${esc(ds.typography?.heading)}</span>
        <span class="pill">Body: ${esc(ds.typography?.body)}</span>
      </div>
      <div class="actions">
        <button class="btn-primary">Primary Action</button>
        <button class="btn-accent">Accent CTA</button>
        <button class="btn-ghost">Secondary Action</button>
      </div>
    </section>

    <section class="card">
      <h2>Palette &amp; Contrast Tokens</h2>
      <div class="swatches">
        ${swatches.map(([label, hex, fg]) => `
        <div class="swatch">
          <div class="swatch-box" style="background:${esc(hex)};color:${esc(fg || '#000')}">${esc(hex)}</div>
          <div class="swatch-label">${esc(label)}</div>
        </div>`).join('')}
      </div>
    </section>

    <section class="card">
      <h2>Commercial Brands &amp; Style Presets Matched</h2>
      <table>
        <thead><tr><th>Source</th><th>Name / Slug</th><th>Notes</th></tr></thead>
        <tbody>
          ${(ds.references?.commercial_brands || []).map(b => `<tr><td>awesome-design-md</td><td><code>${esc(b.slug)}</code></td><td>${esc(String(b.description || '').slice(0, 140))}</td></tr>`).join('')}
          ${(ds.references?.style_presets || []).map(p => `<tr><td>style-preset</td><td><code>${esc(p.slug)}</code></td><td>${esc(String(p.description || '').slice(0, 140))}</td></tr>`).join('')}
        </tbody>
      </table>
    </section>
  </main>
</body>
</html>
`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || (!opts.fromJson && !opts.query)) {
    process.stdout.write(`Usage:
  node scripts/proto-preview.mjs "<query>" --out <preview.html> [options]
  node scripts/proto-preview.mjs --from-json <design-system.json> --out <preview.html> [options]

Options:
  --out, -o <path>            Output HTML file path (default: prototype-preview.html)
  --from-json <path>          Load pre-computed ui-search --design-system JSON
  --project-name, -p <name>   Override preview project title
  --brand <slug>              Apply commercial brand palette and typography
  --preset <slug>             Apply bundled style preset palette and typography
  --stack, -s <stack>         Attach UI stack guidelines context
  --variance <1..10>          Visual expressiveness dial
  --motion <1..10>            Motion intensity dial
  --density <1..10>           Information density dial
  --rtl [all|full|partial|caveats]  Render RTL direction preview
  --dark / --light            Force dark or light polarity
`);
    return;
  }
  let ds;
  if (opts.fromJson) {
    const parsed = readJsonStripped(opts.fromJson);
    ds = parsed.design_system || parsed;
    if (opts.brand || opts.preset || opts.colorMode) {
      ds = applyBrandAndPresetToDesignSystem(ds, { brand: opts.brand, preset: opts.preset, colorMode: opts.colorMode || null });
    }
    if (opts.direction) ds.direction = opts.direction;
    if (opts.projectName) ds.project_name = opts.projectName;
  } else {
    ds = generateDesignSystem(opts.query, opts);
  }
  const html = renderPreviewHtml(ds);
  const outPath = opts.out || 'prototype-preview.html';
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, html, 'utf8');
  process.stdout.write(JSON.stringify({ ok: true, out: path.resolve(outPath), style: ds.style?.id, color_mode: ds.color_mode, direction: ds.direction }, null, 2) + '\n');
}

if (process.argv[1] && path.basename(process.argv[1]) === 'proto-preview.mjs') {
  try { main(); } catch (err) { process.stderr.write(`proto-preview error: ${err.message}\n`); process.exit(1); }
}
