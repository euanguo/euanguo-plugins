import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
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
import {
  useAsyncAction,
  useConciergeWorkspace,
  useEffectiveHosts,
  useKeyedAsyncAction,
  useProvidersCatalog,
} from "../../hooks/index.ts";
import { defaultBotAvatarForTemplate } from "../../lib/domain/avatar.ts";
import { isHostOnline } from "../../lib/domain/machines.ts";
import { SOUL_TEMPLATES } from "../../lib/domain/soul-templates.ts";
import type {
  AgentBlueprintDto,
  AgentSectionDto,
  AutonomyLevel,
  AvatarConfigDto,
  TeamPackDto,
} from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { AvatarPicker } from "../ui/avatar-picker.tsx";
import { ConciergeAvatar } from "../ui/concierge-avatar.tsx";
import {
  type ConciergeModelSelection,
  ConciergeModelSelector,
  formatModelFallbackSummary,
} from "../ui/concierge-model-selector.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_DIALOG } from "../ui/overlay-layers.ts";

const AUTO_VALUE = "__auto__";

const QUICK_HIRE_EXAMPLES_ZH = [
  "每天早上 8 点帮我汇总 AI 与科技动态，提炼 3 条核心结论",
  "担任工程架构参谋，帮我做设计对比与破坏性风险检查",
  "整理我的日程安排与待回复邮件草稿，严禁自动外发",
];

const QUICK_HIRE_EXAMPLES_EN = [
  "Summarize AI & tech news every morning at 8 AM into 3 takeaways",
  "Act as my engineering advisor for architecture tradeoff reviews",
  "Organize calendar prep and draft inbox replies without sending",
];

