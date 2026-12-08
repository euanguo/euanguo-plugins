import {
  definePluginApp,
  experimental_useCommandShortcut,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { ShortcutPill } from "@bb-ui/shortcut-pill";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import { SpawnTargetPopup } from "./components/SpawnTargetPopup.tsx";
import { SpawnTargetSettings } from "./components/SpawnTargetSettings.tsx";
import { TargetMarkIcon } from "./components/TargetMarkIcon.tsx";
import {
  SPAWN_TARGET_COMMAND_ID,
  SPAWN_TARGET_ICON_NAME,
  SPAWN_TARGET_POPUP_ID,
} from "./lib/target-spec.ts";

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
            className="size-7 rounded-md text-muted-foreground hover:text-foreground"
            aria-label="指定子线程模型 (Spawn Target)"
            onClick={() => composer.experimental_openPopup(SPAWN_TARGET_POPUP_ID)}
          >
            <Icon
              name={SPAWN_TARGET_ICON_NAME}
              className="size-4"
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
    scopes: ["thread", "new-thread", "queued-message"],
    run: ({ composer }) => {
      composer.experimental_openPopup(SPAWN_TARGET_POPUP_ID);
    },
  });

  app.composer.customize({
    id: "spawn-target-composer",
    scopes: ["thread", "new-thread", "queued-message"],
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
