import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import type {
  CrossThreadPolicy,
  ImageMatchResult,
} from "../lib/types.ts";

export interface SimilarMatchBannerProps {
  match: ImageMatchResult | null;
  crossThreadPolicy: CrossThreadPolicy;
  busy?: boolean;
  onMigrate: (match: ImageMatchResult) => void | Promise<void>;
  onStartBlank: () => void;
}

function historicalFileName(match: ImageMatchResult): string {
  return match.asset?.fileName?.trim() || "历史图片";
}

export function SimilarMatchBanner({
  match,
  crossThreadPolicy,
  busy = false,
  onMigrate,
  onStartBlank,
}: SimilarMatchBannerProps) {
  if (!match || match.kind === "none") return null;

  if (match.kind === "weak_url") {
    if (match.isCrossThread && crossThreadPolicy === "prompt") {
      return (
        <Card
          aria-busy={busy || undefined}
          className="flex flex-wrap items-center gap-3 px-3 py-2"
        >
          <Icon
            name="Link"
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <div
            role="status"
            aria-live="polite"
            className="min-w-0 flex-1"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-foreground">
                此图在其他对话已有弱绑定批注
              </span>
              <Badge variant="secondary">跨线程</Badge>
              <Pill variant="outline" size="sm">
                URL 弱绑定
              </Pill>
            </div>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              跨域受限，按 URL 弱绑定；来源文件：
              {historicalFileName(match)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              variant="default"
              size="sm"
              disabled={busy}
              onClick={() => void onMigrate(match)}
            >
              复用批注
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={onStartBlank}
            >
              新建独立批注
            </Button>
          </div>
        </Card>
      );
    }
    return (
      <Card
        aria-busy={busy || undefined}
        className="flex flex-wrap items-center gap-2 px-3 py-2"
      >
        <Icon
          name="Link"
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
        <Pill variant="outline" size="sm">
          URL 弱绑定
        </Pill>
        <span
          role="status"
          aria-live="polite"
          className="text-xs text-muted-foreground"
        >
          跨域受限，当前为 URL 弱绑定。
          {match.asset?.fileName
            ? ` 已关联历史文件：${match.asset.fileName}`
            : ""}
        </span>
      </Card>
    );
  }

  if (match.kind === "exact") {
    if (!match.isCrossThread || crossThreadPolicy !== "prompt") {
      return null;
    }
    return (
      <Card
        aria-busy={busy || undefined}
        className="flex flex-wrap items-center gap-3 px-3 py-2"
      >
        <Icon
          name="MessageSquare"
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
        <div
          role="status"
          aria-live="polite"
          className="min-w-0 flex-1"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">
              此图在其他对话已有批注
            </span>
            <Badge variant="secondary">跨线程</Badge>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            来源文件：{historicalFileName(match)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="default"
            size="sm"
            disabled={busy}
            onClick={() => void onMigrate(match)}
          >
            复用批注
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onStartBlank}
          >
            新建独立批注
          </Button>
        </div>
      </Card>
    );
  }

  if (match.kind === "similar") {
    const distance =
      match.hammingDistance === null
        ? "未知"
        : `${match.hammingDistance}/64`;
    return (
      <Card
        aria-busy={busy || undefined}
        className="flex flex-wrap items-center gap-3 px-3 py-2"
      >
        <Icon
          name="Sparkles"
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
        <div
          role="status"
          aria-live="polite"
          className="min-w-0 flex-1"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">
              检测到相似历史批注
            </span>
            <Badge variant="outline">dHash 汉明距离 {distance}</Badge>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            原名：{historicalFileName(match)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="default"
            size="sm"
            disabled={busy}
            onClick={() => void onMigrate(match)}
          >
            迁移到当前图
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onStartBlank}
          >
            从空白开始
          </Button>
        </div>
      </Card>
    );
  }

  if (match.kind === "path_overwritten") {
    return (
      <Card
        aria-busy={busy || undefined}
        className="flex flex-wrap items-center gap-3 px-3 py-2"
      >
        <Icon
          name="AlertTriangle"
          className="size-4 shrink-0 text-destructive"
          aria-hidden
        />
        <div
          role="status"
          aria-live="polite"
          className="min-w-0 flex-1"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">
              同路径文件内容已更新，未自动套用旧批注
            </span>
            <Badge variant="outline">路径已覆盖</Badge>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            旧图：{historicalFileName(match)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="default"
            size="sm"
            disabled={busy}
            onClick={() => void onMigrate(match)}
          >
            查看旧批注并迁移
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onStartBlank}
          >
            从空白开始
          </Button>
        </div>
      </Card>
    );
  }

  return null;
}
