#!/usr/bin/env node
/**
 * Minimal, idempotent, reversible patch for a packaged BB desktop app's
 * built-in `bb-harness/dist/server.js`.
 *
 * Adds dynamic custom OpenAI-compatible / Responses / Anthropic providers
 * configured via `<bb-harness-data-dir>/custom-providers.json` (defaults
 * to `{ "providers": [] }` when absent), fetching real model IDs, display
 * names, context windows, and reasoning levels directly from `<baseUrl>/models`.
 *
 * Backups are stored OUTSIDE the `.app` bundle under `~/.bb/backups/bb-harness/`
 * so patching/restoring never leaves extra files inside the app bundle.
 *
 * Usage:
 *   node patch-bb-harness.mjs --dry-run
 *   node patch-bb-harness.mjs --apply
 *   node patch-bb-harness.mjs --restore
 *   node patch-bb-harness.mjs --migrate-backup
 *   node patch-bb-harness.mjs --status
 *
 * Options:
 *   --app <path>         Path to BB .app bundle (default: "/Applications/bb Nightly.app")
 *   --target <path>      Direct path to bb-harness/dist/server.js
 *   --backup-dir <path>  Directory for pristine backups (default: "~/.bb/backups/bb-harness")
 *   --force              Allow --restore even when app version or current hash differs
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const BEGIN_MARKER = "/*__BB_CUSTOM_PROVIDERS_BEGIN_V1__*/";
const END_MARKER = "/*__BB_CUSTOM_PROVIDERS_END_V1__*/";
const DEFAULT_APP = "/Applications/bb Nightly.app";
const DEFAULT_BACKUP_DIR = path.join(os.homedir(), ".bb", "backups", "bb-harness");
const REL_SERVER_JS =
  "Contents/Resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/bb-harness/dist/server.js";

function inferAppPath(serverJs) {
  const parts = path.resolve(serverJs).split(path.sep);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (parts[i].endsWith(".app")) {
      return parts.slice(0, i + 1).join(path.sep) || path.sep;
    }
  }
  return null;
}

function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function sha256File(filePath) {
  return sha256Buffer(readFileSync(filePath));
}

function makeBackupPaths(serverJs, appPath, backupDir) {
  const resolved = path.resolve(serverJs);
  const hash12 = sha256Buffer(Buffer.from(resolved)).slice(0, 12);
  const baseLabel = appPath
    ? path.basename(appPath, ".app")
    : path.basename(resolved, ".js");
  const slug =
    baseLabel
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "") || "bb-harness";
  const key = `${slug}-${hash12}`;
  return {
    backupDir,
    backupJs: path.join(backupDir, `${key}.orig.js`),
    backupMetaPath: path.join(backupDir, `${key}.meta.json`),
    legacyBackupJs: `${serverJs}.magpie-orig`,
  };
}

function readAppVersion(appPath) {
  if (!appPath || process.platform !== "darwin") return null;
  const plist = path.join(appPath, "Contents", "Info.plist");
  if (!existsSync(plist)) return null;
  const readKey = (k) => {
    const res = spawnSync("plutil", ["-extract", k, "raw", "-o", "-", plist], {
      encoding: "utf8",
    });
    return res.status === 0 ? res.stdout.trim() || null : null;
  };
  return readKey("CFBundleShortVersionString") ?? readKey("CFBundleVersion");
}

function verifyCodesign(appPath) {
  if (!appPath || process.platform !== "darwin" || !existsSync(appPath)) {
    return null;
  }
  const res = spawnSync("codesign", ["--verify", "--deep", "--strict", appPath], {
    encoding: "utf8",
  });
  const detail = [res.stdout, res.stderr]
    .map((s) => (s ?? "").trim())
    .filter(Boolean)
    .join("\n");
  return {
    valid: res.status === 0,
    exitCode: res.status,
    detail: detail || (res.status === 0 ? "valid on disk" : "verification failed"),
  };
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, filePath);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}

