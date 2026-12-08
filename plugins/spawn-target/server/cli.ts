import {
  cliCommand,
  defineCli,
  PluginCliError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { searchSpawnTargets } from "../lib/catalog-search.ts";
import {
  formatSpawnPillLabel,
  normalizeSpawnTargetSpec,
} from "../lib/target-spec.ts";
import type { CatalogService } from "./catalog.ts";
import type { SpawnTargetStore } from "./store.ts";

export function registerSpawnTargetCli(input: {
  bb: BbPluginApi;
  catalog: CatalogService;
  store: SpawnTargetStore;
}): void {
  const { bb, catalog, store } = input;

  bb.cli.register(
    defineCli({
      name: "spawn-target",
      summary: "Inspect presets, recent targets, and live provider/model combinations",
      commands: {
        list: cliCommand({
          summary: "List pinned presets and recent spawn targets",
          options: {
            json: { type: "boolean", description: "Emit JSON output" },
          },
          async run(cliInput) {
            const [presets, recents] = await Promise.all([
              store.getPresets(),
              store.getRecents(),
            ]);
            if (cliInput.options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify({ presets, recents }, null, 2),
              };
            }
            const lines: string[] = [];
            lines.push(`Pinned presets (${presets.length}):`);
            if (presets.length === 0) {
              lines.push("  (none)");
            } else {
              for (const preset of presets) {
                const alias = preset.alias ? ` [${preset.alias}]` : "";
                lines.push(
                  `  - ${preset.id}${alias}: ${formatSpawnPillLabel(preset.spec)} (${preset.spec.model})`,
                );
              }
            }
            lines.push("");
            lines.push(`Recent targets (${recents.length}):`);
            if (recents.length === 0) {
              lines.push("  (none)");
            } else {
              for (const recent of recents) {
                lines.push(
                  `  - ${formatSpawnPillLabel(recent.spec)} (x${recent.count})`,
                );
              }
            }
            return { exitCode: 0, stdout: lines.join("\n") };
          },
        }),

        search: cliCommand({
          summary: "Fuzzy-search live providers, models, reasoning levels, and presets",
          positionals: [
            {
              name: "query",
              description: "Space-separated search terms (e.g. 'codex sol xh')",
              required: false,
            },
          ],
          options: {
            provider: {
              type: "string",
              description: "Filter to a specific providerId",
            },
            limit: {
              type: "integer",
              min: 1,
              max: 50,
              default: 12,
              description: "Maximum results to display",
            },
            json: { type: "boolean", description: "Emit JSON output" },
          },
          async run(cliInput, ctx) {
            const query = cliInput.positionals.query ?? "";
            const limit = cliInput.options.limit;
            const [catalogData, presets, recents] = await Promise.all([
              catalog.getCatalog({
                threadId: ctx.threadId ?? null,
                projectId: ctx.projectId ?? null,
                signal: ctx.signal,
              }),
              store.getPresets(),
              store.getRecents(),
            ]);
            const providers = cliInput.options.provider
              ? catalogData.providers.filter(
                  (p) => p.id === cliInput.options.provider,
                )
              : catalogData.providers;

            const matches = searchSpawnTargets({
              providers,
              presets,
              recents,
              query,
              limit,
            });

            if (cliInput.options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(
                  { scopeKey: catalogData.scopeKey, matches },
                  null,
                  2,
                ),
              };
            }
            if (matches.length === 0) {
              return {
                exitCode: 0,
                stdout: `No spawn targets matched "${query}".`,
              };
            }
            const lines = matches.map(
              (m) => `  - ${m.title}\n    ${m.subtitle}`,
            );
            return { exitCode: 0, stdout: lines.join("\n") };
          },
        }),

        pin: cliCommand({
          summary: "Save a pinned spawn target preset with optional short alias",
          options: {
            provider: {
              type: "string",
              required: true,
              description: "Provider ID (e.g. codex, claude-code, antigravity-pro)",
            },
            model: {
              type: "string",
              required: true,
              description: "Exact model ID",
            },
            reasoning: {
              type: "string",
              description: "Reasoning level (e.g. low, medium, high, xhigh)",
            },
            tier: {
              type: "string",
              description: "Optional service tier (e.g. fast, ultrafast)",
            },
            alias: {
              type: "string",
              description: "Short search alias (e.g. sol, agy)",
            },
            label: {
              type: "string",
              description: "Optional note or human-friendly label",
            },
            json: { type: "boolean", description: "Emit JSON output" },
          },
          async run(cliInput) {
            try {
              const result = await store.upsertPreset({
                alias: cliInput.options.alias,
                label: cliInput.options.label,
                spec: normalizeSpawnTargetSpec({
                  providerId: cliInput.options.provider,
                  model: cliInput.options.model,
                  reasoningLevel: cliInput.options.reasoning ?? null,
                  serviceTier: cliInput.options.tier ?? null,
                }),
              });
              if (cliInput.options.json) {
                return {
                  exitCode: 0,
                  stdout: JSON.stringify(result.preset, null, 2),
                };
              }
              return {
                exitCode: 0,
                stdout: `Pinned ${result.preset.id}: ${formatSpawnPillLabel(result.preset.spec)}`,
              };
            } catch (err) {
              throw new PluginCliError(
                err instanceof Error ? err.message : String(err),
                { code: "preset_pin_failed" },
              );
            }
          },
        }),

        unpin: cliCommand({
          summary: "Remove a pinned preset by ID or alias",
          positionals: [
            {
              name: "target",
              description: "Preset ID (stp_...) or alias",
              required: true,
            },
          ],
          options: {
            json: { type: "boolean", description: "Emit JSON output" },
          },
          async run(cliInput) {
            const result = await store.removePreset(cliInput.positionals.target);
            if (!result.removed) {
              throw new PluginCliError(
                `No pinned preset found for "${cliInput.positionals.target}".`,
                {
                  code: "preset_not_found",
                  hint: "Run `bb spawn-target list` to see pinned presets.",
                },
              );
            }
            if (cliInput.options.json) {
              return { exitCode: 0, stdout: JSON.stringify({ removed: true }) };
            }
            return {
              exitCode: 0,
              stdout: `Removed preset "${cliInput.positionals.target}".`,
            };
          },
        }),
      },
    }),
  );
}
