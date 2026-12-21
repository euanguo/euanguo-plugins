import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type {
  ResolvedSkillBundle,
  SkillAssetRef,
  SkillAuditFinding,
  SkillFrontmatter,
} from "../../belay-core/domain/index.ts";
import { isInsideRoot } from "../support/fs-safe.ts";
import { hashCanonicalJson, sha256Hex } from "../support/hash.ts";
import { normalizeRepoRelPath } from "../support/scope.ts";
import { parseSkillFrontmatter } from "./frontmatter.ts";
import { auditSkillsLockfile } from "./lockfile.ts";
import {
  checkOrchestratorConflict,
  isBinaryAssetExempt,
  pushSkillFinding,
  scanSkillTextContent,
  sortSkillAuditFindings,
} from "./rules.ts";

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_FILES = 1_000;
const MAX_AUDIT_FINDINGS = 1_000;
const MAX_DEPTH = 16;

export interface SkillDirectoryAuditResult {
  readonly rootDir: string;
  readonly entryPath: string;
  readonly frontmatter: SkillFrontmatter | null;
  readonly body: string;
  readonly assets: readonly SkillAssetRef[];
  readonly contentSha256: string;
  readonly auditFindings: readonly SkillAuditFinding[];
}

export interface DiscoverSkillsResult {
  readonly bundles: readonly ResolvedSkillBundle[];
  readonly lockfileFindings: readonly SkillAuditFinding[];
}

interface WalkStats {
  files: number;
  totalBytes: number;
  limitReported: boolean;
}

function assetKindForRelPath(relPath: string): SkillAssetRef["kind"] {
  if (relPath.startsWith("references/")) return "reference";
  if (relPath.startsWith("scripts/")) return "script";
  return "asset";
}

function walkSkillTree(
  realSkillRoot: string,
  currentDir: string,
  depth: number,
  stats: WalkStats,
  manifest: { relPath: string; fileSha256: string }[],
  assets: SkillAssetRef[],
  findings: SkillAuditFinding[],
  skillEntry: { raw: string | null },
): void {
  if (stats.limitReported) return;
  if (depth > MAX_DEPTH) {
    pushSkillFinding(findings, {
      ruleId: "supply_chain_policy_bypass",
      severity: "error",
      file: normalizeRepoRelPath(path.relative(realSkillRoot, currentDir)) || ".",
      evidence: `Skill directory exceeds max depth (${MAX_DEPTH})`,
      suggestion: "Flatten nested skill directories to depth <= 16.",
    });
    return;
  }
  for (const name of readdirSync(currentDir).sort()) {
    if (stats.limitReported) return;
    const fullPath = path.join(currentDir, name);
    const relPath = normalizeRepoRelPath(path.relative(realSkillRoot, fullPath));
    const stat = lstatSync(fullPath);

    if (stat.isSymbolicLink()) {
      let safe = false;
      try {
        safe = isInsideRoot(realSkillRoot, realpathSync(fullPath));
      } catch {
        safe = false;
      }
      if (!safe) {
        pushSkillFinding(findings, {
          ruleId: "symlink_escape",
          severity: "error",
          file: relPath,
          evidence: `Symlink escapes skill root directory: ${relPath}`,
          suggestion: "Replace external symlinks with regular files inside the skill directory.",
        });
      }
      continue;
    }
    if (stat.isDirectory()) {
      walkSkillTree(
        realSkillRoot,
        fullPath,
        depth + 1,
        stats,
        manifest,
        assets,
        findings,
        skillEntry,
      );
      if (stats.limitReported) return;
      continue;
    }
    if (!stat.isFile()) continue;

    stats.files += 1;
    if (stats.files > MAX_FILES) {
      if (!stats.limitReported) {
        stats.limitReported = true;
        pushSkillFinding(findings, {
          ruleId: "supply_chain_policy_bypass",
          severity: "error",
          file: relPath,
          evidence: `Skill bundle exceeds max file count (${MAX_FILES})`,
          suggestion: "Reduce bundle file count to <= 1,000 files.",
        });
      }
      return;
    }
    if (stat.size > MAX_FILE_BYTES) {
      manifest.push({ relPath, fileSha256: `oversized:${stat.size}` });
      pushSkillFinding(findings, {
        ruleId: "supply_chain_policy_bypass",
        severity: "error",
        file: relPath,
        evidence: `File size ${stat.size} bytes exceeds maxFileBytes (${MAX_FILE_BYTES})`,
        suggestion: "Remove or split files larger than 2 MB.",
      });
      continue;
    }
    stats.totalBytes += stat.size;
    if (stats.totalBytes > MAX_TOTAL_BYTES) {
      if (!stats.limitReported) {
        stats.limitReported = true;
        pushSkillFinding(findings, {
          ruleId: "supply_chain_policy_bypass",
          severity: "error",
          file: relPath,
          evidence: `Skill bundle exceeds maxTotalBytes (${MAX_TOTAL_BYTES})`,
          suggestion: "Trim total skill directory size to <= 16 MB.",
        });
      }
      return;
    }

    const bytes = readFileSync(fullPath);
    manifest.push({ relPath, fileSha256: sha256Hex(bytes) });
    if (relPath === "SKILL.md") {
      skillEntry.raw = bytes.toString("utf8");
      continue;
    }
    assets.push({ relPath, kind: assetKindForRelPath(relPath), bytes: stat.size });
    if (!isBinaryAssetExempt(relPath)) {
      scanSkillTextContent(relPath, bytes.toString("utf8"), findings, { isSkillBody: false });
    }
  }
}

