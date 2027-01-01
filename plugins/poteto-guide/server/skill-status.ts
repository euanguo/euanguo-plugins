import { openSync, readSync, closeSync, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { CatalogStatusOutput, ScannedSkill } from "./contract.ts";

const MAX_HEADER_BYTES = 8192;
const MAX_AGENTS_MD_BYTES = 131072;

export interface ParsedFrontmatter {
  name: string;
  description: string;
  disableModelInvocation: boolean;
}

function readUtf8Head(filePath: string, maxBytes: number): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, "r");
    const buffer = Buffer.allocUnsafe(maxBytes);
    const bytesRead = readSync(fd, buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failures on read-only handles.
      }
    }
  }
}

export function parseSkillFrontmatter(raw: string): ParsedFrontmatter {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const block = match?.[1] ?? "";
  let name = "";
  let description = "";
  let disableModelInvocation = false;

  for (const line of block.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("name:")) {
      name = stripQuotes(trimmed.slice("name:".length).trim());
    } else if (trimmed.startsWith("description:")) {
      description = stripQuotes(trimmed.slice("description:".length).trim());
    } else if (trimmed.startsWith("disable-model-invocation:")) {
      disableModelInvocation =
        trimmed.slice("disable-model-invocation:".length).trim() === "true";
    }
  }

  return { name, description, disableModelInvocation };
}

function stripQuotes(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1).replace(/\\"/g, '"');
  }
  return value;
}

function readDirSafe(dirPath: string): string[] {
  try {
    return readdirSync(dirPath);
  } catch {
    return [];
  }
}

function isDir(targetPath: string): boolean {
  try {
    return statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function mtimeSafe(filePath: string): number {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function detectPstackModelsState(
  dataDir: string,
): CatalogStatusOutput["pstackModelsState"] {
  const agentsPath = path.join(dataDir, "AGENTS.md");
  if (!existsSync(agentsPath)) return "not-found";
  const content = readUtf8Head(agentsPath, MAX_AGENTS_MD_BYTES);
  if (content === null) return "unreadable";
  if (/pstack-models/i.test(content)) return "configured";
  return "not-found";
}

interface SnapshotCandidate {
  skillsDir: string;
  matchedCount: number;
  totalCount: number;
  mtimeMs: number;
}

export function scanPotetoInstallStatus(options: {
  dataDir: string | null | undefined;
  knownSkillIds: readonly string[];
  knownExtraPstackIds?: readonly string[];
  now?: () => string;
}): CatalogStatusOutput {
  const checkedAt = (options.now ?? (() => new Date().toISOString()))();
  const dataDir = options.dataDir?.trim() ?? "";

  if (!dataDir || !isDir(dataDir)) {
    return {
      status: "unavailable",
      checkedAt,
      snapshotFound: false,
      totalSkillsInSnapshot: 0,
      installedSkills: [],
      installedPlaybooks: [],
      installedPrinciples: [],
      extraPstackSkills: [],
      pstackModelsState: "not-found",
      note: "当前服务端未暴露本地 dataDir，仅展示内置中文说明。",
    };
  }

  const knownSet = new Set(options.knownSkillIds);
  const candidateExtraSet = new Set(options.knownExtraPstackIds ?? []);
  const pstackModelsState = detectPstackModelsState(dataDir);

  const globalSkillsRoot = path.join(dataDir, "runtime", "global-skills");
  const candidateDirs: string[] = [];

  if (isDir(globalSkillsRoot)) {
    for (const entry of readDirSafe(globalSkillsRoot)) {
      if (entry.startsWith(".")) continue;
      const skillsDir = path.join(globalSkillsRoot, entry, "skills");
      if (isDir(skillsDir)) {
        candidateDirs.push(skillsDir);
      }
    }
  }

  const fallbackUserSkills = path.join(dataDir, "skills");
  if (isDir(fallbackUserSkills)) {
    candidateDirs.push(fallbackUserSkills);
  }

  const snapshots: SnapshotCandidate[] = [];
  for (const skillsDir of candidateDirs) {
    const helpPath = path.join(skillsDir, "poteto-help", "SKILL.md");
    if (!existsSync(helpPath)) continue;
    const entries = readDirSafe(skillsDir).filter((name) => !name.startsWith("."));
    let matchedCount = 0;
    for (const entry of entries) {
      if (knownSet.has(entry)) matchedCount += 1;
    }
    snapshots.push({
      skillsDir,
      matchedCount,
      totalCount: entries.length,
      mtimeMs: mtimeSafe(helpPath),
    });
  }

  snapshots.sort((a, b) => {
    if (b.matchedCount !== a.matchedCount) return b.matchedCount - a.matchedCount;
    if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
    return b.mtimeMs - a.mtimeMs;
  });

  const best = snapshots[0] ?? null;
  if (!best) {
    return {
      status: "not-found",
      checkedAt,
      snapshotFound: false,
      totalSkillsInSnapshot: 0,
      installedSkills: [],
      installedPlaybooks: [],
      installedPrinciples: [],
      extraPstackSkills: [],
      pstackModelsState,
      note: "未在本机 global-skills 目录找到 poteto-help，以下展示内置说明。",
    };
  }

  const installedSkills: ScannedSkill[] = [];
  const installedPrinciples: string[] = [];
  const extraPstackSkills: ScannedSkill[] = [];

  for (const entry of readDirSafe(best.skillsDir).sort()) {
    if (entry.startsWith(".")) continue;
    const skillFile = path.join(best.skillsDir, entry, "SKILL.md");
    if (!existsSync(skillFile)) continue;

    if (entry.startsWith("principle-")) {
      installedPrinciples.push(entry);
      continue;
    }

    if (knownSet.has(entry)) {
      const head = readUtf8Head(skillFile, MAX_HEADER_BYTES) ?? "";
      const fm = parseSkillFrontmatter(head);
      installedSkills.push({
        id: entry,
        description: fm.description,
        disableModelInvocation: fm.disableModelInvocation,
      });
    } else if (candidateExtraSet.has(entry)) {
      const head = readUtf8Head(skillFile, MAX_HEADER_BYTES) ?? "";
      const fm = parseSkillFrontmatter(head);
      extraPstackSkills.push({
        id: entry,
        description: fm.description,
        disableModelInvocation: fm.disableModelInvocation,
      });
    }
  }

  const playbooksDir = path.join(best.skillsDir, "poteto-mode", "playbooks");
  const installedPlaybooks = isDir(playbooksDir)
    ? readDirSafe(playbooksDir)
        .filter((name) => name.endsWith(".md") && !name.startsWith("."))
        .map((name) => name.slice(0, -3))
        .sort()
    : [];

  return {
    status: "ok",
    checkedAt,
    snapshotFound: true,
    totalSkillsInSnapshot: best.totalCount,
    installedSkills,
    installedPlaybooks,
    installedPrinciples,
    extraPstackSkills,
    pstackModelsState,
    note: null,
  };
}
