import { useEffect, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { RadioGroup, RadioGroupItem } from "@bb-ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import {
  type OpenSpecChangeInfo,
  type ProjectConfig,
  TRACKS,
  type Track,
} from "../../lib/schemas.ts";
import { ResponsiveModal } from "./responsive-modal.tsx";
import { TRACK_LABELS } from "./status-badges.tsx";

export interface NewRunDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projects: readonly ProjectConfig[];
  readonly defaultBbProjectId?: string | null;
  readonly defaultTrack?: Track;
  readonly onCreated?: (runId: string) => void;
}

const TRACK_HINTS: Record<Track, string> = {
  lite: "单波实现 -> 快速门禁 -> Diff 守卫 -> 单次盲审 -> 归档提交",
  standard: "预检探路 -> 单写者波次 -> 双阶段盲审 -> 里程碑验收 -> 归档提交",
  strict: "规格前置审查 -> 预检 -> 波次 -> 外置 Holdout -> 收敛审查 -> 精简 -> 里程碑验收",
};

export function NewRunDialog({
  open,
  onOpenChange,
  projects,
  defaultBbProjectId = null,
  defaultTrack = "standard",
  onCreated,
}: NewRunDialogProps) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const [bbProjectId, setBbProjectId] = useState(
    defaultBbProjectId ?? projects[0]?.bbProjectId ?? "",
  );
  const [changes, setChanges] = useState<OpenSpecChangeInfo[]>([]);
  const [loadingChanges, setLoadingChanges] = useState(false);
  const [changeId, setChangeId] = useState("");
  const [title, setTitle] = useState("");
  const [track, setTrack] = useState<Track>(defaultTrack);
  const [scopeText, setScopeText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projectsRef = useRef(projects);
  projectsRef.current = projects;

  useEffect(() => {
    if (!open) return;
    const nextProj =
      defaultBbProjectId ??
      projectsRef.current.find((p) => p.bbProjectId)?.bbProjectId ??
      "";
    setBbProjectId(nextProj);
    setChangeId("");
    setTitle("");
    setScopeText("");
    setTrack(defaultTrack);
    setError(null);
  }, [defaultBbProjectId, defaultTrack, open]);

  useEffect(() => {
    if (!open || !bbProjectId) {
      setChanges([]);
      return;
    }
    let cancelled = false;
    setLoadingChanges(true);
    setChangeId("");
    setTitle("");
    void rpc
      .call("listProjectChanges", { bbProjectId })
      .then((res) => {
        if (cancelled) return;
        setChanges(res.changes);
        const firstChange = res.changes[0];
        if (firstChange) {
          setChangeId(firstChange.id);
          setTitle(firstChange.title);
        }
      })
      .catch(() => {
        if (!cancelled) setChanges([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingChanges(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bbProjectId, open, rpc]);

  const handleSubmit = async () => {
    if (!bbProjectId.trim()) {
      setError("请先选择一个 BB 项目。");
      return;
    }
    if (!changeId.trim()) {
      setError("请选择或输入 OpenSpec Change ID。");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const allowedScope = scopeText
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const selectedChange = changes.find((c) => c.id === changeId.trim());
      const detail = await rpc.call("startRun", {
        bbProjectId: bbProjectId.trim(),
        changeId: changeId.trim(),
        title: title.trim() || selectedChange?.title || changeId.trim(),
        track,
        ...(allowedScope.length > 0
          ? {
              waves: [
                {
                  title: title.trim() || selectedChange?.title || changeId.trim(),
                  taskItems: selectedChange?.taskItems ?? [],
                  allowedScope,
                  exemplars: [],
                  negativeCases: [],
                },
              ],
            }
          : {}),
      });
      onOpenChange(false);
      onCreated?.(detail.run.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title="启动 Spec Harness 硬闸门交付"
      description="绑定一个 OpenSpec 变更并由 Host 确定性状态机推进（本地提交，绝不执行 git push）。"
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(false)}
            className="sh-touch-btn h-9 flex-1 sm:flex-none px-3 text-xs"
          >
            取消
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={submitting}
            onClick={() => void handleSubmit()}
            className="sh-touch-btn h-9 flex-1 sm:flex-none px-3 text-xs"
          >
            {submitting ? "启动中..." : "启动硬闸门交付"}
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
          {error ? (
            <Alert variant="destructive">
              <AlertDescription className="sh-wrap-safe text-xs">
                {error}
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <Label className="text-xs">目标项目</Label>
            {projects.some((p) => p.bbProjectId) ? (
              <Select value={bbProjectId} onValueChange={setBbProjectId}>
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue placeholder="选择已注册项目" />
                </SelectTrigger>
                <SelectContent data-bb-plugin="spec-harness">
                  {projects
                    .filter((p) => Boolean(p.bbProjectId))
                    .map((p) => (
                      <SelectItem
                        key={p.projectKey}
                        value={p.bbProjectId ?? p.projectKey}
                      >
                        {p.displayName}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                value={bbProjectId}
                onChange={(e) => setBbProjectId(e.target.value)}
                placeholder="输入 BB Project ID（或在项目线程内打开 Spec Harness 标签页启动）"
                className="h-9 text-xs"
              />
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs">OpenSpec Change ID</Label>
              {loadingChanges ? (
                <span className="text-[11px] text-muted-foreground">
                  扫描 openspec/changes/...
                </span>
              ) : changes.length > 0 ? (
                <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                  发现 {changes.length} 个活跃变更
                </Badge>
              ) : null}
            </div>
            {changes.length > 0 ? (
              <Select
                value={changes.some((c) => c.id === changeId) ? changeId : ""}
                onValueChange={(val) => {
                  setChangeId(val);
                  const found = changes.find((c) => c.id === val);
                  if (found) setTitle(found.title);
                }}
              >
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue placeholder="选择活跃 OpenSpec Change" />
                </SelectTrigger>
                <SelectContent data-bb-plugin="spec-harness">
                  {changes.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.id} ({c.tasksCompleted}/{c.tasksTotal} 任务)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <Input
              value={changeId}
              onChange={(e) => setChangeId(e.target.value)}
              placeholder="例如: add-payment-retry"
              className="h-9 text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">交付标题 (可选)</Label>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="简短可读名称"
              className="h-9 text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">自适应交付轨</Label>
            <RadioGroup
              value={track}
              onValueChange={(v) => setTrack(v as Track)}
              className="space-y-2"
            >
              {TRACKS.map((t) => {
                const radioId = `sh-track-${t}`;
                return (
                  <label
                    key={t}
                    htmlFor={radioId}
                    className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border p-2.5 transition-colors hover:bg-accent/30"
                  >
                    <RadioGroupItem
                      id={radioId}
                      value={t}
                      className="mt-0.5 shrink-0"
                    />
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-medium">{TRACK_LABELS[t]}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {TRACK_HINTS[t]}
                      </div>
                    </div>
                  </label>
                );
              })}
            </RadioGroup>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">波次允许改动的路径范围 (可选，逗号或换行分隔)</Label>
            <Textarea
              value={scopeText}
              onChange={(e) => setScopeText(e.target.value)}
              placeholder="留空表示不限制范围；例如: src/billing/**, test/billing/**"
              rows={2}
              className="text-xs"
            />
          </div>
      </div>
    </ResponsiveModal>
  );
}
