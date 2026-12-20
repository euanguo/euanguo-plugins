#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";

const REPO_ROOT = process.cwd();
const LOCAL_BLOCKLIST_PATH = ".sanitization-blocklist.local";
const GITLEAKS_CONFIG_PATH = ".gitleaks.toml";
const INLINE_EXEMPT_MARKER = "sanitization-ignore-line";
const GITLEAKS_SAFE_STOPWORDS = /(?:config|repo|migration|example|sample|test|mock|fixture|placeholder|default|dummy|fake|stub|redacted)/iu;

function shannonEntropy(value) {
  const counts = new Map();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function loadGitleaksScopedAllowlists() {
  const entries = [];
  if (!existsSync(GITLEAKS_CONFIG_PATH)) return entries;
  const raw = readFileSync(GITLEAKS_CONFIG_PATH, "utf8");
  for (const block of raw.split(/\[\[allowlists\]\]/u).slice(1)) {
    const paths = [];
    const pathBlock = block.match(/paths\s*=\s*\[([\s\S]*?)\]/u);
    if (pathBlock) {
      for (const m of pathBlock[1].matchAll(/'''([^']+)'''/gu)) {
        try { paths.push(new RegExp(m[1], "u")); } catch { /* ignore invalid */ }
      }
    }
    const literals = new Set();
    const regexBlock = block.match(/regexes\s*=\s*\[([\s\S]*?)\]/u);
    if (regexBlock) {
      for (const m of regexBlock[1].matchAll(/'''\^?([A-Za-z0-9_\-+=]+)\$?'''/gu)) {
        if (m[1]) literals.add(m[1]);
      }
    }
    if (literals.size > 0) entries.push({ paths, literals });
  }
  return entries;
}

const GITLEAKS_SCOPED_ALLOWLISTS = loadGitleaksScopedAllowlists();

function isGitleaksAllowlisted(filePath, literal) {
  const norm = filePath.replaceAll("\\", "/");
  return GITLEAKS_SCOPED_ALLOWLISTS.some(
    (entry) =>
      entry.literals.has(literal) &&
      (entry.paths.length === 0 || entry.paths.some((re) => re.test(norm))),
  );
}

const SAFE_HOME_USERS = new Set([
  "example",
  "u",
  "user",
  "users",
  "demo",
  "runner",
  "alice",
  "bob",
  "dev",
  "test",
  "username",
  "your-user",
]);

const SAFE_REMOTE_PREFIXES = [
  "example/",
  "example-org/",
  "example-user/",
  "org-a/",
  "org-b/",
  "owner/",
  "user/",
  "your-org/",
  "acme/",
  "sample/",
  "euanguo/euanguo-plugins",
  "euanguo/bb-plugin-",
  "nousresearch/",
  "get-bb/",
  "ols-md/",
  "catlog22/self-evolving-workflow",
  "denya/bb-plugin-agents",
  "serjdrej/bb-pals",
  "tymshe/",
  "dionis-d/",
  "vidurb/",
];

const SYNTHETIC_BB_ID_PREFIXES = [
  "abc",
  "test",
  "demo",
  "sample",
  "example",
  "fake",
  "mock",
  "stub",
  "0000",
  "1234",
];

const IGNORED_PATH_PREFIXES = [
  ".git/",
  ".oil-ui/",
  ".local-research/",
  "node_modules/",
  "dist/",
];

const IGNORED_EXACT_PATHS = new Set([
  "package-lock.json",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  LOCAL_BLOCKLIST_PATH,
]);

const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".jsonc",
  ".md",
  ".mdx",
  ".yaml",
  ".yml",
  ".toml",
  ".css",
  ".scss",
  ".txt",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".html",
  ".svg",
  ".xml",
  ".py",
  ".rs",
  ".go",
  ".sql",
  ".ini",
  ".conf",
  ".cfg",
  ".env",
  ".example",
  ".template",
  ".properties",
  ".graphql",
  ".prisma",
  ".tf",
]);

const SCANNED_EXTENSIONLESS_NAMES = new Set([
  "pre-commit",
  "commit-msg",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".npmrc",
  "Dockerfile",
  "Makefile",
  "Justfile",
]);

function isScannedPath(filePath) {
  const normalized = filePath.replaceAll("\\", "/");
  if (IGNORED_PATH_PREFIXES.some((prefix) => normalized.startsWith(prefix) || normalized.includes(`/${prefix}`))) {
    return false;
  }
  const base = normalized.split("/").pop() ?? "";
  if (IGNORED_EXACT_PATHS.has(normalized) || IGNORED_EXACT_PATHS.has(base)) {
    return false;
  }
  if (base.startsWith(".env")) return true;
  const ext = extname(base).toLowerCase();
  return ext === "" ? SCANNED_EXTENSIONLESS_NAMES.has(base) : TEXT_EXTENSIONS.has(ext);
}

function listFiles(stagedOnly) {
  const args = stagedOnly
    ? ["diff", "--cached", "--name-only", "--diff-filter=ACM", "-z"]
    : ["ls-files", "--cached", "--others", "--exclude-standard", "-z"];
  const raw = execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  return raw.split("\0").filter((entry) => entry.length > 0 && isScannedPath(entry));
}

