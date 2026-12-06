/**
 * Managed BB custom-theme synchronization for ChatGPT Skin Studio.
 *
 * Writes the compiled `theme.css`, `pierre-light.json`, and `pierre-dark.json`
 * into BB's official user theme directory (`<themeRoot>/chatgpt-skin/`) and
 * invokes `bb.sdk.theme.set(...)` whenever ChatGPT Skin is active.
 *
 * Going through BB's native theme pipeline ensures:
 *   1. `#bb-app-theme` updates atomically and increments `appThemeEpoch` so
 *      already-mounted xterm terminals and Mermaid diagrams repaint live.
 *   2. `resolvedCodeTheme` updates with a fresh content fingerprint so Monaco
 *      Editor and `@pierre/diffs` repaint live with the preset's authentic
 *      canvas background and syntax palette instead of static `#ffffff`/`#181818`.
 *   3. Plugin source files inside the package directory remain strictly immutable.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  CHATGPT_THEME_ID,
  MANAGED_CUSTOM_THEME_ID,
} from "../lib/constants.ts";
import {
  compileManagedThemeBundle,
  isStockSkinConfig,
} from "../lib/theme-engine.ts";
import type { ChatgptSkinConfig } from "../lib/types.ts";

export interface ThemeSyncSdkLike {
  theme: {
    catalog(): Promise<{
      dir?: string | null;
      active?: { themeId?: string | null } | null;
    }>;
    set(themeId: string): Promise<unknown>;
  };
}

export interface ThemeSyncLoggerLike {
  warn(message: string): void;
}

export interface SyncManagedThemeResult {
  synced: boolean;
  filesWritten: boolean;
  activeThemeId: string | null;
}

export interface ManagedThemeSync {
  syncConfig(
    config: ChatgptSkinConfig,
    options?: { forceActivate?: boolean },
  ): Promise<SyncManagedThemeResult>;
}

function resolveDefaultBaseCssPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, "..", "themes/chatgpt.css"),
    path.resolve(currentDir, "themes/chatgpt.css"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

async function writeFileIfChanged(
  filePath: string,
  nextContent: string,
): Promise<boolean> {
  try {
    const existing = await readFile(filePath, "utf8");
    if (existing === nextContent) return false;
  } catch {
    // Missing or unreadable file — write fresh copy below.
  }

  const tmpPath = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  await writeFile(tmpPath, nextContent, "utf8");
  await rename(tmpPath, filePath);
  return true;
}

export async function writeManagedThemeFiles(
  themeRoot: string,
  baseCss: string,
  config: ChatgptSkinConfig,
): Promise<{ changed: boolean; dir: string; revisionHash: string }> {
  const dir = path.join(themeRoot, MANAGED_CUSTOM_THEME_ID);
  await mkdir(dir, { recursive: true });
  const bundle = compileManagedThemeBundle(baseCss, config);

  const [cssChanged, lightChanged, darkChanged] = await Promise.all([
    writeFileIfChanged(path.join(dir, "theme.css"), bundle.css),
    writeFileIfChanged(
      path.join(dir, "pierre-light.json"),
      `${JSON.stringify(bundle.lightCodeTheme, null, 2)}\n`,
    ),
    writeFileIfChanged(
      path.join(dir, "pierre-dark.json"),
      `${JSON.stringify(bundle.darkCodeTheme, null, 2)}\n`,
    ),
  ]);

  return {
    changed: cssChanged || lightChanged || darkChanged,
    dir,
    revisionHash: bundle.revisionHash,
  };
}

export function isChatgptManagedOrPluginThemeId(
  themeId: string | null | undefined,
): boolean {
  return themeId === CHATGPT_THEME_ID || themeId === MANAGED_CUSTOM_THEME_ID;
}

export function createManagedThemeSync(deps: {
  sdk: ThemeSyncSdkLike;
  log?: ThemeSyncLoggerLike;
  baseCssPath?: string;
}): ManagedThemeSync {
  const cssPath = deps.baseCssPath ?? resolveDefaultBaseCssPath();
  let cachedBaseCss: string | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  async function readBaseCss(): Promise<string> {
    if (cachedBaseCss !== null) return cachedBaseCss;
    cachedBaseCss = await readFile(cssPath, "utf8");
    return cachedBaseCss;
  }

  async function runSync(
    config: ChatgptSkinConfig,
    options?: { forceActivate?: boolean },
  ): Promise<SyncManagedThemeResult> {
    const forceActivate = options?.forceActivate === true;
    const isStock = isStockSkinConfig(config);
    let catalog: {
      dir?: string | null;
      active?: { themeId?: string | null } | null;
    };

    try {
      catalog = await deps.sdk.theme.catalog();
    } catch (error) {
      deps.log?.warn(
        `chatgpt-skin: theme catalog unavailable during sync: ${String(error)}`,
      );
      if (forceActivate) {
        await deps.sdk.theme.set(CHATGPT_THEME_ID);
        return {
          synced: false,
          filesWritten: false,
          activeThemeId: CHATGPT_THEME_ID,
        };
      }
      return { synced: false, filesWritten: false, activeThemeId: null };
    }

    const activeId =
      typeof catalog.active?.themeId === "string"
        ? catalog.active.themeId
        : null;
    const themeRoot =
      typeof catalog.dir === "string" && catalog.dir.trim().length > 0
        ? catalog.dir
        : null;

    let filesWritten = false;
    let managedReady = false;

    if (themeRoot !== null) {
      try {
        const baseCss = await readBaseCss();
        const written = await writeManagedThemeFiles(themeRoot, baseCss, config);
        filesWritten = written.changed;
        managedReady = true;
      } catch (error) {
        deps.log?.warn(
          `chatgpt-skin: failed to write managed theme files into ${themeRoot}: ${String(error)}`,
        );
      }
    }

    const isActive = isChatgptManagedOrPluginThemeId(activeId);
    if (!isActive && !forceActivate) {
      return {
        synced: false,
        filesWritten,
        activeThemeId: activeId,
      };
    }

    const targetThemeId =
      !isStock && managedReady ? MANAGED_CUSTOM_THEME_ID : CHATGPT_THEME_ID;
    const shouldPushTheme =
      forceActivate ||
      activeId !== targetThemeId ||
      (targetThemeId === MANAGED_CUSTOM_THEME_ID && filesWritten);

    if (shouldPushTheme) {
      await deps.sdk.theme.set(targetThemeId);
    }

    return {
      synced: true,
      filesWritten,
      activeThemeId: targetThemeId,
    };
  }

  return {
    syncConfig(config, options) {
      const task = queue.then(
        () => runSync(config, options),
        () => runSync(config, options),
      );
      queue = task.catch(() => undefined);
      return task;
    },
  };
}

export function createPluginManagedThemeSync(bb: BbPluginApi): ManagedThemeSync {
  return createManagedThemeSync({
    sdk: bb.sdk,
    log: bb.log,
  });
}