function writeFileAtomicWithMode(targetPath, content, mode) {
  const tmp = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.bb-cp-${process.pid}.tmp`,
  );
  try {
    writeFileSync(tmp, content);
    if (typeof mode === "number") {
      try {
        chmodSync(tmp, mode);
      } catch {}
    }
    renameSync(tmp, targetPath);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}

function checkSyntaxInTemp(sourceText) {
  const tmpCheck = path.join(
    os.tmpdir(),
    `bb-cp-check-${process.pid}-${Date.now()}.mjs`,
  );
  try {
    writeFileSync(tmpCheck, sourceText, "utf8");
    execFileSync(process.execPath, ["--check", tmpCheck], { stdio: "inherit" });
  } finally {
    if (existsSync(tmpCheck)) unlinkSync(tmpCheck);
  }
}

function ensureBackupDir(backupDir) {
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
}

function saveExternalBackup({ sourcePath, sourceBuf, serverJs, appPath, appVersion, paths }) {
  ensureBackupDir(paths.backupDir);
  const buf = sourceBuf ?? readFileSync(sourcePath);
  const sha = sha256Buffer(buf);
  const tmp = `${paths.backupJs}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, buf, { mode: 0o600 });
    renameSync(tmp, paths.backupJs);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
  const meta = {
    serverJs: path.resolve(serverJs),
    appPath: appPath ? path.resolve(appPath) : null,
    appVersion,
    originalSha256: sha,
    originalBytes: buf.length,
    backedUpAt: new Date().toISOString(),
  };
  writeJsonAtomic(paths.backupMetaPath, meta);
  return meta;
}

function migrateLegacyBackup({ serverJs, appPath, appVersion, paths }) {
  if (!existsSync(paths.legacyBackupJs)) {
    return { migrated: false, removedLegacy: false };
  }
  const legacyBuf = readFileSync(paths.legacyBackupJs);
  const legacySha = sha256Buffer(legacyBuf);
  if (existsSync(paths.backupJs)) {
    const extSha = sha256File(paths.backupJs);
    if (extSha !== legacySha) {
      return {
        migrated: false,
        removedLegacy: false,
        conflict: `External backup sha256 (${extSha.slice(0, 12)}) differs from legacy in-bundle backup (${legacySha.slice(0, 12)})`,
      };
    }
    unlinkSync(paths.legacyBackupJs);
    return { migrated: false, removedLegacy: true };
  }
  const meta = saveExternalBackup({
    sourceBuf: legacyBuf,
    serverJs,
    appPath,
    appVersion,
    paths,
  });
  const savedSha = sha256File(paths.backupJs);
  if (savedSha !== legacySha) {
    throw new Error("Migrated backup checksum mismatch; keeping legacy backup intact");
  }
  unlinkSync(paths.legacyBackupJs);
  return { migrated: true, removedLegacy: true, meta };
}

function parseArgs(argv) {
  let mode = "dry-run";
  let appPath = DEFAULT_APP;
  let targetPath = null;
  let backupDir = DEFAULT_BACKUP_DIR;
  let force = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") mode = "dry-run";
    else if (arg === "--apply") mode = "apply";
    else if (arg === "--restore") mode = "restore";
    else if (arg === "--migrate-backup") mode = "migrate-backup";
    else if (arg === "--status") mode = "status";
    else if (arg === "--force") force = true;
    else if (arg === "--app" && argv[i + 1]) appPath = argv[++i];
    else if (arg === "--target" && argv[i + 1]) targetPath = argv[++i];
    else if (arg === "--backup-dir" && argv[i + 1]) backupDir = path.resolve(argv[++i]);
    else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: node patch-bb-harness.mjs [--dry-run|--apply|--restore|--migrate-backup|--status] [--app <bb.app>] [--target <server.js>] [--backup-dir <dir>] [--force]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  const serverJs = targetPath ? path.resolve(targetPath) : path.join(appPath, REL_SERVER_JS);
  const resolvedAppPath = targetPath ? inferAppPath(serverJs) : path.resolve(appPath);
  const paths = makeBackupPaths(serverJs, resolvedAppPath, backupDir);
  return { mode, serverJs, appPath: resolvedAppPath, force, ...paths };
}

function matchRequired(source, regex, label) {
  const m = source.match(regex);
  if (!m || !m[1]) {
    throw new Error(`Could not locate anchor "${label}" in ${regex}`);
  }
  return m[1];
}

function matchOptional(source, regex) {
  const m = source.match(regex);
  return m?.[1] ?? null;
}

