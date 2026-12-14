import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  checkDuplicateCandidate,
  DEFAULT_MAX_CANDIDATES_PER_CLOSEOUT,
  type DedupComparableCandidate,
  isLowRiskAutoSettleEligible,
  isTaskInstructionOrEphemeralNoise,
  rankAndCapCandidates,
  shouldAllowAutomaticCloseout,
  sliceIncrementalMessages,
  stripTaskPromptWrappers,
  type ThreadHarvestWatermark,
} from "../lib/domain/candidate-dedup.ts";
import { paginatedMemoryList } from "../lib/domain/memory-helpers.ts";
import type {
  CandidateItemDto,
  CandidateKind,
  CaptureRecordDto,
  CloseoutMode,
  CloseoutTriggerPolicy,
} from "../lib/schemas/evolve.ts";
import type { createEvolveRepoStore } from "../server/db.ts";
import type {
  ConversationMessage,
  LlmClient,
} from "../vendor/self-evolving-workflow/dist/index.js";
import { commitExternalRootChanges } from "./external-root.ts";
import { readRuleOverlays, upsertRuleOverlay } from "./overlay-manager.ts";
import type { UpstreamCoreBundle } from "./upstream-loader.ts";

export interface ExtractedTranscript {
  readonly title: string | null;
  readonly messages: ConversationMessage[];
}

export interface DedupProjectScope {
  readonly projectKey: string;
  readonly evolveRoot: string;
}

const INTERROGATIVE_SENTENCE_PATTERN =
  /(?:[?？]\s*$|(?:怎么样|如何|是不是|可不可以|能不能|会不会|有没有|对不对|好不好|行不行|吗|么|呢|岂不是|还是说)(?:[?？。.!！\s]|$))/u;

const STRONG_CONSTRAINT_PATTERN =
  /(?:严禁|禁止|切勿|务必遵守|务必记住|必须遵守|永远不要|始终保持|不要把|不要在|不要使用|不要提交|约定[：:]|规则[：:]|规范[：:]|踩坑[：:]|教训[：:]|\bmust not\b|\bnever commit\b|\balways ensure\b|\bstrictly forbidden\b)/iu;

const IMPERATIVE_MUST_PATTERN = /必须/u;

export function isLikelyInterrogativeText(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return false;
  if (/[?？]/u.test(normalized)) return true;
  return INTERROGATIVE_SENTENCE_PATTERN.test(normalized);
}

export function extractDeclarativeRuleClauses(text: string): string[] {
  const cleaned = stripTaskPromptWrappers(text);
  if (!cleaned) return [];
  return cleaned
    .split(/[\r\n。!！；;]+/u)
    .map((part) => part.trim())
    .filter((part) => {
      if (part.length < 10 || part.length > 360) return false;
      if (isLikelyInterrogativeText(part)) return false;
      if (isTaskInstructionOrEphemeralNoise(part, "constraint")) return false;
      if (STRONG_CONSTRAINT_PATTERN.test(part)) return true;
      return (
        IMPERATIVE_MUST_PATTERN.test(part) &&
        !/(?:吗|么|呢|还是|岂不是|怎么)/u.test(part)
      );
    });
}

export function deterministicSignalsFromTranscript(
  messages: readonly ConversationMessage[],
  _dirtyFiles: readonly string[] = [],
): Array<{
  readonly kind: CandidateKind;
  readonly title: string;
  readonly content: string;
  readonly evidence: string;
}> {
  const candidates: Array<{
    readonly kind: CandidateKind;
    readonly title: string;
    readonly content: string;
    readonly evidence: string;
  }> = [];
  const seen = new Set<string>();

  for (const msg of messages) {
    if (msg.role !== "user") continue;
    const rawText = stripTaskPromptWrappers(msg.content).trim();
    if (rawText.length < 16 || rawText.length > 800) continue;

    // Split voice/multi-sentence dumps so an exploratory question with a trailing
    // "还是说必须..." or "不要只看..." does not pollute Pending Candidates.
    const clauses = extractDeclarativeRuleClauses(rawText);
    for (const clause of clauses) {
      if (candidates.length >= 12) break;
      const key = clause.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const compactTitle = clause.slice(0, 64) || "工作约束信号";
      candidates.push({
        kind: "constraint",
        title: compactTitle,
        content: clause,
        evidence: `Extracted deterministically from user message ${msg.id}`,
      });
    }
  }

  return candidates;
}

