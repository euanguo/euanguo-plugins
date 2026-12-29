/**
 * Starting one or more threads inside a feature folder, member worktree, or
 * named environment.
 */

import { z } from "zod";
import { mapConcurrent } from "../domain/concurrent.ts";
import type { FeatureDispatchPolicy } from "../domain/feature-meta.ts";
import { featureRootParent } from "../domain/feature-root.ts";
import type { Feature, FeatureMember } from "../domain/features.ts";
import { describeActionError } from "../domain/rpc-error.ts";
import type { SpawnEnvironment, SpawnThreadInput } from "./actions.ts";
import { quoteName } from "./instructions.ts";
import type { AgentToolRegistry } from "./toolkit.ts";

export interface ThreadLocation {
  readonly path: string | null;
  readonly environmentId: string | null;
}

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
    /** A suggested task from harbor_feature_plan being dispatched. */
    readonly taskId?: string | null;
  }) => Promise<{ readonly threadId: string; readonly targetPath: string }>;
  readonly threadLocation: (threadId: string) => Promise<ThreadLocation>;
  readonly environment: (
    environmentId: string,
  ) => Promise<{ path: string | null; projectId: string; hostId: string } | null>;
  /** The Features project on a machine, which owns feature folders. */
  readonly homeProject: (containerPath: string) => Promise<string | null>;
  readonly resolveProject: (nameOrId: string) => Promise<{ id: string; name: string } | null>;
  readonly spawn: (input: SpawnThreadInput) => Promise<string | null>;
}

const singleSpawnFields = {
  prompt: z.string().min(1).describe("The first message of the new thread."),
  title: z.string().min(1).max(200).optional().describe("A short title for the sidebar."),
  feature_id: z
    .string()
    .min(1)
    .optional()
    .describe("Optional feature id, slug, or name from harbor_feature_list."),
  task_id: z
    .string()
    .min(1)
    .optional()
    .describe("Optional suggested task id from harbor_feature_plan to dispatch and mark dispatched."),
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
};

const batchSpawnItemSchema = z.object({
  ...singleSpawnFields,
  as_child: z.boolean().optional(),
});

interface SingleSpawnRequest {
  readonly prompt: string;
  readonly title?: string;
  readonly feature_id?: string;
  readonly task_id?: string;
  readonly folder?: string;
  readonly environment_id?: string;
  readonly project?: string;
  readonly provider_id?: string;
  readonly model?: string;
  readonly reasoning_level?: string;
  readonly include_brief?: boolean;
  readonly as_child: boolean;
}

export function registerSpawnTool(
  registry: AgentToolRegistry,
  port: ThreadSpawnPort,
): void {
  registry.register({
    name: "harbor_thread_spawn",
    description:
      "Start one thread (prompt, optional folder/feature_id/environment_id) or fan out up to 10 threads concurrently via spawns ([{prompt, folder, ...}]). Inside a feature, omit environment_id to start in the feature folder or pass folder for a repository worktree; inherits dispatch defaults and brief context unless overridden.",
    parameters: z.object({
      ...singleSpawnFields,
      prompt: singleSpawnFields.prompt.optional(),
      spawns: z
        .array(batchSpawnItemSchema)
        .min(1)
        .max(10)
        .optional()
        .describe("Batch fan-out: spawn up to 10 threads concurrently across folders/environments."),
    }),
    async execute(params, context) {
      if (params.spawns !== undefined && params.spawns.length > 0) {
        const needsCallerLoc = params.spawns.some(
          (item) => item.environment_id === undefined && item.feature_id === undefined,
        );
        const callerLocation = needsCallerLoc
          ? await port.threadLocation(context.threadId).catch(() => ({
              path: null,
              environmentId: null,
            }))
          : undefined;
        const results = await mapConcurrent(params.spawns, 4, (item) =>
          runSingleSpawn(
            port,
            {
              ...item,
              as_child: item.as_child ?? params.as_child,
            },
            context.threadId,
            callerLocation,
          ),
        );
        const okCount = results.filter((r) => r.ok).length;
        return [
          `Spawned ${okCount}/${results.length} thread${results.length === 1 ? "" : "s"}:`,
          ...results.map((r) => `- ${r.message}`),
        ].join("\n");
      }

      if (params.prompt === undefined) {
        return "prompt (or spawns) is required for harbor_thread_spawn.";
      }
      const outcome = await runSingleSpawn(
        port,
        {
          prompt: params.prompt,
          title: params.title,
          feature_id: params.feature_id,
          folder: params.folder,
          environment_id: params.environment_id,
          project: params.project,
          provider_id: params.provider_id,
          model: params.model,
          reasoning_level: params.reasoning_level,
          include_brief: params.include_brief,
          as_child: params.as_child,
        },
        context.threadId,
      );
      return outcome.message;
    },
  });
}

