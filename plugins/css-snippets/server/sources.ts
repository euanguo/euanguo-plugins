import {
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  watch as fsWatch,
  type FSWatcher,
} from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
  MAX_MANIFEST_BYTES,
  MAX_SNIPPETS,
  MAX_SNIPPET_CSS_LENGTH,
  MAX_SNIPPET_DESCRIPTION_LENGTH,
  MAX_SNIPPET_NAME_LENGTH,
  MAX_SOURCE_JSON_FILES,
  MAX_SOURCE_SCAN_DEPTH,
  SOURCE_WATCH_DEBOUNCE_MS,
} from "../lib/constants.ts";
import {
  makeExternalSnippetKey,
  orderSources,
} from "../lib/snippets.ts";
import type {
  CssSnippetSource,
  CssSourceOverrides,
  ResolvedCssSource,
  ResolvedExternalSnippet,
} from "../lib/types.ts";

const SKIPPED_DIR_NAMES = new Set([".git", "node_modules", "dist", ".bb"]);

export interface SourcesLoggerLike {
  warn(message: string): void;
}

export function expandSourcePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function isInsideRoot(targetReal: string, rootReal: string): boolean {
  return targetReal === rootReal || targetReal.startsWith(rootReal + path.sep);
}

function clampText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function displayLabel(source: CssSnippetSource, resolvedPath: string): string {
  if (source.label.trim().length > 0) return source.label.trim();
  const base = path.basename(resolvedPath);
  return base || source.path;
}

function emptyResolved(
  source: CssSnippetSource,
  resolvedPath: string,
  kind: ResolvedCssSource["kind"],
  error: string | null,
): ResolvedCssSource {
  return {
    id: source.id,
    path: source.path,
    resolvedPath,
    label: displayLabel(source, resolvedPath),
    kind,
    enabled: source.enabled,
    watch: source.watch,
    order: source.order,
    manifests: [],
    snippets: [],
    warnings: [],
    error,
  };
}

function collectJsonFiles(
  rootReal: string,
  warnings: string[],
): string[] {
  const found: string[] = [];
  const visited = new Set<string>([rootReal]);

  const walk = (dirReal: string, depth: number) => {
    if (found.length >= MAX_SOURCE_JSON_FILES) return;
    let entries;
    try {
      entries = readdirSync(dirReal, { withFileTypes: true });
    } catch (error) {
      warnings.push(`无法读取目录 ${dirReal}：${String(error)}`);
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (found.length >= MAX_SOURCE_JSON_FILES) {
        warnings.push(`JSON 文件数量已达上限（${MAX_SOURCE_JSON_FILES}），其余文件已跳过`);
        return;
      }
      if (entry.name.startsWith(".") || SKIPPED_DIR_NAMES.has(entry.name)) {
        continue;
      }
      const candidate = path.join(dirReal, entry.name);
      let real: string;
      let st;
      try {
        real = realpathSync(candidate);
        if (!isInsideRoot(real, rootReal)) {
          warnings.push(`已跳过越界软链接：${path.relative(rootReal, candidate)}`);
          continue;
        }
        st = statSync(real);
      } catch {
        continue;
      }

      if (st.isDirectory()) {
        if (depth >= MAX_SOURCE_SCAN_DEPTH) continue;
        if (visited.has(real)) continue;
        visited.add(real);
        walk(real, depth + 1);
      } else if (st.isFile() && entry.name.toLowerCase().endsWith(".json")) {
        found.push(real);
      }
    }
  };

  walk(rootReal, 0);
  return found.sort((a, b) => a.localeCompare(b));
}

