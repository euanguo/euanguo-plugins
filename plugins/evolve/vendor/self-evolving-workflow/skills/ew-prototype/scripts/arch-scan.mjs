#!/usr/bin/env node
/**
 * Pure Node.js Project Structure, Manifest, Dependency & Layer Scanner.
 * Complements `evolve code graph` (CodeGraph symbol engine) for architecture prototyping:
 * - Parses multi-language manifests (package.json, pyproject.toml, requirements.txt, go.mod, Cargo.toml)
 * - Detects structural architectural patterns & layer hierarchy violations
 * - Finds internal module import cycles (DFS SCC) and high-coupling hotspots
 * - Outputs JSON or Mermaid diagram
 */

import fs from 'node:fs';
import path from 'node:path';

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '__pycache__', '.venv', 'venv', 'target', '.evolve', '.codegraph', 'coverage']);
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.cs']);

const LAYER_ORDER = ['presentation', 'application', 'domain', 'infrastructure'];
const LAYER_HINTS = {
  presentation: ['controller', 'controllers', 'handler', 'handlers', 'view', 'views', 'page', 'pages', 'component', 'components', 'ui', 'route', 'routes', 'cli'],
  application: ['service', 'services', 'usecase', 'usecases', 'application', 'facade', 'orchestrator', 'workflow'],
  domain: ['domain', 'entity', 'entities', 'model', 'models', 'aggregate', 'core', 'solver'],
  infrastructure: ['repository', 'repositories', 'dao', 'adapter', 'adapters', 'gateway', 'client', 'db', 'storage', 'infra', 'infrastructure'],
};

const PATTERN_SIGNATURES = {
  layered: ['controller', 'service', 'repository', 'dao', 'model', 'presentation', 'application', 'domain', 'infrastructure'],
  hexagonal: ['port', 'ports', 'adapter', 'adapters', 'domain', 'infrastructure'],
  clean: ['entity', 'entities', 'usecase', 'usecases', 'interface', 'framework'],
  modular_monolith: ['module', 'modules', 'feature', 'features', 'bounded'],
  microservices: ['services', 'gateway', 'docker-compose', 'k8s'],
  feature_based: ['features', 'components', 'pages'],
};

function scanManifests(root) {
  const stacks = [];
  const deps = { direct: {}, dev: {} };

  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      stacks.push('node');
      if (pkg.dependencies?.typescript || pkg.devDependencies?.typescript) stacks.push('typescript');
      if (pkg.dependencies?.react) stacks.push('react');
      if (pkg.dependencies?.next) stacks.push('nextjs');
      if (pkg.dependencies?.vue) stacks.push('vue');
      if (pkg.dependencies?.svelte) stacks.push('svelte');
      if (pkg.dependencies?.['@tauri-apps/api']) stacks.push('tauri');
      if (pkg.dependencies?.electron || pkg.devDependencies?.electron) stacks.push('electron');
      Object.assign(deps.direct, pkg.dependencies || {});
      Object.assign(deps.dev, pkg.devDependencies || {});
    } catch { /* ignore invalid json */ }
  }
  if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'requirements.txt'))) {
    stacks.push('python');
  }
  if (fs.existsSync(path.join(root, 'Cargo.toml'))) stacks.push('rust');
  if (fs.existsSync(path.join(root, 'go.mod'))) stacks.push('go');
  if (fs.readdirSync(root).some(f => f.endsWith('.csproj') || f.endsWith('.sln'))) stacks.push('dotnet');

  return {
    stacks: [...new Set(stacks)],
    directCount: Object.keys(deps.direct).length,
    devCount: Object.keys(deps.dev).length,
    hasCodeGraph: fs.existsSync(path.join(root, '.codegraph', 'graph.db')),
  };
}

function collectFiles(root) {
  const dirs = new Set();
  const files = [];
  function walk(dir, depth = 0) {
    if (depth > 6) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORE_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replaceAll('\\', '/');
      if (entry.isDirectory()) {
        dirs.add(rel);
        walk(full, depth + 1);
      } else if (entry.isFile() && CODE_EXTS.has(path.extname(entry.name))) {
        files.push(rel);
      }
    }
  }
  walk(root);
  return { dirs: [...dirs], files };
}

function classifyDirLayer(dirRel) {
  const parts = dirRel.toLowerCase().split('/');
  for (const layer of LAYER_ORDER) {
    if (parts.some(p => LAYER_HINTS[layer].includes(p))) return layer;
  }
  return null;
}

