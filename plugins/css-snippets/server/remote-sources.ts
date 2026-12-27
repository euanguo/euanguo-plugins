import { promises as dns } from "node:dns";
import net from "node:net";
import path from "node:path";
import {
  MAX_MANIFEST_BYTES,
  MAX_REMOTE_REDIRECTS,
  MAX_SNIPPET_CSS_LENGTH,
  MAX_SOURCE_JSON_FILES,
  MAX_SOURCE_SCAN_DEPTH,
  REMOTE_FETCH_TIMEOUT_MS,
} from "../lib/constants.ts";
import type {
  CssSnippetSource,
  CssSourceOverrides,
  ResolvedCssSource,
  ResolvedExternalSnippet,
} from "../lib/types.ts";
import { parseManifestPayload } from "./manifest.ts";

const SKIPPED_DIR_NAMES = new Set([".git", "node_modules", "dist", ".bb"]);
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

export interface RemoteFetchDeps {
  fetchFn?: typeof globalThis.fetch;
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type RemoteTarget =
  | {
      kind: "manifest";
      url: string;
      allowedRootUrl: string;
      defaultLabel: string;
    }
  | {
      kind: "github-dir";
      owner: string;
      repo: string;
      ref: string;
      dir: string;
      apiUrl: string;
      allowedRootUrl: string;
      defaultLabel: string;
    };

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((segment) => Number(segment));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function extractMappedIpv4(lower: string): string | null {
  const dotted = lower.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) return dotted[1];
  const hex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return null;
}

export function isBlockedIpAddress(rawAddress: string): boolean {
  const address = rawAddress.trim().toLowerCase().split("%")[0];
  const family = net.isIP(address);
  if (family === 4) return isBlockedIpv4(address);
  if (family === 6) {
    if (address === "::" || address === "::1") return true;
    const mapped = extractMappedIpv4(address);
    if (mapped) return isBlockedIpv4(mapped);
    // Block ULA (fc00::/7), link-local (fe80::/10), multicast (ff00::/8).
    const firstHextet = parseInt(address.split(":")[0] || "0", 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

async function defaultLookup(
  hostname: string,
): Promise<Array<{ address: string; family: number }>> {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => ({ address: entry.address, family: entry.family }));
}

export async function assertSafeHttpsUrl(
  rawUrl: string,
  lookupFn: NonNullable<RemoteFetchDeps["lookupFn"]> = defaultLookup,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`无效的 URL：${rawUrl}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error("远程源仅支持 https:// 链接");
  }
  if (parsed.username || parsed.password) {
    throw new Error("不允许在 URL 中携带账号或密码");
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostname) {
    throw new Error("URL 缺少主机名");
  }
  if (
    hostname === "localhost" ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new Error(`出于安全考虑已拦截内网或本机地址：${hostname}`);
  }
  if (net.isIP(hostname) !== 0) {
    if (isBlockedIpAddress(hostname)) {
      throw new Error(`出于安全考虑已拦截内网或保留 IP：${hostname}`);
    }
    return parsed;
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookupFn(hostname);
  } catch (error) {
    throw new Error(`域名解析失败（${hostname}）：${error instanceof Error ? error.message : String(error)}`);
  }
  if (addresses.length === 0) {
    throw new Error(`域名未解析到有效地址：${hostname}`);
  }
  for (const record of addresses) {
    if (isBlockedIpAddress(record.address)) {
      throw new Error(`出于安全考虑已拦截解析到内网的地址：${hostname}`);
    }
  }
  return parsed;
}

function encodePathSegments(relPath: string): string {
  return relPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function parentDirectoryUrl(url: URL): string {
  const copy = new URL(url.href);
  copy.search = "";
  copy.hash = "";
  const idx = copy.pathname.lastIndexOf("/");
  copy.pathname = idx >= 0 ? copy.pathname.slice(0, idx + 1) : "/";
  return copy.href;
}

export function classifyRemoteUrl(rawUrl: string): { target: RemoteTarget | null; error: string | null } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { target: null, error: "URL 格式无效" };
  }
  if (parsed.protocol !== "https:") {
    return { target: null, error: "远程源仅支持 https:// 链接" };
  }

  const host = parsed.hostname.toLowerCase();
  if (host === "github.com" || host === "www.github.com") {
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts.length >= 4 && (parts[2] === "blob" || parts[2] === "tree")) {
      const [owner, repo, mode, ref, ...rest] = parts;
      const decodedOwner = decodeURIComponent(owner);
      const decodedRepo = decodeURIComponent(repo);
      const decodedRef = decodeURIComponent(ref);
      const relPath = rest.map((segment) => decodeURIComponent(segment)).join("/");

      if (mode === "blob") {
        if (!relPath || !relPath.toLowerCase().endsWith(".json")) {
          return {
            target: null,
            error: "GitHub 文件链接请指向 .json 清单或使用 tree/ 目录链接",
          };
        }
        const encodedRel = encodePathSegments(relPath);
        const rawUrlStr = `https://raw.githubusercontent.com/${encodeURIComponent(decodedOwner)}/${encodeURIComponent(decodedRepo)}/${encodeURIComponent(decodedRef)}/${encodedRel}`;
        const rawObj = new URL(rawUrlStr);
        return {
          target: {
            kind: "manifest",
            url: rawObj.href,
            allowedRootUrl: parentDirectoryUrl(rawObj),
            defaultLabel: path.posix.basename(relPath) || decodedRepo,
          },
          error: null,
        };
      }

      const encodedDir = encodePathSegments(relPath);
      const apiPath = encodedDir
        ? `/repos/${encodeURIComponent(decodedOwner)}/${encodeURIComponent(decodedRepo)}/contents/${encodedDir}`
        : `/repos/${encodeURIComponent(decodedOwner)}/${encodeURIComponent(decodedRepo)}/contents`;
      const apiUrl = `https://api.github.com${apiPath}?ref=${encodeURIComponent(decodedRef)}`;
      const allowedRootPath = encodedDir ? `/${encodeURIComponent(decodedOwner)}/${encodeURIComponent(decodedRepo)}/${encodeURIComponent(decodedRef)}/${encodedDir}/` : `/${encodeURIComponent(decodedOwner)}/${encodeURIComponent(decodedRepo)}/${encodeURIComponent(decodedRef)}/`;
      return {
        target: {
          kind: "github-dir",
          owner: decodedOwner,
          repo: decodedRepo,
          ref: decodedRef,
          dir: relPath,
          apiUrl,
          allowedRootUrl: `https://raw.githubusercontent.com${allowedRootPath}`,
          defaultLabel: relPath ? path.posix.basename(relPath) : decodedRepo,
        },
        error: null,
      };
    }

    return {
      target: null,
      error: "GitHub 网页链接请使用 /blob/<分支>/<文件>.json 或 /tree/<分支>/<目录>",
    };
  }

  const baseName = path.posix.basename(parsed.pathname);
  return {
    target: {
      kind: "manifest",
      url: parsed.href,
      allowedRootUrl: parentDirectoryUrl(parsed),
      defaultLabel: baseName || parsed.hostname,
    },
    error: null,
  };
}

