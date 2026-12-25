/**
 * The one read for Harbor's sidebar map: groups, projects, workspaces, unseen
 * worktrees, and repository diagnostics.
 */

import { z } from "zod";
import { classifyWorkspace } from "../domain/workspace.ts";
import { normalizeWorkspacePath } from "../domain/workspace-key.ts";
import { ownedWorkspaces } from "../domain/workspace-ownership.ts";
import type { AgentToolDeps } from "./actions.ts";
import type { SidebarIndex } from "./index-cache.ts";
import { quoteName } from "./instructions.ts";
import { resolveGroupTarget, resolveSingleProject } from "./resolve-targets.ts";
import { OUTPUT_LIMIT, type AgentToolRegistry } from "./toolkit.ts";

const SIDEBAR_SECTIONS = ["groups", "projects", "findings"] as const;
type SidebarSection = (typeof SIDEBAR_SECTIONS)[number];

export interface SidebarMapOptions {
  readonly group?: string;
  readonly project?: string;
  readonly sections?: readonly SidebarSection[];
  readonly verbosity?: "auto" | "concise" | "detailed";
}

const DEFAULT_CONCISE_THRESHOLD = 12;

export function registerReadTools(
  registry: AgentToolRegistry,
  deps: AgentToolDeps,
): void {
  registry.register({
    name: "harbor_sidebar_map",
    description:
      "Read Harbor's sidebar map: groups, projects, workspaces (branch, alias, environment_id), unseen worktrees, and repository diagnostics. Filter with group/project or select sections to save context; auto switches to concise mode above 12 visible projects unless filtered. Pass refresh: true right after writes to force a live re-scan.",
    parameters: z.object({
      group: z
        .string()
        .min(1)
        .optional()
        .describe("Filter projects to one group (id or name), or \"ungrouped\"."),
      project: z
        .string()
        .min(1)
        .optional()
        .describe("Filter to a single project by id or name."),
      sections: z
        .array(z.enum(SIDEBAR_SECTIONS))
        .min(1)
        .max(3)
        .optional()
        .describe("Include only specified sections (defaults to all: groups, projects, findings)."),
      verbosity: z
        .enum(["auto", "concise", "detailed"])
        .default("auto")
        .describe("Detail level: auto uses concise above 12 projects unless filtered; concise omits per-workspace details."),
      refresh: z
        .boolean()
        .default(false)
        .describe("Force a fresh live index scan before rendering (recommended after writes)."),
    }),
    async execute(params) {
      if (params.refresh) {
        await deps.refreshIndex({ afterWrite: true });
      }
      const index = deps.index();
      if (index === null) {
        return (
          "Harbor has not read the sidebar structure yet. Pass refresh: true to force a scan, or " +
          "try again in a moment."
        );
      }
      return renderSidebarMap(index, {
        group: params.group,
        project: params.project,
        sections: params.sections,
        verbosity: params.verbosity,
      });
    },
  });
}

/**
 * Pure text rendering of `SidebarIndex` so tests can exercise it directly.
 */
