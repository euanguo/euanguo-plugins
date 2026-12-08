import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import type * as CloseoutMod from "../vendor/self-evolving-workflow/dist/closeout.js";
import type * as CodeMod from "../vendor/self-evolving-workflow/dist/code.js";
import type * as IndexMod from "../vendor/self-evolving-workflow/dist/index.js";
import type * as KbMod from "../vendor/self-evolving-workflow/dist/kb.js";
import type * as MemoryMod from "../vendor/self-evolving-workflow/dist/memory.js";
import type * as MemoryConsolidateMod from "../vendor/self-evolving-workflow/dist/memory-consolidate.js";
import type * as SkillLearningsMod from "../vendor/self-evolving-workflow/dist/skill-learnings.js";
import type * as WikiMod from "../vendor/self-evolving-workflow/dist/wiki.js";
import type * as WikiChangeMod from "../vendor/self-evolving-workflow/dist/wiki-change.js";
import type * as WorkflowRuntimeMod from "../vendor/self-evolving-workflow/dist/workflow-runtime.js";
import type * as WorkflowSkillsMod from "../vendor/self-evolving-workflow/dist/workflow-skills.js";

const execFileAsync = promisify(execFile);

export interface UpstreamMetadata {
  readonly name: string;
  readonly repository: string;
  readonly version: string;
  readonly commit: string;
  readonly license: string;
}

export interface UpstreamCapabilities {
  readonly memory: boolean;
  readonly memoryConsolidate: boolean;
  readonly wiki: boolean;
  readonly kb: boolean;
  readonly closeout: boolean;
  readonly workflowRuntime: boolean;
  readonly workflowSkills: boolean;
  readonly skillLearnings: boolean;
  readonly knowledgeLint: boolean;
  readonly knowledgeTelemetry: boolean;
  readonly knowledgeExport: boolean;
  readonly wikiChange: boolean;
  readonly codegraphEntrypointPresent: boolean;
}

export type MemoryConsolidateAdapter = Pick<
  typeof MemoryConsolidateMod,
  | "classifyMemoryDynamic"
  | "consolidateMemories"
  | "maybeAutoConsolidate"
  | "renderConsolidateCompact"
>;

export interface KnowledgeLintAdapter {
  readonly lintKnowledge: typeof IndexMod.lintKnowledge;
  readonly renderKbLintCompact: typeof IndexMod.renderKbLintCompact;
}

export interface KnowledgeTelemetryAdapter {
  readonly computeKnowledgeAnalytics: typeof IndexMod.computeKnowledgeAnalytics;
  readonly listConflicts: typeof IndexMod.listConflicts;
  readonly resolveConflictById: typeof IndexMod.resolveConflictById;
  readonly getKnowledgeLineage: typeof IndexMod.getKnowledgeLineage;
  readonly listLineageEdges: typeof IndexMod.listLineageEdges;
  readonly recordLineageEdge?: typeof IndexMod.recordLineageEdge;
  readonly recordUsageEvent?: typeof IndexMod.recordUsageEvent;
  readonly syncLintConflicts: typeof IndexMod.syncLintConflicts;
  readonly recordQueryAndHits: typeof IndexMod.recordQueryAndHits;
}

export interface KnowledgeExportAdapter {
  readonly buildKnowledgeExportBundle: typeof IndexMod.buildKnowledgeExportBundle;
  readonly runKnowledgeExport: typeof IndexMod.runKnowledgeExport;
  readonly discoverExporterAdapters: typeof IndexMod.discoverExporterAdapters;
}

export interface WikiChangeAdapter {
  readonly listWikiChanges: typeof WikiChangeMod.listWikiChanges;
  readonly proposeWikiChange: typeof WikiChangeMod.proposeWikiChange;
  readonly applyWikiChange: typeof WikiChangeMod.applyWikiChange;
}

