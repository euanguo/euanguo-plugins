#!/usr/bin/env node
/**
 * Validate token usage in UI source code (adapted from ui-ux-pro-max design-system).
 * Finds hardcoded colors/pixel/rem values that should reference semantic design tokens.
 */

const fs = require('node:fs');
const path = require('node:path');

function requireArg(argv, idx, flag) {
  const val = argv[idx];
  if (val === undefined) throw new Error(`Missing value for option ${flag}`);
  return val;
}

function parseArgs(argv) {
  const options = { dir: null, fix: false, tokensFile: null, json: false, ignore: ['node_modules', '.git', 'dist', 'build', '.next', '.evolve'] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir' || a === '-d') options.dir = requireArg(argv, ++i, a);
    else if (a === '--tokens' || a === '-t') options.tokensFile = requireArg(argv, ++i, a);
    else if (a === '--fix') options.fix = true;
    else if (a === '--json') options.json = true;
    else if (a === '--ignore' || a === '-i') options.ignore.push(requireArg(argv, ++i, a));
    else if (a === '--help' || a === '-h') options.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return options;
}

const PATTERNS = {
  hexColor: { regex: /#(?:[0-9A-Fa-f]{8}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{4}|[0-9A-Fa-f]{3})\b/g, message: 'Hardcoded hex color', suggestion: 'Use var(--color-*) token' },
  rgbColor: { regex: /rgba?\s*\([^)]+\)/gi, message: 'Hardcoded RGB color', suggestion: 'Use var(--color-*) token' },
  hslColor: { regex: /(?:hsla?|oklch)\s*\([^)]+\)/gi, message: 'Hardcoded HSL/OKLCH color', suggestion: 'Use var(--color-*) token' },
  pixelValue: { regex: /(?:^|[\s;{,])([a-zA-Z-]+)\s*:\s*['"]?(\d{2,})px/g, message: 'Hardcoded pixel value', suggestion: 'Use var(--space-*) or var(--radius-*) token' },
  remValue: { regex: /(?:^|[\s;{,])([a-zA-Z-]+)\s*:\s*['"]?(\d+\.?\d*)rem(?![^{]*\$value)/g, message: 'Hardcoded rem value', suggestion: 'Use var(--space-*) or var(--font-size-*) token' },
};

const EXTENSIONS = new Set(['.css', '.scss', '.tsx', '.jsx', '.ts', '.js', '.vue', '.svelte', '.qss']);
const SKIP_PATTERNS = [/\.min\.(css|js)$/, /tailwind\.config/, /globals\.css$/, /tokens\.(css|json)$/];

function collectFiles(dir, ignore, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!ignore.includes(entry.name)) collectFiles(full, ignore, out);
    } else if (entry.isFile() && EXTENSIONS.has(path.extname(entry.name))) {
      if (!SKIP_PATTERNS.some(re => re.test(full))) out.push(full);
    }
  }
  return out;
}

function stripBlockCommentsPreserveLines(text) {
  let out = '';
  let inBlock = false;
  let inHtml = false;
  for (let i = 0; i < text.length; i++) {
    const two = text.slice(i, i + 2);
    const four = text.slice(i, i + 4);
    if (!inBlock && !inHtml) {
      if (two === '/*') { inBlock = true; i++; continue; }
      if (four === '<!--') { inHtml = true; i += 3; continue; }
      out += text[i];
    } else if (inBlock) {
      if (two === '*/') { inBlock = false; i++; }
      else if (text[i] === '\n') out += '\n';
    } else if (inHtml) {
      if (text.slice(i, i + 3) === '-->') { inHtml = false; i += 2; }
      else if (text[i] === '\n') out += '\n';
    }
  }
  return out;
}

function scanFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = stripBlockCommentsPreserveLines(raw).split(/\r?\n/);
  const findings = [];
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//')) return;
    // Strip trailing // line comment outside url(...)
    const codePart = line.replace(/(?<!:)\/\/.*$/, '');
    for (const [type, pat] of Object.entries(PATTERNS)) {
      const matches = [...codePart.matchAll(new RegExp(pat.regex.source, pat.regex.flags))];
      if (!matches.length) continue;
      for (const m of matches) {
        if (type === 'pixelValue' || type === 'remValue') {
          const before = codePart.slice(0, m.index);
          const qIdx = before.lastIndexOf('?');
          if (qIdx !== -1 && before.indexOf(':', qIdx) === -1) continue;
        }
        const value = type === 'pixelValue' ? `${m[2]}px` : type === 'remValue' ? `${m[2]}rem` : m[0];
        if (type === 'hexColor' && ['#000', '#FFF', '#000000', '#FFFFFF'].includes(value.toUpperCase())) continue;
        findings.push({ file: filePath, line: i + 1, type, value, message: pat.message, suggestion: pat.suggestion });
      }
    }
  });
  return findings;
}

