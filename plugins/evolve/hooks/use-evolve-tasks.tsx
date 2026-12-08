import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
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
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { ScrollArea } from "@bb-ui/scroll-area";
import { formatRelativeTime } from "../lib/ui/format.ts";

export type EvolveTaskKind =
  | "consolidate"
  | "codegraph"
  | "export"
  | "lint-sync"
  | "closeout"
  | "probe"
  | "storage"
  | "workflow";

export type EvolveTaskStatus = "running" | "success" | "cancelled" | "error";

export interface EvolveTaskLogEntry {
  readonly id: string;
  readonly text: string;
}

export interface EvolveTaskRecord {
  readonly id: string;
  readonly kind: EvolveTaskKind;
  readonly title: string;
  readonly projectKey?: string;
  readonly projectName?: string;
  readonly modelHint?: string;
  readonly status: EvolveTaskStatus;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly durationMs?: number;
  readonly logs: ReadonlyArray<EvolveTaskLogEntry>;
  readonly summary?: string;
  readonly error?: string;
  readonly cancellable: boolean;
}

export interface RunTrackedTaskOptions<T> {
  readonly kind: EvolveTaskKind;
  readonly title: string;
  readonly projectKey?: string;
  readonly projectName?: string;
  readonly modelHint?: string;
  readonly cancellable?: boolean;
  readonly initialLog?: string;
  readonly task: (ctx: {
    readonly signal: AbortSignal;
    readonly log: (line: string) => void;
  }) => Promise<{ readonly result: T; readonly summary?: string }>;
}

interface EvolveTaskContextValue {
  readonly tasks: ReadonlyArray<EvolveTaskRecord>;
  readonly runningCount: number;
  readonly activeElapsedSec: number;
  readonly dialogOpen: boolean;
  readonly setDialogOpen: (open: boolean) => void;
  readonly runTrackedTask: <T>(opts: RunTrackedTaskOptions<T>) => Promise<T>;
  readonly cancelTask: (taskId: string) => void;
  readonly clearCompleted: () => void;
}

const TaskActivityContext = createContext<EvolveTaskContextValue | null>(null);

const KIND_LABELS: Record<EvolveTaskKind, string> = {
  consolidate: "记忆聚类",
  codegraph: "CodeGraph",
  export: "知识导出",
  "lint-sync": "Lint/Wiki 同步",
  closeout: "Closeout 提炼",
  probe: "模型探活",
  storage: "外置存储",
  workflow: "Workflow 调度",
};

const MAX_TASKS = 30;
const MAX_LOGS_PER_TASK = 80;