export interface UpstreamCoreBundle {
  readonly pluginRoot: string;
  readonly activeVendorRoot: string;
  readonly version: string;
  readonly capabilities: UpstreamCapabilities;
  readonly memory: Pick<typeof MemoryMod, "MemoryStore" | "defaultMemoryDbPath">;
  readonly memoryConsolidate: MemoryConsolidateAdapter | null;
  readonly wiki: Pick<typeof WikiMod, "Wiki" | "initWiki" | "readWikiPages">;
  readonly kb: typeof KbMod | null;
  readonly closeout: typeof CloseoutMod | null;
  readonly workflowRuntime: typeof WorkflowRuntimeMod | null;
  readonly workflowSkills: typeof WorkflowSkillsMod | null;
  readonly skillLearnings: Pick<
    typeof SkillLearningsMod,
    "learningBloat" | "readSkillLearnings" | "skillLearningUsage"
  > | null;
  readonly knowledgeLint: KnowledgeLintAdapter | null;
  readonly knowledgeTelemetry: KnowledgeTelemetryAdapter | null;
  readonly knowledgeExport: KnowledgeExportAdapter | null;
  readonly wikiChange: WikiChangeAdapter | null;
}

export interface UpstreamProbeReport {
  readonly pluginRoot: string;
  readonly activeVendorRoot: string | null;
  readonly upstreamLoaded: boolean;
  readonly upstreamError: string | null;
  readonly jiebaAvailable: boolean;
  readonly codegraphAvailable: boolean;
  readonly codegraphError: string | null;
  readonly metadata: UpstreamMetadata;
}

interface VendorPackageJson {
  readonly name?: string;
  readonly version?: string;
  readonly license?: string;
  readonly repository?: string | { readonly url?: string };
  readonly exports?: Record<string, string | Record<string, unknown>>;
  readonly dependencies?: Record<string, string>;
}

const DEFAULT_METADATA: UpstreamMetadata = {
  name: "self-evolving-workflow",
  repository: "https://github.com/catlog22/self-evolving-workflow",
  version: "0.10.0",
  commit: "unknown",
  license: "MIT",
};

const MCP_ONLY_UPSTREAM_DEPS = new Set([
  "@modelcontextprotocol/ext-apps",
  "@modelcontextprotocol/sdk",
  "zod",
]);

const cachedCoreByRoot = new Map<string, Promise<UpstreamCoreBundle>>();

async function importEsmFile<T>(absPath: string): Promise<T> {
  return (await import(pathToFileURL(absPath).href)) as T;
}

function readVendorPackageJson(vendorRoot: string): VendorPackageJson | null {
  const pkgPath = path.join(vendorRoot, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    return JSON.parse(readFileSync(pkgPath, "utf8")) as VendorPackageJson;
  } catch {
    return null;
  }
}

function extractExportTarget(entry: unknown): string | null {
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object") return null;
  const obj = entry as Record<string, unknown>;
  for (const condition of ["import", "default", "node"]) {
    const val = obj[condition];
    if (typeof val === "string") return val;
    const nested = extractExportTarget(val);
    if (nested) return nested;
  }
  return null;
}

function resolveEntryCandidates(
  vendorRoot: string,
  vendorPkg: VendorPackageJson | null,
  options: {
    readonly exportKeys: readonly string[];
    readonly fallbackRelPaths: readonly string[];
  },
): string[] {
  const seen = new Set<string>();
  const resolved: string[] = [];

  const pushCandidate = (relPath: string | null | undefined) => {
    if (!relPath) return;
    const abs = path.resolve(vendorRoot, relPath);
    if (!abs.startsWith(path.resolve(vendorRoot) + path.sep) && abs !== path.resolve(vendorRoot)) {
      return;
    }
    if (seen.has(abs) || !existsSync(abs)) return;
    seen.add(abs);
    resolved.push(abs);
  };

  const exportsField = vendorPkg?.exports;
  if (exportsField && typeof exportsField === "object") {
    for (const key of options.exportKeys) {
      pushCandidate(extractExportTarget(exportsField[key]));
    }
  }
  for (const rel of options.fallbackRelPaths) {
    pushCandidate(rel);
  }
  return resolved;
}

