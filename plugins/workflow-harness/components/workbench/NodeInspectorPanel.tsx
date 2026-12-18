import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { Separator } from "@bb-ui/separator";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import {
  kindTone, NODE_KIND_LABELS, nodeOperationLabel, nodeProfileOf, nodeSkillsOf, statusMeta,
} from "../graph/node-visuals.ts";
import { WORKFLOW_RETRY_ICON } from "../ui/workflow-glyphs.tsx";
import { nodeWorkspaceMode, type WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type { ArtifactSummary, RunNodeSummary, WorkflowActionState } from "../../hooks/use-workflow-data.ts";

/**
 * Everything known about one node, from what `run.status` actually returns:
 * provider, model, vendor, quota pool, fence, error, and output summary per
 * execution; fan-out seat rows linked through `parentExecId`; artifacts linked
 * by `nodeExecId` or the `<node>:` key prefix (so `wave_plan` shows up); and
 * findings scoped to this node's own executions, never every finding in the run.
 */
export interface NodeInspectorPanelProps {
  readonly runId: string | null;
  readonly nodeId: string | null;
  readonly graphNodes: readonly WorkflowNodeSpec[];
  readonly executions: readonly RunNodeSummary[];
  readonly artifacts: readonly ArtifactSummary[];
  readonly actions: WorkflowActionState;
  readonly onOpenGate: (nodeId: string, visitIndex: number | undefined) => void;
  readonly onWaive: (artifactId: string) => void;
}

interface FindingView {
  readonly severity: string;
  readonly title: string;
  readonly file?: string;
  readonly line?: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function readFinding(payload: unknown): FindingView | null {
  const record = asRecord(payload);
  if (!record || typeof record["severity"] !== "string") return null;
  return {
    severity: record["severity"],
    title: typeof record["title"] === "string" ? record["title"] : "(没有标题)",
    ...(typeof record["file"] === "string" ? { file: record["file"] } : {}),
    ...(typeof record["line"] === "number" ? { line: record["line"] } : {}),
  };
}

function shortDigest(value: unknown): string {
  return typeof value === "string" && value.length > 12 ? `${value.slice(0, 12)}…` : String(value ?? "—");
}

function newer(left: RunNodeSummary, right: RunNodeSummary): number {
  return left.visitIndex - right.visitIndex || left.attempt - right.attempt;
}

export function NodeInspectorPanel({
  runId, nodeId, graphNodes, executions, artifacts, actions, onOpenGate, onWaive,
}: NodeInspectorPanelProps) {
  const navigate = useBbNavigate();
  const [payloads, setPayloads] = useState<ReadonlyMap<string, unknown>>(new Map());
  const [retryNote, setRetryNote] = useState<string | null>(null);
  const inFlight = useRef<Set<string>>(new Set());
  const readArtifact = useRef(actions.readArtifact);
  readArtifact.current = actions.readArtifact;

  const node = graphNodes.find((candidate) => candidate.id === nodeId) ?? null;
  const history = useMemo(
    () => executions.filter((entry) => entry.nodeId === nodeId).slice().sort(newer),
    [executions, nodeId],
  );
  const ownExecIds = useMemo(
    () => new Set(executions.filter((entry) => entry.nodeId === nodeId).map((entry) => entry.execId)),
    [executions, nodeId],
  );
  const seatRows = useMemo(
    () => executions.filter((entry) => entry.nodeId === nodeId && entry.parentExecId !== null).slice().sort(newer),
    [executions, nodeId],
  );
  const named = useMemo(
    () => (nodeId === null ? [] : artifacts.filter((artifact) =>
      artifact.artifactKey.startsWith(`${nodeId}:`) ||
      (artifact.nodeExecId !== undefined && ownExecIds.has(artifact.nodeExecId)))),
    [artifacts, nodeId, ownExecIds],
  );
  const ledgers = named.filter((artifact) => artifact.kind === "gate_ledger");
  const findings = useMemo(
    () => artifacts.filter((artifact) =>
      artifact.kind === "finding" && artifact.status === "open" &&
      artifact.nodeExecId !== undefined && ownExecIds.has(artifact.nodeExecId)),
    [artifacts, ownExecIds],
  );
  const wanted = useMemo(() => [...ledgers.slice(0, 3), ...findings].map((item) => item.artifactId), [findings, ledgers]);
  const wantedKey = wanted.join("|");

  useEffect(() => {
    if (runId === null || wantedKey === "") return;
    const missing = wantedKey.split("|").filter((artifactId) =>
      artifactId !== "" && !payloads.has(artifactId) && !inFlight.current.has(artifactId));
    if (missing.length === 0) return;
    for (const artifactId of missing) inFlight.current.add(artifactId);
    let cancelled = false;
    void (async () => {
      const loaded = new Map<string, unknown>();
      try {
        for (const artifactId of missing.slice(0, 12)) {
          const artifact = await readArtifact.current(runId, artifactId);
          if (cancelled) return;
          if (artifact) loaded.set(artifactId, artifact.payload);
        }
        if (!cancelled && loaded.size > 0) setPayloads((previous) => new Map([...previous, ...loaded]));
      } finally {
        for (const artifactId of missing) inFlight.current.delete(artifactId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [payloads, runId, wantedKey]);

  if (node === null) {
    return (
      <div className="min-w-0 rounded-lg border border-border p-3">
        <EmptyState message="选中画布上的节点，查看它的执行历史、产物与 finding。" />
      </div>
    );
  }

  const tone = kindTone(node.kind);
  const latest = history[history.length - 1];
  const status = statusMeta(latest?.status);
  const profile = nodeProfileOf(node);
  const workspace = nodeWorkspaceMode(node);
  const ledgerRecord = ledgers.map((artifact) => asRecord(payloads.get(artifact.artifactId)))
    .find((entry) => entry !== null) ?? null;
  const ledger = ledgerRecord ? asRecord(ledgerRecord["ledger"]) ?? ledgerRecord : null;
  const fingerprint = ledger ? asRecord(ledger["treeFingerprint"]) : null;
  const canRetry = latest?.status === "failed";

  const retry = async () => {
    if (runId === null) return;
    setRetryNote(null);
    const result = await actions.retryNode(runId, node.id, latest?.visitIndex);
    if (result && !result.accepted) setRetryNote("服务端拒绝了这次重试：只有失败的节点访问可以重试。");
  };

  return (
    <div className="min-w-0 space-y-3 rounded-lg border border-border p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant="outline" className={tone.chip}>{NODE_KIND_LABELS[node.kind]}</Badge>
        <span className={`text-[11px] font-medium ${status.tone.text}`}>{status.label}</span>
        <span className="min-w-0 truncate font-mono text-[11px] text-subtle-foreground">{node.id}</span>
      </div>
      <div className="min-w-0">
        <p className="min-w-0 text-sm font-semibold text-foreground">{node.label}</p>
        <p className="mt-0.5 text-[11px] text-subtle-foreground">{nodeOperationLabel(node)}</p>
      </div>
      <div className="flex min-w-0 flex-wrap gap-1">
        {profile ? <Pill variant="outline" size="sm" className="font-mono">{profile}</Pill> : null}
        {workspace ? (
          <Pill variant="secondary" size="sm">
            {workspace === "repo_tree_readonly" ? "仓库树只读 · 非 OS 沙箱" : workspace}
          </Pill>
        ) : null}
        {nodeSkillsOf(node).map((skill) => <Pill key={skill} variant="outline" size="sm">{skill}</Pill>)}
      </div>

      <Separator />
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-foreground">执行历史（{history.length}）</p>
        {history.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">本节点尚未派发。</p>
        ) : (
          <ul className="space-y-1.5">
            {history.map((entry) => {
              const entryStatus = statusMeta(entry.status);
              return (
                <li key={entry.execId} className="min-w-0 space-y-0.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
                    <span className={`size-1.5 rounded-full ${entryStatus.tone.dot}`} aria-hidden />
                    <span className="font-mono text-foreground">v{entry.visitIndex} · a{entry.attempt}</span>
                    <span className={entryStatus.tone.text}>{entryStatus.label}</span>
                    {entry.vendorFamily ? <Badge variant="outline">{entry.vendorFamily}</Badge> : null}
                    {entry.threadId ? (
                      <Button type="button" size="sm" variant="link"
                        onClick={() => navigate.toThread(entry.threadId ?? "")}>
                        打开子线程
                      </Button>
                    ) : null}
                    <span className="ml-auto text-subtle-foreground">
                      {entry.finishedAt ? new Date(entry.finishedAt).toLocaleString() : "进行中"}
                    </span>
                  </div>
                  <p className="break-all pl-3 font-mono text-[11px] text-muted-foreground">
                    {entry.providerId ?? "—"}{entry.model ? `:${entry.model}` : ""} · fence {entry.fence}
                    {entry.quotaPoolKey ? ` · pool ${entry.quotaPoolKey}` : ""}
                  </p>
                  {entry.outputSummary ? (
                    <p className="line-clamp-2 pl-3 text-[11px] text-subtle-foreground">{entry.outputSummary}</p>
                  ) : null}
                  {entry.error ? <p className="break-all pl-3 text-[11px] text-destructive">{entry.error}</p> : null}
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="outline"
            disabled={actions.pending !== null || runId === null || !canRetry}
            onClick={() => void retry()}>
            <Icon name={WORKFLOW_RETRY_ICON} />
            重试节点
          </Button>
          {node.kind === "human_gate" && latest?.status === "awaiting_human" ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => onOpenGate(node.id, latest.visitIndex)}>
              处理门禁
            </Button>
          ) : null}
        </div>
        {canRetry ? null : <p className="text-[11px] text-subtle-foreground">只有最近一次访问失败时才能重试。</p>}
        {retryNote ? <p className="text-[11px] text-destructive">{retryNote}</p> : null}
      </div>

      {seatRows.length > 0 ? (
        <>
          <Separator />
          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-foreground">扇出席位（{seatRows.length}）</p>
            <ul className="space-y-1">
              {seatRows.slice(-24).map((seat) => {
                const seatStatus = statusMeta(seat.status);
                return (
                  <li key={seat.execId} className="min-w-0 space-y-0.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
                      <span className={`size-1.5 rounded-full ${seatStatus.tone.dot}`} aria-hidden />
                      <span className="min-w-0 truncate font-mono text-foreground">
                        {seat.itemKey ?? seat.execId.slice(-8)}
                      </span>
                      <span className={seatStatus.tone.text}>{seatStatus.label}</span>
                      <Badge variant="outline">{seat.vendorFamily ?? "vendor 未记录"}</Badge>
                      {seat.threadId ? (
                        <Button type="button" size="sm" variant="link"
                          onClick={() => navigate.toThread(seat.threadId ?? "")}>
                          打开子线程
                        </Button>
                      ) : null}
                    </div>
                    <p className="break-all pl-3 font-mono text-[11px] text-subtle-foreground">
                      ← 父执行 {shortDigest(seat.parentExecId)} · {seat.providerId ?? "—"}
                      {seat.model ? `:${seat.model}` : ""}
                    </p>
                    {seat.error ? <p className="break-all pl-3 text-[11px] text-destructive">{seat.error}</p> : null}
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      ) : null}

      <Separator />
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-foreground">产物（本节点）</p>
        {named.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">该节点还没有产出产物。</p>
        ) : (
          <ul className="space-y-1">
            {named.slice(0, 8).map((artifact) => (
              <li key={artifact.artifactId} className="min-w-0 text-[11px]">
                <span className="font-mono text-foreground">{artifact.kind}</span>
                <span className="ml-1.5 text-muted-foreground">{artifact.artifactKey}</span>
                <span className="ml-1.5 text-subtle-foreground">{artifact.status}</span>
              </li>
            ))}
          </ul>
        )}
        {ledger ? (
          <div className="space-y-1 rounded-md border border-border px-2 py-1.5 text-[11px]">
            <p className="font-medium text-foreground">检查账本</p>
            <p className="text-muted-foreground">
              exit {String(ledger["exitCode"] ?? "—")} · {String(ledger["durationMs"] ?? "—")}ms ·{" "}
              {ledger["timedOut"] === true ? "超时" : "未超时"}
            </p>
            {fingerprint ? (
              <p className="break-all text-muted-foreground">
                树指纹 status {shortDigest(fingerprint["statusDigest"])} · .git {shortDigest(fingerprint["gitMetaDigest"])}
              </p>
            ) : (
              <p className="text-muted-foreground">该账本没有携带树指纹。</p>
            )}
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground">没有检查账本：该节点不是宿主门禁。</p>
        )}
      </div>

      <Separator />
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-foreground">未关闭 finding（{findings.length}）</p>
        {findings.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">本节点没有留下未关闭的 finding。</p>
        ) : (
          <ul className="space-y-1.5">
            {findings.map((artifact) => {
              const finding = readFinding(payloads.get(artifact.artifactId));
              return (
                <li key={artifact.artifactId} className="min-w-0 rounded border border-border px-2 py-1.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Badge variant={finding?.severity === "P0" ? "destructive" : "outline"}>
                      {finding?.severity ?? artifact.artifactKey}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-[11px] text-foreground">
                      {finding?.title ?? artifact.artifactKey}
                    </span>
                    {finding?.severity === "P0" ? (
                      <Button type="button" size="sm" variant="outline" onClick={() => onWaive(artifact.artifactId)}>
                        豁免
                      </Button>
                    ) : null}
                  </div>
                  {finding?.file ? (
                    <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                      {finding.file}{finding.line ? `:${finding.line}` : ""}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
