/**
 * Starting a conversation when the user asks to spin up work in a feature
 * folder, member worktree, or named environment.
 */

import { z } from "zod";
import type { FeatureDispatchPolicy } from "../domain/feature-meta.ts";
import { featureRootParent } from "../domain/feature-root.ts";
import type { Feature, FeatureMember } from "../domain/features.ts";
import { describeActionError } from "../domain/rpc-error.ts";
import type { SpawnEnvironment, SpawnThreadInput } from "./actions.ts";
import { quoteName } from "./instructions.ts";
import type { AgentToolRegistry } from "./toolkit.ts";

export interface ThreadSpawnPort {
  readonly locate: (path: string | null) => {
    readonly feature: Feature;
    readonly members: readonly FeatureMember[];
    readonly inRoot: boolean;
  } | null;
  readonly locateForThread?: (context: {
    readonly threadId?: string | null;
    readonly environmentId?: string | null;
    readonly path?: string | null;
  }) => {
    readonly feature: Feature;
    readonly members: readonly FeatureMember[];
    readonly inRoot: boolean;
  } | null;
  readonly locateFeatureById?: (featureId: string) => {
    readonly feature: Feature;
    readonly members: readonly FeatureMember[];
  } | null;
  readonly featureDispatchContext?: (featureId: string) => {
    readonly policy: FeatureDispatchPolicy;
    readonly briefPrelude: string;
  } | null;
  readonly dispatchFeatureThread?: (args: {
    readonly featureId: string;
    readonly directory?: string | null;
    readonly prompt: string;
    readonly title?: string | null;
    readonly parentThreadId?: string | null;
    readonly providerId?: string | null;
    readonly model?: string | null;
    readonly reasoningLevel?: string | null;
    readonly attachBrief?: boolean;
    readonly projectIdOverride?: string | null;
  }) => Promise<{ readonly threadId: string; readonly targetPath: string }>;
  readonly threadPath: (threadId: string) => Promise<string | null>;
  readonly threadEnvironmentId?: (threadId: string) => Promise<string | null>;
  readonly environment: (
    environmentId: string,
  ) => Promise<{ path: string | null; projectId: string; hostId: string } | null>;
  /** The Features project on a machine, which owns feature folders. */
  readonly homeProject: (containerPath: string) => Promise<string | null>;
  readonly resolveProject: (nameOrId: string) => Promise<{ id: string; name: string } | null>;
  readonly spawn: (input: SpawnThreadInput) => Promise<string | null>;
}

