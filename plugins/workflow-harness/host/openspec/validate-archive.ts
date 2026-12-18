import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  assertWithinRoot,
  changePathFor,
  findArchivedChanges,
  type OpenSpecRoot,
} from "./paths.ts";
import { readChange, MAX_CHANGE_FILE_BYTES } from "./crud.ts";

/**
 * Structural validation plus idempotent archival.
 *
 * Validation is the local half of the OpenSpec gate: required artifacts, a
 * non-empty proposal section per heading, and no unchecked task box. It never
 * needs the optional `openspec` CLI, but can add its `--strict` verdict when
 * one is installed, so the gate is identical on a machine without it.
 *
 * Archival moves `changes/<id>` into `changes/archive/<date>-<id>` with one
 * atomic rename. Replaying an archive after a crash is a success, not a
 * failure: a rename that already happened leaves only the archived directory,
 * and a crashed replay must not fail a delivery that actually landed.
 */

const execFileAsync = promisify(execFile);
const CLI_PROBE_TIMEOUT_MS = 15_000;
const SECTION_HEADING = /^##[ \t]+(.+)$/u;

export type OpenSpecIssueCode =
  | "change_not_found"
  | "missing_artifact"
  | "empty_artifact"
  | "missing_tasks"
  | "unchecked_tasks"
  | "empty_section"
  | "empty_specs"
  | "cli_validation_failed";

export interface OpenSpecValidationIssue {
  readonly code: OpenSpecIssueCode;
  readonly path: string;
  readonly message: string;
}

export interface ValidateChangeInput {
  readonly root: OpenSpecRoot;
  readonly changeId: string;
  /** Working directory for the optional CLI probe. */
  readonly repoPath?: string;
  readonly probeCli?: boolean;
  /** Defaults to true; an archive gate must not swallow an open task box. */
  readonly requireCompleteTasks?: boolean;
}

export interface OpenSpecValidationResult {
  readonly ok: boolean;
  readonly changeId: string;
  readonly changePath: string;
  readonly issues: readonly OpenSpecValidationIssue[];
  readonly cliVersion: string | null;
  readonly report: string;
}

export interface ArchiveChangeInput {
  readonly root: OpenSpecRoot;
  readonly changeId: string;
  /** `YYYY-MM-DD`; defaults to today in UTC. */
  readonly dateKey?: string;
}

export interface ArchiveChangeResult {
  readonly archived: boolean;
  readonly idempotent: boolean;
  readonly archivedPath: string | null;
  readonly movedFrom: string | null;
  readonly report: string;
}

function isRealDirectory(targetPath: string): boolean {
  try {
    const stats = lstatSync(targetPath);
    return stats.isDirectory() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}

function isRealFile(targetPath: string): boolean {
  try {
    const stats = lstatSync(targetPath);
    return stats.isFile() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}

function readText(absPath: string): string | null {
  if (!isRealFile(absPath)) return null;
  try {
    if (lstatSync(absPath).size > MAX_CHANGE_FILE_BYTES) return null;
    return readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

/** Every `## heading` must own at least one non-heading line. */
function emptySections(markdown: string): readonly string[] {
  const empty: string[] = [];
  let heading: string | null = null;
  let filled = false;
  const flush = (): void => {
    if (heading !== null && !filled) empty.push(heading);
  };
  for (const line of markdown.split(/\r?\n/u)) {
    const match = SECTION_HEADING.exec(line);
    if (match) {
      flush();
      heading = (match[1] ?? "").trim();
      filled = false;
      continue;
    }
    if (heading !== null && line.trim().length > 0) filled = true;
  }
  flush();
  return empty;
}

/** `latest` OpenSpec CLI version, or null when the binary is absent. */
export async function probeOpenSpecCli(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("openspec", ["--version"], {
      cwd,
      timeout: CLI_PROBE_TIMEOUT_MS,
    });
    return stdout.trim() || "unknown";
  } catch {
    return null;
  }
}

async function runCliValidation(
  cwd: string,
  changeId: string,
): Promise<{ ok: boolean; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      "openspec",
      ["validate", changeId, "--strict"],
      { cwd, timeout: CLI_PROBE_TIMEOUT_MS },
    );
    return { ok: true, output: `${stdout}${stderr}`.trim() };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      output: `${failure.stdout ?? ""}${failure.stderr ?? failure.message ?? ""}`.trim(),
    };
  }
}

