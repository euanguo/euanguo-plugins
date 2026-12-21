import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@bb-ui/collapsible";
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { SkillAuditFinding } from "../../belay-core/domain/index.ts";
import { toBelayRpcMethodName } from "../../lib/rpc-contracts.ts";
import {
  SKILL_SOURCE_LABELS,
  countSkillFindings,
  type ListedSkillSummary,
} from "../../hooks/catalog-logic.ts";
import { SDLC_STAGE_LABELS, parseSkillSdlcMetadata } from "../../hooks/sdlc-coverage.ts";
import { BELAY_RETRY_ICON } from "../ui/belay-glyphs.tsx";
import { SdlcCoverageStrip } from "./SdlcCoverageStrip.tsx";

/** Space 2: agentskills.io L1-L3 discovery & supply-chain security audit. */

type AuditFilter = "all" | "warn" | "error";

interface AuditedSkillEntry {
  readonly skill: ListedSkillSummary;
  readonly findings: readonly SkillAuditFinding[];
  readonly error: string | null;
}

const AUDIT_CONCURRENCY = 4;

const FILTERS: readonly { readonly id: AuditFilter; readonly label: string }[] = [
  { id: "all", label: "全部" },
  { id: "warn", label: "仅告警" },
  { id: "error", label: "错误" },
];

