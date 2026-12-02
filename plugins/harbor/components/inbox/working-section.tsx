import { FamilyRow } from "@/components/inbox/family-row";
import { useHarborViewState } from "@/components/inbox/view-state-context";
import { useListAutoAnimate } from "@/hooks/use-list-auto-animate";
import { Icon } from "@bb-ui/icon";
import type { WorkingEntry } from "@/lib/domain/focus-view";
import { workingSectionCollapseKey } from "@/lib/ui/view-state";

/**
 * Optional top strip isolating live working/attention families inside Tree mode.
 *
 * Mirrors T3 Code's Working section while preserving Harbor's `FamilyRow` card
 * interactions, subagents, pins, and context menus.
 */
export function WorkingSection({
  entries,
}: {
  readonly entries: readonly WorkingEntry[];
}) {
  const viewState = useHarborViewState();
  const attachListAutoAnimateRef = useListAutoAnimate<HTMLUListElement>();
  const key = workingSectionCollapseKey();
  const expanded = !viewState.isGroupCollapsed(key);

  if (entries.length === 0) return null;

  return (
    <section
      aria-label="Working conversations"
      data-harbor-working-section=""
      className="mb-1.5"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => viewState.setGroupCollapsed(key, expanded)}
        className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-2xs font-medium text-muted-foreground/80 hover:bg-sidebar-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Icon
          name={expanded ? "ChevronDown" : "ChevronRight"}
          className="size-3 shrink-0 opacity-70"
          aria-hidden
        />
        <span>Working</span>
        <span className="h-px flex-1 bg-sidebar-border" />
        <span className="tabular-nums text-muted-foreground/70">
          {entries.length}
        </span>
      </button>
      <ul ref={attachListAutoAnimateRef} className="mt-0.5 flex flex-col gap-px">
        {expanded
          ? entries.map((entry) => (
              <FamilyRow
                key={entry.family.root.id}
                family={entry.family}
                projectId={entry.project.id}
                showProject
              />
            ))
          : null}
      </ul>
    </section>
  );
}
