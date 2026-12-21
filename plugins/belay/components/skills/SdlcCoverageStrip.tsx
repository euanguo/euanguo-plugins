import { Badge } from "@bb-ui/badge";
import { Card } from "@bb-ui/card";
import { Pill } from "@bb-ui/pill";
import {
  computeSdlcCoverage,
  type SdlcCoverageSkill,
} from "../../hooks/sdlc-coverage.ts";

/** Read-only 6-stage SDLC coverage grid with visibly dimmed uncovered stages. */
export function SdlcCoverageStrip({
  skills,
}: {
  readonly skills: readonly SdlcCoverageSkill[];
}) {
  const coverage = computeSdlcCoverage(skills);
  const gapCount = coverage.gapStages.length;
  return (
    <Card className="min-w-0 space-y-2 p-3">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-sm font-semibold text-foreground">6 阶段 SDLC 覆盖</h3>
          <p className="break-words text-[11px] text-muted-foreground">
            按 frontmatter.metadata.sdlcStage 统计；未声明或非法元数据降级归入 anytime。
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          <Pill variant="outline" size="sm">覆盖 {coverage.coveredCount}/6</Pill>
          <Badge variant={gapCount > 0 ? "outline" : "secondary"}>
            {gapCount > 0 ? `${gapCount} 个阶段未覆盖` : "全阶段覆盖"}
          </Badge>
          <Pill variant="secondary" size="sm">anytime {coverage.anytimeCount}</Pill>
        </div>
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-6">
        {coverage.stages.map((stage) => (
          <div
            key={stage.stage}
            className={`min-w-0 rounded-md border p-2 ${
              stage.covered
                ? "border-border bg-muted/30"
                : "border-dashed border-border/70 opacity-50"
            }`}
          >
            <div className="flex min-w-0 items-center justify-between gap-1">
              <span className="min-w-0 truncate text-[11px] font-medium text-foreground">
                {stage.label}
              </span>
              <Badge variant={stage.covered ? "secondary" : "outline"}>{stage.count}</Badge>
            </div>
            <p className="truncate text-[10px] text-muted-foreground" title={stage.skills.join(", ")}>
              {stage.covered ? stage.skills.join(" · ") : "未覆盖"}
            </p>
          </div>
        ))}
      </div>
    </Card>
  );
}
