import type { z } from "zod";
import type {
  openspecOpInputSchema,
  openspecOpOutputSchema,
} from "../../lib/host-schemas.ts";
import { sha256Hex } from "../support/hash.ts";
import { resolveOpenSpecRoot, type OpenSpecRoot, type OpenSpecRootMode } from "./paths.ts";
import { createChange, listChanges, readChange, updateFile } from "./crud.ts";
import { archiveChange, validateChange } from "./validate-archive.ts";

/**
 * The `openspecOp` host handler: validate or archive one OpenSpec change.
 *
 * This is the only entry point the RPC contract exposes, and it owns the whole
 * decision: which root (external by default, so the checkout is never touched),
 * whether the change is structurally complete, and whether an archive replay is
 * a success. Everything it calls is pure filesystem work under `host/openspec/`.
 */

export type OpenSpecOpInput = z.infer<typeof openspecOpInputSchema>;
export type OpenSpecOpOutput = z.infer<typeof openspecOpOutputSchema>;

export interface OpenSpecHostContext {
  /** BB data directory that owns the external spec root. */
  readonly hostDataDir: string;
  /** Overrides the slug derived from the repository path. */
  readonly projectKey?: string;
  /** `auto` (default) prefers an existing root; `external` never uses the repo. */
  readonly mode?: OpenSpecRootMode;
}

/** Resolve the effective root for one repository under this host. */
export function openSpecRootFor(
  repoPath: string,
  context: OpenSpecHostContext,
): OpenSpecRoot {
  return resolveOpenSpecRoot({
    repoPath,
    hostDataDir: context.hostDataDir,
    ...(context.projectKey === undefined ? {} : { projectKey: context.projectKey }),
    ...(context.mode === undefined ? {} : { mode: context.mode }),
  });
}

/**
 * Dispatch one OpenSpec operation.
 *
 * A structural validation failure is reported as `ok: false` (the kernel turns
 * that into a node failure with the digest pointing at the exact report), while
 * an invalid id or an escaping path throws: those are caller bugs, not verdicts.
 */
export async function executeOpenSpecOp(
  input: OpenSpecOpInput,
  context: OpenSpecHostContext,
): Promise<OpenSpecOpOutput> {
  const root = openSpecRootFor(input.repoPath, context);

  switch (input.op) {
    case "validate": {
      const result = await validateChange({
        root,
        changeId: input.changeId,
        repoPath: input.repoPath,
      });
      return {
        ok: result.ok,
        op: "validate",
        outputDigest: sha256Hex(result.report),
        archivedPath: null,
      };
    }
    case "archive": {
      const result = archiveChange({ root, changeId: input.changeId });
      return {
        ok: result.archived,
        op: "archive",
        outputDigest: sha256Hex(result.report),
        archivedPath: result.archivedPath,
      };
    }
    case "list":
      return {
        ok: true,
        op: "list",
        archivedPath: null,
        changes: listChanges(root).map((entry) => ({
          ...entry, specFiles: [...entry.specFiles],
        })),
      };
    case "read": {
      const change = readChange({ root, changeId: input.changeId });
      return { ok: change.exists, op: "read", archivedPath: null, change };
    }
    case "create": {
      const result = createChange({
        root,
        changeId: input.changeId,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.files === undefined ? {} : { files: input.files }),
        ...(input.overwrite === undefined ? {} : { overwrite: input.overwrite }),
      });
      return {
        ok: true, op: "create", archivedPath: null,
        create: { ...result, written: [...result.written] },
      };
    }
    case "update": {
      const result = updateFile({
        root,
        changeId: input.changeId,
        relativePath: input.relativePath,
        content: input.content,
      });
      return { ok: true, op: "update", archivedPath: null, update: result };
    }
    default:
      throw new Error(`OPENSPEC_UNSUPPORTED_OP: ${String((input as { op?: unknown }).op)}`);
  }
}

export {
  CHANGE_ID_PATTERN,
  ARCHIVE_DIR_NAME,
  CHANGES_DIR_NAME,
  OPENSPEC_DIR_NAME,
  SPECS_DIR_NAME,
  assertChangeId,
  assertWithinRoot,
  changePathFor,
  externalOpenSpecRoot,
  findArchivedChanges,
  normalizeChangeRelativePath,
  projectKeyForRepo,
  resolveOpenSpecRoot,
} from "./paths.ts";
export type {
  ArchivedChangeLocation,
  OpenSpecLocation,
  OpenSpecRoot,
  OpenSpecRootMode,
  OpenSpecRootRequest,
} from "./paths.ts";

export {
  MAX_CHANGE_FILE_BYTES,
  MAX_SPEC_DEPTH,
  MAX_SPEC_READ_BYTES,
  MAX_SPEC_READ_FILES,
  createChange,
  listChanges,
  parseTaskProgress,
  readChange,
  updateFile,
} from "./crud.ts";
export type {
  CreateChangeInput,
  CreateChangeResult,
  OpenSpecChangeFiles,
  OpenSpecChangeSummary,
  OpenSpecTaskProgress,
  ReadChangeResult,
  UpdateFileInput,
  UpdateFileResult,
} from "./crud.ts";

export { archiveChange, probeOpenSpecCli, validateChange } from "./validate-archive.ts";
export type {
  ArchiveChangeInput,
  ArchiveChangeResult,
  OpenSpecIssueCode,
  OpenSpecValidationIssue,
  OpenSpecValidationResult,
  ValidateChangeInput,
} from "./validate-archive.ts";
