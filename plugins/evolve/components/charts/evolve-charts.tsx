import { useMemo, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import type {
  CodeGraphOverviewDto,
  CodeNeighborDto,
  CodeSymbolHitDto,
  EpisodicByTierDto,
  KnowledgeConflictDto,
  KnowledgeLineageEdgeDto,
  MemoryTier,
} from "../../lib/schemas/evolve.ts";

/* ============================================================================
 * 1. Memory 4-Tier Distribution Stacked SVG Bar (Hot / Warm / Fuzzy / Deep)
 * ========================================================================== */

const TIER_PALETTE: ReadonlyArray<{
  readonly key: MemoryTier;
  readonly label: string;
  readonly color: string;
  readonly dotClass: string;
}> = [
  {
    key: "hot",
    label: "Hot",
    color: "light-dark(#d97706, #fbbf24)",
    dotClass: "evolve-badge-warning",
  },
  {
    key: "warm",
    label: "Warm",
    color: "light-dark(#0284c7, #38bdf8)",
    dotClass: "evolve-badge-info",
  },
  {
    key: "fuzzy",
    label: "Fuzzy",
    color: "light-dark(#15803d, #34d399)",
    dotClass: "evolve-badge-success",
  },
  {
    key: "deep",
    label: "Deep",
    color: "light-dark(#64748b, #94a3b8)",
    dotClass: "",
  },
];

export function MemoryTierDistributionBar({
  tiers,
  onSelectTier,
  compact = false,
}: {
  readonly tiers: EpisodicByTierDto;
  readonly onSelectTier?: (tier: MemoryTier) => void;
  readonly compact?: boolean;
}) {
  const total = Math.max(0, tiers.total);
  const segments = useMemo(() => {
    if (total === 0) return [];
    let cursor = 0;
    return TIER_PALETTE.map((meta) => {
      const count = tiers[meta.key] ?? 0;
      const pct = total > 0 ? (count / total) * 100 : 0;
      const x = cursor;
      cursor += pct;
      return {
        ...meta,
        count,
        pct,
        x,
      };
    });
  }, [tiers, total]);

  if (total === 0) {
    return (
      <div className="rounded-md border border-dashed border-border px-3 py-2 text-[11px] text-muted-foreground">
        暂无工作记忆条目，待审批准或录入后展示 Hot / Warm / Fuzzy / Deep 4 层配比。
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <svg
        viewBox="0 0 400 16"
        className={compact ? "h-2.5 w-full overflow-hidden rounded-full" : "h-3.5 w-full overflow-hidden rounded-full"}
        role="img"
        aria-label={`记忆 4 层配比：Hot ${tiers.hot}, Warm ${tiers.warm}, Fuzzy ${tiers.fuzzy}, Deep ${tiers.deep}`}
      >
        <rect
          x="0"
          y="0"
          width="400"
          height="16"
          rx="8"
          fill="currentColor"
          className="text-muted/40"
        />
        {segments.map((seg) =>
          seg.count > 0 ? (
            <rect
              key={seg.key}
              x={(seg.x / 100) * 400}
              y="0"
              width={Math.max(4, (seg.pct / 100) * 400)}
              height="16"
              fill={seg.color}
            >
              <title>{`${seg.label}: ${seg.count} 条 (${Math.round(seg.pct)}%)`}</title>
            </rect>
          ) : null,
        )}
      </svg>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {segments.map((seg) => (
            <Button
              key={seg.key}
              size="sm"
              variant="outline"
              disabled={!onSelectTier}
              onClick={() => onSelectTier?.(seg.key)}
              className="h-6 gap-1 px-1.5 text-[11px] font-normal"
            >
              <span
                className="inline-block size-2 rounded-full"
                style={{ backgroundColor: seg.color }}
              />
              <span className="font-medium text-foreground">{seg.label}</span>
              <span className="evolve-tabular text-muted-foreground">
                {seg.count} ({Math.round(seg.pct)}%)
              </span>
            </Button>
          ))}
        </div>
        <span className="evolve-tabular text-[11px] text-muted-foreground">
          共 {total} 条
        </span>
      </div>
    </div>
  );
}

/* ============================================================================
 * 2. Health Freshness & Search Hit-Rate Horizontal SVG Meters
 * ========================================================================== */

export function HealthFreshnessBars({
  wikiTotal,
  wikiStale,
  memoryActive,
  memoryCold,
  hitRate,
  searchCount,
}: {
  readonly wikiTotal: number;
  readonly wikiStale: number;
  readonly memoryActive: number;
  readonly memoryCold: number;
  readonly hitRate: number;
  readonly searchCount: number;
}) {
  const wikiFresh = Math.max(0, wikiTotal - wikiStale);
  const wikiPct = wikiTotal > 0 ? Math.round((wikiFresh / wikiTotal) * 100) : 100;
  const memoryTotal = memoryActive + memoryCold;
  const memPct = memoryTotal > 0 ? Math.round((memoryActive / memoryTotal) * 100) : 100;
  const hitPct = Math.max(0, Math.min(100, Math.round(hitRate * 100)));

  const rows = [
    {
      label: "Wiki 新鲜度",
      pct: wikiPct,
      detail: wikiTotal > 0 ? `${wikiFresh}/${wikiTotal} 近期活跃` : "暂无条目",
      color:
        wikiPct >= 75
          ? "light-dark(#15803d, #34d399)"
          : wikiPct >= 45
            ? "light-dark(#d97706, #fbbf24)"
            : "light-dark(#b91c1c, #f87171)",
    },
    {
      label: "Memory 活跃比",
      pct: memPct,
      detail: memoryTotal > 0 ? `${memoryActive} 活跃 / ${memoryCold} 降温` : "暂无条目",
      color:
        memPct >= 60
          ? "light-dark(#0284c7, #38bdf8)"
          : "light-dark(#d97706, #fbbf24)",
    },
    {
      label: "检索命中率",
      pct: searchCount > 0 ? hitPct : 0,
      detail: searchCount > 0 ? `${hitPct}% (${searchCount} 次)` : "尚无检索样本",
      color:
        searchCount === 0
          ? "light-dark(#64748b, #94a3b8)"
          : hitPct >= 65
            ? "light-dark(#15803d, #34d399)"
            : hitPct >= 35
              ? "light-dark(#d97706, #fbbf24)"
              : "light-dark(#b91c1c, #f87171)",
    },
  ];

  return (
    <div className="grid gap-2.5 sm:grid-cols-3">
      {rows.map((row) => (
        <div
          key={row.label}
          className="space-y-1.5 rounded-md border border-border/80 bg-card/50 p-2.5 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">{row.label}</span>
            <span className="evolve-tabular font-mono text-[11px] font-semibold">
              {searchCount === 0 && row.label === "检索命中率" ? "-" : `${row.pct}%`}
            </span>
          </div>
          <svg
            viewBox="0 0 200 10"
            className="h-2 w-full overflow-hidden rounded-full"
            role="img"
            aria-label={`${row.label} ${row.pct}%`}
          >
            <rect
              x="0"
              y="0"
              width="200"
              height="10"
              rx="5"
              fill="currentColor"
              className="text-muted/50"
            />
            <rect
              x="0"
              y="0"
              width={Math.max(row.pct > 0 ? 6 : 0, (row.pct / 100) * 200)}
              height="10"
              rx="5"
              fill={row.color}
            />
          </svg>
          <div className="truncate text-[10px] text-muted-foreground">
            {row.detail}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ============================================================================
 * 3. Interactive Knowledge Lineage & Conflict Directed Graph SVG
 * ========================================================================== */

function shortenNodeLabel(raw: string, maxLen = 22): string {
  const clean = raw.replace(/^(mem:|wiki:|cand:|skill:)/u, "");
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 5)}…${clean.slice(-4)}`;
}

function inferNodeType(id: string): "wiki" | "memory" | "candidate" {
  if (id.startsWith("mem:") || /^[0-9a-f-]{16,}$/iu.test(id)) return "memory";
  if (id.startsWith("cand:") || id.startsWith("candidate:")) return "candidate";
  return "wiki";
}

export function KnowledgeLineageGraph({
  edges,
  conflicts,
  onSelectNode,
}: {
  readonly edges: ReadonlyArray<KnowledgeLineageEdgeDto>;
  readonly conflicts: ReadonlyArray<KnowledgeConflictDto>;
  readonly onSelectNode?: (target: {
    readonly kind: "wiki" | "memory" | "candidate";
    readonly id: string;
  }) => void;
}) {
  const [filterMode, setFilterMode] = useState<"all" | "lineage" | "conflict">("all");
  const [includeResolved, setIncludeResolved] = useState(false);
  const [hoverEdgeKey, setHoverEdgeKey] = useState<string | null>(null);

  const visibleConflicts = useMemo(
    () =>
      includeResolved
        ? conflicts
        : conflicts.filter((c) => c.status === "open" || c.status === "contested"),
    [conflicts, includeResolved],
  );

  const graph = useMemo(() => {
    const combinedEdges: Array<{
      readonly key: string;
      readonly fromId: string;
      readonly toId: string;
      readonly label: string;
      readonly kind: "lineage" | "conflict";
      readonly resolved: boolean;
      readonly rationale?: string | null;
    }> = [];

    if (filterMode !== "conflict") {
      for (const edge of edges.slice(0, 24)) {
        combinedEdges.push({
          key: `lin:${edge.id}`,
          fromId: edge.fromId,
          toId: edge.toId,
          label: edge.relation,
          kind: "lineage",
          resolved: false,
          rationale: edge.rationale,
        });
      }
    }

    if (filterMode !== "lineage") {
      for (const c of visibleConflicts.slice(0, 24)) {
        combinedEdges.push({
          key: `conf:${c.conflictId}`,
          fromId: c.leftId,
          toId: c.rightId,
          label: c.relation,
          kind: "conflict",
          resolved: c.status !== "open" && c.status !== "contested",
          rationale: c.resolutionRationale ?? c.reason,
        });
      }
    }

    const leftIds: string[] = [];
    const rightIds: string[] = [];
    const leftSet = new Set<string>();
    const rightSet = new Set<string>();

    for (const e of combinedEdges) {
      if (!leftSet.has(e.fromId)) {
        leftSet.add(e.fromId);
        leftIds.push(e.fromId);
      }
      if (!rightSet.has(e.toId)) {
        rightSet.add(e.toId);
        rightIds.push(e.toId);
      }
    }

    // Deduplicate overlap if an ID appears on both sides: keep up to 12 per column
    const leftSlice = leftIds.slice(0, 12);
    const rightSlice = rightIds.slice(0, 12);
    const leftMap = new Set(leftSlice);
    const rightMap = new Set(rightSlice);
    const drawnEdges = combinedEdges.filter(
      (e) => leftMap.has(e.fromId) && rightMap.has(e.toId),
    );

    const rowCount = Math.max(leftSlice.length, rightSlice.length, 1);
    const rowH = 38;
    const padY = 20;
    const height = Math.max(150, padY * 2 + rowCount * rowH);
    const leftY = (idx: number) =>
      padY + ((idx + 0.5) / Math.max(leftSlice.length, 1)) * (rowCount * rowH);
    const rightY = (idx: number) =>
      padY + ((idx + 0.5) / Math.max(rightSlice.length, 1)) * (rowCount * rowH);

    const leftNodes = leftSlice.map((id, i) => ({
      id,
      kind: inferNodeType(id),
      x: 16,
      y: leftY(i),
    }));
    const rightNodes = rightSlice.map((id, i) => ({
      id,
      kind: inferNodeType(id),
      x: 564,
      y: rightY(i),
    }));

    const leftPos = new Map(leftNodes.map((n) => [n.id, n]));
    const rightPos = new Map(rightNodes.map((n) => [n.id, n]));

    return {
      height,
      leftNodes,
      rightNodes,
      drawnEdges,
      leftPos,
      rightPos,
      totalMatches: combinedEdges.length,
    };
  }, [edges, filterMode, visibleConflicts]);

  const resolvedCount = conflicts.filter(
    (c) => c.status !== "open" && c.status !== "contested",
  ).length;
  const activeEdge = graph.drawnEdges.find((e) => e.key === hoverEdgeKey) ?? null;

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              { value: "all", label: `全部 (${edges.length + visibleConflicts.length})` },
              { value: "lineage", label: `血缘边 (${edges.length})` },
              { value: "conflict", label: `冲突边 (${visibleConflicts.length})` },
            ] as const
          ).map((item) => (
            <Button
              key={item.value}
              size="sm"
              variant={filterMode === item.value ? "secondary" : "ghost"}
              className="h-7 px-2 text-[11px]"
              onClick={() => setFilterMode(item.value)}
            >
              {item.label}
            </Button>
          ))}
        </div>
        {resolvedCount > 0 ? (
          <Button
            size="sm"
            variant={includeResolved ? "secondary" : "outline"}
            className="h-7 px-2 text-[11px]"
            onClick={() => setIncludeResolved((v) => !v)}
          >
            {includeResolved ? "隐藏已裁决" : `显示已裁决 (${resolvedCount})`}
          </Button>
        ) : null}
      </div>

      {graph.drawnEdges.length === 0 ? (
        <div className="rounded-md border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
          当前筛选下暂无血缘演进或冲突连线。
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border/80 bg-muted/15 p-2">
          <svg
            viewBox={`0 0 760 ${graph.height}`}
            className="min-w-[540px] w-full"
            role="img"
            aria-label="知识血缘与冲突关系图"
          >
            <defs>
              <marker
                id="evolve-arrow-lineage"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 8 5 L 0 9 z" fill="light-dark(#0284c7, #38bdf8)" />
              </marker>
              <marker
                id="evolve-arrow-conflict"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 8 5 L 0 9 z" fill="light-dark(#b91c1c, #f87171)" />
              </marker>
            </defs>

            {/* Edges */}
            {graph.drawnEdges.map((edge) => {
              const from = graph.leftPos.get(edge.fromId);
              const to = graph.rightPos.get(edge.toId);
              if (!from || !to) return null;
              const x1 = from.x + 180;
              const y1 = from.y;
              const x2 = to.x;
              const y2 = to.y;
              const cx1 = x1 + (x2 - x1) * 0.45;
              const cx2 = x2 - (x2 - x1) * 0.45;
              const hovered = hoverEdgeKey === edge.key;
              const stroke =
                edge.kind === "conflict"
                  ? edge.resolved
                    ? "light-dark(#64748b, #94a3b8)"
                    : "light-dark(#b91c1c, #f87171)"
                  : "light-dark(#0284c7, #38bdf8)";
              return (
                <g key={edge.key}>
                  <path
                    d={`M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={hovered ? 2.6 : 1.5}
                    strokeDasharray={edge.resolved ? "4 3" : edge.kind === "conflict" ? "6 3" : undefined}
                    opacity={hoverEdgeKey && !hovered ? 0.25 : 0.85}
                    markerEnd={
                      edge.kind === "conflict"
                        ? "url(#evolve-arrow-conflict)"
                        : "url(#evolve-arrow-lineage)"
                    }
                  >
                    <title>{`${edge.label}: ${edge.fromId} → ${edge.toId}`}</title>
                  </path>
                  <text
                    x={(x1 + x2) / 2}
                    y={(y1 + y2) / 2 - 4}
                    textAnchor="middle"
                    fontSize="9.5"
                    fill="currentColor"
                    className="fill-muted-foreground"
                  >
                    {edge.label}
                  </text>
                </g>
              );
            })}

            {/* Source nodes (native Button inside SVG foreignObject for full keyboard & theme styling) */}
            {graph.leftNodes.map((node) => (
              <foreignObject
                key={`l:${node.id}`}
                x={node.x}
                y={node.y - 13}
                width="180"
                height="26"
              >
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!onSelectNode}
                  className="h-[26px] w-full justify-start bg-card px-2 font-mono text-[10.5px] font-normal"
                  onClick={() =>
                    onSelectNode?.({ kind: node.kind, id: node.id })
                  }
                >
                  <span className="truncate" title={node.id}>
                    {shortenNodeLabel(node.id)}
                  </span>
                </Button>
              </foreignObject>
            ))}

            {/* Target nodes */}
            {graph.rightNodes.map((node) => (
              <foreignObject
                key={`r:${node.id}`}
                x={node.x}
                y={node.y - 13}
                width="180"
                height="26"
              >
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!onSelectNode}
                  className="h-[26px] w-full justify-start bg-card px-2 font-mono text-[10.5px] font-normal"
                  onClick={() =>
                    onSelectNode?.({ kind: node.kind, id: node.id })
                  }
                >
                  <span className="truncate" title={node.id}>
                    {shortenNodeLabel(node.id)}
                  </span>
                </Button>
              </foreignObject>
            ))}
          </svg>
        </div>
      )}

      {graph.drawnEdges.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {graph.drawnEdges.slice(0, 10).map((edge) => (
            <Button
              key={`pill:${edge.key}`}
              size="sm"
              variant={hoverEdgeKey === edge.key ? "secondary" : "ghost"}
              className="h-6 px-2 text-[10.5px]"
              onClick={() =>
                setHoverEdgeKey((curr) => (curr === edge.key ? null : edge.key))
              }
            >
              {shortenNodeLabel(edge.fromId, 14)} · {edge.label} →{" "}
              {shortenNodeLabel(edge.toId, 14)}
            </Button>
          ))}
        </div>
      ) : null}

      {activeEdge ? (
        <div className="flex flex-wrap items-center gap-2 rounded border border-border bg-card/70 px-2.5 py-1.5 text-[11px]">
          <Badge
            variant="outline"
            className={
              activeEdge.kind === "conflict"
                ? "evolve-badge-danger border-0 px-1.5 py-0 text-[10px]"
                : "evolve-badge-info border-0 px-1.5 py-0 text-[10px]"
            }
          >
            {activeEdge.label}
          </Badge>
          <span className="font-mono text-muted-foreground">
            {activeEdge.fromId} → {activeEdge.toId}
          </span>
          {activeEdge.rationale ? (
            <span className="text-foreground/90">· {activeEdge.rationale}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* ============================================================================
 * 4. CodeGraph Visualizations (Symbol Kind Bar, Hourglass Call Graph, Top Hubs)
 * ========================================================================== */

const SYMBOL_COLORS = [
  "light-dark(#0284c7, #38bdf8)",
  "light-dark(#15803d, #34d399)",
  "light-dark(#d97706, #fbbf24)",
  "light-dark(#7c3aed, #a78bfa)",
  "light-dark(#db2777, #f472b6)",
  "light-dark(#64748b, #94a3b8)",
];

export function SymbolKindDistributionBar({
  kindCounts,
}: {
  readonly kindCounts: CodeGraphOverviewDto["kindCounts"];
}) {
  const total = kindCounts.reduce((acc, k) => acc + k.count, 0);
  if (total === 0) return null;

  const topKinds = kindCounts.slice(0, 6);
  let cursor = 0;
  const segs = topKinds.map((kc, idx) => {
    const pct = (kc.count / total) * 100;
    const x = cursor;
    cursor += pct;
    return {
      ...kc,
      pct,
      x,
      color: SYMBOL_COLORS[idx % SYMBOL_COLORS.length] ?? "#64748b",
    };
  });

  return (
    <div className="space-y-1.5">
      <svg
        viewBox="0 0 360 12"
        className="h-2.5 w-full overflow-hidden rounded-full"
        role="img"
        aria-label="符号类型配比"
      >
        <rect
          x="0"
          y="0"
          width="360"
          height="12"
          rx="6"
          fill="currentColor"
          className="text-muted/50"
        />
        {segs.map((s) => (
          <rect
            key={s.kind}
            x={(s.x / 100) * 360}
            y="0"
            width={Math.max(3, (s.pct / 100) * 360)}
            height="12"
            fill={s.color}
          >
            <title>{`${s.kind}: ${s.count} (${Math.round(s.pct)}%)`}</title>
          </rect>
        ))}
      </svg>
      <div className="flex flex-wrap gap-1.5 text-[10px]">
        {segs.map((s) => (
          <span
            key={s.kind}
            className="inline-flex items-center gap-1 rounded border border-border/60 px-1.5 py-0.5"
          >
            <span
              className="inline-block size-1.5 rounded-full"
              style={{ backgroundColor: s.color }}
            />
            <span className="font-mono">{s.kind}</span>
            <span className="evolve-tabular text-muted-foreground">{s.count}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

export function CodeCallGraphSvg({
  centerSymbol,
  callers,
  callees,
  depth,
  onSelectSymbol,
}: {
  readonly centerSymbol: CodeSymbolHitDto & { content: string };
  readonly callers: ReadonlyArray<CodeNeighborDto>;
  readonly callees: ReadonlyArray<CodeNeighborDto>;
  readonly depth: number;
  readonly onSelectSymbol: (symbolId: string, preferredDir: "callers" | "callees") => void;
}) {
  const dedupById = (items: ReadonlyArray<CodeNeighborDto>) => {
    const seen = new Set<string>();
    const out: CodeNeighborDto[] = [];
    for (const item of items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        out.push(item);
      }
    }
    return out;
  };
  const leftItems = dedupById(callers).slice(0, 8);
  const rightItems = dedupById(callees).slice(0, 8);
  const maxRows = Math.max(leftItems.length, rightItems.length, 1);
  const rowH = 34;
  const padY = 18;
  const height = Math.max(140, padY * 2 + maxRows * rowH);
  const centerY = height / 2;

  const yPos = (idx: number, count: number) =>
    padY + ((idx + 0.5) / Math.max(count, 1)) * (maxRows * rowH);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>
          双向调用关系图（{depth}-hop · Callers {callers.length} ↔ Center ↔ Callees {callees.length}）
        </span>
        <span className="text-[10px]">点击任意节点可跳转到该符号</span>
      </div>
      <div className="overflow-x-auto rounded-md border border-border/80 bg-muted/15 p-2">
        <svg
          viewBox={`0 0 760 ${height}`}
          className="min-w-[520px] w-full"
          role="img"
          aria-label={`${centerSymbol.name} 调用链关系图`}
        >
          {/* Left edges (Callers -> Center) */}
          {leftItems.map((c, idx) => {
            const y1 = yPos(idx, leftItems.length);
            const x1 = 198;
            const x2 = 288;
            const cx1 = x1 + 40;
            const cx2 = x2 - 40;
            return (
              <path
                key={`e-in:${c.id}`}
                d={`M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${centerY}, ${x2} ${centerY}`}
                fill="none"
                stroke="light-dark(#0284c7, #38bdf8)"
                strokeWidth="1.5"
                opacity="0.78"
              />
            );
          })}

          {/* Right edges (Center -> Callees) */}
          {rightItems.map((c, idx) => {
            const y2 = yPos(idx, rightItems.length);
            const x1 = 472;
            const x2 = 562;
            const cx1 = x1 + 40;
            const cx2 = x2 - 40;
            return (
              <path
                key={`e-out:${c.id}`}
                d={`M ${x1} ${centerY} C ${cx1} ${centerY}, ${cx2} ${y2}, ${x2} ${y2}`}
                fill="none"
                stroke="light-dark(#15803d, #34d399)"
                strokeWidth="1.5"
                opacity="0.78"
              />
            );
          })}

          {/* Caller nodes */}
          {leftItems.length === 0 ? (
            <text
              x="105"
              y={centerY + 4}
              textAnchor="middle"
              fontSize="10.5"
              className="fill-muted-foreground"
            >
              无上游 Caller
            </text>
          ) : (
            leftItems.map((c, idx) => {
              const y = yPos(idx, leftItems.length);
              return (
                <foreignObject
                  key={`c-in:${c.id}`}
                  x="14"
                  y={y - 13}
                  width="184"
                  height="26"
                >
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-[26px] w-full justify-start bg-card px-2 font-mono text-[10.5px] font-normal"
                    onClick={() => onSelectSymbol(c.id, "callers")}
                  >
                    <span
                      className="truncate"
                      title={`${c.name} (${c.edgeKind}) · ${c.filePath}:${c.startLine}`}
                    >
                      {shortenNodeLabel(c.name, 22)}
                    </span>
                  </Button>
                </foreignObject>
              );
            })
          )}

          {/* Center Symbol */}
          <g>
            <rect
              x="288"
              y={centerY - 20}
              width="184"
              height="40"
              rx="8"
              fill="light-dark(rgb(2 132 199 / 0.12), rgb(56 189 248 / 0.18))"
              stroke="light-dark(#0284c7, #38bdf8)"
              strokeWidth="1.8"
            />
            <text
              x="380"
              y={centerY - 2}
              textAnchor="middle"
              fontSize="11.5"
              fontWeight="600"
              fontFamily="ui-monospace, SFMono-Regular, monospace"
              className="fill-foreground"
            >
              {shortenNodeLabel(centerSymbol.name, 20)}
            </text>
            <text
              x="380"
              y={centerY + 12}
              textAnchor="middle"
              fontSize="9.5"
              className="fill-muted-foreground"
            >
              {centerSymbol.kind} · L{centerSymbol.startLine}
            </text>
          </g>

          {/* Callee nodes */}
          {rightItems.length === 0 ? (
            <text
              x="655"
              y={centerY + 4}
              textAnchor="middle"
              fontSize="10.5"
              className="fill-muted-foreground"
            >
              无下游 Callee
            </text>
          ) : (
            rightItems.map((c, idx) => {
              const y = yPos(idx, rightItems.length);
              return (
                <foreignObject
                  key={`c-out:${c.id}`}
                  x="562"
                  y={y - 13}
                  width="184"
                  height="26"
                >
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-[26px] w-full justify-start bg-card px-2 font-mono text-[10.5px] font-normal"
                    onClick={() => onSelectSymbol(c.id, "callees")}
                  >
                    <span
                      className="truncate"
                      title={`${c.name} (${c.edgeKind}) · ${c.filePath}:${c.startLine}`}
                    >
                      {shortenNodeLabel(c.name, 22)}
                    </span>
                  </Button>
                </foreignObject>
              );
            })
          )}
        </svg>
      </div>
    </div>
  );
}

export function FileDependencyGraphSvg({
  hubs,
  files,
  onSelectHub,
  onSelectFile,
}: {
  readonly hubs: CodeGraphOverviewDto["hubs"];
  readonly files: CodeGraphOverviewDto["files"];
  readonly onSelectHub?: (hub: CodeGraphOverviewDto["hubs"][number]) => void;
  readonly onSelectFile?: (filePath: string) => void;
}) {
  const topFiles = files.slice(0, 6);
  const topHubs = hubs.slice(0, 6);
  if (topFiles.length === 0 && topHubs.length === 0) return null;

  const rowCount = Math.max(topFiles.length, topHubs.length, 1);
  const height = Math.max(120, 32 + rowCount * 30);
  const yAt = (idx: number, len: number) =>
    18 + ((idx + 0.5) / Math.max(len, 1)) * (rowCount * 30);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span>高频文件 ↔ 核心枢纽符号映射</span>
        <Icon name="GitBranch" className="size-3.5" />
      </div>
      <div className="overflow-x-auto rounded border border-border/70 bg-muted/15 p-2">
        <svg
          viewBox={`0 0 640 ${height}`}
          className="min-w-[440px] w-full"
          role="img"
          aria-label="文件与核心调用枢纽关联图"
        >
          {topHubs.map((hub, hi) => {
            const fi = topFiles.findIndex((f) => f.path === hub.filePath);
            if (fi < 0) return null;
            const y1 = yAt(fi, topFiles.length);
            const y2 = yAt(hi, topHubs.length);
            return (
              <path
                key={`fh:${hub.id}:${fi}`}
                d={`M 230 ${y1} C 295 ${y1}, 335 ${y2}, 400 ${y2}`}
                fill="none"
                stroke="light-dark(#0284c7, #38bdf8)"
                strokeWidth="1.4"
                opacity="0.7"
              />
            );
          })}

          {topFiles.map((f, idx) => {
            const y = yAt(idx, topFiles.length);
            const base = f.path.split("/").slice(-2).join("/");
            return (
              <foreignObject
                key={`f:${f.path}`}
                x="10"
                y={y - 11}
                width="220"
                height="24"
              >
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!onSelectFile}
                  className="h-[22px] w-full justify-start bg-card px-2 font-mono text-[10px] font-normal"
                  onClick={() => onSelectFile?.(f.path)}
                >
                  <span className="truncate" title={f.path}>
                    {shortenNodeLabel(base, 26)} ({f.symbols})
                  </span>
                </Button>
              </foreignObject>
            );
          })}

          {topHubs.map((h, idx) => {
            const y = yAt(idx, topHubs.length);
            return (
              <foreignObject
                key={`h:${h.id}`}
                x="400"
                y={y - 11}
                width="230"
                height="24"
              >
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!onSelectHub}
                  className="h-[22px] w-full justify-start bg-card px-2 font-mono text-[10px] font-normal"
                  onClick={() => onSelectHub?.(h)}
                >
                  <span
                    className="truncate"
                    title={`${h.name} · ${h.filePath}:${h.startLine}`}
                  >
                    {shortenNodeLabel(h.name, 22)} · {h.callers}↑
                  </span>
                </Button>
              </foreignObject>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
