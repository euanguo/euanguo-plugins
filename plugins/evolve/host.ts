import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import {
  cleanSandboxCodegraph,
  getReadOnlyWorktreeActivity,
  getSandboxCodegraphStatus,
  indexSandboxCodegraph,
  installHostCodegraphRuntime,
  neighborsSandboxCodegraph,
  overviewSandboxCodegraph,
  probeHostCodegraph,
  searchSandboxCodegraph,
} from "./host/codegraph-sandbox.ts";
import { evolveHostContract, evolveHostSignals } from "./host/contract.ts";
import { resolveWorkspaceFacts } from "./host/workspace-facts.ts";

export default experimental_defineHostEntry({
  contract: evolveHostContract,
  experimental_signals: evolveHostSignals,
  handlers: {
    async resolveWorkspaceFacts(input) {
      const facts = await resolveWorkspaceFacts(input.paths);
      return { facts };
    },
    async probeRuntime(input, context) {
      const probe = probeHostCodegraph(
        context.experimental_paths.dataDir,
        input.pluginRootHint,
      );
      return {
        ok: true,
        dataDir: context.experimental_paths.dataDir,
        codegraphAvailable: probe.codegraphAvailable,
        codegraphError: probe.codegraphError,
      };
    },
    async setupCodegraphRuntime(input, context) {
      return installHostCodegraphRuntime(context.experimental_paths.dataDir, {
        pluginRootHint: input.pluginRootHint,
        upstreamVersion: input.upstreamVersion,
      });
    },
    async getWorktreeActivity(input) {
      return getReadOnlyWorktreeActivity(input.worktreePath);
    },
    async codegraphStatus(input, context) {
      return getSandboxCodegraphStatus({
        hostDataDir: context.experimental_paths.dataDir,
        projectKey: input.projectKey,
        worktreeKey: input.worktreeKey,
        pluginRootHint: input.pluginRootHint,
      });
    },
    async codegraphIndex(input, context) {
      return indexSandboxCodegraph({
        hostDataDir: context.experimental_paths.dataDir,
        projectKey: input.projectKey,
        worktreeKey: input.worktreeKey,
        worktreePath: input.worktreePath,
        mode: input.mode,
        pluginRootHint: input.pluginRootHint,
        onProgress(progress) {
          void context
            .experimental_emitSignal("codegraphProgress", {
              projectKey: input.projectKey,
              worktreeKey: input.worktreeKey,
              phase: progress.phase,
              current: progress.current,
              total: progress.total,
            })
            .catch(() => {});
        },
      });
    },
    async codegraphSearch(input, context) {
      const hits = await searchSandboxCodegraph({
        hostDataDir: context.experimental_paths.dataDir,
        projectKey: input.projectKey,
        worktreeKey: input.worktreeKey,
        query: input.query,
        limit: input.limit,
        paths: input.paths,
        pluginRootHint: input.pluginRootHint,
      });
      return { hits };
    },
    async codegraphNeighbors(input, context) {
      return neighborsSandboxCodegraph({
        hostDataDir: context.experimental_paths.dataDir,
        projectKey: input.projectKey,
        worktreeKey: input.worktreeKey,
        symbolId: input.symbolId,
        direction: input.direction,
        depth: input.depth,
        pluginRootHint: input.pluginRootHint,
      });
    },
    async codegraphOverview(input, context) {
      return overviewSandboxCodegraph({
        hostDataDir: context.experimental_paths.dataDir,
        projectKey: input.projectKey,
        worktreeKey: input.worktreeKey,
        hubLimit: input.hubLimit,
        fileLimit: input.fileLimit,
        edgeLimit: input.edgeLimit,
        pluginRootHint: input.pluginRootHint,
      });
    },
    async codegraphClean(input, context) {
      const removedCount = cleanSandboxCodegraph({
        hostDataDir: context.experimental_paths.dataDir,
        projectKey: input.projectKey,
        worktreeKey: input.worktreeKey,
      });
      return { removedCount };
    },
  },
});
