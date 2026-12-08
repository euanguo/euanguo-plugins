import { execFile } from "node:child_process";
import {
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  installNativeRuntimeOverlay,
  loadUpstreamCodeModule,
  probeNativePackages,
  tryResolvePluginRoot,
} from "../bridge/upstream-loader.ts";
import type { CodeGraphOverviewDto } from "../lib/schemas/evolve.ts";

const execFileAsync = promisify(execFile);

const MAX_SANDBOX_FILES = 50_000;
const IGNORED_DIRS = new Set([
  ".git",
  ".codegraph",
  ".evolve",
  ".agent-memory",
  ".workflow",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".venv",
  "target",
  "__pycache__",
]);

const INTERNAL_PREFIXES = [".git/", ".codegraph/", ".evolve/", ".agent-memory/", ".workflow/"];

export interface SandboxStatsMeta {
  readonly status: "ready" | "error";
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly fileCount: number;
  readonly updatedAt: number;
  readonly error: string | null;
}

export function sandboxDirFor(
  hostDataDir: string,
  projectKey: string,
  worktreeKey: string,
): string {
  return path.join(hostDataDir, "codegraph-sandboxes", projectKey, worktreeKey);
}

function sandboxMetaPath(sandboxRoot: string): string {
  return path.join(path.dirname(sandboxRoot), `${path.basename(sandboxRoot)}.meta.json`);
}

function readSandboxMeta(sandboxRoot: string): SandboxStatsMeta | null {
  const filePath = sandboxMetaPath(sandboxRoot);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as SandboxStatsMeta;
  } catch {
    return null;
  }
}

function writeSandboxMeta(sandboxRoot: string, meta: SandboxStatsMeta): void {
  mkdirSync(path.dirname(sandboxRoot), { recursive: true });
  writeFileSync(sandboxMetaPath(sandboxRoot), JSON.stringify(meta), "utf8");
}

function isInternalRelPath(relPath: string): boolean {
  const posixRel = relPath.replaceAll("\\", "/");
  return (
    INTERNAL_PREFIXES.some((prefix) => posixRel.startsWith(prefix)) ||
    posixRel === ".git" ||
    posixRel === ".codegraph" ||
    posixRel === ".evolve"
  );
}

function safeReadDirents(dirPath: string): Dirent[] {
  try {
    return readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
}

function walkWorkspaceFallback(worktreeRoot: string): string[] {
  const collected: string[] = [];
  const stack: string[] = [""];

  while (stack.length > 0 && collected.length < MAX_SANDBOX_FILES) {
    const relDir = stack.pop();
    if (relDir === undefined) break;
    const absDir = relDir ? path.join(worktreeRoot, relDir) : worktreeRoot;
    const entries = safeReadDirents(absDir);
    for (const entry of entries) {
      if (collected.length >= MAX_SANDBOX_FILES) break;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        stack.push(relDir ? path.join(relDir, entry.name) : entry.name);
      } else if (entry.isFile()) {
        const relFile = relDir ? path.join(relDir, entry.name) : entry.name;
        if (!isInternalRelPath(relFile)) {
          collected.push(relFile.replaceAll("\\", "/"));
        }
      }
    }
  }
  return collected;
}

export async function listWorktreeSourceFiles(worktreeRoot: string): Promise<string[]> {
  if (!existsSync(worktreeRoot)) return [];
  const dotGit = path.join(worktreeRoot, ".git");
  if (existsSync(dotGit)) {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        {
          cwd: worktreeRoot,
          timeout: 15_000,
          maxBuffer: 20 * 1024 * 1024,
        },
      );
      const files = stdout
        .split("\0")
        .map((value) => value.trim())
        .filter((value) => value.length > 0 && !isInternalRelPath(value))
        .slice(0, MAX_SANDBOX_FILES);
      if (files.length > 0) return files;
    } catch {
      // Fallback to directory walk if git binary fails or repo has unusual state.
    }
  }
  return walkWorkspaceFallback(worktreeRoot);
}

