import { useState } from "react";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import type {
  CatalogProjectView, CatalogProviderView, CatalogSkillView,
} from "../../hooks/use-workflow-data.ts";
import {
  ALL_PROJECTS, CUSTOM_VALUE, NO_VALUE, addableSkills, defaultCandidateOf, reasoningLevelsFor,
  type CatalogEnvironmentView,
} from "../../hooks/catalog-logic.ts";
export {
  ALL_PROJECTS, CUSTOM_VALUE, NO_VALUE, REASONING_LEVELS, TIER_SCOPE_LABELS,
  UI_ONLY_LOCK_LABELS, WRITABLE_SCOPES,
  defaultEnvironmentOf, environmentById, gateCommandsText, parseGateCommands,
  projectById, uiOnlyLockLabel,
} from "../../hooks/catalog-logic.ts";
export type { CatalogEnvironmentView, CatalogProjectView } from "../../hooks/catalog-logic.ts";

/**
 * Live BB catalog pickers: projects, environments, provider/model/reasoning,
 * and skills. Everything here reads `catalog.list`, so no surface ever asks a
 * person to type an opaque project, environment, model, or skill id.
 */

/** Shared containment for `@bb-ui/select` triggers and mobile bottom sheets. */
export const SELECT_TRIGGER_CLASS =
  "min-w-0 max-w-full gap-1.5 overflow-hidden [&>span]:block [&>span]:min-w-0 [&>span]:flex-1 [&>span]:truncate [&>span]:text-left [&_svg]:shrink-0";
export const SELECT_CONTENT_CLASS =
  "max-h-[min(52dvh,calc(92dvh-var(--bb-drawer-keyboard-inset,0px)-6rem))] md:max-h-96 md:max-w-[min(32rem,calc(100vw-2rem))] overscroll-contain overflow-x-hidden [&_[role=option]>span:last-child]:min-w-0 [&_[role=option]>span:last-child]:break-words";
export const COMPACT_DIALOG_SHELL_CLASS =
  "max-h-[min(66dvh,calc(92dvh-var(--bb-drawer-keyboard-inset,0px)-2rem))]";

export function ProjectSelect({
  projects, value, onChange, label = "项目", allLabel, disabled = false, loading = false,
}: {
  readonly projects: readonly CatalogProjectView[];
  readonly value: string | null;
  readonly onChange: (projectId: string | null) => void;
  readonly label?: string;
  /** When set, the select gains one sentinel row (e.g. 全部项目 / 全局配置). */
  readonly allLabel?: string;
  readonly disabled?: boolean;
  /** A first read in flight: say so instead of flashing an empty state. */
  readonly loading?: boolean;
}) {
  if (projects.length === 0) {
    return <EmptyState message={loading
      ? "正在读取 BB 项目…"
      : "BB 里还没有任何项目：先新建一个项目，或在高级选项里手填工作区路径。"} />;
  }
  const sentinel = allLabel === undefined ? null : ALL_PROJECTS;
  const current = value ?? sentinel ?? "";
  const stray = value !== null && !projects.some((project) => project.id === value);
  return (
    <Select value={current} onValueChange={(next) => onChange(next === ALL_PROJECTS ? null : next)} disabled={disabled}>
      <SelectTrigger aria-label={label} className={SELECT_TRIGGER_CLASS}><SelectValue placeholder={label} /></SelectTrigger>
      <SelectContent className={SELECT_CONTENT_CLASS}>
        {allLabel === undefined ? null : <SelectItem value={ALL_PROJECTS}>{allLabel}</SelectItem>}
        {projects.map((project) => (
          <SelectItem key={project.id} value={project.id}>
            {project.name} · {project.defaultPath ?? `${project.environments.length} 个环境`}
          </SelectItem>
        ))}
        {stray && value !== null ? <SelectItem value={value}>{value}（不在目录中）</SelectItem> : null}
      </SelectContent>
    </Select>
  );
}

