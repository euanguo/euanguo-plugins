/**
 * The plugin's public surface, pinned.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  HARBOR_AGENT_TOOL_NAMES,
  toolsForAccessTier,
  type AgentAccessTier,
} from "../lib/domain/agent-access.ts";
import { wireAgentTools } from "../lib/agent/wire.ts";
import { harborRpcContract } from "../server/contract.ts";

const RPC_METHODS = [
  "agentAccess",
  "bulkDeleteThreads",
  "captain",
  "featureGit",
  "featureLifecycle",
  "featureMeta",
  "featurePresets",
  "featureRepos",
  "featureThreads",
  "getSidebarBootstrap",
  "getWorkspaceState",
  "listProjectArchivedThreads",
  "listThreadsForRecovery",
  "mutateGroup",
  "mutateProject",
  "mutateProjectBadge",
  "mutateSidebarPreset",
  "mutateThreadLifecycle",
  "nestMigration",
  "renameEnvironment",
  "reorderSidebar",
  "setAppearance",
  "setViewPreferences",
  "spawnThread",
  "worktreeAction",
];

const EXPECTED_AGENT_TOOLS = [
  "harbor_admin_delete",
  "harbor_feature_ask",
  "harbor_feature_brief",
  "harbor_feature_git_status",
  "harbor_feature_lifecycle",
  "harbor_feature_list",
  "harbor_feature_meta",
  "harbor_feature_note",
  "harbor_feature_plan",
  "harbor_feature_repos",
  "harbor_inbox",
  "harbor_sidebar_map",
  "harbor_sidebar_organize",
  "harbor_thread_spawn",
];

function sorted(values: Iterable<string>): string[] {
  return [...values].sort();
}

function stubBb() {
  return {
    agents: {
      registerTool() {},
      configure() {},
      contributeInstructions() {},
    },
  } as never;
}

function stubDeps() {
  const unused = async () => {
    throw new Error("not called at registration time");
  };
  return {
    index: () => null,
    refreshIndex: unused,
    actions: new Proxy(
      {},
      {
        get: () => unused,
      },
    ),
  } as never;
}

function stubFeatures() {
  return new Proxy(
    {},
    {
      get: () => () => null,
    },
  ) as never;
}

function stubSpawn() {
  return new Proxy(
    {},
    {
      get: () => () => null,
    },
  ) as never;
}

describe("the public capability surface", () => {
  it("keeps the consolidated RPC contract <= 40 procedures", () => {
    assert.deepEqual(sorted(Object.keys(harborRpcContract)), sorted(RPC_METHODS));
    assert.ok(RPC_METHODS.length <= 40);
    assert.equal("commitFeatureRepo" in harborRpcContract, false);
    assert.equal("suggestFeatureCommitMessage" in harborRpcContract, false);
  });

  it("registers the consolidated V3 agent toolset and exposes tools per tier", () => {
    let tier: AgentAccessTier = "read-only";
    const registry = wireAgentTools({
      bb: stubBb(),
      getTier: () => tier,
      deps: stubDeps(),
      features: stubFeatures(),
      spawn: stubSpawn(),
    });

    assert.deepEqual(
      sorted(registry.tools.map((tool) => tool.name)),
      sorted(EXPECTED_AGENT_TOOLS),
    );
    assert.deepEqual(sorted(HARBOR_AGENT_TOOL_NAMES), sorted(EXPECTED_AGENT_TOOLS));

    assert.deepEqual(registry.enabledToolNames(), [
      "harbor_sidebar_map",
      "harbor_feature_list",
      "harbor_feature_brief",
      "harbor_feature_git_status",
      "harbor_inbox",
    ]);

    tier = "off";
    assert.deepEqual(registry.enabledToolNames(), []);

    tier = "full";
    assert.deepEqual(
      sorted(registry.enabledToolNames()),
      sorted(toolsForAccessTier("full")),
    );
  });
});
