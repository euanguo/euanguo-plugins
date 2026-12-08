import type { PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import { resolveEffectiveMemoryTier } from "../lib/domain/memory-helpers.ts";
import type {
  MemberMountKind,
  WorkspaceMemberRole,
} from "../lib/domain/project-identity.ts";
import type {
  FederatedMemberSummaryDto,
  MemoryItemDto,
  RuleOverlayDto,
} from "../lib/schemas/evolve.ts";
import type { SyncProjectSnapshot } from "./sync-index-cache.ts";

export interface FederatedMemberContextInput {
  readonly dirName: string;
  readonly memberProjectKey: string;
  readonly memberDisplayName: string;
  readonly mountKind: MemberMountKind;
  readonly effectiveRole: WorkspaceMemberRole;
  readonly enabled: boolean;
  readonly snapshot: SyncProjectSnapshot | null;
}

export const EVOLVE_TOOL_NAMES = [
  "evolve_recall",
  "evolve_record",
  "evolve_wiki",
  "evolve_session",
  "evolve_code",
  "evolve_closeout",
] as const;

export const EVOLVE_SAFE_MAX_INSTRUCTIONS_CHARS = 28_000;

function matchesScopePaths(
  overlay: RuleOverlayDto,
  environmentPath: string | null | undefined,
): boolean {
  if (overlay.scopePaths.length === 0) return true;
  if (!environmentPath) return true;
  const normalizedEnv = environmentPath.replaceAll("\\", "/").toLowerCase();
  return overlay.scopePaths.some((p) => {
    const clean = p.trim().replaceAll("\\", "/").toLowerCase();
    return clean.length > 0 && normalizedEnv.includes(clean);
  });
}

const MAX_SINGLE_MEMORY_HIGHLIGHT_CHARS = 420;

function formatCompactMemoryHighlight(id: string, content: string): string {
  const normalized = content.trim();
  if (normalized.length <= MAX_SINGLE_MEMORY_HIGHLIGHT_CHARS) {
    return normalized;
  }
  const shortId = id.slice(0, 8);
  return `${normalized.slice(0, MAX_SINGLE_MEMORY_HIGHLIGHT_CHARS).trimEnd()}… [id:${shortId}, use evolve_recall for full text]`;
}

function formatMemoryInjectionLine(
  mem: MemoryItemDto,
  memberDirName?: string,
): string {
  const tier = resolveEffectiveMemoryTier(mem);
  const dirPrefix = memberDirName ? `${memberDirName} | ` : "";
  const topicTag = mem.topic ? ` | topic:${mem.topic}` : "";
  if (mem.recordKind === "fuzzy" || tier === "fuzzy") {
    const foldedCount = mem.fuzzyMemberCount ?? 0;
    const summary = formatCompactMemoryHighlight(mem.id, mem.content);
    return `- [${dirPrefix}FUZZY · ${foldedCount} folded${topicTag}] ${summary} (id=\`${mem.id}\`, expand via \`evolve_recall(withinFuzzyId: "${mem.id}")\`)`;
  }
  const tierFlag = tier === "warm" ? " | warm" : "";
  const priorityFlag = mem.priority >= 8 ? " | high" : "";
  return `- [${dirPrefix}${mem.type}${tierFlag}${priorityFlag}${topicTag}] ${formatCompactMemoryHighlight(mem.id, mem.content)}`;
}

function fitChunksToBudget(
  chunks: readonly string[],
  budgetChars: number,
  truncationSuffix = "\n... (truncated to Evolve context budget)",
): string {
  if (budgetChars <= 0) return "";
  let assembled = "";
  for (const chunk of chunks) {
    if (!chunk) continue;
    if (assembled.length + chunk.length + 1 <= budgetChars) {
      assembled = assembled ? `${assembled}\n${chunk}` : chunk;
    } else {
      const remaining = budgetChars - assembled.length - truncationSuffix.length - 4;
      if (remaining > 80) {
        assembled = `${assembled ? `${assembled}\n` : ""}${chunk.slice(0, remaining)}${truncationSuffix}`;
      }
      break;
    }
  }
  return assembled;
}

export function buildEvolveDynamicInstructions(args: {
  readonly snapshot: SyncProjectSnapshot | null;
  readonly projectName: string | null;
  readonly environmentPath: string | null;
  readonly branchName: string | null;
  readonly worktreeAlias?: string | null;
  readonly budgetChars: number;
  readonly maxMemories: number;
  readonly federatedMembers?: readonly FederatedMemberContextInput[];
}): {
  readonly instructions: string;
  readonly appliedOverlays: RuleOverlayDto[];
  readonly memberInjectionSummary: FederatedMemberSummaryDto[];
} {
  const maxBudget = Math.min(
    Math.max(args.budgetChars, 1000),
    EVOLVE_SAFE_MAX_INSTRUCTIONS_CHARS,
  );
  const snap = args.snapshot;

  const headerLines = [
    "## BB Evolve Context (Zero-Intrusion External Store)",
    "- All memory, Wiki, Rule Overlays, Workflow sessions, and CodeGraph indexes are stored externally inside BB plugin storage. NEVER create `.evolve/`, `wiki/`, `.codegraph/`, `AGENTS.md`, or `skills/` inside any business repository or worktree.",
  ];

  if (!snap) {
    headerLines.push(
      `- Project recognition pending initial sync (${args.projectName ?? args.environmentPath ?? "workspace"}). Call \`evolve_recall\` or \`evolve_record\` to initialize or query the external project store.`,
    );
    return {
      instructions: headerLines.join("\n").slice(0, maxBudget),
      appliedOverlays: [],
      memberInjectionSummary: [],
    };
  }

  const federated = args.federatedMembers ?? [];
  if (snap.topology === "composite-workspace" && federated.length > 0) {
    const activePrimary = federated.filter(
      (m) => m.effectiveRole === "primary" && m.enabled && m.snapshot !== null,
    );
    const activeReference = federated.filter(
      (m) => m.effectiveRole === "reference" && m.enabled,
    );
    const dirHint =
      activePrimary[0]?.dirName ?? activeReference[0]?.dirName ?? "repo";

    headerLines.push(
      `- Recognized Composite Workspace: \`${snap.displayName}\` (\`projectKey=${snap.projectKey}\`, \`topology=composite-workspace\`).`,
      `- Active Directory: \`${args.environmentPath ?? snap.worktrees[0]?.path ?? "workspace"}\`.`,
      activePrimary.length > 0
        ? `- Primary Member Repositories (${activePrimary.length}): ${activePrimary.map((m) => `\`${m.dirName}\` (\`${m.memberProjectKey}\`)`).join(", ")}.`
        : "- Primary Member Repositories (0 enabled): federated member constraint injection inactive.",
    );
    if (activeReference.length > 0) {
      headerLines.push(
        `- Reference Member Repositories (${activeReference.length}): ${activeReference.map((m) => `\`${m.dirName}\``).join(", ")} — NOT auto-injected into rules; query on demand with \`evolve_recall(repo: "<dirName>")\` or \`evolve_code(repo: "<dirName>")\`.`,
      );
    }
    headerLines.push(
      `- Available Tools: \`evolve_recall\`, \`evolve_record\`, \`evolve_wiki\`, \`evolve_session\`, \`evolve_code\`, \`evolve_closeout\` (pass optional \`repo\` = \`"workspace"\` or a member folder name such as \`"${dirHint}"\`).`,
    );

    const headerText = headerLines.join("\n").slice(0, maxBudget);
    const remainingBudget = Math.max(0, maxBudget - headerText.length - 1);

    const seenOverlayKeys = new Set<string>();
    const appliedOverlays: RuleOverlayDto[] = [];
    const perMemberSummaryMap = new Map<string, number>();

    const primaryRenderedSections: Array<{
      readonly dirName: string;
      readonly text: string;
    }> = [];

    const perMemberMemLimit = Math.max(
      2,
      Math.floor(args.maxMemories / Math.max(1, activePrimary.length)),
    );

    for (const member of activePrimary) {
      const mSnap = member.snapshot;
      if (!mSnap) continue;
      const memberEnvPath =
        mSnap.worktrees[0]?.path ??
        (args.environmentPath ? `${args.environmentPath}/${member.dirName}` : null);
      const memberOverlays = mSnap.overlays.filter((ov) => {
        if (!ov.enabled || !matchesScopePaths(ov, memberEnvPath)) return false;
        const dedupeKey = `${ov.title.trim()}::${ov.content.trim()}`;
        if (seenOverlayKeys.has(dedupeKey)) return false;
        seenOverlayKeys.add(dedupeKey);
        return true;
      });
      const memberWiki = mSnap.wikiConstraints.slice(0, 3);
      const memberMem = mSnap.topConstraints
        .filter((mem) => resolveEffectiveMemoryTier(mem) !== "deep")
        .slice(0, perMemberMemLimit);
      perMemberSummaryMap.set(member.dirName, memberOverlays.length);

      if (
        memberOverlays.length === 0 &&
        memberWiki.length === 0 &&
        memberMem.length === 0
      ) {
        continue;
      }

      const lines = [
        "",
        `### Member Rules & Constraints: [${member.dirName}] (${member.memberDisplayName})`,
      ];
      for (const ov of memberOverlays) {
        lines.push(`- **[${member.dirName} | P${ov.priority}] ${ov.title}**: ${ov.content}`);
        appliedOverlays.push(ov);
      }
      for (const wc of memberWiki) {
        lines.push(`- **[${member.dirName}] Wiki · ${wc.title}** (\`${wc.id}\`): ${wc.snippet}`);
      }
      for (const mem of memberMem) {
        lines.push(formatMemoryInjectionLine(mem, member.dirName));
      }
      primaryRenderedSections.push({
        dirName: member.dirName,
        text: lines.join("\n"),
      });
    }

    const wsOverlays = snap.overlays.filter(
      (ov) => ov.enabled && matchesScopePaths(ov, args.environmentPath),
    );
    const wsChunks: string[] = [];
    if (wsOverlays.length > 0) {
      const lines = ["", "### Workspace Rule Overlays"];
      for (const ov of wsOverlays) {
        lines.push(`- **[P${ov.priority}] ${ov.title}**: ${ov.content}`);
        appliedOverlays.push(ov);
      }
      wsChunks.push(lines.join("\n"));
    }
    if (snap.wikiConstraints.length > 0) {
      const lines = [
        "",
        "### Workspace Binding Wiki Constraints (use `evolve_wiki(action: \"read\", pageId)` for full text)",
      ];
      for (const c of snap.wikiConstraints.slice(0, 4)) {
        lines.push(`- **${c.title}** (\`${c.id}\`): ${c.snippet}`);
      }
      wsChunks.push(lines.join("\n"));
    }
    const wsMem = snap.topConstraints
      .filter((m) => resolveEffectiveMemoryTier(m) !== "deep")
      .slice(0, Math.max(1, args.maxMemories));
    if (wsMem.length > 0) {
      const lines = ["", "### Workspace Working Memory Highlights"];
      for (const m of wsMem) {
        lines.push(formatMemoryInjectionLine(m));
      }
      wsChunks.push(lines.join("\n"));
    }
    if (snap.openSessions.length > 0) {
      const lines = ["", "### Open Topic Workflow Sessions"];
      for (const s of snap.openSessions) {
        lines.push(
          `- \`${s.id}\`: ${s.objective}${s.continuationAction ? ` (next: ${s.continuationAction})` : ""}`,
        );
      }
      wsChunks.push(lines.join("\n"));
    }

    const hasPrimary = primaryRenderedSections.length > 0;
    const hasWorkspace = wsChunks.length > 0;
    const primaryBudget =
      hasPrimary && hasWorkspace
        ? Math.floor(remainingBudget * 0.7)
        : hasPrimary
          ? remainingBudget
          : 0;
    const workspaceBudget = Math.max(0, remainingBudget - primaryBudget);

    let primaryBody = "";
    if (hasPrimary && primaryBudget > 100) {
      const fairShare = Math.max(
        320,
        Math.floor(primaryBudget / primaryRenderedSections.length),
      );
      const boundedSections = primaryRenderedSections.map((sec) => {
        if (sec.text.length <= fairShare) return sec.text;
        return `${sec.text.slice(0, Math.max(120, fairShare - 36))}\n... (${sec.dirName} truncated to budget)`;
      });
      primaryBody = fitChunksToBudget(boundedSections, primaryBudget);
    }

    // Any leftover budget under remainingBudget can be safely used by workspace chunks
    const remainingForWs = Math.max(
      workspaceBudget,
      remainingBudget - primaryBody.length - 1,
    );
    const workspaceBody =
      hasWorkspace && remainingForWs > 100
        ? fitChunksToBudget(wsChunks, remainingForWs)
        : "";

    const parts = [headerText, primaryBody, workspaceBody].filter(
      (part) => part.length > 0,
    );
    const memberInjectionSummary: FederatedMemberSummaryDto[] = federated
      .filter((m) => m.effectiveRole !== "muted")
      .map((m) => ({
        dirName: m.dirName,
        memberProjectKey: m.memberProjectKey,
        memberDisplayName: m.memberDisplayName,
        effectiveRole: m.effectiveRole,
        enabled: m.enabled,
        injectedOverlayCount: perMemberSummaryMap.get(m.dirName) ?? 0,
      }));

    return {
      instructions: parts.join("\n").slice(0, maxBudget),
      appliedOverlays,
      memberInjectionSummary,
    };
  }

  const aliasTrimmed = args.worktreeAlias?.trim() || null;
  const branchTrimmed = args.branchName?.trim() || null;
  const activeWorktreeLabel =
    aliasTrimmed && branchTrimmed && aliasTrimmed !== branchTrimmed
      ? `${aliasTrimmed} · ${branchTrimmed}`
      : aliasTrimmed ?? branchTrimmed ?? "HEAD";
  headerLines.push(
    `- Recognized Project: \`${snap.displayName}\` (\`projectKey=${snap.projectKey}\`, shared across all ${Math.max(1, snap.worktrees.length)} observed worktree(s)).`,
    `- Active Worktree: \`${activeWorktreeLabel}\`${args.environmentPath ? ` @ \`${args.environmentPath}\`` : ""}.`,
    `- Available Tools: \`evolve_recall\`, \`evolve_record\`, \`evolve_wiki\`, \`evolve_session\`, \`evolve_code\`, \`evolve_closeout\`.`,
  );

  const chunks: string[] = [headerLines.join("\n")];

  const activeOverlays = snap.overlays.filter(
    (ov) => ov.enabled && matchesScopePaths(ov, args.environmentPath),
  );
  if (activeOverlays.length > 0) {
    const lines = ["", "### Active Project Rule Overlays"];
    for (const ov of activeOverlays) {
      lines.push(`- **[P${ov.priority}] ${ov.title}**: ${ov.content}`);
    }
    chunks.push(lines.join("\n"));
  }

  if (snap.wikiConstraints.length > 0) {
    const lines = [
      "",
      "### Binding Wiki Constraints (use `evolve_wiki(action: \"read\", pageId)` for full text)",
    ];
    for (const c of snap.wikiConstraints.slice(0, 6)) {
      lines.push(`- **${c.title}** (\`${c.id}\`): ${c.snippet}`);
    }
    chunks.push(lines.join("\n"));
  }

  const memories = snap.topConstraints
    .filter((m) => resolveEffectiveMemoryTier(m) !== "deep")
    .slice(0, Math.max(1, args.maxMemories));
  if (memories.length > 0) {
    const lines = ["", "### Project Working Memory Highlights"];
    for (const m of memories) {
      lines.push(formatMemoryInjectionLine(m));
    }
    chunks.push(lines.join("\n"));
  }

  if (snap.openSessions.length > 0) {
    const lines = ["", "### Open Topic Workflow Sessions"];
    for (const s of snap.openSessions) {
      lines.push(
        `- \`${s.id}\`: ${s.objective}${s.continuationAction ? ` (next: ${s.continuationAction})` : ""}`,
      );
    }
    chunks.push(lines.join("\n"));
  }

  const assembled = fitChunksToBudget(chunks, maxBudget);

  return {
    instructions: assembled,
    appliedOverlays: activeOverlays,
    memberInjectionSummary: [],
  };
}

export function isInternalEvolveThread(
  ctx: Pick<PluginAgentConfigurationContext, "pluginMetadata">,
): boolean {
  return ctx.pluginMetadata?.evolveInternalRole === "closeout-extractor";
}
