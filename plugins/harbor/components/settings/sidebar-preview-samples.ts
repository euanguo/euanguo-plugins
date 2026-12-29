import type { WorkspacePullRequest } from "@/lib/domain/pull-request";
import type { WorkspaceChangeCount } from "@/lib/domain/workspace";

export interface SampleThreadSpec {
  readonly id: string;
  readonly title: string;
  readonly statusKind: "waiting" | "working" | "unread" | "idle";
  readonly statusLabel: string;
  readonly timeText: string;
  readonly project: { readonly name: string; readonly color: string };
  readonly branch: string | null;
  readonly isWorktree: boolean;
  readonly remoteHost: string | null;
  readonly localHost: string;
  readonly conflict: boolean;
  readonly pinned: boolean;
  readonly diff: { readonly insertions: number; readonly deletions: number } | null;
  readonly pr: { readonly number: number; readonly tone: "open" | "merged" } | null;
  readonly subagents: number;
  readonly childCount: number;
  readonly provider: string;
  readonly isCrossProject: boolean;
}

const TITLE_POOL = [
  [
    "Approve production rollout checkpoint",
    "Add idempotent payment retry guard & integration test coverage",
    "Review streaming token backpressure handling",
    "Refactor auth middleware on remote checkout",
    "Clean up unused migration flags",
  ],
  [
    "Confirm schema cutover plan before seeding database",
    "Fix sticky preview overflow across compact mobile breakpoints",
    "Audit sandbox credential isolation paths",
    "Update onboarding copy & workspace shortcuts",
    "Trim stale worktree artifacts",
  ],
  [
    "Verify database failover lock behavior under load",
    "Implement lane-based row composer with pointer geometry",
    "Investigate intermittent SSE timeout on retry",
    "Polish group tab scroll indicators",
    "Check formatting script",
  ],
] as const;

const BRANCH_POOL = [
  ["feat/rollout", "feat/idempotent-retry", "perf/streaming", "chore/auth", "main"],
  ["db/cutover", "fix/mobile-drawer", "sec/isolation", "docs/onboarding", "main"],
  ["ops/failover", "feat/row-composer", "fix/sse-retry", "ui/scroll-fade", "chore/fmt"],
] as const;

export function buildSampleThreads(seed: number): readonly SampleThreadSpec[] {
  const variant = Math.abs(seed) % TITLE_POOL.length;
  const titles = TITLE_POOL[variant] ?? TITLE_POOL[0];
  const branches = BRANCH_POOL[variant] ?? BRANCH_POOL[0];
  const altDiff = seed % 2 === 1;

  return [
    {
      id: "sample-waiting",
      title: titles[0],
      statusKind: "waiting",
      statusLabel: "Needs you",
      timeText: "2m",
      project: { name: "acme-app", color: "#3B82F6" },
      branch: branches[0],
      isWorktree: true,
      remoteHost: null,
      localHost: "macbook-pro",
      conflict: true,
      pinned: false,
      diff: { insertions: altDiff ? 11 : 18, deletions: altDiff ? 3 : 4 },
      pr: { number: 19 + variant, tone: "open" },
      subagents: 0,
      childCount: 0,
      provider: "Claude",
      isCrossProject: true,
    },
    {
      id: "sample-working",
      title: titles[1],
      statusKind: "working",
      statusLabel: "Working · 3m",
      timeText: "3m",
      project: { name: "sample-portal", color: "#8B5CF6" },
      branch: branches[1],
      isWorktree: true,
      remoteHost: null,
      localHost: "macbook-pro",
      conflict: false,
      pinned: true,
      diff: { insertions: altDiff ? 64 : 42, deletions: altDiff ? 12 : 8 },
      pr: { number: 42 + variant, tone: "merged" },
      subagents: 2,
      childCount: 1,
      provider: "Codex",
      isCrossProject: false,
    },
    {
      id: "sample-unread",
      title: titles[2],
      statusKind: "unread",
      statusLabel: "Unread",
      timeText: "18m",
      project: { name: "acme-web", color: "#10B981" },
      branch: branches[2],
      isWorktree: false,
      remoteHost: "studio-linux",
      localHost: "macbook-pro",
      conflict: false,
      pinned: false,
      diff: { insertions: 5, deletions: 0 },
      pr: null,
      subagents: 0,
      childCount: 0,
      provider: "Claude",
      isCrossProject: true,
    },
    {
      id: "sample-sparse",
      title: titles[3],
      statusKind: "idle",
      statusLabel: "Idle",
      timeText: "2h",
      project: { name: "acme-sdk", color: "#F59E0B" },
      branch: branches[3],
      isWorktree: true,
      remoteHost: "build-box",
      localHost: "macbook-pro",
      conflict: false,
      pinned: false,
      diff: null,
      pr: null,
      subagents: 0,
      childCount: 0,
      provider: "OpenCode",
      isCrossProject: false,
    },
    {
      id: "sample-minimal",
      title: titles[4],
      statusKind: "idle",
      statusLabel: "Idle",
      timeText: "1d",
      project: { name: "acme-app", color: "#3B82F6" },
      branch: null,
      isWorktree: false,
      remoteHost: null,
      localHost: "macbook-pro",
      conflict: false,
      pinned: false,
      diff: null,
      pr: null,
      subagents: 0,
      childCount: 0,
      provider: "Claude",
      isCrossProject: false,
    },
  ];
}

export interface SampleWorkspaceSpec {
  readonly id: string;
  readonly label: string;
  readonly branchDetail: string | null;
  readonly remoteHost: string | null;
  readonly localHost: string;
  readonly diff: WorkspaceChangeCount | null;
  readonly pr: WorkspacePullRequest | null;
  readonly threadCount: number;
  readonly age: string | null;
  readonly status: "working" | "unread" | "idle";
  readonly isWorktree: boolean;
}

/** Realistic Workspaces-mode samples demonstrating 2-line metadata, `<50L` hiding, and 1-line auto-collapse. */
export function buildSampleWorkspaces(
  multipleMachines: boolean,
): readonly SampleWorkspaceSpec[] {
  return [
    {
      id: "ws-active",
      label: "UI Refresh",
      branchDetail: "feat/ui-refresh",
      remoteHost: multipleMachines ? "Mac mini" : null,
      localHost: "studio",
      diff: { insertions: 721_000, deletions: 113_000 },
      pr: {
        number: 128,
        title: "Refresh workspace card layout",
        state: "open",
        url: "https://github.com/example/acme-app/pull/128",
        attention: "ready_to_merge",
      },
      threadCount: 4,
      age: "2m",
      status: "working",
      isWorktree: true,
    },
    {
      id: "ws-primary",
      label: "main",
      branchDetail: null,
      remoteHost: null,
      localHost: "studio",
      diff: { insertions: 18, deletions: 6 },
      pr: null,
      threadCount: 2,
      age: "1h",
      status: "unread",
      isWorktree: false,
    },
    {
      id: "ws-idle",
      label: "docs-cleanup",
      branchDetail: null,
      remoteHost: null,
      localHost: "studio",
      diff: null,
      pr: null,
      threadCount: 1,
      age: null,
      status: "idle",
      isWorktree: true,
    },
  ];
}
