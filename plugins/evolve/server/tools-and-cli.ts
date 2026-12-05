import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { isProjectEnabled } from "../lib/domain/project-activation.ts";
import {
  effectiveMemberRole,
  type WorkspaceMemberRole,
  type WorkspaceTopology,
} from "../lib/domain/project-identity.ts";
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

interface ResolvedMemberDescriptor {
  readonly dirName: string;
  readonly memberProjectKey: string;
  readonly memberDisplayName: string;
  readonly memberWorktreeKey: string;
  readonly evolveRoot: string;
  readonly effectiveRole: WorkspaceMemberRole;
  readonly enabled: boolean;
}

interface ResolvedToolContext {
  readonly projectKey: string;
  readonly displayName: string;
  readonly topology: WorkspaceTopology;
  readonly worktreeKey: string | null;
  readonly evolveRoot: string;
  readonly members: readonly ResolvedMemberDescriptor[];
}

function listResolvedMembers(
  service: EvolveServiceContext,
  projectKey: string,
): ResolvedMemberDescriptor[] {
  const settings = service.getSettings();
  const parentEnabled = service.isEffectiveProjectEnabled(projectKey, settings);
  const rows = service.store.listWorkspaceMembers(projectKey);
  if (rows.length === 0) return [];
  const projectByKey = new Map(
    service.store.listProjects().map((p) => [p.project_key, p]),
  );
  const out: ResolvedMemberDescriptor[] = [];
  for (const row of rows) {
    const memberProj = projectByKey.get(row.member_project_key);
    if (!memberProj) continue;
    out.push({
      dirName: row.dir_name,
      memberProjectKey: row.member_project_key,
      memberDisplayName:
        memberProj.custom_display_name || memberProj.display_name || row.dir_name,
      memberWorktreeKey: row.member_worktree_key,
      evolveRoot: memberProj.evolve_root,
      effectiveRole: effectiveMemberRole(row.mount_kind, row.role_override),
      enabled:
        memberProj.is_implicit_member === 1
          ? parentEnabled
          : isProjectEnabled(row.member_project_key, settings),
    });
  }
  return out;
}

