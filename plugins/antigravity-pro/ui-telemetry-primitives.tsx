import { experimental_Icon as BbIcon } from "@get-bb/plugin-sdk/app";
import type { PlanStepStatus } from "./telemetry-contract.ts";
import type { TelemetryTone } from "./ui-telemetry-hooks.ts";

const TONE_PILL_CLASSES: Record<TelemetryTone, string> = {
  neutral: "border-border bg-muted/60 text-muted-foreground",
  active: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  good: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  warn: "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-300",
  error: "border-destructive/35 bg-destructive/10 text-destructive",
};

export function TelemetryToneBadge({
  text,
  tone = "neutral",
  title,
  className = "",
}: {
  text: string;
  tone?: TelemetryTone;
  title?: string;
  className?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium leading-none ${TONE_PILL_CLASSES[tone]} ${className}`}
    >
      {text}
    </span>
  );
}

export function PlanStepStatusIcon({ status }: { status: PlanStepStatus }) {
  switch (status) {
    case "done":
      return (
        <span
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-600 dark:text-emerald-400"
          aria-label="已完成"
        >
          <BbIcon name="Check" className="h-2.5 w-2.5" />
        </span>
      );
    case "in_progress":
      return (
        <span
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
          aria-label="进行中"
        >
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-[1.75px] border-sky-500/25 border-t-sky-500 dark:border-sky-400/25 dark:border-t-sky-400" />
        </span>
      );
    case "failed":
      return (
        <span
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-destructive/15 text-destructive"
          aria-label="失败"
        >
          <BbIcon name="AlertCircle" className="h-2.5 w-2.5" />
        </span>
      );
    case "skipped":
      return (
        <span
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
          aria-label="已跳过"
        >
          <span className="h-[1.5px] w-2 rounded-full bg-current" />
        </span>
      );
    case "pending":
      return (
        <span
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
          aria-label="待办"
        >
          <span className="h-3.5 w-3.5 rounded-full border border-muted-foreground/35 bg-background/50" />
        </span>
      );
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}