async function importFirstCandidate<T>(
  candidates: readonly string[],
  isCompatible?: (mod: Record<string, unknown>) => boolean,
): Promise<T | null> {
  for (const absPath of candidates) {
    try {
      const mod = await importEsmFile<Record<string, unknown>>(absPath);
      if (!isCompatible || isCompatible(mod)) {
        return mod as T;
      }
    } catch {
      // Try next export/fallback path cleanly so minor upstream moves don't break startup.
    }
  }
  return null;
}

function hasFunctions(mod: Record<string, unknown>, names: readonly string[]): boolean {
  return names.every((name) => typeof mod[name] === "function");
}

function hasObjectAndFunctions(
  mod: Record<string, unknown>,
  names: readonly string[],
): boolean {
  return names.every((name) => {
    const v = mod[name];
    return typeof v === "function" || (typeof v === "object" && v !== null);
  });
}

function normalizeRepositoryUrl(repo: VendorPackageJson["repository"]): string | null {
  if (!repo) return null;
  const raw = typeof repo === "string" ? repo : repo.url;
  if (!raw) return null;
  return raw.replace(/^git\+/u, "").replace(/\.git$/u, "");
}

export function resolvePluginRoot(
  startFileUrl = import.meta.url,
  fallbackRoots: readonly (string | null | undefined)[] = [],
): string {
  let cursor = path.dirname(fileURLToPath(startFileUrl));
  for (let depth = 0; depth < 6; depth += 1) {
    const marker = path.join(cursor, "vendor", "self-evolving-workflow", "package.json");
    if (existsSync(marker)) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  for (const candidate of fallbackRoots) {
    if (!candidate) continue;
    if (existsSync(path.join(candidate, "vendor", "self-evolving-workflow", "package.json"))) {
      return candidate;
    }
  }
  throw new Error(
    `Cannot locate embedded vendor/self-evolving-workflow from ${startFileUrl}`,
  );
}

export function tryResolvePluginRoot(
  startFileUrl = import.meta.url,
  fallbackRoots: readonly (string | null | undefined)[] = [],
): string | null {
  try {
    return resolvePluginRoot(startFileUrl, fallbackRoots);
  } catch {
    return null;
  }
}

export function readUpstreamMetadata(
  pluginRoot: string,
  activeVendorRoot?: string | null,
): UpstreamMetadata {
  const vendorRoot = activeVendorRoot ?? getBundledVendorRoot(pluginRoot);
  const pkg = readVendorPackageJson(vendorRoot);

  let lockMeta: Partial<UpstreamMetadata> = {};
  const filePath = path.join(pluginRoot, "vendor", "UPSTREAM.json");
  if (existsSync(filePath)) {
    try {
      lockMeta = JSON.parse(readFileSync(filePath, "utf8")) as Partial<UpstreamMetadata>;
    } catch {
      lockMeta = {};
    }
  }

  return {
    name: pkg?.name ?? lockMeta.name ?? DEFAULT_METADATA.name,
    repository:
      normalizeRepositoryUrl(pkg?.repository) ??
      lockMeta.repository ??
      DEFAULT_METADATA.repository,
    version: pkg?.version ?? lockMeta.version ?? DEFAULT_METADATA.version,
    commit: lockMeta.commit ?? DEFAULT_METADATA.commit,
    license: pkg?.license ?? lockMeta.license ?? DEFAULT_METADATA.license,
  };
}

export function getBundledVendorRoot(pluginRoot: string): string {
  return path.join(pluginRoot, "vendor", "self-evolving-workflow");
}

export function getNativeRuntimeRoot(storageRoot: string): string {
  return path.join(storageRoot, "native-runtime");
}

export function getRuntimeVendorRoot(
  pluginRoot: string | null,
  storageRoot?: string | null,
): string | null {
  if (storageRoot) {
    const runtimeRoot = getNativeRuntimeRoot(storageRoot);
    const localVendor = path.join(runtimeRoot, "vendor", "self-evolving-workflow");
    if (existsSync(path.join(localVendor, "package.json"))) {
      return localVendor;
    }
    const npmVendor = path.join(runtimeRoot, "node_modules", "self-evolving-workflow");
    if (existsSync(path.join(npmVendor, "package.json"))) {
      return npmVendor;
    }
  }
  return pluginRoot ? getBundledVendorRoot(pluginRoot) : null;
}

function testRequireInRoot(rootDir: string, moduleName: string): {
  ok: boolean;
  error: string | null;
} {
  try {
    const pkgAnchor = path.join(rootDir, "package.json");
    if (!existsSync(pkgAnchor)) {
      return { ok: false, error: `Missing package.json under ${rootDir}` };
    }
    const req = createRequire(pkgAnchor);
    req(moduleName);
    return { ok: true, error: null };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function probeNativePackages(args: {
  readonly pluginRoot: string | null;
  readonly storageRoot?: string | null;
}): {
  readonly activeRoot: string | null;
  readonly jiebaAvailable: boolean;
  readonly jiebaError: string | null;
  readonly codegraphAvailable: boolean;
  readonly codegraphError: string | null;
} {
  const candidates: string[] = [];
  if (args.storageRoot) {
    const runtimeDir = getNativeRuntimeRoot(args.storageRoot);
    if (existsSync(path.join(runtimeDir, "package.json"))) {
      candidates.push(runtimeDir);
    }
  }
  if (args.pluginRoot) {
    candidates.push(args.pluginRoot);
  }

  let bestRoot: string | null = args.pluginRoot;
  let jiebaOk = false;
  let jiebaErr: string | null = null;
  let cgOk = false;
  let cgErr: string | null =
    candidates.length === 0
      ? "Host CodeGraph runtime has not been installed yet."
      : null;

  for (const dir of candidates) {
    const jiebaRes = testRequireInRoot(dir, "@node-rs/jieba");
    const cgRes = testRequireInRoot(dir, "@colbymchenry/codegraph");
    if (jiebaRes.ok && cgRes.ok) {
      return {
        activeRoot: dir,
        jiebaAvailable: true,
        jiebaError: null,
        codegraphAvailable: true,
        codegraphError: null,
      };
    }
    if (!jiebaOk && jiebaRes.ok) {
      jiebaOk = true;
      jiebaErr = null;
      bestRoot = dir;
    } else if (jiebaErr === null && !jiebaRes.ok) {
      jiebaErr = jiebaRes.error;
    }
    if (!cgOk && cgRes.ok) {
      cgOk = true;
      cgErr = null;
      bestRoot = dir;
    } else if (cgErr === null && !cgRes.ok) {
      cgErr = cgRes.error;
    }
  }

  return {
    activeRoot: bestRoot,
    jiebaAvailable: jiebaOk,
    jiebaError: jiebaErr,
    codegraphAvailable: cgOk,
    codegraphError: cgErr,
  };
}

export function loadUpstreamCore(args: {
  readonly pluginRoot: string;
  readonly storageRoot?: string | null;
}): Promise<UpstreamCoreBundle> {
  const probe = probeNativePackages({
    pluginRoot: args.pluginRoot,
    storageRoot: args.storageRoot,
  });
  const activeVendorRoot =
    (probe.activeRoot !== args.pluginRoot && args.storageRoot
      ? getRuntimeVendorRoot(args.pluginRoot, args.storageRoot)
      : getBundledVendorRoot(args.pluginRoot)) ??
    getBundledVendorRoot(args.pluginRoot);

  const cacheKey = `${args.pluginRoot}::${activeVendorRoot}`;
  const cached = cachedCoreByRoot.get(cacheKey);
  if (cached) return cached;

  const promise = (async (): Promise<UpstreamCoreBundle> => {
    const vendorPkg = readVendorPackageJson(activeVendorRoot);

    const [
      indexMod,
      memoryRaw,
      memoryConsolidateRaw,
      wikiRaw,
      kb,
      closeout,
      workflowRuntime,
      workflowSkills,
      knowledgeLintRaw,
      knowledgeTelemetryRaw,
      knowledgeExportRaw,
      wikiChangeRaw,
      skillLearningsRaw,
    ] = await Promise.all([
      importFirstCandidate<typeof IndexMod>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: ["."],
          fallbackRelPaths: ["dist/index.js"],
        }),
      ),
      importFirstCandidate<UpstreamCoreBundle["memory"]>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: ["./memory", "."],
          fallbackRelPaths: ["dist/memory.js", "dist/index.js"],
        }),
        (m) => hasObjectAndFunctions(m, ["MemoryStore"]),
      ),
      importFirstCandidate<MemoryConsolidateAdapter>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: [".", "./memory-consolidate"],
          fallbackRelPaths: ["dist/index.js", "dist/memory-consolidate.js"],
        }),
        (m) =>
          hasFunctions(m, [
            "classifyMemoryDynamic",
            "consolidateMemories",
            "maybeAutoConsolidate",
            "renderConsolidateCompact",
          ]),
      ),
      importFirstCandidate<UpstreamCoreBundle["wiki"]>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: ["./wiki", "."],
          fallbackRelPaths: ["dist/wiki.js", "dist/index.js"],
        }),
        (m) => hasObjectAndFunctions(m, ["Wiki", "initWiki"]),
      ),
      importFirstCandidate<typeof KbMod>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: ["./kb", "."],
          fallbackRelPaths: ["dist/kb.js", "dist/index.js"],
        }),
        (m) => hasObjectAndFunctions(m, ["KnowledgeStore"]),
      ),
      importFirstCandidate<typeof CloseoutMod>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: ["./closeout", "."],
          fallbackRelPaths: ["dist/closeout.js", "dist/index.js"],
        }),
        (m) => hasFunctions(m, ["harvestConversation"]),
      ),
      importFirstCandidate<typeof WorkflowRuntimeMod>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: ["./workflow-runtime", "./orchestrator", "."],
          fallbackRelPaths: ["dist/workflow-runtime.js", "dist/index.js"],
        }),
        (m) => hasObjectAndFunctions(m, ["WorkflowStore"]),
      ),
      importFirstCandidate<typeof WorkflowSkillsMod>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: ["./workflow-skills", "."],
          fallbackRelPaths: ["dist/workflow-skills.js", "dist/index.js"],
        }),
        (m) => hasFunctions(m, ["bindWorkflowSkill"]),
      ),
      importFirstCandidate<KnowledgeLintAdapter>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: [".", "./knowledge-lint"],
          fallbackRelPaths: ["dist/index.js", "dist/knowledge-lint.js"],
        }),
        (m) => hasFunctions(m, ["lintKnowledge", "renderKbLintCompact"]),
      ),
      importFirstCandidate<KnowledgeTelemetryAdapter>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: [".", "./knowledge-telemetry"],
          fallbackRelPaths: ["dist/index.js", "dist/knowledge-telemetry.js"],
        }),
        (m) =>
          hasFunctions(m, [
            "computeKnowledgeAnalytics",
            "listConflicts",
            "resolveConflictById",
            "getKnowledgeLineage",
            "listLineageEdges",
            "syncLintConflicts",
            "recordQueryAndHits",
          ]),
      ),
      importFirstCandidate<KnowledgeExportAdapter>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: [".", "./knowledge-export"],
          fallbackRelPaths: ["dist/index.js", "dist/knowledge-export.js"],
        }),
        (m) =>
          hasFunctions(m, [
            "buildKnowledgeExportBundle",
            "runKnowledgeExport",
            "discoverExporterAdapters",
          ]),
      ),
      importFirstCandidate<WikiChangeAdapter>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: ["./wiki-change", "."],
          fallbackRelPaths: ["dist/wiki-change.js", "dist/index.js"],
        }),
        (m) =>
          hasFunctions(m, [
            "listWikiChanges",
            "proposeWikiChange",
            "applyWikiChange",
          ]),
      ),
      importFirstCandidate<typeof SkillLearningsMod>(
        resolveEntryCandidates(activeVendorRoot, vendorPkg, {
          exportKeys: ["./skill-learnings"],
          fallbackRelPaths: ["dist/skill-learnings.js"],
        }),
        (m) => hasFunctions(m, ["learningBloat", "skillLearningUsage"]),
      ),
    ]);

    const memoryMod =
      memoryRaw ??
      (indexMod && hasObjectAndFunctions(indexMod as unknown as Record<string, unknown>, ["MemoryStore"])
        ? (indexMod as unknown as UpstreamCoreBundle["memory"])
        : null);
    const wikiMod =
      wikiRaw ??
      (indexMod && hasObjectAndFunctions(indexMod as unknown as Record<string, unknown>, ["Wiki", "initWiki"])
        ? (indexMod as unknown as UpstreamCoreBundle["wiki"])
        : null);

    if (!memoryMod || !wikiMod) {
      throw new Error(
        `Upstream self-evolving-workflow at ${activeVendorRoot} does not expose required MemoryStore/Wiki exports.`,
      );
    }

    const memoryAdapter: UpstreamCoreBundle["memory"] = {
      MemoryStore: memoryMod.MemoryStore,
      defaultMemoryDbPath:
        typeof memoryMod.defaultMemoryDbPath === "function"
          ? memoryMod.defaultMemoryDbPath
          : (root: string) => path.join(root, ".evolve", "memory.db"),
    };

    const wikiAdapter: UpstreamCoreBundle["wiki"] = {
      Wiki: wikiMod.Wiki,
      initWiki: wikiMod.initWiki,
      readWikiPages:
        typeof wikiMod.readWikiPages === "function"
          ? wikiMod.readWikiPages
          : ((() => []) as typeof WikiMod.readWikiPages),
    };

    const knowledgeLint: KnowledgeLintAdapter | null =
      knowledgeLintRaw ??
      (indexMod &&
      hasFunctions(indexMod as unknown as Record<string, unknown>, [
        "lintKnowledge",
        "renderKbLintCompact",
      ])
        ? {
            lintKnowledge: indexMod.lintKnowledge,
            renderKbLintCompact: indexMod.renderKbLintCompact,
          }
        : null);

    const telemetryRaw =
      knowledgeTelemetryRaw ??
      (indexMod &&
      hasFunctions(indexMod as unknown as Record<string, unknown>, [
        "computeKnowledgeAnalytics",
        "listConflicts",
        "resolveConflictById",
        "getKnowledgeLineage",
        "listLineageEdges",
        "syncLintConflicts",
        "recordQueryAndHits",
      ])
        ? {
            computeKnowledgeAnalytics: indexMod.computeKnowledgeAnalytics,
            listConflicts: indexMod.listConflicts,
            resolveConflictById: indexMod.resolveConflictById,
            getKnowledgeLineage: indexMod.getKnowledgeLineage,
            listLineageEdges: indexMod.listLineageEdges,
            ...(typeof indexMod.recordLineageEdge === "function"
              ? { recordLineageEdge: indexMod.recordLineageEdge }
              : {}),
            ...(typeof indexMod.recordUsageEvent === "function"
              ? { recordUsageEvent: indexMod.recordUsageEvent }
              : {}),
            syncLintConflicts: indexMod.syncLintConflicts,
            recordQueryAndHits: indexMod.recordQueryAndHits,
          }
        : null);

    const knowledgeTelemetry: KnowledgeTelemetryAdapter | null = telemetryRaw
      ? {
          ...telemetryRaw,
          ...(typeof telemetryRaw.recordLineageEdge === "function"
            ? { recordLineageEdge: telemetryRaw.recordLineageEdge }
            : typeof indexMod?.recordLineageEdge === "function"
              ? { recordLineageEdge: indexMod.recordLineageEdge }
              : {}),
          ...(typeof telemetryRaw.recordUsageEvent === "function"
            ? { recordUsageEvent: telemetryRaw.recordUsageEvent }
            : typeof indexMod?.recordUsageEvent === "function"
              ? { recordUsageEvent: indexMod.recordUsageEvent }
              : {}),
        }
      : null;

    const memoryConsolidate: MemoryConsolidateAdapter | null =
      memoryConsolidateRaw ??
      (indexMod &&
      hasFunctions(indexMod as unknown as Record<string, unknown>, [
        "classifyMemoryDynamic",
        "consolidateMemories",
        "maybeAutoConsolidate",
        "renderConsolidateCompact",
      ])
        ? {
            classifyMemoryDynamic: indexMod.classifyMemoryDynamic,
            consolidateMemories: indexMod.consolidateMemories,
            maybeAutoConsolidate: indexMod.maybeAutoConsolidate,
            renderConsolidateCompact: indexMod.renderConsolidateCompact,
          }
        : null);

    const knowledgeExport: KnowledgeExportAdapter | null =
      knowledgeExportRaw ??
      (indexMod &&
      hasFunctions(indexMod as unknown as Record<string, unknown>, [
        "buildKnowledgeExportBundle",
        "runKnowledgeExport",
        "discoverExporterAdapters",
      ])
        ? {
            buildKnowledgeExportBundle: indexMod.buildKnowledgeExportBundle,
            runKnowledgeExport: indexMod.runKnowledgeExport,
            discoverExporterAdapters: indexMod.discoverExporterAdapters,
          }
        : null);

    const codeCandidates = resolveEntryCandidates(activeVendorRoot, vendorPkg, {
      exportKeys: ["./code", "."],
      fallbackRelPaths: ["dist/code.js", "dist/index.js"],
    });

    const capabilities: UpstreamCapabilities = {
      memory: Boolean(memoryAdapter.MemoryStore),
      memoryConsolidate: memoryConsolidate !== null,
      wiki: Boolean(wikiAdapter.Wiki),
      kb: kb !== null,
      closeout: closeout !== null,
      workflowRuntime: workflowRuntime !== null,
      workflowSkills: workflowSkills !== null,
      skillLearnings: skillLearningsRaw !== null,
      knowledgeLint: knowledgeLint !== null,
      knowledgeTelemetry: knowledgeTelemetry !== null,
      knowledgeExport: knowledgeExport !== null,
      wikiChange: wikiChangeRaw !== null,
      codegraphEntrypointPresent: codeCandidates.length > 0,
    };

    return {
      pluginRoot: args.pluginRoot,
      activeVendorRoot,
      version: vendorPkg?.version ?? readUpstreamMetadata(args.pluginRoot, activeVendorRoot).version,
      capabilities,
      memory: memoryAdapter,
      memoryConsolidate,
      wiki: wikiAdapter,
      kb,
      closeout,
      workflowRuntime,
      workflowSkills,
      skillLearnings: skillLearningsRaw
        ? {
            learningBloat: skillLearningsRaw.learningBloat,
            readSkillLearnings: skillLearningsRaw.readSkillLearnings,
            skillLearningUsage: skillLearningsRaw.skillLearningUsage,
          }
        : null,
      knowledgeLint,
      knowledgeTelemetry,
      knowledgeExport,
      wikiChange: wikiChangeRaw,
    };
  })().catch((error) => {
    cachedCoreByRoot.delete(cacheKey);
    throw error;
  });

  cachedCoreByRoot.set(cacheKey, promise);
  return promise;
}

