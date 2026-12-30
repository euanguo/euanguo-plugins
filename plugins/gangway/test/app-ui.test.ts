import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ComposerDraftSnapshot } from "@get-bb/plugin-sdk/app";
import {
  GANGWAY_APPROVAL_RENDERER_ID,
  GANGWAY_MENTION_PROVIDER_ID,
  GANGWAY_MESH_PANEL_PATH,
  GANGWAY_THREAD_TAB_ID,
} from "../src/app/constants.ts";
import {
  buildApprovalValue,
  buildUiErrorState,
  encodePeerMentionItemId,
  estimateSelectionBytes,
  extractRepoDisplayName,
  formatBytes,
  formatLocalTimestamp,
  formatPeerMentionLabel,
  formatRelativeOrLocalTime,
  formatRttMs,
  inferErrorCategory,
  isResumableJobPhase,
  parseApprovalPayload,
  parseCommitSummariesFromPatch,
  parsePeerMentionItemId,
  splitUnifiedDiffByFile,
  stripPeerMentionsFromDraft,
} from "../src/app/format.ts";
import { buildApprovalSummary } from "../src/server/policy/approval.ts";
import {
  encodePeerMentionItemId as serverEncodePeerMentionItemId,
  parsePeerMentionItemId as serverParsePeerMentionItemId,
} from "../src/server/aci/mentions.ts";
import { formatCommitsAsPatch } from "../src/shared/runtime-utils.ts";
import type { ErrorCategory, WorkingFileEntry } from "../src/shared/types.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(TEST_DIR, "..");

function collectAppFiles(dir: string): string[] {
  const results: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectAppFiles(full));
    } else if (/\.(ts|tsx)$/.test(name)) {
      results.push(full);
    }
  }
  return results;
}

describe("Wave 3B mention itemId codec (aligned with Wave 3A)", () => {
  it("encodes and parses v1 itemId format exactly", () => {
    const encoded = encodePeerMentionItemId({
      peerHostId: "host_beta",
      repoKey: "acme-app/main:origin",
      branch: "feat/订单通知改造",
    });
    assert.equal(
      encoded,
      `v1:host_beta:${encodeURIComponent("acme-app/main:origin")}:${encodeURIComponent("feat/订单通知改造")}`,
    );

    assert.deepEqual(parsePeerMentionItemId(encoded), {
      version: 1,
      peerHostId: "host_beta",
      repoKey: "acme-app/main:origin",
      branch: "feat/订单通知改造",
    });
  });

  it("defaults empty/null branch to HEAD", () => {
    const encoded = encodePeerMentionItemId({
      peerHostId: "host_alpha",
      repoKey: "sample-portal",
      branch: null,
    });
    assert.equal(encoded, "v1:host_alpha:sample-portal:HEAD");
    assert.equal(parsePeerMentionItemId(encoded)?.branch, "HEAD");
  });

  it("rejects malformed itemIds and invalid hostIds", () => {
    assert.equal(parsePeerMentionItemId("v2:host_alpha:repo:main"), null);
    assert.equal(parsePeerMentionItemId("v1:host_alpha:repo"), null);
    assert.equal(parsePeerMentionItemId("v1::repo:main"), null);
    assert.equal(parsePeerMentionItemId("v1:host_alpha:%E0%A4%A:main"), null);
    assert.throws(() =>
      encodePeerMentionItemId({ peerHostId: "bad:id", repoKey: "acme-app" }),
    );
    assert.throws(() =>
      encodePeerMentionItemId({ peerHostId: "host_alpha", repoKey: "   " }),
    );
  });

  it("formats neutral peer pill labels cleanly", () => {
    assert.equal(
      formatPeerMentionLabel("Desktop-AlwaysOn", "dev"),
      "Desktop-AlwaysOn · dev",
    );
    assert.equal(
      formatPeerMentionLabel("Laptop-48G", null),
      "Laptop-48G · HEAD",
    );
  });
});

