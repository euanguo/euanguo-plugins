import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  PluginCliError,
  cliCommand,
  defineCli,
} from "@get-bb/plugin-sdk";
import {
  ATMOSPHERE_SHARE_PREFIX,
  MAX_PACK_BYTES,
} from "../lib/constants.ts";
import {
  CODEX_THEME_PREFIX,
  importUniversalPack,
} from "../lib/domain/codex-adapter.ts";
import type { FxPluginConflict } from "../lib/domain/conflict-detector.ts";
import {
  BUILTIN_PACKS,
  encodePackShareCode,
  resolveActivePack,
} from "../lib/domain/pack-schema.ts";
import {
  derivePackNameHintFromPath,
  fetchRemotePackText,
} from "./pack-fetcher.ts";
import type { AtmosphereStore } from "./store.ts";

export interface AtmosphereCliDeps {
  store: AtmosphereStore;
  readConflicts: () => Promise<FxPluginConflict[]>;
  readDetectedTheme: () => Promise<{ id: string | null }>;
  syncAndBroadcast: (options?: { activateManagedTheme?: boolean }) => Promise<void>;
  fetchImpl?: typeof fetch;
}

function exitCodeForError(code: string): number {
  if (
    code === "E_CSS_EXTERNAL_URL_BLOCKED" ||
    code === "E_FETCH_HOST_SCHEME_FORBIDDEN" ||
    code === "E_PACK_SIZE_EXCEEDED" ||
    code === "E_GLSL_UNIFORM_VIOLATION"
  ) {
    return 3;
  }
  if (code === "E_REMOTE_FETCH_TIMEOUT") return 4;
  return 2;
}