export function sanitizeMessagesForCloseoutHarvest(
  messages: readonly ConversationMessage[],
): ConversationMessage[] {
  const sanitized: ConversationMessage[] = [];
  for (const msg of messages) {
    if (msg.role === "user") {
      const cleaned = stripTaskPromptWrappers(msg.content).trim();
      if (!cleaned) continue;
      sanitized.push({
        ...msg,
        content: cleaned,
      });
      continue;
    }
    if (msg.content.trim()) {
      sanitized.push(msg);
    }
  }
  return sanitized;
}

/**
 * Collects existing memories, enabled Rule Overlays, and active Wiki pages across
 * the current project plus any federated member / Personal scopes for deduplication.
 */
export function collectKnowledgeComparables(args: {
  readonly upstream: UpstreamCoreBundle | null;
  readonly scopes: readonly DedupProjectScope[];
}): DedupComparableCandidate[] {
  const comparables: DedupComparableCandidate[] = [];
  const seenRoots = new Set<string>();

  for (const scope of args.scopes) {
    if (!scope.evolveRoot || seenRoots.has(scope.evolveRoot)) continue;
    seenRoots.add(scope.evolveRoot);
    if (!existsSync(scope.evolveRoot)) continue;

    if (args.upstream) {
      const memDbPath = args.upstream.memory.defaultMemoryDbPath(scope.evolveRoot);
      if (existsSync(memDbPath)) {
        const mem = new args.upstream.memory.MemoryStore(memDbPath, {
          readOnly: true,
        });
        try {
          for (const r of paginatedMemoryList(mem, {
            status: "active",
            tier: "all",
          })) {
            comparables.push({
              id: r.id,
              threadId: null,
              kind: r.type,
              content: r.content,
              evidence: null,
            });
          }
        } finally {
          mem.close();
        }
      }

      try {
        const pages = args.upstream.wiki.readWikiPages(scope.evolveRoot, false);
        for (const page of pages) {
          const summaryBody = (page.snippet || page.body || "")
            .replace(/\s+/gu, " ")
            .trim()
            .slice(0, 600);
          const text = page.title
            ? summaryBody && !summaryBody.startsWith(page.title)
              ? `${page.title}: ${summaryBody}`
              : summaryBody || page.title
            : summaryBody;
          if (!text) continue;
          comparables.push({
            id: `wiki:${page.id}`,
            threadId: null,
            kind: page.type === "constraint" ? "constraint" : "wiki",
            content: text,
            evidence: null,
          });
        }
      } catch {
        // Ignore missing/uninitialized wiki directory.
      }
    }

    for (const overlay of readRuleOverlays(scope.evolveRoot)) {
      if (!overlay.enabled) continue;
      const overlayText = overlay.title
        ? `${overlay.title}: ${overlay.content}`
        : overlay.content;
      comparables.push({
        id: `overlay:${overlay.id}`,
        threadId: null,
        kind: "rule_overlay",
        content: overlayText,
        evidence: null,
      });
    }
  }

  return comparables;
}

export async function readThreadTranscriptViaSdk(
  bb: BbPluginApi,
  threadId: string,
): Promise<ExtractedTranscript> {
  const thread = await bb.sdk.threads.get({ threadId });
  const messages: ConversationMessage[] = [];

  try {
    const outline = await bb.sdk.threads.conversationOutline({ threadId });
    for (let i = 0; i < outline.items.length; i += 1) {
      const item = outline.items[i];
      if (!item?.preview.trim()) continue;
      messages.push({
        id: item.id,
        role: item.role,
        timestamp: Date.now() - (outline.items.length - i) * 1000,
        content: item.preview,
      });
    }
  } catch {
    // Fallback if outline isn't available yet
  }

  try {
    const lastOutput = await bb.sdk.threads.output({ threadId });
    const text = lastOutput.output?.trim();
    if (text) {
      const last = messages.at(-1);
      if (last?.role !== "assistant" || text.length > last.content.length) {
        if (last?.role === "assistant") {
          messages[messages.length - 1] = {
            ...last,
            content: text,
          };
        } else {
          messages.push({
            id: `out_${Date.now()}`,
            role: "assistant",
            timestamp: Date.now(),
            content: text,
          });
        }
      }
    }
  } catch {
    // Ignore missing output
  }

  return {
    title: thread.title ?? null,
    messages,
  };
}

