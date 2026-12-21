import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type {
  ResolvedSkillBundle,
  SkillAuditFinding,
  SkillFrontmatter,
} from "../../belay-core/domain/index.ts";
import { isInsideRoot } from "../support/fs-safe.ts";
import { pushSkillFinding, sortSkillAuditFindings } from "./rules.ts";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/iu;

interface LockEntry {
  readonly name: string;
  readonly relPath: string;
  readonly hasSha256: boolean;
  readonly sha256: unknown;
}

function collectLockEntries(raw: unknown): LockEntry[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return [];
  }
  const obj = raw as Record<string, unknown>;
  const container = Object.hasOwn(obj, "skills") ? obj.skills : obj;
  const entries: LockEntry[] = [];
  if (Array.isArray(container)) {
    for (const item of container) {
      if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>;
        if (typeof rec.path === "string") {
          entries.push({
            name: typeof rec.name === "string" ? rec.name : path.basename(rec.path),
            relPath: rec.path,
            hasSha256: Object.hasOwn(rec, "sha256"),
            sha256: rec.sha256,
          });
        }
      }
    }
    return entries;
  }
  if (typeof container === "object" && container !== null) {
    for (const [name, item] of Object.entries(container as Record<string, unknown>)) {
      if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>;
        if (typeof rec.path === "string") {
          entries.push({
            name,
            relPath: rec.path,
            hasSha256: Object.hasOwn(rec, "sha256"),
            sha256: rec.sha256,
          });
        }
      }
    }
  }
  return entries;
}

export function auditSkillsLockfile(input: {
  readonly realRepoRoot: string;
  readonly maxFileBytes: number;
  readonly maxFiles: number;
  readonly seenNames: Set<string>;
  readonly bundles: ResolvedSkillBundle[];
  readonly lockfileFindings: SkillAuditFinding[];
  readonly auditDir: (
    dirPath: string,
    expectedName: string,
  ) => {
    readonly rootDir: string;
    readonly entryPath: string;
    readonly frontmatter: SkillFrontmatter | null;
    readonly body: string;
    readonly assets: readonly ResolvedSkillBundle["assets"][number][];
    readonly contentSha256: string;
    readonly auditFindings: readonly SkillAuditFinding[];
  };
  readonly fallbackFrontmatter: (
    dirName: string,
    auditFindings?: readonly SkillAuditFinding[],
  ) => SkillFrontmatter;
}): void {
  const lockPath = path.join(input.realRepoRoot, "skills-lock.json");
  let lockStat: ReturnType<typeof lstatSync>;
  try {
    lockStat = lstatSync(lockPath);
  } catch {
    return;
  }
  if (
    !isInsideRoot(input.realRepoRoot, lockPath) ||
    lockStat.isSymbolicLink() ||
    !lockStat.isFile()
  ) {
    pushSkillFinding(input.lockfileFindings, {
      ruleId: "symlink_escape",
      severity: "error",
      file: "skills-lock.json",
      evidence: "skills-lock.json must be a regular non-symlink file inside repository root",
      suggestion: "Replace skills-lock.json with a regular file inside the repository.",
    });
    return;
  }
  if (lockStat.size > input.maxFileBytes) {
    pushSkillFinding(input.lockfileFindings, {
      ruleId: "supply_chain_policy_bypass",
      severity: "error",
      file: "skills-lock.json",
      evidence: `skills-lock.json size ${lockStat.size} bytes exceeds limit (${input.maxFileBytes})`,
      suggestion: "Reduce skills-lock.json size below 2 MB.",
    });
    return;
  }

  let rawLock: unknown;
  try {
    rawLock = JSON.parse(readFileSync(lockPath, "utf8"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    pushSkillFinding(input.lockfileFindings, {
      ruleId: "supply_chain_policy_bypass",
      severity: "error",
      file: "skills-lock.json",
      evidence: `Malformed skills-lock.json: ${msg}`,
      suggestion: "Fix JSON syntax in skills-lock.json.",
    });
    return;
  }

  for (const entry of collectLockEntries(rawLock)) {
    if (input.seenNames.has(entry.name)) {
      pushSkillFinding(input.lockfileFindings, {
        ruleId: "supply_chain_policy_bypass",
        severity: "error",
        file: "skills-lock.json",
        evidence: `Duplicate skill bundle name in skills-lock.json: '${entry.name}'`,
        suggestion: "Ensure each skill name appears only once across discovery roots and lockfile.",
      });
      continue;
    }
    input.seenNames.add(entry.name);

    if (path.isAbsolute(entry.relPath) || entry.relPath.includes("\0")) {
      pushSkillFinding(input.lockfileFindings, {
        ruleId: "supply_chain_policy_bypass",
        severity: "error",
        file: "skills-lock.json",
        evidence: `Lockfile entry '${entry.name}' uses an absolute or invalid path: ${entry.relPath}`,
        suggestion: "Use relative paths strictly inside the repository root.",
      });
      continue;
    }
    const absTarget = path.resolve(input.realRepoRoot, entry.relPath);
    let realTarget: string | null = null;
    if (isInsideRoot(input.realRepoRoot, absTarget) && existsSync(absTarget)) {
      try {
        realTarget = realpathSync(absTarget);
      } catch {
        realTarget = null;
      }
    }
    if (realTarget === null || !lstatSync(realTarget).isDirectory()) {
      pushSkillFinding(input.lockfileFindings, {
        ruleId: "symlink_escape",
        severity: "error",
        file: "skills-lock.json",
        evidence: `Lockfile entry '${entry.name}' escapes repository root or is not a directory: ${entry.relPath}`,
        suggestion: "Pin relative paths that resolve to existing directories inside the repo.",
      });
      continue;
    }
    const audited = input.auditDir(absTarget, entry.name);
    const entryFindings = [...audited.auditFindings];
    if (entry.hasSha256) {
      if (typeof entry.sha256 !== "string" || !SHA256_HEX_RE.test(entry.sha256.trim())) {
        const invalid: SkillAuditFinding = {
          ruleId: "supply_chain_policy_bypass",
          severity: "error",
          file: "skills-lock.json",
          evidence: `Lockfile sha256 for '${entry.name}' must be a 64-character hex string`,
          suggestion: "Set sha256 to a valid 64-char hex digest or omit the field.",
        };
        entryFindings.push(invalid);
        input.lockfileFindings.push(invalid);
      } else if (entry.sha256.trim().toLowerCase() !== audited.contentSha256.toLowerCase()) {
        const mismatch: SkillAuditFinding = {
          ruleId: "supply_chain_policy_bypass",
          severity: "error",
          file: "skills-lock.json",
          evidence: `Lockfile sha256 mismatch for '${entry.name}': expected ${entry.sha256.slice(0, 16)}..., got ${audited.contentSha256.slice(0, 16)}...`,
          suggestion: "Update skills-lock.json only after reviewing changed skill files.",
        };
        entryFindings.push(mismatch);
        input.lockfileFindings.push(mismatch);
      }
    }
    const fallback = input.fallbackFrontmatter(entry.name, entryFindings);
    input.bundles.push({
      name: audited.frontmatter?.name ?? fallback.name,
      rootDir: audited.rootDir,
      entryPath: audited.entryPath,
      frontmatter: audited.frontmatter ?? fallback,
      body: audited.body.slice(0, 2_000_000),
      assets: audited.assets.slice(0, input.maxFiles),
      contentSha256: audited.contentSha256,
      source: "lockfile",
      auditFindings: sortSkillAuditFindings(entryFindings).slice(0, input.maxFiles),
    });
  }
}
