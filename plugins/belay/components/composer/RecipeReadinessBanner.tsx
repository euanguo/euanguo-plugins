import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Pill } from "@bb-ui/pill";
import type { RecipeReadinessResult } from "../../hooks/recipe-readiness.ts";
import type { BelayRecipe } from "../../lib/belay-recipes.ts";

/** Compact fail-closed readiness notice for a selected `@belay` recipe. */
export function RecipeReadinessBanner({
  readiness,
}: {
  readonly readiness: RecipeReadinessResult;
}) {
  const blocked = readiness.status === "blocked";
  const checking = readiness.status === "checking";
  return (
    <Alert
      variant={blocked ? "destructive" : "default"}
      className="min-w-0 space-y-1.5 px-3 py-2"
    >
      <AlertTitle className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs font-semibold">
        {blocked
          ? "依赖未就绪，已阻断插入"
          : checking
            ? "正在核验依赖技能审计…"
            : "依赖技能已就绪"}
        {readiness.missingRecommended.length > 0 ? (
          <Badge variant="outline">推荐缺失 {readiness.missingRecommended.length}</Badge>
        ) : null}
      </AlertTitle>
      <AlertDescription className="space-y-1 text-[11px]">
        <p>
          {blocked
            ? "修复以下缺失或安全审计错误后自动解除阻断。"
            : checking
              ? "必需技能的安全审计尚未返回；通过前保持阻断。"
              : "必需技能均通过安全审计；可直接插入。"}
        </p>
        {readiness.missingSkills.length > 0 ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <span className="text-muted-foreground">缺失必需技能</span>
            {readiness.missingSkills.map((name) => (
              <Badge key={name} variant="destructive">
                {name}
              </Badge>
            ))}
          </div>
        ) : null}
        {readiness.erroredSkills.length > 0 ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <span className="text-muted-foreground">安全审计错误</span>
            {readiness.erroredSkills.map((entry) => (
              <Badge key={entry.name} variant="destructive">
                {entry.name} · {entry.errorCount} 错误
              </Badge>
            ))}
          </div>
        ) : null}
        {readiness.pendingSkills.length > 0 ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <span className="text-muted-foreground">审计进行中</span>
            {readiness.pendingSkills.map((name) => (
              <Badge key={name} variant="outline">
                {name}
              </Badge>
            ))}
          </div>
        ) : null}
        {readiness.missingRecommended.length > 0 ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <span className="text-muted-foreground">推荐技能未安装（不影响启动）</span>
            {readiness.missingRecommended.map((name) => (
              <Pill key={name} variant="secondary" size="sm">
                {name}
              </Pill>
            ))}
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

/** Declared recipe dependencies and default blind-review lenses. */
export function RecipeMetaBadges({ recipe }: { readonly recipe: BelayRecipe }) {
  const lenses = recipe.defaultSeatLenses ?? [];
  const required = recipe.requiredSkills ?? [];
  const recommended = recipe.recommendedSkills ?? [];
  if (lenses.length === 0 && required.length === 0 && recommended.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {lenses.map((lens) => (
        <Pill key={`lens:${lens}`} variant="outline" size="sm">
          透镜 · {lens}
        </Pill>
      ))}
      {required.map((name) => (
        <Badge key={`req:${name}`} variant="secondary">
          必需 · {name}
        </Badge>
      ))}
      {recommended.map((name) => (
        <Pill key={`rec:${name}`} variant="secondary" size="sm">
          推荐 · {name}
        </Pill>
      ))}
    </div>
  );
}