function pruneStaleSandboxEntries(
  sandboxRoot: string,
  desiredFiles: ReadonlySet<string>,
  relDir = "",
): boolean {
  const absDir = relDir ? path.join(sandboxRoot, relDir) : sandboxRoot;
  const entries = safeReadDirents(absDir);

  let empty = true;
  for (const entry of entries) {
    if (!relDir && entry.name === ".codegraph") {
      empty = false;
      continue;
    }
    const relPath = (relDir ? `${relDir}/${entry.name}` : entry.name).replaceAll("\\", "/");
    const absPath = path.join(absDir, entry.name);

    if (entry.isSymbolicLink() || entry.isFile()) {
      if (!desiredFiles.has(relPath)) {
        rmSync(absPath, { force: true });
      } else {
        empty = false;
      }
      continue;
    }
    if (entry.isDirectory()) {
      const childEmpty = pruneStaleSandboxEntries(sandboxRoot, desiredFiles, relPath);
      if (childEmpty) {
        rmSync(absPath, { recursive: true, force: true });
      } else {
        empty = false;
      }
    }
  }
  return empty;
}

/**
 * Mirrors source files from a business worktree into an isolated external symlink-forest sandbox.
 * Business repo receives zero writes and zero `.codegraph` / `.git/info/exclude` mutations.
 */
export async function syncWorktreeSymlinkSandbox(args: {
  readonly worktreePath: string;
  readonly sandboxRoot: string;
}): Promise<number> {
  const resolvedWorktree = realpathSync(args.worktreePath);
  mkdirSync(args.sandboxRoot, { recursive: true });

  const relFiles = await listWorktreeSourceFiles(resolvedWorktree);
  const desired = new Set<string>();
  for (const rel of relFiles) {
    const normalized = path.posix.normalize(rel.replaceAll("\\", "/"));
    if (normalized.startsWith("..") || path.posix.isAbsolute(normalized)) continue;
    const targetFile = path.join(resolvedWorktree, normalized);
    if (!existsSync(targetFile)) continue;
    try {
      if (!statSync(targetFile).isFile()) continue;
    } catch {
      continue;
    }
    desired.add(normalized);
  }

  pruneStaleSandboxEntries(args.sandboxRoot, desired);

  for (const rel of desired) {
    const linkPath = path.join(args.sandboxRoot, rel);
    const targetPath = path.join(resolvedWorktree, rel);
    mkdirSync(path.dirname(linkPath), { recursive: true });
    try {
      const st = lstatSync(linkPath);
      if (st.isSymbolicLink() && readlinkSync(linkPath) === targetPath) {
        continue;
      }
      rmSync(linkPath, { recursive: true, force: true });
    } catch {
      // Missing linkPath; create below.
    }
    symlinkSync(targetPath, linkPath);
  }

  return desired.size;
}

export async function getReadOnlyWorktreeActivity(worktreePath: string): Promise<{
  isGit: boolean;
  branch: string | null;
  headSha: string | null;
  dirtyFiles: string[];
  dirtyCount: number;
}> {
  if (!existsSync(worktreePath) || !existsSync(path.join(worktreePath, ".git"))) {
    return {
      isGit: false,
      branch: null,
      headSha: null,
      dirtyFiles: [],
      dirtyCount: 0,
    };
  }
  const run = async (gitArgs: string[]): Promise<string | null> => {
    try {
      const { stdout } = await execFileAsync("git", gitArgs, {
        cwd: worktreePath,
        timeout: 8_000,
        maxBuffer: 2 * 1024 * 1024,
      });
      return stdout.trim();
    } catch {
      return null;
    }
  };

  const [branchRaw, headSha, statusRaw] = await Promise.all([
    run(["rev-parse", "--abbrev-ref", "HEAD"]),
    run(["rev-parse", "HEAD"]),
    run(["status", "--porcelain"]),
  ]);

  const dirtyFiles = statusRaw
    ? statusRaw
        .split(/\r?\n/u)
        .map((line) => line.slice(3).trim())
        .filter((line) => line.length > 0)
        .slice(0, 100)
    : [];

  return {
    isGit: true,
    branch: branchRaw && branchRaw !== "HEAD" ? branchRaw : null,
    headSha,
    dirtyFiles,
    dirtyCount: dirtyFiles.length,
  };
}