function isDirectGlobalSkillEntry(
  candidatePath: string,
  globalSkillsRoot: string,
): { readonly matched: boolean; readonly realHome: string | null } {
  if (!existsSync(globalSkillsRoot)) return { matched: false, realHome: null };
  try {
    const realGlobalRoot = realpathSync(globalSkillsRoot);
    const parentReal = realpathSync(path.dirname(candidatePath));
    if (parentReal !== realGlobalRoot) return { matched: false, realHome: null };
    return { matched: true, realHome: realpathSync(homedir()) };
  } catch {
    return { matched: false, realHome: null };
  }
}

/**
 * Audits a single skill directory under agentskills.io L1-L3 layout, enforcing
 * symlink confinement, tree walk caps, frontmatter safety, content rules, and
 * full-directory SHA-256 hashing.
 */
export function auditSkillDirectory(input: {
  readonly repoPath: string;
  readonly dirPath: string;
  readonly allowedRoot?: string;
  readonly expectedName?: string;
  readonly globalSkillsDir?: string;
}): SkillDirectoryAuditResult {
  const realAllowedRoot = realpathSync(path.resolve(input.allowedRoot ?? input.repoPath));
  const candidatePath = path.resolve(input.repoPath, input.dirPath);
  const findings: SkillAuditFinding[] = [];
  const dirName = input.expectedName ?? path.basename(candidatePath);
  const globalSkillsRoot = input.globalSkillsDir ?? path.join(homedir(), ".agents", "skills");
  const globalCheck = isDirectGlobalSkillEntry(candidatePath, globalSkillsRoot);

  let confined = isInsideRoot(realAllowedRoot, candidatePath);
  let realRootDir: string | null = null;
  if (!confined && globalCheck.matched && globalCheck.realHome !== null) {
    try {
      const resolved = realpathSync(candidatePath);
      if (isInsideRoot(globalCheck.realHome, resolved)) {
        confined = true;
        realRootDir = resolved;
      }
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (code === "ENOENT") {
        pushSkillFinding(findings, {
          ruleId: "symlink_escape",
          severity: "error",
          file: path.basename(candidatePath) || ".",
          evidence: `Dangling symlink or missing skill directory target: ${input.dirPath}`,
          suggestion: "Remove broken symlinks or restore the target skill directory.",
        });
        return {
          rootDir: candidatePath,
          entryPath: path.join(candidatePath, "SKILL.md"),
          frontmatter: null,
          body: "",
          assets: [],
          contentSha256: sha256Hex("dangling-symlink"),
          auditFindings: findings,
        };
      }
      throw err;
    }
  }

  if (!confined) {
    pushSkillFinding(findings, {
      ruleId: "symlink_escape",
      severity: "error",
      file: path.basename(candidatePath) || ".",
      evidence: `Skill directory escapes allowed root: ${input.dirPath}`,
      suggestion: "Keep skill directories strictly inside the repository or skills root.",
    });
    return {
      rootDir: candidatePath,
      entryPath: path.join(candidatePath, "SKILL.md"),
      frontmatter: null,
      body: "",
      assets: [],
      contentSha256: sha256Hex("escaped"),
      auditFindings: findings,
    };
  }

  if (realRootDir === null) {
    try {
      realRootDir = realpathSync(candidatePath);
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (code === "ENOENT") {
        pushSkillFinding(findings, {
          ruleId: "symlink_escape",
          severity: "error",
          file: path.basename(candidatePath) || ".",
          evidence: `Dangling symlink or missing skill directory target: ${input.dirPath}`,
          suggestion: "Remove broken symlinks or restore the target skill directory.",
        });
        return {
          rootDir: candidatePath,
          entryPath: path.join(candidatePath, "SKILL.md"),
          frontmatter: null,
          body: "",
          assets: [],
          contentSha256: sha256Hex("dangling-symlink"),
          auditFindings: findings,
        };
      }
      throw err;
    }
  }
  const manifest: { relPath: string; fileSha256: string }[] = [];
  const assets: SkillAssetRef[] = [];
  const skillEntry: { raw: string | null } = { raw: null };
  const stats: WalkStats = { files: 0, totalBytes: 0, limitReported: false };

  walkSkillTree(realRootDir, realRootDir, 0, stats, manifest, assets, findings, skillEntry);

  let frontmatter: SkillFrontmatter | null = null;
  let body = "";
  if (skillEntry.raw === null) {
    pushSkillFinding(findings, {
      ruleId: "missing_frontmatter",
      severity: "error",
      file: "SKILL.md",
      evidence: "Missing SKILL.md entry file in skill directory",
      suggestion: "Add an agentskills.io SKILL.md file at the skill root.",
    });
  } else {
    const parsed = parseSkillFrontmatter(skillEntry.raw, "SKILL.md");
    frontmatter = parsed.frontmatter;
    body = parsed.body;
    findings.push(...parsed.findings);
    if (parsed.frontmatterText.length > 0) {
      scanSkillTextContent("SKILL.md", parsed.frontmatterText, findings, {
        isSkillBody: false,
        lineOffset: 0,
      });
    }
    scanSkillTextContent("SKILL.md", body, findings, {
      isSkillBody: true,
      lineOffset: parsed.bodyStartLine - 1,
    });
  }

  if (frontmatter !== null && frontmatter.name !== dirName) {
    pushSkillFinding(findings, {
      ruleId: "name_dir_mismatch",
      severity: "error",
      file: "SKILL.md",
      evidence: `Frontmatter name '${frontmatter.name}' does not match directory '${dirName}'`,
      suggestion: "Rename the skill directory or frontmatter name so both match exactly.",
    });
  }

  checkOrchestratorConflict(dirName, frontmatter, findings);
  manifest.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const exposedRootDir = globalCheck.matched ? candidatePath : realRootDir;
  return {
    rootDir: exposedRootDir,
    entryPath: path.join(exposedRootDir, "SKILL.md"),
    frontmatter,
    body,
    assets,
    contentSha256: hashCanonicalJson(manifest),
    auditFindings: sortSkillAuditFindings(findings),
  };
}