function parseRelativeImports(filePath, content) {
  const ext = path.extname(filePath);
  const imports = new Set();
  if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(ext)) {
    // Strip JS/TS import/export type statements so compile-time types never count as runtime cycles/violations
    const cleaned = content.replace(/^\s*(?:import|export)\s+type\b[^\n;]*[;\n]?/gm, '');
    for (const m of cleaned.matchAll(/(?:import|export)\s+(?:[\s\S]*?from\s+)?['"](\.[^'"]+)['"]|require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
      imports.add(m[1] || m[2]);
    }
  } else if (ext === '.py') {
    for (const m of content.matchAll(/^\s*from\s+(\.+[A-Za-z0-9_.]*)\s+import\b/gm)) {
      imports.add(m[1]);
    }
  }
  return [...imports];
}

function resolveImportCandidates(relDir, imp) {
  if (imp.startsWith('.') && !imp.startsWith('./') && !imp.startsWith('../')) {
    // Python relative import: `.helper`, `..core.util`, `.`
    const dotMatch = /^(\.+)(.*)$/.exec(imp);
    const level = dotMatch ? dotMatch[1].length : 1;
    const modPath = dotMatch && dotMatch[2] ? dotMatch[2].replaceAll('.', '/') : '';
    let baseDir = relDir === '.' ? '' : relDir;
    for (let up = 1; up < level; up++) {
      baseDir = baseDir ? path.posix.dirname(baseDir) : '..';
      if (baseDir === '.') baseDir = '';
    }
    const stem = modPath ? (baseDir ? `${baseDir}/${modPath}` : modPath) : baseDir;
    return [stem ? `${stem}.py` : '', stem ? `${stem}/__init__.py` : '__init__.py'].filter(Boolean);
  }
  const base = path.posix.normalize(path.posix.join(relDir, imp));
  const noJsExt = /\.(?:js|mjs|cjs|jsx)$/.test(base) ? base.replace(/\.(?:js|mjs|cjs|jsx)$/, '') : null;
  const bases = noJsExt ? [base, noJsExt] : [base];
  const out = [];
  for (const b of bases) {
    out.push(b, `${b}.ts`, `${b}.tsx`, `${b}.js`, `${b}.jsx`, `${b}.mjs`, `${b}.cjs`, `${b}/index.ts`, `${b}/index.tsx`, `${b}/index.js`);
  }
  return out;
}

