import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  deterministicSignalsFromTranscript,
  sanitizeMessagesForCloseoutHarvest,
} from "../bridge/closeout-pipeline.ts";
import {
  checkDuplicateCandidate,
  computeTextSimilarity,
  IDLE_HARVEST_COOLDOWN_MS,
  isLowRiskAutoSettleEligible,
  isTaskInstructionOrEphemeralNoise,
  planPendingBacklogCleanup,
  rankAndCapCandidates,
  shouldAllowAutomaticCloseout,
  sliceIncrementalMessages,
  stripTaskPromptWrappers,
} from "../lib/domain/candidate-dedup.ts";
import { isEphemeralWorkspace } from "../lib/domain/project-activation.ts";
import type { CandidateItemDto } from "../lib/schemas/evolve.ts";
import { parseCandidateWikiRelations } from "../lib/ui/format.ts";
import {
  createEvolveRepoStore,
  EVOLVE_MIGRATIONS,
  type SqlDatabase,
} from "../server/db.ts";

describe("closeout anti-bloat, incremental watermark, and tiered auto-settle", () => {
  it("enforces terminal-only Closeout by default and throttles opt-in idle capture", () => {
    const idleBlocked = shouldAllowAutomaticCloseout({
      trigger: "thread.idle",
      triggerPolicy: "terminal_only",
      autoCaptureOnIdle: true,
      watermark: null,
      newMessageCount: 20,
    });
    assert.equal(idleBlocked.allow, false);
    assert.equal(idleBlocked.reason, "terminal-only-policy");

    const archivedAllowed = shouldAllowAutomaticCloseout({
      trigger: "thread.archived",
      triggerPolicy: "terminal_only",
      autoCaptureOnIdle: false,
      watermark: null,
      newMessageCount: 4,
    });
    assert.equal(archivedAllowed.allow, true);

    const archivedCaughtUp = shouldAllowAutomaticCloseout({
      trigger: "thread.archived",
      triggerPolicy: "terminal_only",
      autoCaptureOnIdle: false,
      watermark: {
        lastHarvestedMessageId: "m4",
        lastHarvestedMessageCount: 4,
        lastHarvestedAt: 1000,
      },
      newMessageCount: 0,
    });
    assert.equal(archivedCaughtUp.allow, false);

    const now = 1_000_000;
    const idleCooldown = shouldAllowAutomaticCloseout({
      trigger: "thread.idle",
      triggerPolicy: "idle_and_terminal",
      autoCaptureOnIdle: true,
      watermark: {
        lastHarvestedMessageId: "m4",
        lastHarvestedMessageCount: 4,
        lastHarvestedAt: now - 60_000,
      },
      newMessageCount: 10,
      now,
    });
    assert.equal(idleCooldown.allow, false);
    assert.equal(idleCooldown.reason, "idle-cooldown-active");

    const idleTooFew = shouldAllowAutomaticCloseout({
      trigger: "thread.idle",
      triggerPolicy: "idle_and_terminal",
      autoCaptureOnIdle: true,
      watermark: {
        lastHarvestedMessageId: "m4",
        lastHarvestedMessageCount: 4,
        lastHarvestedAt: now - IDLE_HARVEST_COOLDOWN_MS - 1000,
      },
      newMessageCount: 3,
      now,
    });
    assert.equal(idleTooFew.allow, false);

    const idleReady = shouldAllowAutomaticCloseout({
      trigger: "thread.idle",
      triggerPolicy: "idle_and_terminal",
      autoCaptureOnIdle: true,
      watermark: {
        lastHarvestedMessageId: "m4",
        lastHarvestedMessageCount: 4,
        lastHarvestedAt: now - IDLE_HARVEST_COOLDOWN_MS - 1000,
      },
      newMessageCount: 6,
      now,
    });
    assert.equal(idleReady.allow, true);
  });

  it("slices only unharvested messages after watermark and never emits dirty-snapshot noise", () => {
    const messages = [
      { id: "m1", role: "user", content: "hello" },
      { id: "m2", role: "assistant", content: "hi" },
      { id: "m3", role: "user", content: "step 2" },
      { id: "m4", role: "assistant", content: "done" },
    ];
    const sliced = sliceIncrementalMessages(messages, {
      lastHarvestedMessageId: "m2",
      lastHarvestedMessageCount: 2,
      lastHarvestedAt: 100,
    });
    assert.deepEqual(
      sliced.map((m) => m.id),
      ["m3", "m4"],
    );

    const empty = sliceIncrementalMessages(messages, {
      lastHarvestedMessageId: "m4",
      lastHarvestedMessageCount: 4,
      lastHarvestedAt: 200,
    });
    assert.equal(empty.length, 0);

    // Dirty files alone must NEVER produce Pending Candidates
    const det = deterministicSignalsFromTranscript(
      [{ id: "u1", role: "user", timestamp: 1, content: "帮我看一下构建日志" }],
      ["a.ts", "b.ts", "c.ts", "d.ts"],
    );
    assert.equal(det.length, 0);
  });

  it("catches CJK/English paraphrased duplicates, enforces caps, and gates tiered auto-settle", () => {
    const sim = computeTextSimilarity(
      "禁止把私有仓库或本地绝对路径提交到公开插件仓库中，提交前必须执行脱敏校验脚本",
      "严禁将私有仓库名称或本机绝对路径提交到公开插件仓库，每次提交前须运行脱敏校验脚本",
    );
    assert.equal(sim >= 0.56, true, `expected similarity >= 0.56, got ${sim}`);

    const dupCheck = checkDuplicateCandidate(
      {
        threadId: "thr_1",
        kind: "constraint",
        content:
          "严禁将私有仓库名称或本机绝对路径提交到公开插件仓库，每次提交前须运行脱敏校验脚本",
        evidence: "receipt:proj:conv-2#msg-42",
      },
      [
        {
          id: "prev_1",
          threadId: "thr_1",
          kind: "constraint",
          content:
            "禁止把私有仓库或本地绝对路径提交到公开插件仓库中，提交前必须执行脱敏校验脚本",
          evidence: "receipt:proj:conv-1#msg-42",
        },
      ],
    );
    assert.equal(dupCheck.duplicate, true);

    assert.equal(
      isLowRiskAutoSettleEligible({ kind: "decision", hasWikiRelation: false }),
      true,
    );
    assert.equal(
      isLowRiskAutoSettleEligible({ kind: "decision", hasWikiRelation: true }),
      false,
    );
    assert.equal(
      isLowRiskAutoSettleEligible({ kind: "constraint", hasWikiRelation: false }),
      false,
    );
    assert.equal(
      isLowRiskAutoSettleEligible({ kind: "rule_overlay", hasWikiRelation: false }),
      false,
    );
    assert.equal(
      isLowRiskAutoSettleEligible({ kind: "workflow_issue", hasWikiRelation: false }),
      false,
    );
    assert.equal(
      isLowRiskAutoSettleEligible({ kind: "deterministic_check", hasWikiRelation: false }),
      false,
    );
    assert.deepEqual(
      parseCandidateWikiRelations(
        "receipt:proj:conv#m1, [wiki:conflict=entries/auth-rule], [wiki:overlap=entries/api-style]",
      ),
      [
        { relation: "conflict", entryId: "entries/auth-rule" },
        { relation: "overlap", entryId: "entries/api-style" },
      ],
    );

    const capped = rankAndCapCandidates(
      [
        { threadId: "t1", kind: "fact", content: "工作区涉及 5 个文件", evidence: "Worktree dirty snapshot (5 files)" },
        { threadId: "t1", kind: "decision", content: "决策一：采用 SQLite WAL 事务保障读写并发", evidence: null },
        { threadId: "t1", kind: "decision", content: "决策二：前端列表改为虚拟滚动避免卡顿", evidence: null },
        { threadId: "t1", kind: "constraint", content: "强约束：所有 RPC 接口必须经过 Zod 参数校验", evidence: null },
        { threadId: "t1", kind: "rule_overlay", content: "规则：同步镜像脚本必须保持零漂移", evidence: null },
        { threadId: "t1", kind: "workflow_issue", content: "流程缺陷：构建阶段未校验外置目录权限", evidence: null },
        { threadId: "t1", kind: "decision", content: "决策三：超时重试采用指数退避策略", evidence: null },
      ],
      4,
    );
    assert.equal(capped.length, 4);
    assert.equal(capped[0]?.kind, "constraint");
    assert.equal(capped[1]?.kind, "rule_overlay");
    assert.equal(capped[2]?.kind, "workflow_issue");
  });

  it("plans backlog cleanup accurately and persists thread harvest watermarks in SQLite", () => {
    const mk = (
      id: string,
      overrides: Partial<CandidateItemDto>,
    ): CandidateItemDto => ({
      id,
      projectKey: "acme-app-1",
      worktreeKey: null,
      threadId: "thr_idle_only",
      source: "upstream-harvest",
      kind: "decision",
      title: id,
      content: `默认内容 ${id}`,
      evidence: null,
      suggestedTargetProjectKey: null,
      status: "pending",
      createdAt: 1000,
      resolvedAt: null,
      ...overrides,
    });

    const pending: CandidateItemDto[] = [
      mk("c_dirty", {
        kind: "fact",
        content: "本轮对话在工作区涉及 4 个文件变更，包括: a.ts",
        evidence: "Worktree dirty snapshot (4 files)",
      }),
      mk("c_idle", {
        threadId: "thr_idle_only",
        content: "临时草稿决策：暂未归档的会话中间结论",
      }),
      mk("c_arch_1", {
        threadId: "thr_archived_1",
        kind: "constraint",
        content: "构建产物发布前必须通过公开仓库脱敏检查与类型校验",
        createdAt: 200_000,
      }),
      mk("c_arch_dup", {
        threadId: "thr_archived_1",
        kind: "constraint",
        content: "构建产物在发布前必须执行公开仓库脱敏检查与类型校验",
        createdAt: 199_000,
      }),
    ];

    const clearIdlePlan = planPendingBacklogCleanup({
      pending: [
        ...pending,
        mk("c_pre_archive_idle", {
          threadId: "thr_archived_1",
          kind: "decision",
          content: "归档前几小时 thread.idle 产生的中间过程草稿",
          createdAt: 1000,
        }),
      ],
      mode: "clear_idle",
      archivedAtByThreadId: new Map([["thr_archived_1", 200_000]]),
    });
    assert.deepEqual(clearIdlePlan.keepIds, ["c_arch_1"]);
    assert.equal(clearIdlePlan.dirtySnapshotCount, 1);
    assert.equal(clearIdlePlan.idleNoiseCount, 2);
    assert.equal(clearIdlePlan.duplicateCount, 1);

    const tempRoot = mkdtempSync(path.join(tmpdir(), "evolve-watermark-"));
    try {
      const db = new DatabaseSync(path.join(tempRoot, "evolve.db"));
      for (const stmt of EVOLVE_MIGRATIONS) db.exec(stmt);
      const store = createEvolveRepoStore(db as unknown as SqlDatabase);
      store.updateThreadHarvestWatermark({
        threadId: "thr_w1",
        projectKey: "acme-app-1",
        lastHarvestedMessageId: "msg_12",
        lastHarvestedMessageCount: 12,
        lastHarvestedAt: 123456,
      });
      const binding = store.getThreadBinding("thr_w1");
      assert.equal(binding?.lastHarvestedMessageId, "msg_12");
      assert.equal(binding?.lastHarvestedMessageCount, 12);
      assert.equal(binding?.lastHarvestedAt, 123456);
      db.close();
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("strips volatile anchors & task-dispatch noise, guards ephemeral workspaces, and expires stale pending candidates", () => {
    // 1. Volatile IDs, SHAs, dates, and PR numbers must not defeat dedup
    const dupWithVolatile = checkDuplicateCandidate(
      {
        threadId: "thr_new_9999",
        kind: "constraint",
        content:
          "发布前必须运行 npm run check（参见 2026-12-14 commit 3de1585a 和 thr_abc12345 PR #42）",
        evidence: null,
      },
      [
        {
          id: "cand_old_1111",
          threadId: "thr_old_1111",
          kind: "constraint",
          content:
            "发布前必须执行 npm run check（参考 2026-12-08 提交 0be2eb56 与 thr_xyz99999 PR #18）",
          evidence: null,
        },
      ],
    );
    assert.equal(dupWithVolatile.duplicate, true);

    const unrelated = checkDuplicateCandidate(
      {
        threadId: "thr_a",
        kind: "constraint",
        content: "所有 RPC 接口入参必须通过 Zod strict schema 校验",
        evidence: null,
      },
      [
        {
          id: "cand_b",
          threadId: "thr_b",
          kind: "constraint",
          content: "所有支付请求必须经过幂等键校验中间件并记录审计日志",
          evidence: null,
        },
      ],
    );
    assert.equal(unrelated.duplicate, false);

    // 2. Subagent read-only instructions and ephemeral worklogs must be stripped/rejected
    const wrapped = stripTaskPromptWrappers(
      "<system_instructions>内部指令：禁止修改任何文件</system_instructions>\n[BB Spawn Target — Child Thread]\nprovider: codex\n\n真正的业务需求请帮我检查构建",
    );
    assert.equal(wrapped.includes("内部指令"), false);
    assert.equal(wrapped.includes("真正的业务需求"), true);

    assert.equal(
      isTaskInstructionOrEphemeralNoise(
        "【硬约束】只读：禁止修改/创建任何仓库文件，禁止 commit，仅输出评审报告",
        "constraint",
      ),
      true,
    );
    assert.equal(
      isTaskInstructionOrEphemeralNoise(
        "本次 E2E 验证中 5 条样本恰好全部为 checked=false",
        "fact",
      ),
      true,
    );
    assert.equal(
      isTaskInstructionOrEphemeralNoise(
        "该 PR 的改动范围仅在独立购买页模块",
        "decision",
      ),
      true,
    );

    const detSignals = deterministicSignalsFromTranscript([
      {
        id: "u_ro",
        role: "user",
        timestamp: 1,
        content:
          "【硬约束】只读：禁止修改/创建任何仓库文件，禁止 commit。请评审这个分支的边界情况。",
      },
    ]);
    assert.equal(detSignals.length, 0);

    const cleanedMsgs = sanitizeMessagesForCloseoutHarvest([
      {
        id: "u_sys",
        role: "user",
        timestamp: 1,
        content: "<system_instructions>internal</system_instructions>",
      },
      {
        id: "u_real",
        role: "user",
        timestamp: 2,
        content: "<system_reminder>note</system_reminder>\n修复打包脚本路径解析",
      },
    ]);
    assert.equal(cleanedMsgs.length, 1);
    assert.equal(cleanedMsgs[0]?.content, "修复打包脚本路径解析");

    // 3. Ephemeral workspace recognition & auto-settle / closeout guards
    assert.equal(
      isEphemeralWorkspace({
        displayName: "draft-bright-meadow",
        identitySource: "directory",
        topology: "composite-workspace",
        normalizedRemote: null,
        commonDir: null,
      }),
      true,
    );
    assert.equal(
      isEphemeralWorkspace({
        displayName: "draft-bright-meadow",
        identitySource: "git-remote",
        topology: "single-repo",
        normalizedRemote: "github.com/example/draft-bright-meadow",
        commonDir: "/repos/draft/.git",
      }),
      false,
    );
    assert.equal(
      shouldAllowAutomaticCloseout({
        trigger: "thread.archived",
        triggerPolicy: "terminal_only",
        autoCaptureOnIdle: false,
        watermark: null,
        newMessageCount: 5,
        ignoreEphemeralWorkspaces: true,
        isEphemeralPlainWorkspace: true,
      }).allow,
      false,
    );
    assert.equal(
      isLowRiskAutoSettleEligible({
        kind: "decision",
        hasWikiRelation: false,
        content: "统一走 session token 自动续期机制",
        isEphemeralWorkspace: true,
      }),
      false,
    );

    // 4. TTL expiration & Wiki/Overlay dedup in planPendingBacklogCleanup
    const now = 100 * 24 * 60 * 60 * 1000;
    const dayMs = 24 * 60 * 60 * 1000;
    const mkCand = (
      id: string,
      overrides: Partial<CandidateItemDto>,
    ): CandidateItemDto => ({
      id,
      projectKey: "acme-app-1",
      worktreeKey: null,
      threadId: "thr_1",
      source: "upstream-harvest",
      kind: "decision",
      title: id,
      content: `候选规则 ${id}`,
      evidence: null,
      suggestedTargetProjectKey: null,
      status: "pending",
      createdAt: now,
      resolvedAt: null,
      ...overrides,
    });

    const stalePlan = planPendingBacklogCleanup({
      pending: [
        mkCand("c_old_decision", {
          kind: "decision",
          content: "旧的局部决策：临时调大某个超时参数",
          createdAt: now - 15 * dayMs,
        }),
        mkCand("c_old_constraint_kept", {
          kind: "constraint",
          content: "强约束：所有公开文档不得出现本机用户名或内网域名",
          createdAt: now - 15 * dayMs,
        }),
        mkCand("c_wiki_dup", {
          kind: "constraint",
          content: "所有 RPC 入参必须通过 Zod strict schema 校验，禁止透传原始对象",
          createdAt: now - 1 * dayMs,
        }),
        mkCand("c_fresh_kept", {
          kind: "decision",
          content: "采用分段缓存策略降低冷启动耗时",
          createdAt: now - 2 * dayMs,
        }),
      ],
      mode: "expire_stale",
      ttlDays: 14,
      now,
      existingKnowledgeTexts: [
        "RPC 入参规范: 所有 RPC 入参必须通过 Zod strict schema 校验，禁止透传原始对象",
      ],
    });
    assert.deepEqual(
      stalePlan.keepIds.sort(),
      ["c_fresh_kept", "c_old_constraint_kept"],
    );
    assert.equal(stalePlan.staleExpiredCount, 1);
    assert.equal(stalePlan.duplicateCount, 1);
  });
});
