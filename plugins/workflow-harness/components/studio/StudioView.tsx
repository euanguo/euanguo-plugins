import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { EmptyState } from "@bb-ui/empty-state";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import type { TierScope } from "../../lib/domain-types.ts";
import { groupTierOfScope, type ComposerGroupTier } from "../../hooks/composer-picker-logic.ts";
import {
  createEmptyPlaybookDraft, createEmptySkillPackDraft, draftFromPlaybook, draftFromSkillPack,
  filterStudioCatalog, writableScopeOf, type PlaybookDraft, type SkillPackDraft,
  type StudioFilterKind,
} from "../../hooks/studio-logic.ts";
import {
  useWorkflowActions, useWorkflowCatalog, useWorkflowPlaybooks,
  useWorkflowPolicy, useWorkflowProfiles, useWorkflowSkillPacks,
  type PlaybookSummaryView, type SkillPackSummaryView,
} from "../../hooks/use-workflow-data.ts";
import { TIER_SCOPE_LABELS } from "../ui/catalog-pickers.tsx";
import { PlaybookEditorView } from "./PlaybookEditorView.tsx";
import { SkillPackEditorView } from "./SkillPackEditorView.tsx";

/** Space 2: Studio gallery + Playbook/Skill Pack editors. */

type EditorState =
  | { readonly kind: "gallery" }
  | { readonly kind: "playbook"; readonly draft: PlaybookDraft; readonly originalScope: TierScope; readonly isNew: boolean }
  | { readonly kind: "pack"; readonly draft: SkillPackDraft; readonly originalScope: TierScope; readonly isNew: boolean };

const TIER_GROUPS: readonly { tier: ComposerGroupTier; label: string }[] = [
  { tier: "project", label: "当前项目" }, { tier: "global", label: "全局" }, { tier: "builtin", label: "内置" },
];
const FILTERS: readonly { id: StudioFilterKind; label: string }[] = [
  { id: "all", label: "全部" }, { id: "playbook", label: "路由工作流" }, { id: "pack", label: "单节点包" },
];