export function EnvironmentSelect({
  project, value, onChange, disabled = false }: {
  readonly project: CatalogProjectView | null;
  readonly value: string | null;
  readonly onChange: (env: CatalogEnvironmentView | null) => void;
  readonly disabled?: boolean;
}) {
  const environments = project?.environments ?? [];
  if (project === null) return <EmptyState message="先选择项目，再从它的工作区里挑一个。" />;
  if (environments.length === 0) {
    return <EmptyState message={`「${project.name}」还没有就绪的工作区：展开高级选项手动指定路径。`} />;
  }
  const current = environments.find((env) => env.id === value) ?? null;
  return (
    <Select
      value={current?.id ?? ""}
      onValueChange={(next) => onChange(environments.find((env) => env.id === next) ?? null)}
      disabled={disabled}
    >
      <SelectTrigger aria-label="工作区" className={SELECT_TRIGGER_CLASS}><SelectValue placeholder="选择工作区" /></SelectTrigger>
      <SelectContent className={SELECT_CONTENT_CLASS}>
        {environments.map((env) => (
          <SelectItem key={env.id} value={env.id}>
            {env.name} · {env.baseBranch ?? "默认分支"}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export interface ModelSelection {
  readonly providerId: string;
  readonly model: string;
  readonly reasoningLevel?: string | undefined;
}

export function ProviderModelPicker({
  providers, value, onChange, disabled = false, levelLabel = "思考强度",
}: {
  readonly providers: readonly CatalogProviderView[];
  readonly value: ModelSelection;
  readonly onChange: (next: ModelSelection) => void;
  readonly disabled?: boolean;
  readonly levelLabel?: string;
}) {
  const [customModel, setCustomModel] = useState(false);
  const [customProvider, setCustomProvider] = useState(false);
  const provider = providers.find((entry) => entry.id === value.providerId) ?? null;
  const models = provider?.models ?? [];
  const model = models.find((entry) => entry.model === value.model) ?? null;
  const levels = reasoningLevelsFor(model);
  // An empty value (a fresh cascade candidate) shows the list, never a text box;
  // the text box is only for a provider this host does not know.
  const manualProvider =
    providers.length === 0 || customProvider || (value.providerId !== "" && provider === null);
  const customModelField = customModel || models.length === 0 || (value.model !== "" && model === null);
  const pickProvider = (providerId: string) => {
    const next = defaultCandidateOf(providers.find((entry) => entry.id === providerId) ?? null);
    setCustomModel(false);
    onChange({
      providerId: next.providerId,
      model: next.model,
      ...(next.reasoningLevel === undefined ? {} : { reasoningLevel: next.reasoningLevel }),
    });
  };
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5 @min-[32rem]:grid-cols-3">
      {manualProvider ? (
        <div className="flex min-w-0 items-center gap-1">
          <Input value={value.providerId} aria-label="服务商 ID" placeholder="服务商 ID"
            className="min-w-0 flex-1" disabled={disabled}
            onChange={(event) => onChange({ ...value, providerId: event.target.value })} />
          {providers.length === 0 ? null : (
            <Button type="button" size="sm" variant="ghost" className="shrink-0" disabled={disabled}
              onClick={() => {
                setCustomProvider(false);
                onChange({ providerId: "", model: "" });
              }}>
              改用列表
            </Button>
          )}
        </div>
      ) : (
        <Select
          value={provider?.id ?? ""}
          disabled={disabled}
          onValueChange={(next) => {
            if (next === CUSTOM_VALUE) {
              setCustomProvider(true);
              onChange({ providerId: "", model: "" });
              return;
            }
            pickProvider(next);
          }}
        >
          <SelectTrigger aria-label="服务商" className={SELECT_TRIGGER_CLASS}><SelectValue placeholder="选择服务商" /></SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            {providers.map((entry) => (
              <SelectItem key={entry.id} value={entry.id}>
                {entry.available ? entry.name : `${entry.name}（不可用）`}
              </SelectItem>
            ))}
            <SelectItem value={CUSTOM_VALUE}>自定义服务商…</SelectItem>
          </SelectContent>
        </Select>
      )}

      {provider === null && !customProvider && providers.length > 0 ? (
        <Select value="" disabled>
          <SelectTrigger aria-label="模型" className={SELECT_TRIGGER_CLASS}><SelectValue placeholder="先选择服务商" /></SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}><SelectItem value={NO_VALUE}>先选择服务商</SelectItem></SelectContent>
        </Select>
      ) : customModelField ? (
        <Input value={value.model} aria-label="自定义模型" placeholder="模型 ID" disabled={disabled}
          onChange={(event) => onChange({ ...value, model: event.target.value })} />
      ) : (
        <Select
          value={model?.model ?? ""}
          disabled={disabled}
          onValueChange={(next) => {
            if (next === CUSTOM_VALUE) {
              setCustomModel(true);
              return;
            }
            const picked = models.find((entry) => entry.model === next) ?? null;
            onChange({
              ...value,
              model: next,
              ...(picked?.defaultReasoningLevel ? { reasoningLevel: picked.defaultReasoningLevel } : {}),
            });
          }}
        >
          <SelectTrigger aria-label="模型" className={SELECT_TRIGGER_CLASS}><SelectValue placeholder="选择模型" /></SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            {models.map((entry) => (
              <SelectItem key={entry.model} value={entry.model}>
                {entry.displayName}{entry.isDefault ? " · 默认" : ""}
              </SelectItem>
            ))}
            <SelectItem value={CUSTOM_VALUE}>自定义模型…</SelectItem>
          </SelectContent>
        </Select>
      )}

      <Select
        value={value.reasoningLevel ?? NO_VALUE}
        disabled={disabled}
        onValueChange={(next) => {
          const { reasoningLevel: _previous, ...rest } = value;
          onChange(next === NO_VALUE ? rest : { ...rest, reasoningLevel: next });
        }}
      >
        <SelectTrigger aria-label={levelLabel} className={SELECT_TRIGGER_CLASS}><SelectValue placeholder={levelLabel} /></SelectTrigger>
        <SelectContent className={SELECT_CONTENT_CLASS}>
          <SelectItem value={NO_VALUE}>默认</SelectItem>
          {levels.map((level) => <SelectItem key={level} value={level}>{level}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Leaf skills only: orchestrator skills would recurse into orchestration. */
export function SkillPicker({
  skills, selected, onChange, disabled = false }: {
  readonly skills: readonly CatalogSkillView[];
  readonly selected: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  readonly disabled?: boolean;
}) {
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState("");
  const addable = addableSkills(skills, selected);
  const add = (name: string) => {
    const trimmed = name.trim();
    if (trimmed === "" || selected.includes(trimmed)) return;
    onChange([...selected, trimmed]);
    setDraft("");
  };
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {selected.length === 0 ? <span className="text-[11px] text-muted-foreground">还没有挂载技能。</span> : null}
        {selected.map((name) => (
          <span key={name} className="inline-flex max-w-full min-w-0 items-center rounded border border-border bg-background pl-2 pr-0.5 text-xs">
            <span className="min-w-0 truncate">{name}</span>
            <Button type="button" size="icon" variant="ghost" className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
              aria-label={`移除技能 ${name}`} disabled={disabled} onClick={() => onChange(selected.filter((entry) => entry !== name))}>
              <Icon name="X" className="size-3" aria-hidden="true" />
            </Button>
          </span>
        ))}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Select value={NO_VALUE} disabled={disabled || addable.length === 0} onValueChange={(next) => add(next)}>
          <SelectTrigger aria-label="添加技能" className={`${SELECT_TRIGGER_CLASS} flex-1`}>
            <SelectValue placeholder={addable.length === 0 ? "没有可添加的原子技能" : "添加原子技能"} />
          </SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            <SelectItem value={NO_VALUE}>选择技能…</SelectItem>
            {addable.map((skill) => (
              <SelectItem key={skill.name} value={skill.name}>
                {skill.name}{skill.description ? ` · ${skill.description.slice(0, 40)}` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="button" size="sm" variant="ghost" className="shrink-0" disabled={disabled} onClick={() => setCustom(!custom)}>
          手填技能名
        </Button>
      </div>
      {custom ? (
        <Input value={draft} aria-label="技能名" placeholder="技能名，回车添加" disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        add(draft);
        }} />
      ) : null}
      <p className="text-[11px] text-muted-foreground">
        已自动过滤编排类 Skill（interrogate/arena/swarm 等），叶子节点仅可挂载原子技能。
      </p>
    </div>
  );
}
