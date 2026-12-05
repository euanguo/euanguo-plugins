import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { deterministicSignalsFromTranscript } from "../bridge/closeout-pipeline.ts";
import {
  checkDuplicateCandidate,
  computeTextSimilarity,
  IDLE_HARVEST_COOLDOWN_MS,
  isLowRiskAutoSettleEligible,
  planPendingBacklogCleanup,
  rankAndCapCandidates,
  shouldAllowAutomaticCloseout,
  sliceIncrementalMessages,
} from "../lib/domain/candidate-dedup.ts";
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
});
