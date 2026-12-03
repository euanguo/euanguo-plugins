import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { isProjectEnabled } from "../lib/domain/project-activation.ts";
import type { EvolveServiceContext } from "./evolve-service.ts";

function textResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

async function resolveProjectAndWorktreeForTool(
  service: EvolveServiceContext,
  threadId: string,
  projectId: string,
): Promise<{
  projectKey: string;
  worktreeKey: string | null;
  evolveRoot: string;
}> {
  const binding = service.store.getThreadBinding(threadId);
  if (binding) {
    const proj = service.store.getProject(binding.projectKey);
    if (proj) {
      if (!isProjectEnabled(binding.projectKey, service.getSettings())) {
        throw new Error(
          `Evolve is disabled for project ${proj.display_name} (${binding.projectKey}). Enable it in BB Evolve settings.`,
        );
      }
      return {
        projectKey: binding.projectKey,
        worktreeKey: binding.worktreeKey,
        evolveRoot: proj.evolve_root,
      };
    }
  }
  const snap = await service.getThreadContextSnapshot({ threadId, projectId });
  if (!snap.projectKey || !snap.evolveRoot) {
    throw new Error(
      `Unable to resolve external Evolve project for thread ${threadId}`,
    );
  }
  if (!snap.projectEnabled) {
    throw new Error(
      `Evolve is disabled for project ${snap.projectName ?? snap.projectKey} (${snap.projectKey}). Enable it in BB Evolve settings.`,
    );
  }
  return {
    projectKey: snap.projectKey,
    worktreeKey: snap.worktreeKey,
    evolveRoot: snap.evolveRoot,
  };
}