export async function loadUpstreamCodeModule(args: {
  readonly pluginRoot: string | null;
  readonly storageRoot?: string | null;
}): Promise<{
  readonly code: typeof CodeMod;
  readonly activeVendorRoot: string;
  readonly packageAnchorDir: string;
}> {
  const probe = probeNativePackages({
    pluginRoot: args.pluginRoot,
    storageRoot: args.storageRoot,
  });
  const activeVendorRoot =
    (probe.activeRoot !== args.pluginRoot && args.storageRoot
      ? getRuntimeVendorRoot(args.pluginRoot, args.storageRoot)
      : args.pluginRoot
        ? getBundledVendorRoot(args.pluginRoot)
        : getRuntimeVendorRoot(null, args.storageRoot));

  if (!activeVendorRoot) {
    throw new Error(
      "Upstream self-evolving-workflow code module is unavailable on this host.",
    );
  }
  const vendorPkg = readVendorPackageJson(activeVendorRoot);
  const candidates = resolveEntryCandidates(activeVendorRoot, vendorPkg, {
    exportKeys: ["./code", "."],
    fallbackRelPaths: ["dist/code.js", "dist/index.js"],
  });
  const code = await importFirstCandidate<typeof CodeMod>(candidates, (m) =>
    hasObjectAndFunctions(m, ["CodeGraph"]),
  );
  if (!code) {
    throw new Error(
      `Upstream CodeGraph module is unavailable in ${activeVendorRoot}.`,
    );
  }
  return {
    code,
    activeVendorRoot,
    packageAnchorDir: probe.activeRoot ?? activeVendorRoot,
  };
}