export function NewAgentDialog({
  open,
  onOpenChange,
  sections,
  onCreated,
  onChannelCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sections: readonly AgentSectionDto[];
  onCreated: (agentId: string) => void;
  onChannelCreated?: (channelId: string) => void;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const { data: workspace } = useConciergeWorkspace();
  const hosts = useEffectiveHosts(workspace?.hosts);
  const [hostId, setHostId] = useState<string>(AUTO_VALUE);
  const { providers: scopedProviders } = useProvidersCatalog(
    hostId === AUTO_VALUE ? null : hostId,
  );

  const [modeTab, setModeTab] = useState<"quick" | "team" | "custom">("quick");

  // Quick Hire state
  const [quickPrompt, setQuickPrompt] = useState("");
  const [blueprint, setBlueprint] = useState<AgentBlueprintDto | null>(null);
  const [quickAvatar, setQuickAvatar] = useState<AvatarConfigDto>(() =>
    defaultBotAvatarForTemplate("chief-concierge"),
  );
  const [quickName, setQuickName] = useState("");
  const [quickRole, setQuickRole] = useState("");
  const [quickAutonomy, setQuickAutonomy] = useState<AutonomyLevel>("L1");
  const [quickInstructions, setQuickInstructions] = useState("");
  const [enableSuggestedRoutine, setEnableSuggestedRoutine] = useState(true);
  const [quickAvatarOpen, setQuickAvatarOpen] = useState(false);

  // Ready-Made Teams state
  const [teamPacks, setTeamPacks] = useState<TeamPackDto[]>([]);
  const [createTeamChannel, setCreateTeamChannel] = useState(true);

  // Custom Setup state
  const [templateId, setTemplateId] = useState(
    SOUL_TEMPLATES[0]?.id ?? "chief-concierge",
  );
  const tpl =
    SOUL_TEMPLATES.find((item) => item.id === templateId) ?? SOUL_TEMPLATES[0];

  const [name, setName] = useState(tpl?.name[locale] ?? "Concierge");
  const [roleTitle, setRoleTitle] = useState(tpl?.roleTitle[locale] ?? "");
  const [customAvatar, setCustomAvatar] = useState<AvatarConfigDto>(
    tpl?.avatarConfig ?? defaultBotAvatarForTemplate("chief-concierge"),
  );
  const [customAvatarOpen, setCustomAvatarOpen] = useState(false);
  const [autonomy, setAutonomy] = useState<AutonomyLevel>(
    tpl?.defaultAutonomy ?? "L1",
  );
  const [sectionId, setSectionId] = useState<string>(
    sections[0]?.id ?? AUTO_VALUE,
  );
  const [modelSelection, setModelSelection] = useState<ConciergeModelSelection>(
    {
      providerId: null,
      model: null,
      reasoning: null,
    },
  );
  const [instructions, setInstructions] = useState(
    tpl?.instructions[locale] ?? "",
  );

  const {
    busy: drafting,
    error: draftError,
    clearError: clearDraftError,
    run: runDraft,
  } = useAsyncAction();
  const {
    busy: submitting,
    error: submitError,
    clearError: clearSubmitError,
    run: runSubmit,
  } = useAsyncAction();
  const {
    busyKey: hiringPackId,
    anyBusy: hiringAnyPack,
    error: packError,
    clearError: clearPackError,
    run: runPack,
  } = useKeyedAsyncAction<string>();
  const busy = submitting || hiringAnyPack;
  const error = submitError ?? packError ?? draftError;

  useEffect(() => {
    if (!open) return;
    clearDraftError();
    clearSubmitError();
    clearPackError();
    setBlueprint(null);
    setQuickPrompt("");
    setQuickAvatarOpen(false);
    setCustomAvatarOpen(false);
    setHostId(workspace?.settings.defaultHostId ?? AUTO_VALUE);
    const selected =
      SOUL_TEMPLATES.find((item) => item.id === templateId) ?? SOUL_TEMPLATES[0];
    if (selected) {
      setName(selected.name[locale]);
      setRoleTitle(selected.roleTitle[locale]);
      setCustomAvatar(selected.avatarConfig);
      setAutonomy(selected.defaultAutonomy);
      setInstructions(selected.instructions[locale]);
    }
    void rpc
      .call("listTeamPacks", {})
      .then((res) => setTeamPacks(res.packs))
      .catch(() => {});
  }, [
    templateId,
    locale,
    open,
    rpc,
    workspace?.settings.defaultHostId,
    clearDraftError,
    clearSubmitError,
    clearPackError,
  ]);

  async function handleGenerateDraft(seedPrompt?: string) {
    const promptToUse = (seedPrompt ?? quickPrompt).trim();
    if (!promptToUse) return;
    if (seedPrompt) setQuickPrompt(seedPrompt);
    clearSubmitError();
    clearPackError();
    await runDraft(() => rpc.call("previewQuickHire", { prompt: promptToUse }), {
      silentToast: true,
      onSuccess: (draft) => {
        setBlueprint(draft);
        setQuickName(draft.name);
        setQuickRole(draft.roleTitle);
        setQuickAutonomy(draft.autonomyLevel);
        setQuickAvatar(draft.avatarConfig);
        setQuickInstructions(draft.instructions);
        setEnableSuggestedRoutine(Boolean(draft.suggestedRoutine));
      },
    });
  }

  async function handleHireQuick() {
    if (!blueprint || !quickName.trim() || !quickInstructions.trim() || busy) {
      return;
    }
    clearDraftError();
    clearPackError();
    await runSubmit(
      () =>
        rpc.call("createAgent", {
          name: quickName.trim(),
          roleTitle: quickRole.trim() || quickName.trim(),
          avatarEmoji: "🧭",
          avatarColor:
            quickAvatar.kind === "bot" ? quickAvatar.color : "#3b82f6",
          avatarConfig: quickAvatar,
          sectionId: sectionId === AUTO_VALUE ? null : sectionId,
          hostId: hostId === AUTO_VALUE ? null : hostId,
          autonomyLevel: quickAutonomy,
          frontDeskProvider: modelSelection.providerId,
          frontDeskModel: modelSelection.model,
          frontDeskReasoning: modelSelection.reasoning,
          preferredChatMode: "native",
          instructions: quickInstructions.trim(),
          starterMemories: blueprint.starterMemories,
          suggestedRoutine:
            enableSuggestedRoutine && blueprint.suggestedRoutine
              ? blueprint.suggestedRoutine
              : null,
        }),
      {
        fallbackMessage: "Failed to hire assistant",
        onSuccess: (created) => {
          onOpenChange(false);
          onCreated(created.id);
        },
      },
    );
  }

  async function handleHirePack(packId: string) {
    if (busy) return;
    clearDraftError();
    clearSubmitError();
    await runPack(
      packId,
      () =>
        rpc.call("hireTeamPack", {
          packId,
          createChannel: createTeamChannel,
          sectionId: sectionId === AUTO_VALUE ? null : sectionId,
        }),
      {
        fallbackMessage: "Failed to hire team pack",
        onSuccess: (res) => {
          onOpenChange(false);
          if (res.channel && onChannelCreated) {
            onChannelCreated(res.channel.id);
          } else if (res.agents[0]) {
            onCreated(res.agents[0].id);
          }
        },
      },
    );
  }

  async function handleCreateCustom() {
    if (!name.trim() || !instructions.trim() || busy) return;
    clearDraftError();
    clearPackError();
    await runSubmit(
      () =>
        rpc.call("createAgent", {
          name: name.trim(),
          roleTitle: roleTitle.trim() || name.trim(),
          avatarEmoji: customAvatar.kind === "emoji" ? customAvatar.emoji : "🧭",
          avatarColor:
            customAvatar.kind === "bot"
              ? customAvatar.color
              : customAvatar.kind === "emoji"
                ? customAvatar.color
                : "#3b82f6",
          avatarConfig: customAvatar,
          sectionId: sectionId === AUTO_VALUE ? null : sectionId,
          hostId: hostId === AUTO_VALUE ? null : hostId,
          autonomyLevel: autonomy,
          frontDeskProvider: modelSelection.providerId,
          frontDeskModel: modelSelection.model,
          frontDeskReasoning: modelSelection.reasoning,
          preferredChatMode: "native",
          instructions: instructions.trim(),
          templateId,
        }),
      {
        fallbackMessage: "Failed to create assistant",
        onSuccess: (created) => {
          onOpenChange(false);
          onCreated(created.id);
        },
      },
    );
  }

  const examples =
    locale === "zh" ? QUICK_HIRE_EXAMPLES_ZH : QUICK_HIRE_EXAMPLES_EN;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-bb-plugin="concierge"
        className={`${Z_DIALOG} concierge-control-surface max-w-xl`}
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("newAgent")}</DialogTitle>
          <DialogDescription>
            {locale === "zh"
              ? "支持一句话智能建助理、整支幕僚班底一键上岗，或进入完整 Avatar 工坊自定义。"
              : "Hire with a single sentence, deploy a ready-made squad, or customize everything."}
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={modeTab}
          onValueChange={(v) => setModeTab(v as "quick" | "team" | "custom")}
          className="flex min-h-0 flex-col"
        >
          <TabsList className="grid h-auto min-h-9 w-full shrink-0 grid-cols-3">
            <TabsTrigger value="quick" className="gap-1.5 text-xs">
              <Icon name="concierge-sparkles" className="size-3.5" />
              {t("quickHireTab")}
            </TabsTrigger>
            <TabsTrigger value="team" className="gap-1.5 text-xs">
              <Icon name="concierge-users" className="size-3.5" />
              {t("teamPacksTab")}
            </TabsTrigger>
            <TabsTrigger value="custom" className="gap-1.5 text-xs">
              <Icon name="concierge-sliders" className="size-3.5" />
              {t("customAgentTab")}
            </TabsTrigger>
          </TabsList>

          <TabsContent
            value="quick"
            className="max-h-[60dvh] space-y-3 overflow-y-auto py-3 pr-1"
          >
            <div className="space-y-2">
              <Textarea
                rows={3}
                className="resize-none sm:resize-y"
                value={quickPrompt}
                placeholder={t("quickHirePlaceholder")}
                onChange={(e) => setQuickPrompt(e.target.value)}
              />
              <div className="flex flex-wrap gap-1.5">
                {examples.map((sample) => (
                  <Button
                    key={sample}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-auto max-w-full py-1 text-left text-[11px] text-muted-foreground whitespace-normal"
                    onClick={() => void handleGenerateDraft(sample)}
                  >
                    {sample}
                  </Button>
                ))}
              </div>
            </div>

            {blueprint ? (
              <Card className="border-primary/30 bg-muted/20">
                <CardContent className="space-y-3 p-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <ConciergeAvatar config={quickAvatar} size="lg" live />
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Input
                            value={quickName}
                            maxLength={60}
                            className="h-8 w-44 text-sm font-semibold"
                            onChange={(e) => setQuickName(e.target.value)}
                          />
                          <Select
                            value={quickAutonomy}
                            onValueChange={(v) =>
                              setQuickAutonomy(v as AutonomyLevel)
                            }
                          >
                            <SelectTrigger
                              data-bb-plugin="concierge"
                              className="h-8 w-24 text-xs"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent data-bb-plugin="concierge">
                              <SelectItem value="L0">L0</SelectItem>
                              <SelectItem value="L1">L1</SelectItem>
                              <SelectItem value="L2">L2</SelectItem>
                              <SelectItem value="L3">L3</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <Input
                          value={quickRole}
                          maxLength={120}
                          className="h-7 text-xs text-muted-foreground"
                          onChange={(e) => setQuickRole(e.target.value)}
                        />
                      </div>
                    </div>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 shrink-0 text-xs"
                      onClick={() => setQuickAvatarOpen((v) => !v)}
                    >
                      {t("avatarStudioTitle")}
                    </Button>
                  </div>

                  {quickAvatarOpen ? (
                    <AvatarPicker
                      value={quickAvatar}
                      onChange={setQuickAvatar}
                    />
                  ) : null}

                  <div className="space-y-1">
                    <Label className="text-xs">{t("soulTitle")}</Label>
                    <Textarea
                      rows={3}
                      className="text-xs leading-relaxed"
                      value={quickInstructions}
                      onChange={(e) => setQuickInstructions(e.target.value)}
                    />
                  </div>

                  {blueprint.suggestedRoutine ? (
                    <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2 text-xs">
                      <div className="min-w-0">
                        <p className="font-medium">
                          ⏰ {blueprint.suggestedRoutine.title}
                        </p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          Cron: {blueprint.suggestedRoutine.cron}
                        </p>
                      </div>
                      <Switch
                        checked={enableSuggestedRoutine}
                        onCheckedChange={setEnableSuggestedRoutine}
                      />
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            ) : null}
          </TabsContent>

          <TabsContent
            value="team"
            className="max-h-[60dvh] space-y-3 overflow-y-auto py-3 pr-1"
          >
            <div className="flex items-center justify-between rounded-md border border-border bg-muted/20 px-3 py-2">
              <Label className="text-xs">{t("teamCreateChannelLabel")}</Label>
              <Switch
                checked={createTeamChannel}
                onCheckedChange={setCreateTeamChannel}
              />
            </div>

            <div className="space-y-2.5">
              {teamPacks.map((pack) => (
                <Card key={pack.id}>
                  <CardContent className="space-y-2.5 p-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="text-sm font-semibold">{pack.name}</h3>
                          <Pill variant="outline" size="sm">
                            #{pack.channelName}
                          </Pill>
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {pack.tagline}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        disabled={Boolean(hiringPackId) || busy}
                        onClick={() => void handleHirePack(pack.id)}
                      >
                        {hiringPackId === pack.id
                          ? t("saving")
                          : t("teamHireBtn")}
                      </Button>
                    </div>

                    <div className="flex flex-wrap gap-2 pt-0.5">
                      {pack.members.map((m) => (
                        <div
                          key={m.name}
                          className="flex items-center gap-2 rounded-md border border-border/70 bg-muted/20 px-2 py-1"
                        >
                          <ConciergeAvatar
                            config={m.avatarConfig}
                            size="xs"
                            live={false}
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-medium">{m.name}</p>
                            <p className="text-[10px] text-muted-foreground">
                              {m.autonomyLevel} · {m.roleTitle}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </TabsContent>

          <TabsContent
            value="custom"
            className="max-h-[60dvh] space-y-3 overflow-y-auto py-3 pr-1"
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "模板" : "Template"}</Label>
                <Select value={templateId} onValueChange={setTemplateId}>
                  <SelectTrigger data-bb-plugin="concierge">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="concierge">
                    {SOUL_TEMPLATES.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.name[locale]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "分组" : "Group"}</Label>
                <Select value={sectionId} onValueChange={setSectionId}>
                  <SelectTrigger data-bb-plugin="concierge">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="concierge">
                    <SelectItem value={AUTO_VALUE}>
                      {locale === "zh" ? "未分组" : "Ungrouped"}
                    </SelectItem>
                    {sections.map((sec) => (
                      <SelectItem key={sec.id} value={sec.id}>
                        {sec.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-2.5">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <ConciergeAvatar config={customAvatar} size="md" live />
                <div className="min-w-0 flex-1 space-y-1">
                  <Label className="text-xs">
                    {locale === "zh" ? "助理名称" : "Assistant Name"}
                  </Label>
                  <Input
                    value={name}
                    maxLength={60}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 text-xs"
                onClick={() => setCustomAvatarOpen((v) => !v)}
              >
                {t("avatarStudioTitle")}
              </Button>
            </div>

            {customAvatarOpen ? (
              <AvatarPicker value={customAvatar} onChange={setCustomAvatar} />
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "职责定位" : "Role"}</Label>
                <Input
                  value={roleTitle}
                  maxLength={120}
                  onChange={(e) => setRoleTitle(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "自主等级" : "Autonomy"}</Label>
                <Select
                  value={autonomy}
                  onValueChange={(v) => setAutonomy(v as AutonomyLevel)}
                >
                  <SelectTrigger data-bb-plugin="concierge">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="concierge">
                    <SelectItem value="L0">L0 · Observe</SelectItem>
                    <SelectItem value="L1">L1 · Propose</SelectItem>
                    <SelectItem value="L2">L2 · Bounded</SelectItem>
                    <SelectItem value="L3">L3 · Approved</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>{t("machineLabel")}</Label>
              <Select value={hostId} onValueChange={setHostId}>
                <SelectTrigger data-bb-plugin="concierge">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="concierge">
                  <SelectItem value={AUTO_VALUE}>{t("machineAuto")}</SelectItem>
                  {hosts.map((host) => {
                    const online = isHostOnline(host);
                    return (
                      <SelectItem key={host.id} value={host.id}>
                        <span className="inline-flex items-center gap-1.5">
                          {host.icon ? (
                            <Icon
                              name={host.icon}
                              className="size-3.5 shrink-0 text-muted-foreground"
                            />
                          ) : null}
                          <span>
                            {host.name} · {online ? host.routeLabel : "offline"}
                          </span>
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>{t("frontDeskModelLabel")}</Label>
              <ConciergeModelSelector
                value={modelSelection}
                hostId={hostId === AUTO_VALUE ? null : hostId}
                providers={scopedProviders}
                costGuardedProviders={workspace?.settings.costGuardedProviders}
                autoLabel={locale === "zh" ? "跟随全局默认" : "Global Default"}
                fallbackSummary={formatModelFallbackSummary(
                  workspace?.settings.defaultFrontDeskProvider,
                  workspace?.settings.defaultFrontDeskModel,
                )}
                fullWidth
                align="start"
                onChange={setModelSelection}
              />
            </div>

            <div className="space-y-1.5">
              <Label>{t("soulTitle")}</Label>
              <Textarea
                rows={4}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
              />
            </div>
          </TabsContent>
        </Tabs>

        {error ? (
          <p className="text-xs text-destructive-text" role="alert">
            {error}
          </p>
        ) : null}

        <DialogFooter className="shrink-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            {t("cancel")}
          </Button>
          {modeTab === "quick" && !blueprint ? (
            <Button
              type="button"
              disabled={drafting || !quickPrompt.trim()}
              onClick={() => void handleGenerateDraft()}
            >
              <Icon name="concierge-sparkles" className="mr-1.5 size-3.5" />
              {t("quickHireGenerate")}
            </Button>
          ) : null}
          {modeTab === "quick" && blueprint ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={drafting || !quickPrompt.trim()}
                onClick={() => void handleGenerateDraft()}
              >
                <Icon name="RotateCcw" className="mr-1.5 size-3.5" />
                {locale === "zh" ? "重新生成" : "Regenerate"}
              </Button>
              <Button
                type="button"
                disabled={busy || !quickName.trim() || !quickInstructions.trim()}
                onClick={() => void handleHireQuick()}
              >
                <span className="mr-1.5 rounded bg-background/20 px-1.5 py-0.5 text-[10px] font-semibold tracking-tight">
                  {quickAutonomy}
                </span>
                {busy ? t("saving") : t("quickHireConfirm")}
              </Button>
            </>
          ) : modeTab === "custom" ? (
            <Button
              type="button"
              disabled={busy || !name.trim() || !instructions.trim()}
              onClick={() => void handleCreateCustom()}
            >
              {busy ? t("saving") : t("create")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