async function runSingleSpawn(
  port: ThreadSpawnPort,
  req: SingleSpawnRequest,
  callerThreadId: string,
  preloadedLocation?: ThreadLocation,
): Promise<{ readonly ok: boolean; readonly message: string }> {
  const getLocation = () =>
    preloadedLocation !== undefined
      ? Promise.resolve(preloadedLocation)
      : port.threadLocation(callerThreadId).catch(() => ({ path: null, environmentId: null }));

  const locateCurrent = async () => {
    const loc = await getLocation();
    return port.locateForThread
      ? port.locateForThread({
          threadId: callerThreadId,
          environmentId: loc.environmentId,
          path: loc.path,
        })
      : port.locate(loc.path);
  };

  if (req.environment_id === undefined && port.dispatchFeatureThread) {
    const targetFeatureId =
      req.feature_id ?? (await locateCurrent())?.feature.id ?? null;
    if (targetFeatureId === null) {
      return {
        ok: false,
        message:
          "This thread is not running inside or linked to a feature. Pass feature_id or environment_id to choose where the new thread starts.",
      };
    }
    let projectIdOverride: string | null = null;
    if (req.project !== undefined) {
      const resolved = await port.resolveProject(req.project);
      if (resolved === null) {
        return {
          ok: false,
          message: `No project matches ${quoteName(req.project)}. Pass an exact name or id.`,
        };
      }
      projectIdOverride = resolved.id;
    }
    try {
      const dispatched = await port.dispatchFeatureThread({
        featureId: targetFeatureId,
        directory: req.folder ?? null,
        prompt: req.prompt,
        title: req.title ?? null,
        parentThreadId: req.as_child !== false ? callerThreadId : null,
        providerId: req.provider_id ?? null,
        model: req.model ?? null,
        reasoningLevel: req.reasoning_level ?? null,
        ...(req.include_brief === undefined ? {} : { attachBrief: req.include_brief }),
        projectIdOverride,
        ...(req.task_id === undefined ? {} : { taskId: req.task_id }),
      });
      return {
        ok: true,
        message: [
          `Started ${dispatched.threadId}${req.title === undefined ? "" : ` (${quoteName(req.title)})`} in ${dispatched.targetPath}.`,
          req.as_child ? "It is a child of this thread." : "It is a top-level thread.",
        ].join(" "),
      };
    } catch (error) {
      return { ok: false, message: describeActionError(error) };
    }
  }

  const environment =
    req.environment_id === undefined
      ? await featureEnvironment(port, callerThreadId, req.feature_id, req.folder, getLocation)
      : await environmentOf(port, req.environment_id);
  if ("error" in environment) return { ok: false, message: environment.error };

  let projectId = environment.projectId;
  if (req.project !== undefined) {
    const resolved = await port.resolveProject(req.project);
    if (resolved === null) {
      return {
        ok: false,
        message: `No project matches ${quoteName(req.project)}. Pass an exact name or id.`,
      };
    }
    projectId = resolved.id;
  }
  if (projectId.length === 0) {
    return {
      ok: false,
      message: "Could not tell which project the new thread belongs to. Pass `project`.",
    };
  }

  const dispatchCtx =
    environment.featureId !== undefined
      ? (port.featureDispatchContext?.(environment.featureId) ?? null)
      : null;
  const effectiveProvider =
    req.provider_id ?? dispatchCtx?.policy.defaultProvider ?? undefined;
  const effectiveModel = req.model ?? dispatchCtx?.policy.defaultModel ?? undefined;
  const effectiveReasoning =
    req.reasoning_level ?? dispatchCtx?.policy.defaultReasoning ?? undefined;
  const shouldAttachBrief =
    req.include_brief ?? dispatchCtx?.policy.autoAttachBrief ?? false;
  const effectivePrompt =
    shouldAttachBrief && dispatchCtx && dispatchCtx.briefPrelude.length > 0
      ? `${dispatchCtx.briefPrelude}\n\n${req.prompt}`
      : req.prompt;

  let threadId: string | null;
  try {
    threadId = await port.spawn({
      projectId,
      prompt: effectivePrompt,
      ...(req.title === undefined ? {} : { title: req.title }),
      ...(req.as_child ? { parentThreadId: callerThreadId } : {}),
      environment: environment.environment,
      ...(effectiveProvider === undefined ? {} : { providerId: effectiveProvider }),
      ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
      ...(effectiveReasoning === undefined
        ? {}
        : { reasoningLevel: effectiveReasoning }),
    });
  } catch (error) {
    return { ok: false, message: describeActionError(error) };
  }
  if (threadId === null) {
    return { ok: false, message: "bb did not return a thread id; the thread was not started." };
  }
  return {
    ok: true,
    message: [
      `Started ${threadId}${req.title === undefined ? "" : ` (${quoteName(req.title)})`} in ${environment.where}.`,
      req.as_child ? "It is a child of this thread." : "It is a top-level thread.",
    ].join(" "),
  };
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

async function featureEnvironment(
  port: ThreadSpawnPort,
  threadId: string,
  explicitFeatureId: string | undefined,
  folder: string | undefined,
  getLocation: () => Promise<ThreadLocation>,
): Promise<Location> {
  const located =
    explicitFeatureId !== undefined
      ? (port.locateFeatureById?.(explicitFeatureId) ?? null)
      : await (async () => {
          const loc = await getLocation();
          return port.locateForThread
            ? port.locateForThread({
                threadId,
                environmentId: loc.environmentId,
                path: loc.path,
              })
            : port.locate(loc.path);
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
