import { useMemo, useState } from "react";
import {
  experimental_showErrorToast,
  experimental_useAppPanel,
  useBbNavigate,
  type ExperimentalBadge,
  type ExperimentalProviderModelPickerValue,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import {
  invalidateStewardScopes,
  optimisticPatchSteward,
  toPickerValue,
  useBbHosts,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import type { StewardPermissionMode } from "../../lib/domain/types.ts";
import { HOME_OPEN_TAB_REF } from "../../lib/ui/panel-tabs.ts";
import { buildStewardSubPath, parseStewardSubPath } from "../../lib/ui/route.ts";
import { StewardAvatar, resolveAvatarStatus } from "../shared/StewardAvatar.tsx";
import { StewardRuntimePickers } from "../shared/StewardPickers.tsx";

export function useStewardBadge(): ExperimentalBadge | null {
  const { stewards } = useStewardsList();
  let needsYou = 0;
  for (const entry of stewards) {
    needsYou += entry.now.needsYouCount;
  }
  if (needsYou <= 0) return null;
  return {
    count: needsYou,
    tone: "warning",
    label: `${needsYou} steward item${needsYou === 1 ? "" : "s"} need attention`,
  };
}

export function StewardHeaderTitle({ subPath }: PluginNavPanelProps) {
  const { stewards } = useStewardsList();
  const navigate = useBbNavigate();
  const route = useMemo(() => parseStewardSubPath(subPath), [subPath]);
  const active = useMemo(() => {
    if (!route.slug) return stewards[0] ?? null;
    return stewards.find((entry) => entry.steward.slug === route.slug) ?? null;
  }, [stewards, route.slug]);

  if (!active) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="max-w-60 gap-2 px-1.5"
        onClick={() => navigate.toPluginPanel("steward")}
      >
        <Icon name="Bot" className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate font-semibold text-foreground">Steward</span>
      </Button>
    );
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="max-w-60 gap-2 px-1.5"
      onClick={() =>
        navigate.toPluginPanel("steward", {
          subPath: buildStewardSubPath({ slug: active.steward.slug }),
        })
      }
    >
      <StewardAvatar
        name={active.steward.name}
        avatar={active.steward.avatar}
        status={resolveAvatarStatus({
          needsYouCount: active.now.needsYouCount,
          activeChatCount: active.now.activeChatCount,
          paused: active.steward.paused,
        })}
        size="sm"
      />
      <span className="truncate font-semibold text-foreground">
        {active.steward.name}
      </span>
    </Button>
  );
}

export function StewardHeaderContent({ subPath }: PluginNavPanelProps) {
  const { stewards } = useStewardsList();
  const { hosts } = useBbHosts(true);
  const rpc = useStewardRpcClient();
  const appPanel = experimental_useAppPanel();
  const [switching, setSwitching] = useState(false);

  const route = useMemo(() => parseStewardSubPath(subPath), [subPath]);
  const active = useMemo(() => {
    if (!route.slug) return stewards[0] ?? null;
    return stewards.find((entry) => entry.steward.slug === route.slug) ?? null;
  }, [stewards, route.slug]);

  if (!active) return null;

  const { steward, now } = active;
  const hostName = steward.hostId
    ? hosts.find((host) => host.id === steward.hostId)?.name ?? "Remote machine"
    : "Primary";

  const handleModelChange = async (next: ExperimentalProviderModelPickerValue) => {
    if (switching) return;
    const prev = {
      providerId: steward.providerId,
      model: steward.model,
      reasoningLevel: steward.reasoningLevel,
      serviceTier: steward.serviceTier,
    };
    setSwitching(true);
    optimisticPatchSteward(steward.id, {
      providerId: next.providerId,
      model: next.model,
      reasoningLevel: next.reasoningLevel,
      serviceTier: next.serviceTier ?? null,
    });
    try {
      const result = await rpc.call("switchStewardRuntime", {
        stewardId: steward.id,
        providerId: next.providerId,
        model: next.model,
        reasoningLevel: next.reasoningLevel,
        serviceTier: next.serviceTier ?? null,
      });
      optimisticPatchSteward(steward.id, result.steward);
      invalidateStewardScopes(steward.id, ["stewards", "chats"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, prev);
      experimental_showErrorToast({
        error,
        fallbackMessage: "Cannot switch runtime while an ask is pending",
      });
    } finally {
      setSwitching(false);
    }
  };

  const handlePermissionChange = async (next: StewardPermissionMode) => {
    if (switching || next === steward.permissionMode) return;
    const previous = steward.permissionMode;
    setSwitching(true);
    optimisticPatchSteward(steward.id, { permissionMode: next });
    try {
      const result = await rpc.call("switchStewardRuntime", {
        stewardId: steward.id,
        permissionMode: next,
      });
      optimisticPatchSteward(steward.id, result.steward);
      invalidateStewardScopes(steward.id, ["stewards", "chats"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, { permissionMode: previous });
      experimental_showErrorToast({
        error,
        fallbackMessage: "Cannot update permission mode",
      });
    } finally {
      setSwitching(false);
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      <Pill variant="outline" size="sm" className="hidden gap-1 sm:inline-flex">
        <span className="inline-flex items-center gap-1">
          <Icon name="Server" className="size-3" aria-hidden="true" />
          <span>{hostName}</span>
        </span>
      </Pill>

      <StewardRuntimePickers
        hostId={steward.hostId}
        value={toPickerValue(steward)}
        permissionMode={steward.permissionMode}
        onModelChange={(next) => void handleModelChange(next)}
        onPermissionChange={(next) => void handlePermissionChange(next)}
        disabled={switching}
        align="end"
      />

      <Button
        type="button"
        variant="outline"
        size="sm"
        className={COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS}
        onClick={() => {
          appPanel.toggleTab({ tab: HOME_OPEN_TAB_REF });
        }}
      >
        <Icon name="ListChecks" className="size-3.5" aria-hidden="true" />
        <span className="hidden md:inline">Home</span>
        {now.needsYouCount > 0 ? (
          <Badge variant="default" className="ml-0.5 tabular-nums">
            {now.needsYouCount}
          </Badge>
        ) : null}
      </Button>
    </div>
  );
}
