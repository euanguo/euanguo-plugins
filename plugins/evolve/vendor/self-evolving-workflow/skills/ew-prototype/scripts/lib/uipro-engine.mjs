/**
 * Pure Node.js BM25 search & UI/Design-System synthesis engine.
 * Zero external npm or Python dependencies. Uses Node.js >= 22 built-ins only.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const SKILL_ROOT = path.resolve(LIB_DIR, '..', '..');
export const DATA_ROOT = path.join(SKILL_ROOT, 'data');
export const UIPRO_DIR = path.join(DATA_ROOT, 'uipro');

export const CSV_CONFIG = {
  style: {
    file: 'styles.csv',
    searchCols: ['Style ID', 'Style Category', 'Aliases', 'Keywords', 'Best For', 'Type', 'AI Prompt Keywords'],
    outputCols: [
      'Style ID', 'Style Category', 'Aliases', 'Status', 'Parent Style ID', 'Preferred Mode', 'Type',
      'Keywords', 'Primary Colors', 'Effects & Animation', 'Best For', 'Do Not Use For',
      'Light Mode ✓', 'Dark Mode ✓', 'Performance', 'Accessibility', 'Framework Compatibility',
      'Complexity', 'AI Prompt Keywords', 'CSS/Technical Keywords', 'Implementation Checklist',
      'Design System Variables', 'rtl_level',
    ],
  },
  color: {
    file: 'colors.csv',
    searchCols: ['Product Type', 'Notes'],
    outputCols: [
      'Product Type', 'Primary', 'On Primary', 'Secondary', 'On Secondary', 'Accent', 'On Accent',
      'Background', 'Foreground', 'Card', 'Card Foreground', 'Muted', 'Muted Foreground', 'Border',
      'Destructive', 'On Destructive', 'Ring', 'Notes',
    ],
  },
  chart: {
    file: 'charts.csv',
    searchCols: ['Data Type', 'Keywords', 'Best Chart Type', 'When to Use', 'When NOT to Use', 'Accessibility Notes'],
    outputCols: [
      'Data Type', 'Keywords', 'Best Chart Type', 'Secondary Options', 'When to Use', 'When NOT to Use',
      'Data Volume Threshold', 'Color Guidance', 'Accessibility Grade', 'Accessibility Risk',
      'Accessibility Notes', 'A11y Fallback', 'Library Recommendation', 'Interactive Level',
    ],
  },
  landing: {
    file: 'landing.csv',
    searchCols: ['Pattern ID', 'Pattern Name', 'Aliases', 'Keywords', 'Conversion Optimization', 'Section Order'],
    outputCols: ['Pattern ID', 'Pattern Name', 'Aliases', 'Keywords', 'Section Order', 'Primary CTA Placement', 'Color Strategy', 'Conversion Optimization'],
  },
  product: {
    file: 'products.csv',
    searchCols: ['Product Type', 'Keywords', 'Primary Style Recommendation', 'Key Considerations'],
    outputCols: [
      'Product Type', 'Keywords', 'Primary Style Recommendation', 'Secondary Styles',
      'Landing Page Pattern', 'Dashboard Style (if applicable)', 'Color Palette Focus', 'Key Considerations', 'rtl_level',
    ],
  },
  ux: {
    file: 'ux-guidelines.csv',
    searchCols: ['Category', 'Issue', 'Description', 'Platform'],
    outputCols: ['Category', 'Issue', 'Platform', 'Description', 'Do', "Don't", 'Code Example Good', 'Code Example Bad', 'Severity'],
  },
  typography: {
    file: 'typography.csv',
    searchCols: ['Font Pairing Name', 'Category', 'Mood/Style Keywords', 'Best For', 'Heading Font', 'Body Font'],
    outputCols: ['Font Pairing Name', 'Category', 'Heading Font', 'Body Font', 'Mood/Style Keywords', 'Best For', 'Google Fonts URL', 'CSS Import', 'Tailwind Config', 'Notes'],
  },
  icons: {
    file: 'icons.csv',
    searchCols: ['Category', 'Icon Name', 'Keywords', 'Best For', 'Library'],
    outputCols: ['Category', 'Icon Name', 'Keywords', 'Library', 'Import Code', 'Usage', 'Best For', 'Style', 'Semantic Role', 'Allowed Contexts'],
  },
  gsap: {
    file: 'motion.csv',
    searchCols: ['Category', 'Intensity Tier', 'Keywords', 'Trigger'],
    outputCols: ['Category', 'Intensity Tier', 'Trigger', 'Duration', 'Easing', 'GSAP Snippet', 'Framework Notes', 'Do', "Don't", 'Performance Notes'],
  },
  react: {
    file: 'react-performance.csv',
    searchCols: ['Category', 'Issue', 'Keywords', 'Description'],
    outputCols: ['Category', 'Issue', 'Platform', 'Description', 'Do', "Don't", 'Code Example Good', 'Code Example Bad', 'Severity'],
  },
  web: {
    file: 'app-interface.csv',
    searchCols: ['Category', 'Issue', 'Keywords', 'Description'],
    outputCols: ['Category', 'Issue', 'Platform', 'Description', 'Do', "Don't", 'Code Example Good', 'Code Example Bad', 'Severity'],
  },
  'google-fonts': {
    file: 'google-fonts.csv',
    searchCols: ['Family', 'Category', 'Stroke', 'Classifications', 'Keywords', 'Subsets', 'Designers'],
    outputCols: ['Family', 'Category', 'Stroke', 'Classifications', 'Styles', 'Variable Axes', 'Subsets', 'Designers', 'Popularity Rank', 'Google Fonts URL'],
  },
  reasoning: {
    file: 'ui-reasoning.csv',
    searchCols: ['UI_Category', 'Recommended_Pattern', 'Style_Priority', 'Color_Mood', 'Typography_Mood'],
    outputCols: ['UI_Category', 'Recommended_Pattern', 'Style_Priority', 'Color_Mood', 'Typography_Mood', 'Key_Effects', 'Decision_Rules', 'Anti_Patterns', 'Severity', 'Reasoning', 'Confidence'],
  },
};

export const AVAILABLE_STACKS = [
  'react', 'nextjs', 'vue', 'svelte', 'astro', 'swiftui', 'react-native', 'flutter',
  'nuxtjs', 'nuxt-ui', 'html-tailwind', 'shadcn', 'jetpack-compose', 'threejs',
  'angular', 'laravel', 'javafx', 'wpf', 'winui', 'avalonia', 'uno', 'uwp', 'pyside6-qss',
];

const STACK_OUTPUT_COLS = [
  'Category', 'Guideline', 'Description', 'Do', "Don't",
  'Code Good', 'Code Bad', 'Severity', 'Docs URL', 'Applies To', 'Status', 'Verified At',
];
const STACK_SEARCH_COLS = ['Category', 'Guideline', 'Description', 'Do', "Don't", 'Code Good', 'Code Bad'];

const CONDITION_SIGNALS = {
  if_booking: ['booking', 'appointment', 'calendar'],
  if_boutique: ['boutique'],
  if_casual: ['casual', 'playful'],
  if_checkout: ['checkout', 'payment', 'purchase'],
  if_children: ['child', 'children', 'kids'],
  if_collaboration: ['collaboration', 'multiplayer', 'co-edit'],
  if_competitive: ['competitive', 'leaderboard'],
  if_content_focused: ['content', 'article', 'reading', 'documentation'],
  if_conversion_focused: ['conversion', 'sales', 'signup', 'purchase'],
  if_creative_field: ['creative', 'artist', 'portfolio'],
  if_crop_focused: ['crop', 'farm', 'agriculture'],
  if_dashboard: ['dashboard', 'operations', 'monitoring'],
  if_data_heavy: ['data heavy', 'data-heavy', 'analytics', 'large dataset'],
  if_delivery: ['delivery', 'courier', 'shipping'],
  if_discovery_focused: ['discover', 'discovery', 'browse', 'directory'],
  if_engagement_metric: ['engagement', 'retention', 'contribution'],
  if_experience_focused: ['experience', 'immersive', 'journey'],
  if_gamification: ['gamification', 'badges', 'streak'],
  if_health: ['health', 'medical', 'patient'],
  if_hero_needed: ['hero', 'showcase', 'launch'],
  if_large_dataset: ['large dataset', 'thousands', 'millions'],
  if_light_mode_needed: ['light mode', 'light theme'],
  if_low_performance: ['low performance', 'low-end', 'slow device'],
  if_luxury: ['luxury', 'premium', 'high-end'],
  if_medication: ['medication', 'medicine', 'prescription'],
  if_meditation: ['meditation', 'breathing', 'mindfulness'],
  if_minimal_portfolio: ['minimal portfolio', 'simple portfolio'],
  if_mobile: ['mobile', 'phone', 'tablet', 'ios', 'android'],
  if_personalized: ['personalized', 'personalised', 'recommendation'],
  if_pre_launch: ['pre-launch', 'prelaunch', 'coming soon', 'waitlist'],
  if_salary_focused: ['salary', 'compensation', 'pay range'],
  if_team_collaboration: ['team collaboration', 'team workspace'],
  if_trust_needed: ['trust', 'secure', 'verified', 'authority'],
  if_ux_focused: ['ux', 'usability', 'accessibility', 'accessible'],
  if_video_ready: ['video ready', 'product video', 'demo video'],
};

// RFC-4180 CSV parser handling embedded quotes and multiline cells
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const clean = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length === 0) return [];
  const header = rows[0].map(h => h.trim());
  const records = [];
  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    if (cols.length === 1 && cols[0] === '') continue;
    const obj = {};
    for (let c = 0; c < header.length; c++) {
      obj[header[c]] = cols[c] ?? '';
    }
    records.push(obj);
  }
  return records;
}

export function tokenize(text) {
  const lower = String(text ?? '').toLowerCase();
  const latin = lower.replace(/[^\p{L}\p{N}-]+/gu, ' ').split(/\s+/).filter(w => w.length >= 2);
  // Extract CJK unigrams & bigrams so Chinese queries match bilingual indexes cleanly
  const cjk = [];
  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length; i++) {
      cjk.push(run[i]);
      if (i + 1 < run.length) cjk.push(run.slice(i, i + 2));
    }
  }
  return [...latin, ...cjk];
}

export class BM25 {
  constructor(k1 = 1.5, b = 0.75) {
    this.k1 = k1;
    this.b = b;
    this.docs = [];
    this.docLengths = [];
    this.avgdl = 0;
    this.df = new Map();
    this.idf = new Map();
  }

  fit(documents) {
    this.docs = documents.map(tokenize);
    this.docLengths = this.docs.map(d => d.length);
    const n = this.docs.length;
    if (n === 0) return;
    this.avgdl = this.docLengths.reduce((a, b) => a + b, 0) / n;
    this.df.clear();
    for (const tokens of this.docs) {
      for (const t of new Set(tokens)) {
        this.df.set(t, (this.df.get(t) || 0) + 1);
      }
    }
    this.idf.clear();
    for (const [term, freq] of this.df.entries()) {
      this.idf.set(term, Math.log((n - freq + 0.5) / (freq + 0.5) + 1));
    }
  }

  score(query) {
    const qTokens = tokenize(query);
    if (qTokens.length === 0) return this.docs.map((_, i) => [i, 0]);
    const scores = [];
    for (let i = 0; i < this.docs.length; i++) {
      const doc = this.docs[i];
      const len = this.docLengths[i] || 1;
      const tf = new Map();
      for (const t of doc) tf.set(t, (tf.get(t) || 0) + 1);
      let s = 0;
      for (const qt of qTokens) {
        const idf = this.idf.get(qt);
        if (!idf) continue;
        const f = tf.get(qt) || 0;
        if (!f) continue;
        s += idf * ((f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * len) / (this.avgdl || 1))));
      }
      scores.push([i, s]);
    }
    scores.sort((a, b) => b[1] - a[1]);
    return scores;
  }
}

const csvCache = new Map();
export function loadUiproCsv(relPath) {
  if (csvCache.has(relPath)) return csvCache.get(relPath);
  const full = path.join(UIPRO_DIR, relPath);
  if (!fs.existsSync(full)) return [];
  const parsed = parseCsv(fs.readFileSync(full, 'utf8'));
  csvCache.set(relPath, parsed);
  return parsed;
}

export function readJsonStripped(absPath) {
  const raw = fs.readFileSync(absPath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

const jsonCache = new Map();
export function loadJsonCached(absPath) {
  if (jsonCache.has(absPath)) return jsonCache.get(absPath);
  if (!fs.existsSync(absPath)) return null;
  const parsed = readJsonStripped(absPath);
  jsonCache.set(absPath, parsed);
  return parsed;
}

function projectRow(row, outputCols) {
  const out = {};
  for (const col of outputCols) {
    if (col in row) out[col] = row[col];
  }
  return out;
}

export function searchCsvDomain(domain, query, maxResults = 5, rtlFilter = null) {
  const cfg = CSV_CONFIG[domain];
  if (!cfg) throw new Error(`Unknown uipro domain: ${domain}`);
  let rows = loadUiproCsv(cfg.file);
  if (domain === 'style') {
    rows = rows.filter(r => !r.Status || r.Status === 'active' || r.Status === 'supplemental');
  }
  if (rtlFilter && rtlFilter !== 'all' && (domain === 'style' || domain === 'product')) {
    rows = rows.filter(r => (r.rtl_level || '').toLowerCase() === rtlFilter.toLowerCase());
  }
  const docs = rows.map(r => cfg.searchCols.map(c => r[c] || '').join(' '));
  const bm25 = new BM25();
  bm25.fit(docs);
  const ranked = bm25.score(query);
  const hits = ranked.filter(([, s]) => s > 0).slice(0, maxResults);
  if (hits.length === 0) {
    const out = rows.slice(0, Math.min(maxResults, rows.length)).map(r => projectRow(r, cfg.outputCols));
    Object.defineProperty(out, '_fallback', { value: true });
    return out;
  }
  return hits.map(([idx]) => projectRow(rows[idx], cfg.outputCols));
}

export function resolveUiStack(rawStack) {
  if (!rawStack) return null;
  const norm = String(rawStack).toLowerCase().trim();
  if (AVAILABLE_STACKS.includes(norm)) return norm;
  const aliasRules = [
    [/shadcn/i, 'shadcn'],
    [/nextjs|next\.js/i, 'nextjs'],
    [/nuxt-ui/i, 'nuxt-ui'],
    [/nuxt/i, 'nuxtjs'],
    [/react-native|expo/i, 'react-native'],
    [/react|tauri|electron/i, 'react'],
    [/svelte/i, 'svelte'],
    [/vue/i, 'vue'],
    [/astro/i, 'astro'],
    [/angular/i, 'angular'],
    [/flutter/i, 'flutter'],
    [/swiftui/i, 'swiftui'],
    [/compose/i, 'jetpack-compose'],
    [/pyside|qt/i, 'pyside6-qss'],
    [/winui/i, 'winui'],
    [/wpf/i, 'wpf'],
    [/avalonia/i, 'avalonia'],
    [/uno/i, 'uno'],
    [/uwp/i, 'uwp'],
    [/javafx/i, 'javafx'],
    [/three/i, 'threejs'],
    [/tailwind/i, 'html-tailwind'],
    [/laravel/i, 'laravel'],
  ];
  for (const [re, target] of aliasRules) {
    if (re.test(norm)) return target;
  }
  return null;
}

export function searchStack(stackName, query, maxResults = 5) {
  const resolved = resolveUiStack(stackName);
  if (!resolved) {
    throw new Error(`Unknown stack '${stackName}'. Available: ${AVAILABLE_STACKS.join(', ')}`);
  }
  const rows = loadUiproCsv(path.join('stacks', `${resolved}.csv`));
  const docs = rows.map(r => STACK_SEARCH_COLS.map(c => r[c] || '').join(' '));
  const bm25 = new BM25();
  bm25.fit(docs);
  const ranked = bm25.score(query);
  const hits = ranked.filter(([, s]) => s > 0).slice(0, maxResults);
  const chosen = hits.length > 0 ? hits.map(([i]) => rows[i]) : rows.slice(0, maxResults);
  const out = chosen.map(r => projectRow(r, STACK_OUTPUT_COLS));
  if (hits.length === 0) Object.defineProperty(out, '_fallback', { value: true });
  return out;
}

function flattenText(val) {
  if (!val) return [];
  if (typeof val === 'string') return [val];
  if (Array.isArray(val)) return val.flatMap(flattenText);
  if (typeof val === 'object') return Object.values(val).flatMap(flattenText);
  return [String(val)];
}

export function searchAtlas(query, maxResults = 5) {
  const atlas = loadJsonCached(path.join(DATA_ROOT, 'atlas-index.json'));
  if (!atlas || !Array.isArray(atlas.styles)) return [];
  const docs = atlas.styles.map(s => [
    s.id,
    ...flattenText(s.name),
    s.category,
    ...flattenText(s.aliases),
    ...flattenText(s.keywords),
    ...flattenText(s.visual_cues),
    ...flattenText(s.best_for),
  ].filter(Boolean).join(' '));
  const bm25 = new BM25();
  bm25.fit(docs);
  return bm25.score(query).filter(([, s]) => s > 0).slice(0, maxResults).map(([i]) => atlas.styles[i]);
}

export function resolveBrandReference(rawSlug) {
  const idx = loadJsonCached(path.join(DATA_ROOT, 'design-md', 'index.json')) || [];
  const norm = String(rawSlug || '').trim().toLowerCase();
  const found = idx.find(b => b.slug.toLowerCase() === norm || String(b.name || '').toLowerCase() === norm);
  if (!found) {
    const suggestions = idx.filter(b => b.slug.toLowerCase().includes(norm)).map(b => b.slug).slice(0, 8);
    throw new Error(`Brand DESIGN.md not found: '${rawSlug}'. Suggestions: ${suggestions.join(', ') || 'run ui-search --domain brand'}`);
  }
  return found;
}

export function resolveStylePreset(rawSlug) {
  const presets = loadJsonCached(path.join(DATA_ROOT, 'style-presets.json')) || [];
  const norm = String(rawSlug || '').trim().toLowerCase();
  const found = presets.find(p => p.slug.toLowerCase() === norm || String(p.name || '').toLowerCase() === norm);
  if (!found) {
    const suggestions = presets.filter(p => p.slug.toLowerCase().includes(norm)).map(p => p.slug).slice(0, 8);
    throw new Error(`Style preset not found: '${rawSlug}'. Suggestions: ${suggestions.join(', ') || 'run ui-search --domain preset'}`);
  }
  return found;
}

export function searchBrandDesignMds(query, maxResults = 5) {
  const idx = loadJsonCached(path.join(DATA_ROOT, 'design-md', 'index.json')) || [];
  const docs = idx.map(b => [b.slug, b.name, b.description, ...(b.fonts || [])].filter(Boolean).join(' '));
  const bm25 = new BM25();
  bm25.fit(docs);
  const ranked = bm25.score(query).filter(([, s]) => s > 0).slice(0, maxResults);
  if (ranked.length > 0) return ranked.map(([i]) => idx[i]);
  const out = idx.slice(0, maxResults);
  Object.defineProperty(out, '_fallback', { value: true });
  return out;
}

export function searchStylePresets(query, maxResults = 5) {
  const presets = loadJsonCached(path.join(DATA_ROOT, 'style-presets.json')) || [];
  const docs = presets.map(p => [p.slug, p.name, p.description, p.brand, p.foundations, p.overview].filter(Boolean).join(' '));
  const bm25 = new BM25();
  bm25.fit(docs);
  const ranked = bm25.score(query).filter(([, s]) => s > 0).slice(0, maxResults);
  if (ranked.length > 0) return ranked.map(([i]) => presets[i]);
  const out = presets.slice(0, maxResults);
  Object.defineProperty(out, '_fallback', { value: true });
  return out;
}

// ---------- WCAG Contrast & Color Helpers ----------

export function normalizeHex(raw, backdropHex = '#FFFFFF') {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  const hexM = /^#?([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
  if (hexM) {
    let v = hexM[1];
    if (v.length === 3 || v.length === 4) {
      v = v.slice(0, 3).split('').map(c => c + c).join('');
    } else if (v.length === 8) {
      v = v.slice(0, 6);
    }
    return '#' + v.toUpperCase();
  }
  const rgbM = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(s);
  if (rgbM) {
    const clampByte = n => Math.max(0, Math.min(255, Math.round(Number(n))));
    let r = clampByte(rgbM[1]);
    let g = clampByte(rgbM[2]);
    let b = clampByte(rgbM[3]);
    if (rgbM[4] !== undefined) {
      let a = rgbM[4].endsWith('%') ? parseFloat(rgbM[4]) / 100 : parseFloat(rgbM[4]);
      a = Math.max(0, Math.min(1, Number.isFinite(a) ? a : 1));
      const bg = hexToRgb(normalizeHex(backdropHex) || '#FFFFFF') || [255, 255, 255];
      r = Math.round(r * a + bg[0] * (1 - a));
      g = Math.round(g * a + bg[1] * (1 - a));
      b = Math.round(b * a + bg[2] * (1 - a));
    }
    return '#' + [r, g, b].map(c => c.toString(16).padStart(2, '0')).join('').toUpperCase();
  }
  return null;
}

export function hexToRgb(hex) {
  const n = normalizeHex(hex);
  if (!n) return null;
  return [
    parseInt(n.slice(1, 3), 16),
    parseInt(n.slice(3, 5), 16),
    parseInt(n.slice(5, 7), 16),
  ];
}

export function relativeLuminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const lin = rgb.map(v => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

export function contrastRatio(hexA, hexB) {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  if (lumA === null || lumB === null) return null;
  const hi = Math.max(lumA, lumB);
  const lo = Math.min(lumA, lumB);
  return (hi + 0.05) / (lo + 0.05);
}

export function pickReadableForeground(bgHex, preferredHex = null, minRatio = 4.5) {
  const bg = normalizeHex(bgHex);
  if (!bg) return normalizeHex(preferredHex) || '#0F172A';
  const cand = normalizeHex(preferredHex, bg);
  if (cand && (contrastRatio(bg, cand) || 0) >= minRatio) return cand;
  const options = ['#FFFFFF', '#0F172A', '#000000'];
  let best = options[0];
  let bestRatio = contrastRatio(bg, best) || 0;
  for (const opt of options.slice(1)) {
    const r = contrastRatio(bg, opt) || 0;
    if (r > bestRatio) {
      bestRatio = r;
      best = opt;
    }
  }
  if (bestRatio >= minRatio) return best;
  return adjustColorForContrast(bg, best, minRatio);
}

export function pickReadableAgainstAll(surfaceHexes, preferredHex = null, minRatio = 4.5) {
  const validBgs = surfaceHexes.map(h => normalizeHex(h)).filter(Boolean);
  if (validBgs.length === 0) return normalizeHex(preferredHex) || '#334155';
  const minContrast = fg => Math.min(...validBgs.map(bg => contrastRatio(bg, fg) || 0));
  const candidates = [
    preferredHex && normalizeHex(preferredHex, validBgs[0]),
    '#CBD5E1', '#E2E8F0', '#F1F5F9', '#FFFFFF',
    '#475569', '#334155', '#1E293B', '#0F172A', '#000000',
  ].filter(Boolean);
  let best = candidates[0];
  let bestScore = minContrast(best);
  for (const c of candidates) {
    const score = minContrast(c);
    if (c === candidates[0] && score >= minRatio) return c;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  if (bestScore >= minRatio) return best;
  const avgLum = validBgs.reduce((s, h) => s + (relativeLuminance(h) ?? 0.5), 0) / validBgs.length;
  return avgLum > 0.35 ? '#000000' : '#FFFFFF';
}

export function sanitizeCssValue(val, fallback = '') {
  const s = String(val ?? '').replace(/[\r\n]/g, ' ').trim();
  if (!s || /[{};]|\/\*|\*\/|url\s*\(|expression\s*\(|@import/i.test(s)) return fallback;
  return s;
}

export function sanitizeCssFontFamily(raw, fallback = 'system-ui') {
  const parts = String(raw || '').split(',')
    .map(p => sanitizeCssValue(p.replace(/['"]/g, '').trim(), ''))
    .filter(Boolean)
    .slice(0, 4);
  if (parts.length === 0) return fallback;
  return parts.map(p => (/\s/.test(p) ? `'${p}'` : p)).join(', ');
}

export function sanitizeCssComment(raw) {
  return String(raw ?? '').replace(/\/\*|\*\//g, '').replace(/[\r\n]/g, ' ').trim();
}

export function adjustColorForContrast(bgHex, accentHex, minRatio = 4.5) {
  const bg = normalizeHex(bgHex);
  const fg = normalizeHex(accentHex);
  if (!bg || !fg) return accentHex;
  if ((contrastRatio(bg, fg) || 0) >= minRatio) return fg;
  const bgLum = relativeLuminance(bg) ?? 0.9;
  const rgb = hexToRgb(fg);
  // Step darker if background is light, lighter if background is dark
  const target = bgLum > 0.18 ? [0, 0, 0] : [255, 255, 255];
  for (let step = 1; step <= 20; step++) {
    const t = step / 20;
    const mixed = rgb.map((c, idx) => Math.round(c * (1 - t) + target[idx] * t));
    const candidate = '#' + mixed.map(c => c.toString(16).padStart(2, '0')).join('').toUpperCase();
    if ((contrastRatio(bg, candidate) || 0) >= minRatio) return candidate;
  }
  return bgLum > 0.18 ? '#0F172A' : '#F8FAFC';
}

function evaluateDecisionRules(rawRules, queryText) {
  let parsed = {};
  try {
    parsed = JSON.parse(rawRules || '{}');
  } catch {
    return { parsed: {}, activated: [], constraints: [], boostedStyles: [] };
  }
  const lower = String(queryText || '').toLowerCase();
  const activated = [];
  const constraints = [];
  const boostedStyles = [];
  for (const [cond, actions] of Object.entries(parsed)) {
    let matched = cond === 'must_have';
    if (!matched && CONDITION_SIGNALS[cond]) {
      matched = CONDITION_SIGNALS[cond].some(sig => lower.includes(sig));
    }
    if (!matched || !Array.isArray(actions)) continue;
    activated.push({ condition: cond, actions });
    for (const act of actions) {
      if (typeof act !== 'string') continue;
      if (act.startsWith('constraint:')) constraints.push(act.slice('constraint:'.length));
      if (act.startsWith('style:')) boostedStyles.push(act.slice('style:'.length));
    }
  }
  return { parsed, activated, constraints, boostedStyles };
}

function resolveColorMode(query, style, explicitMode) {
  if (explicitMode === 'dark' || explicitMode === 'light') return explicitMode;
  const lower = String(query || '').toLowerCase();
  if (/\b(dark mode|dark theme|oled|night mode)\b/.test(lower) || /暗黑|暗色/.test(lower)) return 'dark';
  if (/\b(light mode|light theme)\b/.test(lower) || /亮色|浅色/.test(lower)) return 'light';
  const pref = (style?.['Preferred Mode'] || '').toLowerCase().trim();
  if (pref === 'dark' || pref === 'light') return pref;
  if (style?.['Light Mode ✓'] === 'not-recommended' && style?.['Dark Mode ✓'] === 'supported') return 'dark';
  return 'light';
}

function coercePaletteToMode(rawPalette, mode) {
  const base = rawPalette || {};
  const bg = normalizeHex(base.Background) || '#F8FAFC';
  const isDarkBg = (relativeLuminance(bg) ?? 0.9) < 0.18;
  const p = { ...base };
  let derived = null;
  if (mode === 'dark' && !isDarkBg) {
    p.Background = '#0F172A';
    p.Foreground = '#F8FAFC';
    p.Card = '#111827';
    p['Card Foreground'] = '#F8FAFC';
    p.Muted = '#1E293B';
    p['Muted Foreground'] = '#CBD5E1';
    p.Border = '#334155';
    derived = 'derived-dark';
  } else if (mode === 'light' && isDarkBg) {
    p.Background = '#F8FAFC';
    p.Foreground = '#0F172A';
    p.Card = '#FFFFFF';
    p['Card Foreground'] = '#0F172A';
    p.Muted = '#E2E8F0';
    p['Muted Foreground'] = '#334155';
    p.Border = '#CBD5E1';
    derived = 'derived-light';
  }
  const primary = normalizeHex(p.Primary) || '#2563EB';
  const secondary = normalizeHex(p.Secondary) || '#3B82F6';
  const rawAccent = normalizeHex(p.Accent) || '#EA580C';
  const accent = adjustColorForContrast(p.Background, rawAccent, 3.0);
  const destructive = normalizeHex(p.Destructive) || '#DC2626';
  const ring = adjustColorForContrast(p.Background, normalizeHex(p.Ring) || primary, 3.0);

  return {
    primary,
    on_primary: pickReadableForeground(primary, p['On Primary']),
    secondary,
    on_secondary: pickReadableForeground(secondary, p['On Secondary']),
    accent,
    on_accent: pickReadableForeground(accent, p['On Accent']),
    background: normalizeHex(p.Background) || '#F8FAFC',
    foreground: pickReadableForeground(p.Background || '#F8FAFC', p.Foreground),
    card: normalizeHex(p.Card) || '#FFFFFF',
    card_foreground: pickReadableForeground(p.Card || '#FFFFFF', p['Card Foreground']),
    muted: normalizeHex(p.Muted) || '#E2E8F0',
    muted_foreground: pickReadableForeground(p.Muted || '#E2E8F0', p['Muted Foreground']),
    border: normalizeHex(p.Border) || '#CBD5E1',
    destructive,
    on_destructive: pickReadableForeground(destructive, p['On Destructive']),
    ring,
    cta: accent,
    on_cta: pickReadableForeground(accent),
    notes: rawAccent !== accent
      ? `${p.Notes || ''} [Accent ${rawAccent} adjusted to ${accent} for contrast]`.trim()
      : (p.Notes || ''),
    _mode_derivation: derived,
  };
}

function resolveDials({ variance, motion, density }) {
  const parseDial = (v, name) => {
    if (v === undefined || v === null) return null;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`Invalid --${name} value '${v}': expected number in 1..10`);
    return Math.max(1, Math.min(10, Math.round(n)));
  };
  const v = parseDial(variance, 'variance');
  const m = parseDial(motion, 'motion');
  const d = parseDial(density, 'density');
  const label = (val, low, mid, high) => val == null ? null : (val <= 3 ? low : val <= 7 ? mid : high);
  return {
    variance: v,
    variance_label: label(v, 'restrained-classic', 'balanced-editorial', 'expressive-experimental'),
    motion: m,
    motion_label: label(m, 'minimal-instant', 'functional-smooth', 'choreographed-expressive'),
    density: d,
    density_label: label(d, 'spacious-airy', 'balanced-workspace', 'compact-high-density'),
  };
}

function pickBrandColorKey(bc, keys, fallback, backdrop = '#FFFFFF') {
  for (const k of keys) {
    const n = normalizeHex(bc?.[k], backdrop);
    if (n) return n;
  }
  return fallback;
}

function extractRefFonts(brandObj) {
  if (Array.isArray(brandObj?.fonts) && brandObj.fonts.length > 0) {
    return brandObj.fonts.map(f => String(f).split(',')[0].replace(/['"]/g, '').trim()).filter(Boolean);
  }
  const t = brandObj?.tokens?.typography;
  if (t && typeof t === 'object') {
    const out = [];
    for (const k of ['h1', 'h2', 'display', 'heading', 'body-md', 'body-lg', 'body']) {
      const fam = t[k]?.fontFamily || (typeof t[k] === 'string' ? t[k] : null);
      if (fam) {
        const clean = String(fam).split(',')[0].replace(/['"]/g, '').trim();
        if (clean && !out.includes(clean)) out.push(clean);
      }
    }
    if (out.length > 0) return out;
  }
  return [];
}

export function applyBrandAndPresetToDesignSystem(ds, { brand = null, preset = null, colorMode = null } = {}) {
  const brandData = brand ? resolveBrandReference(brand) : null;
  const presetObj = !brandData && preset ? resolveStylePreset(preset) : null;
  const refData = brandData || presetObj?.tokens || null;

  let targetMode = colorMode || ds.color_mode || 'light';
  if (!colorMode && refData) {
    const rc = refData.colors || {};
    const rBg = pickBrandColorKey(rc, ['canvas', 'background', 'bg', 'surface-canvas', 'surface-base', 'surface'], null);
    const rInk = pickBrandColorKey(rc, ['ink', 'foreground', 'text'], null);
    const isDarkSurface = rBg && (relativeLuminance(rBg) ?? 0.9) < 0.18;
    const isLightInk = !rBg && rInk && (relativeLuminance(rInk) ?? 0.1) > 0.72;
    if (isDarkSurface || isLightInk) targetMode = 'dark';
    else if (rBg && (relativeLuminance(rBg) ?? 0.5) >= 0.65) targetMode = 'light';
  }

  const targetIsDark = targetMode === 'dark';
  const defaultBackdrop = targetIsDark ? '#0F172A' : '#F8FAFC';
  const rc = refData?.colors || {};
  const rawBg = pickBrandColorKey(rc, ['canvas', 'background', 'bg', 'surface-canvas', 'surface-base', 'surface'], null, defaultBackdrop);
  const rawBgIsDark = rawBg ? (relativeLuminance(rawBg) ?? 0.5) < 0.22 : null;
  const useBrandSurfaces = Boolean(refData && rawBg !== null && rawBgIsDark === targetIsDark);

  const c = { ...(ds.colors || {}) };
  const bg = (useBrandSurfaces && rawBg) || (targetIsDark ? '#0F172A' : '#F8FAFC');

  const rawCard = pickBrandColorKey(rc, ['surface-1', 'surface-card', 'card', 'panel', 'canvas-soft', 'surface'], null, bg);
  const cardLum = rawCard ? relativeLuminance(rawCard) : null;
  const cardMatchesMode = cardLum !== null && (targetIsDark ? cardLum <= 0.18 : cardLum >= 0.68);
  const card = cardMatchesMode ? rawCard : (targetIsDark ? '#111827' : '#FFFFFF');

  // Strict surface polarity bounds guarantee >= 4.5:1 shared text contrast across bg, card, and muted
  const rawMuted = pickBrandColorKey(rc, ['surface-muted', 'canvas-muted', 'surface-2'], null, bg)
    || pickBrandColorKey(rc, ['muted'], null, bg);
  const mutedLum = rawMuted ? relativeLuminance(rawMuted) : null;
  const mutedMatchesMode = mutedLum !== null && (targetIsDark ? mutedLum <= 0.14 : mutedLum >= 0.72);
  const muted = mutedMatchesMode ? rawMuted : (targetIsDark ? '#1E293B' : '#E2E8F0');

  const rawBorder = pickBrandColorKey(rc, ['hairline', 'border', 'divider', 'hairline-strong'], null, bg);
  const borderLum = rawBorder ? relativeLuminance(rawBorder) : null;
  const borderVisible = borderLum !== null && (targetIsDark ? borderLum < 0.45 : borderLum >= 0.35);
  const border = (useBrandSurfaces && borderVisible) ? rawBorder : (targetIsDark ? '#334155' : '#CBD5E1');

  const primaryRaw = pickBrandColorKey(rc, ['primary', 'brand', 'accent', 'cta'], c.primary || '#2563EB', bg);
  const primary = primaryRaw;
  const secondary = pickBrandColorKey(rc, ['secondary', 'primary-soft', 'primary-hover'], c.secondary || primary, bg);
  const accentRaw = pickBrandColorKey(rc, ['accent', 'cta', 'primary'], c.accent || primary, bg);
  const accent = adjustColorForContrast(bg, accentRaw, 3.0);

  const fgPref = useBrandSurfaces ? pickBrandColorKey(rc, ['ink', 'foreground', 'text'], c.foreground, bg) : null;
  const foreground = pickReadableForeground(bg, fgPref, 4.5);
  const card_foreground = pickReadableForeground(card, foreground, 4.5);
  const mutedPref = useBrandSurfaces ? pickBrandColorKey(rc, ['ink-muted', 'ink-subtle', 'muted-foreground'], c.muted_foreground, card) : c.muted_foreground;
  const muted_foreground = pickReadableAgainstAll([bg, card, muted], mutedPref, 4.5);

  const on_primary = pickReadableForeground(primary, pickBrandColorKey(rc, ['on-primary'], c.on_primary, primary), 4.5);
  const on_secondary = pickReadableForeground(secondary, c.on_secondary, 4.5);
  const on_accent = pickReadableForeground(accent, c.on_accent, 4.5);
  const destructive = c.destructive || '#DC2626';
  const on_destructive = pickReadableForeground(destructive, c.on_destructive, 4.5);
  const ring = adjustColorForContrast(bg, primary, 3.0);

  const nextColors = {
    ...c,
    primary,
    on_primary,
    secondary,
    on_secondary,
    accent,
    on_accent,
    background: bg,
    foreground,
    card,
    card_foreground,
    muted,
    muted_foreground,
    border,
    destructive,
    on_destructive,
    ring,
    cta: accent,
    on_cta: on_accent,
  };

  const nextTypo = { ...(ds.typography || {}) };
  const refFonts = extractRefFonts(brandData || presetObj);
  if (refFonts.length > 0) {
    nextTypo.heading = refFonts[0];
    nextTypo.body = refFonts[1] || refFonts[0];
    nextTypo.css_import = '';
  }

  return {
    ...ds,
    color_mode: targetMode,
    colors: nextColors,
    typography: nextTypo,
    ...(brandData ? { _brandData: brandData } : {}),
    ...(presetObj ? { _presetData: presetObj } : {}),
  };
}

export function generateDesignSystem(query, options = {}) {
  const projectName = options.projectName || query.toUpperCase().slice(0, 48);
  const rtl = options.rtl || null;
  const inferredRtl = Boolean(rtl || /\b(arabic|hebrew|rtl)\b/i.test(query) || /[\u0600-\u06FF\u0590-\u05FF]/.test(query));
  const direction = options.direction || (inferredRtl ? 'rtl' : 'ltr');
  const lang = options.lang || (direction === 'rtl' ? 'ar' : 'en');
  const dials = resolveDials(options);

  const products = searchCsvDomain('product', query, 1, rtl);
  const product = products[0] || {};
  const category = product['Product Type'] || 'SaaS (General)';

  const reasoningRows = loadUiproCsv('ui-reasoning.csv');
  const reasoningBm25 = new BM25();
  reasoningBm25.fit(reasoningRows.map(r => `${r.UI_Category} ${r.Recommended_Pattern} ${r.Style_Priority}`));
  const reasoning = reasoningRows.find(r => r.UI_Category.toLowerCase() === category.toLowerCase())
    || (reasoningBm25.score(category)[0] ? reasoningRows[reasoningBm25.score(category)[0][0]] : {})
    || {};

  const { parsed: decisionRules, activated, constraints, boostedStyles } = evaluateDecisionRules(reasoning.Decision_Rules, query);
  const dialStyleHints = dials.variance == null
    ? []
    : dials.variance <= 3
      ? ['minimalism', 'swiss', 'editorial']
      : dials.variance >= 8
        ? ['bento', 'expressive', 'kinetic', 'glassmorphism']
        : [];
  const styleQuery = [query, product['Primary Style Recommendation'], ...boostedStyles, ...dialStyleHints].filter(Boolean).join(' ');
  const styles = searchCsvDomain('style', styleQuery, 3, rtl);
  const style = styles[0] || {};

  const colorMode = resolveColorMode(query, style, options.colorMode);
  const paletteQuery = [category, product['Color Palette Focus'], query].filter(Boolean).join(' ');
  const rawPalettes = searchCsvDomain('color', paletteQuery, 3);
  const colors = coercePaletteToMode(rawPalettes[0], colorMode);

  const typoQuery = [query, reasoning.Typography_Mood, product['Product Type']].filter(Boolean).join(' ');
  const typographies = searchCsvDomain('typography', typoQuery, 2);
  const typography = typographies[0] || {
    'Font Pairing Name': 'Clean Workspace Sans',
    Category: 'Sans + Sans',
    'Heading Font': 'Inter',
    'Body Font': 'Inter',
    'Mood/Style Keywords': 'clean, legible, technical',
  };

  const landingQuery = [query, reasoning.Recommended_Pattern, product['Landing Page Pattern']].filter(Boolean).join(' ');
  const landings = searchCsvDomain('landing', landingQuery, 1);
  const landing = landings[0] || {};

  const resolvedBrand = options.brand ? resolveBrandReference(options.brand) : null;
  const resolvedPreset = options.preset ? resolveStylePreset(options.preset) : null;
  const uxHits = searchCsvDomain('ux', query, 5);
  const brandRefs = resolvedBrand ? [resolvedBrand] : searchBrandDesignMds(`${query} ${category}`, 3);
  const presetRefs = resolvedPreset ? [resolvedPreset] : searchStylePresets(`${query} ${style['Style Category'] || ''}`, 3);
  const atlasRefs = searchAtlas(query, 4);
  const motionTierQuery = dials.motion == null ? query : (dials.motion <= 3 ? 'subtle reduced instant' : dials.motion >= 8 ? 'choreographed scroll dramatic' : 'smooth transition hover');
  const motionHints = searchCsvDomain('gsap', motionTierQuery, 2);
  const resolvedStack = options.uiStack ? resolveUiStack(options.uiStack) : resolveUiStack(options.stack);
  const stackHints = resolvedStack ? searchStack(resolvedStack, query, 5) : [];

  const spacingScale = dials.density == null
    ? { sm: '8px', md: '16px', lg: '24px' }
    : dials.density <= 3
      ? { sm: '12px', md: '20px', lg: '32px' }
      : dials.density >= 8
        ? { sm: '6px', md: '12px', lg: '16px' }
        : { sm: '8px', md: '16px', lg: '24px' };

  let ds = {
    schema_version: 'prototype-design-system/1.0',
    project_name: projectName,
    query,
    lang,
    direction,
    category,
    color_mode: colorMode,
    dials,
    spacing_scale: spacingScale,
    style: {
      id: style['Style ID'] || 'minimalism-and-swiss-style',
      name: style['Style Category'] || 'Minimalism & Swiss',
      type: style.Type || 'General',
      effects: style['Effects & Animation'] || '',
      keywords: style.Keywords || '',
      best_for: style['Best For'] || '',
      avoid_for: style['Do Not Use For'] || '',
      performance: style.Performance || '',
      accessibility: style.Accessibility || '',
      checklist: style['Implementation Checklist'] || '',
    },
    pattern: {
      name: landing['Pattern Name'] || reasoning.Recommended_Pattern || 'Workspace + Primary Action',
      sections: landing['Section Order'] || '',
      cta_placement: landing['Primary CTA Placement'] || '',
      color_strategy: landing['Color Strategy'] || '',
      conversion: landing['Conversion Optimization'] || '',
    },
    colors,
    typography: {
      pairing_name: typography['Font Pairing Name'] || '',
      category: typography.Category || '',
      heading: typography['Heading Font'] || 'system-ui',
      body: typography['Body Font'] || 'system-ui',
      mood: typography['Mood/Style Keywords'] || '',
      google_fonts_url: typography['Google Fonts URL'] || '',
      css_import: typography['CSS Import'] || '',
      tailwind_config: typography['Tailwind Config'] || '',
    },
    reasoning: {
      key_effects: reasoning.Key_Effects || '',
      anti_patterns: reasoning.Anti_Patterns || '',
      severity: reasoning.Severity || 'MEDIUM',
      rationale: reasoning.Reasoning || '',
      decision_rules: decisionRules,
      activated_rules: activated,
      constraints,
    },
    ux_guidelines: uxHits.map(u => ({
      category: u.Category,
      issue: u.Issue,
      severity: u.Severity,
      do: u.Do,
      dont: u["Don't"],
    })),
    motion_guidance: motionHints.map(m => ({
      category: m.Category,
      intensity: m['Intensity Tier'],
      trigger: m.Trigger,
      duration: m.Duration,
      easing: m.Easing,
    })),
    references: {
      commercial_brands: brandRefs.map(b => ({ slug: b.slug, name: b.name, path: b.path, description: b.description })),
      style_presets: presetRefs.map(p => ({ slug: p.slug, name: p.name, description: p.description, colors: p.tokens?.colors || {} })),
      atlas_entries: atlasRefs.map(a => ({ id: a.id, name: a.name, category: a.category, visual_cues: a.visual_cues })),
    },
    ...(stackHints.length > 0 ? { stack: resolvedStack, stack_guidelines: stackHints } : {}),
  };

  if (options.brand || options.preset) {
    const applied = applyBrandAndPresetToDesignSystem(ds, {
      brand: options.brand,
      preset: options.preset,
      colorMode: options.colorMode || null,
    });
    delete applied._brandData;
    delete applied._presetData;
    ds = applied;
  } else {
    // Still enforce card_foreground and unified muted_foreground WCAG 4.5:1 even without brand/preset
    const c2 = ds.colors;
    c2.card_foreground = pickReadableForeground(c2.card, c2.foreground, 4.5);
    c2.muted_foreground = pickReadableAgainstAll([c2.background, c2.card, c2.muted], c2.muted_foreground, 4.5);
  }

  return ds;
}
