import { Button } from "@bb-ui/button";
import {
  COARSE_POINTER_ICON_SIZE_CLASS,
  COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS,
} from "@bb-ui/coarse-pointer-sizing";
import { Icon } from "@bb-ui/icon";
import { ShortcutPill } from "@bb-ui/shortcut-pill";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@bb-ui/tooltip";
import { experimental_useCommandShortcut, useComposer } from "@get-bb/plugin-sdk/app";
import { BELAY_MARK_ICON } from "../../lib/icon-names.ts";
import { BELAY_PICKER_POPUP_ID } from "./picker-ids.ts";

/** Compact eager composer trigger using BB's native coarse-pointer action sizing. */
export function BelayComposerAction() {
  const composer = useComposer();
  const shortcut = experimental_useCommandShortcut("belay-insert-recipe");
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className={`${COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS} shrink-0 text-muted-foreground hover:text-foreground`}
            aria-label="插入 Belay 配方或原子技能（⌘⇧B）"
            onClick={() => composer.experimental_openPopup(BELAY_PICKER_POPUP_ID)}
          >
            <Icon name={BELAY_MARK_ICON} className={COARSE_POINTER_ICON_SIZE_CLASS} aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" className="flex items-center gap-2">
          <span>插入校验配方 / 原子技能</span>
          {shortcut ? <ShortcutPill shortcut={shortcut} /> : null}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
