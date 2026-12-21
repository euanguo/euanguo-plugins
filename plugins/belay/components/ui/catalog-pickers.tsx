import { useState } from "react";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { Input } from "@bb-ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import {
  ALL_PROJECTS,
  CUSTOM_VALUE,
  NO_VALUE,
  defaultCandidateOf,
  reasoningLevelsFor,
  type CatalogProjectView,
  type CatalogProviderView,
} from "../../hooks/catalog-logic.ts";

export {
  ALL_PROJECTS,
  BLOCKING_SEVERITY_OPTIONS,
  CUSTOM_VALUE,
  NO_VALUE,
  REASONING_LEVELS,
  SKILL_SOURCE_LABELS,
  gateCommandsText,
  parseDetectedGates,
  parseGateCommands,
  parseStringList,
  projectById,
  stringListText,
} from "../../hooks/catalog-logic.ts";
export type { CatalogEnvironmentView, CatalogProjectView, CatalogProviderView } from "../../hooks/catalog-logic.ts";

/** Shared containment for `@bb-ui/select` triggers and mobile bottom sheets. */
export const SELECT_TRIGGER_CLASS =
  "min-w-0 max-w-full gap-1.5 overflow-hidden [&>span]:block [&>span]:min-w-0 [&>span]:flex-1 [&>span]:truncate [&>span]:text-left [&_svg]:shrink-0";
export const SELECT_CONTENT_CLASS =
  "max-h-[min(52dvh,calc(92dvh-var(--bb-drawer-keyboard-inset,0px)-6rem))] md:max-h-96 md:max-w-[min(32rem,calc(100vw-2rem))] overscroll-contain overflow-x-hidden [&_[role=option]>span:last-child]:min-w-0 [&_[role=option]>span:last-child]:break-words";
export const COMPACT_DIALOG_SHELL_CLASS =
  "max-h-[min(66dvh,calc(92dvh-var(--bb-drawer-keyboard-inset,0px)-2rem))]";

export const TIER_SCOPE_LABELS: Readonly<
  Record<"builtin" | "global" | "project", { readonly label: string; readonly variant: "default" | "secondary" | "outline" | "destructive" }>
> = {
  builtin: { label: "内置配方", variant: "outline" },
  global: { label: "全局", variant: "secondary" },
  project: { label: "项目", variant: "default" },
};

export function ProjectSelect({
  projects,
  value,
  onChange,
  label = "项目",
  allLabel,
  disabled = false,
  loading = false,
}: {
  readonly projects: readonly CatalogProjectView[];
  readonly value: string | null;
  readonly onChange: (projectId: string | null) => void;
  readonly label?: string;
  readonly allLabel?: string;
  readonly disabled?: boolean;
  readonly loading?: boolean;
}) {
  if (projects.length === 0) {
    return (
      <EmptyState
        message={
          loading
            ? "正在读取 BB 项目…"
            : "BB 里还没有任何项目：先新建一个项目以启用工作区检测与技能体检。"
        }
      />
    );
  }
  const sentinel = allLabel === undefined ? null : ALL_PROJECTS;
  const current = value ?? sentinel ?? "";
  const stray = value !== null && !projects.some((project) => project.id === value);
  return (
    <Select value={current} onValueChange={(next) => onChange(next === ALL_PROJECTS ? null : next)} disabled={disabled}>
      <SelectTrigger aria-label={label} className={SELECT_TRIGGER_CLASS}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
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

export interface ModelSelection {
  readonly providerId: string;
  readonly model: string;
  readonly reasoningLevel?: string | undefined;
}

export function ProviderModelPicker({
  providers,
  value,
  onChange,
  disabled = false,
  levelLabel = "思考强度",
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
  const manualProvider =
    providers.length === 0 || customProvider || (value.providerId !== "" && provider === null);
  const customModelField =
    customModel || models.length === 0 || value.model === "auto" || (value.model !== "" && model === null);

  const pickProvider = (providerId: string) => {
    const next = defaultCandidateOf(providers.find((entry) => entry.id === providerId) ?? null);
    setCustomModel(false);
    onChange({
      providerId: next.providerId,
      model: next.model || "auto",
      ...(next.reasoningLevel === undefined ? {} : { reasoningLevel: next.reasoningLevel }),
    });
  };

  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5 @min-[32rem]:grid-cols-3">
      {manualProvider ? (
        <div className="flex min-w-0 items-center gap-1">
          <Input
            value={value.providerId}
            aria-label="服务商 ID"
            placeholder="服务商 ID"
            className="min-w-0 flex-1"
            disabled={disabled}
            onChange={(event) => onChange({ ...value, providerId: event.target.value })}
          />
          {providers.length === 0 ? null : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="shrink-0"
              aria-label="从列表选择服务商"
              disabled={disabled}
              onClick={() => {
                setCustomProvider(false);
                onChange({ providerId: "", model: "auto" });
              }}
            >
              列表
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
              onChange({ providerId: "", model: "auto" });
              return;
            }
            pickProvider(next);
          }}
        >
          <SelectTrigger aria-label="服务商" className={SELECT_TRIGGER_CLASS}>
            <SelectValue placeholder="选择服务商" />
          </SelectTrigger>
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
          <SelectTrigger aria-label="模型" className={SELECT_TRIGGER_CLASS}>
            <SelectValue placeholder="先选择服务商" />
          </SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            <SelectItem value={NO_VALUE}>先选择服务商</SelectItem>
          </SelectContent>
        </Select>
      ) : customModelField ? (
        <div className="flex min-w-0 items-center gap-1">
          <Input
            value={value.model}
            aria-label="模型 ID"
            placeholder="模型 ID 或 auto"
            className="min-w-0 flex-1"
            disabled={disabled}
            onChange={(event) => onChange({ ...value, model: event.target.value })}
          />
          {models.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="shrink-0"
              aria-label="从列表选择模型"
              disabled={disabled}
              onClick={() => {
                setCustomModel(false);
                const def = models.find((m) => m.isDefault) ?? models[0];
                if (def) onChange({ ...value, model: def.model });
              }}
            >
              列表
            </Button>
          ) : null}
        </div>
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
          <SelectTrigger aria-label="模型" className={SELECT_TRIGGER_CLASS}>
            <SelectValue placeholder="选择模型" />
          </SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            {models.map((entry) => (
              <SelectItem key={entry.model} value={entry.model}>
                {entry.displayName}
                {entry.isDefault ? " · 默认" : ""}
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
        <SelectTrigger aria-label={levelLabel} className={SELECT_TRIGGER_CLASS}>
          <SelectValue placeholder={levelLabel} />
        </SelectTrigger>
        <SelectContent className={SELECT_CONTENT_CLASS}>
          <SelectItem value={NO_VALUE}>默认</SelectItem>
          {levels.map((level) => (
            <SelectItem key={level} value={level}>
              {level}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
