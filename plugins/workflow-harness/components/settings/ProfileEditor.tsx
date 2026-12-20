import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { EmptyState } from "@bb-ui/empty-state";
import { Input } from "@bb-ui/input";
import type { CapabilityProfile, ModelCandidate } from "../../lib/domain-types.ts";
import type {
  CatalogProviderView, CatalogSkillView, WorkflowActionState,
} from "../../hooks/use-workflow-data.ts";
import { candidateMatchesProvider, defaultCandidateOf } from "../../hooks/catalog-logic.ts";
import { ProviderModelPicker, SkillPicker } from "../ui/catalog-pickers.tsx";
import { useRowIds } from "../ui/row-identity.ts";

/**
 * Capability cascades: the ordered models one profile may use, its quota pool,
 * and the leaf skills it mounts. Every model row is a live provider/model
 * picker, so a cascade can never name a model this machine cannot run.
 */

export function ProfilesEditor({
  profiles, actions, providers, skills }: {
  readonly profiles: readonly CapabilityProfile[];
  readonly actions: WorkflowActionState;
  readonly providers: readonly CatalogProviderView[];
  readonly skills: readonly CatalogSkillView[];
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [edits, setEdits] = useState<Readonly<Record<string, CapabilityProfile>>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const activeId = selectedId ?? profiles[0]?.id ?? null;
  const draft = activeId === null ? null
    : (edits[activeId] ?? profiles.find((profile) => profile.id === activeId) ?? null);
  const cascadeIds = useRowIds(draft?.modelCascade.length ?? 0);

  if (profiles.length === 0) {
    return <EmptyState message="还没有能力画像：内置画像会在服务端首次启动时写入配置。" />;
  }

  const update = (patch: Partial<CapabilityProfile>) => {
    if (!draft) return;
    setEdits({ ...edits, [draft.id]: { ...draft, ...patch } });
  };
  const updateCandidate = (index: number, patch: Partial<ModelCandidate>) => {
    if (!draft) return;
    update({
      modelCascade: draft.modelCascade.map((entry, position) =>
        position === index ? { ...entry, ...patch } : entry) });
  };
  const move = (index: number, delta: number) => {
    if (!draft) return;
    const next = [...draft.modelCascade];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const [entry] = next.splice(index, 1);
    if (!entry) return;
    next.splice(target, 0, entry);
    update({ modelCascade: next });
  };
  const save = async () => {
    if (!draft) return;
    setNotice(null);
    const saved = await actions.upsertProfile(draft);
    if (saved) setNotice(`已保存画像 ${saved.id}`);
  };

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 @min-[44rem]:grid-cols-[13rem_minmax(0,1fr)]">
      <ul className="grid min-w-0 grid-cols-2 gap-1.5 @min-[44rem]:block @min-[44rem]:space-y-1">
        {profiles.map((profile) => (
          <li key={profile.id} className="min-w-0">
            <Card
              role="button" tabIndex={0} aria-pressed={activeId === profile.id}
              onClick={() => { setSelectedId(profile.id); setNotice(null); }}
              onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        setSelectedId(profile.id);
        setNotice(null);
        }}
              className={`min-w-0 cursor-pointer px-2 py-1.5 ${activeId === profile.id ? "border-primary ring-1 ring-primary/30" : "hover:border-primary/50"}`}
            >
              <span className="block w-full truncate text-left text-xs">{profile.label}</span>
              <span className="block w-full truncate text-left font-mono text-[11px] text-subtle-foreground">
                {profile.id} · {profile.modelCascade.length} 级
              </span>
            </Card>
          </li>
        ))}
      </ul>

      {draft ? (
        <div className="min-w-0 space-y-2.5">
          <p className="text-[11px] text-muted-foreground">
            画像只有全局一层；项目差异靠硬策略收紧，不靠第二份画像。
          </p>
          <div className="grid min-w-0 grid-cols-1 gap-2 @min-[32rem]:grid-cols-3">
            <div className="min-w-0 space-y-1"><span className="block text-[11px] text-muted-foreground">画像名称</span>
              <Input value={draft.label} aria-label="画像名称" onChange={(event) => update({ label: event.target.value })} /></div>
            <div className="min-w-0 space-y-1"><span className="block text-[11px] text-muted-foreground">配额池（可选）</span>
              <Input value={draft.quotaPoolKey ?? ""} aria-label="配额池" placeholder="例如 default" onChange={(event) => update({ ...(event.target.value ? { quotaPoolKey: event.target.value } : { quotaPoolKey: undefined }) })} /></div>
            <div className="min-w-0 space-y-1"><span className="block text-[11px] text-muted-foreground">最大并发（可选）</span>
              <Input value={draft.maxConcurrency === undefined ? "" : String(draft.maxConcurrency)} aria-label="最大并发" inputMode="numeric" placeholder="不限"
                onChange={(event) => { const value = Number.parseInt(event.target.value, 10); update({ ...(Number.isFinite(value) && value >= 1 ? { maxConcurrency: value } : { maxConcurrency: undefined }) }); }} /></div>
          </div>
          <div className="min-w-0 space-y-1"><span className="block text-[11px] text-muted-foreground">画像备注（可选）</span>
            <Input value={draft.description ?? ""} aria-label="画像备注" placeholder="说明适用场景"
              onChange={(event) => update({ ...(event.target.value.trim() ? { description: event.target.value } : { description: undefined }) })} /></div>

          <div className="space-y-1">
            <p className="text-xs font-medium text-foreground">模型级联（按序回退）</p>
            {draft.modelCascade.map((entry, index) => (
              <div key={cascadeIds[index]} className="min-w-0 space-y-1.5 overflow-hidden rounded-md border border-border p-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-muted-foreground">第 {index + 1} 级</span>
                  <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => move(index, -1)}>↑</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => move(index, 1)}>↓</Button>
                  <Button type="button" size="sm" variant="ghost" disabled={draft.modelCascade.length <= 1} onClick={() => update({ modelCascade: draft.modelCascade.filter((_, position) => position !== index) })}>
                    移除
                  </Button>
                </div>
                {providers.length > 0 && !candidateMatchesProvider(entry, providers) ? (
                  <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                    title="当前机器未找到这个 provider / model，请改用目录里的可选值">
                    未匹配
                  </Badge>
                ) : null}
                <ModelRow
                  providers={providers}
                  value={entry}
                  onChange={(next) => updateCandidate(index, next)}
                />
              </div>
            ))}
            <Button type="button" size="sm" variant="outline"
              onClick={() => {
                // Prefill the host's first usable provider so a new cascade row
                // is one pick away from valid instead of two empty boxes.
                const usable = providers.find((entry) => entry.available) ?? providers[0] ?? null;
                update({ modelCascade: [...draft.modelCascade, defaultCandidateOf(usable)] });
              }}>
              添加候选
            </Button>
          </div>

          <div className="space-y-1">
            <p className="text-xs font-medium text-foreground">默认原子技能</p>
            <SkillPicker skills={skills} selected={draft.skills} onChange={(next) => update({ skills: [...next] })} />
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button type="button" size="sm" disabled={actions.pending !== null} onClick={() => void save()}>
              保存画像
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={actions.pending !== null}
              onClick={() => {
                void actions.resetCooldown(draft.id, draft.quotaPoolKey).then((cleared) => {
        setNotice(cleared ? "冷却池已清空" : null);
        });
        }}>
              重置冷却
            </Button>
            {notice ? <span className="text-xs text-emerald-700 dark:text-emerald-300">{notice}</span> : null}
            {actions.error ? <span className="text-xs text-destructive">{actions.error}</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ModelRow({
  providers, value, onChange }: {
  readonly providers: readonly CatalogProviderView[];
  readonly value: ModelCandidate;
  readonly onChange: (next: ModelCandidate) => void;
}) {
  return (
    <ProviderModelPicker
      providers={providers}
      value={{ providerId: value.providerId, model: value.model, ...(value.reasoningLevel ? { reasoningLevel: value.reasoningLevel } : {}) }}
      onChange={(next) => onChange({
        providerId: next.providerId,
        model: next.model,
        ...(next.reasoningLevel ? { reasoningLevel: next.reasoningLevel as ModelCandidate["reasoningLevel"] } : {}) })}
    />
  );
}
