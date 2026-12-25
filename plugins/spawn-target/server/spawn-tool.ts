import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  formatSpawnPillLabel,
  normalizeSpawnTargetSpec,
  SPAWN_TARGET_TOOL_NAME,
  type SpawnTargetSettingsSnapshot,
} from "../lib/target-spec.ts";
import type { CatalogService } from "./catalog.ts";
import type { SpawnTargetStore } from "./store.ts";

const spawnToolParameters = z.object({
  prompt: z.string().trim().min(1, "Task prompt must be non-empty."),
  providerId: z
    .string()
    .trim()
    .min(1, "Target providerId is required (e.g. codex, claude-code, antigravity-pro)."),
  model: z
    .string()
    .trim()
    .optional()
    .describe("Exact model ID from the target provider catalog."),
  reasoningLevel: z
    .string()
    .trim()
    .optional()
    .describe("Optional reasoning level supported by the model."),
  serviceTier: z
    .string()
    .trim()
    .optional()
    .describe("Optional service tier supported by the provider/model (e.g. fast, ultrafast)."),
  title: z.string().trim().max(120).optional(),
  environmentMode: z
    .enum(["reuse-current", "new-worktree", "personal"])
    .optional()
    .default("reuse-current"),
  baseBranch: z
    .string()
    .trim()
    .optional()
    .describe("Optional base branch when environmentMode is new-worktree."),
  visibility: z.enum(["visible", "hidden"]).optional(),
  permissionMode: z
    .enum(["accept-edits", "auto", "full"])
    .optional(),
});

export function registerSpawnTargetAgentSurface(input: {
  bb: BbPluginApi;
  catalog: CatalogService;
  store: SpawnTargetStore;
  getSettings: () => SpawnTargetSettingsSnapshot;
}): void {
  const { bb, catalog, store, getSettings } = input;

  bb.agents.registerTool({
    name: SPAWN_TARGET_TOOL_NAME,
    experimental_alwaysListed: true,
    description:
      "Spawn a BB child thread under the current thread with explicit providerId, model, reasoningLevel, and serviceTier coordinates.",
    instructions:
      "When a message includes a [BB Spawn Target — Child Thread Execution Contract] block, spawn the child thread using `spawn_configured_thread` (or `bb thread spawn --parent-self`) with those exact coordinates. Never substitute a same-provider native subagent.",
    presentation: {
      label: {
        pending: "Spawning configured child thread",
        completed: "Spawned configured child thread",
      },
      icon: { glyph: "GitBranch" },
    },
    parameters: spawnToolParameters,
    async execute(args, ctx) {
      const settings = getSettings();
      const parentThread = await bb.sdk.threads.get({
        threadId: ctx.threadId,
        signal: ctx.signal,
      });

      // Best-effort validation against live provider catalog without blocking custom models.
      let warningNote: string | null = null;
      let resolvedProviderName: string | undefined;
      let resolvedModelDisplayName: string | undefined;
      try {
        const catalogData = await catalog.getCatalog({
          threadId: ctx.threadId,
          projectId: ctx.projectId,
          environmentId: parentThread.environmentId,
          signal: ctx.signal,
        });
        const provider = catalogData.providers.find(
          (p) => p.id === args.providerId,
        );
        if (!provider) {
          if (catalogData.stale || catalogData.providers.length === 0) {
            warningNote = `Note: provider catalog was temporarily unavailable or stale; passing provider "${args.providerId}" verbatim to BB.`;
          } else {
            const validIds = catalogData.providers
              .map((p) => p.id)
              .join(", ");
            return {
              content: [
                {
                  type: "text",
                  text: `Unknown providerId "${args.providerId}". Available providers: ${validIds || "(none)"}.`,
                },
              ],
              isError: true,
            };
          }
        } else {
          resolvedProviderName = provider.displayName;
          if (args.model && provider.models.length > 0) {
            const modelEntry = provider.models.find(
              (m) => m.model === args.model || m.id === args.model,
            );
            if (!modelEntry) {
              warningNote = `Note: model "${args.model}" was not listed in cached catalog for "${args.providerId}"; passing verbatim to BB.`;
            } else {
              resolvedModelDisplayName = modelEntry.displayName;
            }
          }
        }
      } catch {
        // Non-fatal: bb.sdk.threads.spawn performs authoritative validation.
      }

      const environment: Parameters<
        BbPluginApi["sdk"]["threads"]["spawn"]
      >[0]["environment"] =
        args.environmentMode === "personal"
          ? { type: "host", workspace: { type: "personal" } }
          : args.environmentMode === "new-worktree"
            ? {
                type: "host",
                workspace: {
                  type: "managed-worktree",
                  baseBranch: args.baseBranch
                    ? { kind: "named", name: args.baseBranch }
                    : { kind: "default" },
                },
              }
            : parentThread.environmentId
              ? { type: "reuse", environmentId: parentThread.environmentId }
              : { type: "project-default" };

      const effectivePermission =
        args.permissionMode ??
        (settings.defaultToolPermissionMode !== "inherit"
          ? settings.defaultToolPermissionMode
          : undefined);

      const executionInputSources: NonNullable<
        Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0]["executionInputSources"]
      > = {
        providerId: "explicit",
        ...(args.model ? { model: "explicit" } : {}),
        ...(args.reasoningLevel ? { reasoningLevel: "explicit" } : {}),
        ...(args.serviceTier ? { serviceTier: "explicit" } : {}),
        ...(effectivePermission ? { permissionMode: "explicit" } : {}),
      };

      const spawned = await bb.sdk.threads.spawn({
        projectId: parentThread.projectId || ctx.projectId,
        parentThreadId: ctx.threadId,
        parentNotifications: "auto",
        environment,
        providerId: args.providerId,
        ...(args.model ? { model: args.model } : {}),
        ...(args.reasoningLevel
          ? { reasoningLevel: args.reasoningLevel }
          : {}),
        ...(args.serviceTier ? { serviceTier: args.serviceTier } : {}),
        ...(effectivePermission
          ? { permissionMode: effectivePermission }
          : {}),
        ...(args.title ? { title: args.title } : {}),
        ...(args.visibility ? { visibility: args.visibility } : {}),
        executionInputSources,
        prompt: args.prompt,
      });

      if (args.model) {
        const spec = normalizeSpawnTargetSpec({
          providerId: args.providerId,
          providerName: resolvedProviderName,
          model: args.model,
          modelDisplayName: resolvedModelDisplayName,
          reasoningLevel: args.reasoningLevel ?? null,
          serviceTier: args.serviceTier ?? null,
        });
        await store.recordRecent(spec).catch(() => undefined);
      }

      const summaryTarget = formatSpawnPillLabel({
        providerId: args.providerId,
        model: args.model ?? "(provider default)",
        reasoningLevel: args.reasoningLevel ?? null,
        serviceTier: args.serviceTier ?? null,
      });

      const lines = [
        `Spawned child thread @thread:${spawned.id} (${summaryTarget}).`,
        `BB will notify this parent thread automatically when @thread:${spawned.id} settles or needs input.`,
        ...(warningNote ? [warningNote] : []),
      ];

      return lines.join("\n");
    },
  });

  bb.agents.configure(() => {
    const settings = getSettings();
    return {
      tools: settings.enableSpawnTool ? [SPAWN_TARGET_TOOL_NAME] : [],
      skills: ["spawn-target"],
    };
  });
}
