import { FamilyRow } from "@/components/inbox/family-row";
import { RollupJump } from "@/components/inbox/rollup-badge";
import { RowActionButton } from "@/components/inbox/row-actions";
import { useTreeActions } from "@/components/inbox/tree-row-handlers-context";
import { useHarborViewState } from "@/components/inbox/view-state-context";
import { useThreadActions } from "@/hooks/use-thread-actions";
import type { BotEntry } from "@/lib/domain/bots";
import { rollupSignalCount, type StatusRollup } from "@/lib/domain/rollup";
import { botsSectionCollapseKey } from "@/lib/ui/view-state";
import { Icon } from "@bb-ui/icon";

/**
 * Collapsible cross-project section for server-placed personal Bots (`bb--bots`).
 *
 * Renders in both Tree and Workspaces modes whenever at least one active Bot
 * thread exists (auto-hides at zero bots), preserving full `FamilyRow`
 * interactions, subthreads, custom bot avatars, and one-click bot creation.
 */
export function BotsSection({
  entries,
  rollup,
  onNewBot,
}: {
  readonly entries: readonly BotEntry[];
  readonly rollup: StatusRollup;
  readonly onNewBot?: () => void;
}) {
  const viewState = useHarborViewState();
  const actions = useThreadActions();
  const treeActions = useTreeActions();
  const key = botsSectionCollapseKey();
  const expanded = !viewState.isGroupCollapsed(key);

  if (entries.length === 0) return null;

  const showCollapsedRollup = !expanded && rollupSignalCount(rollup) > 0;

  return (
    <section
      aria-label="Bots"
      data-harbor-bots-section=""
      className="min-w-0"
    >
      <div className="flex items-center gap-1 px-1 py-0.5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => viewState.setGroupCollapsed(key, expanded)}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-0.5 py-0.5 text-left text-2xs font-medium text-muted-foreground/80 hover:bg-sidebar-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Icon
            name={expanded ? "ChevronDown" : "ChevronRight"}
            className="size-3 shrink-0 opacity-70"
            aria-hidden
          />
          <Icon name="Bot" className="size-3 shrink-0 opacity-75" aria-hidden />
          <span>Bots</span>
          <span className="h-px flex-1 bg-sidebar-border" />
          <span className="tabular-nums text-muted-foreground/70">
            {entries.length}
          </span>
        </button>
        {showCollapsedRollup ? (
          <RollupJump
            rollup={rollup}
            onJump={(threadId) => {
              actions.open(threadId);
              treeActions.onNavigate();
            }}
            onFallback={() => viewState.setGroupCollapsed(key, false)}
          />
        ) : null}
        {onNewBot ? (
          <RowActionButton
            label="New Bot"
            icon="Plus"
            onClick={onNewBot}
          />
        ) : null}
      </div>
      {expanded ? (
        <ul className="mt-0.5 flex flex-col gap-px">
          {entries.map((entry) => (
            <FamilyRow
              key={entry.family.root.id}
              family={entry.family}
              projectId={entry.projectId}
              showProject
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