function loadCssFile(
  manifestDirReal: string,
  sourceRootReal: string,
  relFile: string,
): { css: string; cssFilePath: string | null; error: string | null } {
  const trimmed = relFile.trim();
  if (!trimmed || trimmed.includes("\0")) {
    return { css: "", cssFilePath: null, error: "file 路径无效" };
  }
  if (path.isAbsolute(trimmed)) {
    return { css: "", cssFilePath: null, error: "file 必须是相对于清单 JSON 的路径" };
  }
  if (path.extname(trimmed).toLowerCase() !== ".css") {
    return { css: "", cssFilePath: null, error: `file 只支持 .css 文件（当前：${trimmed}）` };
  }
  const candidate = path.resolve(manifestDirReal, trimmed);
  let targetReal: string;
  try {
    targetReal = realpathSync(candidate);
  } catch {
    return { css: "", cssFilePath: candidate, error: `找不到 CSS 文件：${trimmed}` };
  }
  if (!isInsideRoot(targetReal, sourceRootReal)) {
    return { css: "", cssFilePath: null, error: `CSS 文件越界：${trimmed}` };
  }
  let st;
  try {
    st = statSync(targetReal);
  } catch (error) {
    return { css: "", cssFilePath: targetReal, error: `无法读取 CSS 文件：${String(error)}` };
  }
  if (!st.isFile()) {
    return { css: "", cssFilePath: targetReal, error: `file 不是普通文件：${trimmed}` };
  }
  if (st.size > MAX_SNIPPET_CSS_LENGTH) {
    return {
      css: "",
      cssFilePath: targetReal,
      error: `CSS 文件超过 ${Math.round(MAX_SNIPPET_CSS_LENGTH / 1024)} KB 上限`,
    };
  }
  try {
    return { css: readFileSync(targetReal, "utf8"), cssFilePath: targetReal, error: null };
  } catch (error) {
    return { css: "", cssFilePath: targetReal, error: `读取 CSS 文件失败：${String(error)}` };
  }
}

function parseManifestFile(
  manifestReal: string,
  source: CssSnippetSource,
  sourceLabel: string,
  sourceRootReal: string,
  isExplicitSingleFile: boolean,
  overrides: CssSourceOverrides,
  usedIds: Set<string>,
  warnings: string[],
): { matched: boolean; snippets: ResolvedExternalSnippet[]; fatalError: string | null } {
  let st;
  try {
    st = statSync(manifestReal);
  } catch (error) {
    const msg = `无法读取 ${path.basename(manifestReal)}：${String(error)}`;
    return { matched: false, snippets: [], fatalError: isExplicitSingleFile ? msg : null };
  }
  if (st.size > MAX_MANIFEST_BYTES) {
    const msg = `清单文件超过 ${Math.round(MAX_MANIFEST_BYTES / 1024)} KB 上限：${path.basename(manifestReal)}`;
    if (isExplicitSingleFile) return { matched: false, snippets: [], fatalError: msg };
    warnings.push(msg);
    return { matched: false, snippets: [], fatalError: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestReal, "utf8"));
  } catch (error) {
    const msg = `JSON 解析失败（${path.basename(manifestReal)}）：${error instanceof Error ? error.message : String(error)}`;
    if (isExplicitSingleFile) return { matched: false, snippets: [], fatalError: msg };
    warnings.push(msg);
    return { matched: false, snippets: [], fatalError: null };
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !Array.isArray((parsed as Record<string, unknown>).snippets)
  ) {
    if (isExplicitSingleFile) {
      return {
        matched: false,
        snippets: [],
        fatalError: "JSON 必须包含 snippets 数组（兼容插件导出格式）",
      };
    }
    // Directory scan ignores unrelated JSON files such as package.json / tsconfig.json.
    return { matched: false, snippets: [], fatalError: null };
  }

  const root = parsed as Record<string, unknown>;
  const manifestEnabled = root.enabled === false ? false : true;
  const manifestDirReal = path.dirname(manifestReal);
  const relManifest = isExplicitSingleFile
    ? path.basename(manifestReal)
    : path.relative(sourceRootReal, manifestReal);

  const out: ResolvedExternalSnippet[] = [];
  const rawSnippets = root.snippets as unknown[];

  for (let index = 0; index < rawSnippets.length; index += 1) {
    if (usedIds.size >= MAX_SNIPPETS) {
      warnings.push(`该源片段数已达上限（${MAX_SNIPPETS}），其余片段已跳过`);
      break;
    }
    const rawItem = rawSnippets[index];
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      warnings.push(`${relManifest} 第 ${index + 1} 项不是对象，已跳过`);
      continue;
    }
    const record = rawItem as Record<string, unknown>;
    const rawName = typeof record.name === "string" ? record.name.trim() : "";
    const name = clampText(rawName || `片段 ${index + 1}`, MAX_SNIPPET_NAME_LENGTH);
    const description =
      typeof record.description === "string"
        ? clampText(record.description.trim(), MAX_SNIPPET_DESCRIPTION_LENGTH)
        : "";
    const rawId = typeof record.id === "string" ? record.id.trim() : "";
    const baseId = rawId || `${relManifest}::${rawName || index + 1}`;
    let snippetId = baseId;
    let suffix = 2;
    while (usedIds.has(snippetId)) {
      snippetId = `${baseId}#${suffix}`;
      suffix += 1;
    }
    usedIds.add(snippetId);

    const hasFile = typeof record.file === "string" && record.file.trim().length > 0;
    const hasInlineCss = typeof record.css === "string";
    let css = "";
    let cssFilePath: string | null = null;
    let itemError: string | null = null;

    if (hasFile) {
      if (hasInlineCss && (record.css as string).trim().length > 0) {
        warnings.push(`${name} 同时写了 file 和 css，已优先使用 file`);
      }
      const loaded = loadCssFile(manifestDirReal, sourceRootReal, record.file as string);
      css = loaded.css;
      cssFilePath = loaded.cssFilePath;
      itemError = loaded.error;
    } else if (hasInlineCss) {
      const inlineCss = record.css as string;
      if (inlineCss.length > MAX_SNIPPET_CSS_LENGTH) {
        itemError = `内联 CSS 超过 ${Math.round(MAX_SNIPPET_CSS_LENGTH / 1024)} KB 上限`;
      } else {
        css = inlineCss;
      }
    } else {
      itemError = "缺少 css 或 file 字段";
    }

    const snippetDefaultEnabled = manifestEnabled && record.enabled !== false;
    const key = makeExternalSnippetKey(source.id, snippetId);
    const effectiveEnabled = Object.prototype.hasOwnProperty.call(overrides, key)
      ? overrides[key]
      : snippetDefaultEnabled;

    out.push({
      key,
      sourceId: source.id,
      sourceLabel,
      manifestPath: manifestReal,
      cssFilePath,
      id: snippetId,
      name,
      description,
      css,
      defaultEnabled: snippetDefaultEnabled,
      enabled: effectiveEnabled,
      error: itemError,
    });
  }

  return { matched: true, snippets: out, fatalError: null };
}

