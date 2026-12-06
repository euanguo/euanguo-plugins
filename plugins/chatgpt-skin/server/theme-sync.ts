/**
 * Managed BB custom-theme synchronization for ChatGPT Skin Studio.
 *
 * Writes the compiled `theme.css`, `pierre-light.json`, and `pierre-dark.json`
 * into BB's official user theme directory (`<themeRoot>/ChatGPT-Studio/`) only
 * when non-stock presets/overrides are active, and invokes `bb.sdk.theme.set(...)`
 * whenever ChatGPT Skin is active.
 *
 * Going through BB's native theme pipeline ensures:
 *   1. `#bb-app-theme` updates atomically and increments `appThemeEpoch` so
 *      already-mounted xterm terminals and Mermaid diagrams repaint live.
 *   2. `resolvedCodeTheme` updates with a fresh content fingerprint so Monaco
 *      Editor and `@pierre/diffs` repaint live with the preset's authentic
 *      canvas background and syntax palette instead of static `#ffffff`/`#181818`.
 *   3. Plugin source files inside the package directory remain strictly immutable.
 *   4. Stock resets clean up the managed directory so Settings -> Appearance
 *      does not accumulate duplicate or legacy entries.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  CHATGPT_THEME_ID,
  LEGACY_MANAGED_CUSTOM_THEME_ID,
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
  error?: string;
}

export type SkinConfigInput = ChatgptSkinConfig | (() => ChatgptSkinConfig);

export interface ManagedThemeSync {
  syncConfig(
    configOrReader: SkinConfigInput,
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
  return (
    themeId === CHATGPT_THEME_ID ||
    themeId === MANAGED_CUSTOM_THEME_ID ||
    themeId === LEGACY_MANAGED_CUSTOM_THEME_ID
  );
}

async function removeManagedThemeDirIfExists(
  themeRoot: string,
  themeId: string,
  log?: ThemeSyncLoggerLike,
): Promise<boolean> {
  // Verify exact-case directory entry via readdir so case-insensitive filesystems
  // (macOS APFS / Windows NTFS) never delete a differently-cased sibling theme.
  let entries: string[];
  try {
    entries = await readdir(themeRoot);
  } catch {
    return false;
  }
  if (!entries.includes(themeId)) return false;
  const dir = path.join(themeRoot, themeId);
  try {
    await rm(dir, { recursive: true, force: true });
    return true;
  } catch (error) {
    log?.warn(
      `chatgpt-skin: failed to remove stale managed theme dir ${dir}: ${String(error)}`,
    );
    return false;
  }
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
    configOrReader: SkinConfigInput,
    options?: { forceActivate?: boolean },
  ): Promise<SyncManagedThemeResult> {
    // Resolve latest persisted config when our turn runs inside the serialized
    // queue so rapid edits cannot overwrite a newer state with a stale snapshot.
    const config =
      typeof configOrReader === "function" ? configOrReader() : configOrReader;
    const forceActivate = options?.forceActivate === true;
    const isStock = isStockSkinConfig(config);
    let catalog: {
      dir?: string | null;
      active?: { themeId?: string | null } | null;
    };

    try {
      catalog = await deps.sdk.theme.catalog();
    } catch (error) {
      const message = `theme catalog unavailable during sync: ${String(error)}`;
      deps.log?.warn(`chatgpt-skin: ${message}`);
      if (forceActivate) {
        try {
          await deps.sdk.theme.set(CHATGPT_THEME_ID);
          return {
            synced: false,
            filesWritten: false,
            activeThemeId: CHATGPT_THEME_ID,
            error: message,
          };
        } catch (setError) {
          const setMessage = `failed to activate fallback plugin theme: ${String(setError)}`;
          deps.log?.warn(`chatgpt-skin: ${setMessage}`);
          return {
            synced: false,
            filesWritten: false,
            activeThemeId: null,
            error: setMessage,
          };
        }
      }
      return {
        synced: false,
        filesWritten: false,
        activeThemeId: null,
        error: message,
      };
    }

    const activeId =
      typeof catalog.active?.themeId === "string"
        ? catalog.active.themeId
        : null;
    const themeRoot =
      typeof catalog.dir === "string" && catalog.dir.trim().length > 0
        ? catalog.dir
        : null;
    const isActive = isChatgptManagedOrPluginThemeId(activeId);

    // Stock ChatGPT Default uses the declarative plugin theme directly; switch
    // away from any managed theme FIRST before cleaning up managed directories.
    if (isStock) {
      if (!isActive && !forceActivate) {
        let removed = false;
        if (themeRoot !== null) {
          const [r1, r2] = await Promise.all([
            removeManagedThemeDirIfExists(themeRoot, MANAGED_CUSTOM_THEME_ID, deps.log),
            removeManagedThemeDirIfExists(themeRoot, LEGACY_MANAGED_CUSTOM_THEME_ID, deps.log),
          ]);
          removed = r1 || r2;
        }
        return {
          synced: false,
          filesWritten: removed,
          activeThemeId: activeId,
        };
      }

      if (forceActivate || activeId !== CHATGPT_THEME_ID) {
        try {
          await deps.sdk.theme.set(CHATGPT_THEME_ID);
        } catch (error) {
          const message = `failed to switch to stock plugin theme: ${String(error)}`;
          deps.log?.warn(`chatgpt-skin: ${message}`);
          return {
            synced: false,
            filesWritten: false,
            activeThemeId: activeId,
            error: message,
          };
        }
      }

      let removed = false;
      if (themeRoot !== null) {
        const [r1, r2] = await Promise.all([
          removeManagedThemeDirIfExists(themeRoot, MANAGED_CUSTOM_THEME_ID, deps.log),
          removeManagedThemeDirIfExists(themeRoot, LEGACY_MANAGED_CUSTOM_THEME_ID, deps.log),
        ]);
        removed = r1 || r2;
      }

      return {
        synced: true,
        filesWritten: removed,
        activeThemeId: CHATGPT_THEME_ID,
      };
    }

    // Non-stock presets/overrides: materialize managed directory only when
    // ChatGPT Skin is active, being activated, or already materialized on disk.
    let filesWritten = false;
    let managedReady = false;
    const shouldMaterialize =
      themeRoot !== null &&
      (isActive ||
        forceActivate ||
        existsSync(path.join(themeRoot, MANAGED_CUSTOM_THEME_ID)));

    if (shouldMaterialize && themeRoot !== null) {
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

    if (!isActive && !forceActivate) {
      if (themeRoot !== null) {
        await removeManagedThemeDirIfExists(
          themeRoot,
          LEGACY_MANAGED_CUSTOM_THEME_ID,
          deps.log,
        );
      }
      return {
        synced: false,
        filesWritten,
        activeThemeId: activeId,
      };
    }

    const targetThemeId = managedReady
      ? MANAGED_CUSTOM_THEME_ID
      : CHATGPT_THEME_ID;
    const shouldPushTheme =
      forceActivate ||
      activeId !== targetThemeId ||
      (targetThemeId === MANAGED_CUSTOM_THEME_ID && filesWritten);

    if (shouldPushTheme) {
      try {
        await deps.sdk.theme.set(targetThemeId);
      } catch (error) {
        const message = `failed to activate ${targetThemeId}: ${String(error)}`;
        deps.log?.warn(`chatgpt-skin: ${message}`);
        return {
          synced: false,
          filesWritten,
          activeThemeId: activeId,
          error: message,
        };
      }
    }

    if (themeRoot !== null) {
      await removeManagedThemeDirIfExists(
        themeRoot,
        LEGACY_MANAGED_CUSTOM_THEME_ID,
        deps.log,
      );
    }

    return {
      synced: true,
      filesWritten,
      activeThemeId: targetThemeId,
    };
  }

  return {
    syncConfig(configOrReader, options) {
      const task = queue.then(
        () => runSync(configOrReader, options),
        () => runSync(configOrReader, options),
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