export function renderSidebarMap(
  index: SidebarIndex,
  options: SidebarMapOptions = {},
): string {
  const groupName = (id: string | null): string => {
    if (id === null) return "Ungrouped";
    return index.groups.find((group) => group.id === id)?.name ?? "Ungrouped";
  };

  const hiddenProjectIds = new Set(index.featureProjectIds ?? []);
  const allVisibleProjects = index.projects.filter(
    (project) => !hiddenProjectIds.has(project.id),
  );

  let filteredProjects = allVisibleProjects;
  if (options.group !== undefined) {
    if (options.group.trim().toLowerCase() === "ungrouped") {
      filteredProjects = filteredProjects.filter(
        (project) => (index.assignment[project.id] ?? null) === null,
      );
    } else {
      const match = resolveGroupTarget(index.groups, options.group);
      if ("problem" in match) return match.problem;
      filteredProjects = filteredProjects.filter(
        (project) => index.assignment[project.id] === match.group.id,
      );
    }
  }

  if (options.project !== undefined) {
    const match = resolveSingleProject(filteredProjects, options.project);
    if ("problem" in match) return match.problem;
    filteredProjects = [match.project];
  }

  const wantedSections = new Set<SidebarSection>(
    options.sections && options.sections.length > 0 ? options.sections : SIDEBAR_SECTIONS,
  );
  const requestedVerbosity = options.verbosity ?? "auto";
  const isFiltered = options.group !== undefined || options.project !== undefined;
  const effectiveVerbosity =
    requestedVerbosity === "auto"
      ? isFiltered || filteredProjects.length <= DEFAULT_CONCISE_THRESHOLD
        ? "detailed"
        : "concise"
      : requestedVerbosity;

  const groupsLines: string[] = [];
  if (wantedSections.has("groups")) {
    groupsLines.push("", "## Groups");
    if (index.groups.length === 0) {
      groupsLines.push("  (none — every project is Ungrouped)");
    } else {
      const counts = new Map<string, number>();
      for (const project of allVisibleProjects) {
        const groupId = index.assignment[project.id] ?? "";
        counts.set(groupId, (counts.get(groupId) ?? 0) + 1);
      }
      for (const group of index.groups) {
        const count = counts.get(group.id) ?? 0;
        groupsLines.push(
          `  ${group.id}  ${quoteName(group.name)}  icon ${group.icon}  ` +
            `${count} project${count === 1 ? "" : "s"}`,
        );
      }
      const ungrouped = counts.get("") ?? 0;
      if (ungrouped > 0) {
        groupsLines.push(`  (ungrouped)  ${ungrouped} project${ungrouped === 1 ? "" : "s"}`);
      }
    }
  }

  const findingsLines: string[] = [];
  if (wantedSections.has("findings")) {
    const visibleEnvironmentIds = new Set<string>();
    const hiddenEnvironmentIds = new Set<string>();
    const visibleWorkspacePaths = new Set<string>();
    const hiddenWorkspacePaths = new Set<string>();
    if (hiddenProjectIds.size > 0) {
      for (const env of Object.values(index.environments)) {
        const ownerProjectId =
          index.repoFacts.workspaceOwnership[env.id]?.ownerProjectId ?? "";
        const isHiddenEnv =
          hiddenProjectIds.has(env.projectId) ||
          hiddenProjectIds.has(ownerProjectId);
        if (isHiddenEnv) {
          hiddenEnvironmentIds.add(env.id);
        } else {
          visibleEnvironmentIds.add(env.id);
          const normalizedPath = normalizeWorkspacePath(env.path);
          if (normalizedPath !== null) visibleWorkspacePaths.add(normalizedPath);
        }
      }
      for (const repo of index.repoFacts.repos) {
        for (const ws of repo.workspaces) {
          if (ws.environmentIds.some((id) => visibleEnvironmentIds.has(id))) {
            const normalizedPath = normalizeWorkspacePath(ws.path);
            if (normalizedPath !== null) visibleWorkspacePaths.add(normalizedPath);
            for (const rawPath of ws.rawPaths) {
              const normalizedRaw = normalizeWorkspacePath(rawPath);
              if (normalizedRaw !== null) visibleWorkspacePaths.add(normalizedRaw);
            }
          }
        }
      }
      for (const env of Object.values(index.environments)) {
        if (!hiddenEnvironmentIds.has(env.id)) continue;
        const normalizedPath = normalizeWorkspacePath(env.path);
        if (normalizedPath !== null && !visibleWorkspacePaths.has(normalizedPath)) {
          hiddenWorkspacePaths.add(normalizedPath);
        }
      }
      for (const repo of index.repoFacts.repos) {
        for (const ws of repo.workspaces) {
          if (
            ws.environmentIds.length > 0 &&
            ws.environmentIds.every((id) => hiddenEnvironmentIds.has(id))
          ) {
            const normalizedPath = normalizeWorkspacePath(ws.path);
            if (normalizedPath !== null && !visibleWorkspacePaths.has(normalizedPath)) {
              hiddenWorkspacePaths.add(normalizedPath);
            }
            for (const rawPath of ws.rawPaths) {
              const normalizedRaw = normalizeWorkspacePath(rawPath);
              if (normalizedRaw !== null && !visibleWorkspacePaths.has(normalizedRaw)) {
                hiddenWorkspacePaths.add(normalizedRaw);
              }
            }
          }
        }
      }
    }
    const isHiddenSubject = (subject: string): boolean => {
      if (hiddenProjectIds.has(subject)) return true;
      if (hiddenEnvironmentIds.has(subject)) return true;
      const normalized = normalizeWorkspacePath(subject);
      return normalized !== null && hiddenWorkspacePaths.has(normalized);
    };
    const filteredProjectIds = new Set(filteredProjects.map((project) => project.id));
    const visibleDiagnostics = index.repoFacts.diagnostics.filter((diagnostic) => {
      if (
        (diagnostic.code === "multi-repo-project" ||
          diagnostic.code === "ephemeral-snapshot-residue") &&
        diagnostic.subjects[0] !== undefined &&
        hiddenProjectIds.has(diagnostic.subjects[0])
      ) {
        return false;
      }
      if (
        hiddenProjectIds.size > 0 &&
        diagnostic.subjects.length > 0 &&
        diagnostic.subjects.every(isHiddenSubject)
      ) {
        return false;
      }
      if (!isFiltered) return true;
      return diagnostic.subjects.some((subject) => filteredProjectIds.has(subject));
    });
    const MAX_FINDING_SUBJECTS = 25;
    findingsLines.push("", "## Findings");
    if (visibleDiagnostics.length === 0) {
      findingsLines.push("  Every workspace agrees with the project bb filed it under.");
    } else {
      for (const diagnostic of visibleDiagnostics) {
        findingsLines.push(`  [${diagnostic.code}] ${diagnostic.message}`);
        if (diagnostic.subjects.length > 0) {
          if (diagnostic.subjects.length > MAX_FINDING_SUBJECTS) {
            const shown = diagnostic.subjects.slice(0, MAX_FINDING_SUBJECTS);
            findingsLines.push(
              `    ${shown.join(", ")}, ... (+${diagnostic.subjects.length - MAX_FINDING_SUBJECTS} more)`,
            );
          } else {
            findingsLines.push(`    ${diagnostic.subjects.join(", ")}`);
          }
        }
      }
    }
    if (index.repoFacts.unavailableHostIds.length > 0) {
      findingsLines.push(
        `  ${index.repoFacts.unavailableHostIds.length} machine(s) did not answer, so their workspaces ` +
          `are shown from their paths alone: ${index.repoFacts.unavailableHostIds.join(", ")}`,
      );
    }
  }

  const projectBlocks: string[][] = [];
  if (wantedSections.has("projects")) {
    for (const project of filteredProjects) {
      const block: string[] = [];
      const groupId = index.assignment[project.id] ?? null;
      const repoKey = index.repoFacts.repoKeyByProject[project.id] ?? null;
      const repo =
        repoKey === null
          ? undefined
          : index.repoFacts.repos.find((candidate) => candidate.key === repoKey);
      const workspaces = ownedWorkspaces(
        index.repoFacts.repos,
        index.repoFacts.workspaceOwnership,
        project.id,
      );
      const unseen = repo?.unseenWorktrees ?? [];

      if (effectiveVerbosity === "concise") {
        block.push(
          `  ${project.id}  ${quoteName(project.name)}  group ${quoteName(groupName(groupId))}` +
            (groupId === null ? "" : ` (${groupId})`) +
            `  ${workspaces.length} workspace${workspaces.length === 1 ? "" : "s"}` +
            (unseen.length > 0 ? `  ${unseen.length} unseen` : "") +
            (repo !== undefined ? `  repo ${repo.name}` : ""),
        );
        projectBlocks.push(block);
        continue;
      }

      block.push(
        `  ${project.id}  ${quoteName(project.name)}  group ${quoteName(groupName(groupId))}` +
          (groupId === null ? "" : ` (${groupId})`),
      );
      if (repo !== undefined) {
        block.push(
          `    repository: ${repo.name}  ${repo.kind}` +
            `${repo.remoteUrl === null ? "" : `  ${repo.remoteUrl}`}`,
        );
      }

      for (const workspace of workspaces) {
        const environmentId = workspace.environmentId ?? undefined;
        const environment =
          environmentId === undefined
            ? undefined
            : index.environments[environmentId];
        block.push(`    workspace ${workspace.workspace.path}`);
        const details: string[] = [];
        if (workspace.repo.key !== repo?.key) {
          details.push(`repository ${quoteName(workspace.repo.name)}`);
        }
        if (environment?.branchName != null) {
          details.push(`branch ${quoteName(environment.branchName)}`);
        }
        if (environment?.name != null) {
          details.push(`alias ${quoteName(environment.name)}`);
        }
        if (environmentId !== undefined) {
          details.push(`environment_id ${environmentId}`);
        }
        if (environment !== undefined) {
          details.push(
            `kind ${classifyWorkspace(environment, index.projectSources[project.id])}`,
          );
        }
        if (details.length > 0) block.push(`      ${details.join("  ")}`);
        if (workspace.workspace.environmentIds.length > 1) {
          block.push(
            `      (${workspace.workspace.environmentIds.length} environment records for this directory)`,
          );
        }
      }

      if (unseen.length > 0) {
        block.push(
          "    worktrees on disk with no environment in bb (no thread can start here yet):",
        );
        for (const worktree of unseen) {
          block.push(
            `      ${worktree.path}` +
              `${worktree.branch === null ? "" : `  branch ${quoteName(worktree.branch)}`}` +
              `${worktree.detached ? "  detached" : ""}` +
              `${worktree.prunable ? "  (directory is gone)" : ""}`,
          );
        }
      }
      projectBlocks.push(block);
    }
  }

  const headerLines = [
    effectiveVerbosity === "concise" ? "# Harbor sidebar (concise)" : "# Harbor sidebar",
  ];
  const fixedTail = findingsLines.join("\n");
  const headText = [...headerLines, ...groupsLines].join("\n");

  const projectLines: string[] = [];
  if (wantedSections.has("projects")) {
    projectLines.push("", "## Projects");
    if (projectBlocks.length === 0) {
      projectLines.push("  (none)");
    } else {
      // Reserve budget for ## Findings so repository/host diagnostics are never truncated.
      const budget = Math.max(512, OUTPUT_LIMIT - headText.length - fixedTail.length - 160);
      let used = projectLines.join("\n").length;
      let omitted = 0;
      for (let i = 0; i < projectBlocks.length; i++) {
        const block = projectBlocks[i];
        if (block === undefined) continue;
        const blockText = block.join("\n");
        if (used + blockText.length + 1 > budget && i > 0) {
          omitted = projectBlocks.length - i;
          break;
        }
        projectLines.push(blockText);
        used += blockText.length + 1;
      }
      if (omitted > 0) {
        projectLines.push(
          `  ... (${omitted} more project${omitted === 1 ? "" : "s"} omitted to preserve Findings; filter by group/project or pass verbosity: "concise")`,
        );
      }
    }
  }

  return [headText, projectLines.join("\n"), fixedTail].filter((part) => part.length > 0).join("\n");
}
