import { Button } from "@bb-ui/button";

interface MarketPaginationProps {
  readonly totalItems: number;
  readonly currentPage: number;
  readonly totalPages: number;
  readonly unitLabel?: string;
  readonly onPageChange: (page: number) => void;
}

export function MarketPagination({
  totalItems,
  currentPage,
  totalPages,
  unitLabel = "套主题",
  onPageChange,
}: MarketPaginationProps) {
  if (totalPages <= 1) return null;

  const visiblePages = Array.from({ length: totalPages }, (_, i) => i + 1).filter(
    (p) => p === 1 || p === totalPages || Math.abs(p - currentPage) <= 1,
  );

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
      <span className="text-xs text-muted-foreground">
        共 {totalItems} {unitLabel} · 第 {currentPage} / {totalPages} 页
      </span>
      <div className="flex items-center gap-1">
        <Button
          size="sm"
          variant="outline"
          disabled={currentPage <= 1}
          onClick={() => onPageChange(currentPage - 1)}
        >
          上一页
        </Button>
        {visiblePages.map((p, idx) => {
          const prev = visiblePages[idx - 1];
          const gap = prev !== undefined && p - prev > 1;
          return (
            <span key={p} className="inline-flex items-center gap-1">
              {gap ? (
                <span className="px-1 text-xs text-muted-foreground">…</span>
              ) : null}
              <Button
                size="sm"
                variant={p === currentPage ? "default" : "ghost"}
                className="min-w-8 px-2 text-xs"
                onClick={() => onPageChange(p)}
              >
                {p}
              </Button>
            </span>
          );
        })}
        <Button
          size="sm"
          variant="outline"
          disabled={currentPage >= totalPages}
          onClick={() => onPageChange(currentPage + 1)}
        >
          下一页
        </Button>
      </div>
    </div>
  );
}