function fallbackFrontmatter(
  dirName: string,
  auditFindings: readonly SkillAuditFinding[] = [],
): SkillFrontmatter {
  const safeName = /^[a-z0-9][a-z0-9-]{0,63}$/u.test(dirName) ? dirName : "invalid-skill";
  const primary = auditFindings.find((f) => f.severity === "error") ?? auditFindings[0];
  let description = "Invalid or missing SKILL.md frontmatter";
  if (primary?.ruleId === "symlink_escape") {
    description = primary.evidence.startsWith("Dangling symlink")
      ? "Dangling symlink or missing skill directory target"
      : "Skill directory escapes allowed root";
  } else if (primary?.ruleId === "missing_frontmatter") {
    description = primary.evidence.startsWith("Missing SKILL.md")
      ? "Missing SKILL.md entry file"
      : "Invalid or missing SKILL.md frontmatter";
  }
  return { name: safeName, description };
}

function scanSkillsRoot(
  repoRoot: string,
  skillsRoot: string,
  source: "repo_agents" | "global_agents",
  seenNames: Set<string>,
  bundles: ResolvedSkillBundle[],
): void {
  if (!existsSync(skillsRoot)) return;
  const realSkillsRoot = realpathSync(skillsRoot);
  for (const name of readdirSync(realSkillsRoot).sort()) {
    if (name.startsWith(".")) continue;
    const dirPath = path.join(realSkillsRoot, name);
    const stat = lstatSync(dirPath);
    if ((!stat.isDirectory() && !stat.isSymbolicLink()) || seenNames.has(name)) {
      continue;
    }
    seenNames.add(name);
    const audited = auditSkillDirectory({
      repoPath: repoRoot,
      dirPath,
      allowedRoot: realSkillsRoot,
      expectedName: name,
      ...(source === "global_agents" ? { globalSkillsDir: realSkillsRoot } : {}),
    });
    const fallback = fallbackFrontmatter(name, audited.auditFindings);
    bundles.push({
      name: audited.frontmatter?.name ?? fallback.name,
      rootDir: audited.rootDir,
      entryPath: audited.entryPath,
      frontmatter: audited.frontmatter ?? fallback,
      body: audited.body.slice(0, 2_000_000),
      assets: audited.assets.slice(0, MAX_FILES),
      contentSha256: audited.contentSha256,
      source,
      auditFindings: sortSkillAuditFindings(audited.auditFindings).slice(0, MAX_AUDIT_FINDINGS),
    });
  }
}

