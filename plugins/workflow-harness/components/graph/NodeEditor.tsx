import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Switch } from "@bb-ui/switch";
import type { WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type { CatalogSkillView, ProfileRecord } from "../../hooks/use-workflow-data.ts";
import { SkillPicker } from "../ui/catalog-pickers.tsx";
import type { NodePatch } from "./graph-draft.ts";
import { useRowIds } from "./row-identity.ts";

/**
 * The parameter half of the safe editor: a skip switch row per node, and one
 * form for the selected node. Every change goes back through `patchNode`, which
 * re-parses the graph, so an edit cannot leave the IR in a half-valid state.
 */

export const WORKSPACE_MODE_OPTIONS = [
  { value: "repo_tree_readonly", label: "仓库树只读 · 非 OS 沙箱" },
  { value: "worktree", label: "独立 worktree" },
  { value: "scoped_inplace", label: "就地写入 · 声明范围" }] as const;

export function SkipRow({
  node,
  skipped,
  blocker,
  onToggle }: {
  readonly node: WorkflowNodeSpec;
  readonly skipped: boolean;
  readonly blocker: string | null;
  readonly onToggle: () => void;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded px-1 py-0.5">
      <Switch checked={!skipped} disabled={!skipped && blocker !== null} onCheckedChange={onToggle} aria-label={`启用节点 ${node.id}`} />
      <span className="min-w-0 flex-1 truncate text-[11px] font-mono text-foreground">{node.id}</span>
      {skipped ? (
        <Pill variant="outline" size="sm">
          已跳过
        </Pill>
      ) : blocker ? (
        <Badge variant="outline" className="shrink-0">
          锁定
        </Badge>
      ) : null}
    </div>
  );
}

export function NodeEditor({
  node, profiles, availableSkills, skillDraft, onSkillDraft, onPatch, seats, onSeats }: {
  readonly node: WorkflowNodeSpec;
  readonly profiles: readonly ProfileRecord[];
  /** Live BB skills; when absent the editor falls back to a plain name input. */
  readonly availableSkills?: readonly CatalogSkillView[];
  readonly skillDraft: string;
  readonly onSkillDraft: (value: string) => void;
  readonly onPatch: (patch: NodePatch) => void;
  readonly seats: readonly Record<string, unknown>[] | null;
  readonly onSeats: (entries: readonly Record<string, unknown>[]) => void;
}) {
  const child = node.kind === "fanout" ? node.child : node.kind === "agent" ? node : null;
  const skills = child?.skills ?? [];
  const mode = child?.heterogeneity?.mode ?? "prefer";
  const workspaceMode =
    node.kind === "agent" || node.kind === "fanout" ? node.workspaceMode : "worktree";
  const seatIds = useRowIds(seats?.length ?? 0);

  return (
    <div className="space-y-2 border-t border-border pt-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <Badge variant="secondary">{node.kind}</Badge>
        <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{node.id}</span>
      </div>

      <Input
        value={node.label}
        aria-label="节点标题"
        onChange={(event) => onPatch({ label: event.target.value })}
      />

      {child ? (
        <>
          <Select value={child.profile} onValueChange={(value) => onPatch({ profile: value })}>
            <SelectTrigger aria-label="能力画像">
              <SelectValue placeholder="选择能力画像" />
            </SelectTrigger>
            <SelectContent>
              {profiles.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.label}
                </SelectItem>
              ))}
              {profiles.some((entry) => entry.id === child.profile) ? null : (
                <SelectItem value={child.profile}>{child.profile}（自定义）</SelectItem>
              )}
            </SelectContent>
          </Select>

          <Select
            value={workspaceMode}
            onValueChange={(value) => onPatch({ workspaceMode: value as NodePatch["workspaceMode"] })}
          >
            <SelectTrigger aria-label="工作区模式">
              <SelectValue placeholder="工作区模式" />
            </SelectTrigger>
            <SelectContent>
              {WORKSPACE_MODE_OPTIONS.map((entry) => (
                <SelectItem key={entry.value} value={entry.value}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <div className="flex min-w-0 items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              异构 {mode === "require" ? "必需（耗尽即失败）" : "偏好（可能非异构退化）"}
            </span>
            <Switch checked={mode === "require"} onCheckedChange={(checked) =>
                onPatch({ heterogeneityMode: checked ? "require" : "prefer" })
            }
              aria-label="异构要求"
            />
          </div>

          <div className="space-y-1">
            <p className="text-[11px] text-muted-foreground">挂载技能</p>
            {availableSkills !== undefined ? (
              <SkillPicker
                skills={availableSkills}
                selected={skills}
                onChange={(next) => onPatch({ skills: [...next] })}
              />
            ) : (
              <>
                <div className="flex min-w-0 flex-wrap gap-1">
                  {skills.map((skill) => (
                    <span key={skill} className="inline-flex min-w-0 items-center gap-0.5">
                      <Pill variant="outline" size="sm">{skill}</Pill>
                      <Button type="button" size="sm" variant="ghost" aria-label={`移除技能 ${skill}`} onClick={() => onPatch({ skills: skills.filter((entry) => entry !== skill) })}>
                        移除
                      </Button>
                    </span>
                  ))}
                </div>
                <Input value={skillDraft} aria-label="新增技能" placeholder="技能名，回车添加"
                  onChange={(event) => onSkillDraft(event.target.value)}
                  onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        const name = skillDraft.trim();
        if (!name || skills.includes(name)) return;
        onPatch({ skills: [...skills, name] });
        onSkillDraft("");
        }} />
              </>
            )}
          </div>
        </>
      ) : null}

      {node.kind === "router" ? (
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[11px] text-muted-foreground">maxVisits</span>
          <Input
            value={String(node.maxVisits)}
            inputMode="numeric"
            aria-label="maxVisits"
            className="w-20"
            onChange={(event) => {
        const value = Number.parseInt(event.target.value, 10);
        if (Number.isFinite(value) && value >= 1) onPatch({ maxVisits: value });
        }}
          />
        </div>
      ) : null}

      {seats ? (
        <div className="space-y-1">
          <p className="text-[11px] text-muted-foreground">扇出席位（{seats.length}）</p>
          {seats.map((entry, index) => {
        const seat = typeof entry["seat"] === "string" ? entry["seat"] : `seat-${index + 1}`;
            return (
              <div key={seatIds[index]} className="flex min-w-0 items-center gap-1.5">
                <Input value={seat} aria-label={`席位 ${index + 1}`} onChange={(event) =>
                    onSeats(
                      seats.map((candidate, position) =>
                        position === index
                          ? { ...candidate, seat: event.target.value }
                          : candidate,
                ),
        )
        }
                />
                <Button
        type="button"
                  size="sm"
                  variant="ghost"
                  disabled={seats.length <= 1}
                  onClick={() => onSeats(seats.filter((_, position) => position !== index))}
                >
                  移除
                </Button>
              </div>
          );
        })}
          <Button
        type="button"
            size="sm"
            variant="outline"
            onClick={() => onSeats([...seats, { seat: `seat-${seats.length + 1}` }])}
          >
            添加席位
          </Button>
        </div>
      ) : null}
    </div>
  );
}