describe("Wave 3B approval payload & value compatibility", () => {
  it("produces submission values matching approval.ts isApprovedValue semantics", () => {
    assert.deepEqual(buildApprovalValue("approve"), { approved: true });
    assert.deepEqual(buildApprovalValue("fallback_isolated"), {
      approved: false,
      fallbackIsolated: true,
    });
    assert.deepEqual(buildApprovalValue("reject"), { approved: false });
  });

  it("round-trips buildApprovalSummary output through parseApprovalPayload", () => {
    const { payload } = buildApprovalSummary({
      action: "direct_apply",
      tier: "tier2_approval",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      destination: "direct_worktree",
      summary: "Apply 42 modified files from Laptop-48G to Desktop-AlwaysOn.",
      estimatedWireBytes: 24 * 1024 * 1024,
      fileCount: 42,
      commitCount: 3,
      samplePaths: ["src/index.ts", "src/app.tsx"],
      reasons: ["Estimated transfer exceeds wire guard."],
    });

    const parsed = parseApprovalPayload(payload);
    assert.ok(parsed);
    assert.equal(parsed.action, "direct_apply");
    assert.equal(parsed.sourceHostId, "host_alpha");
    assert.equal(parsed.targetHostId, "host_beta");
    assert.equal(parsed.moreCount, 40);
    assert.deepEqual(parsed.samplePaths, ["src/index.ts", "src/app.tsx"]);
    assert.ok(parsed.alternativeIsolatedOption);

    assert.equal(parseApprovalPayload(null), null);
    assert.equal(parseApprovalPayload({ requestId: "missing-fields" }), null);
  });
});

describe("Wave 3B draft mention stripping & formatting helpers", () => {
  it("strips gangway-peer mentions and rebases remaining mention offsets safely", () => {
    const peerChipText = "@Desktop-AlwaysOn · dev";
    const fileChipText = "@README.md";
    const text = `Check ${peerChipText} and ${fileChipText} please`;
    const peerFrom = text.indexOf(peerChipText);
    const fileFrom = text.indexOf(fileChipText);

    const draft: ComposerDraftSnapshot = {
      text,
      mentions: [
        {
          kind: "plugin",
          pluginId: "gangway",
          provider: GANGWAY_MENTION_PROVIDER_ID,
          id: encodePeerMentionItemId({
            peerHostId: "host_beta",
            repoKey: "acme-app",
            branch: "dev",
          }),
          label: "Desktop-AlwaysOn · dev",
          from: peerFrom,
          to: peerFrom + peerChipText.length,
        },
        {
          kind: "path",
          path: "README.md",
          source: "workspace",
          entryKind: "file",
          label: "README.md",
          from: fileFrom,
          to: fileFrom + fileChipText.length,
        },
      ],
      attachments: [
        {
          type: "localFile",
          path: "notes.txt",
          name: "notes.txt",
          mimeType: "text/plain",
          hostId: "host_alpha",
        },
      ],
    };

    const next = stripPeerMentionsFromDraft(draft);
    assert.equal(next.mentions.length, 1);
    const kept = next.mentions[0]!;
    assert.equal(
      next.text.slice(kept.from, kept.to),
      fileChipText,
      "Rebased mention range must still slice exact file chip text",
    );
    assert.equal(next.attachments?.length, 1);
  });

  it("formats bytes, RTT, and local timezone timestamps without bare UTC Z", () => {
    assert.equal(formatBytes(0), "0 B");
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(1536), "1.5 KiB");
    assert.equal(formatBytes(5 * 1024 * 1024), "5 MiB");
    assert.equal(formatRttMs(null), "—");
    assert.equal(formatRttMs(12.4), "12 ms");

    const ts = Date.UTC(2026, 5, 15, 8, 30, 0);
    const formatted = formatLocalTimestamp(ts);
    assert.ok(formatted.length > 8);
    assert.equal(formatted.endsWith("Z"), false);
    assert.equal(formatLocalTimestamp(null), "尚未记录");
    assert.equal(formatRelativeOrLocalTime(ts, ts + 10_000), "刚刚");
    assert.equal(formatRelativeOrLocalTime(ts, ts + 180_000), "3 分钟前");
  });

  it("builds 4-step safe-data error states for every ErrorCategory", () => {
    const categories: readonly ErrorCategory[] = [
      "offline",
      "timeout",
      "conflict_cas",
      "policy_denied",
      "path_outside_root",
      "secret_blocked",
      "size_guard",
      "disk_full",
      "git_error",
      "not_implemented",
      "cancelled",
      "unknown",
    ];
    for (const category of categories) {
      const state = buildUiErrorState(new Error(`sample ${category}`), category);
      assert.equal(state.category, category);
      assert.ok(state.dataReassurance.length > 4);
      assert.ok(state.plainCause.length > 4);
      assert.ok(state.primaryActionLabel.length > 1);
      assert.ok(state.technicalDetail.includes(category));
    }
    assert.equal(inferErrorCategory(new Error("ECONNRESET peer")), "offline");
    assert.equal(inferErrorCategory(new Error("ENOSPC no space")), "disk_full");
    assert.equal(inferErrorCategory(new Error("secret_blocked .env")), "secret_blocked");
  });
});

