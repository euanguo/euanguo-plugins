import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  experimental_showErrorToast,
  experimental_useProviders,
  useBbNavigate,
  useSdk,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  useBbHosts,
  useBbProjects,
  useStewardRpcClient,
  useStewardTemplates,
} from "../../hooks/use-steward-data.ts";
import { slugifyStewardName } from "../../lib/domain/memory.ts";
import {
  STEWARD_STARTER_TEAMS,
  STEWARD_TEMPLATES,
} from "../../lib/domain/templates.ts";
import {
  createDefaultSoulMarkdown,
  type BlueprintSynthesisResult,
  type ChannelDetail,
  type ChannelTopology,
  type StarterTeamTemplate,
  type StewardAvatarSpec,
  type StewardPermissionMode,
  type StewardTemplateSeed,
} from "../../lib/domain/types.ts";
import {
  useStewardI18n,
  type StewardMessageKey,
} from "../../lib/i18n/index.ts";
import { resolveTonePreset } from "../../lib/ui/avatar.ts";
import { normalizeStewardAvatarSpec } from "../../lib/ui/avatar-spec.ts";
import { attachWindowEscapeGuard } from "../../lib/ui/escape-guard.ts";
import { buildCandidateProviderOrder } from "../../lib/ui/provider-order.ts";
import { buildStewardSubPath } from "../../lib/ui/route.ts";
import { StewardHostSelect, StewardRuntimePickers } from "../shared/StewardPickers.tsx";
import { StewardAvatar } from "../ui/StewardAvatar.tsx";
import { StewardAvatarStudio } from "../ui/StewardAvatarStudio.tsx";

export interface NewStewardDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialTemplateId?: string | null;
  readonly initialExpandTemplates?: boolean;
  readonly onCreated?: (stewardId: string) => void;
  readonly onChannelCreated?: (channel: ChannelDetail) => void;
}

type CreateMode = "quick" | "team" | "custom";

interface TeamDeployFailure {
  readonly name: string;
  readonly message: string;
}

interface TeamDeployProgress {
  readonly teamId: string;
  readonly total: number;
  readonly completed: readonly string[];
  readonly failed: readonly TeamDeployFailure[];
  readonly currentName: string | null;
  readonly channelName: string | null;
  readonly channelError: string | null;
  readonly done: boolean;
}

const QUICK_EXAMPLE_KEYS: readonly StewardMessageKey[] = [
  "newSteward.quick.example1",
  "newSteward.quick.example2",
  "newSteward.quick.example3",
];

const TOPOLOGY_LABEL_KEYS: Record<ChannelTopology, StewardMessageKey> = {
  free: "newChannel.topology.free",
  sequential: "newChannel.topology.sequential",
  review: "newChannel.topology.review",
  debate: "newChannel.topology.debate",
};

interface TeamCreatedMember {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

interface TeamCreatedState {
  readonly members: Record<string, TeamCreatedMember>;
  channel: { readonly id: string; readonly name: string } | null;
}

function randomAvatarSeed(): string {
  return `steward-${Math.random().toString(36).slice(2, 8)}`;
}

function initialAvatarSpec(): StewardAvatarSpec {
  return { kind: "dotcraft", seed: randomAvatarSeed() };
}

export function NewStewardDialog({
  open,
  onOpenChange,
  initialTemplateId = null,
  initialExpandTemplates = false,
  onCreated,
  onChannelCreated,
}: NewStewardDialogProps) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const providerState = experimental_useProviders();
  const { hosts } = useBbHosts(open);
  const { projects } = useBbProjects(open);
  const { templates: remoteTemplates } = useStewardTemplates(open);
  const templates = remoteTemplates.length > 0 ? remoteTemplates : STEWARD_TEMPLATES;
  const templatesRef = useRef(templates);
  templatesRef.current = templates;
  const standardProjects = useMemo(
    () => projects.filter((project) => project.kind === "standard"),
    [projects],
  );
  const idPrefix = useId();

  const [mode, setMode] = useState<CreateMode>(
    initialTemplateId ? "custom" : initialExpandTemplates ? "team" : "quick",
  );
  const [starterTeams, setStarterTeams] =
    useState<readonly StarterTeamTemplate[]>(STEWARD_STARTER_TEAMS);
  const [createTeamChannel, setCreateTeamChannel] = useState(true);

  // Shared runtime state
  const [hostId, setHostId] = useState<string | null>(null);
  const [boundProjectId, setBoundProjectId] = useState<string | null>(null);
  const [modelValue, setModelValue] =
    useState<ExperimentalProviderModelPickerValue | null>(null);
  const [resolvingModel, setResolvingModel] = useState(false);
  const [modelRetryNonce, setModelRetryNonce] = useState(0);
  const [permissionMode, setPermissionMode] =
    useState<StewardPermissionMode>("auto");

  // Quick mode state
  const [quickPrompt, setQuickPrompt] = useState("");
  const [synthesizing, setSynthesizing] = useState(false);
  const [blueprint, setBlueprint] = useState<BlueprintSynthesisResult | null>(null);
  const [quickName, setQuickName] = useState("");
  const [quickRole, setQuickRole] = useState("");
  const [quickSoul, setQuickSoul] = useState("");
  const [quickAvatar, setQuickAvatar] = useState<StewardAvatarSpec>(initialAvatarSpec);
  const [quickScheduleEnabled, setQuickScheduleEnabled] = useState(true);
  const [quickStudioOpen, setQuickStudioOpen] = useState(false);