export function registerEvolveToolsAndCli(
  bb: BbPluginApi,
  service: EvolveServiceContext,
): void {
  bb.agents.registerTool({
    name: "evolve_recall",
    description:
      "Search Evolve's zero-intrusion external project knowledge: MemoryStore, Markdown Wiki, Rule Overlays, and optionally sandboxed CodeGraph symbols.",
    parameters: z.object({
      query: z.string().describe("Search query text or concept"),
      scope: z.enum(["all", "memory", "wiki", "code"]).default("all"),
      limit: z.number().int().min(1).max(30).default(10),
    }),
    async execute(params, ctx) {
      try {
        const resolved = await resolveProjectAndWorktreeForTool(
          service,
          ctx.threadId,
          ctx.projectId,
        );
        const upstream = await service.getUpstream();
        const detail = await service.getProjectDetail(resolved.projectKey);

        const memHits =
          params.scope === "all" || params.scope === "memory"
            ? (
                await service.searchMemory({
                  projectKey: resolved.projectKey,
                  query: params.query,
                  limit: params.limit,
                })
              ).results
            : [];

        let wikiHits: Array<{ id: string; title: string; snippet: string; score: number }> = [];
        if ((params.scope === "all" || params.scope === "wiki") && upstream) {
          const wiki = new upstream.wiki.Wiki(resolved.evolveRoot);
          if (wiki.hasWiki()) {
            const res = wiki.search(params.query, { limit: params.limit });
            wikiHits = res.results.map((r) => ({
              id: r.id,
              title: r.title,
              snippet: r.snippet,
              score: r.score,
            }));
          }
        }

        const codeHits =
          (params.scope === "all" || params.scope === "code") &&
          resolved.worktreeKey
            ? await service.searchCodegraph({
                projectKey: resolved.projectKey,
                worktreeKey: resolved.worktreeKey,
                query: params.query,
                limit: params.limit,
              })
            : [];

        return textResult({
          projectKey: resolved.projectKey,
          activeOverlays: detail.overlays.filter((o) => o.enabled),
          memoryHits: memHits,
          wikiHits,
          codeHits,
        });
      } catch (error) {
        return textResult(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  });

  bb.agents.registerTool({
    name: "evolve_record",
    description:
      "Record a decision, constraint, pitfall, preference, or fact into BB Evolve's external project store without touching business repository files.",
    parameters: z.object({
      content: z.string().min(1),
      kind: z
        .enum(["constraint", "decision", "pitfall", "preference", "fact"])
        .default("decision"),
      title: z.string().optional(),
      priority: z.number().int().min(1).max(10).default(7),
      mode: z.enum(["direct", "candidate"]).default("direct"),
    }),
    async execute(params, ctx) {
      try {
        const resolved = await resolveProjectAndWorktreeForTool(
          service,
          ctx.threadId,
          ctx.projectId,
        );
        if (params.mode === "candidate") {
          const cand = {
            id: `cand_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            projectKey: resolved.projectKey,
            worktreeKey: resolved.worktreeKey,
            threadId: ctx.threadId,
            source: "manual" as const,
            kind: params.kind,
            title: params.title?.trim() || params.content.slice(0, 64),
            content: params.content,
            evidence: `Recorded via agent tool in thread ${ctx.threadId}`,
            status: "pending" as const,
            createdAt: Date.now(),
            resolvedAt: null,
          };
          service.store.insertCandidate(cand);
          const upstream = await service.getUpstream();
          service.syncCache.refreshProject({
            projectKey: resolved.projectKey,
            store: service.store,
            upstream,
          });
          return textResult({ recordedAs: "pending_candidate", candidate: cand });
        }

        const record = await service.addMemory({
          projectKey: resolved.projectKey,
          content: params.title ? `${params.title}: ${params.content}` : params.content,
          type: params.kind,
          priority: params.priority,
          scene: "agent-tool",
          session: ctx.threadId,
        });
        return textResult({ recordedAs: "external_memory", record });
      } catch (error) {
        return textResult(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  });

  bb.agents.registerTool({
    name: "evolve_wiki",
    description:
      "Read, list, add/update entries, or rebuild/lint the project's external Markdown Wiki stored outside the business repository.",
    parameters: z.object({
      action: z.enum(["list", "read", "upsert", "rebuild_and_lint"]),
      pageId: z.string().optional(),
      title: z.string().optional(),
      content: z.string().optional(),
      kind: z.enum(["reference", "constraint"]).default("reference"),
    }),
    async execute(params, ctx) {
      try {
        const resolved = await resolveProjectAndWorktreeForTool(
          service,
          ctx.threadId,
          ctx.projectId,
        );
        if (params.action === "list") {
          const detail = await service.getProjectDetail(resolved.projectKey);
          return textResult(detail.wikiPages);
        }
        if (params.action === "read") {
          if (!params.pageId) {
            return textResult("pageId is required for read action", true);
          }
          const page = await service.getWikiPage(resolved.projectKey, params.pageId);
          return textResult(page ?? { found: false });
        }
        if (params.action === "upsert") {
          if (!params.title || !params.content) {
            return textResult("title and content are required for upsert", true);
          }
          const pages = await service.upsertWikiPage({
            projectKey: resolved.projectKey,
            title: params.title,
            content: params.content,
            kind: params.kind,
          });
          return textResult({ updated: true, pageCount: pages.length });
        }
        const rebuilt = await service.rebuildAndLintWiki(resolved.projectKey);
        return textResult(rebuilt);
      } catch (error) {
        return textResult(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  });

  bb.agents.registerTool({
    name: "evolve_session",
    description:
      "Inspect or create external WorkflowStore Topic Sessions pinned against Evolve's external private skills repository.",
    parameters: z.object({
      action: z.enum(["list", "open"]),
      objective: z.string().optional(),
      definitionOfDone: z.string().optional(),
      command: z.string().default("ew-orchestrate"),
    }),
    async execute(params, ctx) {
      try {
        const resolved = await resolveProjectAndWorktreeForTool(
          service,
          ctx.threadId,
          ctx.projectId,
        );
        if (params.action === "list") {
          const detail = await service.getProjectDetail(resolved.projectKey);
          return textResult(detail.sessions);
        }
        if (!params.objective || !params.definitionOfDone) {
          return textResult(
            "objective and definitionOfDone are required to open a session",
            true,
          );
        }
        const session = await service.createWorkflowSession({
          projectKey: resolved.projectKey,
          objective: params.objective,
          definitionOfDone: params.definitionOfDone,
          command: params.command,
        });
        return textResult(session);
      } catch (error) {
        return textResult(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  });

  bb.agents.registerTool({
    name: "evolve_code",
    description:
      "Inspect CodeGraph symbols, callers/callees, or trigger external symlink-sandbox CodeGraph indexing without writing inside the business repo.",
    parameters: z.object({
      action: z.enum(["search", "neighbors", "index"]),
      query: z.string().optional(),
      symbolId: z.string().optional(),
      direction: z.enum(["callers", "callees"]).default("callees"),
      mode: z.enum(["sync", "rebuild"]).default("sync"),
      limit: z.number().int().min(1).max(30).default(10),
    }),
    async execute(params, ctx) {
      try {
        const resolved = await resolveProjectAndWorktreeForTool(
          service,
          ctx.threadId,
          ctx.projectId,
        );
        if (!resolved.worktreeKey) {
          return textResult(
            "No worktree environment attached to this thread",
            true,
          );
        }
        if (params.action === "index") {
          const res = await service.indexCodegraph({
            projectKey: resolved.projectKey,
            worktreeKey: resolved.worktreeKey,
            mode: params.mode,
          });
          return textResult(res);
        }
        if (params.action === "neighbors") {
          if (!params.symbolId) {
            return textResult("symbolId is required for neighbors", true);
          }
          const res = await service.inspectCodeSymbol({
            projectKey: resolved.projectKey,
            worktreeKey: resolved.worktreeKey,
            symbolId: params.symbolId,
            direction: params.direction,
          });
          return textResult(res);
        }
        if (!params.query) {
          return textResult("query is required for search", true);
        }
        const hits = await service.searchCodegraph({
          projectKey: resolved.projectKey,
          worktreeKey: resolved.worktreeKey,
          query: params.query,
          limit: params.limit,
        });
        return textResult(hits);
      } catch (error) {
        return textResult(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  });

  bb.agents.registerTool({
    name: "evolve_closeout",
    description:
      "Run Closeout capture & upstream harvest extraction on the current thread into Evolve's external Pending Candidates review queue.",
    parameters: z.object({
      forceModel: z.boolean().default(true),
    }),
    async execute(params, ctx) {
      try {
        const res = await service.handleThreadIdleOrArchived({
          threadId: ctx.threadId,
          trigger: "thread.idle",
          forceModel: params.forceModel,
        });
        return textResult(res ?? { skipped: true });
      } catch (error) {
        return textResult(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  });

  bb.cli.register({
    name: "evolve",
    summary: "Manage BB Evolve zero-intrusion knowledge, worktrees, and CodeGraph sandboxes",
    commands: [
      {
        name: "status",
        summary: "Show upstream runtime diagnostics and recognized projects",
        usage: "bb evolve status [--json]",
      },
      {
        name: "sync",
        summary: "Discover BB projects and Git worktrees into external Evolve stores",
        usage: "bb evolve sync",
      },
      {
        name: "setup",
        summary: "Install optional native @node-rs/jieba and @colbymchenry/codegraph binaries into BB plugin storage",
        usage: "bb evolve setup",
      },
      {
        name: "recall",
        summary: "Search external project memory (`bb evolve recall <projectKey> <query>`)",
        usage: "bb evolve recall <projectKey> <query>",
      },
      {
        name: "enable",
        summary: "Enable Evolve on a project (`bb evolve enable <projectKey|name>`)",
        usage: "bb evolve enable <projectKey|name>",
      },
      {
        name: "disable",
        summary: "Disable Evolve on a project (`bb evolve disable <projectKey|name>`)",
        usage: "bb evolve disable <projectKey|name>",
      },
    ],
    async run(argv) {
      const sub = argv[0] ?? "status";
      const asJson = argv.includes("--json");

      if (sub === "status") {
        const [diagnostics, settings] = await Promise.all([
          service.getDiagnostics(),
          service.loadSettings(),
        ]);
        const projects = service.syncCache.listProjectSummaries(service.store, settings);
        const closeoutTarget = settings.extractorProviderId
          ? `${settings.extractorProviderId}/${settings.extractorModel ?? "default"}@${settings.extractorReasoningLevel ?? "default"}`
          : "default";
        return {
          exitCode: 0,
          stdout: asJson
            ? JSON.stringify({ diagnostics, settings, projects }, null, 2)
            : [
                `upstream: ${diagnostics.upstreamName}@${diagnostics.upstreamVersion} (${diagnostics.upstreamLoaded ? "loaded" : "not-loaded"}) | mode: ${settings.activationMode} | closeout: ${closeoutTarget}`,
                `jieba: ${diagnostics.jiebaAvailable ? "ready" : "missing"} | codegraph: ${diagnostics.codegraphAvailable ? "ready" : "missing"}`,
                `projects (${projects.length}): ${projects.map((p) => `${p.displayName}[${p.projectKey}]:${p.enabled ? "on" : "off"}`).join(", ") || "(none yet)"}`,
              ].join("\n"),
          stderr: "",
        };
      }

      if (sub === "enable" || sub === "disable") {
        const target = argv.slice(1).find((t) => t !== "--json");
        if (!target) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: `Usage: bb evolve ${sub} <projectKey|displayName>`,
          };
        }
        const settings = await service.loadSettings();
        const projects = service.syncCache.listProjectSummaries(service.store, settings);
        const match = projects.find(
          (p) =>
            p.projectKey === target ||
            p.displayName.toLowerCase() === target.toLowerCase(),
        );
        if (!match) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: `Project not found: ${target}`,
          };
        }
        const updated = await service.setProjectActivation({
          projectKey: match.projectKey,
          enabled: sub === "enable",
        });
        return {
          exitCode: 0,
          stdout: asJson
            ? JSON.stringify({ projectKey: match.projectKey, enabled: sub === "enable", settings: updated }, null, 2)
            : `${sub === "enable" ? "Enabled" : "Disabled"} Evolve for ${match.displayName} [${match.projectKey}].`,
          stderr: "",
        };
      }

      if (sub === "sync") {
        const res = await service.syncBbProjects();
        return {
          exitCode: 0,
          stdout: asJson
            ? JSON.stringify(res, null, 2)
            : `Synced ${res.projects.length} project(s), ${res.syncedEnvironments} environment(s).`,
          stderr: "",
        };
      }

      if (sub === "setup") {
        const res = await service.setupNativeRuntime();
        return {
          exitCode: res.serverOk && res.hostOk ? 0 : 1,
          stdout: JSON.stringify(res, null, 2),
          stderr: res.error ?? "",
        };
      }

      if (sub === "recall") {
        const projectKey = argv[1];
        const query = argv.slice(2).filter((t) => t !== "--json").join(" ");
        if (!projectKey || !query) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "Usage: bb evolve recall <projectKey> <query>",
          };
        }
        const res = await service.searchMemory({ projectKey, query, limit: 10 });
        return {
          exitCode: 0,
          stdout: JSON.stringify(res, null, 2),
          stderr: "",
        };
      }

      return {
        exitCode: 1,
        stdout: "",
        stderr: `Unknown subcommand: ${sub}`,
      };
    },
  });
}