export function StudioView({
  projectKey, repoPath, initialEditKind, initialEditId,
}: {
  readonly projectKey: string | null;
  readonly repoPath: string | null;
  readonly initialEditKind?: "playbook" | "pack";
  readonly initialEditId?: string;
}) {
  const location = useMemo(
    () => ({ ...(projectKey ? { projectKey } : {}), ...(repoPath ? { repoPath } : {}) }),
    [projectKey, repoPath],
  );
  const playbooksQuery = useWorkflowPlaybooks(location);
  const packsQuery = useWorkflowSkillPacks(location);
  const profilesQuery = useWorkflowProfiles();
  const policyQuery = useWorkflowPolicy(projectKey);
  const catalogQuery = useWorkflowCatalog({ ...(projectKey ? { projectId: projectKey } : {}), includeSkills: true });
  const actions = useWorkflowActions();

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StudioFilterKind>("all");
  const [editor, setEditor] = useState<EditorState>({ kind: "gallery" });
  const [openingError, setOpeningError] = useState<string | null>(null);
  const autoOpenedRef = useRef<string | null>(null);
  const readRef = useRef(actions.read);
  readRef.current = actions.read;

  const playbooks = playbooksQuery.data?.playbooks ?? [];
  const packs = packsQuery.data?.packs ?? [];
  const profiles = profilesQuery.data?.profiles ?? [];
  const skills = catalogQuery.data?.skills ?? [];

  const openPlaybook = useCallback(async (item: Pick<PlaybookSummaryView, "id" | "scope">) => {
    setOpeningError(null);
    const res = await readRef.current("playbook.get", { id: item.id, scope: item.scope, ...location });
    if (!res?.playbook) { setOpeningError(`无法加载 Playbook「${item.id}」`); return; }
    setEditor({
      kind: "playbook",
      draft: draftFromPlaybook(res.playbook.spec, writableScopeOf(res.playbook.scope)),
      originalScope: res.playbook.scope,
      isNew: false,
    });
  }, [location]);

  const openPack = useCallback(async (item: Pick<SkillPackSummaryView, "id" | "scope">) => {
    setOpeningError(null);
    const res = await readRef.current("skill_pack.get", { id: item.id, scope: item.scope, ...location });
    if (!res?.pack) { setOpeningError(`无法加载技能包「${item.id}」`); return; }
    setEditor({
      kind: "pack",
      draft: draftFromSkillPack(res.pack.spec, writableScopeOf(res.pack.scope)),
      originalScope: res.pack.scope,
      isNew: false,
    });
  }, [location]);

  useEffect(() => {
    if (!initialEditKind || !initialEditId) {
      autoOpenedRef.current = null;
      return;
    }
    const key = `${initialEditKind}:${initialEditId}`;
    if (autoOpenedRef.current === key || editor.kind !== "gallery") return;
    if (initialEditKind === "playbook") {
      const hit = playbooks.find((p) => p.id === initialEditId);
      if (hit) {
        autoOpenedRef.current = key;
        void openPlaybook(hit);
      }
    } else {
      const hit = packs.find((p) => p.id === initialEditId);
      if (hit) {
        autoOpenedRef.current = key;
        void openPack(hit);
      }
    }
  }, [initialEditKind, initialEditId, editor.kind, playbooks, packs, openPlaybook, openPack]);

  const filtered = useMemo(
    () => filterStudioCatalog(playbooks, packs, query, filter),
    [playbooks, packs, query, filter],
  );

  if (editor.kind === "playbook") {
    return (
      <div className="wh-scroll min-h-0 flex-1 overflow-y-auto">
        <PlaybookEditorView
          initialDraft={editor.draft}
          originalScope={editor.originalScope}
          isNew={editor.isNew}
          packs={packs}
          profiles={profiles}
          policyBundle={policyQuery.data}
          projectKey={projectKey}
          repoPath={repoPath}
          actions={actions}
          onBack={() => setEditor({ kind: "gallery" })}
          onSaved={(_id, scope) => setEditor((cur) => cur.kind === "playbook" ? { ...cur, originalScope: scope, isNew: false } : cur)}
        />
      </div>
    );
  }

  if (editor.kind === "pack") {
    return (
      <div className="wh-scroll min-h-0 flex-1 overflow-y-auto">
        <SkillPackEditorView
          initialDraft={editor.draft}
          originalScope={editor.originalScope}
          isNew={editor.isNew}
          profiles={profiles}
          skills={skills}
          projectKey={projectKey}
          repoPath={repoPath}
          actions={actions}
          onBack={() => setEditor({ kind: "gallery" })}
          onSaved={(_id, scope) => setEditor((cur) => cur.kind === "pack" ? { ...cur, originalScope: scope, isNew: false } : cur)}
        />
      </div>
    );
  }

  return (
    <div className="wh-scroll min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-44">
          <Input value={query} aria-label="搜索工作室模板" placeholder="搜索路由工作流或单节点包…"
            onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {FILTERS.map((entry) => (
            <Button key={entry.id} type="button" size="sm"
              variant={filter === entry.id ? "secondary" : "ghost"}
              onClick={() => setFilter(entry.id)}>
              {entry.label}
            </Button>
          ))}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="default"
            onClick={() => setEditor({ kind: "playbook", draft: createEmptyPlaybookDraft("global"), originalScope: "global", isNew: true })}>
            + 新建路由
          </Button>
          <Button type="button" size="sm" variant="outline"
            onClick={() => setEditor({
              kind: "pack",
              draft: createEmptySkillPackDraft("global", profiles[0]?.id ?? "builder_fast"),
              originalScope: "global",
              isNew: true,
            })}>
            + 新建技能包
          </Button>
        </div>
      </div>

      {openingError ? <p className="text-xs text-destructive">{openingError}</p> : null}
      {playbooksQuery.loading || packsQuery.loading ? (
        <EmptyState message="正在读取工作室目录…" />
      ) : filtered.playbooks.length === 0 && filtered.packs.length === 0 ? (
        <EmptyState message="没有匹配的路由工作流或单节点包。" />
      ) : (
        <div className="space-y-4">
          {TIER_GROUPS.map(({ tier, label }) => {
            const groupPlaybooks = filtered.playbooks.filter((pb) => groupTierOfScope(pb.scope) === tier);
            const groupPacks = filtered.packs.filter((pk) => groupTierOfScope(pk.scope) === tier);
            if (groupPlaybooks.length === 0 && groupPacks.length === 0) return null;
            const cards = [
              ...groupPlaybooks.map((pb) => ({
                key: `pb:${pb.scope}:${pb.id}`, title: pb.title, description: pb.description, scope: pb.scope,
                kindLabel: "路由工作流", countLabel: `${pb.phaseCount} 阶段`, onOpen: () => void openPlaybook(pb),
              })),
              ...groupPacks.map((pack) => ({
                key: `pk:${pack.scope}:${pack.id}`, title: pack.title, description: pack.description, scope: pack.scope,
                kindLabel: "单节点包", countLabel: `${pack.skills.length} 技能`, onOpen: () => void openPack(pack),
              })),
            ];
            return (
              <section key={tier} className="space-y-2">
                <h3 className="text-xs font-medium text-muted-foreground">{label}（{cards.length}）</h3>
                <div className="grid min-w-0 grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                  {cards.map((card) => (
                    <Card key={card.key} className="flex min-w-0 flex-col justify-between gap-2.5 p-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex min-w-0 items-center justify-between gap-1.5">
                          <span className="min-w-0 truncate text-xs font-semibold text-foreground">{card.title}</span>
                          <Badge variant={TIER_SCOPE_LABELS[card.scope].variant} className="shrink-0">{TIER_SCOPE_LABELS[card.scope].label}</Badge>
                        </div>
                        {card.description ? <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">{card.description}</p> : null}
                      </div>
                      <div className="flex min-w-0 items-center justify-between gap-2 pt-0.5">
                        <div className="flex min-w-0 flex-wrap gap-1">
                          <Pill variant="outline" size="sm">{card.kindLabel}</Pill>
                          <Pill variant="secondary" size="sm">{card.countLabel}</Pill>
                        </div>
                        <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 px-2.5" onClick={card.onOpen}>
                          {card.scope === "builtin" ? "查看 / Fork" : "编辑"}
                        </Button>
                      </div>
                    </Card>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
