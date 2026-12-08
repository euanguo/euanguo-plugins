import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Switch } from "@bb-ui/switch";
import { useOptionalEvolveTasks } from "../../hooks/use-evolve-tasks.tsx";
import type {
  ProjectStorageUpdateResultDto,
  ProjectSummary,
} from "../../lib/schemas/evolve.ts";
import { copyToClipboard } from "../../lib/ui/format.ts";
import { formatBytes, shortenHomePath } from "../../lib/ui/provider-options.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

export function ExternalStorageCard({
  project,
  onConfigure,
}: {
  readonly project: ProjectSummary;
  readonly onConfigure: () => void;
}) {
  const status = project.storageStatus;
  const slots = status?.slots ?? [];
  const totalBytes = status?.totalBytes ?? 0;
  const isCustom = status?.isCustomRoot ?? Boolean(project.customEvolveRoot);
  const [copiedPath, setCopiedPath] = useState(false);

  return (
    <Card className="min-w-0">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <CardTitle className="flex items-center gap-1.5 text-sm font-semibold">
                <Icon name="FolderSync" className="size-4 text-primary" />
                外置存储矩阵
              </CardTitle>
              <Badge
                variant="outline"
                className={
                  isCustom
                    ? "evolve-badge-info border-0 px-1.5 py-0 text-[10px]"
                    : "px-1.5 py-0 text-[10px]"
                }
              >
                {isCustom ? "项目自定义目录" : "默认 BB 插件目录"}
              </Badge>
              <Badge
                variant="secondary"
                className="evolve-tabular px-1.5 py-0 text-[10px]"
              >
                {formatBytes(totalBytes)}
              </Badge>
            </div>
            <CardDescription className="flex flex-wrap items-center gap-1.5 break-all font-mono text-[11px]">
              <span>{shortenHomePath(project.evolveRoot)}</span>
              <Button
                size="sm"
                variant="ghost"
                className="h-5 px-1 text-[10px]"
                onClick={() =>
                  void copyToClipboard(project.evolveRoot).then((ok) => {
                    if (ok) {
                      setCopiedPath(true);
                      setTimeout(() => setCopiedPath(false), 1200);
                    }
                  })
                }
              >
                <Icon name={copiedPath ? "Check" : "Copy"} className="size-3" />
              </Button>
            </CardDescription>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-7 shrink-0 text-xs"
            onClick={onConfigure}
          >
            <Icon name="Settings" className="mr-1 size-3.5" />
            更换外置目录
          </Button>
        </div>
      </CardHeader>

      <CardContent>
        {slots.length === 0 ? (
          <div className="rounded border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
            将在首次写入记忆或 Wiki 时按需初始化 6 个标准外置槽位（`memory.db` / `telemetry` / `workflow.db` / `wiki/` / `overlays/` / `exports/`）。
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {slots.map((slot) => (
              <div
                key={slot.key}
                className="flex flex-col justify-between gap-1 rounded-md border border-border/80 bg-muted/20 p-2 text-xs"
                title={slot.path}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-mono text-[11px] font-medium text-foreground">
                    {slot.label}
                  </span>
                  <span
                    className={
                      slot.exists
                        ? "inline-block size-2 shrink-0 rounded-full bg-emerald-500"
                        : "inline-block size-2 shrink-0 rounded-full bg-muted-foreground/35"
                    }
                    title={slot.exists ? "已就绪" : "尚未创建"}
                  />
                </div>
                <div className="evolve-tabular text-[10px] text-muted-foreground">
                  {slot.exists ? formatBytes(slot.bytes) : "按需惰性创建"}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function StorageRootDialog({
  open,
  onOpenChange,
  project,
  onUpdated,
  trackTask = true,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly project: ProjectSummary | null;
  readonly onUpdated: (result?: ProjectStorageUpdateResultDto) => void;
  readonly trackTask?: boolean;
}) {
  const rpc = useRpc<EvolveRpcContract>();
  const taskActivity = useOptionalEvolveTasks();
  const runTrackedTask = taskActivity?.runTrackedTask ?? null;

  const [pathDraft, setPathDraft] = useState("");
  const [migrateExisting, setMigrateExisting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ProjectStorageUpdateResultDto | null>(null);

  useEffect(() => {
    if (!open || !project) return;
    setPathDraft(project.customEvolveRoot ?? project.evolveRoot);
    setMigrateExisting(true);
    setErrorMsg(null);
    setLastResult(null);
  }, [open, project]);

  if (!project) return null;

  const submitChange = async (customEvolveRoot: string | null) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const exec = async () =>
        rpc.call("setProjectStorageRoot", {
          projectKey: project.projectKey,
          customEvolveRoot,
          migrateExisting,
        });

      const res =
        trackTask && runTrackedTask
          ? await runTrackedTask({
              kind: "storage",
              title: customEvolveRoot
                ? `切换「${project.displayName}」外置目录`
                : `恢复「${project.displayName}」默认外置目录`,
              projectKey: project.projectKey,
              projectName: project.displayName,
              cancellable: false,
              initialLog: customEvolveRoot
                ? `目标目录：${customEvolveRoot}（迁移=${String(migrateExisting)}）`
                : `恢复默认：${project.defaultEvolveRoot ?? project.evolveRoot}`,
              task: async () => {
                const out = await exec();
                return {
                  result: out,
                  summary: `已切换到 ${shortenHomePath(out.project.evolveRoot)}（迁移 ${out.migratedItems.length} 项）`,
                };
              },
            })
          : await exec();

      setLastResult(res);
      onUpdated(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" data-bb-plugin="evolve">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">
            配置项目外置存储目录 · {project.displayName}
          </DialogTitle>
          <DialogDescription className="text-xs">
            按项目维度指定专属外部存储位置（例如团队共享网盘挂载目录或自定义磁盘路径）。服务端强制校验零侵入策略：严禁指向任何业务仓库、Worktree 或未受管 .git 仓库内部。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-xs">
          {errorMsg ? (
            <Alert variant="destructive">
              <Icon name="AlertCircle" className="size-4" />
              <AlertTitle className="text-xs">目录校验或迁移失败</AlertTitle>
              <AlertDescription className="break-all text-xs">
                {errorMsg}
              </AlertDescription>
            </Alert>
          ) : null}

          {lastResult ? (
            <Alert>
              <Icon name="Check" className="evolve-text-success size-4" />
              <AlertTitle className="text-xs">外置存储路径已生效</AlertTitle>
              <AlertDescription className="space-y-1 text-xs">
                <div className="break-all font-mono text-[11px]">
                  {shortenHomePath(lastResult.project.evolveRoot)}
                </div>
                <div className="text-muted-foreground">
                  {lastResult.attachedExistingStore
                    ? "已挂载目标目录中已有的 Evolve 外置库（未覆盖现有数据）。"
                    : lastResult.migratedItems.length > 0
                      ? `已安全拷贝 ${lastResult.migratedItems.length} 项历史数据：${lastResult.migratedItems.join(", ")}`
                      : "新目录已完成初始化，历史原目录数据仍保持未删除。"}
                </div>
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="space-y-1 rounded-md border border-border/80 bg-muted/20 p-2.5 text-[11px]">
            <div className="text-muted-foreground">默认外置根目录：</div>
            <div className="break-all font-mono text-foreground/90">
              {shortenHomePath(project.defaultEvolveRoot ?? project.evolveRoot)}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">自定义外置目录绝对路径（支持 ~ 展开）</Label>
            <Input
              value={pathDraft}
              onChange={(e) => setPathDraft(e.target.value)}
              placeholder="/Users/example/evolve-stores/acme-app"
              className="h-8 font-mono text-xs"
            />
          </div>

          <div className="flex items-center justify-between gap-3 rounded-md border border-border/80 px-3 py-2">
            <div className="space-y-0.5">
              <div className="font-medium text-foreground">
                迁移现有外置记忆、Wiki 与规则数据
              </div>
              <div className="text-[11px] text-muted-foreground">
                拷贝到新目录（目标已有文件时保留不覆盖）；原目录保留作为备份。
              </div>
            </div>
            <Switch
              checked={migrateExisting}
              disabled={busy}
              onCheckedChange={setMigrateExisting}
            />
          </div>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {project.customEvolveRoot ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-8 text-xs"
              disabled={busy}
              onClick={() => void submitChange(null)}
            >
              <Icon name="RotateCcw" className="mr-1.5 size-3.5" />
              恢复默认目录
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              关闭
            </Button>
            <Button
              size="sm"
              className="h-8 text-xs"
              disabled={busy || !pathDraft.trim()}
              onClick={() => void submitChange(pathDraft.trim())}
            >
              {busy ? "校验并应用中..." : "保存外置目录"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
