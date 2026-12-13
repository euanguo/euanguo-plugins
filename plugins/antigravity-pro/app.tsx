import { useEffect, useRef } from "react";
import {
  definePluginApp,
  experimental_lazy,
  experimental_useAppPanel,
  experimental_useRpcQuery,
  experimental_useSidebarThreads,
  useSettings,
  type ExperimentalThreadContextSegmentInput,
  type ExperimentalThreadContextSegmentProps,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import {
  ANTIGRAVITY_PROVIDER_ID,
  createThreadErrorRowStatusController,
} from "./lib/thread-error-status.ts";
import { swarmClientRpcContract } from "./components/ui-rpc-contracts.ts";
import {
  ARTIFACTS_TAB_REF,
  useArtifactsTabVisible,
} from "./components/ui-telemetry-hooks.ts";
import {
  AntigravityAttentionDetails,
  AntigravityAttentionSummary,
  AntigravityContextCardRows,
  AntigravityInfoRows,
  AntigravityMessageMeta,
  AntigravityMilestonesRail,
  AntigravityRuntimeDetails,
  AntigravityRuntimeSummary,
  AntigravityThreadRowBadge,
  useAntigravityRowMetadata,
  useAttentionSegmentVisible,
  useRuntimeSegmentVisible,
} from "./components/ui-telemetry-slots.tsx";

const SwarmBoardTab = experimental_lazy(() =>
  import("./components/ui-swarm-tab.tsx").then((m) => ({
    default: m.SwarmBoardTab,
  })),
);
const AntigravityPlanBanner = experimental_lazy(() =>
  import("./components/ui-plan-card.tsx").then((m) => ({
    default: m.AntigravityPlanBanner,
  })),
);
const AntigravityArtifactsTab = experimental_lazy(() =>
  import("./components/ui-artifacts-tab.tsx").then((m) => ({
    default: m.AntigravityArtifactsTab,
  })),
);
const AntigravityToolRenderer = experimental_lazy(() =>
  import("./components/ui-tool-renderer.tsx").then((m) => ({
    default: m.AntigravityToolRenderer,
  })),
);

const errorRowStatusController = createThreadErrorRowStatusController(ANTIGRAVITY_PROVIDER_ID);

const RECENT_SWARM_AUTO_OPEN_WINDOW_MS = 2 * 60 * 1000;
const autoOpenedSwarms = new Set<string>();

function SwarmGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="8" cy="3.5" r="2" />
      <circle cx="3.5" cy="12" r="2" />
      <circle cx="12.5" cy="12" r="2" />
      <path d="M6.9 5.2 4.6 10.2M9.1 5.2l2.3 5M5.5 12h5" />
    </svg>
  );
}

function isRecentSwarm(createdAt: string | null): boolean {
  if (!createdAt) return false;
  const parsed = Date.parse(createdAt);
  if (!Number.isFinite(parsed)) return false;
  return Date.now() - parsed <= RECENT_SWARM_AUTO_OPEN_WINDOW_MS;
}

function useSwarmTabVisible({ threadId }: ExperimentalThreadTabProps): boolean {
  const { values } = useSettings();
  const panel = experimental_useAppPanel();
  const query = experimental_useRpcQuery({
    contract: swarmClientRpcContract,
    method: "getSwarmBoard",
    input: { threadId },
  });

  const hasData = query.data !== undefined;
  const exists = Boolean(query.data?.exists);
  const swarmId = query.data?.swarmId ?? query.data?.providerThreadId ?? null;
  const createdAt = query.data?.createdAt ?? null;
  const autoOpenEnabled = values?.autoOpenSwarmBoard !== false;

  const prevStateRef = useRef<{ threadId: string; exists: boolean } | null>(null);

  useEffect(() => {
    if (!hasData) return;

    const prev = prevStateRef.current;
    const transitionedToLive = prev !== null && prev.threadId === threadId && !prev.exists && exists;
    prevStateRef.current = { threadId, exists };

    if (!exists || !autoOpenEnabled) return;
    const key = `${threadId}:${swarmId ?? "default"}`;
    if (autoOpenedSwarms.has(key)) return;

    if (!transitionedToLive && !isRecentSwarm(createdAt)) {
      return;
    }

    try {
      const opened = panel.openTab({
        tab: { id: "swarm", context: { kind: "thread" }, availability: "fixed" },
      });
      if (opened) {
        autoOpenedSwarms.add(key);
      }
    } catch {
      // Ignore surfaces without a side panel.
    }
  }, [autoOpenEnabled, createdAt, exists, hasData, panel, swarmId, threadId]);

  return exists;
}

function useSwarmContextSegmentVisible({ threadId }: ExperimentalThreadContextSegmentInput): boolean {
  const query = experimental_useRpcQuery({
    contract: swarmClientRpcContract,
    method: "getSwarmBoard",
    input: { threadId },
  });
  return Boolean(query.data?.exists);
}

