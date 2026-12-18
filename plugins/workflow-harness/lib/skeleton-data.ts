/**
 * Raw skeleton specs.
 *
 * Kept as plain data with no imports so `compile-spec.ts` can parse and compile
 * them without a cycle. Every skeleton is validated by `WorkflowSpecSchema` and
 * proven by `validateGraphAgainstPolicy` in the test suite.
 */

export const SKELETON_IDS = [
  "tdd_fix",
  "arena_interrogate",
  "parallel_research",
  "openspec_delivery",
] as const;

export type SkeletonId = (typeof SKELETON_IDS)[number];

export const SKELETON_SPEC_DATA: Readonly<Record<SkeletonId, unknown>> = {
  tdd_fix: {
    schemaVersion: 1,
    id: "tdd-fix",
    title: "TDD bug fix",
    description:
      "Reproduce with a failing test, fix inside a declared scope, run fast gates, review, commit, sign off.",
    steps: [
      {
        kind: "loop",
        id: "fix_loop",
        label: "Fix until no P1 finding remains open",
        maxVisits: 3,
        onMaxVisits: "escalate_human_gate",
        until: {
          kind: "not",
          item: { kind: "has_open_findings", minSeverity: "P1" },
        },
        body: [
          {
            kind: "agent",
            id: "fix",
            label: "Write the failing test, then fix it",
            profile: "coder_strong",
            skills: ["tdd"],
            workspaceMode: "scoped_inplace",
            allowedScope: ["src/**"],
            inputs: [{ as: "task", source: { kind: "run_input" } }],
            instructions:
              "Add the smallest failing test that proves the bug, then make it pass. Stay inside the declared scope.",
            commitReducer: "review_verdict",
            maxRetries: 1,
            timeoutSec: 1800,
          },
          {
            kind: "host_exec",
            id: "fast_gate",
            label: "Fast project gates",
            workspaceMode: "shared_checkout",
            operation: { kind: "project_gates", tier: "fast" },
            timeoutSec: 900,
          },
          {
            kind: "agent",
            id: "review",
            label: "Review the diff and the test",
            profile: "reviewer_strong",
            skills: ["code-review"],
            workspaceMode: "repo_tree_readonly",
            inputs: [
              { as: "task", source: { kind: "run_input" } },
              {
                as: "diff",
                source: { kind: "git_diff", base: "run_base", mode: "inline" },
              },
            ],
            instructions:
              "Review the change as a reviewer, not an author. Report findings with file, line, severity, and proof.",
            commitReducer: "review_verdict",
          },
        ],
      },
      {
        kind: "host_exec",
        id: "commit",
        label: "Commit the verified change",
        workspaceMode: "shared_checkout",
        operation: {
          kind: "git_local_commit",
          messageTemplate: "fix: address the reproduced failure",
        },
      },
      {
        kind: "human_gate",
        id: "signoff",
        label: "Delivery sign-off",
        gateKind: "delivery_signoff",
        policy: "ui_only",
        payloadInputs: [],
      },
    ],
  },

  arena_interrogate: {
    schemaVersion: 1,
    id: "arena-interrogate",
    title: "Arena with interrogation",
    description:
      "Two or more candidate implementations in isolated worktrees, a host gate on the winner, then a selected merge.",
    steps: [
      {
        kind: "fanout",
        id: "arena",
        label: "Candidate seats",
        items: {
          kind: "static",
          entries: [
            { seat: "minimal", angle: "smallest correct change" },
            { seat: "refactor", angle: "structure first" },
            { seat: "risk", angle: "edge cases first" },
          ],
        },
        maxConcurrency: 3,
        workspaceMode: "worktree",
        worktreeSeedMode: "working_tree_snapshot",
        joinPolicy: "keep_worktrees",
        preMergeGuard: {
          antiGoodhart: true,
          scopeJudgeProfile: "reviewer_strong",
        },
        mergeConflictStrategy: "reverse_merge_self_heal",
        child: {
          kind: "agent",
          label: "Candidate implementation",
          profile: "coder_fast",
          skills: ["tdd"],
          inputs: [{ as: "task", source: { kind: "run_input" } }],
          instructions:
            "Implement the task in this worktree. Run the fast checks before submitting.",
        },
      },
      {
        kind: "host_exec",
        id: "fast_gate",
        label: "Fast gates on the selected winner",
        workspaceMode: "shared_checkout",
        operation: { kind: "project_gates", tier: "fast" },
      },
      {
        kind: "host_exec",
        id: "merge_winner",
        label: "Merge the selected worktree",
        workspaceMode: "shared_checkout",
        operation: {
          kind: "merge_selected_worktree",
          selectionFrom: { nodeId: "arena", path: "winner" },
        },
      },
      {
        kind: "host_exec",
        id: "cleanup",
        label: "Clean up losing worktrees",
        workspaceMode: "shared_checkout",
        operation: { kind: "cleanup_worktrees", fromNodeId: "arena" },
      },
      {
        kind: "human_gate",
        id: "signoff",
        label: "Delivery sign-off",
        gateKind: "delivery_signoff",
        policy: "ui_only",
        payloadInputs: [],
      },
    ],
  },

  parallel_research: {
    schemaVersion: 1,
    id: "parallel-research",
    title: "Parallel research",
    description:
      "Three read-only research tracks, one synthesis, one human approval. No writes, no gates.",
    steps: [
      {
        kind: "parallel",
        label: "Research tracks",
        branches: [
          [
            {
              kind: "agent",
              id: "history",
              label: "Trace history and prior decisions",
              profile: "researcher",
              skills: ["research"],
              workspaceMode: "repo_tree_readonly",
              inputs: [{ as: "task", source: { kind: "run_input" } }],
              instructions: "Read the repository and summarize prior decisions.",
            },
          ],
          [
            {
              kind: "agent",
              id: "constraints",
              label: "Map constraints and invariants",
              profile: "researcher",
              skills: ["research"],
              workspaceMode: "repo_tree_readonly",
              inputs: [{ as: "task", source: { kind: "run_input" } }],
              instructions: "Enumerate hard constraints and invariants.",
            },
          ],
          [
            {
              kind: "agent",
              id: "options",
              label: "Enumerate options and costs",
              profile: "researcher",
              skills: ["research"],
              workspaceMode: "repo_tree_readonly",
              inputs: [{ as: "task", source: { kind: "run_input" } }],
              instructions: "List options with tradeoffs and a recommendation.",
            },
          ],
        ],
      },
      {
        kind: "agent",
        id: "synthesis",
        label: "Synthesize one decision brief",
        profile: "planner",
        skills: ["research"],
        workspaceMode: "repo_tree_readonly",
        inputs: [
          {
            as: "history",
            source: { kind: "node_output", nodeId: "history" },
          },
          {
            as: "constraints",
            source: { kind: "node_output", nodeId: "constraints" },
          },
          { as: "options", source: { kind: "node_output", nodeId: "options" } },
        ],
        instructions:
          "Merge the three tracks into one brief with a clear recommendation.",
      },
      {
        kind: "human_gate",
        id: "approval",
        label: "Approve the research brief",
        gateKind: "approval",
        policy: "ui_only",
        payloadInputs: [
          {
            as: "brief",
            source: { kind: "node_output", nodeId: "synthesis" },
          },
        ],
      },
    ],
  },

  openspec_delivery: {
    schemaVersion: 1,
    id: "openspec-delivery",
    title: "OpenSpec delivery",
    description:
      "Approve, implement in scope, validate the change, run milestone gates, waive P0 explicitly, commit, sign off, archive.",
    steps: [
      {
        kind: "human_gate",
        id: "approve",
        label: "Approve the OpenSpec change",
        gateKind: "approve_graph",
        policy: "ui_only",
        payloadInputs: [{ as: "change", source: { kind: "run_input" } }],
      },
      {
        kind: "agent",
        id: "implement",
        label: "Implement the approved change",
        profile: "coder_strong",
        skills: ["openspec"],
        workspaceMode: "scoped_inplace",
        allowedScope: ["src/**"],
        inputs: [{ as: "task", source: { kind: "run_input" } }],
        instructions:
          "Implement the approved change inside the declared scope and update the change tasks.",
        commitReducer: "record_decisions",
      },
      {
        kind: "host_exec",
        id: "validate_spec",
        label: "Validate the OpenSpec change",
        workspaceMode: "repo_tree_readonly",
        operation: {
          kind: "openspec_op",
          op: "validate",
          changeIdFrom: "run.changeId",
        },
      },
      {
        kind: "host_exec",
        id: "milestone_gate",
        label: "Milestone project gates",
        workspaceMode: "shared_checkout",
        operation: { kind: "project_gates", tier: "milestone" },
        timeoutSec: 1800,
      },
      {
        kind: "human_gate",
        id: "p0_waiver",
        label: "P0 waiver decision",
        gateKind: "p0_waiver",
        policy: "ui_only",
        payloadInputs: [],
      },
      {
        kind: "host_exec",
        id: "commit",
        label: "Commit the delivery",
        workspaceMode: "shared_checkout",
        operation: {
          kind: "git_local_commit",
          messageTemplate: "feat: deliver the approved OpenSpec change",
        },
      },
      {
        kind: "human_gate",
        id: "signoff",
        label: "Delivery sign-off",
        gateKind: "delivery_signoff",
        policy: "ui_only",
        payloadInputs: [],
      },
      {
        kind: "host_exec",
        id: "archive",
        label: "Archive the change",
        workspaceMode: "shared_checkout",
        operation: {
          kind: "openspec_op",
          op: "archive",
          changeIdFrom: "run.changeId",
        },
      },
    ],
  },
};
