import { useMemo, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  SettingsRow,
  SettingsRowList,
} from "@bb-ui/settings-section";
import { Switch } from "@bb-ui/switch";
import type {
  EvolveSettingsDto,
  ProjectActivationMode,
  ProjectSummary,
} from "../../lib/schemas/evolve.ts";
import { shortenHomePath } from "../../lib/ui/provider-options.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { StorageRootDialog } from "../workbench/storage-root-dialog.tsx";

interface ProjectActivationManagerProps {
  readonly settings: EvolveSettingsDto;
  readonly projects: readonly ProjectSummary[];
  readonly onUpdated: () => void;
  readonly maxListHeightClass?: string;
  readonly containedScroll?: boolean;
}

export function ProjectActivationManager({
  settings,
  projects,
  onUpdated,
  maxListHeightClass = "max-h-72",
  containedScroll = false,
}: ProjectActivationManagerProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const [filter, setFilter] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [storageProject, setStorageProject] = useState<ProjectSummary | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const visibleProjects = useMemo(
    () => projects.filter((p) => !p.isImplicitMember),
    [projects],
  );
  const enabledCount = visibleProjects.filter((p) => p.enabled).length;

  const filteredProjects = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return visibleProjects;
    return visibleProjects.filter(
      (p) =>
        p.displayName.toLowerCase().includes(q) ||
        p.projectKey.toLowerCase().includes(q) ||
        (p.normalizedRemote ?? "").toLowerCase().includes(q),
    );
  }, [filter, visibleProjects]);

  const handleToggleProject = async (projectKey: string, enabled: boolean) => {
    setBusyKey(projectKey);
    setActionError(null);
    try {
      await rpc.call("setProjectActivation", { projectKey, enabled });
      onUpdated();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleBatch = async (
    action: "enable_all" | "disable_all" | "switch_mode",
    mode?: ProjectActivationMode,
  ) => {
    setBusyKey(action);
    setActionError(null);
    try {
      await rpc.call("batchSetProjectActivation", {
        action,
        ...(mode !== undefined ? { mode } : {}),
      });
      onUpdated();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-3" data-bb-plugin="evolve">
      <SettingsRowList>
        <SettingsRow className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="font-medium text-foreground">新项目默认启用策略</div>
            <div className="text-xs text-muted-foreground">
              未开启的项目会在侧栏隐藏，且不向 Agent 注入上下文/工具或触发 Closeout
            </div>
          </div>
          <Select
            value={settings.activationMode}
            disabled={busyKey !== null}
            onValueChange={(val) =>
              void handleBatch("switch_mode", val as ProjectActivationMode)
            }
          >
            <SelectTrigger className="w-full sm:w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent data-bb-plugin="evolve">
              <SelectItem value="all_except_excluded">
                默认开启全部（排除关闭的项目）
              </SelectItem>
              <SelectItem value="allowlist">
                仅在已勾选项目中开启（推荐精简）
              </SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsRowList>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-0 flex-1 sm:min-w-[180px]">
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="过滤项目名 / key / 仓库..."
            className="h-8 text-xs"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" className="text-[11px]">
            已开启 {enabledCount}/{visibleProjects.length}
          </Badge>
          <Button
            size="sm"
            variant="outline"
            disabled={
              busyKey !== null ||
              visibleProjects.length === 0 ||
              enabledCount === visibleProjects.length
            }
            onClick={() => void handleBatch("enable_all")}
          >
            全部开启
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={
              busyKey !== null || visibleProjects.length === 0 || enabledCount === 0
            }
            onClick={() => void handleBatch("disable_all")}
          >
            全部关闭
          </Button>
        </div>
      </div>

      {actionError ? (
        <Alert variant="destructive">
          <Icon name="AlertCircle" className="size-4" />
          <AlertDescription className="text-xs">{actionError}</AlertDescription>
        </Alert>
      ) : null}

      {filteredProjects.length === 0 ? (
        <EmptyState
          icon="FolderGit"
          message="没有匹配的 BB 项目；可尝试清空过滤条件或点击扫描 Worktrees。"
        />
      ) : (
        <ScrollArea
          className="rounded-md border border-border"
          viewportProps={{
            className: containedScroll
              ? `${maxListHeightClass} h-auto overscroll-contain`
              : `${maxListHeightClass} h-auto`,
          }}
        >
          <div className="divide-y divide-border/70">
            {filteredProjects.map((proj) => (
              <div
                key={proj.projectKey}
                className="flex items-center justify-between gap-3 py-2 pl-3 pr-3.5 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Icon
                      name={
                        proj.topology === "composite-workspace"
                          ? "Layers"
                          : "FolderGit"
                      }
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="truncate font-medium text-foreground">
                      {proj.displayName}
                    </span>
                    <Pill variant="outline" size="sm">
                      {proj.topology === "composite-workspace"
                        ? `多仓 · ${proj.members.length} 仓`
                        : `${proj.worktrees.length}wt`}
                    </Pill>
                    {proj.enabled &&
                    proj.activationReason === "inherited-member" ? (
                      <Badge
                        variant="outline"
                        className="evolve-badge-info border-0 px-1.5 py-0 text-[10px]"
                      >
                        继承开启
                      </Badge>
                    ) : null}
                    {!proj.enabled ? (
                      <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                        {proj.activationReason === "explicit-disabled"
                          ? "手动关闭"
                          : "已关闭"}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="truncate font-mono text-[10px] text-muted-foreground">
                    {proj.normalizedRemote ??
                      (proj.topology === "composite-workspace"
                        ? `${proj.members.map((m) => m.dirName).join(", ") || proj.projectKey}`
                        : proj.projectKey)}
                    {proj.customEvolveRoot ? (
                      <span className="ml-1.5 text-primary">
                        · 自定义外置：{shortenHomePath(proj.customEvolveRoot)}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    size="sm"
                    variant={proj.customEvolveRoot ? "secondary" : "ghost"}
                    className="h-7 px-2 text-[11px]"
                    disabled={busyKey !== null}
                    onClick={() => setStorageProject(proj)}
                  >
                    <Icon name="FolderSync" className="mr-1 size-3" />
                    外置目录
                  </Button>
                  <Switch
                    checked={proj.enabled}
                    disabled={busyKey !== null}
                    aria-label={`切换 ${proj.displayName} 的 Evolve 开启状态`}
                    onCheckedChange={(checked) =>
                      void handleToggleProject(proj.projectKey, checked)
                    }
                  />
                </div>
              </div>
            ))}
          </div>
        </ScrollArea>
      )}

      <StorageRootDialog
        open={storageProject !== null}
        onOpenChange={(open) => {
          if (!open) setStorageProject(null);
        }}
        project={storageProject}
        trackTask={false}
        onUpdated={() => {
          onUpdated();
        }}
      />
    </div>
  );
}