async function resolveProjectAndWorktreeForTool(
  service: EvolveServiceContext,
  threadId: string,
  projectId: string,
): Promise<ResolvedToolContext> {
  const settings = service.getSettings();
  const binding = service.store.getThreadBinding(threadId);
  if (binding) {
    const proj = service.store.getProject(binding.projectKey);
    if (proj) {
      if (!service.isEffectiveProjectEnabled(binding.projectKey, settings)) {
        throw new Error(
          `Evolve is disabled for ${proj.custom_display_name || proj.display_name} (${binding.projectKey}). Enable it in BB Evolve settings.`,
        );
      }
      const topology = proj.workspace_topology ?? "single-repo";
      return {
        projectKey: binding.projectKey,
        displayName: proj.custom_display_name || proj.display_name,
        topology,
        worktreeKey: binding.worktreeKey,
        evolveRoot: proj.evolve_root,
        members:
          topology === "composite-workspace"
            ? listResolvedMembers(service, binding.projectKey)
            : [],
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
      `Evolve is disabled for ${snap.projectName ?? snap.projectKey} (${snap.projectKey}). Enable it in BB Evolve settings.`,
    );
  }
  const storedProj = service.store.getProject(snap.projectKey);
  const topology = storedProj?.workspace_topology ?? snap.topology ?? "single-repo";
  return {
    projectKey: snap.projectKey,
    displayName: snap.projectName ?? snap.projectKey,
    topology,
    worktreeKey: snap.worktreeKey,
    evolveRoot: snap.evolveRoot,
    members:
      topology === "composite-workspace"
        ? listResolvedMembers(service, snap.projectKey)
        : [],
  };
}

type RepoTargetSelection =
  | { readonly mode: "all" }
  | {
      readonly mode: "workspace";
      readonly projectKey: string;
      readonly evolveRoot: string;
      readonly worktreeKey: string | null;
      readonly sourceRepo: string;
    }
  | {
      readonly mode: "member";
      readonly member: ResolvedMemberDescriptor;
    };

function resolveRepoSelection(
  resolved: ResolvedToolContext,
  repoArg: string | undefined,
  defaultMode: "all" | "workspace",
): RepoTargetSelection {
  const raw = repoArg?.trim();
  if (!raw) {
    if (resolved.topology === "composite-workspace" && defaultMode === "all") {
      return { mode: "all" };
    }
    return {
      mode: "workspace",
      projectKey: resolved.projectKey,
      evolveRoot: resolved.evolveRoot,
      worktreeKey: resolved.worktreeKey,
      sourceRepo: resolved.topology === "composite-workspace" ? "workspace" : resolved.displayName,
    };
  }
  const lower = raw.toLowerCase();
  if (lower === "all" && resolved.topology === "composite-workspace") {
    return { mode: "all" };
  }
  if (lower === "workspace" || raw === resolved.projectKey) {
    return {
      mode: "workspace",
      projectKey: resolved.projectKey,
      evolveRoot: resolved.evolveRoot,
      worktreeKey: resolved.worktreeKey,
      sourceRepo: "workspace",
    };
  }
  const member = resolved.members.find(
    (m) => m.dirName.toLowerCase() === lower || m.memberProjectKey === raw,
  );
  if (member) {
    return { mode: "member", member };
  }
  if (resolved.topology !== "composite-workspace") {
    throw new Error(
      `This workspace is a single repository (${resolved.displayName}); repo "${raw}" is not a mounted sub-repository.`,
    );
  }
  const available = resolved.members.map((m) => m.dirName).join(", ") || "(none)";
  throw new Error(
    `Repository "${raw}" not found in workspace. Available targets: workspace, ${available}`,
  );
}

function assertWritableTarget(selection: RepoTargetSelection): {
  readonly projectKey: string;
  readonly worktreeKey: string | null;
  readonly evolveRoot: string;
  readonly targetName: string;
} {
  if (selection.mode === "all") {
    throw new Error(`Specify "workspace" or a specific primary member repo instead of "all" for write operations.`);
  }
  if (selection.mode === "workspace") {
    return {
      projectKey: selection.projectKey,
      worktreeKey: selection.worktreeKey,
      evolveRoot: selection.evolveRoot,
      targetName: selection.sourceRepo,
    };
  }
  const { member } = selection;
  if (!member.enabled) {
    throw new Error(
      `Evolve is disabled for member "${member.dirName}" (${member.memberProjectKey}). Enable it in BB Evolve settings or write to repo="workspace".`,
    );
  }
  if (member.effectiveRole !== "primary") {
    throw new Error(
      `Member "${member.dirName}" has role "${member.effectiveRole}" in this workspace; direct writes are blocked. Write to repo="workspace" or promote its role to "primary".`,
    );
  }
  return {
    projectKey: member.memberProjectKey,
    worktreeKey: member.memberWorktreeKey,
    evolveRoot: member.evolveRoot,
    targetName: member.dirName,
  };
}

export function registerEvolveToolsAndCli(
  bb: BbPluginApi,
  service: EvolveServiceContext,
): void {
  bb.agents.registerTool({
    name: "evolve_recall",
    description:
      "Search Evolve's zero-intrusion external project knowledge: MemoryStore, Markdown Wiki, Rule Overlays, and optionally sandboxed CodeGraph symbols. In multi-repo workspaces, defaults to federated search across the workspace and active member repos; pass `repo` to scope.",
    parameters: z.object({
      query: z.string().describe("Search query text or concept"),
      scope: z.enum(["all", "memory", "wiki", "code"]).default("all"),
      limit: z.number().int().min(1).max(30).default(10),
      repo: z
        .string()
        .optional()
        .describe("Optional repo filter in multi-repo workspaces: 'all' (default), 'workspace', or member directory name"),
    }),
    async execute(params, ctx) {
      try {
        const resolved = await resolveProjectAndWorktreeForTool(
          service,
          ctx.threadId,
          ctx.projectId,
        );
        const upstream = await service.getUpstream();
        const selection = resolveRepoSelection(resolved, params.repo, "all");

        const queryOneTarget = async (target: {
          readonly projectKey: string;
          readonly evolveRoot: string;
          readonly worktreeKey: string | null;
          readonly sourceRepo: string;
          readonly role: string;
        }) => {
          const detail = await service.getProjectDetail(target.projectKey);
          const memHits =
            params.scope === "all" || params.scope === "memory"
              ? (
                  await service.searchMemory({
                    projectKey: target.projectKey,
                    query: params.query,
                    limit: params.limit,
                    skipTelemetry: true,
                  })
                ).results.map((m) => ({
                  ...m,
                  sourceRepo: target.sourceRepo,
                  sourceProjectKey: target.projectKey,
                  memberRole: target.role,
                }))
              : [];

          let wikiHits: Array<{
            id: string;
            title: string;
            snippet: string;
            score: number;
            sourceRepo: string;
            sourceProjectKey: string;
          }> = [];
          if ((params.scope === "all" || params.scope === "wiki") && upstream) {
            const wiki = new upstream.wiki.Wiki(target.evolveRoot);
            if (wiki.hasWiki()) {
              const res = wiki.search(params.query, { limit: params.limit });
              wikiHits = res.results.map((r) => ({
                id: r.id,
                title: r.title,
                snippet: r.snippet,
                score: r.score,
                sourceRepo: target.sourceRepo,
                sourceProjectKey: target.projectKey,
              }));
            }
          }

          // Record unified agent recall telemetry (Memory + Wiki together) so
          // HealthView hotspots, zero-hit gaps, and freshness stay truthful.
          if (
            upstream?.knowledgeTelemetry &&
            (params.scope === "all" ||
              params.scope === "memory" ||
              params.scope === "wiki") &&
            params.query.trim().length > 0
          ) {
            try {
              upstream.knowledgeTelemetry.recordQueryAndHits(target.evolveRoot, {
                command: "search_merged",
                scope: "project",
                query: params.query.trim(),
                host: "bb",
                returnedItems: [
                  ...wikiHits.map((w) => ({
                    id: w.id,
                    raw_id: w.id,
                    kind: "reference" as const,
                    storage_kind: "wiki" as const,
                    scope: "project" as const,
                    score: w.score,
                  })),
                  ...memHits.map((m) => ({
                    id: m.id,
                    raw_id: m.id,
                    kind: "episodic" as const,
                    storage_kind: "memory" as const,
                    scope: "project" as const,
                    ...(typeof m.score === "number" ? { score: m.score } : {}),
                  })),
                ],
              });
            } catch {
              // Telemetry is best-effort and must never fail agent recall.
            }
          }

          return {
            overlays: detail.overlays
              .filter((o) => o.enabled)
              .map((o) => ({ ...o, sourceRepo: target.sourceRepo })),
            memHits,
            wikiHits,
          };
        };

        if (selection.mode === "workspace") {
          const single = await queryOneTarget({
            projectKey: resolved.projectKey,
            evolveRoot: resolved.evolveRoot,
            worktreeKey: resolved.worktreeKey,
            sourceRepo: selection.sourceRepo,
            role: "primary",
          });
          const codeHits =
            (params.scope === "all" || params.scope === "code") &&
            resolved.topology !== "composite-workspace" &&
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
            topology: resolved.topology,
            activeOverlays: single.overlays,
            memoryHits: single.memHits,
            wikiHits: single.wikiHits,
            codeHits,
          });
        }

        if (selection.mode === "member") {
          const { member } = selection;
          if (!member.enabled || member.effectiveRole === "muted") {
            return textResult(
              `Member "${member.dirName}" is ${member.effectiveRole === "muted" ? "muted in this workspace" : "disabled in Evolve settings"}.`,
              true,
            );
          }
          const single = await queryOneTarget({
            projectKey: member.memberProjectKey,
            evolveRoot: member.evolveRoot,
            worktreeKey: member.memberWorktreeKey,
            sourceRepo: member.dirName,
            role: member.effectiveRole,
          });
          const codeHits =
            params.scope === "all" || params.scope === "code"
              ? await service.searchCodegraph({
                  projectKey: member.memberProjectKey,
                  worktreeKey: member.memberWorktreeKey,
                  query: params.query,
                  limit: params.limit,
                })
              : [];
          return textResult({
            projectKey: member.memberProjectKey,
            sourceRepo: member.dirName,
            memberRole: member.effectiveRole,
            activeOverlays: single.overlays,
            memoryHits: single.memHits,
            wikiHits: single.wikiHits,
            codeHits: codeHits.map((hit) => ({
              ...hit,
              sourceRepo: hit.sourceRepo ?? member.dirName,
              sourceProjectKey: hit.sourceProjectKey ?? member.memberProjectKey,
            })),
          });
        }

        // Composite federated recall ("all"): workspace + all enabled non-muted members (including reference repos!)
        const activeMembers = resolved.members.filter(
          (m) => m.enabled && m.effectiveRole !== "muted",
        );
        const targets = [
          {
            projectKey: resolved.projectKey,
            evolveRoot: resolved.evolveRoot,
            worktreeKey: null as string | null,
            sourceRepo: "workspace",
            role: "primary",
          },
          ...activeMembers.map((m) => ({
            projectKey: m.memberProjectKey,
            evolveRoot: m.evolveRoot,
            worktreeKey: m.memberWorktreeKey,
            sourceRepo: m.dirName,
            role: m.effectiveRole,
          })),
        ];

        const [perTargetResults, federatedCodeHits] = await Promise.all([
          Promise.all(targets.map((t) => queryOneTarget(t))),
          params.scope === "all" || params.scope === "code"
            ? service.searchCodegraph({
                projectKey: resolved.projectKey,
                query: params.query,
                limit: params.limit,
              })
            : Promise.resolve([]),
        ]);

        const memoryHits = perTargetResults
          .flatMap((r) => r.memHits)
          .sort((a, b) => (b.score ?? b.priority) - (a.score ?? a.priority))
          .slice(0, params.limit);
        const wikiHits = perTargetResults
          .flatMap((r) => r.wikiHits)
          .sort((a, b) => b.score - a.score)
          .slice(0, params.limit);
        const activeOverlays = perTargetResults.flatMap((r) => r.overlays);

        return textResult({
          projectKey: resolved.projectKey,
          topology: resolved.topology,
          queriedRepos: targets.map((t) => ({
            sourceRepo: t.sourceRepo,
            projectKey: t.projectKey,
            role: t.role,
          })),
          activeOverlays,
          memoryHits,
          wikiHits,
          codeHits: federatedCodeHits,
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
      repo: z
        .string()
        .optional()
        .describe("Optional target in composite workspaces: 'workspace' (default) or an enabled primary member folder name"),
    }),
    async execute(params, ctx) {
      try {
        const resolved = await resolveProjectAndWorktreeForTool(
          service,
          ctx.threadId,
          ctx.projectId,
        );
        const selection = resolveRepoSelection(resolved, params.repo, "workspace");
        const target = assertWritableTarget(selection);

        if (params.mode === "candidate") {
          const cand = {
            id: `cand_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            projectKey: target.projectKey,
            worktreeKey: target.worktreeKey,
            threadId: ctx.threadId,
            source: "manual" as const,
            kind: params.kind,
            title: params.title?.trim() || params.content.slice(0, 64),
            content: params.content,
            evidence: `Recorded via agent tool in thread ${ctx.threadId}`,
            suggestedTargetProjectKey: null,
            status: "pending" as const,
            createdAt: Date.now(),
            resolvedAt: null,
          };
          service.store.insertCandidate(cand);
          const upstream = await service.getUpstream();
          service.syncCache.refreshProject({
            projectKey: target.projectKey,
            store: service.store,
            upstream,
          });
          return textResult({
            recordedAs: "pending_candidate",
            targetRepo: target.targetName,
            candidate: cand,
          });
        }

        const record = await service.addMemory({
          projectKey: target.projectKey,
          content: params.title ? `${params.title}: ${params.content}` : params.content,
          type: params.kind,
          priority: params.priority,
          scene: "agent-tool",
          session: ctx.threadId,
        });
        return textResult({
          recordedAs: "external_memory",
          targetRepo: target.targetName,
          record,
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
    name: "evolve_wiki",
    description:
      "Read, list, propose a SHA-256 staged change (recommended governed path), upsert entries, or rebuild/lint the project's external Markdown Wiki stored outside the business repository.",
    parameters: z.object({
      action: z.enum(["list", "read", "propose", "upsert", "rebuild_and_lint"]),
      pageId: z.string().optional(),
      title: z.string().optional(),
      content: z.string().optional(),
      kind: z.enum(["reference", "constraint"]).default("reference"),
      repo: z
        .string()
        .optional()
        .describe("Optional target in composite workspaces: 'workspace', member folder name, or 'all' (for list)"),
    }),
    async execute(params, ctx) {
      try {
        const resolved = await resolveProjectAndWorktreeForTool(
          service,
          ctx.threadId,
          ctx.projectId,
        );
        const defaultMode =
          params.action === "list" && resolved.topology === "composite-workspace"
            ? "all"
            : "workspace";
        const selection = resolveRepoSelection(resolved, params.repo, defaultMode);

        if (params.action === "list") {
          if (selection.mode === "all") {
            const activeMembers = resolved.members.filter(
              (m) => m.enabled && m.effectiveRole !== "muted",
            );
            const targets = [
              { projectKey: resolved.projectKey, sourceRepo: "workspace" },
              ...activeMembers.map((m) => ({
                projectKey: m.memberProjectKey,
                sourceRepo: m.dirName,
              })),
            ];
            const details = await Promise.all(
              targets.map(async (t) => {
                const detail = await service.getProjectDetail(t.projectKey);
                return detail.wikiPages.map((p) => ({
                  ...p,
                  sourceRepo: t.sourceRepo,
                  sourceProjectKey: t.projectKey,
                }));
              }),
            );
            return textResult(details.flat());
          }
          if (selection.mode === "member") {
            if (!selection.member.enabled || selection.member.effectiveRole === "muted") {
              return textResult(
                `Member "${selection.member.dirName}" is disabled or muted.`,
                true,
              );
            }
            const detail = await service.getProjectDetail(
              selection.member.memberProjectKey,
            );
            return textResult(
              detail.wikiPages.map((p) => ({
                ...p,
                sourceRepo: selection.member.dirName,
              })),
            );
          }
          const detail = await service.getProjectDetail(resolved.projectKey);
          return textResult(detail.wikiPages);
        }

        if (params.action === "read") {
          if (!params.pageId) {
            return textResult("pageId is required for read action", true);
          }
          if (selection.mode === "member") {
            if (!selection.member.enabled || selection.member.effectiveRole === "muted") {
              return textResult(
                `Member "${selection.member.dirName}" is disabled or muted.`,
                true,
              );
            }
            const page = await service.getWikiPage(
              selection.member.memberProjectKey,
              params.pageId,
            );
            return textResult(
              page ? { ...page, sourceRepo: selection.member.dirName } : { found: false },
            );
          }
          if (selection.mode === "workspace") {
            const page = await service.getWikiPage(resolved.projectKey, params.pageId);
            if (page || resolved.topology !== "composite-workspace" || params.repo) {
              return textResult(page ?? { found: false });
            }
          }
          // Unscoped read in composite workspace: fall back to checking active members.
          for (const member of resolved.members) {
            if (!member.enabled || member.effectiveRole === "muted") continue;
            const page = await service.getWikiPage(
              member.memberProjectKey,
              params.pageId,
            );
            if (page) {
              return textResult({
                ...page,
                sourceRepo: member.dirName,
                sourceProjectKey: member.memberProjectKey,
              });
            }
          }
          return textResult({ found: false });
        }

        const writable = assertWritableTarget(selection);
        if (params.action === "propose") {
          if (!params.content && !params.title) {
            return textResult(
              "title or content is required for propose",
              true,
            );
          }
          const isUpdate = Boolean(params.pageId?.trim());
          const entry =
            params.pageId?.trim() ||
            `entries/${(params.title ?? "proposal")
              .toLowerCase()
              .replace(/[^a-z0-9]+/gu, "-")
              .replace(/^-+|-+$/gu, "")
              .slice(0, 36) || "draft"}-${Date.now().toString(36).slice(-5)}`;
          const change = await service.proposeWikiChange({
            projectKey: writable.projectKey,
            operation: isUpdate ? "update" : "create",
            entry,
            ...(params.title ? { title: params.title } : {}),
            mode: params.kind,
            ...(params.content ? { body: params.content } : {}),
            evidence: [`thread:${ctx.threadId}`],
          });
          return textResult({
            staged: true,
            targetRepo: writable.targetName,
            change,
            note: "Staged in Evolve Wiki Diff queue. Review & apply in the Evolve Wiki or Health & Export view.",
          });
        }
        if (params.action === "upsert") {
          if (!params.title || !params.content) {
            return textResult("title and content are required for upsert", true);
          }
          const pages = await service.upsertWikiPage({
            projectKey: writable.projectKey,
            title: params.title,
            content: params.content,
            kind: params.kind,
          });
          return textResult({
            updated: true,
            targetRepo: writable.targetName,
            pageCount: pages.length,
          });
        }
        const rebuilt = await service.rebuildAndLintWiki(writable.projectKey);
        return textResult({ ...rebuilt, targetRepo: writable.targetName });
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
      "Inspect CodeGraph symbols, callers/callees, or trigger external symlink-sandbox CodeGraph indexing without writing inside the business repo. In multi-repo workspaces, defaults to federated search/indexing across active member repos; pass `repo` to scope.",
    parameters: z.object({
      action: z.enum(["search", "neighbors", "index"]),
      query: z.string().optional(),
      symbolId: z.string().optional(),
      direction: z.enum(["callers", "callees"]).default("callees"),
      mode: z.enum(["sync", "rebuild"]).default("sync"),
      limit: z.number().int().min(1).max(30).default(10),
      repo: z
        .string()
        .optional()
        .describe("Optional member repository folder name in composite workspaces"),
    }),
    async execute(params, ctx) {
      try {
        const resolved = await resolveProjectAndWorktreeForTool(
          service,
          ctx.threadId,
          ctx.projectId,
        );

        if (resolved.topology === "composite-workspace") {
          const activeMembers = resolved.members.filter(
            (m) => m.enabled && m.effectiveRole !== "muted",
          );
          if (activeMembers.length === 0) {
            return textResult(
              "No enabled non-muted member repositories found in this composite workspace.",
              true,
            );
          }
          const explicitMember = params.repo?.trim()
            ? activeMembers.find(
                (m) =>
                  m.dirName.toLowerCase() === params.repo?.trim().toLowerCase() ||
                  m.memberProjectKey === params.repo?.trim(),
              )
            : undefined;
          if (params.repo?.trim() && !explicitMember) {
            return textResult(
              `Member "${params.repo}" not found or disabled/muted. Active members: ${activeMembers.map((m) => m.dirName).join(", ")}`,
              true,
            );
          }

          if (params.action === "index") {
            if (explicitMember) {
              const res = await service.indexCodegraph({
                projectKey: explicitMember.memberProjectKey,
                worktreeKey: explicitMember.memberWorktreeKey,
                mode: params.mode,
              });
              return textResult({ ...res, targetRepo: explicitMember.dirName });
            }
            const res = await service.indexCodegraph({
              projectKey: resolved.projectKey,
              mode: params.mode,
            });
            return textResult(res);
          }

          if (params.action === "neighbors") {
            if (!params.symbolId) {
              return textResult("symbolId is required for neighbors", true);
            }
            if (explicitMember) {
              const res = await service.inspectCodeSymbol({
                projectKey: explicitMember.memberProjectKey,
                worktreeKey: explicitMember.memberWorktreeKey,
                symbolId: params.symbolId,
                direction: params.direction,
              });
              return textResult({ ...res, sourceRepo: explicitMember.dirName });
            }
            for (const member of activeMembers) {
              try {
                const res = await service.inspectCodeSymbol({
                  projectKey: member.memberProjectKey,
                  worktreeKey: member.memberWorktreeKey,
                  symbolId: params.symbolId,
                  direction: params.direction,
                });
                return textResult({ ...res, sourceRepo: member.dirName });
              } catch {
                // Symbol belongs to another member; try next.
              }
            }
            return textResult(
              `Symbol "${params.symbolId}" not found in any indexed member repository (pass \`repo\` if needed).`,
              true,
            );
          }

          if (!params.query) {
            return textResult("query is required for search", true);
          }
          if (explicitMember) {
            const hits = await service.searchCodegraph({
              projectKey: explicitMember.memberProjectKey,
              worktreeKey: explicitMember.memberWorktreeKey,
              query: params.query,
              limit: params.limit,
            });
            return textResult(
              hits.map((h) => ({
                ...h,
                sourceRepo: h.sourceRepo ?? explicitMember.dirName,
                sourceProjectKey:
                  h.sourceProjectKey ?? explicitMember.memberProjectKey,
                sourceWorktreeKey:
                  h.sourceWorktreeKey ?? explicitMember.memberWorktreeKey,
              })),
            );
          }
          const hits = await service.searchCodegraph({
            projectKey: resolved.projectKey,
            query: params.query,
            limit: params.limit,
          });
          return textResult(hits);
        }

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
          trigger: "manual",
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
      {
        name: "cleanup",
        summary: "Deduplicate or clear historical Pending Candidates (`bb evolve cleanup [--mode dedupe|clear-idle|clear-all] [--project <key>]`)",
        usage: "bb evolve cleanup [--mode dedupe|clear-idle|clear-all] [--project <key>] [--json]",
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
        const topLevelProjects = projects.filter((p) => !p.isImplicitMember);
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
                `projects (${topLevelProjects.length}${projects.length > topLevelProjects.length ? `, +${projects.length - topLevelProjects.length} implicit` : ""}): ${topLevelProjects.map((p) => `${p.displayName}[${p.projectKey}]:${p.enabled ? "on" : "off"}`).join(", ") || "(none yet)"}`,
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

      if (sub === "cleanup") {
        const modeIdx = argv.indexOf("--mode");
        const rawMode = modeIdx >= 0 ? argv[modeIdx + 1] : "dedupe";
        const mode =
          rawMode === "clear-idle" || rawMode === "clear_idle"
            ? "clear_idle"
            : rawMode === "clear-all" || rawMode === "clear_all"
              ? "clear_all"
              : "dedupe";
        const projIdx = argv.indexOf("--project");
        const projectKey = projIdx >= 0 ? argv[projIdx + 1] : undefined;
        const res = await service.cleanupPendingBacklog({
          ...(projectKey ? { projectKey } : {}),
          mode,
        });
        return {
          exitCode: 0,
          stdout: asJson
            ? JSON.stringify(res, null, 2)
            : `Cleanup (${res.mode}): scanned ${res.scannedCount}, rejected ${res.rejectedCount} (dirty=${res.dirtySnapshotCount}, idle=${res.idleNoiseCount}, dup=${res.duplicateCount}), kept ${res.keptCount} across ${res.affectedProjects.length} project(s).`,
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
