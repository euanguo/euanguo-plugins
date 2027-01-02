/**
 * Wires Harbor's consolidated agent tools, session visibility (`configure`), and
 * compact prompt injection (`contributeInstructions`) from one canonical
 * three-tier source (`toolsForAccessTier`).
 */

import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  toolsForAccessTier,
  type AgentAccessTier,
} from "../domain/agent-access.ts";
import type { AgentToolDeps } from "./actions.ts";
import { agentInstructions, workspaceInstructions } from "./instructions.ts";
import { createAgentToolRegistry, type AgentToolRegistry } from "./toolkit.ts";
import { registerDestructiveTools } from "./tools-destructive.ts";
import { registerFeatureCockpitTools } from "./tools-features-cockpit.ts";
import { featureInstructions, registerFeatureTools, type FeatureAgentPort } from "./tools-features.ts";
import { registerReadTools } from "./tools-read.ts";
import { registerSpawnTool, type ThreadSpawnPort } from "./tools-spawn.ts";
import { registerWriteTools } from "./tools-write.ts";

/** The skill this plugin ships, selected for a thread inside a feature folder. */
const FEATURE_SKILL = "feature-workspaces";

const MAX_THREAD_CONTEXT_ENTRIES = 500;

function directoryOfPath(
  members: readonly { readonly directory: string; readonly path: string }[],
  path: string | null,
): string | null {
  if (path === null) return null;
  const member = members.find(
    (candidate) => path === candidate.path || path.startsWith(`${candidate.path}/`),
  );
  return member?.directory ?? null;
}

interface ThreadSessionContext {
  readonly environmentId: string | null;
  readonly insideFeature: boolean;
}

export interface CaptainAgentPort {
  registerTools(bb: BbPluginApi): void;
  isEnabled(): boolean;
  isActiveCaptain(threadId: string): boolean;
  toolNamesFor(threadId: string, tier: AgentAccessTier): readonly string[];
  instructionsFor(threadId: string, tier: AgentAccessTier): string | null;
}

const MAX_CONFIGURE_INSTRUCTIONS_CHARS = 32_768;

export function wireAgentTools(input: {
  readonly bb: BbPluginApi;
  readonly getTier: () => AgentAccessTier;
  readonly deps: AgentToolDeps;
  readonly features: FeatureAgentPort;
  readonly spawn: ThreadSpawnPort;
  readonly captain?: CaptainAgentPort;
}): AgentToolRegistry {
  const { bb, getTier, deps, features, spawn, captain } = input;
  const registry = createAgentToolRegistry({ bb, getTier });
  registerReadTools(registry, deps);
  registerWriteTools(registry, deps);
  registerDestructiveTools(registry, deps);
  registerSpawnTool(registry, spawn);
  registerFeatureTools(registry, features);
  registerFeatureCockpitTools(registry, features);
  captain?.registerTools(bb);

  // Remember each thread's `environmentId` and `insideFeature` resolved in
  // `configure` so synchronous `contributeInstructions` calls agree 100%.
  const threadContexts = new Map<string, ThreadSessionContext>();

  const rememberThreadContext = (
    threadId: string,
    value: ThreadSessionContext,
  ): void => {
    if (threadContexts.has(threadId)) {
      threadContexts.delete(threadId);
    } else if (threadContexts.size >= MAX_THREAD_CONTEXT_ENTRIES) {
      const oldest = threadContexts.keys().next().value;
      if (oldest !== undefined) threadContexts.delete(oldest);
    }
    threadContexts.set(threadId, value);
  };

  bb.agents.configure((context) => {
    const tier = getTier();
    if (tier === "off") {
      return {
        tools: [],
        skills: [],
      };
    }

    const env = context.environment;
    const located = features.locateForThread
      ? features.locateForThread({
          threadId: context.thread.id,
          environmentId: env?.id ?? null,
          path: env?.path ?? null,
        })
      : features.locate(env?.path ?? null);
    const insideFeature = located !== null;
    rememberThreadContext(context.thread.id, {
      environmentId: env?.id ?? null,
      insideFeature,
    });

    const isCaptain =
      captain !== undefined &&
      captain.isEnabled() &&
      captain.isActiveCaptain(context.thread.id);
    const captainTools = isCaptain
      ? captain.toolNamesFor(context.thread.id, tier)
      : [];
    const visibleTools = [
      ...toolsForAccessTier(tier, { insideFeature }),
      ...captainTools,
    ];
    const workspace =
      insideFeature || env === null
        ? null
        : workspaceInstructions({
            projectName: context.project.name,
            environment: env,
          });

    const statePort = features.state;
    const state =
      located !== null && statePort !== undefined
        ? {
            meta: features.meta(located.feature.id),
            notes: statePort.notes(located.feature.id, 3),
            questions: statePort.questions(located.feature.id),
            tasks: statePort.tasks(located.feature.id),
            intent: statePort.intentOf(context.thread.id),
            stateVersion: statePort.stateVersion(located.feature.id),
            directory: directoryOfPath(located.members, env?.path ?? null),
          }
        : undefined;

    const baseInstructions =
      located !== null
        ? featureInstructions(located, {
            tier,
            ...(state === undefined ? {} : { state }),
          })
        : workspace;
    const captainInstructions = isCaptain
      ? captain.instructionsFor(context.thread.id, tier)
      : null;
    const combinedInstructions =
      baseInstructions && captainInstructions
        ? `${baseInstructions}\n\n${captainInstructions}`
        : (baseInstructions ?? captainInstructions ?? null);
    const instructions =
      combinedInstructions === null
        ? null
        : combinedInstructions.length <= MAX_CONFIGURE_INSTRUCTIONS_CHARS
          ? combinedInstructions
          : `${combinedInstructions.slice(0, MAX_CONFIGURE_INSTRUCTIONS_CHARS - 1)}…`;

    return {
      tools: visibleTools,
      skills: insideFeature ? [FEATURE_SKILL] : [],
      ...(instructions === null ? {} : { instructions }),
    };
  });

  bb.agents.contributeInstructions((context) => {
    const tier = getTier();
    if (tier === "off") return null;

    const remembered = threadContexts.get(context.threadId);
    const insideFeature = remembered?.insideFeature ?? false;
    const environmentId = remembered?.environmentId ?? null;
    const toolNames = toolsForAccessTier(tier, { insideFeature });

    return agentInstructions({
      index: deps.index(),
      tier,
      toolNames,
      projectId: context.projectId,
      environmentId,
      insideFeature,
    });
  });

  return registry;
}
