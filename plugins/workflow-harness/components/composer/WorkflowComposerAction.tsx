import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { useComposer } from "@get-bb/plugin-sdk/app";
import { WORKFLOW_MARK_ICON } from "../../lib/icon-names.ts";
import { WORKFLOW_PICKER_POPUP_ID } from "./picker-ids.ts";

/**
 * The composer action-row button.
 *
 * Deliberately tiny and direct: the glyph mounts with zero flicker, and only the
 * popup body is lazy.
 */
export function WorkflowComposerAction() {
  const composer = useComposer();
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="px-2"
      aria-label="插入工作流或单节点（工作流与单节点 ⌘⇧W）"
      onClick={() => composer.experimental_openPopup(WORKFLOW_PICKER_POPUP_ID)}
    >
      <Icon name={WORKFLOW_MARK_ICON} className="size-4" aria-hidden="true" />
    </Button>
  );
}