function isSameRootUrl(target: URL, allowedRootUrl: string): boolean {
  const root = new URL(allowedRootUrl);
  if (target.origin !== root.origin) return false;
  return target.pathname.startsWith(root.pathname);
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`响应体积超过 ${Math.round(maxBytes / 1024)} KB 上限`);
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`响应体积超过 ${Math.round(maxBytes / 1024)} KB 上限`);
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`响应体积超过 ${Math.round(maxBytes / 1024)} KB 上限`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

function buildFetchSignal(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!external) return timeoutSignal;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([external, timeoutSignal]);
  }
  return external.aborted ? external : timeoutSignal;
}

async function fetchSafeText(
  initialUrl: string,
  maxBytes: number,
  deps: RemoteFetchDeps,
): Promise<{ finalUrl: string; text: string }> {
  const fetchFn = deps.fetchFn ?? globalThis.fetch;
  const lookupFn = deps.lookupFn ?? defaultLookup;
  const timeoutMs = deps.timeoutMs ?? REMOTE_FETCH_TIMEOUT_MS;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REMOTE_REDIRECTS; hop += 1) {
    const safeUrl = await assertSafeHttpsUrl(currentUrl, lookupFn);
    const response = await fetchFn(safeUrl.href, {
      method: "GET",
      redirect: "manual",
      signal: buildFetchSignal(timeoutMs, deps.signal),
      headers: {
        Accept: "application/vnd.github+json, application/json, text/css, text/plain, */*",
        "User-Agent": "bb-plugin-css-snippets/0.3",
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) {
        throw new Error(`重定向响应缺少 Location（HTTP ${response.status}）`);
      }
      if (hop === MAX_REMOTE_REDIRECTS) {
        throw new Error(`重定向次数超过上限（${MAX_REMOTE_REDIRECTS}）`);
      }
      currentUrl = new URL(location, safeUrl).href;
      continue;
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP ${response.status} ${response.statusText || ""}`.trim());
    }

    return {
      finalUrl: safeUrl.href,
      text: await readBoundedText(response, maxBytes),
    };
  }

  throw new Error(`重定向次数超过上限（${MAX_REMOTE_REDIRECTS}）`);
}

async function collectGithubJsonManifestUrls(
  target: Extract<RemoteTarget, { kind: "github-dir" }>,
  deps: RemoteFetchDeps,
  warnings: string[],
): Promise<Array<{ url: string; relPath: string }>> {
  const found: Array<{ url: string; relPath: string }> = [];
  const queue: Array<{ apiUrl: string; depth: number }> = [{ apiUrl: target.apiUrl, depth: 0 }];

  while (queue.length > 0 && found.length < MAX_SOURCE_JSON_FILES) {
    const current = queue.shift()!;
    const { text } = await fetchSafeText(current.apiUrl, MAX_MANIFEST_BYTES, deps);
    let entries: unknown;
    try {
      entries = JSON.parse(text);
    } catch {
      throw new Error("GitHub 目录接口返回的不是有效 JSON");
    }
    if (!Array.isArray(entries)) {
      throw new Error("GitHub 链接指向的不是目录");
    }

    const sorted = [...entries]
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));

    for (const entry of sorted) {
      if (found.length >= MAX_SOURCE_JSON_FILES) {
        warnings.push(`JSON 文件数量已达上限（${MAX_SOURCE_JSON_FILES}），其余文件已跳过`);
        break;
      }
      const name = typeof entry.name === "string" ? entry.name : "";
      const type = typeof entry.type === "string" ? entry.type : "";
      const entryPath = typeof entry.path === "string" ? entry.path : name;
      if (!name || name.startsWith(".") || SKIPPED_DIR_NAMES.has(name)) continue;

      if (type === "dir") {
        if (current.depth >= MAX_SOURCE_SCAN_DEPTH) continue;
        const encodedSub = encodePathSegments(entryPath);
        queue.push({
          apiUrl: `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/contents/${encodedSub}?ref=${encodeURIComponent(target.ref)}`,
          depth: current.depth + 1,
        });
      } else if (type === "file" && name.toLowerCase().endsWith(".json")) {
        const downloadUrl =
          typeof entry.download_url === "string" && entry.download_url.startsWith("https://")
            ? entry.download_url
            : `https://raw.githubusercontent.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/${encodeURIComponent(target.ref)}/${encodePathSegments(entryPath)}`;
        const relPath =
          target.dir && entryPath.startsWith(target.dir + "/")
            ? entryPath.slice(target.dir.length + 1)
            : entryPath;
        found.push({ url: downloadUrl, relPath });
      }
    }
  }

  return found.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function emptyRemoteResolved(
  source: CssSnippetSource,
  resolvedPath: string,
  label: string,
  kind: ResolvedCssSource["kind"],
  error: string | null,
): ResolvedCssSource {
  return {
    id: source.id,
    path: source.path,
    resolvedPath,
    label,
    kind,
    enabled: source.enabled,
    watch: source.watch,
    order: source.order,
    manifests: [],
    snippets: [],
    warnings: [],
    error,
    fetchedAt: Date.now(),
    fromCache: false,
  };
}

