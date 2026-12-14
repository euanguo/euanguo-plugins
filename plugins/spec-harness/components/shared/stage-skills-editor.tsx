import { useEffect, useMemo, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import type { OverflowFadeTone } from "@bb-ui/overflow-fade";
import { Pill } from "@bb-ui/pill";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import {
  type AvailableSkillItem,
  MODEL_STAGES,
  type ModelStage,
  type StageSkillsConfig,
} from "../../lib/schemas.ts";
import { HorizontalFadeStrip } from "./horizontal-fade-strip.tsx";
import { MODEL_STAGE_LABELS } from "./status-badges.tsx";

export interface StageSkillsEditorProps {
  readonly value: StageSkillsConfig;
  readonly projectOverrides?: Partial<Record<ModelStage, string[]>>;
  readonly bbProjectId?: string | null;
  readonly surfaceTone?: OverflowFadeTone;
  readonly disabled?: boolean;
  readonly onChangeStageSkills: (
    stage: ModelStage,
    skills: string[],
  ) => void | Promise<void>;
  readonly onResetStageOverride?: (stage: ModelStage) => void | Promise<void>;
}

const STAGE_SKILL_HINTS: Record<ModelStage, string> = {
  plan: "例如: software-design-philosophy",
  spec_review: "例如: software-design-philosophy",
  preflight: "例如: research",
  worker: "例如: oil-frontend, property-based-testing",
  diff_review: "例如: ce-code-review",
  simplify: "例如: ce-simplify-code",
  remediation: "例如: property-based-testing",
};

export function StageSkillsEditor({
  value,
  projectOverrides,
  bbProjectId = null,
  surfaceTone = "surface-raised",
  disabled = false,
  onChangeStageSkills,
  onResetStageOverride,
}: StageSkillsEditorProps) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const [stage, setStage] = useState<ModelStage>("diff_review");
  const [available, setAvailable] = useState<AvailableSkillItem[]>([]);
  const [pickedSkill, setPickedSkill] = useState("");
  const [manualSkill, setManualSkill] = useState("");
  const [loadingSkills, setLoadingSkills] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadingSkills(true);
    void rpc
      .call("listAvailableSkills", { bbProjectId })
      .then((res) => {
        if (!cancelled) setAvailable(res.skills);
      })
      .catch(() => {
        if (!cancelled) setAvailable([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingSkills(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bbProjectId, rpc]);

  const currentList = value[stage] ?? [];
  const hasOverride = Boolean(
    projectOverrides && projectOverrides[stage] !== undefined,
  );
  const availableByName = useMemo(
    () => new Map(available.map((s) => [s.name, s])),
    [available],
  );
  const selectableSkills = useMemo(
    () => available.filter((s) => !currentList.includes(s.name)),
    [available, currentList],
  );

  const addSkillName = async (raw: string) => {
    const clean = raw.trim();
    if (!clean || currentList.includes(clean)) return;
    await onChangeStageSkills(stage, [...currentList, clean]);
    setPickedSkill("");
    setManualSkill("");
  };

  const removeSkillName = async (name: string) => {
    await onChangeStageSkills(
      stage,
      currentList.filter((item) => item !== name),
    );
  };

  return (
    <div className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3.5">
      <HorizontalFadeStrip tone={surfaceTone}>
        <div className="flex w-max items-center gap-1.5">
          {MODEL_STAGES.map((st) => {
            const count = (value[st] ?? []).length;
            const overridden = Boolean(
              projectOverrides && projectOverrides[st] !== undefined,
            );
            return (
              <Button
                key={st}
                type="button"
                size="sm"
                variant={stage === st ? "secondary" : "ghost"}
                onClick={() => setStage(st)}
                className="shrink-0 gap-1.5"
              >
                <span>{MODEL_STAGE_LABELS[st]}</span>
                {count > 0 ? (
                  <Pill variant="outline" size="sm" className="sh-tabular">
                    {count}
                  </Pill>
                ) : null}
                {overridden ? (
                  <Pill variant="secondary" size="sm" className="sh-badge-info">
                    覆盖
                  </Pill>
                ) : null}
              </Button>
            );
          })}
        </div>
      </HorizontalFadeStrip>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          当前阶段：{MODEL_STAGE_LABELS[stage]}（留空则仅使用 Spec Harness
          内置精简方法论；挂载后派发前自动注入本机 SKILL.md 路径）
        </span>
        {hasOverride && onResetStageOverride ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => void onResetStageOverride(stage)}
          >
            恢复继承全局
          </Button>
        ) : null}
      </div>

      {currentList.length === 0 ? (
        <EmptyStatePanel className="py-4 text-xs">
          此阶段未挂载额外 Skill（开箱即用内置精简指令；可按需添加，如{" "}
          {STAGE_SKILL_HINTS[stage]}）。
        </EmptyStatePanel>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {currentList.map((skillName) => {
            const meta = availableByName.get(skillName);
            return (
              <div
                key={skillName}
                className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-muted/35 py-1 pl-2.5 pr-1 text-xs"
              >
                <span className="truncate font-mono font-medium text-foreground">
                  {skillName}
                </span>
                {meta ? (
                  <Pill variant="outline" size="sm" className="hidden sm:inline-flex">
                    {meta.scope}
                  </Pill>
                ) : (
                  <Pill variant="secondary" size="sm" className="sh-badge-warning">
                    按名注入
                  </Pill>
                )}
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`移除 ${skillName}`}
                  disabled={disabled}
                  onClick={() => void removeSkillName(skillName)}
                  className={`${COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS} text-muted-foreground hover:text-destructive`}
                >
                  <Icon name="X" />
                </Button>
              </div>
            );
          })}
        </div>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {selectableSkills.length > 0 ? (
          <div className="flex min-w-0 items-center gap-1.5">
            <Select
              value={pickedSkill}
              onValueChange={(v) => {
                setPickedSkill(v);
                void addSkillName(v);
              }}
              disabled={disabled || loadingSkills}
            >
              <SelectTrigger className="min-w-0 flex-1">
                <SelectValue
                  placeholder={
                    loadingSkills
                      ? "扫描本机可用 Skills..."
                      : `从本机已装 Skill 选择 (${selectableSkills.length})`
                  }
                />
              </SelectTrigger>
              <SelectContent data-bb-plugin="spec-harness">
                {selectableSkills.map((s) => (
                  <SelectItem key={s.name} value={s.name}>
                    {s.name} ({s.scope})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        <div className="flex min-w-0 items-center gap-1.5">
          <Input
            value={manualSkill}
            disabled={disabled}
            onChange={(e) => setManualSkill(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && manualSkill.trim()) {
                e.preventDefault();
                void addSkillName(manualSkill);
              }
            }}
            placeholder={`手动输入 Skill 名（${STAGE_SKILL_HINTS[stage]}）`}
            className="min-w-0 flex-1 font-mono"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || !manualSkill.trim()}
            onClick={() => void addSkillName(manualSkill)}
          >
            <Icon name="Plus" />
            挂载
          </Button>
        </div>
      </div>
    </div>
  );
}
