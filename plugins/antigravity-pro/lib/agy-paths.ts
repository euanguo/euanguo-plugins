import { homedir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";

interface Statement {
  all(...params: unknown[]): any[];
  run(...params: unknown[]): unknown;
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}

export type SqliteDatabaseClass = new (
  path: string,
  options?: Record<string, unknown>,
) => SqliteDatabase;

/** Where agy keeps account data and conversations, following its directory flags. */
export function resolveAgyProfile(
  agyArgs: readonly string[],
  home = homedir(),
): { geminiDir: string; appDataDir: string } {
  const flag = (...names: string[]) => {
    for (let i = 0; i < agyArgs.length; i++) {
      for (const name of names) {
        if (agyArgs[i] === name) return agyArgs[i + 1];
        if (agyArgs[i].startsWith(`${name}=`)) {
          return agyArgs[i].slice(name.length + 1);
        }
      }
    }
    return undefined;
  };
  const gemini = flag("--gemini-dir", "--gemini_dir") ?? ".gemini";
  const geminiDir = isAbsolute(gemini) ? normalize(gemini) : join(home, gemini);
  const appData = flag("--app-data-dir", "--app_data_dir") ?? "antigravity-cli";
  const appDataDir = isAbsolute(appData)
    ? normalize(appData)
    : join(geminiDir, appData);
  return { geminiDir, appDataDir };
}

export function resolveAgyAppDataDir(
  agyArgs: readonly string[],
  home?: string,
): string {
  return resolveAgyProfile(agyArgs, home).appDataDir;
}
