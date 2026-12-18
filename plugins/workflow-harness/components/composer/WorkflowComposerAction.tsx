import { Button } from "@bb-ui/button";
import {
  COARSE_POINTER_ICON_SIZE_CLASS, COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS,
} from "@bb-ui/coarse-pointer-sizing";
import { Icon } from "@bb-ui/icon";
import { ShortcutPill } from "@bb-ui/shortcut-pill";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@bb-ui/tooltip";
import { experimental_useCommandShortcut, useComposer } from "@get-bb/plugin-sdk/app";
import { WORKFLOW_MARK_ICON } from "../../lib/icon-names.ts";
import { WORKFLOW_PICKER_POPUP_ID } from "./picker-ids.ts";

/** Tiny eager composer button using BB's native coarse-pointer action sizing. */
export function WorkflowComposerAction() {
  const composer = useComposer();
  const shortcut = experimental_useCommandShortcut("workflow-harness-insert-run");
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="button" size="icon" variant="ghost"
            className={`${COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS} shrink-0 text-muted-foreground hover:text-foreground`}
            aria-label="插入工作流或单节点（⌘⇧W）"
            onClick={() => composer.experimental_openPopup(WORKFLOW_PICKER_POPUP_ID)}>
            <Icon name={WORKFLOW_MARK_ICON} className={COARSE_POINTER_ICON_SIZE_CLASS} aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" className="flex items-center gap-2">
          <span>插入工作流 / 单节点</span>
          {shortcut ? <ShortcutPill shortcut={shortcut} /> : null}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
