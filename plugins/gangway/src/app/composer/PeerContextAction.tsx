import {
  experimental_ShortcutHint as ShortcutHint,
  experimental_useCommandShortcut,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  COARSE_POINTER_ICON_SIZE_CLASS,
  COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS,
} from "@bb-ui/coarse-pointer-sizing";
import { Icon } from "@bb-ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import { cn } from "../../../bb-ui/lib/utils.ts";
import {
  GANGWAY_COMMAND_ID,
  GANGWAY_ICON_NAME,
  GANGWAY_POPUP_ID,
} from "../constants.ts";
import {
  useGangwayDraftPeerMentions,
  useGangwayThreadSummary,
} from "../hooks/use-gangway-rpc.ts";

/**
 * Calm composer toolbar button (default OFF, zero AI sparkles).
 * Highlights gently only when the draft holds a `gangway-peer` chip or the
 * thread has an active sticky peer binding.
 */
export function PeerContextAction() {
  const composer = useComposer();
  const shortcut = experimental_useCommandShortcut(GANGWAY_COMMAND_ID);
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const draftMentions = useGangwayDraftPeerMentions(composer);
  const { binding } = useGangwayThreadSummary(threadId, {
    enabled: Boolean(threadId),
  });

  const stickyActive = Boolean(binding?.sticky);
  const activeCount = draftMentions.length + (stickyActive && draftMentions.length === 0 ? 1 : 0);
  const isActive = draftMentions.length > 0 || stickyActive;

  const tooltipText = isActive
    ? `对端上下文已挂载 (${activeCount})`
    : "挂载对端仓库上下文";

  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={tooltipText}
            aria-pressed={isActive}
            className={cn(
              COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS,
              "relative shrink-0",
              isActive
                ? "text-primary hover:text-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => composer.experimental_openPopup(GANGWAY_POPUP_ID)}
          >
            <Icon
              name={GANGWAY_ICON_NAME}
              className={COARSE_POINTER_ICON_SIZE_CLASS}
              aria-hidden="true"
            />
            {activeCount > 0 ? (
              <Badge
                variant="secondary"
                className="ml-1 px-1 py-0 text-[10px] leading-4 tabular-nums"
              >
                {activeCount}
              </Badge>
            ) : null}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" className="flex items-center gap-2">
          <span>{tooltipText}</span>
          <ShortcutHint shortcut={shortcut} />
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
