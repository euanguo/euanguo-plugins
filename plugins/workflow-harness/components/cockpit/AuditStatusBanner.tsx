import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Pill } from "@bb-ui/pill";
import type { SessionAudit } from "../../lib/domain-types.ts";
import { AUDIT_STATUS_META, REVIEW_COVERAGE_META, auditBannerHeading, shortSha } from "../../hooks/cockpit-logic.ts";

/** Honest live git-vs-gate audit banner shared by Thread Sidebar and Workbench. */

export function AuditStatusBanner({
  audit, onRequestSignoff,
}: {
  readonly audit: SessionAudit;
  readonly onRequestSignoff?: () => void;
}) {
  const meta = AUDIT_STATUS_META[audit.auditStatus];
  const toneClass = meta.tone === "emerald"
    ? "border-emerald-500/40 bg-emerald-500/5 text-foreground"
    : meta.tone === "amber"
      ? "border-amber-500/45 bg-amber-500/10 text-foreground"
      : "";
  const heading = auditBannerHeading(audit.auditStatus, audit.openBlocking);
  const needsSignoff = audit.signoffRequired && !audit.signoffApproved;

  return (
    <Alert variant={meta.alertVariant} className={`min-w-0 ${toneClass}`}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <AlertTitle className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs font-semibold">
            <span className={`inline-block size-2 shrink-0 rounded-full ${
              meta.tone === "emerald"
                ? "bg-emerald-500"
                : meta.tone === "amber"
                  ? "bg-amber-500"
                  : "bg-destructive"
            }`} />
            <span className="min-w-0 break-words">{heading}</span>
          </AlertTitle>
          <AlertDescription className="space-y-1.5 text-[11px]">
            <p className="break-words text-muted-foreground">{audit.reason}</p>
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <Pill variant="outline" size="sm">HEAD {shortSha(audit.headSha)}</Pill>
              <Pill variant="outline" size="sm">已验 {shortSha(audit.latestGreenGateSha)}</Pill>
              <Badge variant={REVIEW_COVERAGE_META[audit.reviewCoverage].variant}>
                {REVIEW_COVERAGE_META[audit.reviewCoverage].label}
              </Badge>
              {audit.signoffApproved ? <Badge variant="secondary">已人工签收</Badge> : null}
            </div>
            {audit.failedGateTiers.length > 0 ? (
              <p className="break-words text-destructive">
                失败门禁档位：{audit.failedGateTiers.join("、")}（请修复后重跑 wh_gate）。
              </p>
            ) : null}
            {audit.missingGateTiers.length > 0 ? (
              <p className="break-words text-amber-700 dark:text-amber-300">
                缺少绿灯门禁档位：{audit.missingGateTiers.join("、")}（可在「配置」中设置项目门禁）。
              </p>
            ) : null}
            {audit.protectedViolations.length > 0 ? (
              <p className="break-all text-destructive">
                越界路径：{audit.protectedViolations.slice(0, 6).join(", ")}
              </p>
            ) : null}
          </AlertDescription>
        </div>
        {needsSignoff && onRequestSignoff ? (
          <Button type="button" size="sm" variant="default" className="shrink-0" onClick={onRequestSignoff}>
            批准交付签收（仅限界面）
          </Button>
        ) : null}
      </div>
    </Alert>
  );
}