export async function installNativeRuntimeOverlay(args: {
  readonly pluginRoot: string | null;
  readonly storageRoot: string;
  readonly upstreamVersion?: string;
}): Promise<{
  readonly ok: boolean;
  readonly runtimeDir: string;
  readonly error: string | null;
}> {
  const runtimeDir = getNativeRuntimeRoot(args.storageRoot);
  mkdirSync(runtimeDir, { recursive: true });

  const bundledVendor = args.pluginRoot
    ? getBundledVendorRoot(args.pluginRoot)
    : null;
  const bundledPkg = bundledVendor ? readVendorPackageJson(bundledVendor) : null;
  let deps: Record<string, string> = {
    "@colbymchenry/codegraph": "1.6.4",
    "@node-rs/jieba": "2.0.1",
    "@types/emscripten": "^1.41.6",
    graphology: "0.26.0",
    ignore: "^7.0.5",
    "web-tree-sitter": "^0.25.3",
    yaml: "2.8.3",
  };

  if (bundledVendor && bundledPkg) {
    if (bundledPkg.dependencies) {
      deps = Object.fromEntries(
        Object.entries(bundledPkg.dependencies).filter(
          ([depName]) => !MCP_ONLY_UPSTREAM_DEPS.has(depName),
        ),
      );
    }
    const vendorCopy = path.join(runtimeDir, "vendor", "self-evolving-workflow");
    rmSync(vendorCopy, { recursive: true, force: true });
    cpSync(bundledVendor, vendorCopy, { recursive: true });
  } else {
    deps["self-evolving-workflow"] = args.upstreamVersion ?? DEFAULT_METADATA.version;
  }

  writeFileSync(
    path.join(runtimeDir, "package.json"),
    `${JSON.stringify(
      {
        name: "bb-evolve-native-runtime",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies: deps,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  try {
    await execFileAsync(
      "npm",
      ["install", "--omit=dev", "--no-audit", "--no-fund"],
      {
        cwd: runtimeDir,
        timeout: 180_000,
        maxBuffer: 10 * 1024 * 1024,
      },
    );
    cachedCoreByRoot.clear();
    return { ok: true, runtimeDir, error: null };
  } catch (error) {
    return {
      ok: false,
      runtimeDir,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function clearUpstreamCache(): void {
  cachedCoreByRoot.clear();
}
