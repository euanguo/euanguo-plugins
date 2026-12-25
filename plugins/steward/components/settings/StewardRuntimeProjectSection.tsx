import { useEffect, useState } from "react";
import {
  experimental_showErrorToast,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Separator } from "@bb-ui/separator";
import {
  invalidateStewardScopes,
  optimisticPatchSteward,
  toPickerValue,
  useBbHosts,
  useBbProjects,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import type {
  StewardFollowUpMode,
  StewardPermissionMode,
  StewardRecord,
} from "../../lib/domain/types.ts";
import { StewardHostSelect, StewardRuntimePickers } from "../shared/StewardPickers.tsx";

export function StewardRuntimeProjectSection({
  steward,
  enabled,
}: {
  readonly steward: StewardRecord;
  readonly enabled: boolean;
}) {
  const rpc = useStewardRpcClient();
  const { hosts } = useBbHosts(enabled);
  const { projects } = useBbProjects(enabled);

  const [folderDraft, setFolderDraft] = useState(steward.folderName ?? "");
  const [savingMeta, setSavingMeta] = useState(false);
  const [savingRepo, setSavingRepo] = useState(false);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    setFolderDraft(steward.folderName ?? "");
  }, [steward.folderName]);

  const homeProject = steward.projectId
    ? projects.find((entry) => entry.id === steward.projectId) ?? null
    : null;
  const standardProjects = projects.filter((entry) => entry.kind === "standard");

  const handleBoundProjectChange = async (value: string) => {
    const nextBoundProjectId = value === "__none__" ? null : value;
    if (nextBoundProjectId === steward.boundProjectId || savingRepo) return;
    const prevBoundProjectId = steward.boundProjectId;
    setSavingRepo(true);
    optimisticPatchSteward(steward.id, { boundProjectId: nextBoundProjectId });
    try {
      const result = await rpc.call("updateSteward", {
        stewardId: steward.id,
        boundProjectId: nextBoundProjectId,
      });
      optimisticPatchSteward(steward.id, result.steward);
      invalidateStewardScopes(steward.id, ["stewards"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, { boundProjectId: prevBoundProjectId });
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not update bound repository",
      });
    } finally {
      setSavingRepo(false);
    }
  };

  const switchRuntime = async (patch: {
    hostId?: string | null;
    providerId?: string;
    model?: string;
    reasoningLevel?: string;
    serviceTier?: string | null;
    permissionMode?: StewardPermissionMode;
  }) => {
    if (switching) return;
    setSwitching(true);
    try {
      const result = await rpc.call("switchStewardRuntime", {
        stewardId: steward.id,
        ...patch,
      });
      optimisticPatchSteward(steward.id, result.steward);
      invalidateStewardScopes(steward.id, ["stewards", "chats", "home"]);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not switch steward runtime",
      });
    } finally {
      setSwitching(false);
    }
  };

  const handleModelChange = (next: ExperimentalProviderModelPickerValue) => {
    void switchRuntime({
      providerId: next.providerId,
      model: next.model,
      reasoningLevel: next.reasoningLevel,
      serviceTier: next.serviceTier ?? null,
    });
  };

  const handleFollowUpChange = async (next: StewardFollowUpMode) => {
    if (next === steward.followUpMode) return;
    const prev = steward.followUpMode;
    optimisticPatchSteward(steward.id, { followUpMode: next });
    try {
      await rpc.call("updateSteward", {
        stewardId: steward.id,
        followUpMode: next,
      });
      invalidateStewardScopes(steward.id, ["stewards"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, { followUpMode: prev });
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not update follow-up mode",
      });
    }
  };

  const handleSaveFolder = async () => {
    if (savingMeta) return;
    const normalized = folderDraft.trim() ? folderDraft.trim() : null;
    setSavingMeta(true);
    try {
      await rpc.call("updateSteward", {
        stewardId: steward.id,
        folderName: normalized,
      });
      optimisticPatchSteward(steward.id, { folderName: normalized });
      invalidateStewardScopes(steward.id, ["stewards"]);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not save folder name",
      });
    } finally {
      setSavingMeta(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label className="text-xs font-medium">Machine</Label>
        <StewardHostSelect
          hosts={hosts}
          value={steward.hostId}
          allowDefaultNull={false}
          disabled={switching}
          onChange={(nextHostId) => void switchRuntime({ hostId: nextHostId })}
        />
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs font-medium">Model &amp; permission</Label>
        <StewardRuntimePickers
          hostId={steward.hostId}
          value={toPickerValue(steward)}
          permissionMode={steward.permissionMode}
          onModelChange={handleModelChange}
          onPermissionChange={(next) => void switchRuntime({ permissionMode: next })}
          disabled={switching}
          align="start"
        />
      </div>

      <Separator />

      <div className="space-y-2">
        <div className="space-y-1.5">
          <Label htmlFor="steward-bound-repo-select" className="text-xs font-medium">
            Bound repository
          </Label>
          <Select
            value={steward.boundProjectId ?? "__none__"}
            disabled={savingRepo}
            onValueChange={(value) => void handleBoundProjectChange(value)}
          >
            <SelectTrigger id="steward-bound-repo-select">
              <SelectValue placeholder="None (personal tasks only)" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">None (personal tasks only)</SelectItem>
              {standardProjects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-[11px] text-muted-foreground">
            Used as the default Git repository when spawning visible worktree workers.
          </p>
        </div>

        <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
          <div className="font-medium text-foreground">
            Home: {homeProject ? homeProject.name : steward.projectId ?? "Personal project"}
          </div>
          <div className="text-muted-foreground">
            Personal Home project (hold: user) stores SOUL.md, MEMORY.md, and journals.
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="steward-followup-select" className="text-xs font-medium">
          Follow-up mode
        </Label>
        <Select
          value={steward.followUpMode}
          onValueChange={(value) => void handleFollowUpChange(value as StewardFollowUpMode)}
        >
          <SelectTrigger id="steward-followup-select">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="steer">Steer active turn</SelectItem>
            <SelectItem value="queue">Queue after turn</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="steward-folder-input" className="text-xs font-medium">
          Sidebar folder
        </Label>
        <div className="flex gap-1.5">
          <Input
            id="steward-folder-input"
            value={folderDraft}
            maxLength={64}
            placeholder="Ungrouped"
            onChange={(event) => setFolderDraft(event.target.value)}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={savingMeta}
            onClick={() => void handleSaveFolder()}
          >
            {savingMeta ? "Saving..." : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}