function SwarmContextSummary({ threadId }: ExperimentalThreadContextSegmentProps) {
  const panel = experimental_useAppPanel();
  const query = experimental_useRpcQuery({
    contract: swarmClientRpcContract,
    method: "getSwarmBoard",
    input: { threadId },
  });

  const data = query.data;
  if (!data?.exists) return null;

  const activeCount = data.members.filter((member) => !member.killed).length;
  const postLabel = data.totalMessages === 1 ? "1 post" : `${data.totalMessages} posts`;

  return (
    <TooltipProvider delayDuration={350}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              try {
                panel.toggleTab({
                  tab: { id: "swarm", context: { kind: "thread" }, availability: "fixed" },
                });
              } catch {
                // Ignore surfaces without a side panel.
              }
            }}
            className="h-auto min-w-0 gap-1.5 rounded px-1 py-0.5 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <SwarmGlyph className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate font-medium text-foreground">
              {data.title ?? "Swarm"}
            </span>
            <span className="shrink-0 text-muted-foreground">
              · {activeCount} active · {postLabel}
            </span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {data.title ? `Toggle Swarm board: ${data.title}` : "Toggle Swarm board"}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function AntigravityErrorStatusOverlay() {
  const sidebar = experimental_useSidebarThreads();

  useEffect(() => {
    if (sidebar.status !== "ready") return;
    errorRowStatusController.syncThreads(sidebar.threads);
  }, [sidebar.status, sidebar.threads]);

  useEffect(() => () => errorRowStatusController.clear(), []);

  return null;
}

export default definePluginApp((app) => {
  app.contentScripts?.register({
    id: "error-status",
    mount({ signal, experimental_setThreadRowStatus }) {
      if (!experimental_setThreadRowStatus) return;
      const detach = errorRowStatusController.attachSetter(experimental_setThreadRowStatus);
      const onAbort = () => detach();
      signal.addEventListener("abort", onAbort, { once: true });
      return () => {
        signal.removeEventListener("abort", onAbort);
        detach();
      };
    },
  });

  app.slots.experimental_appOverlay({
    id: "error-status-sync",
    component: AntigravityErrorStatusOverlay,
  });

  app.slots.experimental_tab({
    id: "swarm",
    title: "Swarm",
    icon: "Users",
    tooltip: "Antigravity Swarm Board",
    layout: "flush",
    context: { kind: "thread" },
    availability: "fixed",
    useVisible: useSwarmTabVisible,
    component: SwarmBoardTab,
  });

  app.slots.experimental_threadContextSegment({
    id: "swarm",
    title: "Antigravity Swarm",
    group: "2_swarm",
    useVisible: useSwarmContextSegmentVisible,
    summary: SwarmContextSummary,
  });

  app.composer.customize({
    id: "antigravity-plan",
    scopes: ["thread"],
    banners: [
      {
        id: "plan-card",
        chrome: "bare",
        component: AntigravityPlanBanner,
      },
    ],
  });

  app.slots.experimental_tab({
    id: "artifacts",
    title: "Artifacts",
    icon: "Layers",
    tooltip: "Antigravity 交付物、用量与协同",
    layout: "flush",
    context: { kind: "thread" },
    availability: "fixed",
    experimental_target: ARTIFACTS_TAB_REF.experimental_target,
    useVisible: useArtifactsTabVisible,
    component: AntigravityArtifactsTab,
  });

  app.slots.experimental_timelineRenderer({
    kind: "tool",
    component: AntigravityToolRenderer,
  });

  app.slots.experimental_threadInfoRow({
    id: "antigravity-telemetry",
    group: "4_antigravity",
    order: 1,
    component: AntigravityInfoRows,
  });

  app.slots.experimental_threadContextCardRow({
    id: "antigravity-telemetry",
    group: "4_antigravity",
    order: 1,
    component: AntigravityContextCardRows,
  });

  app.slots.experimental_threadContextSegment({
    id: "antigravity-attention",
    title: "Antigravity 待处理",
    group: "2_antigravity_a",
    order: 1,
    useVisible: useAttentionSegmentVisible,
    summary: AntigravityAttentionSummary,
    details: AntigravityAttentionDetails,
  });

  app.slots.experimental_threadContextSegment({
    id: "antigravity-runtime",
    title: "Antigravity 协同",
    group: "2_antigravity_b",
    order: 2,
    useVisible: useRuntimeSegmentVisible,
    summary: AntigravityRuntimeSummary,
    details: AntigravityRuntimeDetails,
  });

  app.slots.experimental_threadRowMetadata({
    id: "antigravity-telemetry",
    order: 20,
    useData: useAntigravityRowMetadata,
    component: AntigravityThreadRowBadge,
  });

  app.slots.experimental_messageMetadata({
    id: "antigravity-telemetry",
    placement: "actionRow",
    component: AntigravityMessageMeta,
  });

  app.slots.experimental_threadRail({
    id: "antigravity-milestones",
    order: 10,
    component: AntigravityMilestonesRail,
  });
});