function buildHelperBlock({ createProviderFn, oacApiFn, oarApiFn, amApiFn }) {
  const apiMapEntries = [
    `"openai-completions":${oacApiFn}`,
    ...(oarApiFn ? [`"openai-responses":${oarApiFn}`] : []),
    ...(amApiFn ? [`"anthropic-messages":${amApiFn}`] : []),
  ].join(",");

  return `${BEGIN_MARKER}
import {
  existsSync as __bbCpExists,
  mkdirSync as __bbCpMkdir,
  readFileSync as __bbCpReadFile,
  renameSync as __bbCpRename,
  writeFileSync as __bbCpWriteFile,
} from "node:fs";
import { join as __bbCpJoin } from "node:path";

const __bbCpApis = { ${apiMapEntries} };
const __bbCpDefaultConfig = { providers: [] };
const __bbCpLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const __bbCpConfigName = "custom-providers.json";
const __bbCpFeaturedIds = new Set();

function __bbCpIsFeatured(id) {
  return __bbCpFeaturedIds.has(id);
}

function __bbCpReadJson(filePath) {
  try {
    return JSON.parse(__bbCpReadFile(filePath, "utf8"));
  } catch {
    return null;
  }
}

function __bbCpWriteJson(filePath, data) {
  try {
    const tmp = filePath + ".tmp";
    __bbCpWriteFile(tmp, JSON.stringify(data, null, 2) + "\\n", { mode: 0o600 });
    __bbCpRename(tmp, filePath);
  } catch {}
}

function __bbCpNum(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function __bbCpRate(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n * 1_000_000 : 0;
}

function __bbCpThinkingMap(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const set = new Set(raw.map((x) => String(x).toLowerCase()));
  const map = {};
  for (const lvl of __bbCpLevels) {
    if (lvl === "off") {
      if (set.has("none") || set.has("off")) map[lvl] = "none";
      else map[lvl] = null;
    } else if (set.has(lvl)) {
      map[lvl] = lvl;
    } else {
      map[lvl] = null;
    }
  }
  return map;
}

function __bbCpToModel(entry, raw) {
  const id = typeof raw === "string" ? raw : raw?.id;
  if (typeof id !== "string" || id.trim() === "") return null;
  const obj = typeof raw === "object" && raw !== null ? raw : {};
  const api = entry.api || "openai-completions";
  const levels = Array.isArray(obj.reasoning_levels)
    ? obj.reasoning_levels
    : Array.isArray(obj.supported_reasoning_levels)
      ? obj.supported_reasoning_levels.map((x) => x?.effort).filter(Boolean)
      : [];
  const reasoning = Boolean(obj.reasoning) || levels.length > 0;
  const thinkingLevelMap = reasoning ? __bbCpThinkingMap(levels) : undefined;
  const inputModalities = Array.isArray(obj.modalities?.input)
    ? obj.modalities.input
    : ["text"];
  const input = inputModalities.includes("image") ? ["text", "image"] : ["text"];
  const pricing = obj.pricing && typeof obj.pricing === "object" ? obj.pricing : {};
  const contextWindow = __bbCpNum(
    obj.context_window ?? obj.context_length ?? obj.max_input_tokens,
    __bbCpNum(entry.defaultContextWindow, 200_000),
  );
  const maxTokens = __bbCpNum(
    obj.max_output_tokens ?? obj.max_tokens,
    __bbCpNum(entry.defaultMaxTokens, 32_768),
  );
  const baseUrl = String(entry.baseUrl).replace(/\\/+$/u, "");
  return {
    id,
    name: String(obj.display_name || obj.name || id),
    api,
    provider: entry.id,
    baseUrl,
    reasoning,
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    input,
    cost: {
      input: __bbCpRate(pricing.prompt ?? obj.cost?.input),
      output: __bbCpRate(pricing.completion ?? obj.cost?.output),
      cacheRead: __bbCpRate(pricing.input_cache_read ?? obj.cost?.cacheRead),
      cacheWrite: __bbCpRate(pricing.input_cache_write ?? obj.cost?.cacheWrite),
    },
    contextWindow,
    maxTokens,
    type: "chat",
    ...(api === "openai-completions"
      ? {
          compat: {
            supportsStore: false,
            supportsDeveloperRole: false,
            maxTokensField: "max_tokens",
            ...(entry.compat && typeof entry.compat === "object" ? entry.compat : {}),
          },
        }
      : {}),
  };
}

function __bbCpSetup(args) {
  const { directory, store, log } = args;
  const cfgPath = __bbCpJoin(directory, __bbCpConfigName);
  try {
    __bbCpMkdir(directory, { recursive: true, mode: 0o700 });
  } catch {}
  const cfg = __bbCpExists(cfgPath) ? __bbCpReadJson(cfgPath) : __bbCpDefaultConfig;
  const list = Array.isArray(cfg?.providers) ? cfg.providers : [];
  const listeners = new Set();
  const origOnChange = store.onChange.bind(store);
  store.onChange = (fn) => {
    listeners.add(fn);
    return origOnChange(fn);
  };
  const notify = () => {
    for (const fn of listeners) {
      try { fn(); } catch {}
    }
  };
  const timers = [];
  const providers = [];
  for (const rawEntry of list) {
    if (!rawEntry || typeof rawEntry !== "object" || rawEntry.enabled === false) continue;
    const id = typeof rawEntry.id === "string" ? rawEntry.id.trim() : "";
    const baseUrl = typeof rawEntry.baseUrl === "string" ? rawEntry.baseUrl.trim().replace(/\\/+$/u, "") : "";
    const api = rawEntry.api || "openai-completions";
    const apiFactory = __bbCpApis[api];
    if (!id || !baseUrl || !apiFactory) {
      log?.("skipping invalid custom provider entry", id || api);
      continue;
    }
    const entry = {
      ...rawEntry,
      id,
      name: String(rawEntry.name || id),
      baseUrl,
      api,
    };
    if (entry.featured !== false) __bbCpFeaturedIds.add(id);
    const cachePath = __bbCpJoin(directory, "custom-models-" + id.replace(/[^a-zA-Z0-9_-]/gu, "_") + ".json");
    const staticModels = Array.isArray(entry.models)
      ? entry.models.map((m) => __bbCpToModel(entry, m)).filter(Boolean)
      : null;
    const cachedRaw = __bbCpReadJson(cachePath);
    let currentModels = staticModels && staticModels.length > 0
      ? staticModels
      : Array.isArray(cachedRaw?.models)
        ? cachedRaw.models.map((m) => __bbCpToModel(entry, m)).filter(Boolean)
        : [];
    const fallbackKey = () => {
      if (typeof entry.apiKey === "string" && entry.apiKey.trim()) return entry.apiKey.trim();
      if (typeof entry.defaultToken === "string" && entry.defaultToken.trim()) return entry.defaultToken.trim();
      return "local-relay";
    };
    const keyAuth = {
      name: entry.name + " API key",
      login: async (interaction) => {
        const key = await interaction.prompt({
          type: "secret",
          message: "Enter API key for " + entry.name + " (leave blank to use default token)",
          allowEmpty: true,
        });
        return { type: "api_key", key: (key && key.trim()) || fallbackKey() };
      },
      resolve: async ({ credential }) => ({
        auth: {
          apiKey: (credential?.key && credential.key.trim()) || fallbackKey(),
          ...(entry.headers && typeof entry.headers === "object" ? { headers: entry.headers } : {}),
        },
        source: credential?.key ? "stored credential" : "custom provider default",
      }),
    };
    const modelsUrl = typeof entry.modelsUrl === "string" && entry.modelsUrl.trim()
      ? entry.modelsUrl.trim()
      : api === "anthropic-messages" && !baseUrl.endsWith("/v1")
        ? baseUrl + "/v1/models"
        : baseUrl + "/models";
    const refreshFromRemote = async () => {
      if (entry.fetchModels === false || (staticModels && staticModels.length > 0)) return currentModels;
      try {
        const cred = await store.read(id).catch(() => undefined);
        const token = (cred?.type === "api_key" && cred.key?.trim()) || fallbackKey();
        const headers = {
          ...(token ? { authorization: "Bearer " + token } : {}),
          ...(entry.headers && typeof entry.headers === "object" ? entry.headers : {}),
        };
        const res = await fetch(modelsUrl, {
          headers,
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return currentModels;
        const body = await res.json();
        const rawList = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
        const parsed = rawList.map((m) => __bbCpToModel(entry, m)).filter(Boolean);
        if (parsed.length > 0) {
          const prevKey = currentModels.map((m) => m.id + ":" + m.name + ":" + m.contextWindow).join("|");
          const nextKey = parsed.map((m) => m.id + ":" + m.name + ":" + m.contextWindow).join("|");
          currentModels = parsed;
          __bbCpWriteJson(cachePath, { fetchedAt: Date.now(), url: modelsUrl, models: rawList });
          if (prevKey !== nextKey) notify();
        }
      } catch (err) {
        log?.("custom provider model refresh failed for " + id, err);
      }
      return currentModels;
    };
    const provider = ${createProviderFn}({
      id,
      name: entry.name,
      baseUrl,
      ...(entry.headers && typeof entry.headers === "object" ? { headers: entry.headers } : {}),
      auth: { apiKey: keyAuth },
      models: currentModels,
      api: apiFactory(),
    });
    provider.getModels = () => currentModels;
    provider.getAllModels = () => currentModels;
    provider.refreshModels = refreshFromRemote;
    providers.push(provider);
    if (entry.autoSignIn !== false && store.accounts(id).length === 0) {
      void store.put(id, { type: "api_key", key: fallbackKey() }).catch(() => undefined);
    }
    if (entry.fetchModels !== false && !(staticModels && staticModels.length > 0)) {
      void refreshFromRemote();
      const intervalMs = __bbCpNum(entry.refreshIntervalMs, 5 * 60_000);
      const timer = setInterval(() => { void refreshFromRemote(); }, intervalMs);
      if (typeof timer.unref === "function") timer.unref();
      timers.push(timer);
    }
  }
  return {
    providers,
    dispose() {
      for (const timer of timers) clearInterval(timer);
      timers.length = 0;
    },
  };
}
${END_MARKER}`;
}