export function probeHostCodegraph(
  hostDataDir: string,
  pluginRootHint?: string | null,
): {
  pluginRoot: string | null;
  codegraphAvailable: boolean;
  codegraphError: string | null;
} {
  const pluginRoot = tryResolvePluginRoot(import.meta.url, [pluginRootHint]);
  const probe = probeNativePackages({ pluginRoot, storageRoot: hostDataDir });
  return {
    pluginRoot,
    codegraphAvailable: probe.codegraphAvailable,
    codegraphError: probe.codegraphError,
  };
}

export async function installHostCodegraphRuntime(
  hostDataDir: string,
  options?: {
    readonly pluginRootHint?: string | null;
    readonly upstreamVersion?: string;
  },
): Promise<{
  ok: boolean;
  runtimeDir: string;
  codegraphAvailable: boolean;
  error: string | null;
}> {
  const pluginRoot = tryResolvePluginRoot(import.meta.url, [
    options?.pluginRootHint,
  ]);
  const result = await installNativeRuntimeOverlay({
    pluginRoot,
    storageRoot: hostDataDir,
    upstreamVersion: options?.upstreamVersion,
  });
  const probe = probeNativePackages({ pluginRoot, storageRoot: hostDataDir });
  return {
    ok: result.ok && probe.codegraphAvailable,
    runtimeDir: result.runtimeDir,
    codegraphAvailable: probe.codegraphAvailable,
    error: result.error ?? probe.codegraphError,
  };
}

