#!/usr/bin/env node
/**
 * Pure Node.js Quantitative Technology Stack Evaluator & TCO/Migration/Ecosystem Analyzer.
 * Ports alirezarezvani/tech-stack-evaluator Python logic to zero-dependency Node.js,
 * integrated with bundled domain heuristic baselines (desktop, scientific, agent, database, frontend, backend).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MATRICES_PATH = path.resolve(SCRIPTS_DIR, '..', 'data', 'arch', 'tech-matrices.json');

const USE_CASE_MULTIPLIERS = {
  'real-time': { performance: 1.1, scalability: 1.1 },
  enterprise: { enterprise_readiness: 1.2, documentation: 1.1 },
  startup: { developer_experience: 1.15, learning_curve: 1.1 },
  scientific: { performance: 1.2, ecosystem: 1.1 },
  desktop: { performance: 1.15, developer_experience: 1.1 },
  agent: { developer_experience: 1.1, scalability: 1.1 },
};

function loadMatrices() {
  return JSON.parse(fs.readFileSync(MATRICES_PATH, 'utf8'));
}

function normalizeWeights(defaultWeights, customWeights = {}, criteria = null) {
  const validKeys = criteria ? new Set(criteria) : new Set(Object.keys(defaultWeights));
  const customEntries = Object.entries(customWeights || {});
  for (const [k, v] of customEntries) {
    if (!validKeys.has(k)) {
      throw new Error(`Unknown weight criterion '${k}'. Allowed: ${[...validKeys].join(', ')}`);
    }
    const num = Number(v);
    if (!Number.isFinite(num) || num < 0) {
      throw new Error(`Invalid weight for '${k}': expected non-negative number`);
    }
  }
  const merged = { ...defaultWeights, ...customWeights };
  const total = Object.values(merged).reduce((a, b) => a + Number(b || 0), 0);
  if (total <= 0) {
    if (customEntries.length > 0) throw new Error('Custom weights must sum to > 0');
    return { ...defaultWeights };
  }
  const out = {};
  for (const [k, v] of Object.entries(merged)) {
    out[k] = (Number(v || 0) / total) * 100;
  }
  return out;
}

export function compareStacks({ domain, candidates, weights, useCase = '' }) {
  const matrices = loadMatrices();
  const hasCustomCandidates = Array.isArray(candidates);
  const domainData = domain && !hasCustomCandidates ? matrices.domains[domain] : (domain ? matrices.domains[domain] || null : null);
  if (domain && !hasCustomCandidates && !domainData) {
    throw new Error(`Unknown domain '${domain}'. Available: ${Object.keys(matrices.domains).join(', ')}`);
  }
  if (hasCustomCandidates && candidates.length === 0) {
    throw new Error('Candidate technologies array must not be empty');
  }
  const sourceList = candidates || domainData?.candidates || [];
  if (!sourceList.length) throw new Error('No candidate technologies supplied');

  const normWeights = normalizeWeights(matrices.default_weights, weights, matrices.criteria);
  const criteria = matrices.criteria;
  const ucLower = String(useCase || domain || '').toLowerCase();
  const activeMult = Object.entries(USE_CASE_MULTIPLIERS).find(([k]) => ucLower.includes(k))?.[1] || {};

  const evaluated = sourceList.map(item => {
    const rawScores = item.scores || {};
    const categoryScores = {};
    let weightedTotal = 0;
    for (const c of criteria) {
      const base = Number(rawScores[c]?.score ?? rawScores[c] ?? 50);
      const adj = Math.min(100, Math.max(0, base * (activeMult[c] || 1)));
      categoryScores[c] = Number(adj.toFixed(2));
      weightedTotal += adj * ((normWeights[c] || 0) / 100);
    }
    return {
      name: item.name,
      uipro_stack: item.uipro_stack || null,
      weighted_score: Number(weightedTotal.toFixed(2)),
      category_scores: categoryScores,
      best_for: item.best_for || '',
      avoid_when: item.avoid_when || '',
      spike_check: item.spike_check || '',
    };
  });

  evaluated.sort((a, b) => b.weighted_score - a.weighted_score);
  const top = evaluated[0];
  const second = evaluated[1];
  const margin = second ? Number((top.weighted_score - second.weighted_score).toFixed(2)) : top.weighted_score;

  // Compute weight sensitivity: which criteria benefit #2 over #1
  const sensitivityDrivers = [];
  if (second) {
    for (const c of criteria) {
      const diff = second.category_scores[c] - top.category_scores[c];
      if (diff > 5) {
        sensitivityDrivers.push({
          criterion: c,
          runner_up_advantage: Number(diff.toFixed(2)),
          note: `Increasing '${c}' priority narrows #1 lead (${margin} pts)`,
        });
      }
    }
  }

  return {
    schema_version: 'stack-eval-compare/1.0',
    domain: domain || 'custom',
    use_case: useCase || domain || 'general',
    normalized_weights: Object.fromEntries(Object.entries(normWeights).map(([k, v]) => [k, Number(v.toFixed(2))])),
    ranking: evaluated,
    recommendation: {
      winner: top.name,
      uipro_stack: top.uipro_stack,
      score: top.weighted_score,
      lead_margin: margin,
      confidence: margin >= 8 ? 'high' : margin >= 3 ? 'medium' : 'close-call (verify via Spike)',
      sensitivity_drivers: sensitivityDrivers,
    },
  };
}

export function calculateTco({
  technology = 'Selected Stack',
  teamSize = 5,
  years = 5,
  hourlyRate = 100,
  trainingHoursPerDev = 40,
  initialLicensing = 0,
  initialMigration = 0,
  annualLicensing = 0,
  monthlyHosting = 500,
  annualGrowthRate = 0.25,
  annualSupport = 0,
  annualMaintenanceHours = 480,
}) {
  const team = Number(teamSize);
  const yrs = Number(years);
  const host = Number(monthlyHosting);
  if (!Number.isFinite(team) || team < 1) throw new Error(`Invalid team-size '${teamSize}': expected integer >= 1`);
  if (!Number.isFinite(yrs) || yrs < 1 || yrs > 100) throw new Error(`Invalid years '${years}': expected number in 1..100`);
  if (!Number.isFinite(host) || host < 0) throw new Error(`Invalid monthly-hosting '${monthlyHosting}': expected number >= 0`);
  const initialTraining = team * trainingHoursPerDev * hourlyRate;
  const totalInitial = initialLicensing + initialMigration + initialTraining;
  const yearly = [];
  let cumulativeOps = 0;

  for (let y = 1; y <= yrs; y++) {
    const hosting = host * 12 * ((1 + annualGrowthRate) ** (y - 1));
    const maintenance = annualMaintenanceHours * hourlyRate;
    const total = annualLicensing + hosting + annualSupport + maintenance;
    cumulativeOps += total;
    yearly.push({
      year: y,
      licensing: Math.round(annualLicensing),
      hosting: Math.round(hosting),
      support: Math.round(annualSupport),
      maintenance: Math.round(maintenance),
      total: Math.round(total),
    });
  }

  return {
    schema_version: 'stack-eval-tco/1.0',
    technology,
    team_size: team,
    years: yrs,
    initial_cost: Math.round(totalInitial),
    initial_breakdown: { licensing: initialLicensing, migration: initialMigration, training: Math.round(initialTraining) },
    total_operational_cost: Math.round(cumulativeOps),
    total_tco: Math.round(totalInitial + cumulativeOps),
    yearly,
  };
}

export function assessMigration({ fromStack, toStack, loc = 50000, teamSize = 4, complexity = 'medium' }) {
  const multMap = { low: 0.7, medium: 1.0, high: 1.45 };
  if (!(complexity in multMap)) {
    throw new Error(`Invalid complexity '${complexity}': expected one of low, medium, high`);
  }
  const locNum = Number(loc);
  const teamNum = Number(teamSize);
  if (!Number.isFinite(locNum) || locNum < 0) throw new Error(`Invalid --loc '${loc}': expected number >= 0`);
  if (!Number.isFinite(teamNum) || teamNum < 1) throw new Error(`Invalid --team-size '${teamSize}': expected number >= 1`);
  const mult = multMap[complexity];
  const devMonths = Math.max(0.5, Number(((locNum / 8000) * mult).toFixed(1)));
  const calendarWeeks = Math.max(2, Math.ceil((devMonths * 4.3) / Math.max(1, teamNum * 0.75)));
  return {
    schema_version: 'stack-eval-migration/1.0',
    from: fromStack,
    to: toStack,
    loc: locNum,
    team_size: teamNum,
    complexity,
    estimated_effort_person_months: devMonths,
    estimated_calendar_weeks: calendarWeeks,
    recommended_strategy: locNum > 40000 ? 'Strangler Fig incremental seam migration' : 'Parallel feature-slice cutover',
    risk_drivers: [
      complexity === 'high' ? 'High cross-module coupling or FFI boundary rewrite' : 'Standard API/schema translation',
      'Dual-run regression verification required before retiring old modules',
    ],
  };
}

function parseWeightsArg(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('{')) return JSON.parse(trimmed);
  const out = {};
  for (const part of trimmed.split(/[;,]+/)) {
    if (!part.trim()) continue;
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) throw new Error(`Invalid --weights token '${part}': expected key=number`);
    const k = part.slice(0, eqIdx).trim();
    const v = part.slice(eqIdx + 1).trim();
    const num = Number(v);
    if (!k || v === '' || !Number.isFinite(num)) {
      throw new Error(`Invalid --weights value '${v}' for '${k}'`);
    }
    out[k] = num;
  }
  return out;
}

function requireArg(argv, idx, flag) {
  const val = argv[idx];
  if (val === undefined) throw new Error(`Missing value for option ${flag}`);
  return val;
}

function parseArgs(argv) {
  const [cmd = 'compare', ...rest] = argv;
  const opts = { cmd };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--domain' || a === '-d') opts.domain = requireArg(rest, ++i, a);
    else if (a === '--input' || a === '-i') opts.input = requireArg(rest, ++i, a);
    else if (a === '--weights' || a === '-w') opts.weights = parseWeightsArg(requireArg(rest, ++i, a));
    else if (a === '--use-case') opts.useCase = requireArg(rest, ++i, a);
    else if (a === '--from') opts.fromStack = requireArg(rest, ++i, a);
    else if (a === '--to') opts.toStack = requireArg(rest, ++i, a);
    else if (a === '--loc') opts.loc = requireArg(rest, ++i, a);
    else if (a === '--team-size' || a === '--team') opts.teamSize = requireArg(rest, ++i, a);
    else if (a === '--years') opts.years = requireArg(rest, ++i, a);
    else if (a === '--monthly-hosting') opts.monthlyHosting = requireArg(rest, ++i, a);
    else if (a === '--complexity') opts.complexity = requireArg(rest, ++i, a);
    else if (a === '--tech') opts.technology = requireArg(rest, ++i, a);
    else if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.cmd === '--help' || opts.cmd === '-h') {
    process.stdout.write(`Usage:
  node scripts/stack-eval.mjs compare --domain <desktop|scientific|agent|database|frontend|backend> [-w '{"performance":30}'|k=v] [--use-case "..."] [--json]
  node scripts/stack-eval.mjs compare --input <comparison.json> [-d <domain>] [-w k=v] [--use-case "..."] [--json]
  node scripts/stack-eval.mjs tco [--input <tco.json>] --tech "..." --team-size 5 --years 5 --monthly-hosting 500 [--json]
  node scripts/stack-eval.mjs migration --from Electron --to Tauri --loc 40000 --team-size 4 --complexity <low|medium|high> [--json]
`);
    return;
  }

  const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

  let out;
  if (opts.cmd === 'compare') {
    const fileData = opts.input ? readJson(opts.input) : {};
    const comp = fileData.comparison || fileData;
    const hasInputCandidates = Boolean(comp.technologies || comp.candidates);
    out = compareStacks({
      domain: opts.domain || comp.domain || (hasInputCandidates ? null : 'desktop'),
      candidates: comp.technologies || comp.candidates,
      weights: opts.weights || comp.weights,
      useCase: opts.useCase || comp.use_case,
    });
  } else if (opts.cmd === 'tco') {
    const fileData = opts.input ? readJson(opts.input) : {};
    out = calculateTco({ ...fileData, ...opts });
  } else if (opts.cmd === 'migration') {
    out = assessMigration(opts);
  } else {
    throw new Error(`Unknown stack-eval subcommand: ${opts.cmd}`);
  }
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}

if (process.argv[1] && path.basename(process.argv[1]) === 'stack-eval.mjs') {
  try { main(); } catch (err) { process.stderr.write(`stack-eval error: ${err.message}\n`); process.exit(1); }
}
