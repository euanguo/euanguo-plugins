import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Pill } from "@bb-ui/pill";
import type { RecipeReadinessResult } from "../../hooks/recipe-readiness.ts";
import type { BelayRecipe } from "../../lib/belay-recipes.ts";
import { RecipeMetaBadges, RecipeReadinessBanner } from "./RecipeReadinessBanner.tsx";

/** Recipe detail body extracted from BelayComposerPopup to preserve the 500-line wall. */
export function RecipeDetailPanel({
  recipe,
  readiness,
  onInsert,
}: {
  readonly recipe: BelayRecipe;
  readonly readiness: RecipeReadinessResult;
  readonly onInsert: () => void;
}) {
  const blocked = readiness.status !== "ready";
  return (
    <div className="min-w-0 space-y-2.5">
      <div className="min-w-0 space-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="min-w-0 truncate text-sm font-semibold text-foreground">
            {recipe.title}
          </span>
          <Badge variant="outline">内置配方</Badge>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{recipe.summary}</p>
      </div>
      <RecipeReadinessBanner readiness={readiness} />
      <RecipeMetaBadges recipe={recipe} />
      <Button type="button" size="sm" className="w-full" disabled={blocked} onClick={onInsert}>
        {readiness.status === "blocked"
          ? "依赖未就绪，暂不可插入"
          : readiness.status === "checking"
            ? "正在核验依赖…"
            : "插入校验配方"}
      </Button>
      <div className="space-y-1.5">
        <p className="text-[11px] font-medium text-muted-foreground">
          步骤（{recipe.steps.length}）
        </p>
        {recipe.steps.map((step, index) => (
          <div key={step.id} className="min-w-0 space-y-1 rounded-md border border-border p-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <span className="min-w-0 truncate text-xs font-medium text-foreground">
                {index + 1}. {step.title}
              </span>
              <Pill variant="outline" size="sm">
                {step.tool}({step.action})
              </Pill>
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">{step.guidance}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