export function resolveCssSource(
  source: CssSnippetSource,
  overrides: CssSourceOverrides = {},
): ResolvedCssSource {
  const rawPath = source.path.trim();
  if (!rawPath || rawPath.includes("\0")) {
    return emptyResolved(source, rawPath, "invalid", "路径不能为空或包含非法字符");
  }
  const expanded = expandSourcePath(rawPath);
  if (!path.isAbsolute(expanded)) {
    return emptyResolved(source, expanded, "invalid", "路径必须是绝对路径或以 ~/ 开头");
  }

  let lstat;
  try {
    lstat = lstatSync(expanded);
  } catch {
    return emptyResolved(source, expanded, "missing", `路径不存在或无法访问：${expanded}`);
  }
  let targetReal: string;
  let stat;
  try {
    targetReal = realpathSync(expanded);
    stat = statSync(targetReal);
  } catch {
    return emptyResolved(
      source,
      expanded,
      lstat.isSymbolicLink() ? "missing" : "invalid",
      `路径无法解析或无读取权限：${expanded}`,
    );
  }

  const label = displayLabel(source, targetReal);
  const warnings: string[] = [];
  const usedIds = new Set<string>();

  if (stat.isFile()) {
    if (!targetReal.toLowerCase().endsWith(".json")) {
      return emptyResolved(source, targetReal, "invalid", "单文件源仅支持 .json 清单文件");
    }
    const sourceRootReal = path.dirname(targetReal);
    const parsed = parseManifestFile(
      targetReal,
      source,
      label,
      sourceRootReal,
      true,
      overrides,
      usedIds,
      warnings,
    );
    if (parsed.fatalError) {
      const res = emptyResolved(source, targetReal, "invalid", parsed.fatalError);
      res.warnings = warnings;
      res.manifests = [targetReal];
      return res;
    }
    return {
      id: source.id,
      path: source.path,
      resolvedPath: targetReal,
      label,
      kind: "file",
      enabled: source.enabled,
      watch: source.watch,
      order: source.order,
      manifests: [targetReal],
      snippets: parsed.snippets,
      warnings,
      error: null,
    };
  }

  if (stat.isDirectory()) {
    const candidates = collectJsonFiles(targetReal, warnings);
    const manifests: string[] = [];
    const snippets: ResolvedExternalSnippet[] = [];

    for (const candidate of candidates) {
      const parsed = parseManifestFile(
        candidate,
        source,
        label,
        targetReal,
        false,
        overrides,
        usedIds,
        warnings,
      );
      if (parsed.matched) {
        manifests.push(candidate);
        snippets.push(...parsed.snippets);
      }
    }

    if (manifests.length === 0) {
      warnings.push("目录下未识别到包含 snippets 数组的 JSON 清单");
    }

    return {
      id: source.id,
      path: source.path,
      resolvedPath: targetReal,
      label,
      kind: "directory",
      enabled: source.enabled,
      watch: source.watch,
      order: source.order,
      manifests,
      snippets,
      warnings,
      error: null,
    };
  }

  return emptyResolved(source, targetReal, "invalid", "路径既不是普通文件也不是目录");
}