export function registerSpawnTool(
  registry: AgentToolRegistry,
  port: ThreadSpawnPort,
): void {
  registry.register({
    name: "harbor_thread_spawn",
    description:
      "Start a new thread with a first prompt. Inside a feature (or with feature_id), omit environment_id to start in the feature folder, or pass folder to start in a writable repository worktree; inherits the feature's default provider/model/reasoning and brief context unless overridden. Elsewhere pass environment_id.",
    parameters: z.object({
      prompt: z.string().min(1).describe("The first message of the new thread."),
      title: z.string().min(1).max(200).optional().describe("A short title for the sidebar."),
      feature_id: z
        .string()
        .min(1)
        .optional()
        .describe("Optional feature id from harbor_feature_list to spawn into from any thread."),
      folder: z
        .string()
        .min(1)
        .optional()
        .describe("A writable repository folder inside the target feature, e.g. acme-web."),
      environment_id: z
        .string()
        .min(1)
        .optional()
        .describe("An existing environment id to start in, instead of a feature folder."),
      project: z
        .string()
        .min(1)
        .optional()
        .describe("A bb project name or id for the thread; defaults to the folder's owner."),
      provider_id: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .optional()
        .describe("Optional provider id override; defaults to the feature's dispatch policy."),
      model: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe("Optional model id override; defaults to the feature's dispatch policy."),
      reasoning_level: z
        .string()
        .trim()
        .min(1)
        .max(60)
        .optional()
        .describe("Optional reasoning level override; defaults to the feature's dispatch policy."),
      include_brief: z
        .boolean()
        .optional()
        .describe(
          "When spawning inside a feature, prepend its goal and confirmed decisions (defaults to the feature's autoAttachBrief setting).",
        ),
      as_child: z
        .boolean()
        .default(true)
        .describe("True parents the new thread to this one; false starts a peer thread."),
    }),
    async execute(
      {
        prompt,
        title,
        feature_id,
        folder,
        environment_id,
        project,
        provider_id,
        model,
        reasoning_level,
        include_brief,
        as_child,
      },
      context,
    ) {
      if (environment_id === undefined && port.dispatchFeatureThread) {
        const targetFeatureId =
          feature_id ??
          (await resolveFeatureIdForSpawn(port, context.threadId));
        if (targetFeatureId === null) {
          return "This thread is not running inside or linked to a feature. Pass feature_id or environment_id to choose where the new thread starts.";
        }
        let projectIdOverride: string | null = null;
        if (project !== undefined) {
          const resolved = await port.resolveProject(project);
          if (resolved === null) {
            return `No project matches ${quoteName(project)}. Pass an exact name or id.`;
          }
          projectIdOverride = resolved.id;
        }
        try {
          const dispatched = await port.dispatchFeatureThread({
            featureId: targetFeatureId,
            directory: folder ?? null,
            prompt,
            title: title ?? null,
            parentThreadId: as_child !== false ? context.threadId : null,
            providerId: provider_id ?? null,
            model: model ?? null,
            reasoningLevel: reasoning_level ?? null,
            ...(include_brief === undefined ? {} : { attachBrief: include_brief }),
            projectIdOverride,
          });
          return [
            `Started ${dispatched.threadId}${title === undefined ? "" : ` (${quoteName(title)})`} in ${dispatched.targetPath}.`,
            as_child ? "It is a child of this thread." : "It is a top-level thread.",
          ].join(" ");
        } catch (error) {
          return describeActionError(error);
        }
      }

      const environment =
        environment_id === undefined
          ? await featureEnvironment(port, context.threadId, feature_id, folder)
          : await environmentOf(port, environment_id);
      if ("error" in environment) return environment.error;

      let projectId = environment.projectId;
      if (project !== undefined) {
        const resolved = await port.resolveProject(project);
        if (resolved === null) {
          return `No project matches ${quoteName(project)}. Pass an exact name or id.`;
        }
        projectId = resolved.id;
      }
      if (projectId.length === 0) {
        return "Could not tell which project the new thread belongs to. Pass `project`.";
      }

      const dispatchCtx =
        environment.featureId !== undefined
          ? (port.featureDispatchContext?.(environment.featureId) ?? null)
          : null;
      const effectiveProvider =
        provider_id ?? dispatchCtx?.policy.defaultProvider ?? undefined;
      const effectiveModel = model ?? dispatchCtx?.policy.defaultModel ?? undefined;
      const effectiveReasoning =
        reasoning_level ?? dispatchCtx?.policy.defaultReasoning ?? undefined;
      const shouldAttachBrief =
        include_brief ?? dispatchCtx?.policy.autoAttachBrief ?? false;
      const effectivePrompt =
        shouldAttachBrief && dispatchCtx && dispatchCtx.briefPrelude.length > 0
          ? `${dispatchCtx.briefPrelude}\n\n${prompt}`
          : prompt;

      const threadId = await port.spawn({
        projectId,
        prompt: effectivePrompt,
        ...(title === undefined ? {} : { title }),
        ...(as_child ? { parentThreadId: context.threadId } : {}),
        environment: environment.environment,
        ...(effectiveProvider === undefined ? {} : { providerId: effectiveProvider }),
        ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
        ...(effectiveReasoning === undefined
          ? {}
          : { reasoningLevel: effectiveReasoning }),
      });
      if (threadId === null) {
        return "bb did not return a thread id; the thread was not started.";
      }
      return [
        `Started ${threadId}${title === undefined ? "" : ` (${quoteName(title)})`} in ${environment.where}.`,
        as_child ? "It is a child of this thread." : "It is a top-level thread.",
      ].join(" ");
    },
  });
}

