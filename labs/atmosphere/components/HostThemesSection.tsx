import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import type { HostThemeEntry } from "../lib/domain/catalog-types.ts";

function hostKindLabel(kind: HostThemeEntry["kind"]): string {
  if (kind === "builtin") return "BB 内置";
  if (kind === "plugin") return "插件主题";
  return "本地目录";
}

interface HostThemesSectionProps {
  readonly hostThemes: readonly HostThemeEntry[];
  readonly activeHostThemeId: string | null;
  readonly busy: boolean;
  readonly onApplyHostTheme: (themeId: string) => void;
}

export function HostThemesSection({
  hostThemes,
  activeHostThemeId,
  busy,
  onApplyHostTheme,
}: HostThemesSectionProps) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold tracking-tight">BB 宿主内置与本地主题</h2>
          <p className="text-xs text-muted-foreground">
            直接切换 BB 原生配色、本地自定义目录主题与其他皮肤插件提供的主题
          </p>
        </div>
        <span className="text-xs text-muted-foreground">{hostThemes.length} 项</span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {hostThemes.map((theme) => {
          const active = activeHostThemeId === theme.id;
          return (
            <Card
              key={theme.id}
              className={`flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:border-foreground/20 ${
                active ? "border-primary/70 ring-1 ring-primary/60" : ""
              }`}
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[13.5px] font-medium">{theme.name}</span>
                  <Badge variant="outline" className="shrink-0 text-[10px] font-normal">
                    {hostKindLabel(theme.kind)}
                  </Badge>
                </div>
                <span className="truncate text-xs text-muted-foreground">
                  {theme.description}
                </span>
              </div>
              <Button
                size="sm"
                className="shrink-0"
                variant={active ? "secondary" : "outline"}
                disabled={busy || active}
                onClick={() => onApplyHostTheme(theme.id)}
              >
                {active ? "使用中" : "切换"}
              </Button>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