function stripExistingPatch(source) {
  const b = source.indexOf(BEGIN_MARKER);
  const e = source.indexOf(END_MARKER);
  if (b === -1 || e === -1 || e < b) return source;
  return source.slice(0, b).trimEnd() + "\n" + source.slice(e + END_MARKER.length).trimStart();
}

function applyPatchToSource(original) {
  const clean = stripExistingPatch(original);

  const createProviderFn = matchRequired(
    clean,
    /a\(([A-Za-z0-9_$]+),"createProvider"\)/,
    "createProvider",
  );
  const oacApiFn = matchRequired(
    clean,
    /var\s+([A-Za-z0-9_$]+)=a\(\(\)=>br\([^;]+,"openAICompletionsApi"\)/,
    "openAICompletionsApi",
  );
  const oarApiFn = matchOptional(
    clean,
    /var\s+([A-Za-z0-9_$]+)=a\(\(\)=>br\([^;]+,"openAIResponsesApi"\)/,
  );
  const amApiFn = matchOptional(
    clean,
    /var\s+([A-Za-z0-9_$]+)=a\((?:(?!var\s).){0,320},"anthropicMessagesApi"\)/,
  );

  // Locate createSignIns offered array injection anchor.
  const offeredRegex =
    /(let\s+[A-Za-z0-9_$]+=[A-Za-z0-9_$]+\(\{directory:t\.directory,log:t\.log\}\),n=t\.standInUrl\?\?process\.env\[[A-Za-z0-9_$]+\],i=t\.wrapProvider\?\?\([A-Za-z0-9_$]+=>[A-Za-z0-9_$]+\),r=\[)(\.\.\.n===void 0\|\|n===""\?\[\]:[A-Za-z0-9_$]+\(n\),)/;
  const offeredMatch = clean.match(offeredRegex);
  if (!offeredMatch) {
    throw new Error("Could not locate createSignIns offered[] anchor");
  }

  // Locate store variable name inside createSignIns.
  const storeVar = matchRequired(
    offeredMatch[1],
    /let\s+([A-Za-z0-9_$]+)=/,
    "createSignIns store var",
  );

  // Locate dispose(){<flows>.dispose()} inside createSignIns.
  const disposeRegex = /(dispose\(\)\{)([A-Za-z0-9_$]+\.dispose\(\))(\}\}\}a\([A-Za-z0-9_$]+,"createSignIns"\))/;
  if (!disposeRegex.test(clean)) {
    throw new Error("Could not locate createSignIns dispose() anchor");
  }

  // Locate featured:<isFeatured>(<var>) inside createSignIns describe().
  const featuredRegex = /(featured:)([A-Za-z0-9_$]+\([A-Za-z0-9_$]+\))(,methods:)/;
  const featMatch = clean.match(featuredRegex);
  if (!featMatch) {
    throw new Error("Could not locate describe() featured anchor");
  }
  const featArg = matchRequired(featMatch[2], /\(([A-Za-z0-9_$]+)\)/, "featured arg");

  let patched = clean.replace(
    offeredRegex,
    `let __bbCpInst=null;$1...(__bbCpInst=__bbCpSetup({directory:t.directory,store:${storeVar},log:t.log})).providers,$2`,
  );
  patched = patched.replace(
    disposeRegex,
    `$1__bbCpInst?.dispose();$2$3`,
  );
  patched = patched.replace(
    featuredRegex,
    `$1(__bbCpIsFeatured(${featArg}.id)||$2)$3`,
  );

  const helper = buildHelperBlock({ createProviderFn, oacApiFn, oarApiFn, amApiFn });
  patched = patched.trimEnd() + "\n\n" + helper + "\n";

  return {
    patched,
    anchors: {
      createProviderFn,
      oacApiFn,
      oarApiFn,
      amApiFn,
      storeVar,
      featArg,
    },
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { mode, serverJs, appPath, force, backupDir, backupJs, backupMetaPath, legacyBackupJs } =
    opts;
  const paths = { backupDir, backupJs, backupMetaPath, legacyBackupJs };

  if (!existsSync(serverJs)) {
    console.error(`Target not found: ${serverJs}`);
    process.exit(1);
  }

  const appVersion = readAppVersion(appPath);
  const currentStat = statSync(serverJs);
  const currentBuf = readFileSync(serverJs);
  const current = currentBuf.toString("utf8");
  const currentSha = sha256Buffer(currentBuf);
  const isPatched = current.includes(BEGIN_MARKER);
  const hasExternalBackup = existsSync(backupJs);
  const hasLegacyBackup = existsSync(legacyBackupJs);
  const meta = readJsonSafe(backupMetaPath);

  if (mode === "status") {
    const backupMatchesAppVersion =
      !meta || !appVersion || !meta.appVersion ? null : meta.appVersion === appVersion;
    const backupShaMatchesCurrent = hasExternalBackup ? sha256File(backupJs) === currentSha : null;
    const codesign = verifyCodesign(appPath);
    console.log(
      JSON.stringify(
        {
          serverJs,
          appPath,
          appVersion,
          isPatched,
          backupDir,
          externalBackup: hasExternalBackup ? backupJs : null,
          backupMeta: meta,
          backupMatchesAppVersion,
          backupShaMatchesCurrent,
          hasLegacyInBundleBackup: hasLegacyBackup,
          legacyBackupPath: hasLegacyBackup ? legacyBackupJs : null,
          codesign,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (mode === "migrate-backup") {
    if (!hasLegacyBackup) {
      console.log(
        JSON.stringify(
          {
            migrated: false,
            removedLegacy: false,
            reason: "No legacy in-bundle backup found",
            externalBackup: hasExternalBackup ? backupJs : null,
            codesign: verifyCodesign(appPath),
          },
          null,
          2,
        ),
      );
      return;
    }
    const res = migrateLegacyBackup({ serverJs, appPath, appVersion, paths });
    if (res.conflict) {
      console.error(`Cannot auto-migrate legacy backup: ${res.conflict}`);
      process.exit(1);
    }
    console.log(
      JSON.stringify(
        {
          ...res,
          externalBackup: backupJs,
          backupMetaPath,
          codesign: verifyCodesign(appPath),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (mode === "restore") {
    if (!hasExternalBackup && hasLegacyBackup) {
      const mig = migrateLegacyBackup({ serverJs, appPath, appVersion, paths });
      if (mig.conflict) {
        console.error(`Cannot auto-migrate legacy backup: ${mig.conflict}`);
        process.exit(1);
      }
    }
    if (!existsSync(backupJs)) {
      console.error(`No backup found at ${backupJs}`);
      process.exit(1);
    }
    const activeMeta = readJsonSafe(backupMetaPath);
    if (
      activeMeta?.appVersion &&
      appVersion &&
      activeMeta.appVersion !== appVersion &&
      !force
    ) {
      console.error(
        `Refusing to restore: backup is from app version ${activeMeta.appVersion}, current app is ${appVersion}. Re-run with --force only if you intend to overwrite.`,
      );
      process.exit(1);
    }

    const backupBuf = readFileSync(backupJs);
    const backupSha = sha256Buffer(backupBuf);
    const backupText = backupBuf.toString("utf8");

    if (!isPatched && currentSha !== backupSha && !force) {
      console.error(
        `Refusing to restore: target is currently unpatched and differs from backup (likely updated by a new BB build). Current sha256=${currentSha.slice(0, 12)}, backup sha256=${backupSha.slice(0, 12)}. Pass --force to override.`,
      );
      process.exit(1);
    }

    if (activeMeta?.originalSha256 && activeMeta.originalSha256 !== backupSha) {
      console.error(
        `Backup checksum mismatch against metadata (expected ${activeMeta.originalSha256.slice(0, 12)}, got ${backupSha.slice(0, 12)}). Aborting restore.`,
      );
      process.exit(1);
    }

    let restored = false;
    if (currentSha !== backupSha) {
      checkSyntaxInTemp(backupText);
      writeFileAtomicWithMode(serverJs, backupBuf, currentStat.mode);
      const afterSha = sha256File(serverJs);
      if (afterSha !== backupSha) {
        throw new Error(`Post-restore checksum mismatch (${afterSha} !== ${backupSha})`);
      }
      restored = true;
    }

    let removedLegacy = false;
    if (existsSync(legacyBackupJs)) {
      const legacySha = sha256File(legacyBackupJs);
      if (legacySha === backupSha || force) {
        unlinkSync(legacyBackupJs);
        removedLegacy = true;
      } else {
        console.error(
          `Warning: legacy backup ${legacyBackupJs} differs from restored backup; leaving it untouched.`,
        );
      }
    }

    const codesign = verifyCodesign(appPath);
    console.log(
      JSON.stringify(
        {
          mode: "restore",
          restored,
          alreadyMatched: !restored,
          serverJs,
          appPath,
          appVersion,
          restoredFrom: backupJs,
          sha256: backupSha,
          removedLegacyInBundleBackup: removedLegacy,
          syntaxCheck: restored ? "passed (node --check)" : "skipped (already matched)",
          codesign,
        },
        null,
        2,
      ),
    );
    return;
  }

  let baseSource;
  let pendingLegacyMigration = false;
  if (!isPatched) {
    baseSource = current;
  } else if (hasExternalBackup) {
    baseSource = readFileSync(backupJs, "utf8");
    pendingLegacyMigration = hasLegacyBackup;
  } else if (hasLegacyBackup) {
    baseSource = readFileSync(legacyBackupJs, "utf8");
    pendingLegacyMigration = true;
  } else {
    throw new Error(
      `Target is already patched, but no backup was found at ${backupJs} or ${legacyBackupJs}. Refusing to double-patch; reinstall/update BB or restore a clean server.js first.`,
    );
  }

  const { patched, anchors } = applyPatchToSource(baseSource);
  checkSyntaxInTemp(patched);

  const summary = {
    mode,
    serverJs,
    appPath,
    appVersion,
    backupJs,
    backupMetaPath,
    currentlyPatched: isPatched,
    willRefreshBackup: !isPatched,
    willMigrateOrCleanLegacyBackup: pendingLegacyMigration,
    originalBytes: baseSource.length,
    patchedBytes: patched.length,
    deltaBytes: patched.length - baseSource.length,
    anchors,
    syntaxCheck: "passed (node --check)",
  };

  if (mode === "dry-run") {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  let activeMeta = meta;
  if (!isPatched) {
    // Current file is pristine (first run or freshly updated by Nightly): save/refresh backup.
    activeMeta = saveExternalBackup({
      sourceBuf: currentBuf,
      serverJs,
      appPath,
      appVersion,
      paths,
    });
  } else if (hasLegacyBackup) {
    const mig = migrateLegacyBackup({ serverJs, appPath, appVersion, paths });
    if (mig.conflict) {
      console.error(`Cannot auto-migrate legacy backup: ${mig.conflict}`);
      process.exit(1);
    }
    if (mig.meta) activeMeta = mig.meta;
  }

  const patchedBuf = Buffer.from(patched, "utf8");
  writeFileAtomicWithMode(serverJs, patchedBuf, currentStat.mode);
  const patchedSha = sha256Buffer(patchedBuf);
  if (activeMeta) {
    writeJsonAtomic(backupMetaPath, {
      ...activeMeta,
      patchedSha256: patchedSha,
      patchedBytes: patchedBuf.length,
      patchedAt: new Date().toISOString(),
    });
  }
  console.log(
    JSON.stringify(
      {
        ...summary,
        applied: true,
        patchedSha256: patchedSha,
        legacyInBundleBackupPresent: existsSync(legacyBackupJs),
        codesign: verifyCodesign(appPath),
      },
      null,
      2,
    ),
  );
}

main();