function loadColorTokenMap(targetDir, explicitTokens) {
  const candidates = [
    explicitTokens,
    path.join(targetDir, 'design-ref', 'tokens.css'),
    path.join(targetDir, '..', 'design-ref', 'tokens.css'),
    path.join(process.cwd(), 'design-ref', 'tokens.css'),
  ].filter(Boolean);
  const tokensPath = candidates.find(p => fs.existsSync(p));
  if (!tokensPath) return null;
  const map = new Map();
  const text = fs.readFileSync(tokensPath, 'utf8');
  for (const m of text.matchAll(/(--color-[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    const hex = m[2].toUpperCase();
    if (!map.has(hex)) map.set(hex, m[1]);
  }
  return { tokensPath, map };
}

function applySafeFixes(files, tokenMap) {
  let fixedCount = 0;
  for (const filePath of files) {
    // Only auto-rewrite CSS/SCSS where var(--color-*) is natively valid (never Qt .qss or JS comments)
    if (!['.css', '.scss'].includes(path.extname(filePath))) continue;
    const text = fs.readFileSync(filePath, 'utf8');
    const chunks = [];
    let i = 0;
    let changed = false;
    while (i < text.length) {
      if (text.slice(i, i + 2) === '/*') {
        const end = text.indexOf('*/', i + 2);
        const stop = end === -1 ? text.length : end + 2;
        chunks.push(text.slice(i, stop));
        i = stop;
      } else {
        const nextComment = text.indexOf('/*', i);
        const stop = nextComment === -1 ? text.length : nextComment;
        const codeSeg = text.slice(i, stop);
        const replaced = codeSeg.replace(/#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})\b/g, (full) => {
          const hex = full.length === 4 ? ('#' + full.slice(1).split('').map(c => c + c).join('')).toUpperCase() : full.toUpperCase();
          const varName = tokenMap.get(hex);
          if (varName) { fixedCount++; changed = true; return `var(${varName})`; }
          return full;
        });
        chunks.push(replaced);
        i = stop;
      }
    }
    if (changed) fs.writeFileSync(filePath, chunks.join(''), 'utf8');
  }
  return fixedCount;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.dir) {
    process.stdout.write('Usage: node scripts/validate-tokens.cjs --dir <path> [--tokens <tokens.css>] [--fix] [--json] [--ignore <dir>]\n');
    process.exit(opts.help ? 0 : 1);
  }
  const targetDir = path.resolve(opts.dir);
  if (!fs.existsSync(targetDir)) {
    process.stderr.write(`Directory not found: ${targetDir}\n`);
    process.exit(1);
  }
  const files = collectFiles(targetDir, opts.ignore);
  let fixedCount = 0;
  if (opts.fix) {
    const loaded = loadColorTokenMap(targetDir, opts.tokensFile);
    if (loaded && loaded.map.size > 0) fixedCount = applySafeFixes(files, loaded.map);
  }
  const violations = files.flatMap(scanFile);
  if (opts.json) {
    process.stdout.write(JSON.stringify({ dir: targetDir, filesScanned: files.length, ...(opts.fix ? { fixedCount } : {}), violations }, null, 2) + '\n');
  } else {
    process.stdout.write(`Scanned ${files.length} files${opts.fix ? `, auto-fixed ${fixedCount} exact token color matches` : ''}, found ${violations.length} hardcoded token violations.\n`);
    for (const v of violations.slice(0, 50)) {
      process.stdout.write(`  ${path.relative(targetDir, v.file)}:${v.line} [${v.type}] ${v.value} -> ${v.suggestion}\n`);
    }
  }
  if (violations.length > 0) process.exitCode = 2;
}

try { main(); } catch (err) { process.stderr.write(`validate-tokens error: ${err.message}\n`); process.exit(1); }