type Location =
  | {
      readonly environment: SpawnEnvironment;
      readonly projectId: string;
      readonly where: string;
      readonly featureId?: string;
    }
  | { readonly error: string };

async function environmentOf(
  port: ThreadSpawnPort,
  environmentId: string,
): Promise<Location> {
  const environment = await port.environment(environmentId);
  if (environment === null) return { error: `No environment ${environmentId}.` };
  return {
    environment: { type: "reuse", environmentId },
    projectId: environment.projectId,
    where: environment.path ?? environmentId,
  };
}

async function resolveFeatureIdForSpawn(
  port: ThreadSpawnPort,
  threadId: string,
): Promise<string | null> {
  const [path, environmentId] = await Promise.all([
    port.threadPath(threadId).catch(() => null),
    port.threadEnvironmentId?.(threadId).catch(() => null) ?? Promise.resolve(null),
  ]);
  const located = port.locateForThread
    ? port.locateForThread({ threadId, environmentId, path })
    : port.locate(path);
  return located?.feature.id ?? null;
}

async function featureEnvironment(
  port: ThreadSpawnPort,
  threadId: string,
  explicitFeatureId: string | undefined,
  folder: string | undefined,
): Promise<Location> {
  const located =
    explicitFeatureId !== undefined
      ? (port.locateFeatureById?.(explicitFeatureId) ?? null)
      : await (async () => {
          const [path, environmentId] = await Promise.all([
            port.threadPath(threadId).catch(() => null),
            port.threadEnvironmentId?.(threadId).catch(() => null) ?? Promise.resolve(null),
          ]);
          return port.locateForThread
            ? port.locateForThread({ threadId, environmentId, path })
            : port.locate(path);
        })();
  if (located === null || located.feature.hostId === null) {
    return {
      error:
        explicitFeatureId !== undefined
          ? `Feature ${explicitFeatureId} was not found or has no host folder.`
          : "This thread is not running inside a feature folder. Pass feature_id or environment_id to choose where the new thread starts.",
    };
  }
  const { feature, members } = located;
  const hostId = feature.hostId;
  if (hostId === null) return { error: "The feature has no machine yet." };
  const containerPath =
    feature.rootPath === null ? null : featureRootParent(feature.rootPath);
  let path = feature.rootPath ?? "";
  if (folder !== undefined) {
    const member = members.find((candidate) => candidate.directory === folder);
    if (member === undefined) {
      return {
        error:
          members.length === 0
            ? `${quoteName(feature.name)} has no repositories yet. Add one with harbor_feature_repos, or omit folder to start in the feature folder.`
            : `No folder ${quoteName(folder)} in ${quoteName(feature.name)}. Repositories: ${members.map((item) => item.directory).join(", ")}.`,
      };
    }
    if (member.role === "ref") {
      return {
        error: `${quoteName(folder)} is a read-only reference repository in ${quoteName(feature.name)}. Start threads in the feature folder or a writable worktree instead.`,
      };
    }
    path = member.path;
  }
  if (path.length === 0 || containerPath === null) {
    return { error: `${quoteName(feature.name)} has no folder yet.` };
  }
  const projectId = await port.homeProject(containerPath);
  if (projectId === null) {
    return {
      error:
        "The Features project for this machine is not available yet. Try again in a moment.",
    };
  }
  return {
    environment: {
      type: "host",
      hostId,
      workspace: { type: "unmanaged", path },
    },
    projectId,
    where: path,
    featureId: feature.id,
  };
}
