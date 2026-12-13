import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ATMOSPHERE_MANAGED_THEME_ID } from "../lib/constants.ts";
import {
  resolveActivePack,
  type AtmosphereConfig,
} from "../lib/domain/pack-schema.ts";
import { compileAtmosphereThemeBundle } from "../lib/domain/theme-compiler.ts";

export interface ThemeSyncSdkLike {
  theme?: {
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

export interface AtmosphereThemeSyncResult {
  readonly synced: boolean;
  readonly filesWritten: boolean;
  readonly managedThemeId: string | null;
  readonly error?: string;
}

export interface AtmosphereThemeSync {
  syncConfig(
    configOrReader: AtmosphereConfig | (() => AtmosphereConfig),
    options?: { activateManagedTheme?: boolean; restoreHostTheme?: boolean },
  ): Promise<AtmosphereThemeSyncResult>;
}

async function writeFileAtomicIfChanged(
  filePath: string,
  nextContent: string,
): Promise<boolean> {
  try {
    const existing = await readFile(filePath, "utf8");
    if (existing === nextContent) return false;
  } catch {
    // Missing or unreadable file — write below.
  }
  const tmpPath = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await writeFile(tmpPath, nextContent, "utf8");
    await rename(tmpPath, filePath);
    return true;
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function removeExactManagedDir(
  themeRoot: string,
  themeId: string,
  log?: ThemeSyncLoggerLike,
): Promise<boolean> {
  let entries: string[];
  try {
    entries = await readdir(themeRoot);
  } catch {
    return false;
  }
  // Exact-case check protects sibling directories on case-insensitive filesystems.
  if (!entries.includes(themeId)) return false;
  const targetDir = path.join(themeRoot, themeId);
  try {
    await rm(targetDir, { recursive: true, force: true });
    return true;
  } catch (error) {
    log?.warn(`atmosphere: failed removing managed theme dir ${targetDir}: ${String(error)}`);
    return false;
  }
}

/**
 * Serialized, atomic managed-theme writer restricted strictly to `<themeRoot>/Atmosphere-Pack/`.
 * Never touches `<themeRoot>/ChatGPT-Studio/` or any third-party BB theme directory.
 */
export function createAtmosphereThemeSync(deps: {
  sdk: ThemeSyncSdkLike;
  log?: ThemeSyncLoggerLike;
}): AtmosphereThemeSync {
  let queue: Promise<unknown> = Promise.resolve();

  async function runSync(
    configOrReader: AtmosphereConfig | (() => AtmosphereConfig),
    options?: { activateManagedTheme?: boolean; restoreHostTheme?: boolean },
  ): Promise<AtmosphereThemeSyncResult> {
    const themeApi = deps.sdk.theme;
    if (!themeApi) {
      return { synced: false, filesWritten: false, managedThemeId: null };
    }

    const config =
      typeof configOrReader === "function" ? configOrReader() : configOrReader;
    const activePack = resolveActivePack(config);

    let themeRoot: string | null = null;
    let activeThemeId: string | null = null;
    try {
      const catalog = await themeApi.catalog();
      themeRoot = catalog.dir ?? null;
      activeThemeId = catalog.active?.themeId ?? null;
    } catch (error) {
      return {
        synced: false,
        filesWritten: false,
        managedThemeId: null,
        error: `theme.catalog failed: ${String(error)}`,
      };
    }

    if (!themeRoot) {
      return { synced: false, filesWritten: false, managedThemeId: null };
    }

    const bundle = !config.muted ? compileAtmosphereThemeBundle(activePack) : null;
    if (!bundle) {
      if (
        activeThemeId === ATMOSPHERE_MANAGED_THEME_ID &&
        (options?.restoreHostTheme || (options?.activateManagedTheme && activePack.id === "clean-off"))
      ) {
        try {
          await themeApi.set("default");
          activeThemeId = "default";
        } catch (error) {
          deps.log?.warn(`atmosphere: failed restoring default theme: ${String(error)}`);
        }
      }
      // Tokenless or muted pack: remove Atmosphere-Pack directory only if it is not currently active.
      if (activeThemeId !== ATMOSPHERE_MANAGED_THEME_ID) {
        await removeExactManagedDir(themeRoot, ATMOSPHERE_MANAGED_THEME_ID, deps.log);
      }
      return {
        synced: true,
        filesWritten: false,
        managedThemeId: activeThemeId === ATMOSPHERE_MANAGED_THEME_ID ? ATMOSPHERE_MANAGED_THEME_ID : null,
      };
    }

    const dir = path.join(themeRoot, ATMOSPHERE_MANAGED_THEME_ID);
    await mkdir(dir, { recursive: true });
    const [cssChanged, lightChanged, darkChanged] = await Promise.all([
      writeFileAtomicIfChanged(path.join(dir, "theme.css"), bundle.css),
      writeFileAtomicIfChanged(
        path.join(dir, "pierre-light.json"),
        `${JSON.stringify(bundle.lightCodeTheme, null, 2)}\n`,
      ),
      writeFileAtomicIfChanged(
        path.join(dir, "pierre-dark.json"),
        `${JSON.stringify(bundle.darkCodeTheme, null, 2)}\n`,
      ),
    ]);

    const filesWritten = cssChanged || lightChanged || darkChanged;
    if (options?.activateManagedTheme || activeThemeId === ATMOSPHERE_MANAGED_THEME_ID) {
      try {
        await themeApi.set(ATMOSPHERE_MANAGED_THEME_ID);
      } catch (error) {
        return {
          synced: false,
          filesWritten,
          managedThemeId: ATMOSPHERE_MANAGED_THEME_ID,
          error: `theme.set failed: ${String(error)}`,
        };
      }
    }

    return {
      synced: true,
      filesWritten,
      managedThemeId: ATMOSPHERE_MANAGED_THEME_ID,
    };
  }

  return {
    syncConfig(configOrReader, options) {
      const next = queue.then(
        () => runSync(configOrReader, options),
        () => runSync(configOrReader, options),
      );
      queue = next;
      return next;
    },
  };
}
