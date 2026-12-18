import { useState } from "react";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { EmptyState } from "@bb-ui/empty-state";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import type { CapabilityProfile, ModelCandidate } from "../../lib/domain-types.ts";
import type { WorkflowActionState } from "../../hooks/use-workflow-data.ts";
import { useRowIds } from "../graph/row-identity.ts";

/**
 * Capability cascades: the ordered models one profile may use, its quota pool,
 * and the leaf skills it mounts. Profiles are global in the read contract, so
 * the editor says that instead of inventing a second project scope.
 */

const REASONING_LEVELS = ["none", "low", "medium", "high", "xhigh", "max"] as const;

export function ProfilesEditor({
  profiles,
  actions,
}: {
  readonly profiles: readonly CapabilityProfile[];
  readonly actions: WorkflowActionState;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [edits, setEdits] = useState<Readonly<Record<string, CapabilityProfile>>>({});
  const [skill, setSkill] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const activeId = selectedId ?? profiles[0]?.id ?? null;
  const draft =
    activeId === null
      ? null
      : (edits[activeId] ?? profiles.find((profile) => profile.id === activeId) ?? null);
  const cascadeIds = useRowIds(draft?.modelCascade.length ?? 0);

  if (profiles.length === 0) {
    return <EmptyState message="还没有能力画像：内置画像会在服务端首次启动时写入 wh_config。" />;
  }

  const update = (patch: Partial<CapabilityProfile>) => {
    if (!draft) return;
    setEdits({ ...edits, [draft.id]: { ...draft, ...patch } });
  };

  const updateCandidate = (index: number, patch: Partial<ModelCandidate>) => {
    if (!draft) return;
    update({
      modelCascade: draft.modelCascade.map((entry, position) =>
        position === index ? { ...entry, ...patch } : entry,
      ),
    });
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
    <div className="grid min-w-0 gap-3 @min-[44rem]:grid-cols-[13rem_minmax(0,1fr)]">
      <ul className="min-w-0 space-y-1">
        {profiles.map((profile) => (
          <li key={profile.id} className="min-w-0">
            <Card
              role="button"
              tabIndex={0}
              aria-pressed={activeId === profile.id}
              onClick={() => {
                setSelectedId(profile.id);
                setNotice(null);
              }}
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
          <div className="grid min-w-0 gap-2 @min-[32rem]:grid-cols-2">
            <Input
              value={draft.label}
              aria-label="画像名称"
              onChange={(event) => update({ label: event.target.value })}
            />
            <Input
              value={draft.quotaPoolKey ?? ""}
              aria-label="配额池"
              placeholder="quotaPoolKey（可选）"
              onChange={(event) =>
                update({ ...(event.target.value ? { quotaPoolKey: event.target.value } : { quotaPoolKey: undefined }) })
              }
            />
            <Input
              value={draft.maxConcurrency === undefined ? "" : String(draft.maxConcurrency)}
              aria-label="最大并发"
              inputMode="numeric"
              placeholder="maxConcurrency（可选）"
              onChange={(event) => {
                const value = Number.parseInt(event.target.value, 10);
                update({
                  ...(Number.isFinite(value) && value >= 1 ? { maxConcurrency: value } : { maxConcurrency: undefined }),
                });
              }}
            />
          </div>

          <div className="space-y-1">
            <p className="text-xs font-medium text-foreground">模型级联（按序回退）</p>
            {draft.modelCascade.map((entry, index) => (
              <div key={cascadeIds[index]} className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Input
                  value={entry.providerId}
                  aria-label={`级联 ${index + 1} provider`}
                  className="min-w-0 flex-1"
                  onChange={(event) => updateCandidate(index, { providerId: event.target.value })}
                />
                <Input
                  value={entry.model}
                  aria-label={`级联 ${index + 1} model`}
                  className="min-w-0 flex-1"
                  onChange={(event) => updateCandidate(index, { model: event.target.value })}
                />
                <Select
                  value={entry.reasoningLevel ?? "none"}
                  onValueChange={(value) =>
                    updateCandidate(index, { reasoningLevel: value as ModelCandidate["reasoningLevel"] })
                  }
                >
                  <SelectTrigger aria-label={`级联 ${index + 1} reasoning`} className="w-28">
                    <SelectValue placeholder="level" />
                  </SelectTrigger>
                  <SelectContent>
                    {REASONING_LEVELS.map((level) => (
                      <SelectItem key={level} value={level}>
                        {level}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button type="button" size="sm" variant="ghost" onClick={() => move(index, -1)}>
                  ↑
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => move(index, 1)}>
                  ↓
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={draft.modelCascade.length <= 1}
                  onClick={() =>
                    update({ modelCascade: draft.modelCascade.filter((_, position) => position !== index) })
                  }
                >
                  移除
                </Button>
              </div>
            ))}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                update({
                  modelCascade: [...draft.modelCascade, { providerId: "", model: "" }],
                })
              }
            >
              添加候选
            </Button>
          </div>

          <div className="space-y-1">
            <p className="text-xs font-medium text-foreground">默认原子技能</p>
            <div className="flex min-w-0 flex-wrap gap-1">
              {draft.skills.map((entry) => (
                <span key={entry} className="inline-flex min-w-0 items-center gap-0.5">
                  <Pill variant="outline" size="sm">
                    {entry}
                  </Pill>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`移除技能 ${entry}`}
                    onClick={() => update({ skills: draft.skills.filter((item) => item !== entry) })}
                  >
                    移除
                  </Button>
                </span>
              ))}
            </div>
            <Input
              value={skill}
              aria-label="新增技能"
              placeholder="技能名，回车添加"
              onChange={(event) => setSkill(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                const name = skill.trim();
                if (!name || draft.skills.includes(name)) return;
                update({ skills: [...draft.skills, name] });
                setSkill("");
              }}
            />
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button type="button" size="sm" disabled={actions.pending !== null} onClick={() => void save()}>
              保存画像
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={actions.pending !== null}
              onClick={() => {
                void actions.resetCooldown(draft.id, draft.quotaPoolKey).then((cleared) => {
                  setNotice(cleared ? "冷却池已清空" : null);
                });
              }}
            >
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