  // Team mode state
  const [deployingTeamId, setDeployingTeamId] = useState<string | null>(null);
  const [teamProgress, setTeamProgress] = useState<TeamDeployProgress | null>(null);

  // Custom mode state
  const [templateId, setTemplateId] = useState<string | null>(initialTemplateId);
  const [name, setName] = useState("");
  const [tagline, setTagline] = useState("");
  const [folderName, setFolderName] = useState("");
  const [avatar, setAvatar] = useState<StewardAvatarSpec>(initialAvatarSpec);
  const [soulMarkdown, setSoulMarkdown] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const dialogContentRef = useRef<HTMLDivElement | null>(null);
  const appliedInitialTemplateRef = useRef(false);
  const requestGenerationRef = useRef(0);
  const teamCreatedRef = useRef<Map<string, TeamCreatedState>>(new Map());

  const busy = submitting || deployingTeamId !== null;

  const primaryHostId = useMemo(
    () => hosts.find((host) => host.isPrimary)?.id ?? hosts[0]?.id ?? null,
    [hosts],
  );

  const candidateProviderIds = useMemo(
    () => buildCandidateProviderOrder(providerState.providers),
    [providerState.providers],
  );

  const selectedTemplate = useMemo(
    () => (templateId ? templates.find((tpl) => tpl.id === templateId) ?? null : null),
    [templateId, templates],
  );

  const applyTemplate = (tpl: StewardTemplateSeed | null) => {
    if (!tpl) {
      setTemplateId(null);
      return;
    }
    setTemplateId(tpl.id);
    setName(tpl.name);
    setTagline(tpl.tagline);
    setFolderName(tpl.folderName);
    setAvatar(tpl.avatar);
    setSoulMarkdown(tpl.soul);
  };
  const applyTemplateRef = useRef(applyTemplate);
  applyTemplateRef.current = applyTemplate;
  const primaryHostIdRef = useRef(primaryHostId);
  primaryHostIdRef.current = primaryHostId;

  // Reset form fields strictly on open transition so late provider/template loads never wipe user input.
  useEffect(() => {
    // Bump the generation on every open/close transition so in-flight blueprint
    // and other async requests from a previous session are ignored.
    requestGenerationRef.current += 1;
    if (!open) return;
    setMode(
      initialTemplateId ? "custom" : initialExpandTemplates ? "team" : "quick",
    );
    setHostId(primaryHostIdRef.current);
    setBoundProjectId(null);
    setPermissionMode("auto");
    setModelValue(null);
    setSubmitError(null);
    setStarterTeams(STEWARD_STARTER_TEAMS);
    setCreateTeamChannel(true);
    teamCreatedRef.current = new Map();

    setQuickPrompt("");
    setBlueprint(null);
    setQuickName("");
    setQuickRole("");
    setQuickSoul("");
    setQuickAvatar(initialAvatarSpec());
    setQuickScheduleEnabled(true);
    setQuickStudioOpen(false);
    setSynthesizing(false);

    setDeployingTeamId(null);
    setTeamProgress(null);

    appliedInitialTemplateRef.current = false;
    if (initialTemplateId) {
      const tpl = templatesRef.current.find((entry) => entry.id === initialTemplateId);
      if (tpl) {
        applyTemplateRef.current(tpl);
        appliedInitialTemplateRef.current = true;
        return;
      }
    }
    setTemplateId(null);
    setName("");
    setTagline("");
    setFolderName("");
    setAvatar(initialAvatarSpec());
    setSoulMarkdown("");
  }, [open, initialTemplateId, initialExpandTemplates]);

