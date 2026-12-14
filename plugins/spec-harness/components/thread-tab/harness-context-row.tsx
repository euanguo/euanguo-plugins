import {
  experimental_DetailRow as DetailRow,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadInfoProps,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useAppPanel as useAppPanel,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { useHarnessThreadSnapshot } from "../../hooks/use-harness-data.ts";
import { RUN_STAGE_LABELS, RUN_STATUS_META } from "../shared/status-badges.tsx";
import { SPEC_HARNESS_THREAD_TAB_REF } from "./tab-ref.ts";

export function HarnessContextCardRow({
  threadId,
  projectId,
}: ExperimentalThreadContextCardProps) {
  const panel = useAppPanel();
  const { data } = useHarnessThreadSnapshot({ threadId, projectId });
  const run = data?.activeRun?.run;
  if (!run) return null;

  const openBlocking = (data?.activeRun?.findings ?? []).filter(
    (f) => f.status === "open" && (f.severity === "P0" || f.severity === "P1"),
  ).length;

  const trailing = [
    RUN_STAGE_LABELS[run.stage],
    RUN_STATUS_META[run.status].label,
    openBlocking > 0 ? `${openBlocking} 阻断` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <ThreadContextCardRow
      icon="spec-harness-mark"
      label={`Spec Harness: ${run.changeId}`}
      trailing={trailing}
      title={`${run.title} (${run.track})`}
      onClick={() => {
        panel.openTab({ tab: SPEC_HARNESS_THREAD_TAB_REF });
      }}
    />
  );
}

export function HarnessInfoSummaryRow({
  threadId,
  projectId,
}: ExperimentalThreadInfoProps) {
  const panel = useAppPanel();
  const { data } = useHarnessThreadSnapshot({ threadId, projectId });
  const run = data?.activeRun?.run;
  if (!run) return null;

  return (
    <DetailRow icon="spec-harness-mark" label="Spec Harness">
      <Button
        variant="ghost"
        size="sm"
        className="h-auto max-w-full min-w-0 justify-start whitespace-normal break-words px-1.5 py-0.5 text-left text-xs font-normal"
        onClick={() => panel.openTab({ tab: SPEC_HARNESS_THREAD_TAB_REF })}
      >
        {run.changeId} · {RUN_STAGE_LABELS[run.stage]} ({RUN_STATUS_META[run.status].label})
      </Button>
    </DetailRow>
  );
}
