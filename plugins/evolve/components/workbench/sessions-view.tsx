import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import type { ProjectDetailData } from "../../hooks/use-evolve-data.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

interface SessionsViewProps {
  readonly detail: ProjectDetailData;
  readonly onRefresh: () => void;
}

export function SessionsView({ detail, onRefresh }: SessionsViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const { project, sessions } = detail;

  const [openDialog, setOpenDialog] = useState(false);
  const [objective, setObjective] = useState("");
  const [definitionOfDone, setDefinitionOfDone] = useState("");
  const [command, setCommand] = useState("ew-orchestrate");
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const handleCreate = async () => {
    if (!objective.trim() || !definitionOfDone.trim()) return;
    setCreating(true);
    setActionError(null);
    try {
      await rpc.call("createSession", {
        projectKey: project.projectKey,
        objective: objective.trim(),
        definitionOfDone: definitionOfDone.trim(),
        command,
      });
      setObjective("");
      setDefinitionOfDone("");
      setOpenDialog(false);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-4">
      {actionError ? (
        <Alert variant="destructive">
          <Icon name="AlertCircle" className="size-4" />
          <AlertDescription className="text-xs">{actionError}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">
            上游 Topic Workflow Sessions ({sessions.length})
          </h3>
          <p className="text-xs text-muted-foreground">
            由外置 <code className="font-mono">.evolve/</code> WorkflowStore 持久化，跨 Worktree 接力目标与验收条件
          </p>
        </div>
        <Button size="sm" onClick={() => setOpenDialog(true)}>
          <Icon name="Plus" className="mr-1 size-3.5" />
          创建主题 Session
        </Button>
      </div>

      {sessions.length === 0 ? (
        <Card>
          <CardContent className="py-8">
            <EmptyState
              icon="Workflow"
              message="当前项目暂无主题工作流 Session。可点击右上角创建，或由 Agent 调用 evolve_session 工具开启。"
            />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3">
          {sessions.map((sess) => (
            <Card key={sess.id}>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge
                      variant={sess.status === "open" ? "default" : "secondary"}
                      className={
                        sess.status === "open" ? "evolve-badge-success border-0" : ""
                      }
                    >
                      {sess.status}
                    </Badge>
                    <CardTitle className="text-base">{sess.objective}</CardTitle>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Pill variant="outline" size="sm">
                      {`rev ${sess.revision}`}
                    </Pill>
                    <Pill variant="secondary" size="sm">
                      {`${sess.runCount} runs`}
                    </Pill>
                    <code className="font-mono text-[11px] text-muted-foreground">
                      {sess.id}
                    </code>
                  </div>
                </div>
                <CardDescription className="text-xs">
                  完成定义: {sess.definitionOfDone}
                  {sess.continuationAction
                    ? ` · 下一步动作: ${sess.continuationAction}`
                    : ""}
                </CardDescription>
              </CardHeader>
              <CardContent className="pt-0">
                <div className="flex flex-wrap gap-1.5">
                  {sess.steps.map((st) => (
                    <div
                      key={st.id}
                      className="flex items-center gap-1.5 rounded border border-border px-2 py-1 text-xs"
                    >
                      <span className="font-mono text-[11px]">{st.command}</span>
                      <Badge variant="outline" className="px-1 py-0 text-[10px]">
                        {st.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={openDialog} onOpenChange={setOpenDialog}>
        <DialogContent data-bb-plugin="evolve">
          <DialogHeader>
            <DialogTitle>开启主题 Workflow Session</DialogTitle>
            <DialogDescription>
              通过外置 <code className="font-mono">evolveRoot</code> 私有 Git 钉扎 Skill 版本并写入上游 WorkflowStore。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label>起始工作流 Skill</Label>
              <Select value={command} onValueChange={setCommand}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="evolve">
                  <SelectItem value="ew-orchestrate">ew-orchestrate (通用编排)</SelectItem>
                  <SelectItem value="ew-odyssey-debug">ew-odyssey --mode debug</SelectItem>
                  <SelectItem value="ew-odyssey-arch">ew-odyssey --mode arch</SelectItem>
                  <SelectItem value="ew-impeccable">ew-impeccable (UI 精修)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>核心目标 (Objective)</Label>
              <Input
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                placeholder="例如：完成订单结算链路幂等重构"
              />
            </div>
            <div className="space-y-1.5">
              <Label>验收标准 (Definition of Done)</Label>
              <Textarea
                rows={3}
                value={definitionOfDone}
                onChange={(e) => setDefinitionOfDone(e.target.value)}
                placeholder="例如：单测全过、回放无重复扣款、零侵入外部规则更新"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenDialog(false)}>
              取消
            </Button>
            <Button
              disabled={creating || !objective.trim() || !definitionOfDone.trim()}
              onClick={handleCreate}
            >
              创建 Session
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
