import { useEffect, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@bb-ui/collapsible";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import type { DecisionRecord } from "../../belay-core/domain/index.ts";
import { shortSha } from "../../hooks/cockpit-logic.ts";
import type { BelayActionState } from "../../hooks/use-belay-data.ts";

type BadgeVariant = "default" | "secondary" | "outline" | "destructive";

const OUTCOME_META: Readonly<
  Record<DecisionRecord["outcome"], { readonly label: string; readonly variant: BadgeVariant }>
> = {
  accepted: { label: "已接受", variant: "secondary" },
  rejected: { label: "已拒绝", variant: "outline" },
  reverted: { label: "已回滚 · 死路", variant: "destructive" },
  blocked: { label: "已阻断 · 死路", variant: "destructive" },
  open: { label: "待定", variant: "default" },
};

function evidenceText(decision: DecisionRecord): string {
  const ref = decision.evidenceRef;
  if (ref === null) return "无证据";
  return `${ref.kind}:${ref.ref}${ref.sha !== undefined ? `@${ref.sha}` : ""}`;
}

function DecisionCard({
  decision,
  muted = false,
}: {
  readonly decision: DecisionRecord;
  readonly muted?: boolean;
}) {
  const meta = OUTCOME_META[decision.outcome];
  const isOneWay = decision.reversibility === "one_way";
  return (
    <Card className={`min-w-0 space-y-1.5 p-2.5 ${muted ? "bg-muted/30" : ""}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant={meta.variant}>{meta.label}</Badge>
        <Pill variant={isOneWay ? "destructive" : "outline"} size="sm">
          {isOneWay ? "单向 · one_way" : "双向 · two_way"}
        </Pill>
        <Pill variant="outline" size="sm">
          {decision.kind}
        </Pill>
        <span className="min-w-0 break-words text-xs font-medium text-foreground">
          {decision.title}
        </span>
      </div>
      <p className="break-words text-[11px] text-muted-foreground">{decision.rationale}</p>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-muted-foreground">
        <span>{decision.decisionId}</span>
        <span>seq {decision.seq}</span>
        <span>actor {decision.actorKind}</span>
        <span>head {shortSha(decision.headSha)}</span>
        <span className="break-all">{evidenceText(decision)}</span>
      </div>
    </Card>
  );
}

function SupersededChain({ chain }: { readonly chain: readonly DecisionRecord[] }) {
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="gap-1 [&[data-state=open]>svg]:rotate-180"
        >
          <span>已取代链 ({chain.length})</span>
          <Icon name="ChevronDown" className="size-3.5 transition-transform" aria-hidden="true" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="ml-2 space-y-1 border-l border-border pl-2 pt-1">
        {chain.map((item) => (
          <DecisionCard key={item.decisionId} decision={item} muted />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function DecisionsTabPanel({
  decisions,
}: {
  readonly decisions: readonly DecisionRecord[];
}) {
  if (decisions.length === 0) {
    return <EmptyState message="暂无决策记录。" />;
  }
  const sorted = [...decisions].sort(
    (left, right) =>
      right.seq - left.seq ||
      (left.decisionId < right.decisionId ? -1 : left.decisionId > right.decisionId ? 1 : 0),
  );
  const byId = new Map(sorted.map((decision) => [decision.decisionId, decision]));
  const supersededIds = new Set<string>();
  for (const decision of sorted) {
    if (decision.supersedesId !== null) supersededIds.add(decision.supersedesId);
  }
  const active = sorted.filter((decision) => !supersededIds.has(decision.decisionId));
  const chainedIds = new Set<string>();
  const chains = active.map((decision) => {
    const chain: DecisionRecord[] = [];
    const seen = new Set<string>();
    let cursor: string | null = decision.supersedesId;
    while (cursor !== null && !seen.has(cursor)) {
      seen.add(cursor);
      const target = byId.get(cursor);
      if (!target) break;
      chain.push(target);
      chainedIds.add(target.decisionId);
      cursor = target.supersedesId;
    }
    return { decision, chain };
  });
  const orphans = sorted.filter(
    (decision) => supersededIds.has(decision.decisionId) && !chainedIds.has(decision.decisionId),
  );
  const activeOneWay = active.filter((decision) => decision.reversibility === "one_way").length;
  const activeDeadEnds = active.filter(
    (decision) => decision.outcome === "reverted" || decision.outcome === "blocked",
  ).length;
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <Pill variant="outline" size="sm">
          活跃 {active.length}
        </Pill>
        <Pill variant="outline" size="sm">
          已取代 {sorted.length - active.length}
        </Pill>
        <Pill variant={activeOneWay > 0 ? "destructive" : "outline"} size="sm">
          单向 {activeOneWay}
        </Pill>
        <Pill variant={activeDeadEnds > 0 ? "destructive" : "outline"} size="sm">
          死路 {activeDeadEnds}
        </Pill>
      </div>
      {chains.map(({ decision, chain }) => (
        <div key={decision.decisionId} className="min-w-0 space-y-1">
          <DecisionCard decision={decision} />
          {chain.length > 0 ? <SupersededChain chain={chain} /> : null}
        </div>
      ))}
      {orphans.length > 0 ? <SupersededChain chain={orphans} /> : null}
    </div>
  );
}

export function CopyResumeCapsuleButton({
  sessionId,
  actions,
}: {
  readonly sessionId: string;
  readonly actions: BelayActionState;
}) {
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (status === null || status === "生成中…") return;
    const timer = setTimeout(() => setStatus(null), 2400);
    return () => clearTimeout(timer);
  }, [status]);
  const handleCopy = () => {
    if (busy) return;
    setBusy(true);
    setStatus("生成中…");
    void actions.read("session.resume", { sessionId, format: "concise" }).then(async (res) => {
      try {
        if (!res) {
          setStatus("生成失败");
          return;
        }
        if (!navigator.clipboard?.writeText) {
          setStatus("剪贴板不可用");
          return;
        }
        await navigator.clipboard.writeText(res.text);
        setStatus("已复制");
      } catch {
        setStatus("复制失败");
      } finally {
        setBusy(false);
      }
    });
  };
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={busy || actions.pending !== null}
      onClick={handleCopy}
    >
      {status ?? "复制续跑胶囊"}
    </Button>
  );
}
