import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import type * as CloseoutMod from "../vendor/self-evolving-workflow/dist/closeout.js";
import type * as CodeMod from "../vendor/self-evolving-workflow/dist/code.js";
import type * as ContextEnvelopeMod from "../vendor/self-evolving-workflow/dist/context-envelope.js";
import type * as KbMod from "../vendor/self-evolving-workflow/dist/kb.js";
import type * as KnowledgeLintMod from "../vendor/self-evolving-workflow/dist/knowledge-lint.js";
import type * as MemoryMod from "../vendor/self-evolving-workflow/dist/memory.js";
import type * as RetrospectiveMod from "../vendor/self-evolving-workflow/dist/retrospective.js";
import type * as SearchMod from "../vendor/self-evolving-workflow/dist/search.js";
import type * as SkillAdditionMod from "../vendor/self-evolving-workflow/dist/skill-addition.js";
import type * as SkillDesignMod from "../vendor/self-evolving-workflow/dist/skill-design.js";
import type * as SkillReplayMod from "../vendor/self-evolving-workflow/dist/skill-replay.js";
import type * as SkillRouteMod from "../vendor/self-evolving-workflow/dist/skill-route.js";
import type * as WikiMod from "../vendor/self-evolving-workflow/dist/wiki.js";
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

export interface UpstreamCoreBundle {
  readonly pluginRoot: string;
  readonly activeVendorRoot: string;
  readonly memory: typeof MemoryMod;
  readonly wiki: typeof WikiMod;
  readonly kb: typeof KbMod;
  readonly search: typeof SearchMod;
  readonly closeout: typeof CloseoutMod;
  readonly retrospective: typeof RetrospectiveMod;
  readonly workflowRuntime: typeof WorkflowRuntimeMod;
  readonly workflowSkills: typeof WorkflowSkillsMod;
  readonly knowledgeLint: typeof KnowledgeLintMod;
  readonly skillAddition: typeof SkillAdditionMod;
  readonly skillRoute: typeof SkillRouteMod;
  readonly skillDesign: typeof SkillDesignMod;
  readonly skillReplay: typeof SkillReplayMod;
  readonly contextEnvelope: typeof ContextEnvelopeMod;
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

const DEFAULT_METADATA: UpstreamMetadata = {
  name: "self-evolving-workflow",
  repository: "https://github.com/catlog22/self-evolving-workflow",
  version: "0.8.3",
  commit: "973987af0a4dfdbcf25b56527d1076397edc9d3f",
  license: "MIT",
};

const cachedCoreByRoot = new Map<string, Promise<UpstreamCoreBundle>>();

async function importEsmFile<T>(absPath: string): Promise<T> {
  return (await import(pathToFileURL(absPath).href)) as T;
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

export function readUpstreamMetadata(pluginRoot: string): UpstreamMetadata {
  const filePath = path.join(pluginRoot, "vendor", "UPSTREAM.json");
  if (!existsSync(filePath)) return DEFAULT_METADATA;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as UpstreamMetadata;
  } catch {
    return DEFAULT_METADATA;
  }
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
    if (existsSync(path.join(localVendor, "dist", "index.js"))) {
      return localVendor;
    }
    const npmVendor = path.join(runtimeRoot, "node_modules", "self-evolving-workflow");
    if (existsSync(path.join(npmVendor, "dist", "index.js"))) {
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
    const dist = path.join(activeVendorRoot, "dist");
    const [
      memory,
      wiki,
      kb,
      search,
      closeout,
      retrospective,
      workflowRuntime,
      workflowSkills,
      knowledgeLint,
      skillAddition,
      skillRoute,
      skillDesign,
      skillReplay,
      contextEnvelope,
    ] = await Promise.all([
      importEsmFile<typeof MemoryMod>(path.join(dist, "memory.js")),
      importEsmFile<typeof WikiMod>(path.join(dist, "wiki.js")),
      importEsmFile<typeof KbMod>(path.join(dist, "kb.js")),
      importEsmFile<typeof SearchMod>(path.join(dist, "search.js")),
      importEsmFile<typeof CloseoutMod>(path.join(dist, "closeout.js")),
      importEsmFile<typeof RetrospectiveMod>(path.join(dist, "retrospective.js")),
      importEsmFile<typeof WorkflowRuntimeMod>(path.join(dist, "workflow-runtime.js")),
      importEsmFile<typeof WorkflowSkillsMod>(path.join(dist, "workflow-skills.js")),
      importEsmFile<typeof KnowledgeLintMod>(path.join(dist, "knowledge-lint.js")),
      importEsmFile<typeof SkillAdditionMod>(path.join(dist, "skill-addition.js")),
      importEsmFile<typeof SkillRouteMod>(path.join(dist, "skill-route.js")),
      importEsmFile<typeof SkillDesignMod>(path.join(dist, "skill-design.js")),
      importEsmFile<typeof SkillReplayMod>(path.join(dist, "skill-replay.js")),
      importEsmFile<typeof ContextEnvelopeMod>(path.join(dist, "context-envelope.js")),
    ]);

    return {
      pluginRoot: args.pluginRoot,
      activeVendorRoot,
      memory,
      wiki,
      kb,
      search,
      closeout,
      retrospective,
      workflowRuntime,
      workflowSkills,
      knowledgeLint,
      skillAddition,
      skillRoute,
      skillDesign,
      skillReplay,
      contextEnvelope,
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
  const code = await importEsmFile<typeof CodeMod>(
    path.join(activeVendorRoot, "dist", "code.js"),
  );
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
  let deps: Record<string, string> = {
    "@colbymchenry/codegraph": "1.6.4",
    "@node-rs/jieba": "2.0.1",
    "@types/emscripten": "^1.41.6",
    graphology: "0.26.0",
    ignore: "^7.0.5",
    "web-tree-sitter": "^0.25.3",
    yaml: "2.8.3",
  };

  if (bundledVendor && existsSync(path.join(bundledVendor, "package.json"))) {
    const bundledPkg = JSON.parse(
      readFileSync(path.join(bundledVendor, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    if (bundledPkg.dependencies) deps = bundledPkg.dependencies;
    const vendorCopy = path.join(runtimeDir, "vendor", "self-evolving-workflow");
    rmSync(vendorCopy, { recursive: true, force: true });
    cpSync(bundledVendor, vendorCopy, { recursive: true });
  } else {
    deps["self-evolving-workflow"] = args.upstreamVersion ?? "0.8.3";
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
