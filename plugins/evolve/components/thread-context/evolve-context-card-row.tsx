import {
  type ExperimentalThreadContextCardProps,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useAppPanel as useAppPanel,
} from "@get-bb/plugin-sdk/app";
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

  if (!data?.projectKey) return null;

  const trailingParts = [
    `${data.activeOverlays.length} 规则`,
    `${data.topConstraints.length} 记忆`,
    data.pendingCandidates > 0 ? `${data.pendingCandidates} 待审` : "0 侵入",
  ];

  return (
    <ThreadContextCardRow
      icon="Workflow"
      label={`Evolve: ${data.projectName ?? data.projectKey}`}
      trailing={trailingParts.join(" · ")}
      title={`外置 Evolve 仓库 (${data.evolveRoot ?? ""})`}
      onClick={() => {
        panel.openTab({ tab: EVOLVE_THREAD_TAB_REF });
      }}
    />
  );
}
