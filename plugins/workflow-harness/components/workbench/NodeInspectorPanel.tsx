import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { Separator } from "@bb-ui/separator";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { kindTone, NODE_KIND_LABELS, nodeOperationLabel, nodeProfileOf, statusMeta } from "../graph/node-visuals.ts";
import { WORKFLOW_RETRY_ICON } from "../ui/workflow-glyphs.tsx";
import { nodeSkills, nodeWorkspaceMode, type WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type { ArtifactSummary, RunNodeSummary, WorkflowActionState } from "../../hooks/use-workflow-data.ts";

/**
 * The inspector half of the drawer: what one node actually did.
 *
 */
export interface NodeInspectorPanelProps {
  readonly runId: string | null;
  readonly nodeId: string | null;
  readonly graphNodes: readonly WorkflowNodeSpec[];
  readonly executions: readonly RunNodeSummary[];
  readonly artifacts: readonly ArtifactSummary[];
  readonly actions: WorkflowActionState;
  readonly onOpenGate: () => void;
  readonly onWaive: (artifactId: string) => void;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function readFinding(payload: unknown): { severity: string; title: string; where: string | null } | null {
  const record = asRecord(payload);
  if (!record || typeof record["severity"] !== "string") return null;
  const file = typeof record["file"] === "string" ? record["file"] : null;
  const line = typeof record["line"] === "number" ? `:${record["line"]}` : "";
  return { severity: record["severity"],
    title: typeof record["title"] === "string" ? record["title"] : "(没有标题)",
    where: file === null ? null : `${file}${line}` };
}

function shortDigest(value: unknown): string {
  return typeof value === "string" && value.length > 12 ? `${value.slice(0, 12)}…` : String(value ?? "—");
}

function newer(left: RunNodeSummary, right: RunNodeSummary): number {
  return left.visitIndex - right.visitIndex || left.attempt - right.attempt;
}

export function NodeInspectorPanel({
  runId, nodeId, graphNodes, executions, artifacts, actions, onOpenGate, onWaive }: NodeInspectorPanelProps) {
  const navigate = useBbNavigate();
  const [payloads, setPayloads] = useState<ReadonlyMap<string, unknown>>(new Map());
  const [retryNote, setRetryNote] = useState<string | null>(null);
  const inFlight = useRef<Set<string>>(new Set());
  const readArtifact = useRef(actions.readArtifact);
  readArtifact.current = actions.readArtifact;

  const node = graphNodes.find((candidate) => candidate.id === nodeId) ?? null;
  const history = useMemo(
    () => executions.filter((entry) => entry.nodeId === nodeId).slice().sort(newer), [executions, nodeId]);
  const ownExecIds = useMemo(
    () => new Set(executions.filter((entry) => entry.nodeId === nodeId).map((entry) => entry.execId)),
    [executions, nodeId]);
  const seats = useMemo(
    () => executions.filter((entry) => entry.nodeId === nodeId && entry.parentExecId !== null).slice().sort(newer),
    [executions, nodeId]);
  const named = useMemo( () => (nodeId === null ? [] : artifacts.filter((artifact) =>
      artifact.artifactKey.startsWith(`${nodeId}:`) ||
      (artifact.nodeExecId !== undefined && ownExecIds.has(artifact.nodeExecId)))),
    [artifacts, nodeId, ownExecIds]);
  const ledgers = named.filter((artifact) => artifact.kind === "gate_ledger");
  const findings = useMemo(
    () => artifacts.filter((artifact) => artifact.kind === "finding" && artifact.status === "open" &&
      artifact.nodeExecId !== undefined && ownExecIds.has(artifact.nodeExecId)),
    [artifacts, ownExecIds]);
  const wantedKey = [...ledgers.slice(0, 3), ...findings].map((item) => item.artifactId).join("|");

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
    return () => { cancelled = true;
    };
  }, [payloads, runId, wantedKey]);

  if (node === null) return <p className="text-[11px] text-subtle-foreground">选中画布上的节点查看它的执行轨迹。</p>;

  const latest = history[history.length - 1];
  const status = statusMeta(latest?.status);
  const ledgerRecord = ledgers.map((artifact) => asRecord(payloads.get(artifact.artifactId))).find((e) => e !== null) ?? null;
  const ledger = ledgerRecord ? asRecord(ledgerRecord["ledger"]) ?? ledgerRecord : null;
  const fingerprint = ledger ? asRecord(ledger["treeFingerprint"]) : null;
  const profile = nodeProfileOf(node);
  const workspace = nodeWorkspaceMode(node);

  const retry = async () => {
    if (runId === null) return;
    setRetryNote(null);
    const result = await actions.retryNode(runId, node.id, latest?.visitIndex);
    if (result && !result.accepted) setRetryNote("只有失败的节点访问可以重试。");
  };

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant="outline" className={kindTone(node.kind).chip}>{NODE_KIND_LABELS[node.kind]}</Badge>
        <span className={`text-[11px] font-medium ${status.tone.text}`}>{status.label}</span>
        <span className="text-[11px] text-subtle-foreground">{nodeOperationLabel(node)}</span>
      </div>
      {node.description ? <p className="break-words text-xs leading-5 text-muted-foreground">{node.description}</p> : null}
      <div className="flex min-w-0 flex-wrap gap-1">
        {profile ? <Pill variant="outline" size="sm" className="font-mono">{profile}</Pill> : null}
        {workspace ? <Pill variant="secondary" size="sm">{workspace === "repo_tree_readonly" ? "仓库树只读" : workspace}</Pill> : null}
        {nodeSkills(node).map((skill) =>
      <Pill key={skill} variant="outline" size="sm">{skill}</Pill>)}
      </div>

      {node.kind === "human_gate" && latest?.status === "awaiting_human" ? (
        <Button type="button" size="sm" variant="secondary" className="w-full" onClick={onOpenGate}>处理门禁</Button>
      ) : null}

      <Separator />
      <p className="text-[11px] font-semibold text-foreground">执行历史{history.length > 0 ? ` · ${history.length}` : ""}</p>
      {history.length === 0 ? (
        <p className="text-[11px] text-subtle-foreground">这一步还没有被派发。</p>
      ) : (
        <ul className="space-y-1.5">
          {history.map((entry) => {
            const tone = statusMeta(entry.status);
            return (
              <li key={entry.execId} className="min-w-0 space-y-0.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
                  <span className={`size-1.5 rounded-full ${tone.tone.dot}`} aria-hidden />
                  <span className="font-mono text-foreground">v{entry.visitIndex} · a{entry.attempt}</span>
                  <span className={tone.tone.text}>{tone.label}</span>
                  {entry.vendorFamily ? <Badge variant="outline">{entry.vendorFamily}</Badge> : null}
                  <span className="min-w-0 truncate font-mono text-subtle-foreground">
                    {entry.providerId ?? "—"}{entry.model ? `:${entry.model}` : ""}
                  </span> {entry.threadId ? (
                    <Button type="button" size="sm" variant="link" className="px-0"
                      onClick={() => navigate.toThread(entry.threadId ?? "")}>子线程 ↗</Button>
                  ) : null}
                </div>
                {entry.outputSummary ? (
                  <p className="line-clamp-2 pl-3 text-[11px] text-subtle-foreground">{entry.outputSummary}</p>
                ) : null}
                {entry.error ? <p className="break-all pl-3 text-[11px] text-destructive">{entry.error}</p> : null}
              </li>
            );
          })}
        </ul>
      )} {latest?.status === "failed" ? (
        <Button type="button" size="sm" variant="outline" disabled={actions.pending !== null} onClick={() => void retry()}>
          <Icon name={WORKFLOW_RETRY_ICON} />重试节点
        </Button>
      ) : null}
      {retryNote ? <p className="text-[11px] text-destructive">{retryNote}</p> : null}

      {seats.length > 0 ? (
        <>
          <Separator />
          <p className="text-[11px] font-semibold text-foreground">扇出席位 · {seats.length}</p>
          <ul className="space-y-1"> {seats.slice(-12).map((seat) => {
              const tone = statusMeta(seat.status);
              return (
                <li key={seat.execId} className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
                  <span className={`size-1.5 rounded-full ${tone.tone.dot}`} aria-hidden />
                  <span className="min-w-0 truncate font-mono text-foreground">{seat.itemKey ?? seat.execId.slice(-8)}</span>
                  <span className={tone.tone.text}>{tone.label}</span>
                  {seat.threadId ? (
                    <Button type="button" size="sm" variant="link" className="px-0"
                      onClick={() => navigate.toThread(seat.threadId ?? "")}>子线程 ↗</Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}

      {ledger ? (
        <>
          <Separator />
          <p className="text-[11px] font-semibold text-foreground">检查账本</p>
          <p className="text-[11px] text-muted-foreground">
            exit {String(ledger["exitCode"] ?? "—")} · {String(ledger["durationMs"] ?? "—")}ms · {ledger["timedOut"] === true ? "超时" : "未超时"}
            {fingerprint ? ` · 工作树 ${shortDigest(fingerprint["statusDigest"])} / git ${shortDigest(fingerprint["gitMetaDigest"])}` : ""}
          </p> </>
      ) : null}

      {findings.length > 0 ? (
        <>
          <Separator />
          <p className="text-[11px] font-semibold text-foreground">未关闭的评审问题 · {findings.length}</p>
          <ul className="space-y-1"> {findings.map((artifact) => {
              const finding = readFinding(payloads.get(artifact.artifactId));
              return (
                <li key={artifact.artifactId} className="min-w-0 rounded border border-border px-2 py-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Badge variant={finding?.severity === "P0" ? "destructive" : "outline"}>
                      {finding?.severity ?? artifact.artifactKey}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-[11px] text-foreground">
                      {finding?.title ?? artifact.artifactKey}
                    </span>
                    {finding?.severity === "P0" ? (
                      <Button type="button" size="sm" variant="outline" onClick={() => onWaive(artifact.artifactId)}>豁免</Button>
                    ) : null}
                  </div>
                  {finding?.where ? (
                    <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{finding.where}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}

      {named.length > 0 ? (
        <>
          <Separator />
          <p className="text-[11px] font-semibold text-foreground">产物 · {named.length}</p>
          <ul className="space-y-0.5"> {named.slice(0, 10).map((artifact) => (
              <li key={artifact.artifactId} className="min-w-0 truncate text-[11px]">
                <span className="font-mono text-foreground">{artifact.kind}</span>
                <span className="ml-1.5 text-muted-foreground">{artifact.artifactKey}</span>
                </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