export async function getSandboxCodegraphStatus(args: {
  readonly hostDataDir: string;
  readonly projectKey: string;
  readonly worktreeKey: string;
  readonly pluginRootHint?: string | null;
}): Promise<{
  codegraphAvailable: boolean;
  codegraphError: string | null;
  status: "unindexed" | "indexing" | "ready" | "error" | "unavailable";
  sandboxRoot: string;
  nodeCount: number;
  edgeCount: number;
  fileCount: number;
  updatedAt: number | null;
  error: string | null;
}> {
  const probe = probeHostCodegraph(args.hostDataDir, args.pluginRootHint);
  const sandboxRoot = sandboxDirFor(
    args.hostDataDir,
    args.projectKey,
    args.worktreeKey,
  );
  if (!probe.codegraphAvailable) {
    return {
      codegraphAvailable: false,
      codegraphError: probe.codegraphError,
      status: "unavailable",
      sandboxRoot,
      nodeCount: 0,
      edgeCount: 0,
      fileCount: 0,
      updatedAt: null,
      error: probe.codegraphError,
    };
  }

  const meta = readSandboxMeta(sandboxRoot);
  if (!existsSync(path.join(sandboxRoot, ".codegraph"))) {
    return {
      codegraphAvailable: true,
      codegraphError: null,
      status: meta?.status === "error" ? "error" : "unindexed",
      sandboxRoot,
      nodeCount: 0,
      edgeCount: 0,
      fileCount: 0,
      updatedAt: meta?.updatedAt ?? null,
      error: meta?.error ?? null,
    };
  }

  try {
    const { code } = await loadUpstreamCodeModule({
      pluginRoot: probe.pluginRoot,
      storageRoot: args.hostDataDir,
    });
    if (code.CodeGraph.hasActiveLock(sandboxRoot)) {
      return {
        codegraphAvailable: true,
        codegraphError: null,
        status: "indexing",
        sandboxRoot,
        nodeCount: meta?.nodeCount ?? 0,
        edgeCount: meta?.edgeCount ?? 0,
        fileCount: meta?.fileCount ?? 0,
        updatedAt: meta?.updatedAt ?? null,
        error: null,
      };
    }
    const ready = code.CodeGraph.hasReadyIndex(sandboxRoot);
    return {
      codegraphAvailable: true,
      codegraphError: null,
      status: ready ? "ready" : meta?.status === "error" ? "error" : "unindexed",
      sandboxRoot,
      nodeCount: meta?.nodeCount ?? 0,
      edgeCount: meta?.edgeCount ?? 0,
      fileCount: meta?.fileCount ?? 0,
      updatedAt: meta?.updatedAt ?? null,
      error: meta?.error ?? null,
    };
  } catch (error) {
    return {
      codegraphAvailable: true,
      codegraphError: null,
      status: "error",
      sandboxRoot,
      nodeCount: meta?.nodeCount ?? 0,
      edgeCount: meta?.edgeCount ?? 0,
      fileCount: meta?.fileCount ?? 0,
      updatedAt: meta?.updatedAt ?? null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function indexSandboxCodegraph(args: {
  readonly hostDataDir: string;
  readonly projectKey: string;
  readonly worktreeKey: string;
  readonly worktreePath: string;
  readonly mode: "sync" | "rebuild";
  readonly pluginRootHint?: string | null;
  readonly onProgress?: (progress: {
    phase: string;
    current: number;
    total: number;
  }) => void;
}): Promise<{
  ok: boolean;
  sandboxRoot: string;
  filesSynced: number;
  nodeCount: number;
  edgeCount: number;
  fileCount: number;
  updatedAt: number;
  error: string | null;
}> {
  const probe = probeHostCodegraph(args.hostDataDir, args.pluginRootHint);
  const sandboxRoot = sandboxDirFor(
    args.hostDataDir,
    args.projectKey,
    args.worktreeKey,
  );
  if (!probe.codegraphAvailable) {
    return {
      ok: false,
      sandboxRoot,
      filesSynced: 0,
      nodeCount: 0,
      edgeCount: 0,
      fileCount: 0,
      updatedAt: Date.now(),
      error: probe.codegraphError ?? "CodeGraph native binary is unavailable on this host",
    };
  }

  try {
    const filesSynced = await syncWorktreeSymlinkSandbox({
      worktreePath: args.worktreePath,
      sandboxRoot,
    });
    const { code, packageAnchorDir } = await loadUpstreamCodeModule({
      pluginRoot: probe.pluginRoot,
      storageRoot: args.hostDataDir,
    });
    const graph = new code.CodeGraph(sandboxRoot, {
      autoRefresh: false,
      onProgress: (p) => {
        args.onProgress?.({
          phase: p.phase,
          current: p.current,
          total: p.total,
        });
      },
    });

    if (args.mode === "rebuild" || !code.CodeGraph.hasReadyIndex(sandboxRoot)) {
      const res = await graph.build();
      const updatedAt = Date.now();
      writeSandboxMeta(sandboxRoot, {
        status: "ready",
        nodeCount: res.nodeCount,
        edgeCount: res.edgeCount,
        fileCount: res.fileCount,
        updatedAt,
        error: null,
      });
      return {
        ok: true,
        sandboxRoot,
        filesSynced,
        nodeCount: res.nodeCount,
        edgeCount: res.edgeCount,
        fileCount: res.fileCount,
        updatedAt,
        error: null,
      };
    }

    await graph.sync();
    // Query node count accurately by forcing a quick stats read via build-free check or search fallback:
    const previous = readSandboxMeta(sandboxRoot);
    const updatedAt = Date.now();
    // Upstream CodeGraph does not expose getStats() directly without private read(); search '*' or query DB count:
    const { DatabaseSync } = await import("node:sqlite");
    const { createRequire } = await import("node:module");
    const req = createRequire(path.join(packageAnchorDir, "package.json"));
    const cgSdk = req("@colbymchenry/codegraph") as {
      getDatabasePath(root: string): string;
    };
    let nodeCount = previous?.nodeCount ?? 0;
    let edgeCount = previous?.edgeCount ?? 0;
    let fileCount = filesSynced;
    const dbPath = cgSdk.getDatabasePath(sandboxRoot);
    if (existsSync(dbPath)) {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const nRow = db.prepare("SELECT COUNT(*) AS c FROM nodes").get() as { c: number } | undefined;
        const eRow = db.prepare("SELECT COUNT(*) AS c FROM edges").get() as { c: number } | undefined;
        const fRow = db.prepare("SELECT COUNT(DISTINCT file_path) AS c FROM nodes").get() as
          | { c: number }
          | undefined;
        nodeCount = Number(nRow?.c ?? nodeCount);
        edgeCount = Number(eRow?.c ?? edgeCount);
        fileCount = Number(fRow?.c ?? filesSynced);
      } finally {
        db.close();
      }
    }

    writeSandboxMeta(sandboxRoot, {
      status: "ready",
      nodeCount,
      edgeCount,
      fileCount,
      updatedAt,
      error: null,
    });
    return {
      ok: true,
      sandboxRoot,
      filesSynced,
      nodeCount,
      edgeCount,
      fileCount,
      updatedAt,
      error: null,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const updatedAt = Date.now();
    writeSandboxMeta(sandboxRoot, {
      status: "error",
      nodeCount: 0,
      edgeCount: 0,
      fileCount: 0,
      updatedAt,
      error: msg,
    });
    return {
      ok: false,
      sandboxRoot,
      filesSynced: 0,
      nodeCount: 0,
      edgeCount: 0,
      fileCount: 0,
      updatedAt,
      error: msg,
    };
  }
}

export async function searchSandboxCodegraph(args: {
  readonly hostDataDir: string;
  readonly projectKey: string;
  readonly worktreeKey: string;
  readonly query: string;
  readonly limit?: number;
  readonly paths?: readonly string[];
  readonly pluginRootHint?: string | null;
}): Promise<
  Array<{
    id: string;
    name: string;
    qualifiedName: string | null;
    kind: string;
    filePath: string;
    startLine: number;
    endLine: number;
    score: number;
    signature: string | null;
  }>
> {
  const probe = probeHostCodegraph(args.hostDataDir, args.pluginRootHint);
  if (!probe.codegraphAvailable) return [];
  const sandboxRoot = sandboxDirFor(
    args.hostDataDir,
    args.projectKey,
    args.worktreeKey,
  );
  if (!existsSync(path.join(sandboxRoot, ".codegraph"))) return [];

  const { code } = await loadUpstreamCodeModule({
    pluginRoot: probe.pluginRoot,
    storageRoot: args.hostDataDir,
  });
  const graph = new code.CodeGraph(sandboxRoot, { autoRefresh: false });
  const hits = await graph.search(args.query, args.limit ?? 15, {
    paths: args.paths,
  });
  return hits.map((hit) => ({
    id: hit.node.id,
    name: hit.node.name,
    qualifiedName: hit.node.qualifiedName ?? null,
    kind: hit.node.kind,
    filePath: hit.node.filePath,
    startLine: hit.node.startLine,
    endLine: hit.node.endLine,
    score: hit.score,
    signature: hit.node.signature ?? null,
  }));
}

export async function neighborsSandboxCodegraph(args: {
  readonly hostDataDir: string;
  readonly projectKey: string;
  readonly worktreeKey: string;
  readonly symbolId: string;
  readonly direction: "callers" | "callees";
  readonly depth?: number;
  readonly pluginRootHint?: string | null;
}): Promise<{
  symbol: {
    id: string;
    name: string;
    qualifiedName: string | null;
    kind: string;
    filePath: string;
    startLine: number;
    endLine: number;
    score: number;
    signature: string | null;
    content: string;
  };
  neighbors: Array<{
    id: string;
    name: string;
    kind: string;
    filePath: string;
    startLine: number;
    edgeKind: string;
  }>;
}> {
  const probe = probeHostCodegraph(args.hostDataDir, args.pluginRootHint);
  if (!probe.codegraphAvailable) {
    throw new Error("CodeGraph native binary is unavailable on this host");
  }
  const sandboxRoot = sandboxDirFor(
    args.hostDataDir,
    args.projectKey,
    args.worktreeKey,
  );
  const { code } = await loadUpstreamCodeModule({
    pluginRoot: probe.pluginRoot,
    storageRoot: args.hostDataDir,
  });
  const graph = new code.CodeGraph(sandboxRoot, { autoRefresh: false });
  const [sym, nbrs] = await Promise.all([
    graph.getSymbol(args.symbolId),
    graph.neighbors(args.symbolId, args.direction, args.depth ?? 1),
  ]);
  return {
    symbol: {
      id: sym.id,
      name: sym.title,
      qualifiedName: sym.title,
      kind: sym.kind,
      filePath: sym.path,
      startLine: sym.startLine,
      endLine: sym.endLine,
      score: 1,
      signature: sym.signature ?? null,
      content: sym.content,
    },
    neighbors: nbrs.map((item) => ({
      id: item.node.id,
      name: item.node.name,
      kind: item.node.kind,
      filePath: item.node.filePath,
      startLine: item.node.startLine,
      edgeKind: item.edge.kind,
    })),
  };
}

export async function overviewSandboxCodegraph(args: {
  readonly hostDataDir: string;
  readonly projectKey: string;
  readonly worktreeKey: string;
  readonly hubLimit?: number;
  readonly fileLimit?: number;
  readonly edgeLimit?: number;
  readonly pluginRootHint?: string | null;
}): Promise<CodeGraphOverviewDto> {
  const empty: CodeGraphOverviewDto = {
    indexed: false,
    stats: { files: 0, symbols: 0, edges: 0 },
    kindCounts: [],
    hubs: [],
    files: [],
    fileEdges: [],
  };
  const probe = probeHostCodegraph(args.hostDataDir, args.pluginRootHint);
  if (!probe.codegraphAvailable) return empty;
  const sandboxRoot = sandboxDirFor(
    args.hostDataDir,
    args.projectKey,
    args.worktreeKey,
  );
  if (!existsSync(path.join(sandboxRoot, ".codegraph"))) return empty;

  const { code } = await loadUpstreamCodeModule({
    pluginRoot: probe.pluginRoot,
    storageRoot: args.hostDataDir,
  });
  const graph = new code.CodeGraph(sandboxRoot, { autoRefresh: false });
  if (typeof graph.getOverview !== "function") {
    return empty;
  }
  const ov = await Promise.resolve(
    graph.getOverview({
      hubLimit: args.hubLimit,
      fileLimit: args.fileLimit,
      edgeLimit: args.edgeLimit,
    }),
  );
  return {
    indexed: Boolean(ov.indexed),
    stats: {
      files: ov.stats?.files ?? 0,
      symbols: ov.stats?.symbols ?? 0,
      edges: ov.stats?.edges ?? 0,
    },
    kindCounts: [...(ov.kindCounts ?? [])],
    hubs: [...(ov.hubs ?? [])],
    files: [...(ov.files ?? [])],
    fileEdges: [...(ov.fileEdges ?? [])],
  };
}

export function cleanSandboxCodegraph(args: {
  readonly hostDataDir: string;
  readonly projectKey: string;
  readonly worktreeKey: string | null;
}): number {
  const projectDir = path.join(args.hostDataDir, "codegraph-sandboxes", args.projectKey);
  if (!existsSync(projectDir)) return 0;

  if (args.worktreeKey) {
    const dir = sandboxDirFor(args.hostDataDir, args.projectKey, args.worktreeKey);
    const meta = sandboxMetaPath(dir);
    let count = 0;
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
      count += 1;
    }
    if (existsSync(meta)) {
      rmSync(meta, { force: true });
    }
    return count;
  }

  const entries = readdirSync(projectDir);
  rmSync(projectDir, { recursive: true, force: true });
  return entries.length;
}