/**
 * Discovers skills in order: `<repo>/.agents/skills/` -> optional global
 * `~/.agents/skills/` -> `<repo>/skills-lock.json` (relative paths strictly
 * inside `repoRoot`, verifying declared `sha256` digests).
 */
export function discoverAndAuditSkills(input: {
  readonly repoPath: string;
  readonly includeGlobal?: boolean;
  readonly globalSkillsDir?: string;
}): DiscoverSkillsResult {
  const realRepoRoot = realpathSync(path.resolve(input.repoPath));
  const bundles: ResolvedSkillBundle[] = [];
  const lockfileFindings: SkillAuditFinding[] = [];
  const seenNames = new Set<string>();

  scanSkillsRoot(
    realRepoRoot,
    path.join(realRepoRoot, ".agents", "skills"),
    "repo_agents",
    seenNames,
    bundles,
  );
  if (input.includeGlobal === true) {
    const globalDir = input.globalSkillsDir ?? path.join(homedir(), ".agents", "skills");
    scanSkillsRoot(realRepoRoot, globalDir, "global_agents", seenNames, bundles);
  }

  auditSkillsLockfile({
    realRepoRoot,
    maxFileBytes: MAX_FILE_BYTES,
    maxFiles: MAX_FILES,
    seenNames,
    bundles,
    lockfileFindings,
    auditDir: (dirPath, expectedName) =>
      auditSkillDirectory({
        repoPath: realRepoRoot,
        dirPath,
        allowedRoot: realRepoRoot,
        expectedName,
      }),
    fallbackFrontmatter,
  });

  return { bundles, lockfileFindings };
}
