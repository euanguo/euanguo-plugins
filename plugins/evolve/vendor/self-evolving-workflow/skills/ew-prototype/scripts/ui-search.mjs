#!/usr/bin/env node
/**
 * Unified pure Node.js UI style, brand DESIGN.md, Atlas & 23-stack search CLI.
 * Replaces ui-ux-pro-max Python search.py + design_system.py without Python dependency.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  AVAILABLE_STACKS,
  CSV_CONFIG,
  DATA_ROOT,
  generateDesignSystem,
  loadJsonCached,
  resolveBrandReference,
  resolveStylePreset,
  searchAtlas,
  searchBrandDesignMds,
  searchCsvDomain,
  searchStack,
  searchStylePresets,
} from './lib/uipro-engine.mjs';

function printHelp() {
  process.stdout.write(`Usage:
  node scripts/ui-search.mjs "<query>" [options]

Options:
  --domain, -d <domain>     Search domain: ${Object.keys(CSV_CONFIG).join(', ')}, atlas, brand, preset
  --stack, -s <stack>       Search stack guidelines: ${AVAILABLE_STACKS.join(', ')}
  --design-system, -ds      Generate full design system recommendation
  --project-name, -p <name> Project title for design system output
  --brand <slug>            Bias/resolve matching commercial brand DESIGN.md
  --preset <slug>           Bias/resolve matching style preset from awesome-design-skills
  --show-brand <slug>       Print local bundled data/design-md/<slug>/DESIGN.md
  --show-preset <slug>      Print bundled style preset details & tokens
  --variance <1..10>        Visual expressiveness dial (1=classic, 10=avant-garde)
  --motion <1..10>          Motion intensity dial (1=instant, 10=choreographed)
  --density <1..10>         Information density dial (1=airy, 10=compact)
  --dark / --light          Force dark or light color mode
  --rtl [all|full|partial|caveats]
  -n, --max-results <n>     Max results (default 5)
  --json                    JSON output (recommended for agents)
  --help, -h                Show help
`);
}

function requireArg(argv, idx, flag) {
  const val = argv[idx];
  if (val === undefined) throw new Error(`Missing value for option ${flag}`);
  return val;
}

const RTL_LEVELS = new Set(['all', 'full', 'partial', 'caveats']);

function parseArgs(argv) {
  const opts = { queryParts: [], maxResults: 5, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--design-system' || a === '-ds') opts.designSystem = true;
    else if (a === '--dark') opts.colorMode = 'dark';
    else if (a === '--light') opts.colorMode = 'light';
    else if (a === '--domain' || a === '-d') opts.domain = requireArg(argv, ++i, a);
    else if (a === '--stack' || a === '-s') opts.stack = requireArg(argv, ++i, a);
    else if (a === '--project-name' || a === '-p') opts.projectName = requireArg(argv, ++i, a);
    else if (a === '--brand') opts.brand = requireArg(argv, ++i, a);
    else if (a === '--preset') opts.preset = requireArg(argv, ++i, a);
    else if (a === '--show-brand') opts.showBrand = requireArg(argv, ++i, a);
    else if (a === '--show-preset') opts.showPreset = requireArg(argv, ++i, a);
    else if (a === '--variance') opts.variance = requireArg(argv, ++i, a);
    else if (a === '--motion') opts.motion = requireArg(argv, ++i, a);
    else if (a === '--density') opts.density = requireArg(argv, ++i, a);
    else if (a === '--max-results' || a === '-n') {
      const raw = requireArg(argv, ++i, a);
      const num = Number(raw);
      if (!Number.isInteger(num) || num < 1) throw new Error(`Invalid ${a} value '${raw}': expected integer >= 1`);
      opts.maxResults = Math.min(20, num);
    } else if (a === '--rtl') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-') && RTL_LEVELS.has(next.toLowerCase())) {
        opts.rtl = next.toLowerCase();
        i++;
      } else {
        opts.rtl = 'all';
      }
      opts.direction = 'rtl';
    } else if (!a.startsWith('-')) {
      opts.queryParts.push(a);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  opts.query = opts.queryParts.join(' ').trim();
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.showBrand) {
    if (opts.showBrand.includes('..') || /[/\\:]/.test(opts.showBrand)) {
      throw new Error(`Invalid brand slug: '${opts.showBrand}'`);
    }
    const resolved = resolveBrandReference(opts.showBrand);
    const mdPath = path.join(DATA_ROOT, 'design-md', resolved.slug, 'DESIGN.md');
    const content = fs.readFileSync(mdPath, 'utf8');
    if (opts.json) process.stdout.write(JSON.stringify({ slug: resolved.slug, path: mdPath, content }, null, 2) + '\n');
    else process.stdout.write(content);
    return;
  }

  if (opts.showPreset) {
    const found = resolveStylePreset(opts.showPreset);
    process.stdout.write(JSON.stringify(found, null, 2) + '\n');
    return;
  }

  if (!opts.query && !opts.designSystem) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  let payload;
  if (opts.designSystem) {
    payload = { design_system: generateDesignSystem(opts.query || 'modern software application', opts) };
  } else if (opts.stack) {
    const results = searchStack(opts.stack, opts.query, opts.maxResults);
    payload = { domain: 'stack', stack: opts.stack, query: opts.query, ...(results._fallback ? { fallback: true } : {}), results };
  } else if (opts.domain === 'atlas') {
    payload = { domain: 'atlas', query: opts.query, results: searchAtlas(opts.query, opts.maxResults) };
  } else if (opts.domain === 'brand') {
    const results = searchBrandDesignMds(opts.query, opts.maxResults);
    payload = { domain: 'brand', query: opts.query, ...(results._fallback ? { fallback: true } : {}), results };
  } else if (opts.domain === 'preset') {
    const results = searchStylePresets(opts.query, opts.maxResults);
    payload = { domain: 'preset', query: opts.query, ...(results._fallback ? { fallback: true } : {}), results };
  } else if (opts.domain) {
    const results = searchCsvDomain(opts.domain, opts.query, opts.maxResults, opts.rtl);
    payload = { domain: opts.domain, query: opts.query, ...(results._fallback ? { fallback: true } : {}), results };
  } else {
    const styles = searchCsvDomain('style', opts.query, Math.min(3, opts.maxResults), opts.rtl);
    const brands = searchBrandDesignMds(opts.query, Math.min(4, opts.maxResults));
    const presets = searchStylePresets(opts.query, Math.min(4, opts.maxResults));
    const atlas = searchAtlas(opts.query, Math.min(4, opts.maxResults));
    payload = {
      query: opts.query,
      styles,
      brands,
      presets,
      atlas,
    };
  }

  process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
}

try {
  main();
} catch (err) {
  process.stderr.write(`ui-search error: ${err.message}\n`);
  process.exit(1);
}