  // Load starter teams from RPC (fallback to bundled templates).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void rpc
      .call("listTemplates", {})
      .then((res) => {
        if (cancelled) return;
        if (res.starterTeams.length > 0) {
          setStarterTeams(res.starterTeams);
        }
      })
      .catch(() => {
        // Bundled starter teams remain available.
      });
    return () => {
      cancelled = true;
    };
  }, [open, rpc]);

  // Apply an initial template that finished loading after the dialog opened.
  useEffect(() => {
    if (!open || appliedInitialTemplateRef.current || !initialTemplateId) return;
    if (templates.length === 0) return;
    const tpl = templates.find((entry) => entry.id === initialTemplateId);
    if (!tpl) return;
    appliedInitialTemplateRef.current = true;
    setMode("custom");
    applyTemplateRef.current(tpl);
  }, [open, initialTemplateId, templates]);

  // Default to the real primary host once hosts load (avoids duplicate "Primary machine" option).
  useEffect(() => {
    if (!open || hostId !== null || !primaryHostId) return;
    setHostId(primaryHostId);
  }, [open, hostId, primaryHostId]);

  // Intercept Escape before BB's global "Back to app" handler when this dialog is open.
  useEffect(() => {
    if (!open) return;
    return attachWindowEscapeGuard(
      () => dialogContentRef.current,
      () => {
        if (!busy) {
          onOpenChange(false);
        }
      },
    );
  }, [open, busy, onOpenChange]);

  // Seed provider/model/reasoningLevel from the live catalog, falling back across all available providers.
  useEffect(() => {
    // modelRetryNonce is intentionally read here so clicking Retry re-runs this effect.
    void modelRetryNonce;
    if (!open || modelValue !== null) return;
    if (providerState.status === "loading" && candidateProviderIds.length === 0) return;

    let cancelled = false;
    const controller = new AbortController();
    setResolvingModel(true);

    const resolveFromCatalog = async () => {
      const tried = new Set<string>();
      const queue = [...candidateProviderIds];
      if (queue.length === 0) {
        queue.push("");
      }

      let fallbackProviderId: string | null = candidateProviderIds[0] ?? null;

      while (queue.length > 0 && !cancelled) {
        const currentProviderId = queue.shift() ?? "";
        if (tried.has(currentProviderId)) continue;
        tried.add(currentProviderId);

        const baseArgs = hostId
          ? { hostId, preferCached: true, signal: controller.signal }
          : { preferCached: true, signal: controller.signal };
        const args = currentProviderId
          ? { ...baseArgs, providerId: currentProviderId }
          : baseArgs;

        try {
          const res = await sdk.providers.models(args);
          if (cancelled) return;

          if (Array.isArray(res.providers)) {
            const hostOrder = buildCandidateProviderOrder(res.providers);
            if (!fallbackProviderId && hostOrder[0]) {
              fallbackProviderId = hostOrder[0];
            }
            for (const id of hostOrder) {
              if (!tried.has(id) && !queue.includes(id)) {
                queue.push(id);
              }
            }
          }

          const picked =
            res.models.find((entry) => entry.isDefault) ?? res.models[0] ?? null;
          if (picked) {
            const resolvedProviderId =
              picked.routeProviderId || currentProviderId || fallbackProviderId || "pi";
            const reasoningLevel =
              picked.defaultReasoningEffort ||
              picked.supportedReasoningEfforts[0]?.reasoningEffort ||
              "high";
            const defaultTier = picked.supportedServiceTiers?.[0]?.id;
            setModelValue({
              providerId: resolvedProviderId,
              model: picked.model || picked.id,
              reasoningLevel,
              ...(defaultTier ? { serviceTier: defaultTier } : {}),
            });
            setResolvingModel(false);
            return;
          }
        } catch {
          // Try next available provider in queue.
        }
      }

      if (!cancelled) {
        // Never hide the picker if any provider exists; let the user pick manually.
        if (fallbackProviderId) {
          setModelValue({
            providerId: fallbackProviderId,
            model: "",
            reasoningLevel: "high",
          });
        }
        setResolvingModel(false);
      }
    };

    void resolveFromCatalog();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    open,
    modelValue,
    candidateProviderIds,
    providerState.status,
    hostId,
    sdk,
    modelRetryNonce,
  ]);

  const requireRuntime = (): boolean => {
    if (!modelValue?.model.trim()) {
      setSubmitError(t("newSteward.error.modelRequired"));
      return false;
    }
    return true;
  };

  const handleSynthesize = async (promptOverride?: string) => {
    const prompt = (promptOverride ?? quickPrompt).trim();
    if (!prompt || synthesizing) return;
    const generation = requestGenerationRef.current;
    if (promptOverride !== undefined) setQuickPrompt(promptOverride);
    setSynthesizing(true);
    setSubmitError(null);
    try {
      const result = await rpc.call("synthesizeBlueprint", { prompt });
      if (generation !== requestGenerationRef.current) return;
      setBlueprint(result);
      setQuickName(result.name);
      setQuickRole(result.role);
      setQuickSoul(result.soulMarkdown);
      setQuickAvatar(
        normalizeStewardAvatarSpec(result.avatarSpec, {
          name: result.name,
          seed: result.slug,
        }),
      );
      setQuickScheduleEnabled(result.starterSchedules.length > 0);
      setQuickStudioOpen(false);
    } catch (error) {
      if (generation !== requestGenerationRef.current) return;
      experimental_showErrorToast({
        error,
        fallbackMessage: t("newSteward.error.blueprintFailed"),
      });
    } finally {
      if (generation === requestGenerationRef.current) {
        setSynthesizing(false);
      }
    }
  };

  const handleCreateQuick = async () => {
    const trimmedName = quickName.trim();
    if (!trimmedName) {
      setSubmitError(t("newSteward.error.nameRequired"));
      return;
    }
    if (!requireRuntime() || !modelValue) return;
    if (busy) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const avatarSpec = normalizeStewardAvatarSpec(quickAvatar, {
        name: trimmedName,
        seed: blueprint?.slug ?? trimmedName,
      });
      const created = await rpc.call("createSteward", {
        name: trimmedName,
        tagline: quickRole.trim(),
        folderName: null,
        avatarSpec,
        ...(quickSoul.trim() ? { soulMarkdown: quickSoul.trim() } : {}),
        hostId,
        boundProjectId,
        providerId: modelValue.providerId,
        model: modelValue.model,
        reasoningLevel: modelValue.reasoningLevel,
        serviceTier: modelValue.serviceTier ?? null,
        permissionMode,
        followUpMode: "steer",
      });

      if (blueprint && quickScheduleEnabled && blueprint.starterSchedules.length > 0) {
        for (const schedule of blueprint.starterSchedules) {
          try {
            await rpc.call("createSchedule", {
              stewardId: created.steward.id,
              kind: schedule.kind,
              name: schedule.name,
              prompt: schedule.prompt,
              cronExpr: schedule.cronExpr,
              timezone: schedule.timezone,
              runAt: schedule.runAt,
              quietWhenOk: schedule.quietWhenOk,
            });
          } catch (error) {
            experimental_showErrorToast({
              error,
              fallbackMessage: t("newSteward.error.scheduleFailed"),
            });
          }
        }
      }

      invalidateStewardScopes(created.steward.id, [
        "stewards",
        "chats",
        "home",
        "schedules",
      ]);
      onCreated?.(created.steward.id);
      onOpenChange(false);
      navigate.toPluginPanel("steward", {
        subPath: buildStewardSubPath({ slug: created.steward.slug }),
      });
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("newSteward.error.createFailed"),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateCustom = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setSubmitError(t("newSteward.error.nameRequired"));
      return;
    }
    if (!requireRuntime() || !modelValue) return;
    if (busy) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const trimmedSoul = soulMarkdown.trim();
      const created = await rpc.call("createSteward", {
        name: trimmedName,
        tagline: tagline.trim(),
        folderName: folderName.trim() ? folderName.trim() : null,
        avatarSpec: normalizeStewardAvatarSpec(avatar, { name: trimmedName }),
        ...(trimmedSoul
          ? { soulMarkdown: trimmedSoul }
          : selectedTemplate
            ? {}
            : {
                soulMarkdown: createDefaultSoulMarkdown(
                  trimmedName,
                  tagline.trim(),
                ),
              }),
        hostId,
        boundProjectId,
        providerId: modelValue.providerId,
        model: modelValue.model,
        reasoningLevel: modelValue.reasoningLevel,
        serviceTier: modelValue.serviceTier ?? null,
        permissionMode,
        followUpMode: "steer",
        ...(selectedTemplate ? { templateId: selectedTemplate.id } : {}),
      });
      invalidateStewardScopes(created.steward.id, ["stewards", "chats", "home"]);
      onCreated?.(created.steward.id);
      onOpenChange(false);
      navigate.toPluginPanel("steward", {
        subPath: buildStewardSubPath({ slug: created.steward.slug }),
      });
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("newSteward.error.createFailed"),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeployTeam = async (team: StarterTeamTemplate) => {
    if (busy) return;
    if (!requireRuntime() || !modelValue) return;
    setSubmitError(null);
    setDeployingTeamId(team.id);

    let teamState = teamCreatedRef.current.get(team.id);
    if (!teamState) {
      teamState = { members: {}, channel: null };
      teamCreatedRef.current.set(team.id, teamState);
    }

    const completed: string[] = [];
    const failed: TeamDeployFailure[] = [];
    const createdIds: string[] = [];
    let firstCreated: TeamCreatedMember | null = null;
    let currentName: string | null = null;
    let channelName: string | null = teamState.channel?.name ?? null;
    let channelError: string | null = null;

    const publishProgress = (done: boolean) => {
      setTeamProgress({
        teamId: team.id,
        total: team.members.length,
        completed: [...completed],
        failed: [...failed],
        currentName,
        channelName,
        channelError,
        done,
      });
    };

    publishProgress(false);

    try {
      for (const member of team.members) {
        const existingMember =
          teamState.members[member.key] ??
          Object.values(teamState.members).find(
            (entry) =>
              entry.name === member.name ||
              entry.slug === slugifyStewardName(member.name),
          );
        if (existingMember) {
          // Retrying a partially failed deployment must never recreate stewards
          // that already succeeded (and must not trigger duplicate slugs).
          completed.push(member.name);
          if (!createdIds.includes(existingMember.id)) {
            createdIds.push(existingMember.id);
          }
          if (!firstCreated) firstCreated = existingMember;
          publishProgress(false);
          continue;
        }

        currentName = member.name;
        publishProgress(false);
        try {
          const created = await rpc.call("createSteward", {
            name: member.name,
            tagline: member.tagline,
            folderName: member.folderName,
            avatarSpec: normalizeStewardAvatarSpec(member.avatar, {
              name: member.name,
              seed: member.key,
            }),
            soulMarkdown: member.soul,
            memoryMarkdown: member.memory,
            hostId,
            boundProjectId,
            providerId: modelValue.providerId,
            model: modelValue.model,
            reasoningLevel: modelValue.reasoningLevel,
            serviceTier: modelValue.serviceTier ?? null,
            permissionMode,
            followUpMode: "steer",
          });
          const entry: TeamCreatedMember = {
            id: created.steward.id,
            name: created.steward.name,
            slug: created.steward.slug,
          };
          teamState.members[member.key] = entry;
          createdIds.push(entry.id);
          if (!firstCreated) {
            firstCreated = entry;
          }
          completed.push(member.name);
          invalidateStewardScopes(created.steward.id, ["stewards", "chats", "home"]);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failed.push({ name: member.name, message });
          experimental_showErrorToast({
            error,
            fallbackMessage: t("newSteward.error.createFailed"),
          });
        }
        publishProgress(false);
      }

      currentName = null;
      if (createTeamChannel && createdIds.length > 0 && firstCreated) {
        if (teamState.channel) {
          channelName = teamState.channel.name;
          const memberInputs = team.members
            .map((member, index) => {
              const entry = teamState.members[member.key];
              return entry
                ? {
                    stewardId: entry.id,
                    roleLabel: member.roleLabel,
                    position: index,
                  }
                : null;
            })
            .filter(
              (
                entry,
              ): entry is {
                stewardId: string;
                roleLabel: string;
                position: number;
              } => entry !== null,
            );
          try {
            await rpc.call("updateChannel", {
              channelId: teamState.channel.id,
              leadStewardId: firstCreated.id,
              members: memberInputs,
            });
          } catch (error) {
            channelError = error instanceof Error ? error.message : String(error);
            experimental_showErrorToast({
              error,
              fallbackMessage: t("newSteward.team.channelFailed", {
                message: channelError,
              }),
            });
          }
        } else {
          let createdChannel: ChannelDetail | null = null;
          try {
            const channelRes = await rpc.call("createChannel", {
              name: team.channelName,
              description: team.channelDescription,
              topology: team.topology,
              leadStewardId: firstCreated.id,
              maxTurns: 6,
              memberStewardIds: createdIds,
            });
            teamState.channel = {
              id: channelRes.channel.id,
              name: channelRes.channel.name,
            };
            channelName = channelRes.channel.name;
            createdChannel = channelRes.channel;
          } catch (error) {
            channelError = error instanceof Error ? error.message : String(error);
            experimental_showErrorToast({
              error,
              fallbackMessage: t("newSteward.team.channelFailed", {
                message: channelError,
              }),
            });
          }
          if (createdChannel) {
            try {
              onChannelCreated?.(createdChannel);
            } catch {
              // Host callback errors must not be reported as channel creation failures.
            }
          }
        }
      }

      publishProgress(true);
      invalidateStewardScopes(undefined, ["stewards", "chats", "home", "channels"]);

      if (failed.length === 0 && !channelError) {
        if (firstCreated) {
          try {
            onCreated?.(firstCreated.id);
          } catch {
            // Host callback errors must not block closing the dialog.
          }
          onOpenChange(false);
          navigate.toPluginPanel("steward", {
            subPath: buildStewardSubPath({ slug: firstCreated.slug }),
          });
        }
      } else if (failed.length > 0) {
        setSubmitError(t("newSteward.team.partialFailureTitle"));
      }
    } finally {
      setDeployingTeamId(null);
    }
  };

  const activeAvatar = mode === "quick" ? quickAvatar : avatar;
  const tone = resolveTonePreset(activeAvatar.tone ?? activeAvatar.color);
  const canSubmitQuick =
    Boolean(quickName.trim()) &&
    modelValue !== null &&
    Boolean(modelValue.model.trim()) &&
    !busy &&
    !synthesizing;
  const canSubmitCustom =
    Boolean(name.trim()) &&
    modelValue !== null &&
    Boolean(modelValue.model.trim()) &&
    !busy;
  const slugPreview = slugifyStewardName(name.trim() || "steward");

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent
        ref={dialogContentRef}
        data-bb-plugin="steward"
        className="steward-control-surface flex max-h-[90dvh] max-w-xl flex-col overflow-hidden p-0"
      >
        <div className={cn("h-2 w-full shrink-0 bg-gradient-to-r", tone.bandClass)} />
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pt-3 pb-4">
          <DialogHeader>
            <DialogTitle>{t("newSteward.title")}</DialogTitle>
            <DialogDescription>{t("newSteward.description")}</DialogDescription>
          </DialogHeader>

          <Tabs
            value={mode}
            onValueChange={(value) => setMode(value as CreateMode)}
            className="space-y-3"
          >
            <TabsList className="steward-segmented grid h-auto min-h-9 w-full grid-cols-3">
              <TabsTrigger value="quick" className="gap-1.5 text-xs">
                <Icon name="steward-sparkles" className="size-3.5" aria-hidden="true" />
                {t("newSteward.tab.quick")}
              </TabsTrigger>
              <TabsTrigger value="team" className="gap-1.5 text-xs">
                <Icon name="steward-users" className="size-3.5" aria-hidden="true" />
                {t("newSteward.tab.team")}
              </TabsTrigger>
              <TabsTrigger value="custom" className="gap-1.5 text-xs">
                <Icon name="steward-sliders" className="size-3.5" aria-hidden="true" />
                {t("newSteward.tab.custom")}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="quick" className="mt-0 space-y-3">
              <div className="space-y-2">
                <Label htmlFor={`${idPrefix}-quick-prompt`}>
                  {t("newSteward.quick.promptLabel")}
                </Label>
                <Textarea
                  id={`${idPrefix}-quick-prompt`}
                  rows={3}
                  maxLength={2000}
                  className="resize-none sm:resize-y"
                  value={quickPrompt}
                  disabled={busy || synthesizing}
                  placeholder={t("newSteward.quick.promptPlaceholder")}
                  onChange={(event) => setQuickPrompt(event.target.value)}
                />
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_EXAMPLE_KEYS.map((key) => {
                    const sample = t(key);
                    return (
                      <Button
                        key={key}
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy || synthesizing}
                        className="h-auto max-w-full py-1 text-left text-[11px] text-muted-foreground whitespace-normal"
                        onClick={() => void handleSynthesize(sample)}
                      >
                        {sample}
                      </Button>
                    );
                  })}
                </div>
              </div>

              {blueprint ? (
                <Card className="border-primary/30 bg-muted/20">
                  <CardContent className="space-y-3 p-3.5">
                    <div className="flex items-start gap-3">
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={busy}
                        aria-label={t("newSteward.quick.avatarStudioHint")}
                        className="h-auto shrink-0 rounded-lg p-0"
                        onClick={() => setQuickStudioOpen((value) => !value)}
                      >
                        <StewardAvatar
                          name={quickName || blueprint.name}
                          seed={blueprint.slug}
                          avatar={quickAvatar}
                          size={56}
                          interactive
                          ariaLabel={t("newSteward.quick.avatarStudioHint")}
                        />
                      </Button>
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="space-y-1">
                          <Label
                            htmlFor={`${idPrefix}-quick-name`}
                            className="text-xs"
                          >
                            {t("newSteward.quick.nameLabel")}
                          </Label>
                          <Input
                            id={`${idPrefix}-quick-name`}
                            value={quickName}
                            maxLength={80}
                            disabled={busy}
                            onChange={(event) => setQuickName(event.target.value)}
                          />
                        </div>
                        <div className="space-y-1">
                          <Label
                            htmlFor={`${idPrefix}-quick-role`}
                            className="text-xs"
                          >
                            {t("newSteward.quick.roleLabel")}
                          </Label>
                          <Input
                            id={`${idPrefix}-quick-role`}
                            value={quickRole}
                            maxLength={240}
                            disabled={busy}
                            onChange={(event) => setQuickRole(event.target.value)}
                          />
                        </div>
                      </div>
                    </div>

                    <p className="text-[11px] leading-snug text-muted-foreground">
                      {t("newSteward.quick.editHint")}
                    </p>

                    {quickStudioOpen ? (
                      <StewardAvatarStudio
                        value={quickAvatar}
                        onChange={setQuickAvatar}
                        name={quickName || blueprint.name}
                        seed={blueprint.slug}
                        disabled={busy}
                      />
                    ) : null}

                    <div className="space-y-1">
                      <Label
                        htmlFor={`${idPrefix}-quick-soul`}
                        className="text-xs"
                      >
                        {t("newSteward.quick.soulLabel")}
                      </Label>
                      <Textarea
                        id={`${idPrefix}-quick-soul`}
                        rows={4}
                        className="text-xs leading-relaxed"
                        value={quickSoul}
                        disabled={busy}
                        onChange={(event) => setQuickSoul(event.target.value)}
                      />
                    </div>

                    {blueprint.starterSchedules.length > 0 ? (
                      <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2 text-xs">
                        <div className="min-w-0">
                          <p className="font-medium text-foreground">
                            {t("newSteward.quick.starterSchedule")}
                          </p>
                          <p className="truncate text-[11px] text-muted-foreground">
                            {t("newSteward.quick.starterScheduleHint", {
                              cron: blueprint.starterSchedules[0]?.cronExpr ?? "",
                            })}
                          </p>
                        </div>
                        <Switch
                          checked={quickScheduleEnabled}
                          disabled={busy}
                          onCheckedChange={setQuickScheduleEnabled}
                        />
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              ) : (
                <p className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
                  {t("newSteward.quick.emptyPrompt")}
                </p>
              )}
            </TabsContent>

            <TabsContent value="team" className="mt-0 space-y-3">
              <div className="space-y-2">
                <div>
                  <h3 className="text-xs font-semibold text-foreground">
                    {t("newSteward.team.templatesHeading")}
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    {t("newSteward.team.templatesHint")}
                  </p>
                </div>
                <div className="grid max-h-52 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
                  {templates.map((tpl) => {
                    const active = selectedTemplate?.id === tpl.id;
                    return (
                      <Button
                        key={tpl.id}
                        type="button"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          applyTemplate(tpl);
                          setMode("custom");
                        }}
                        className={cn(
                          "steward-card-hover h-auto w-full items-start justify-start gap-2 rounded-lg border p-2 text-left font-normal whitespace-normal",
                          active
                            ? "border-foreground bg-accent"
                            : "border-border bg-card",
                        )}
                      >
                        <StewardAvatar
                          name={tpl.name}
                          seed={tpl.id}
                          avatar={tpl.avatar}
                          size="sm"
                          motion="reduced"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-foreground">
                              {tpl.name}
                            </span>
                            <Badge variant="outline" className="shrink-0">
                              {tpl.folderName}
                            </Badge>
                          </div>
                          <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                            {tpl.tagline}
                          </p>
                          <span className="mt-1 block text-[10px] font-medium text-primary">
                            {t("newSteward.team.useTemplate")}
                          </span>
                        </div>
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/20 px-3 py-2">
                <Label
                  htmlFor={`${idPrefix}-team-channel`}
                  className="text-xs font-medium"
                >
                  {t("newSteward.team.createChannel")}
                </Label>
                <Switch
                  id={`${idPrefix}-team-channel`}
                  checked={createTeamChannel}
                  disabled={busy}
                  onCheckedChange={setCreateTeamChannel}
                />
              </div>

              <div className="space-y-2">
                <div>
                  <h3 className="text-xs font-semibold text-foreground">
                    {t("newSteward.team.teamsHeading")}
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    {t("newSteward.team.teamsHint")}
                  </p>
                </div>

                {starterTeams.map((team) => {
                  const progress =
                    teamProgress?.teamId === team.id ? teamProgress : null;
                  const isDeploying = deployingTeamId === team.id;
                  const doneCount = progress?.completed.length ?? 0;
                  return (
                    <Card key={team.id} className="steward-card-hover">
                      <CardContent className="space-y-2.5 p-3.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <h4 className="text-sm font-semibold text-foreground">
                                {team.name}
                              </h4>
                              <Pill variant="outline" size="sm">
                                {t("newSteward.team.teamChannelLabel", {
                                  name: team.channelName,
                                })}
                              </Pill>
                              <Pill variant="outline" size="sm">
                                {t(TOPOLOGY_LABEL_KEYS[team.topology])}
                              </Pill>
                            </div>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {team.tagline}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            className="shrink-0 gap-1.5 text-xs"
                            disabled={busy || !modelValue?.model.trim()}
                            onClick={() => void handleDeployTeam(team)}
                          >
                            <Icon
                              name="steward-users"
                              className="size-3.5"
                              aria-hidden="true"
                            />
                            {isDeploying
                              ? t("newSteward.team.hiringTeam")
                              : t("newSteward.team.hireTeam")}
                          </Button>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {team.members.map((member) => (
                            <div
                              key={member.key}
                              className="flex items-center gap-2 rounded-md border border-border/70 bg-muted/20 px-2 py-1"
                            >
                              <StewardAvatar
                                name={member.name}
                                seed={member.key}
                                avatar={member.avatar}
                                size="xs"
                                motion="reduced"
                              />
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-foreground">
                                  {member.name}
                                </p>
                                <p className="text-[10px] text-muted-foreground">
                                  {member.roleLabel}
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>

                        {progress ? (
                          <div className="space-y-2 rounded-md border border-border bg-background p-2.5">
                            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                              <span className="font-medium text-foreground">
                                {t("newSteward.team.memberProgress")}
                              </span>
                              <span className="tabular-nums">
                                {doneCount}/{progress.total}
                              </span>
                            </div>
                            <div className="space-y-1">
                              {team.members.map((member) => {
                                const created = progress.completed.includes(member.name);
                                const failure = progress.failed.find(
                                  (entry) => entry.name === member.name,
                                );
                                const creating =
                                  !progress.done &&
                                  !created &&
                                  !failure &&
                                  progress.currentName === member.name;
                                return (
                                  <div
                                    key={member.key}
                                    className="flex items-center gap-2 text-[11px]"
                                  >
                                    {created ? (
                                      <Icon
                                        name="Check"
                                        className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                                        aria-hidden="true"
                                      />
                                    ) : failure ? (
                                      <Icon
                                        name="AlertCircle"
                                        className="size-3.5 shrink-0 text-destructive"
                                        aria-hidden="true"
                                      />
                                    ) : creating ? (
                                      <Icon
                                        name="Loading"
                                        className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <Icon
                                        name="Circle"
                                        className="size-3.5 shrink-0 text-muted-foreground/60"
                                        aria-hidden="true"
                                      />
                                    )}
                                    <span className="min-w-0 flex-1 truncate text-foreground">
                                      {member.name}
                                    </span>
                                    <span className="min-w-0 max-w-[55%] truncate text-muted-foreground">
                                      {created
                                        ? t("newSteward.team.memberCreated")
                                        : failure
                                          ? t("newSteward.team.memberFailed", {
                                              message: failure.message,
                                            })
                                          : creating
                                            ? t("newSteward.team.memberCreating")
                                            : t("newSteward.team.memberPending")}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>

                            {progress.channelName ? (
                              <p className="text-[11px] text-muted-foreground">
                                {t("newSteward.team.channelCreated", {
                                  name: progress.channelName,
                                })}
                              </p>
                            ) : null}
                            {progress.channelError ? (
                              <p className="text-[11px] text-destructive-text">
                                {t("newSteward.team.channelFailed", {
                                  message: progress.channelError,
                                })}
                              </p>
                            ) : null}

                            {progress.done &&
                            (progress.failed.length > 0 || progress.channelError) ? (
                              <Alert variant="destructive" className="p-2.5">
                                <AlertTitle className="text-xs">
                                  {progress.failed.length > 0
                                    ? t("newSteward.team.partialFailureTitle")
                                    : t("newSteward.team.channelFailed", {
                                        message: progress.channelError ?? "",
                                      })}
                                </AlertTitle>
                                <AlertDescription className="space-y-1 text-[11px]">
                                  {progress.failed.length > 0 ? (
                                    <p>
                                      {t("newSteward.team.partialFailureBody", {
                                        created: progress.completed.length,
                                        failed: progress.failed.length,
                                      })}
                                    </p>
                                  ) : null}
                                  {progress.failed.map((entry) => (
                                    <p key={entry.name} className="break-words">
                                      {t("newSteward.team.memberFailed", {
                                        message: `${entry.name} · ${entry.message}`,
                                      })}
                                    </p>
                                  ))}
                                </AlertDescription>
                              </Alert>
                            ) : null}
                          </div>
                        ) : null}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            </TabsContent>

            <TabsContent value="custom" className="mt-0 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor={`${idPrefix}-custom-template`} className="text-xs">
                    {t("newSteward.custom.templateLabel")}
                  </Label>
                  <Select
                    value={templateId ?? "__none__"}
                    disabled={busy}
                    onValueChange={(value) => {
                      if (value === "__none__") {
                        applyTemplate(null);
                        setSoulMarkdown("");
                        return;
                      }
                      const tpl = templates.find((entry) => entry.id === value) ?? null;
                      applyTemplate(tpl);
                    }}
                  >
                    <SelectTrigger id={`${idPrefix}-custom-template`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">
                        {t("newSteward.custom.templateNone")}
                      </SelectItem>
                      {templates.map((tpl) => (
                        <SelectItem key={tpl.id} value={tpl.id}>
                          {tpl.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${idPrefix}-custom-folder`} className="text-xs">
                    {t("newSteward.custom.folderLabel")}
                  </Label>
                  <Input
                    id={`${idPrefix}-custom-folder`}
                    value={folderName}
                    maxLength={64}
                    disabled={busy}
                    placeholder={t("newSteward.custom.folderPlaceholder")}
                    onChange={(event) => setFolderName(event.target.value)}
                  />
                </div>
              </div>

              <StewardAvatarStudio
                value={avatar}
                onChange={setAvatar}
                name={name || "Steward"}
                seed={slugPreview}
                disabled={busy}
              />

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor={`${idPrefix}-custom-name`} className="text-xs">
                    {t("newSteward.custom.nameLabel")}
                  </Label>
                  <Input
                    id={`${idPrefix}-custom-name`}
                    value={name}
                    maxLength={80}
                    disabled={busy}
                    onChange={(event) => setName(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${idPrefix}-custom-slug`} className="text-xs">
                    {t("newSteward.custom.slugLabel")}
                  </Label>
                  <Input
                    id={`${idPrefix}-custom-slug`}
                    value={slugPreview}
                    readOnly
                    disabled={busy}
                    className="text-muted-foreground"
                  />
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t("newSteward.custom.slugHint")}
              </p>

              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-custom-tagline`} className="text-xs">
                  {t("newSteward.custom.descriptionLabel")}
                </Label>
                <Input
                  id={`${idPrefix}-custom-tagline`}
                  value={tagline}
                  maxLength={240}
                  disabled={busy}
                  onChange={(event) => setTagline(event.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-custom-soul`} className="text-xs">
                  {t("newSteward.custom.soulLabel")}
                </Label>
                <Textarea
                  id={`${idPrefix}-custom-soul`}
                  rows={5}
                  value={soulMarkdown}
                  disabled={busy}
                  placeholder={t("newSteward.custom.soulPlaceholder")}
                  className="text-xs leading-relaxed"
                  onChange={(event) => setSoulMarkdown(event.target.value)}
                />
              </div>
            </TabsContent>
          </Tabs>

          <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                {t("newSteward.runtime.heading")}
              </span>
              <span className="text-xs text-muted-foreground">
                {t("newSteward.runtime.homeHint")}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StewardHostSelect
                hosts={hosts}
                value={hostId}
                onChange={(nextHostId) => {
                  setHostId(nextHostId);
                  setModelValue(null);
                }}
                allowDefaultNull={hosts.length === 0}
                disabled={busy}
                className="w-40"
              />
              {modelValue ? (
                <StewardRuntimePickers
                  hostId={hostId}
                  value={modelValue}
                  permissionMode={permissionMode}
                  onModelChange={setModelValue}
                  onPermissionChange={setPermissionMode}
                  disabled={busy}
                  align="start"
                />
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {resolvingModel || providerState.status === "loading"
                      ? t("newSteward.runtime.loadingModels")
                      : t("newSteward.runtime.noModels")}
                  </span>
                  {!resolvingModel && providerState.status !== "loading" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setModelRetryNonce((n) => n + 1)}
                    >
                      {t("newSteward.runtime.retry")}
                    </Button>
                  ) : null}
                </div>
              )}
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor={`${idPrefix}-repo`}
                className="text-xs font-medium"
              >
                {t("newSteward.runtime.repoLabel")}
              </Label>
              <Select
                value={boundProjectId ?? "__none__"}
                disabled={busy}
                onValueChange={(value) =>
                  setBoundProjectId(value === "__none__" ? null : value)
                }
              >
                <SelectTrigger id={`${idPrefix}-repo`}>
                  <SelectValue placeholder={t("newSteward.runtime.repoNone")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">
                    {t("newSteward.runtime.repoNone")}
                  </SelectItem>
                  {standardProjects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {submitError ? (
            <p role="alert" className="text-xs text-destructive-text">
              {submitError}
            </p>
          ) : null}
        </div>

        <DialogFooter className="shrink-0 border-t border-border bg-background px-5 py-3">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {t("common.cancel")}
          </Button>
          {mode === "quick" ? (
            blueprint ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={synthesizing || busy || !quickPrompt.trim()}
                  onClick={() => void handleSynthesize()}
                >
                  <Icon name="RotateCcw" className="size-3.5" aria-hidden="true" />
                  {t("newSteward.quick.regenerate")}
                </Button>
                <Button
                  type="button"
                  variant="default"
                  disabled={!canSubmitQuick}
                  onClick={() => void handleCreateQuick()}
                >
                  {submitting ? t("common.creating") : t("newSteward.quick.confirm")}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="default"
                disabled={synthesizing || !quickPrompt.trim()}
                onClick={() => void handleSynthesize()}
              >
                <Icon name="steward-sparkles" className="size-3.5" aria-hidden="true" />
                {synthesizing
                  ? t("common.loading")
                  : t("newSteward.quick.generate")}
              </Button>
            )
          ) : null}
          {mode === "custom" ? (
            <Button
              type="button"
              variant="default"
              disabled={!canSubmitCustom}
              onClick={() => void handleCreateCustom()}
            >
              {submitting ? t("common.creating") : t("common.create")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