describe("Wave 3B diff splitting & wire byte estimation", () => {
  it("splits multi-file unified diffs into strictly single-file slices", () => {
    const multiPatch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "-oldA",
      "+newA",
      "diff --git a/src/b.ts b/src/b.ts",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -1 +1 @@",
      "-oldB",
      "+newB",
    ].join("\n");

    const slices = splitUnifiedDiffByFile(multiPatch);
    assert.equal(slices.length, 2);
    assert.equal(slices[0]?.path, "src/a.ts");
    assert.equal(slices[1]?.path, "src/b.ts");
    assert.equal(slices[0]?.patch.includes("src/b.ts"), false);
    assert.equal(slices[1]?.patch.includes("src/a.ts"), false);
  });

  it("parses commit entries from both full git log -p and oneline output", () => {
    const fullLog = [
      "commit 1234567abcdef1234567abcdef1234567abcdef",
      "Author: Example <dev@example.com>",
      "Date:   Mon Jun 15 12:00:00 2026 +0800",
      "",
      "    feat: add acme sync",
      "",
      "diff --git a/src/sync.ts b/src/sync.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
    ].join("\n");

    const parsed = parseCommitSummariesFromPatch(fullLog);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]?.shortSha, "1234567");
    assert.equal(parsed[0]?.subject, "feat: add acme sync");
    assert.equal(parsed[0]?.files.length, 1);
    assert.equal(parsed[0]?.files[0]?.path, "src/sync.ts");

    const oneline = "abcdef1 fix: handle detached HEAD\n1234567 chore: cleanup";
    const parsedLines = parseCommitSummariesFromPatch(oneline);
    assert.equal(parsedLines.length, 2);
    assert.equal(parsedLines[0]?.subject, "fix: handle detached HEAD");
  });

  it("estimates raw and wire bytes for selected working-tree entries", () => {
    const files: WorkingFileEntry[] = [
      {
        relativePathNfc: "src/a.ts",
        status: "M",
        mode: "100644",
        sizeBytes: 3000,
        baseBlobOid: "abcdef1",
        sha256: null,
        isBinary: false,
        isUntracked: false,
        isSubmodule: false,
        isLfs: false,
      },
      {
        relativePathNfc: "src/b.ts",
        status: "A",
        mode: "100644",
        sizeBytes: 9000,
        baseBlobOid: null,
        sha256: null,
        isBinary: false,
        isUntracked: true,
        isSubmodule: false,
        isLfs: false,
      },
    ];
    const singleHop = estimateSelectionBytes(files, new Set(["src/a.ts"]), false);
    assert.equal(singleHop.fileCount, 1);
    assert.equal(singleHop.rawBytes, 3000);
    assert.equal(singleHop.estimatedWireBytes, 4000);

    const doubleHop = estimateSelectionBytes(files, new Set(["src/a.ts"]), true);
    assert.equal(doubleHop.estimatedWireBytes, 8000);
  });
});