/** Structural OpenSpec validation for one change. */
export async function validateChange(input: ValidateChangeInput): Promise<OpenSpecValidationResult> {
  const changePath = changePathFor(input.root, input.changeId);
  const issues: OpenSpecValidationIssue[] = [];
  let cliVersion: string | null = null;

  const finish = (): OpenSpecValidationResult => {
    const report = issues.length === 0
      ? `OpenSpec change "${input.changeId}" validated at ${changePath}.`
      : issues.map((issue) => `${issue.code}: ${issue.path}: ${issue.message}`).join("\n");
    return { ok: issues.length === 0, changeId: input.changeId, changePath, issues, cliVersion, report };
  };

  if (!isRealDirectory(changePath)) {
    issues.push({ code: "change_not_found", path: changePath, message: `no change directory for "${input.changeId}"` });
    return finish();
  }

  const proposal = readText(path.join(changePath, "proposal.md"));
  const tasks = readText(path.join(changePath, "tasks.md"));
  for (const [name, content] of [["proposal.md", proposal], ["tasks.md", tasks]] as const) {
    if (content === null) {
      issues.push({ code: "missing_artifact", path: name, message: `${name} is required` });
    } else if (content.trim().length === 0) {
      issues.push({ code: "empty_artifact", path: name, message: `${name} is empty` });
    }
  }

  if (proposal !== null && proposal.trim().length > 0) {
    if (!/^##[ \t]+/mu.test(proposal)) {
      issues.push({ code: "empty_section", path: "proposal.md", message: "no `## ` section heading" });
    }
    for (const heading of emptySections(proposal)) {
      issues.push({ code: "empty_section", path: "proposal.md", message: `section "${heading}" has no content` });
    }
  }

  if (tasks !== null) {
    const boxes = [...tasks.matchAll(/^[ \t]*[-*+][ \t]+\[([ xX])\][ \t]+/gmu)];
    if (boxes.length === 0) {
      issues.push({ code: "missing_tasks", path: "tasks.md", message: "no `- [ ]` task box" });
    } else if (input.requireCompleteTasks !== false) {
      const open = boxes.filter((box) => (box[1] ?? "").toLowerCase() !== "x").length;
      if (open > 0) {
        issues.push({ code: "unchecked_tasks", path: "tasks.md", message: `${open} of ${boxes.length} task box(es) still open` });
      }
    }
  }

  const specsDir = path.join(changePath, "specs");
  if (isRealDirectory(specsDir)) {
    const specs = readChange({ root: input.root, changeId: input.changeId }).files.specs;
    if (Object.keys(specs).length === 0) {
      issues.push({ code: "empty_specs", path: "specs", message: "specs/ declares no markdown delta" });
    }
  }

  if (input.probeCli === true) {
    const cwd = input.repoPath ?? input.root.openspecRoot;
    cliVersion = await probeOpenSpecCli(cwd);
    if (cliVersion !== null) {
      const verdict = await runCliValidation(cwd, input.changeId);
      if (!verdict.ok) {
        issues.push({
          code: "cli_validation_failed",
          path: "openspec validate --strict",
          message: verdict.output.slice(0, 2000) || "the CLI rejected the change",
        });
      }
    }
  }

  return finish();
}

function todayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Move `changes/<id>` to `changes/archive/<date>-<id>`, idempotently.
 *
 * Already archived under any date is a success; the same archive replayed
 * against a crashed delivery reports `idempotent: true` and the existing path
 * instead of failing.
 */
export function archiveChange(input: ArchiveChangeInput): ArchiveChangeResult {
  const dateKey = input.dateKey ?? todayKey(Date.now());
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(dateKey)) {
    throw new Error(`OPENSPEC_INVALID_ARCHIVE_DATE: ${JSON.stringify(input.dateKey)} must be YYYY-MM-DD`);
  }
  const source = changePathFor(input.root, input.changeId);
  const alreadyArchived = findArchivedChanges(input.root, input.changeId);
  const existing = alreadyArchived[0];

  if (!existsSync(source)) {
    if (existing !== undefined) {
      return {
        archived: true,
        idempotent: true,
        archivedPath: existing.archivedPath,
        movedFrom: null,
        report: `already archived at ${existing.archivedPath}`,
      };
    }
    return {
      archived: false,
      idempotent: false,
      archivedPath: null,
      movedFrom: null,
      report: `OPENSPEC_CHANGE_NOT_FOUND: ${input.changeId} is not under ${input.root.changesDir}`,
    };
  }
  if (!isRealDirectory(source)) {
    throw new Error(`OPENSPEC_SYMLINK_ESCAPE: ${source} is not a real directory`);
  }
  if (existing !== undefined) {
    return {
      archived: true,
      idempotent: true,
      archivedPath: existing.archivedPath,
      movedFrom: source,
      report: `already archived at ${existing.archivedPath}; left the live copy in place`,
    };
  }

  mkdirSync(input.root.archiveDir, { recursive: true, mode: 0o755 });
  assertWithinRoot(input.root.openspecRoot, input.root.archiveDir, "changes/archive");
  const target = assertWithinRoot(
    input.root.openspecRoot,
    path.join(input.root.archiveDir, `${dateKey}-${input.changeId}`),
    `changes/archive/${dateKey}-${input.changeId}`,
  );
  if (existsSync(target)) {
    return {
      archived: true,
      idempotent: true,
      archivedPath: target,
      movedFrom: source,
      report: `already archived at ${target}`,
    };
  }

  renameSync(source, target);
  if (!isRealDirectory(target)) {
    throw new Error(`OPENSPEC_ARCHIVE_FAILED: ${target} is not a directory after the rename`);
  }
  return {
    archived: true,
    idempotent: false,
    archivedPath: target,
    movedFrom: source,
    report: `archived ${source} -> ${target}`,
  };
}
