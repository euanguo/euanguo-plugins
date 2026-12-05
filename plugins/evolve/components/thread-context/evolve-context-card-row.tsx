import {
  experimental_DetailRow as DetailRow,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadInfoProps,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useAppPanel as useAppPanel,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { useEvolveThreadContext } from "../../hooks/use-evolve-data.ts";
import { EVOLVE_THREAD_TAB_REF } from "../thread-tab/tab-ref.ts";

export function EvolveContextCardRow({
  threadId,
  environment,
}: ExperimentalThreadContextCardProps) {
  const panel = useAppPanel();
  const { data } = useEvolveThreadContext({
    threadId,
    environmentId: environment?.id ?? null,
    enabled: Boolean(threadId),
  });

  if (!data?.projectKey || !data.projectEnabled) return null;

  const trailingParts = [
    `${data.activeOverlays.length} 规则`,
    `${data.topConstraints.length} 记忆`,
    data.pendingCandidates > 0 ? `${data.pendingCandidates} 待审` : null,
  ].filter(Boolean);

  return (
    <ThreadContextCardRow
      icon="evolve-mark"
      label={`Evolve: ${data.projectName ?? data.projectKey}`}
      trailing={trailingParts.join(" · ")}
      title={`外置 Evolve 仓库 (${data.evolveRoot ?? ""})`}
      onClick={() => {
        panel.openTab({ tab: EVOLVE_THREAD_TAB_REF });
      }}
    />
  );
}

export function EvolveInfoSummaryRow({
  threadId,
  environment,
}: ExperimentalThreadInfoProps) {
  const panel = useAppPanel();
  const { data } = useEvolveThreadContext({
    threadId,
    environmentId: environment?.id ?? null,
    enabled: Boolean(threadId),
  });

  if (!data?.projectKey) return null;

  const statusText = !data.projectEnabled
    ? "未开启 · 点击配置"
    : `${data.activeOverlays.length} 规则 · ${data.topConstraints.length} 记忆`;

  return (
    <DetailRow icon="evolve-mark" label="Evolve">
      <Button
        variant="ghost"
        size="sm"
        className="h-auto max-w-full min-w-0 justify-start whitespace-normal break-words px-1.5 py-0.5 text-left text-xs font-normal"
        onClick={() => panel.openTab({ tab: EVOLVE_THREAD_TAB_REF })}
      >
        {data.projectName ?? data.projectKey} · {statusText}
      </Button>
    </DetailRow>
  );
}