export function SkillsAuditView({
  repoPath,
  hostId,
  projectName,
  refreshToken = 0,
}: {
  readonly repoPath: string | null;
  readonly hostId: string | null;
  readonly projectName: string | null;
  readonly refreshToken?: number;
}) {
  const rpc = useRpc();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const requestRef = useRef(0);

  const [filter, setFilter] = useState<AuditFilter>("all");
  const [entries, setEntries] = useState<readonly AuditedSkillEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localTick, setLocalTick] = useState(0);

  const runAudit = useCallback(async () => {
    if (!repoPath) {
      setEntries([]);
      setError(null);
      setLoading(false);
      return;
    }
    const reqId = requestRef.current + 1;
    requestRef.current = reqId;
    setLoading(true);
    setError(null);

    try {
      const listRes = (await rpcRef.current.call(
        toBelayRpcMethodName("skills.list"),
        { repoPath, ...(hostId ? { hostId } : {}), includeGlobal: true } as never,
      )) as { readonly skills: readonly ListedSkillSummary[] };
      if (reqId !== requestRef.current) return;

      const skills = listRes.skills ?? [];
      const results = new Array<AuditedSkillEntry>(skills.length);
      let cursor = 0;

      const worker = async () => {
        while (cursor < skills.length) {
          const index = cursor;
          cursor += 1;
          const skill = skills[index];
          if (!skill) continue;
          try {
            const auditRes = (await rpcRef.current.call(
              toBelayRpcMethodName("skills.audit"),
              { repoPath, dirPath: skill.rootDir, ...(hostId ? { hostId } : {}) } as never,
            )) as { readonly findings: readonly SkillAuditFinding[] };
            results[index] = { skill, findings: auditRes.findings ?? [], error: null };
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            results[index] = { skill, findings: [], error: msg || "审计失败" };
          }
        }
      };

      const workerCount = Math.min(AUDIT_CONCURRENCY, Math.max(1, skills.length));
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      if (reqId !== requestRef.current) return;
      setEntries(results);
    } catch (err) {
      if (reqId !== requestRef.current) return;
      setError(err instanceof Error ? err.message : "技能扫描失败");
      setEntries([]);
    } finally {
      if (reqId === requestRef.current) setLoading(false);
    }
  }, [repoPath, hostId]);

  useEffect(() => {
    void refreshToken;
    void localTick;
    void runAudit();
  }, [runAudit, refreshToken, localTick]);

  const totals = useMemo(() => {
    let errors = 0;
    let warns = 0;
    let clean = 0;
    for (const entry of entries) {
      const counts = countSkillFindings(entry.findings);
      errors += counts.errors;
      warns += counts.warns;
      if (counts.total === 0 && !entry.error) clean += 1;
    }
    return { skills: entries.length, errors, warns, clean };
  }, [entries]);

  const visibleEntries = useMemo(() => {
    return entries.filter((entry) => {
      if (filter === "all") return true;
      const counts = countSkillFindings(entry.findings);
      if (filter === "error") return counts.errors > 0 || entry.error !== null;
      return counts.warns > 0 || counts.errors > 0 || entry.error !== null;
    });
  }, [entries, filter]);

  if (!repoPath) {
    return (
      <EmptyStatePanel className="space-y-1.5 text-left">
        <p className="text-sm font-medium text-foreground">请先选择一个项目工作区</p>
        <p className="text-xs text-muted-foreground">
          在右上角选择项目后，Belay 将扫描其仓库与全局目录下的 agentskills.io L1–L3 技能并执行供应链安全体检。
        </p>
      </EmptyStatePanel>
    );
  }

  return (
    <div className="belay-scroll flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-3">
        <div className="min-w-0 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <h2 className="text-sm font-semibold text-foreground">技能体检（agentskills.io L1–L3）</h2>
            {projectName ? <Pill variant="outline" size="sm">{projectName}</Pill> : null}
          </div>
          <p className="truncate font-mono text-[11px] text-muted-foreground" title={repoPath}>
            {repoPath}
          </p>
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <Pill variant="outline" size="sm">技能 {totals.skills}</Pill>
            <Badge variant={totals.errors > 0 ? "destructive" : "secondary"}>错误项 {totals.errors}</Badge>
            <Badge variant={totals.warns > 0 ? "outline" : "secondary"}>告警项 {totals.warns}</Badge>
            <Pill variant="secondary" size="sm">纯净技能 {totals.clean}</Pill>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {FILTERS.map((entry) => (
            <Button
              key={entry.id}
              type="button"
              size="sm"
              variant={filter === entry.id ? "secondary" : "ghost"}
              onClick={() => setFilter(entry.id)}
            >
              {entry.label}
            </Button>
          ))}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading}
            className="gap-1"
            onClick={() => setLocalTick((n) => n + 1)}
          >
            <Icon name={BELAY_RETRY_ICON} className="size-3.5" aria-hidden="true" />
            <span>{loading ? "扫描中…" : "重新扫描"}</span>
          </Button>
        </div>
      </div>

      {entries.length > 0 ? (
        <SdlcCoverageStrip skills={entries.map((entry) => entry.skill)} />
      ) : null}

      {error ? (
        <EmptyState message={error} />
      ) : loading && entries.length === 0 ? (
        <EmptyState message="正在扫描与审计 agentskills.io 技能包…" />
      ) : visibleEntries.length === 0 ? (
        <EmptyState message={entries.length === 0 ? "未发现任何技能包。" : "当前筛选下没有命中的技能。"} />
      ) : (
        <div className="space-y-2 pb-2">
          {visibleEntries.map((entry) => {
            const counts = countSkillFindings(entry.findings);
            const sourceMeta = SKILL_SOURCE_LABELS[entry.skill.source];
            const sdlc = parseSkillSdlcMetadata(entry.skill.frontmatter.metadata);
            return (
              <Collapsible key={`${entry.skill.source}:${entry.skill.rootDir}`} defaultOpen={counts.errors > 0}>
                <Card className="min-w-0 space-y-1.5 p-2.5">
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-foreground">{entry.skill.name}</span>
                        <Badge variant={sourceMeta.variant}>{sourceMeta.label}</Badge>
                        {counts.errors > 0 ? <Badge variant="destructive">{counts.errors} 错误</Badge> : null}
                        {counts.warns > 0 ? <Badge variant="outline">{counts.warns} 告警</Badge> : null}
                        {counts.total === 0 && !entry.error ? <Badge variant="secondary">通过</Badge> : null}
                        {sdlc.stages.length > 0 ? (
                          <Pill variant="outline" size="sm">
                            SDLC · {sdlc.stages.map((stage) => SDLC_STAGE_LABELS[stage]).join("/")}
                          </Pill>
                        ) : null}
                        {sdlc.strictness !== "unknown" ? (
                          <Pill variant="secondary" size="sm">{sdlc.strictness}</Pill>
                        ) : null}
                        {sdlc.invocation !== "unknown" ? (
                          <Pill variant="outline" size="sm">{sdlc.invocation}</Pill>
                        ) : null}
                      </div>
                      <p className="break-words text-[11px] text-muted-foreground">
                        {entry.skill.frontmatter.description}
                      </p>
                      <p className="truncate font-mono text-[11px] text-muted-foreground" title={entry.skill.rootDir}>
                        {entry.skill.rootDir}
                      </p>
                    </div>
                    {entry.findings.length > 0 || entry.error ? (
                      <CollapsibleTrigger asChild>
                        <Button type="button" size="sm" variant="ghost" className="shrink-0 gap-1 [&[data-state=open]>svg]:rotate-180">
                          <span>明细</span>
                          <Icon name="ChevronDown" className="size-3.5 transition-transform" aria-hidden="true" />
                        </Button>
                      </CollapsibleTrigger>
                    ) : null}
                  </div>
                  <CollapsibleContent className="space-y-1.5 pt-1">
                    {entry.error ? (
                      <p className="break-words text-[11px] text-destructive">审计异常：{entry.error}</p>
                    ) : null}
                    {entry.findings.map((finding) => (
                      <div
                        key={`${entry.skill.name}:${finding.ruleId}:${finding.file}:${finding.line ?? 0}:${finding.evidence.slice(0, 48)}`}
                        className="min-w-0 space-y-0.5 rounded-md border border-border bg-muted/40 p-2 text-[11px]"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <Badge variant={finding.severity === "error" ? "destructive" : "outline"}>
                            {finding.severity}
                          </Badge>
                          <Pill variant="outline" size="sm">{finding.ruleId}</Pill>
                          <span className="break-all font-mono text-muted-foreground">
                            {finding.file}
                            {finding.line ? `:${finding.line}` : ""}
                          </span>
                        </div>
                        <p className="break-words text-foreground">证据：{finding.evidence}</p>
                        <p className="break-words text-muted-foreground">建议：{finding.suggestion}</p>
                      </div>
                    ))}
                  </CollapsibleContent>
                </Card>
              </Collapsible>
            );
          })}
        </div>
      )}
    </div>
  );
}
