import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import { useProvidersCatalog } from "../../hooks/use-concierge-data.ts";
import { SOUL_TEMPLATES } from "../../lib/domain/soul-templates.ts";
import type {
  AgentSectionDto,
  AutonomyLevel,
} from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_DIALOG } from "../ui/overlay-layers.ts";

const AUTO_VALUE = "__auto__";

export function NewAgentDialog({
  open,
  onOpenChange,
  sections,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sections: readonly AgentSectionDto[];
  onCreated: (agentId: string) => void;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const { providers } = useProvidersCatalog();

  const [templateId, setTemplateId] = useState(SOUL_TEMPLATES[0]?.id ?? "chief-concierge");
  const tpl =
    SOUL_TEMPLATES.find((item) => item.id === templateId) ?? SOUL_TEMPLATES[0];

  const [name, setName] = useState(tpl?.name[locale] ?? "Concierge");
  const [roleTitle, setRoleTitle] = useState(tpl?.roleTitle[locale] ?? "");
  const [emoji, setEmoji] = useState(tpl?.avatarEmoji ?? "🧭");
  const [autonomy, setAutonomy] = useState<AutonomyLevel>(
    tpl?.defaultAutonomy ?? "L1",
  );
  const [sectionId, setSectionId] = useState<string>(
    sections[0]?.id ?? AUTO_VALUE,
  );
  const [providerId, setProviderId] = useState<string>(AUTO_VALUE);
  const [model, setModel] = useState<string>(AUTO_VALUE);
  const [instructions, setInstructions] = useState(
    tpl?.instructions[locale] ?? "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const selected =
      SOUL_TEMPLATES.find((item) => item.id === templateId) ?? SOUL_TEMPLATES[0];
    if (!selected) return;
    setName(selected.name[locale]);
    setRoleTitle(selected.roleTitle[locale]);
    setEmoji(selected.avatarEmoji);
    setAutonomy(selected.defaultAutonomy);
    setInstructions(selected.instructions[locale]);
  }, [templateId, locale, open]);

  const activeProvider = providers.find((p) => p.id === providerId);
  const modelOptions = activeProvider?.models ?? [];

  async function handleCreate() {
    if (!name.trim() || !instructions.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await rpc.call("createAgent", {
        name: name.trim(),
        roleTitle: roleTitle.trim() || name.trim(),
        avatarEmoji: emoji.trim() || "🧭",
        avatarColor: tpl?.avatarColor ?? "#4f6d7a",
        sectionId: sectionId === AUTO_VALUE ? null : sectionId,
        autonomyLevel: autonomy,
        frontDeskProvider: providerId === AUTO_VALUE ? null : providerId,
        frontDeskModel:
          providerId === AUTO_VALUE || model === AUTO_VALUE ? null : model,
        instructions: instructions.trim(),
        templateId,
      });
      onOpenChange(false);
      onCreated(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-bb-plugin="concierge"
        className={`${Z_DIALOG} max-w-lg`}
      >
        <DialogHeader>
          <DialogTitle>{t("newAgent")}</DialogTitle>
          <DialogDescription>
            {locale === "zh"
              ? "从模板快速生成或定制个人助理，支持全部 BB Provider。"
              : "Start from a persona template or customize any BB provider."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{locale === "zh" ? "模板" : "Template"}</Label>
              <Select value={templateId} onValueChange={setTemplateId}>
                <SelectTrigger data-bb-plugin="concierge">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="concierge">
                  {SOUL_TEMPLATES.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.avatarEmoji} {item.name[locale]}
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

          <div className="grid grid-cols-[64px_1fr] gap-3">
            <div className="space-y-1.5">
              <Label>{locale === "zh" ? "头像" : "Icon"}</Label>
              <Input
                value={emoji}
                maxLength={8}
                onChange={(e) => setEmoji(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{locale === "zh" ? "助理名称" : "Name"}</Label>
              <Input
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>{locale === "zh" ? "职责定位" : "Role"}</Label>
            <Input
              value={roleTitle}
              maxLength={120}
              onChange={(e) => setRoleTitle(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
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

            <div className="space-y-1.5">
              <Label>Provider</Label>
              <Select
                value={providerId}
                onValueChange={(v) => {
                  setProviderId(v);
                  setModel(AUTO_VALUE);
                }}
              >
                <SelectTrigger data-bb-plugin="concierge">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="concierge">
                  <SelectItem value={AUTO_VALUE}>
                    {locale === "zh" ? "跟随全局默认" : "Global Default"}
                  </SelectItem>
                  {providers.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.displayName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>{locale === "zh" ? "模型" : "Model"}</Label>
              <Select
                value={model}
                onValueChange={setModel}
                disabled={providerId === AUTO_VALUE || modelOptions.length === 0}
              >
                <SelectTrigger data-bb-plugin="concierge">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="concierge">
                  <SelectItem value={AUTO_VALUE}>
                    {locale === "zh" ? "默认模型" : "Default Model"}
                  </SelectItem>
                  {modelOptions.map((m) => (
                    <SelectItem key={m.id} value={m.model}>
                      {m.displayName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>{t("soulTitle")}</Label>
            <Textarea
              rows={4}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </div>

          {error ? (
            <p className="text-xs text-destructive-text" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {t("cancel")}
          </Button>
          <Button
            type="button"
            disabled={busy || !name.trim() || !instructions.trim()}
            onClick={() => void handleCreate()}
          >
            {busy ? t("saving") : t("create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
