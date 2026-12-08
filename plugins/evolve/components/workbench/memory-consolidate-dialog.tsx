import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Switch } from "@bb-ui/switch";
import { useOptionalEvolveTasks } from "../../hooks/use-evolve-tasks.tsx";
import type {
  ConsolidateReportDto,
  ConsolidationMode,
} from "../../lib/schemas/evolve.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

interface MemoryConsolidateDialogProps {
  readonly projectKey: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConsolidated: () => void;
}

export function MemoryConsolidateDialog({
  projectKey,
  open,
  onOpenChange,
  onConsolidated,
}: MemoryConsolidateDialogProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const taskActivity = useOptionalEvolveTasks();
  const runTrackedTask = taskActivity?.runTrackedTask ?? null;

  const [mode, setMode] = useState<ConsolidationMode>("auto");
  const [forceFold, setForceFold] = useState(false);
  const [upgradeExtractiveWithLlm, setUpgradeExtractiveWithLlm] =
    useState(false);
  const [busy, setBusy] = useState<"dry" | "run" | null>(null);
  const [report, setReport] = useState<ConsolidateReportDto | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const run = async (dryRun: boolean) => {
    setBusy(dryRun ? "dry" : "run");
    setErrorMsg(null);
    try {
      const exec = () =>
        rpc.call("consolidateMemories", {
          projectKey,
          mode,
          dryRun,
          forceFold,
          upgradeExtractiveWithLlm,
        });

      const res = runTrackedTask
        ? await runTrackedTask({
            kind: "consolidate",
            title: dryRun
              ? `预演记忆分层与 Fuzzy 聚簇 (${mode})`
              : `执行记忆分层与 Fuzzy 聚簇 (${mode})`,
            projectKey,
            cancellable: false,
            initialLog: `mode=${mode}, forceFold=${String(forceFold)}, llmUpgrade=${String(upgradeExtractiveWithLlm)}`,
            task: async () => {
              const out = await exec();
              return {
                result: out,
                summary: `${dryRun ? "[Dry-Run] " : ""}新增 Fuzzy ${out.summary.fuzzyCreated} 个 · 折叠成员 ${out.summary.membersFolded} 条 · 降温 Warm ${out.summary.demotedToWarm} 条`,
              };
            },
          })
        : await exec();

      setReport(res);
      if (!dryRun) {
        onConsolidated();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" data-bb-plugin="evolve">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">
            记忆整理与 Fuzzy 主题聚类
          </DialogTitle>
          <DialogDescription className="text-xs">
            动态归类无主题条目、按新鲜度将低频记忆降温为 Warm 并聚类折叠为 Fuzzy 主题概要节点（默认不改变 P=-1 置顶约束与冲突记忆）。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-xs">
          <div className="grid gap-3 rounded-md border border-border bg-muted/20 p-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs">归纳模式</Label>
              <Select
                value={mode}
                onValueChange={(v) => setMode(v as ConsolidationMode)}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="evolve">
                  <SelectItem value="auto">
                    自动（优先大模型，未配则退化为本地抽提）
                  </SelectItem>
                  <SelectItem value="extractive">
                    纯本地零成本抽提 (Extractive)
                  </SelectItem>
                  <SelectItem value="llm">
                    大模型语义摘要 + 冲突检测 (LLM)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-foreground">
                  忽略年龄阈值强制折叠 (Force Fold)
                </span>
                <Switch
                  checked={forceFold}
                  onCheckedChange={setForceFold}
                  disabled={busy !== null}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-foreground">
                  用模型升级既有 Extractive 摘要
                </span>
                <Switch
                  checked={upgradeExtractiveWithLlm}
                  onCheckedChange={setUpgradeExtractiveWithLlm}
                  disabled={busy !== null || mode === "extractive"}
                />
              </div>
            </div>
          </div>

          {errorMsg ? (
            <Alert variant="destructive">
              <Icon name="AlertCircle" className="size-4" />
              <AlertDescription className="text-xs">{errorMsg}</AlertDescription>
            </Alert>
          ) : null}

          {report ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Badge
                    variant="outline"
                    className={
                      report.dryRun
                        ? "evolve-badge-info border-0"
                        : "evolve-badge-success border-0"
                    }
                  >
                    {report.dryRun ? "试运行预览 (未写入)" : "整理已提交落盘"}
                  </Badge>
                  <Pill variant="outline" size="sm">
                    模式 {report.effectiveMode}
                  </Pill>
                </div>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {report.generatedAt.slice(0, 19).replace("T", " ")}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-5">
                <div className="rounded border border-border p-2">
                  <div className="text-[10px] text-muted-foreground">扫描原子</div>
                  <div className="evolve-tabular text-sm font-semibold">
                    {report.summary.scannedAtomic}
                  </div>
                </div>
                <div className="rounded border border-border p-2">
                  <div className="text-[10px] text-muted-foreground">动态归类</div>
                  <div className="evolve-tabular text-sm font-semibold">
                    {report.summary.classifiedUpdated}
                  </div>
                </div>
                <div className="rounded border border-border p-2">
                  <div className="text-[10px] text-muted-foreground">降温 Warm</div>
                  <div className="evolve-tabular text-sm font-semibold">
                    {report.summary.demotedToWarm}
                  </div>
                </div>
                <div className="rounded border border-border p-2">
                  <div className="text-[10px] text-muted-foreground">
                    聚簇 新建/吸收
                  </div>
                  <div className="evolve-tabular text-sm font-semibold evolve-text-info">
                    {report.summary.fuzzyCreated} / {report.summary.fuzzyUpdated}
                  </div>
                </div>
                <div className="rounded border border-border p-2">
                  <div className="text-[10px] text-muted-foreground">折叠入 Deep</div>
                  <div className="evolve-tabular text-sm font-semibold">
                    {report.summary.membersFolded}
                  </div>
                </div>
              </div>

              {report.llmConflictsDetected.length > 0 ? (
                <Alert className="evolve-surface-warning">
                  <Icon name="AlertTriangle" className="size-4" />
                  <AlertTitle className="text-xs">
                    检测到簇内语义冲突，已跳过折叠 ({report.summary.skippedConflicts})
                  </AlertTitle>
                  <AlertDescription className="text-[11px]">
                    {report.llmConflictsDetected
                      .map((c) => `${c.fuzzyTopic} (${c.memberIds.length} 条)`)
                      .join(" · ")}
                  </AlertDescription>
                </Alert>
              ) : null}

              {report.actions.length > 0 ? (
                <ScrollArea
                  viewportProps={{
                    className: "max-h-56 h-auto overscroll-contain",
                  }}
                >
                  <div className="space-y-1.5 pr-2">
                    {report.actions.map((act) => (
                      <div
                        key={`${act.action}:${act.fuzzyId}`}
                        className="space-y-1 rounded-md border border-border p-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              variant="outline"
                              className="evolve-badge-info border-0 px-1.5 py-0 text-[10px]"
                            >
                              {act.action}
                            </Badge>
                            <span className="font-medium text-foreground">
                              {act.topic}
                            </span>
                            <Pill variant="outline" size="sm">
                              {act.memberIds.length} 成员
                            </Pill>
                          </div>
                          <span className="font-mono text-[10px] text-muted-foreground">
                            {act.synthesisMode}
                            {act.fallbackReason ? ` (${act.fallbackReason})` : ""}
                          </span>
                        </div>
                        <div className="line-clamp-2 text-[11px] text-muted-foreground">
                          {act.summaryPreview}
                        </div>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              ) : null}
            </div>
          ) : null}
        </div>

        <DialogFooter className="gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={busy !== null}
            onClick={() => void run(true)}
          >
            {busy === "dry" ? "预览中..." : "试运行预览 (Dry-Run)"}
          </Button>
          <Button
            size="sm"
            disabled={busy !== null}
            onClick={() => void run(false)}
          >
            {busy === "run" ? "执行整理中..." : "立即执行整理"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
