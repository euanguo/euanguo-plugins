import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { Icon } from "@bb-ui/icon";
import type { ErrorCategory } from "../../shared/types.ts";
import { buildUiErrorState } from "../format.ts";

/**
 * Reusable 4-step safe-data failure recovery notice (`ai-ux-iron-laws` #4):
 * 1. Reassure user data is untouched
 * 2. Plain-language cause
 * 3. Single primary recovery CTA
 * 4. Collapsible redacted technical details
 */
export function ErrorRecoveryCard({
  error,
  category,
  onRecover,
  recoverLabel,
  compact = false,
}: {
  readonly error: unknown;
  readonly category?: ErrorCategory | null;
  readonly onRecover?: () => void;
  readonly recoverLabel?: string;
  readonly compact?: boolean;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const state = buildUiErrorState(error, category);

  return (
    <Alert variant="default" className={compact ? "px-3 py-2.5" : undefined}>
      <Icon name="AlertTriangle" className="size-4" aria-hidden="true" />
      <AlertTitle className="text-sm font-medium">
        {state.dataReassurance}
      </AlertTitle>
      <AlertDescription className="mt-1 space-y-2 text-xs text-muted-foreground">
        <p>{state.plainCause}</p>
        <div className="flex flex-wrap items-center gap-2">
          {onRecover ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRecover}
            >
              {recoverLabel ?? state.primaryActionLabel}
            </Button>
          ) : null}
          {state.technicalDetail ? (
            <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen}>
              <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost" size="sm">
                  <Icon
                    name={detailsOpen ? "ChevronDown" : "ChevronRight"}
                    className="size-3.5"
                    aria-hidden="true"
                  />
                  <span>技术详情</span>
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-1.5 rounded-md border border-border bg-muted/40 px-2.5 py-2 font-mono text-xs break-words text-muted-foreground">
                {state.technicalDetail}
              </CollapsibleContent>
            </Collapsible>
          ) : null}
        </div>
      </AlertDescription>
    </Alert>
  );
}