export function resolveAllSources(
  sources: readonly CssSnippetSource[],
  overrides: CssSourceOverrides = {},
): ResolvedCssSource[] {
  return orderSources(sources).map((source) => resolveCssSource(source, overrides));
}

export function computeSourcesFingerprint(sources: readonly ResolvedCssSource[]): string {
  const hash = createHash("sha256");
  const normalized = sources.map((source) => ({
    id: source.id,
    kind: source.kind,
    resolvedPath: source.resolvedPath,
    enabled: source.enabled,
    order: source.order,
    error: source.error,
    warnings: source.warnings,
    manifests: source.manifests,
    snippets: source.snippets.map((snippet) => ({
      key: snippet.key,
      name: snippet.name,
      description: snippet.description,
      css: snippet.css,
      defaultEnabled: snippet.defaultEnabled,
      enabled: snippet.enabled,
      error: snippet.error,
    })),
  }));
  hash.update(JSON.stringify(normalized));
  return hash.digest("hex");
}

export interface SourceWatcherController {
  sync(sources: readonly CssSnippetSource[]): void;
  close(): void;
}

/**
 * Watches enabled external source paths (debounced) so editing a JSON manifest
 * or referenced `.css` file updates BB live. Watching the parent directory for
 * single-file sources keeps events firing across atomic editor rename saves.
 */
export function createSourceWatcher(
  onChange: () => void,
  log?: SourcesLoggerLike,
): SourceWatcherController {
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const clearWatchers = () => {
    while (watchers.length > 0) {
      const watcher = watchers.pop();
      try {
        watcher?.close();
      } catch {
        // Ignore already-closed handles during teardown.
      }
    }
  };

  const schedule = () => {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!closed) onChange();
    }, SOURCE_WATCH_DEBOUNCE_MS);
  };

  const watchDir = (dirPath: string, recursive: boolean) => {
    try {
      const watcher = fsWatch(dirPath, { recursive }, (_event, fileName) => {
        if (fileName && typeof fileName === "string") {
          const lower = fileName.toLowerCase();
          if (
            lower.includes(".git" + path.sep) ||
            lower.includes("node_modules" + path.sep)
          ) {
            return;
          }
          const ext = path.extname(lower);
          if (ext && ext !== ".json" && ext !== ".css") return;
        }
        schedule();
      });
      watcher.on("error", (error) => {
        log?.warn(`css-snippets: watch error on ${dirPath}: ${String(error)}`);
      });
      watchers.push(watcher);
    } catch (error) {
      if (recursive) {
        watchDir(dirPath, false);
        return;
      }
      log?.warn(`css-snippets: unable to watch ${dirPath}: ${String(error)}`);
    }
  };

  return {
    sync(sources) {
      clearWatchers();
      if (closed) return;
      const watched = new Set<string>();
      const supportsRecursive =
        process.platform === "darwin" || process.platform === "win32";

      for (const source of sources) {
        if (!source.enabled || !source.watch) continue;
        const expanded = expandSourcePath(source.path);
        if (!path.isAbsolute(expanded)) continue;
        try {
          const real = realpathSync(expanded);
          const st = statSync(real);
          const dir = st.isDirectory() ? real : path.dirname(real);
          if (watched.has(dir)) continue;
          watched.add(dir);
          watchDir(dir, st.isDirectory() && supportsRecursive);
        } catch {
          // Missing paths are reported in the resolved snapshot; skip watching.
        }
      }
    },
    close() {
      closed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      clearWatchers();
    },
  };
}
