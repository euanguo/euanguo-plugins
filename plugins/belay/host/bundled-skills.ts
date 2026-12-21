import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { ResolvedSkillBundle } from "../belay-core/domain/index.ts";
import { auditSkillDirectory } from "../belay-host/skills/scanner.ts";
import { isInsideRoot, resolveNativeRealPath } from "../belay-host/support/fs-safe.ts";
import { hashCanonicalJson } from "../belay-host/support/hash.ts";
import { BUNDLED_ATOMIC_SKILL_SPECS } from "./bundled-skills-data.ts";

/**
 * Materializes and discovers reusable atomic `agentskills.io` bundles embedded in
 * `dist/host.js` under `<hostDataDir>/builtin-skills/`, so every local or remote BB
 * host exposes real auditable/readable skill directories across all projects.
 * Repo, global, and lockfile skills always take precedence over `builtin` bundles.
 */
const STAMP_FILE = ".belay-builtin-skills.sha256";
const MAX_ASSETS = 200;
const MANIFEST_DIGEST = hashCanonicalJson(BUNDLED_ATOMIC_SKILL_SPECS);

function normalizeRelPath(relPath: string): string {
  const normalized = path.posix.normalize(relPath.replaceAll("\\", "/"));
  if (
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    normalized.startsWith("../") ||
    normalized === ".." ||
    normalized.includes("\0")
  ) {
    throw new Error(`Invalid bundled skill relative path: ${relPath}`);
  }
  return normalized;
}

export function ensureBundledSkillsDir(hostDataDir: string): string {
  const rootDir = path.join(path.resolve(hostDataDir), "builtin-skills");
  const stampPath = path.join(rootDir, STAMP_FILE);
  if (existsSync(stampPath)) {
    try {
      if (readFileSync(stampPath, "utf8").trim() === MANIFEST_DIGEST) {
        return resolveNativeRealPath(rootDir);
      }
    } catch {
      // fall through and re-materialize
    }
  }

  mkdirSync(rootDir, { recursive: true, mode: 0o700 });
  const expectedNames = new Set(BUNDLED_ATOMIC_SKILL_SPECS.map((s) => s.name));
  for (const existing of readdirSync(rootDir)) {
    if (existing === STAMP_FILE) continue;
    if (!expectedNames.has(existing)) {
      rmSync(path.join(rootDir, existing), { recursive: true, force: true });
    }
  }

  for (const spec of BUNDLED_ATOMIC_SKILL_SPECS) {
    const skillDir = path.join(rootDir, spec.name);
    rmSync(skillDir, { recursive: true, force: true });
    mkdirSync(skillDir, { recursive: true, mode: 0o700 });
    for (const [rawRel, content] of Object.entries(spec.files)) {
      const rel = normalizeRelPath(rawRel);
      const targetPath = path.join(skillDir, ...rel.split("/"));
      mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
      writeFileSync(targetPath, content, { encoding: "utf8", mode: 0o600 });
    }
  }

  writeFileSync(stampPath, `${MANIFEST_DIGEST}\n`, { encoding: "utf8", mode: 0o600 });
  return resolveNativeRealPath(rootDir);
}

export function resolveBundledAllowedRoot(
  dirPath: string,
  hostDataDir: string,
): string | undefined {
  const realBundledDir = ensureBundledSkillsDir(hostDataDir);
  const resolved = path.resolve(dirPath);
  return isInsideRoot(realBundledDir, resolved) ? realBundledDir : undefined;
}

export function discoverBundledAtomicSkills(
  repoPath: string,
  hostDataDir: string,
): ResolvedSkillBundle[] {
  const realBundledDir = ensureBundledSkillsDir(hostDataDir);
  const bundles: ResolvedSkillBundle[] = [];

  for (const spec of BUNDLED_ATOMIC_SKILL_SPECS) {
    const dirPath = path.join(realBundledDir, spec.name);
    if (!existsSync(dirPath)) continue;
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(dirPath);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;

    const audited = auditSkillDirectory({
      repoPath,
      dirPath,
      allowedRoot: realBundledDir,
      expectedName: spec.name,
    });
    const frontmatter = audited.frontmatter ?? {
      name: spec.name,
      description: "Invalid or missing SKILL.md frontmatter",
    };
    bundles.push({
      name: frontmatter.name,
      rootDir: audited.rootDir,
      entryPath: audited.entryPath,
      frontmatter,
      body: audited.body.slice(0, 2_000_000),
      assets: audited.assets.slice(0, MAX_ASSETS),
      contentSha256: audited.contentSha256,
      source: "builtin",
      auditFindings: audited.auditFindings.slice(0, MAX_ASSETS),
    });
  }

  return bundles;
}

export function mergeWithBundledSkills(
  repoPath: string,
  discoveredBundles: readonly ResolvedSkillBundle[],
  hostDataDir: string,
): ResolvedSkillBundle[] {
  const seen = new Set(discoveredBundles.map((bundle) => bundle.name));
  const merged = [...discoveredBundles];
  for (const builtin of discoverBundledAtomicSkills(repoPath, hostDataDir)) {
    if (seen.has(builtin.name)) continue;
    seen.add(builtin.name);
    merged.push(builtin);
  }
  return merged;
}
