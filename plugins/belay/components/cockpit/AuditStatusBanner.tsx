import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Pill } from "@bb-ui/pill";
import type { BelaySessionAudit } from "../../lib/bb-domain.ts";
import { AUDIT_STATUS_META, auditBannerCopy, shortSha } from "../../hooks/cockpit-logic.ts";

/** Live Belay verification audit banner shared by Thread Cockpit and Full Workbench. */

export function AuditStatusBanner({
  audit,
  headSha,
  protectedViolations = 0,
  signoffRequired = false,
  onRequestSignoff,
}: {
  readonly audit: BelaySessionAudit;
  readonly headSha: string | null;
  readonly protectedViolations?: number;
  readonly signoffRequired?: boolean;
  readonly onRequestSignoff?: () => void;
}) {
  const meta = AUDIT_STATUS_META[audit.auditStatus];
  const toneClass =
    meta.tone === "emerald"
      ? "border-emerald-500/40 bg-emerald-500/5 text-foreground"
      : meta.tone === "amber"
        ? "border-amber-500/45 bg-amber-500/10 text-foreground"
        : "";
  const { heading, detail } = auditBannerCopy(audit);
  const needsSignoff = signoffRequired && !audit.hasSignoff;
  const { scenarioCounts } = audit;

  return (
    <Alert variant={meta.alertVariant} className={`min-w-0 ${toneClass}`}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <AlertTitle className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs font-semibold">
            <span
              className={`inline-block size-2 shrink-0 rounded-full ${
                meta.tone === "emerald"
                  ? "bg-emerald-500"
                  : meta.tone === "amber"
                    ? "bg-amber-500"
                    : "bg-destructive"
              }`}
            />
            <span className="min-w-0 break-words">{heading}</span>
          </AlertTitle>
          <AlertDescription className="space-y-1.5 text-[11px]">
            <p className="break-words text-muted-foreground">{detail}</p>
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <Pill variant="outline" size="sm">
                HEAD {shortSha(headSha)}
              </Pill>
              <Pill variant="outline" size="sm">
                场景 PASS {scenarioCounts.pass} / STALE {scenarioCounts.stale ?? 0} / FAIL {scenarioCounts.fail} / BLOCKED {scenarioCounts.blocked}
              </Pill>
              <Badge variant={audit.openDebtCount > 0 ? "outline" : "secondary"}>
                债务 {audit.openDebtCount}
              </Badge>
              <Badge variant={audit.openBlockingFindings > 0 ? "destructive" : "secondary"}>
                阻断 {audit.openBlockingFindings}
              </Badge>
              {protectedViolations > 0 ? (
                <Badge variant="destructive">受保护越界 {protectedViolations}</Badge>
              ) : null}
              {audit.hasSignoff ? <Badge variant="secondary">已人工签收</Badge> : null}
            </div>
            {audit.auditStatus === "protected_violation" || protectedViolations > 0 ? (
              <p className="break-words text-destructive">
                检测到受保护路径（如 .belay/**、.git/**）或 Anti-Goodhart 告警，请还原后重跑门禁。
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