function readContent(filePath, stagedOnly) {
  try {
    if (stagedOnly) {
      return execFileSync("git", ["show", `:${filePath}`], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 10 * 1024 * 1024,
      });
    }
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function loadLocalBlocklist() {
  if (!existsSync(LOCAL_BLOCKLIST_PATH)) return [];
  const rules = [];
  const raw = readFileSync(LOCAL_BLOCKLIST_PATH, "utf8");
  for (const rawLine of raw.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const regexMatch = line.match(/^\/(.+)\/([a-z]*)$/u);
    if (regexMatch) {
      const flags = regexMatch[2].includes("g") ? regexMatch[2] : `${regexMatch[2]}g`;
      rules.push({ name: "local-blocklist", regex: new RegExp(regexMatch[1], flags) });
    } else {
      const escaped = line.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      rules.push({ name: "local-blocklist", regex: new RegExp(escaped, "giu") });
    }
  }
  return rules;
}

const STRUCTURAL_RULES = [
  {
    name: "private-home-path",
    regex: /(?:\/(?:Users|home)|[A-Za-z]:\\\\?Users)([/\\])([A-Za-z0-9._-]+)(?=[/\\]|["'`)\s,]|$)/gu,
    check(match) {
      const user = match[2];
      if (!user || SAFE_HOME_USERS.has(user.toLowerCase())) return false;
      return true;
    },
  },
  {
    name: "private-network-host",
    regex: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:corp|internal|intranet|localdomain))\b/giu,
    check() {
      return true;
    },
  },
  {
    name: "non-public-git-remote",
    regex: /(?:(?:https?|ssh):\/\/(?:[^@\s"'`]+@)?|git@)([A-Za-z0-9.-]+)[:/]([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)\.git\b/giu,
    check(match) {
      const slug = (match[2] ?? "").toLowerCase();
      return !SAFE_REMOTE_PREFIXES.some((prefix) => slug.startsWith(prefix));
    },
  },
  {
    name: "credential-or-key",
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[0-9A-Za-z-]{10,}|npm_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{20,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,})\b/gu,
    check() {
      return true;
    },
  },
  {
    name: "live-bb-id",
    regex: /\b(?:env|thr|proj)_([a-z0-9]{10})\b/gu,
    check(match) {
      const suffix = match[1] ?? "";
      if (!/[a-z]/u.test(suffix) || !/[0-9]/u.test(suffix)) return false;
      return !SYNTHETIC_BB_ID_PREFIXES.some((prefix) => suffix.startsWith(prefix));
    },
  },
  {
    name: "gitleaks-generic-key-trap",
    regex: /\b[A-Za-z0-9_]*(?:api_?key|kv_?key|secret|token|passwd|password|_key)\b\s*[:=]\s*["']([A-Za-z0-9_\-+=]{12,128})["']/giu,
    check(match, filePath) {
      const val = match[1] ?? "";
      if (!/[0-9]/u.test(val)) return false;
      if (isGitleaksAllowlisted(filePath, val) || GITLEAKS_SAFE_STOPWORDS.test(val)) return false;
      return shannonEntropy(val) >= 3.5;
    },
  },
];

function scanText(label, content, localRules, findings, { ignoreComments = false } = {}) {
  const lines = content.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (ignoreComments && line.trimStart().startsWith("#")) continue;
    if (line.includes(INLINE_EXEMPT_MARKER)) continue;
    for (const rule of STRUCTURAL_RULES) {
      rule.regex.lastIndex = 0;
      let m;
      while ((m = rule.regex.exec(line)) !== null) {
        if (rule.check(m, label)) {
          findings.push({
            file: label,
            line: i + 1,
            rule: rule.name,
            snippet: rule.name === "gitleaks-generic-key-trap"
              ? `${m[0]} (triggers CI gitleaks generic-api-key; rename non-secret constant away from *_KEY e.g. *_STORAGE_ID)`
              : m[0],
          });
        }
      }
    }
    for (const rule of localRules) {
      rule.regex.lastIndex = 0;
      const m = rule.regex.exec(line);
      if (m) {
        findings.push({
          file: label,
          line: i + 1,
          rule: rule.name,
          snippet: m[0],
        });
      }
    }
  }
}

function scan() {
  const commitMsgIndex = process.argv.indexOf("--commit-msg");
  const localRules = loadLocalBlocklist();
  const findings = [];

  if (commitMsgIndex !== -1) {
    const msgPath = process.argv[commitMsgIndex + 1];
    if (!msgPath) {
      console.error("[sanitization] --commit-msg requires a path to the commit message file.");
      process.exit(2);
    }
    const content = existsSync(msgPath) ? readFileSync(msgPath, "utf8") : "";
    scanText("commit-msg", content, localRules, findings, { ignoreComments: true });
    if (findings.length > 0) {
      console.error(`\n[sanitization] Blocked commit message (${findings.length} potential sensitive reference(s)):`);
      for (const f of findings) {
        console.error(`  ${f.file}:${f.line} [${f.rule}] ${f.snippet}`);
      }
      console.error("\nSee AGENTS.md for public-repo sanitization rules.");
      process.exit(1);
    }
    return;
  }

  const stagedOnly = process.argv.includes("--staged");
  const files = listFiles(stagedOnly);

  for (const filePath of files) {
    const content = readContent(filePath, stagedOnly);
    if (content === null || content.includes("\0")) continue;
    scanText(filePath, content, localRules, findings);
  }

  if (findings.length > 0) {
    console.error(`\n[sanitization] Found ${findings.length} potential sensitive reference(s):`);
    for (const f of findings) {
      console.error(`  ${f.file}:${f.line} [${f.rule}] ${f.snippet}`);
    }
    console.error("\nSee AGENTS.md for approved placeholder conventions and remediation steps.");
    process.exit(1);
  }

  const scope = stagedOnly ? "staged" : "repository";
  console.log(`[sanitization] Passed (${files.length} ${scope} files checked, 0 violations).`);
}

scan();