/**
 * Bridges upstream `LlmClient` directly into a hidden isolated BB thread
 * so closeout harvest runs via the user's configured BB provider & model
 * without requiring separate API keys.
 */
export function createBbHiddenThreadLlmClient(args: {
  readonly bb: BbPluginApi;
  readonly projectId: string;
  readonly environmentId: string | null;
  readonly providerId?: string | null;
  readonly model?: string | null;
  readonly reasoningLevel?: string | null;
  readonly timeoutMs?: number;
}): LlmClient {
  return {
    async chat(params) {
      const prompt = [
        "[System Instructions]",
        params.system,
        "",
        "[Task]",
        params.prompt,
      ].join("\n");

      const spawnWithMode = (permissionMode: "full" | "accept-edits") =>
        args.bb.sdk.threads.spawn({
          projectId: args.projectId,
          environment: args.environmentId
            ? { type: "reuse", environmentId: args.environmentId }
            : { type: "project-default" },
          ...(args.providerId ? { providerId: args.providerId } : {}),
          ...(args.model ? { model: args.model } : {}),
          ...(args.reasoningLevel ? { reasoningLevel: args.reasoningLevel } : {}),
          title: `Evolve Closeout (${params.label ?? "harvest"})`,
          visibility: "hidden",
          parentNotifications: "off",
          permissionMode,
          pluginMetadata: {
            evolveInternalRole: "closeout-extractor",
          },
          prompt,
        });

      const preferredMode =
        args.providerId === "pi" ? "full" : "accept-edits";
      const spawnCloseoutThread = async () => {
        try {
          return await spawnWithMode(preferredMode);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (
            preferredMode !== "full" &&
            /only supports full permission mode/i.test(message)
          ) {
            return await spawnWithMode("full");
          }
          throw err;
        }
      };
      const spawned = await spawnCloseoutThread();

      try {
        await args.bb.sdk.threads.wait({
          threadId: spawned.id,
          status: "idle",
          timeoutMs: args.timeoutMs ?? 90_000,
        });
        const output = await args.bb.sdk.threads.output({
          threadId: spawned.id,
        });
        return output.output ?? "[]";
      } finally {
        await args.bb.sdk.threads
          .archive({ threadId: spawned.id })
          .catch(() => {});
      }
    },
  };
}

function mapUpstreamCandidateKind(
  kind: string | undefined,
): CandidateKind {
  if (kind === "constraint") return "constraint";
  if (kind === "workflow_issue") return "workflow_issue";
  // Upstream closeout-protocol: deterministic_check belongs in code/lint/tests/hooks,
  // not automatically stuffed into prompt Rule Overlays.
  if (kind === "deterministic_check") return "deterministic_check";
  return "decision";
}

function buildGovernedWikiEntryId(title: string, seed: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 36);
  const hash = createHash("sha256").update(`${title}:${seed}`).digest("hex").slice(0, 8);
  return ascii ? `entries/${ascii}-${hash}` : `entries/entry-${hash}`;
}

function formatMemoryContentFromCandidate(title: string, content: string): string {
  const cleanTitle = title.trim();
  const cleanContent = content.trim();
  if (!cleanTitle || cleanTitle === cleanContent) return cleanContent;
  const normalizedTitle = cleanTitle.replace(/[\s….,;:!?，。；：！？]+$/gu, "");
  if (
    normalizedTitle.length >= 6 &&
    cleanContent.toLowerCase().startsWith(normalizedTitle.toLowerCase())
  ) {
    return cleanContent;
  }
  return `${cleanTitle}: ${cleanContent}`;
}