function findCycles(adj) {
  const cycles = [];
  const state = new Map(); // 0/undef = unvisited, 1 = visiting, 2 = done
  const stack = [];
  const seenSig = new Set();

  function dfs(node) {
    state.set(node, 1);
    stack.push(node);
    for (const next of adj.get(node) || []) {
      const s = state.get(next);
      if (s === 1) {
        const idx = stack.indexOf(next);
        const cyc = [...stack.slice(idx), next];
        const sig = [...cyc].sort().join('->');
        if (!seenSig.has(sig)) {
          seenSig.add(sig);
          cycles.push(cyc);
        }
      } else if (!s) {
        dfs(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const node of adj.keys()) {
    if (!state.get(node)) dfs(node);
    if (cycles.length >= 15) break;
  }
  return cycles;
}

export function scanProjectArchitecture(rootDir) {
  const root = path.resolve(rootDir);
  const manifests = scanManifests(root);
  const { dirs, files } = collectFiles(root);

  // Detect patterns using exact path segment tokens (prevents 'report' matching 'port')
  const segmentSet = new Set();
  for (const rel of [...dirs, ...files]) {
    for (const seg of rel.toLowerCase().split(/[\/._-]+/)) {
      if (seg) segmentSet.add(seg);
    }
  }
  const patternScores = {};
  for (const [pat, sigs] of Object.entries(PATTERN_SIGNATURES)) {
    patternScores[pat] = sigs.reduce((sum, s) => sum + (segmentSet.has(s) ? 1 : 0), 0);
  }
  const topPattern = Object.entries(patternScores).sort((a, b) => b[1] - a[1])[0];

  // Assign layers & resolve internal directory-level adjacency graph
  const fileSet = new Set(files);
  const dirLayers = {};
  for (const d of dirs) {
    const l = classifyDirLayer(d);
    if (l) dirLayers[d] = l;
  }

  const fileAdj = new Map();
  const layerViolations = [];
  const hotspots = [];

  for (const rel of files.slice(0, 600)) {
    const full = path.join(root, rel);
    let txt = '';
    try { txt = fs.readFileSync(full, 'utf8'); } catch { continue; }
    const lineCount = txt.split(/\r?\n/).length;
    const relDir = path.posix.dirname(rel);
    const imports = parseRelativeImports(rel, txt);
    const resolvedSet = new Set();

    for (const imp of imports) {
      if (!imp.startsWith('.')) continue;
      const hit = resolveImportCandidates(relDir, imp).find(c => fileSet.has(c));
      if (hit && !resolvedSet.has(hit)) {
        resolvedSet.add(hit);
        const srcLayer = classifyDirLayer(relDir);
        const dstLayer = classifyDirLayer(path.posix.dirname(hit));
        if (srcLayer === 'domain' && (dstLayer === 'infrastructure' || dstLayer === 'presentation')) {
          layerViolations.push({ from: rel, to: hit, rule: `${srcLayer} must not depend on ${dstLayer}` });
        } else if (srcLayer === 'application' && dstLayer === 'presentation') {
          layerViolations.push({ from: rel, to: hit, rule: 'application must not depend on presentation' });
        }
      }
    }
    const resolvedTargets = [...resolvedSet];
    fileAdj.set(rel, resolvedTargets);
    if (lineCount > 450 || resolvedTargets.length >= 12) {
      hotspots.push({ file: rel, lines: lineCount, fanOut: resolvedTargets.length });
    }
  }

  const cycles = findCycles(fileAdj);
  hotspots.sort((a, b) => b.fanOut - a.fanOut || b.lines - a.lines);

  return {
    schema_version: 'arch-scan/1.0',
    root,
    manifests,
    file_count: files.length,
    scanned_files: Math.min(files.length, 600),
    truncated: files.length > 600,
    dir_count: dirs.length,
    detected_pattern: topPattern && topPattern[1] > 0 ? topPattern[0] : 'unclassified',
    pattern_scores: patternScores,
    circular_dependencies: cycles,
    layer_violations: layerViolations.slice(0, 25),
    hotspots: hotspots.slice(0, 12),
    top_dirs: dirs.slice(0, 12),
    evolve_code_hint: manifests.hasCodeGraph
      ? 'CodeGraph detected (.codegraph/graph.db): use `evolve code graph <symbol>` for deeper call-chain tracing.'
      : 'No .codegraph index yet: run `evolve code build` for AST-level caller/callee tracing.',
  };
}

function escapeMermaid(s) {
  return String(s ?? '').replaceAll('"', "'").replaceAll('[', '(').replaceAll(']', ')');
}

function renderMermaid(report) {
  const lines = ['flowchart LR', `  %% Detected pattern: ${escapeMermaid(report.detected_pattern)} (files: ${report.file_count})`];
  const topHotspots = report.hotspots.slice(0, 8);
  if (topHotspots.length > 0) {
    topHotspots.forEach((h, i) => {
      lines.push(`  M${i}["${escapeMermaid(h.file)} (${h.lines}L, fanOut=${h.fanOut})"]`);
    });
  } else {
    (report.top_dirs || []).slice(0, 8).forEach((d, i) => {
      lines.push(`  D${i}["${escapeMermaid(d)}/"]`);
    });
  }
  return lines.join('\n') + '\n';
}

function requireArg(argv, idx, flag) {
  const val = argv[idx];
  if (val === undefined) throw new Error(`Missing value for option ${flag}`);
  return val;
}

function main() {
  const args = process.argv.slice(2);
  let dir = process.cwd();
  let format = 'json';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dir' || args[i] === '-d') dir = requireArg(args, ++i, args[i]);
    else if (args[i] === '--format' || args[i] === '-f') format = requireArg(args, ++i, args[i]);
    else if (args[i] === '--help' || args[i] === '-h') {
      process.stdout.write('Usage: node scripts/arch-scan.mjs --dir <path> [--format json|mermaid]\n');
      return;
    } else {
      throw new Error(`Unknown option: ${args[i]}`);
    }
  }
  if (format !== 'json' && format !== 'mermaid') {
    throw new Error(`Invalid --format '${format}': expected json or mermaid`);
  }
  const report = scanProjectArchitecture(dir);
  if (format === 'mermaid') process.stdout.write(renderMermaid(report));
  else process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

if (process.argv[1] && path.basename(process.argv[1]) === 'arch-scan.mjs') {
  try { main(); } catch (err) { process.stderr.write(`arch-scan error: ${err.message}\n`); process.exit(1); }
}
