import { Alert, AlertDescription } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";

/** Compact dismissible inline error alert for non-dialog Belay actions. */
export function ActionErrorBanner({
  error,
  onDismiss,
}: {
  readonly error: string | null;
  readonly onDismiss: () => void;
}) {
  if (!error) return null;
  return (
    <Alert variant="destructive" className="min-w-0">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <AlertDescription className="min-w-0 flex-1 break-words text-xs">
          {error}
        </AlertDescription>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="shrink-0 text-destructive hover:bg-destructive/10"
          aria-label="关闭错误提示"
          onClick={onDismiss}
        >
          <Icon name="X" className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    </Alert>
  );
}