describe("Wave 3B static UI & AI-UX invariants", () => {
  const bbUiJson = JSON.parse(
    readFileSync(path.join(PKG_ROOT, "bb-ui.json"), "utf8"),
  ) as { items: string[] };
  const allowedBbUi = new Set(bbUiJson.items);
  const appFiles = [
    path.join(PKG_ROOT, "app.tsx"),
    ...collectAppFiles(path.join(PKG_ROOT, "src/app")),
  ];

  it("wires all 5 slots, lazy views, and aligned constants in app.tsx", () => {
    const entry = readFileSync(path.join(PKG_ROOT, "app.tsx"), "utf8");
    assert.equal(GANGWAY_MENTION_PROVIDER_ID, "gangway-peer");
    assert.equal(GANGWAY_APPROVAL_RENDERER_ID, "gangway-approval");
    assert.equal(GANGWAY_MESH_PANEL_PATH, "mesh");
    assert.equal(GANGWAY_THREAD_TAB_ID, "gangway-peer-sync");
    for (const marker of [
      "experimental_lazy",
      "composer.customize",
      "plusMenu:",
      'chrome: "bare"',
      "experimental_tab",
      'availability: "action"',
      "navPanel",
      "pendingInteraction",
      "settingsSection",
      "experimental_registerCommand",
    ]) {
      assert.ok(entry.includes(marker), `app.tsx missing ${marker}`);
    }
    assert.equal(
      /\bactions:\s*\[/.test(entry),
      false,
      "app.tsx should use plusMenu + shortcut instead of consuming an inline composer action slot",
    );
  });

  it("uses only allowed @bb-ui primitives, zero raw controls, zero AI sparkles, and zero node/localStorage imports", () => {
    for (const file of appFiles) {
      const content = readFileSync(file, "utf8");
      const rel = path.relative(PKG_ROOT, file);

      assert.equal(
        /<(button|input|select|textarea|details)\b/.test(content),
        false,
        `Raw HTML control found in ${rel}`,
      );
      assert.equal(
        /\b(Sparkles|Wand|Wand2|Stars)\b/.test(content),
        false,
        `Disallowed AI sparkle icon found in ${rel}`,
      );
      assert.equal(
        /from\s+["']node:/.test(content),
        false,
        `Node builtin import found in browser file ${rel}`,
      );
      assert.equal(
        /\blocalStorage\b/.test(content),
        false,
        `localStorage usage found in ${rel}`,
      );

      for (const match of content.matchAll(/from\s+["']@bb-ui\/([^"']+)["']/g)) {
        const pkgName = match[1]!.split("/")[0]!;
        assert.ok(
          allowedBbUi.has(pkgName) || pkgName === "hooks",
          `Disallowed @bb-ui/${match[1]} import in ${rel} (not in bb-ui.json)`,
        );
      }
    }
  });

  it("enforces Escape safety in ApprovalCard, visibility gating in PeerSyncTab, and consent placement in MigrateDialog", () => {
    const approvalSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/interaction/ApprovalCard.tsx"),
      "utf8",
    );
    assert.ok(approvalSrc.includes('event.key === "Escape"'));
    assert.ok(approvalSrc.includes("event.preventDefault()"));
    assert.ok(approvalSrc.includes("blur"));

    const tabSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/thread-tab/PeerSyncTab.tsx"),
      "utf8",
    );
    assert.ok(tabSrc.includes("experimental_useTabVisible"));
    assert.ok(tabSrc.includes("experimental_Diff"));

    const migrateSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/mesh-panel/MigrateDialog.tsx"),
      "utf8",
    );
    const disclosureIdx = migrateSrc.indexOf("预估线上流量");
    const submitIdx = migrateSrc.indexOf("<DialogFooter");
    assert.ok(
      disclosureIdx > 0 && submitIdx > disclosureIdx,
      "Scope/wire disclosure must appear directly above the MigrateDialog submit footer",
    );
  });
});

