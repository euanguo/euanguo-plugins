/**
 * Five high-yield defect classes distilled from long-running cross-platform dogfooding.
 * Built directly into blind-review prompts instead of creating a separate Rubric entity/table.
 */
export interface DefectRubricItem {
  readonly id: string;
  readonly title: string;
  readonly check: string;
}

export const DEFAULT_REVIEW_RUBRIC: readonly DefectRubricItem[] = [
  {
    id: "partial_update_data_loss",
    title: "Silent data loss on partial updates",
    check:
      "Trace PATCH/partial-update paths when optional fields are omitted to ensure existing data or references are not cleared.",
  },
  {
    id: "auth_scope_escalation",
    title: "Authorization, scope pushdown, and trust-tier escalation",
    check:
      "Verify server-side fail-closed scope enforcement, cross-tenant/cross-project boundaries, and trust-tier validation.",
  },
  {
    id: "wire_coercion_and_ignored_params",
    title: "Wire/payload coercion bugs and ignored schema parameters",
    check:
      "Check CLI/HTTP/RPC/MCP boundary parsing, string-to-number coercion, and parameters accepted by schemas but ignored downstream.",
  },
  {
    id: "lifecycle_and_lock_seams",
    title: "Cross-module roundtrips and lock-free/locked commit seams",
    check:
      "Audit export<->import, trash<->restore, rollback, and check-then-write races across async boundaries.",
  },
  {
    id: "anti_goodhart_gaming",
    title: "Anti-Goodhart gate gaming",
    check:
      "Catch weakened assertions, skipped tests, disguised fallback rewrites, or 0% mutation/coverage pairings on core files.",
  },
];

export function renderReviewRubricMarkdown(
  items: readonly DefectRubricItem[] = DEFAULT_REVIEW_RUBRIC,
): string {
  return [
    "## Mandatory Defect Checks",
    ...items.map((item, idx) => `${idx + 1}. **${item.title}** (\`${item.id}\`): ${item.check}`),
    "Trace every modified function's real callers before reporting. Silence never closes an existing finding.",
  ].join("\n");
}