export function createAtmosphereCli(deps: AtmosphereCliDeps) {
  return defineCli({
    name: "atmosphere",
    summary: "Manage Atmosphere visual packs, mute state, imports, and conflicts",
    description:
      "Inspect active Atmosphere packs, switch presets, toggle mute, import T3/Codex/Atmosphere packs, export share codes, and inspect slot conflicts.",
    usageErrorExitCode: 2,
    commands: {
      status: cliCommand({
        summary: "Show active Atmosphere pack, mute state, and conflicts",
        options: {
          json: { type: "boolean", description: "Emit JSON output" },
        },
        run: async () => {
          const cfg = deps.store.getConfig();
          const pack = resolveActivePack(cfg);
          const [conflicts, detectedTheme] = await Promise.all([
            deps.readConflicts(),
            deps.readDetectedTheme(),
          ]);
          return {
            exitCode: 0,
            stdout: JSON.stringify(
              {
                activePackId: pack.id,
                activePackName: pack.name,
                muted: cfg.muted,
                yieldedSlots: cfg.yieldedSlots,
                detectedTheme,
                conflicts,
                motionPolicy: pack.motionPolicy,
              },
              null,
              2,
            ),
            stderr: "",
          };
        },
      }),
      packs: cliCommand({
        summary: "List built-in and saved Atmosphere packs",
        options: {
          json: { type: "boolean", description: "Emit JSON output" },
        },
        run: () => {
          const cfg = deps.store.getConfig();
          const all = [...BUILTIN_PACKS, ...cfg.savedPacks].map((p) => ({
            id: p.id,
            name: p.name,
            author: p.author,
            builtin: BUILTIN_PACKS.some((b) => b.id === p.id),
            active: p.id === cfg.activePackId,
            hasTokens: p.tokens !== null,
          }));
          return {
            exitCode: 0,
            stdout: JSON.stringify({ packs: all }, null, 2),
            stderr: "",
          };
        },
      }),
      apply: cliCommand({
        summary: "Activate an Atmosphere pack by id",
        positionals: [
          { name: "packId", description: "Pack identifier", required: true },
        ],
        options: {
          json: { type: "boolean", description: "Emit JSON output" },
        },
        run: async ({ positionals }) => {
          const packId = positionals.packId;
          try {
            const { config, changed } = deps.store.applyPack(packId);
            if (changed) await deps.syncAndBroadcast();
            return {
              exitCode: 0,
              stdout: JSON.stringify(
                { ok: true, activePackId: config.activePackId, changed },
                null,
                2,
              ),
              stderr: "",
            };
          } catch (error) {
            throw new PluginCliError(error instanceof Error ? error.message : String(error), {
              code: "E_PACK_NOT_FOUND",
              hint: "Run `bb atmosphere packs` to list available pack IDs.",
              exitCode: 2,
            });
          }
        },
      }),
      mute: cliCommand({
        summary: "Toggle or set master mute state (on|off|toggle)",
        positionals: [
          { name: "mode", description: "on, off, or toggle", required: true },
        ],
        options: {
          json: { type: "boolean", description: "Emit JSON output" },
        },
        run: async ({ positionals }) => {
          const mode = positionals.mode.toLowerCase();
          if (mode !== "on" && mode !== "off" && mode !== "toggle") {
            throw new PluginCliError(`Invalid mute mode "${positionals.mode}"`, {
              code: "E_PACK_SCHEMA_INVALID",
              hint: "Pass one of: on, off, toggle.",
              exitCode: 2,
            });
          }
          const current = deps.store.getConfig();
          const target = mode === "toggle" ? !current.muted : mode === "on";
          const { config, changed } = deps.store.setMuted(target);
          if (changed) await deps.syncAndBroadcast();
          return {
            exitCode: 0,
            stdout: JSON.stringify(
              { ok: true, muted: config.muted, changed },
              null,
              2,
            ),
            stderr: "",
          };
        },
      }),
      import: cliCommand({
        summary: "Import T3 ThemeFile v1, BB theme.css, GLSL shader, codex-theme-v1, or bb-fx-pack-v1",
        positionals: [
          {
            name: "source",
            description: "Local file path (.json/.css/.glsl), https:// URL (GitHub blob supported), or share code",
            required: true,
          },
        ],
        options: {
          name: { type: "string", description: "Optional display name override" },
          apply: { type: "boolean", description: "Activate imported pack immediately" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        run: async ({ positionals, options }, ctx) => {
          const source = positionals.source.trim();
          let rawText: string;
          let fallbackName: string | undefined;

          const isExplicitUriScheme =
            /^(?:https?|file|ftp|data|javascript):/i.test(source) ||
            /^[a-z][a-z0-9+.-]*:\/\//i.test(source);

          if (
            source.startsWith(ATMOSPHERE_SHARE_PREFIX) ||
            source.startsWith(CODEX_THEME_PREFIX) ||
            source.startsWith("{")
          ) {
            rawText = source;
          } else if (isExplicitUriScheme && !/^[a-z]:[\\/]/i.test(source)) {
            const fetched = await fetchRemotePackText(source, {
              fetchImpl: deps.fetchImpl,
            });
            if (!fetched.ok) {
              throw new PluginCliError(fetched.message, {
                code: fetched.code,
                hint: fetched.hint,
                exitCode: exitCodeForError(fetched.code),
              });
            }
            rawText = fetched.text;
            fallbackName = fetched.filenameHint ?? undefined;
          } else if (
            source.includes("\n") ||
            (source.includes("{") && source.includes("}")) ||
            /^\s*@import\b/i.test(source)
          ) {
            rawText = source;
          } else {
            try {
              const resolvedPath = path.isAbsolute(source)
                ? source
                : path.resolve(ctx?.cwd ?? process.cwd(), source);
              const buf = await readFile(resolvedPath);
              if (buf.byteLength > MAX_PACK_BYTES) {
                throw new PluginCliError(`File exceeds ${MAX_PACK_BYTES} bytes`, {
                  code: "E_PACK_SIZE_EXCEEDED",
                  hint: "Pack files must stay under 256 KiB.",
                  exitCode: 3,
                });
              }
              rawText = buf.toString("utf8");
              fallbackName = derivePackNameHintFromPath(source.replace(/\\/g, "/")) ?? undefined;
            } catch (error) {
              if (error instanceof PluginCliError) throw error;
              throw new PluginCliError(
                `Failed reading file "${source}": ${error instanceof Error ? error.message : String(error)}`,
                {
                  code: "E_PACK_SCHEMA_INVALID",
                  hint: "Pass an existing JSON/CSS/GLSL file path, an https:// URL, or a share string.",
                  exitCode: 2,
                },
              );
            }
          }

          const imported = importUniversalPack(rawText, {
            nameOverride: options.name,
            fallbackName,
          });
          if (!imported.ok) {
            throw new PluginCliError(imported.message, {
              code: imported.code,
              hint: imported.hint,
              exitCode: exitCodeForError(imported.code),
            });
          }

          deps.store.upsertSavedPack(imported.pack, options.apply ?? false);
          await deps.syncAndBroadcast({ activateManagedTheme: options.apply ?? false });

          return {
            exitCode: 0,
            stdout: JSON.stringify(
              {
                ok: true,
                packId: imported.pack.id,
                format: imported.format,
                applied: Boolean(options.apply),
                diagnostics: imported.diagnostics,
              },
              null,
              2,
            ),
            stderr: "",
          };
        },
      }),
      export: cliCommand({
        summary: "Export a pack as portable JSON or atmosphere-pack-v1 share string",
        positionals: [
          { name: "packId", description: "Pack identifier", required: true },
        ],
        options: {
          format: {
            type: "enum",
            values: ["json", "share"] as const,
            default: "share",
            description: "Export format (json or share)",
          },
          json: { type: "boolean", description: "Wrap output in JSON envelope" },
        },
        run: ({ positionals, options }) => {
          const cfg = deps.store.getConfig();
          const pack = [...BUILTIN_PACKS, ...cfg.savedPacks].find(
            (p) => p.id === positionals.packId,
          );
          if (!pack) {
            throw new PluginCliError(`Unknown pack "${positionals.packId}"`, {
              code: "E_PACK_NOT_FOUND",
              hint: "Run `bb atmosphere packs` to list available pack IDs.",
              exitCode: 2,
            });
          }
          const fmt = options.format ?? "share";
          if (fmt === "json") {
            return {
              exitCode: 0,
              stdout: JSON.stringify(pack, null, 2),
              stderr: "",
            };
          }
          const shareCode = encodePackShareCode(pack);
          return {
            exitCode: 0,
            stdout: options.json
              ? JSON.stringify({ ok: true, packId: pack.id, shareCode }, null, 2)
              : shareCode,
            stderr: "",
          };
        },
      }),
      conflicts: cliCommand({
        summary: "List overlapping enabled BB visual plugins per FX slot",
        options: {
          json: { type: "boolean", description: "Emit JSON output" },
        },
        run: async () => {
          const conflicts = await deps.readConflicts();
          return {
            exitCode: 0,
            stdout: JSON.stringify({ conflicts }, null, 2),
            stderr: "",
          };
        },
      }),
    },
  });
}
