import {
  definePluginApp,
  experimental_lazy,
  experimental_useCommandShortcut,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import {
  COARSE_POINTER_ICON_SIZE_CLASS,
  COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS,
} from "@bb-ui/coarse-pointer-sizing";
import { Icon } from "@bb-ui/icon";
import { ShortcutPill } from "@bb-ui/shortcut-pill";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import { cn } from "./bb-ui/lib/utils.ts";
import { TargetMarkIcon } from "./components/TargetMarkIcon.tsx";
import {
  SPAWN_TARGET_COMMAND_ID,
  SPAWN_TARGET_ICON_NAME,
  SPAWN_TARGET_POPUP_ID,
} from "./lib/target-spec.ts";

const SpawnTargetPopup = experimental_lazy(() =>
  import("./components/SpawnTargetPopup.tsx").then((m) => ({
    default: m.SpawnTargetPopup,
  })),
);
const SpawnTargetSettings = experimental_lazy(() =>
  import("./components/SpawnTargetSettings.tsx").then((m) => ({
    default: m.SpawnTargetSettings,
  })),
);

function SpawnTargetComposerButton() {
  const composer = useComposer();
  const shortcut = experimental_useCommandShortcut(SPAWN_TARGET_COMMAND_ID);

  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(
              COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS,
              "shrink-0 text-muted-foreground hover:text-foreground",
            )}
            aria-label="指定子线程模型 (Spawn Target)"
            onClick={() => composer.experimental_openPopup(SPAWN_TARGET_POPUP_ID)}
          >
            <Icon
              name={SPAWN_TARGET_ICON_NAME}
              className={COARSE_POINTER_ICON_SIZE_CLASS}
              aria-hidden="true"
            />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" className="flex items-center gap-2">
          <span>指定子线程模型</span>
          {shortcut ? <ShortcutPill shortcut={shortcut} /> : null}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export default definePluginApp((app) => {
  app.experimental_icons.register({
    name: SPAWN_TARGET_ICON_NAME,
    component: TargetMarkIcon,
  });

  app.composer.experimental_registerCommand({
    id: SPAWN_TARGET_COMMAND_ID,
    title: "指定子线程模型 (Spawn Target)",
    defaultShortcut: { key: "m", mod: true, shift: true },
    scopes: ["thread", "new-thread", "queued-message", "threads"],
    run: ({ composer }) => {
      composer.experimental_openPopup(SPAWN_TARGET_POPUP_ID);
    },
  });

  app.composer.customize({
    id: "spawn-target-composer",
    scopes: ["thread", "new-thread", "queued-message", "threads"],
    actions: [
      {
        id: "spawn-target-action",
        component: SpawnTargetComposerButton,
      },
    ],
    plusMenu: [
      {
        id: "open-spawn-target-picker",
        label: "指定子线程模型 (Spawn Target)",
        description: "选择供应商、模型与思考强度并插入派发标记",
        icon: SPAWN_TARGET_ICON_NAME,
        run: ({ composer }) => {
          composer.experimental_openPopup(SPAWN_TARGET_POPUP_ID);
        },
      },
    ],
    experimental_popups: [
      {
        id: SPAWN_TARGET_POPUP_ID,
        label: "选择子线程模型 (Spawn Target)",
        component: SpawnTargetPopup,
      },
    ],
  });

  app.slots.settingsSection({
    id: "spawn-target-settings",
    title: "Spawn Target 预设与快捷记录",
    component: SpawnTargetSettings,
  });
});
