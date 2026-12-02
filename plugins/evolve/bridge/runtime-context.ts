import type { PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import type { RuleOverlayDto } from "../lib/schemas/evolve.ts";
import type { SyncProjectSnapshot } from "./sync-index-cache.ts";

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

export function buildEvolveDynamicInstructions(args: {
  readonly snapshot: SyncProjectSnapshot | null;
  readonly projectName: string | null;
  readonly environmentPath: string | null;
  readonly branchName: string | null;
  readonly budgetChars: number;
  readonly maxMemories: number;
}): {
  readonly instructions: string;
  readonly appliedOverlays: RuleOverlayDto[];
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
    };
  }

  headerLines.push(
    `- Recognized Project: \`${snap.displayName}\` (\`projectKey=${snap.projectKey}\`, shared across all ${Math.max(1, snap.worktrees.length)} observed worktree(s)).`,
    `- Active Worktree: \`${args.branchName ?? "HEAD"}\`${args.environmentPath ? ` @ \`${args.environmentPath}\`` : ""}.`,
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
    const lines = ["", "### Binding Wiki Constraints"];
    for (const c of snap.wikiConstraints.slice(0, 6)) {
      lines.push(`- **${c.title}** (\`${c.id}\`): ${c.snippet}`);
    }
    chunks.push(lines.join("\n"));
  }

  const memories = snap.topConstraints.slice(0, Math.max(1, args.maxMemories));
  if (memories.length > 0) {
    const lines = ["", "### Project Working Memory Highlights"];
    for (const m of memories) {
      lines.push(`- [${m.type}${m.priority >= 8 ? " | high" : ""}] ${m.content}`);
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

  let assembled = "";
  for (const chunk of chunks) {
    if (assembled.length + chunk.length + 1 <= maxBudget) {
      assembled = assembled ? `${assembled}\n${chunk}` : chunk;
    } else {
      const remaining = maxBudget - assembled.length - 48;
      if (remaining > 120) {
        assembled = `${assembled}\n${chunk.slice(0, remaining)}\n... (truncated to Evolve context budget)`;
      }
      break;
    }
  }

  return {
    instructions: assembled,
    appliedOverlays: activeOverlays,
  };
}

export function isInternalEvolveThread(
  ctx: Pick<PluginAgentConfigurationContext, "pluginMetadata">,
): boolean {
  return ctx.pluginMetadata?.evolveInternalRole === "closeout-extractor";
}