function formatDurationMs(ms: number): string {
  const sec = Math.max(0, ms / 1000);
  if (sec < 10) return `${sec.toFixed(1)}s`;
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${m}m${rem}s`;
}

export function EvolveTaskActivityProvider({
  children,
  defaultModelHint,
}: {
  readonly children: ReactNode;
  readonly defaultModelHint?: string;
}) {
  const [tasks, setTasks] = useState<EvolveTaskRecord[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const seqRef = useRef(0);

  const runningTasks = useMemo(
    () => tasks.filter((t) => t.status === "running"),
    [tasks],
  );
  const runningCount = runningTasks.length;

  useEffect(() => {
    if (runningCount === 0) return;
    setNowTick(Date.now());
    const timer = setInterval(() => setNowTick(Date.now()), 500);
    return () => clearInterval(timer);
  }, [runningCount]);

  const activeElapsedSec = useMemo(() => {
    if (runningTasks.length === 0) return 0;
    const earliest = runningTasks.reduce(
      (min, t) => Math.min(min, t.startedAt),
      Number.POSITIVE_INFINITY,
    );
    return Math.max(0, Math.floor((nowTick - earliest) / 1000));
  }, [nowTick, runningTasks]);

  const appendLog = useCallback((taskId: string, line: string) => {
    const clean = line.trim();
    if (!clean) return;
    const stamp = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    const formatted = `[${stamp}] ${clean}`;
    const entry: EvolveTaskLogEntry = {
      id: `log_${Date.now()}_${++seqRef.current}`,
      text: formatted,
    };
    setTasks((prev) =>
      prev.map((t) =>
        t.id === taskId
          ? {
              ...t,
              logs: [...t.logs.slice(-(MAX_LOGS_PER_TASK - 1)), entry],
            }
          : t,
      ),
    );
  }, []);

  const cancelTask = useCallback(
    (taskId: string) => {
      const controller = controllersRef.current.get(taskId);
      if (controller && !controller.signal.aborted) {
        controller.abort();
      }
      const now = Date.now();
      setTasks((prev) =>
        prev.map((t) =>
          t.id === taskId && t.status === "running"
            ? {
                ...t,
                status: "cancelled",
                finishedAt: now,
                durationMs: now - t.startedAt,
                summary: "任务已由用户请求中止（底层长任务若已提交将在完成后安全收敛）",
              }
            : t,
        ),
      );
      appendLog(taskId, "收到中止信号，停止等待该任务后续步骤。");
    },
    [appendLog],
  );

  const clearCompleted = useCallback(() => {
    setTasks((prev) => prev.filter((t) => t.status === "running"));
  }, []);

  const runTrackedTask = useCallback(
    async <T,>(opts: RunTrackedTaskOptions<T>): Promise<T> => {
      const id = `task_${Date.now()}_${++seqRef.current}`;
      const startedAt = Date.now();
      const controller = new AbortController();
      controllersRef.current.set(id, controller);

      const firstLogs: EvolveTaskLogEntry[] = [];
      if (opts.initialLog) {
        const stamp = new Date(startedAt).toLocaleTimeString("zh-CN", {
          hour12: false,
        });
        firstLogs.push({
          id: `log_${startedAt}_${++seqRef.current}`,
          text: `[${stamp}] ${opts.initialLog}`,
        });
      }

      const initialRecord: EvolveTaskRecord = {
        id,
        kind: opts.kind,
        title: opts.title,
        projectKey: opts.projectKey,
        projectName: opts.projectName,
        modelHint: opts.modelHint ?? defaultModelHint,
        status: "running",
        startedAt,
        logs: firstLogs,
        cancellable: opts.cancellable ?? true,
      };

      setTasks((prev) => [initialRecord, ...prev].slice(0, MAX_TASKS));

      const log = (line: string) => appendLog(id, line);

      try {
        const out = await opts.task({ signal: controller.signal, log });
        const finishedAt = Date.now();
        if (controller.signal.aborted) {
          throw new DOMException("任务已取消", "AbortError");
        }
        setTasks((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  status: "success",
                  finishedAt,
                  durationMs: finishedAt - startedAt,
                  summary: out.summary ?? "已完成",
                }
              : t,
          ),
        );
        if (out.summary) {
          appendLog(id, `完成：${out.summary}`);
        }
        return out.result;
      } catch (err) {
        const finishedAt = Date.now();
        const aborted =
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError");
        const message = err instanceof Error ? err.message : String(err);
        setTasks((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  status: aborted ? "cancelled" : "error",
                  finishedAt,
                  durationMs: finishedAt - startedAt,
                  ...(aborted
                    ? { summary: t.summary ?? "任务已中止" }
                    : { error: message }),
                }
              : t,
          ),
        );
        appendLog(id, aborted ? "已取消执行" : `失败：${message}`);
        throw err;
      } finally {
        controllersRef.current.delete(id);
      }
    },
    [appendLog, defaultModelHint],
  );

  const value = useMemo<EvolveTaskContextValue>(
    () => ({
      tasks,
      runningCount,
      activeElapsedSec,
      dialogOpen,
      setDialogOpen,
      runTrackedTask,
      cancelTask,
      clearCompleted,
    }),
    [
      activeElapsedSec,
      cancelTask,
      clearCompleted,
      dialogOpen,
      runTrackedTask,
      runningCount,
      tasks,
    ],
  );

  return (
    <TaskActivityContext.Provider value={value}>
      {children}
      <TaskActivityDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        tasks={tasks}
        nowTick={nowTick}
        defaultModelHint={defaultModelHint}
        onCancelTask={cancelTask}
        onClearCompleted={clearCompleted}
      />
    </TaskActivityContext.Provider>
  );
}

export function useOptionalEvolveTasks(): EvolveTaskContextValue | null {
  return useContext(TaskActivityContext);
}

export function useEvolveTasks(): EvolveTaskContextValue {
  const ctx = useContext(TaskActivityContext);
  if (!ctx) {
    throw new Error("useEvolveTasks must be used within EvolveTaskActivityProvider");
  }
  return ctx;
}

export function TaskActivityPillButton() {
  const { runningCount, activeElapsedSec, tasks, setDialogOpen } = useEvolveTasks();
  const recentFailures = tasks.filter((t) => t.status === "error").length;

  return (
    <Button
      size="sm"
      variant={runningCount > 0 ? "secondary" : "outline"}
      className="h-8 shrink-0 gap-1.5 px-2.5 text-xs"
      aria-label="后台任务进度与日志"
      onClick={() => setDialogOpen(true)}
    >
      <Icon
        name={runningCount > 0 ? "Loading" : "Clock"}
        className={
          runningCount > 0
            ? "size-3.5 animate-spin text-primary"
            : "size-3.5 text-muted-foreground"
        }
      />
      {runningCount > 0 ? (
        <span className="evolve-tabular font-medium">
          运行中 · {activeElapsedSec}s
        </span>
      ) : (
        <span className="hidden sm:inline">
          任务{tasks.length > 0 ? ` (${tasks.length})` : ""}
        </span>
      )}
      {runningCount === 0 && recentFailures > 0 ? (
        <Badge
          variant="outline"
          className="evolve-badge-danger evolve-tabular border-0 px-1 py-0 text-[10px]"
        >
          {recentFailures}
        </Badge>
      ) : null}
    </Button>
  );
}

function TaskActivityDialog({
  open,
  onOpenChange,
  tasks,
  nowTick,
  defaultModelHint,
  onCancelTask,
  onClearCompleted,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly tasks: ReadonlyArray<EvolveTaskRecord>;
  readonly nowTick: number;
  readonly defaultModelHint?: string;
  readonly onCancelTask: (taskId: string) => void;
  readonly onClearCompleted: () => void;
}) {
  const runningCount = tasks.filter((t) => t.status === "running").length;
  const finishedCount = tasks.length - runningCount;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" data-bb-plugin="evolve">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <div>
              <DialogTitle className="text-sm font-semibold">
                工作台后台任务与执行日志
              </DialogTitle>
              <DialogDescription className="text-xs">
                集中追踪记忆聚簇、CodeGraph 建图、知识导出、Lint 同步与探活任务进度。
              </DialogDescription>
            </div>
            {defaultModelHint ? (
              <Badge variant="outline" className="px-2 py-0.5 text-[10px]">
                默认模型：{defaultModelHint}
              </Badge>
            ) : null}
          </div>
        </DialogHeader>

        <ScrollArea
          viewportProps={{
            className: "max-h-[60vh] overscroll-contain pr-1",
          }}
        >
          {tasks.length === 0 ? (
            <EmptyState
              icon="Clock"
              message="本次工作台会话尚未触发后台重任务；点击导出、建图、聚类整理或模型探活后会在此实时展示耗时与结果。"
            />
          ) : (
            <div className="space-y-2.5">
              {tasks.map((task) => {
                const elapsedMs =
                  task.status === "running"
                    ? nowTick - task.startedAt
                    : task.durationMs ?? 0;
                const badgeClass =
                  task.status === "running"
                    ? "evolve-badge-info border-0"
                    : task.status === "success"
                      ? "evolve-badge-success border-0"
                      : task.status === "cancelled"
                        ? "evolve-badge-warning border-0"
                        : "evolve-badge-danger border-0";
                const statusLabel =
                  task.status === "running"
                    ? "执行中"
                    : task.status === "success"
                      ? "成功"
                      : task.status === "cancelled"
                        ? "已中止"
                        : "失败";

                return (
                  <div
                    key={task.id}
                    className="space-y-2 rounded-md border border-border bg-card/60 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className={`px-1.5 py-0 text-[10px] ${badgeClass}`}>
                            {statusLabel}
                          </Badge>
                          <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                            {KIND_LABELS[task.kind]}
                          </Badge>
                          {task.projectName ? (
                            <span className="text-[11px] text-muted-foreground">
                              {task.projectName}
                            </span>
                          ) : null}
                          <span className="font-medium text-foreground">
                            {task.title}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                          <span className="evolve-tabular">
                            耗时 {formatDurationMs(elapsedMs)}
                          </span>
                          <span>· 开始于 {formatRelativeTime(task.startedAt)}</span>
                          {task.modelHint ? <span>· {task.modelHint}</span> : null}
                        </div>
                      </div>

                      {task.status === "running" && task.cancellable ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 shrink-0 px-2 text-[11px]"
                          onClick={() => onCancelTask(task.id)}
                        >
                          <Icon name="X" className="mr-1 size-3" />
                          停止等待
                        </Button>
                      ) : null}
                    </div>

                    {task.summary ? (
                      <div className="rounded bg-muted/35 px-2.5 py-1.5 text-[11px] text-foreground/90">
                        {task.summary}
                      </div>
                    ) : null}
                    {task.error ? (
                      <div className="evolve-badge-danger rounded px-2.5 py-1.5 text-[11px]">
                        {task.error}
                      </div>
                    ) : null}
                    {task.logs.length > 0 ? (
                      <div className="max-h-28 overflow-auto rounded border border-border/70 bg-muted/20 p-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
                        {task.logs.map((entry) => (
                          <div key={entry.id} className="break-all">
                            {entry.text}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>

        <DialogFooter className="gap-2 sm:justify-between">
          <div className="text-[11px] text-muted-foreground">
            {runningCount > 0
              ? `当前有 ${runningCount} 个任务运行中`
              : `共记录 ${tasks.length} 次操作`}
          </div>
          <div className="flex items-center gap-2">
            {finishedCount > 0 ? (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs"
                onClick={onClearCompleted}
              >
                清空已结束记录
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => onOpenChange(false)}
            >
              关闭
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