export async function resolveRemoteCssSource(
  source: CssSnippetSource,
  overrides: CssSourceOverrides = {},
  deps: RemoteFetchDeps = {},
): Promise<ResolvedCssSource> {
  const { target, error: classifyError } = classifyRemoteUrl(source.path);
  const fallbackLabel = source.label.trim() || source.path.trim();
  if (!target || classifyError) {
    return emptyRemoteResolved(
      source,
      source.path.trim(),
      fallbackLabel,
      "invalid",
      classifyError ?? "无效的远程链接",
    );
  }

  const label = source.label.trim() || target.defaultLabel;
  const warnings: string[] = [];
  const usedIds = new Set<string>();
  const resolvedPath = target.kind === "manifest" ? target.url : target.apiUrl;

  try {
    const manifestEntries =
      target.kind === "manifest"
        ? [{ url: target.url, relPath: path.posix.basename(new URL(target.url).pathname) || "manifest.json" }]
        : await collectGithubJsonManifestUrls(target, deps, warnings);

    const manifests: string[] = [];
    const snippets: ResolvedExternalSnippet[] = [];

    for (const entry of manifestEntries) {
      let text: string;
      let finalUrl: string;
      try {
        const fetched = await fetchSafeText(entry.url, MAX_MANIFEST_BYTES, deps);
        text = fetched.text;
        finalUrl = fetched.finalUrl;
      } catch (error) {
        const msg = `拉取 ${entry.relPath} 失败：${error instanceof Error ? error.message : String(error)}`;
        if (target.kind === "manifest") {
          return emptyRemoteResolved(source, resolvedPath, label, "url", msg);
        }
        warnings.push(msg);
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        const msg = `JSON 解析失败（${entry.relPath}）：${error instanceof Error ? error.message : String(error)}`;
        if (target.kind === "manifest") {
          return emptyRemoteResolved(source, finalUrl, label, "invalid", msg);
        }
        warnings.push(msg);
        continue;
      }

      const manifestObj = new URL(finalUrl);
      const allowedRootUrl =
        target.kind === "manifest"
          ? parentDirectoryUrl(manifestObj)
          : target.allowedRootUrl;

      const parsedResult = await parseManifestPayload({
        parsed,
        manifestPath: finalUrl,
        relManifest: entry.relPath,
        source,
        sourceLabel: label,
        isExplicitSingleFile: target.kind === "manifest",
        overrides,
        usedIds,
        warnings,
        loadCss: async (relFile) => {
          const trimmed = relFile.trim();
          if (!trimmed || trimmed.includes("\0")) {
            return { css: "", cssFilePath: null, error: "file 路径无效" };
          }
          if (trimmed.startsWith("/") || trimmed.startsWith("//") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
            return { css: "", cssFilePath: null, error: "file 必须是相对于清单 JSON 的相对路径" };
          }
          if (!trimmed.split(/[?#]/)[0].toLowerCase().endsWith(".css")) {
            return { css: "", cssFilePath: null, error: `file 只支持 .css 文件（当前：${trimmed}）` };
          }
          let cssUrl: URL;
          try {
            cssUrl = new URL(trimmed, manifestObj);
          } catch {
            return { css: "", cssFilePath: null, error: `无法解析 CSS 路径：${trimmed}` };
          }
          if (!isSameRootUrl(cssUrl, allowedRootUrl)) {
            return { css: "", cssFilePath: null, error: `CSS 文件越界或跨源：${trimmed}` };
          }
          try {
            const fetched = await fetchSafeText(cssUrl.href, MAX_SNIPPET_CSS_LENGTH, deps);
            const finalCssUrl = new URL(fetched.finalUrl);
            if (!isSameRootUrl(finalCssUrl, allowedRootUrl)) {
              return { css: "", cssFilePath: fetched.finalUrl, error: `CSS 重定向越界或跨源：${trimmed}` };
            }
            return { css: fetched.text, cssFilePath: fetched.finalUrl, error: null };
          } catch (error) {
            return {
              css: "",
              cssFilePath: cssUrl.href,
              error: `拉取 CSS 失败（${trimmed}）：${error instanceof Error ? error.message : String(error)}`,
            };
          }
        },
      });

      if (parsedResult.fatalError) {
        const res = emptyRemoteResolved(source, finalUrl, label, "invalid", parsedResult.fatalError);
        res.manifests = [finalUrl];
        res.warnings = warnings;
        return res;
      }

      if (parsedResult.matched) {
        manifests.push(finalUrl);
        snippets.push(...parsedResult.snippets);
      }
    }

    if (manifests.length === 0) {
      warnings.push("远程目录下未识别到包含 snippets 数组的 JSON 清单");
    }

    return {
      id: source.id,
      path: source.path,
      resolvedPath,
      label,
      kind: "url",
      enabled: source.enabled,
      watch: source.watch,
      order: source.order,
      manifests,
      snippets,
      warnings,
      error: null,
      fetchedAt: Date.now(),
      fromCache: false,
    };
  } catch (error) {
    return emptyRemoteResolved(
      source,
      resolvedPath,
      label,
      "url",
      `拉取远程源失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