export function inferSuggestedTargetProjectKey(args: {
  readonly title: string;
  readonly content: string;
  readonly memberDirToProjectKey?: ReadonlyMap<string, string>;
  readonly dirtyFilesByMember?: ReadonlyMap<string, number>;
}): string | null {
  const dirMap = args.memberDirToProjectKey;
  if (!dirMap || dirMap.size === 0) return null;

  const combined = `${args.title}\n${args.content}`.toLowerCase();
  const matchedKeys = new Set<string>();
  for (const [dirName, projectKey] of dirMap.entries()) {
    const escaped = dirName
      .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
      .toLowerCase();
    const pattern = new RegExp(
      `(?:^|[^a-z0-9_-])${escaped}(?:$|[^a-z0-9_-])`,
      "u",
    );
    if (pattern.test(combined)) {
      matchedKeys.add(projectKey);
    }
  }
  if (matchedKeys.size === 1) {
    return [...matchedKeys][0] ?? null;
  }

  if (args.dirtyFilesByMember && args.dirtyFilesByMember.size === 1) {
    const [onlyDir] = [...args.dirtyFilesByMember.keys()];
    if (onlyDir) {
      return dirMap.get(onlyDir) ?? null;
    }
  }
  return null;
}

export async function runCloseoutCapturePipeline(args: {
  readonly bb: BbPluginApi;
  readonly store: ReturnType<typeof createEvolveRepoStore>;
  readonly upstream: UpstreamCoreBundle | null;
  readonly projectKey: string;
  readonly evolveRoot: string;
  readonly bbProjectId: string | null;
  readonly environmentId: string | null;
  readonly worktreeKey: string | null;
  readonly worktreeDirtyFiles: readonly string[];
  readonly memberDirToProjectKey?: ReadonlyMap<string, string>;
  readonly dirtyFilesByMember?: ReadonlyMap<string, number>;
  readonly extraDedupScopes?: readonly DedupProjectScope[];
  readonly routableTargetRoots?: ReadonlyMap<string, string>;
  readonly isEphemeralWorkspace?: boolean;
  readonly isEphemeralPlainWorkspace?: boolean;
  readonly ignoreEphemeralWorkspaces?: boolean;
  readonly autoRouteTempWorkspaceCandidates?: boolean;
  readonly threadId: string;
  readonly trigger: CaptureRecordDto["trigger"];
  readonly closeoutMode: CloseoutMode;
  readonly closeoutTriggerPolicy?: CloseoutTriggerPolicy;
  readonly autoCaptureOnIdle?: boolean;
  readonly autoSettleLowRiskMemories?: boolean;
  readonly batchCompareOnCloseout?: boolean;
  readonly autoConsolidateOnWrite?: boolean;
  readonly maxCandidatesPerCloseout?: number;
  readonly extractorProviderId: string | null;
  readonly extractorModel: string | null;
  readonly extractorReasoningLevel?: string | null;
  readonly forceModel?: boolean;
}): Promise<{
  readonly capture: CaptureRecordDto;
  readonly candidates: CandidateItemDto[];
  readonly autoSettledCount: number;
  readonly routedTargetProjectKeys?: string[];
} | null> {
  const transcript = await readThreadTranscriptViaSdk(args.bb, args.threadId);
  const now = Date.now();
  const dirtyCount = args.worktreeDirtyFiles.length;
  const binding = args.store.getThreadBinding(args.threadId);
  const watermark: ThreadHarvestWatermark | null = binding
    ? {
        lastHarvestedMessageId: binding.lastHarvestedMessageId,
        lastHarvestedMessageCount: binding.lastHarvestedMessageCount,
        lastHarvestedAt: binding.lastHarvestedAt,
      }
    : null;

  const incrementalMessages = sliceIncrementalMessages(
    transcript.messages,
    watermark,
  );
  const gate = shouldAllowAutomaticCloseout({
    trigger: args.trigger,
    forceModel: args.forceModel,
    triggerPolicy: args.closeoutTriggerPolicy ?? "terminal_only",
    autoCaptureOnIdle: args.autoCaptureOnIdle ?? false,
    watermark,
    newMessageCount: incrementalMessages.length,
    ignoreEphemeralWorkspaces: args.ignoreEphemeralWorkspaces,
    isEphemeralPlainWorkspace: args.isEphemeralPlainWorkspace,
    now,
  });
  if (!gate.allow) {
    return null;
  }

  const isManual = Boolean(args.forceModel || args.trigger === "manual");
  const rawMessagesToAnalyze =
    incrementalMessages.length >= 2
      ? incrementalMessages
      : isManual && !watermark?.lastHarvestedAt
        ? transcript.messages.slice(-40)
        : incrementalMessages;
  const messagesToAnalyze = sanitizeMessagesForCloseoutHarvest(rawMessagesToAnalyze);

  // Build federated semantic dedup corpus across current project, member repos, Personal,
  // active memories, enabled Rule Overlays, and active Wiki pages.
  const allScopes: DedupProjectScope[] = [
    { projectKey: args.projectKey, evolveRoot: args.evolveRoot },
    ...(args.extraDedupScopes ?? []),
  ];
  const dedupProjectKeys = Array.from(
    new Set(allScopes.map((s) => s.projectKey).filter(Boolean)),
  );
  const dedupCorpus: DedupComparableCandidate[] = [];
  for (const scopeKey of dedupProjectKeys) {
    const limit = scopeKey === args.projectKey ? 500 : 200;
    for (const c of args.store.listCandidatesForDedup(scopeKey, limit)) {
      dedupCorpus.push({
        id: c.id,
        threadId: c.threadId,
        kind: c.kind,
        content: c.content,
        evidence: c.evidence,
      });
    }
  }
  dedupCorpus.push(
    ...collectKnowledgeComparables({
      upstream: args.upstream,
      scopes: allScopes,
    }),
  );

  interface StagedProposal extends DedupComparableCandidate {
    readonly id: string;
    readonly source: CandidateItemDto["source"];
    readonly kind: CandidateKind;
    readonly title: string;
    readonly hasWikiRelation: boolean;
  }

  const staged: StagedProposal[] = [];

  const detSignals = deterministicSignalsFromTranscript(
    rawMessagesToAnalyze,
    args.worktreeDirtyFiles,
  );
  for (const sig of detSignals) {
    staged.push({
      id: `cand_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      threadId: args.threadId,
      source: "deterministic",
      kind: sig.kind,
      title: sig.title,
      content: sig.content,
      evidence: sig.evidence,
      hasWikiRelation: false,
    });
  }

  let extractedWithModel = false;
  const shouldRunModel =
    args.forceModel ||
    args.closeoutMode === "always_model" ||
    (args.closeoutMode === "threshold_model" &&
      (args.trigger === "thread.archived"
        ? messagesToAnalyze.length >= 2
        : dirtyCount >= 2 || messagesToAnalyze.length >= 6));

  if (
    shouldRunModel &&
    args.upstream?.closeout &&
    args.bbProjectId &&
    messagesToAnalyze.length >= 2 &&
    existsSync(args.evolveRoot)
  ) {
    try {
      const wiki = new args.upstream.wiki.Wiki(args.evolveRoot);
      const llm = createBbHiddenThreadLlmClient({
        bb: args.bb,
        projectId: args.bbProjectId,
        environmentId: args.environmentId,
        providerId: args.extractorProviderId,
        model: args.extractorModel,
        reasoningLevel: args.extractorReasoningLevel ?? null,
      });

      const harvest = await args.upstream.closeout.harvestConversation(
        wiki,
        args.projectKey,
        {
          host: "bb",
          session: args.threadId,
          messages: messagesToAnalyze,
        },
        () => llm,
        {
          batchCompare: args.batchCompareOnCloseout ?? true,
        },
      );
      extractedWithModel = true;

      for (const upstreamCand of harvest.candidates) {
        const mappedKind = mapUpstreamCandidateKind(upstreamCand.candidate_kind);
        if (isTaskInstructionOrEphemeralNoise(upstreamCand.content, mappedKind)) {
          continue;
        }
        const candTitle =
          upstreamCand.content.split(/[\n。!?]/u)[0]?.slice(0, 72) ||
          "Closeout 候选记忆";
        const hasWikiRelation = Boolean(
          upstreamCand.matched_entry ||
            (upstreamCand.related_entries &&
              upstreamCand.related_entries.length > 0),
        );
        const relationTags: string[] = [];
        if (upstreamCand.matched_entry) {
          relationTags.push(`[wiki:match=${upstreamCand.matched_entry}]`);
        }
        for (const rel of upstreamCand.related_entries ?? []) {
          if (rel.relation === "conflict" || rel.relation === "overlap") {
            relationTags.push(`[wiki:${rel.relation}=${rel.id}]`);
          }
        }
        const evidenceParts = [
          ...upstreamCand.sources,
          ...relationTags,
        ].filter(Boolean);
        staged.push({
          id: `hc_${harvest.id}_${upstreamCand.id}`,
          threadId: args.threadId,
          source: "upstream-harvest",
          kind: mappedKind,
          title: candTitle,
          content: upstreamCand.content,
          evidence: evidenceParts.join(", ") || null,
          hasWikiRelation,
        });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      args.bb.log.warn(
        `Evolve model closeout harvest skipped or failed (${args.threadId}): ${msg}`,
      );
    }
  }

  // Filter against historical federated corpus (pending + resolved + memories + wiki + overlays),
  // dedup within the same batch, then rank & cap.
  const freshProposals: StagedProposal[] = [];
  for (const proposal of staged) {
    if (isTaskInstructionOrEphemeralNoise(proposal.content, proposal.kind)) {
      continue;
    }
    if (
      args.store.hasMatchingCandidate({
        projectKey: args.projectKey,
        kind: proposal.kind,
        content: proposal.content,
        threadId: args.threadId,
      })
    ) {
      continue;
    }
    const dup = checkDuplicateCandidate(proposal, dedupCorpus);
    if (dup.duplicate) continue;
    const batchDup = checkDuplicateCandidate(proposal, freshProposals);
    if (batchDup.duplicate) continue;
    freshProposals.push(proposal);
  }

  const capped = rankAndCapCandidates(
    freshProposals,
    args.maxCandidatesPerCloseout ?? DEFAULT_MAX_CANDIDATES_PER_CLOSEOUT,
  );

  const createdCandidates: CandidateItemDto[] = [];
  const routedTargetSet = new Set<string>();
  let autoSettledCount = 0;
  const autoSettleEnabled = Boolean(args.autoSettleLowRiskMemories);
  const autoRouteEnabled = args.autoRouteTempWorkspaceCandidates ?? true;
  const isEphemeral = Boolean(args.isEphemeralWorkspace);
  let autoMemStore: InstanceType<UpstreamCoreBundle["memory"]["MemoryStore"]> | null =
    null;

  try {
    for (const item of capped) {
      const suggestedTargetProjectKey = inferSuggestedTargetProjectKey({
        title: item.title,
        content: item.content,
        memberDirToProjectKey: args.memberDirToProjectKey,
        dirtyFilesByMember: args.dirtyFilesByMember,
      });

      const canRouteDirectly =
        autoRouteEnabled &&
        Boolean(suggestedTargetProjectKey) &&
        suggestedTargetProjectKey !== args.projectKey &&
        Boolean(
          suggestedTargetProjectKey &&
            args.routableTargetRoots?.has(suggestedTargetProjectKey),
        );

      const effectiveProjectKey =
        canRouteDirectly && suggestedTargetProjectKey
          ? suggestedTargetProjectKey
          : args.projectKey;

      // Never leave low-priority unrouted chatter inside transient `draft-*` workspaces.
      if (
        isEphemeral &&
        !canRouteDirectly &&
        (item.kind === "decision" || item.kind === "fact" || item.kind === "preference")
      ) {
        continue;
      }

      if (
        effectiveProjectKey !== args.projectKey &&
        args.store.hasMatchingCandidate({
          projectKey: effectiveProjectKey,
          kind: item.kind,
          content: item.content,
          threadId: args.threadId,
        })
      ) {
        continue;
      }

      const canAutoSettle =
        autoSettleEnabled &&
        args.upstream !== null &&
        effectiveProjectKey === args.projectKey &&
        existsSync(args.evolveRoot) &&
        isLowRiskAutoSettleEligible({
          kind: item.kind,
          hasWikiRelation: item.hasWikiRelation,
          content: item.content,
          isEphemeralWorkspace: isEphemeral,
        });

      const routedEvidence = canRouteDirectly
        ? [item.evidence, `[routed_from:${args.projectKey}]`]
            .filter(Boolean)
            .join(", ")
        : item.evidence;

      if (canAutoSettle && args.upstream) {
        if (!autoMemStore) {
          const dbPath = args.upstream.memory.defaultMemoryDbPath(args.evolveRoot);
          autoMemStore = new args.upstream.memory.MemoryStore(dbPath);
        }
        const formatted = formatMemoryContentFromCandidate(
          item.title,
          item.content,
        );
        const existingClusters =
          typeof autoMemStore.listClusters === "function"
            ? autoMemStore.listClusters("active")
            : [];
        const classified =
          args.upstream.memoryConsolidate?.classifyMemoryDynamic(
            {
              content: formatted,
              scene: "bb-closeout-auto",
              type: item.kind,
            },
            existingClusters,
          );
        await autoMemStore.put({
          content: formatted,
          type: item.kind,
          scene: "bb-closeout-auto",
          session: args.threadId,
          priority: 5,
          ...(classified
            ? { topic: classified.topic, tags: classified.tags }
            : {}),
        });
        const settled: CandidateItemDto = {
          id: item.id,
          projectKey: args.projectKey,
          worktreeKey: args.worktreeKey,
          threadId: args.threadId,
          source: item.source,
          kind: item.kind,
          title: item.title,
          content: item.content,
          evidence: item.evidence,
          suggestedTargetProjectKey,
          status: "approved_memory",
          createdAt: now,
          resolvedAt: now,
        };
        args.store.insertCandidate(settled);
        autoSettledCount += 1;
        continue;
      }

      const cand: CandidateItemDto = {
        id: item.id,
        projectKey: effectiveProjectKey,
        worktreeKey: effectiveProjectKey === args.projectKey ? args.worktreeKey : null,
        threadId: args.threadId,
        source: item.source,
        kind: item.kind,
        title: item.title,
        content: item.content,
        evidence: routedEvidence || null,
        suggestedTargetProjectKey: canRouteDirectly ? null : suggestedTargetProjectKey,
        status: "pending",
        createdAt: now,
        resolvedAt: null,
      };
      args.store.insertCandidate(cand);
      createdCandidates.push(cand);
      if (canRouteDirectly) {
        routedTargetSet.add(effectiveProjectKey);
      }
    }
  } finally {
    if (autoMemStore) {
      if (
        autoSettledCount > 0 &&
        (args.autoConsolidateOnWrite ?? true) &&
        args.upstream?.memoryConsolidate
      ) {
        try {
          await args.upstream.memoryConsolidate.maybeAutoConsolidate(
            autoMemStore,
            {
              telemetryRoot: args.evolveRoot,
              scope: "project",
              throttleKey: `${args.evolveRoot}:project`,
            },
          );
        } catch {
          // Best-effort online consolidation; ignore throttle/non-fatal warnings.
        }
      }
      autoMemStore.close();
    }
  }

  // Advance per-thread harvest watermark so processed messages are never re-harvested.
  const latestMsgId = transcript.messages.at(-1)?.id ?? watermark?.lastHarvestedMessageId ?? null;
  args.store.updateThreadHarvestWatermark({
    threadId: args.threadId,
    projectKey: args.projectKey,
    worktreeKey: args.worktreeKey,
    lastHarvestedMessageId: latestMsgId,
    lastHarvestedMessageCount: transcript.messages.length,
    lastHarvestedAt: now,
  });

  const summaryParts = [
    `增量 ${messagesToAnalyze.length}/${transcript.messages.length} 条消息`,
    ...(dirtyCount > 0 ? [`${dirtyCount} 个脏文件`] : []),
    extractedWithModel ? "终态模型提炼" : "轻量确定性捕获",
    ...(autoSettledCount > 0 ? [`自动沉淀 ${autoSettledCount} 条记忆`] : []),
    ...(routedTargetSet.size > 0
      ? [`自动归巢 ${routedTargetSet.size} 个目标仓`]
      : []),
  ];

  const capture: CaptureRecordDto = {
    id: `cap_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    projectKey: args.projectKey,
    worktreeKey: args.worktreeKey,
    threadId: args.threadId,
    threadTitle: transcript.title,
    trigger: args.trigger,
    dirtyFilesCount: dirtyCount,
    summary: summaryParts.join(" · "),
    extractedWithModel,
    candidateCount: createdCandidates.length,
    createdAt: now,
  };
  args.store.insertCapture(capture);

  return {
    capture,
    candidates: createdCandidates,
    autoSettledCount,
    routedTargetProjectKeys: Array.from(routedTargetSet),
  };
}

export async function resolveCandidateAction(args: {
  readonly store: ReturnType<typeof createEvolveRepoStore>;
  readonly upstream: UpstreamCoreBundle;
  readonly candidateId: string;
  readonly evolveRoot: string;
  readonly projectKey: string;
  readonly action:
    | "approve_memory"
    | "promote_overlay"
    | "promote_wiki"
    | "reject";
  readonly overrideTitle?: string;
  readonly overrideContent?: string;
  readonly autoConsolidateOnWrite?: boolean;
}): Promise<CandidateItemDto> {
  const existing = args.store.getCandidate(args.candidateId);
  if (!existing) {
    throw new Error(`Candidate not found: ${args.candidateId}`);
  }
  const title = args.overrideTitle?.trim() || existing.title;
  const content = args.overrideContent?.trim() || existing.content;
  const now = Date.now();

  if (args.action === "approve_memory") {
    const dbPath = args.upstream.memory.defaultMemoryDbPath(args.evolveRoot);
    const mem = new args.upstream.memory.MemoryStore(dbPath);
    try {
      const formatted = formatMemoryContentFromCandidate(title, content);
      const existingClusters =
        typeof mem.listClusters === "function"
          ? mem.listClusters("active")
          : [];
      const classified =
        args.upstream.memoryConsolidate?.classifyMemoryDynamic(
          {
            content: formatted,
            scene: "bb-closeout",
            type: existing.kind,
          },
          existingClusters,
        );
      await mem.put({
        content: formatted,
        type: existing.kind,
        scene: "bb-closeout",
        session: existing.threadId ?? args.projectKey,
        priority: existing.kind === "constraint" || existing.kind === "pitfall" ? 9 : 6,
        ...(classified
          ? { topic: classified.topic, tags: classified.tags }
          : {}),
      });
      if (
        (args.autoConsolidateOnWrite ?? true) &&
        args.upstream.memoryConsolidate
      ) {
        try {
          await args.upstream.memoryConsolidate.maybeAutoConsolidate(mem, {
            telemetryRoot: args.evolveRoot,
            scope: "project",
            throttleKey: `${args.evolveRoot}:project`,
          });
        } catch {
          // Best-effort online consolidation.
        }
      }
    } finally {
      mem.close();
    }
    args.store.updateCandidateStatus(existing.id, "approved_memory", now);
    return { ...existing, title, content, status: "approved_memory", resolvedAt: now };
  }

  if (args.action === "promote_overlay") {
    upsertRuleOverlay(args.evolveRoot, {
      title,
      content,
      enabled: true,
      priority: existing.kind === "constraint" ? 80 : 60,
      sourceCandidateId: existing.id,
    });
    args.store.updateCandidateStatus(existing.id, "promoted_overlay", now);
    return { ...existing, title, content, status: "promoted_overlay", resolvedAt: now };
  }

  if (args.action === "promote_wiki") {
    const wiki = new args.upstream.wiki.Wiki(args.evolveRoot);
    const mode = existing.kind === "constraint" ? "constraint" : "reference";
    const sources = existing.threadId
      ? [`thread:${existing.threadId}`, `candidate:${existing.id}`]
      : ["bb-closeout", `candidate:${existing.id}`];
    if (args.upstream.wikiChange) {
      const entryId = buildGovernedWikiEntryId(title, existing.id);
      const staged = args.upstream.wikiChange.proposeWikiChange(
        wiki,
        {
          operation: "create",
          entry: entryId,
          title,
          mode,
          body: content,
        },
        sources,
      );
      args.upstream.wikiChange.applyWikiChange(wiki, staged.id);
    } else if (args.upstream.kb) {
      const kbStore = new args.upstream.kb.KnowledgeStore([
        { scope: "project", wiki },
      ]);
      await kbStore.add(
        {
          kind: mode,
          title,
          content,
          sources,
        },
        { scope: "project", apply: true },
      );
    } else {
      throw new Error(
        "Upstream Wiki governance module is unavailable in the loaded self-evolving-workflow build.",
      );
    }
    commitExternalRootChanges(args.evolveRoot, `docs(wiki): promote candidate ${existing.id}`);
    args.store.updateCandidateStatus(existing.id, "promoted_wiki", now);
    return { ...existing, title, content, status: "promoted_wiki", resolvedAt: now };
  }

  args.store.updateCandidateStatus(existing.id, "rejected", now);
  return { ...existing, title, content, status: "rejected", resolvedAt: now };
}