describe("Wave 4 cross-seam parity regressions", () => {
  it("keeps app/format.ts and server/aci/mentions.ts itemId codecs strictly identical", () => {
    const appEncoded = encodePeerMentionItemId({
      peerHostId: "host_beta",
      repoKey: "repo:root-1234",
      branch: "feat/订单通知改造",
    });
    const serverEncoded = serverEncodePeerMentionItemId(
      "host_beta",
      "repo:root-1234",
      "feat/订单通知改造",
    );
    assert.equal(appEncoded, serverEncoded);

    const parsedByServer = serverParsePeerMentionItemId(appEncoded);
    const parsedByApp = parsePeerMentionItemId(serverEncoded);
    assert.ok(parsedByServer && parsedByApp);
    assert.equal(parsedByServer.peerHostId, parsedByApp.peerHostId);
    assert.equal(parsedByServer.repoKey, parsedByApp.repoKey);
    assert.equal(parsedByServer.branch, parsedByApp.branch);

    assert.throws(() => serverEncodePeerMentionItemId("bad:id", "acme-app", "main"));
    assert.equal(serverParsePeerMentionItemId("v1:bad%3Aid:acme-app:main"), null);
    assert.equal(parsePeerMentionItemId("v1:bad%3Aid:acme-app:main"), null);
    assert.equal(parsePeerMentionItemId("v1:host_beta:acme%0Aevil:main"), null);
  });

  it("formats diffGet('commits') summaries compatibly with parseCommitSummariesFromPatch and caps cleanly", () => {
    const sample = [
      {
        sha: "aaaaaaa111111111111111111111111111111111",
        subject: "feat: first change",
        authorDateIso: "2026-12-29T10:00:00Z",
      },
      {
        sha: "bbbbbbb222222222222222222222222222222222",
        subject: "fix: second change",
        authorDateIso: "2026-12-29T11:00:00Z",
      },
    ];
    const formatted = formatCommitsAsPatch(sample);
    assert.equal(formatted.truncated, false);
    const parsed = parseCommitSummariesFromPatch(formatted.patch);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0]?.shortSha, "aaaaaaa");
    assert.equal(parsed[0]?.subject, "feat: first change");
    assert.equal(parsed[1]?.shortSha, "bbbbbbb");
    assert.equal(parsed[1]?.subject, "fix: second change");

    const capped = formatCommitsAsPatch(sample, 120);
    assert.equal(capped.truncated, true);
    const parsedCapped = parseCommitSummariesFromPatch(capped.patch);
    assert.equal(parsedCapped.length, 1);
    assert.equal(parsedCapped[0]?.shortSha, "aaaaaaa");
  });

  it("Final Seal UI invariants: live rpc query hook, strict resumable phase, clean Chinese copy & zero size overrides", () => {
    assert.equal(isResumableJobPhase("paused"), true);
    assert.equal(isResumableJobPhase("failed"), false);
    assert.equal(isResumableJobPhase("cancelled"), false);

    const hooksSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/hooks/use-gangway-rpc.ts"),
      "utf8",
    );
    assert.ok(hooksSrc.includes("experimental_useRpcQuery"));

    const tabSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/thread-tab/PeerSyncTab.tsx"),
      "utf8",
    );
    assert.ok(tabSrc.includes("useBbContext"));
    assert.ok(tabSrc.includes("verifyPrompt"));
    assert.ok(tabSrc.includes("ApprovalConfirmDialog"));

    const approvalSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/interaction/ApprovalCard.tsx"),
      "utf8",
    );
    assert.ok(approvalSrc.includes("ErrorRecoveryCard"));
    assert.equal(approvalSrc.includes("moreCount} more"), false);
  });

  it("Final Seal R2 UI invariants: MigrateDialog transition guard, ApprovalConfirmDialog safety, stable hook refs, and clean Chinese copy", () => {
    const migrateSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/mesh-panel/MigrateDialog.tsx"),
      "utf8",
    );
    assert.ok(migrateSrc.includes("wasOpenRef"));
    assert.ok(migrateSrc.includes("targetPathTouchedRef"));
    assert.ok(migrateSrc.includes('resolved.outcome !== "approved"'));

    const confirmSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/components/ApprovalConfirmDialog.tsx"),
      "utf8",
    );
    assert.ok(confirmSrc.includes("hideCloseButton"));
    assert.ok(confirmSrc.includes("onInteractOutside"));

    const hooksSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/hooks/use-gangway-rpc.ts"),
      "utf8",
    );
    assert.ok(hooksSrc.includes("EMPTY_ARRAY"));
    assert.ok(hooksSrc.includes("refetchRef"));
    assert.equal(hooksSrc.includes("useReconnectTrigger"), false);

    const meshSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/mesh-panel/MeshPage.tsx"),
      "utf8",
    );
    assert.ok(meshSrc.includes("topology.defaultAllowedCloneRoots"));
    assert.ok(meshSrc.includes("解除配对"));
    assert.ok(meshSrc.includes("linkSelectedDistinctHosts"));
    assert.equal(meshSrc.includes("RTT ${"), false);

    const popupSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/composer/PeerContextPopup.tsx"),
      "utf8",
    );
    const tabSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/thread-tab/PeerSyncTab.tsx"),
      "utf8",
    );
    const settingsSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/settings/SettingsSection.tsx"),
      "utf8",
    );
    assert.equal(popupSrc.includes("Mesh 页面"), false);
    assert.equal(tabSrc.includes("Mesh 页面"), false);
    assert.equal(tabSrc.includes("Mesh 矩阵"), false);
    assert.equal(settingsSrc.includes("Mesh 扫描"), false);
  });

  it("Mobile adaptation invariants: compact viewport layouts, QuickSyncDialog, local+peer online gating, and pinned sheet footers", () => {
    assert.equal(extractRepoDisplayName("/repos/acme-app"), "acme-app");
    assert.equal(extractRepoDisplayName("/repos/acme-app/"), "acme-app");
    assert.equal(extractRepoDisplayName("C:\\work\\sample-portal\\"), "sample-portal");
    assert.equal(extractRepoDisplayName(""), "未知仓库");

    const meshSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/mesh-panel/MeshPage.tsx"),
      "utf8",
    );
    assert.ok(meshSrc.includes("useIsCompactViewport"));
    assert.ok(meshSrc.includes("QuickSyncDialog"));
    assert.ok(meshSrc.includes("grid-cols-3"));
    assert.equal(meshSrc.includes("max-h-[520px]"), false);

    const quickSyncSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/mesh-panel/QuickSyncDialog.tsx"),
      "utf8",
    );
    assert.ok(quickSyncSrc.includes("handleSwapDirection"));
    assert.ok(quickSyncSrc.includes("dryRun: true"));
    assert.ok(quickSyncSrc.includes("max-h-[85dvh]"));

    const migrateSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/mesh-panel/MigrateDialog.tsx"),
      "utf8",
    );
    assert.ok(migrateSrc.includes("max-h-[85dvh]"));

    const tabSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/thread-tab/PeerSyncTab.tsx"),
      "utf8",
    );
    assert.ok(tabSrc.includes("useIsCompactViewport"));
    assert.ok(tabSrc.includes("bothOnline"));
    assert.ok(tabSrc.includes("localOnline"));
    assert.ok(tabSrc.includes("mobileCommitDetailOpen"));
    assert.ok(tabSrc.includes("mobileFileDetailOpen"));
    assert.equal(tabSrc.includes("在左侧选择"), false);

    const popupSrc = readFileSync(
      path.join(PKG_ROOT, "src/app/composer/PeerContextPopup.tsx"),
      "utf8",
    );
    assert.ok(popupSrc.includes("useIsCompactViewport"));
    assert.ok(popupSrc.includes("if (!isCompact)"));
  });
});
