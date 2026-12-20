import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { EmptyState } from "@bb-ui/empty-state";
import { Input } from "@bb-ui/input";
import { Switch } from "@bb-ui/switch";
import type { SeatProfile } from "../../lib/bb-policy.ts";
import { profileMatchesProvider } from "../../hooks/catalog-logic.ts";
import type { BelayActionState } from "../../hooks/use-belay-data.ts";
import { ProviderModelPicker, type CatalogProviderView } from "../ui/catalog-pickers.tsx";

/** Blind-review seat profile editor bound to BB's live provider/model catalog. */

export function ProfilesEditor({
  profiles,
  providers,
  actions,
}: {
  readonly profiles: readonly SeatProfile[];
  readonly providers: readonly CatalogProviderView[];
  readonly actions: BelayActionState;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [edits, setEdits] = useState<Readonly<Record<string, SeatProfile>>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const activeId = selectedId ?? profiles[0]?.id ?? null;
  const draft =
    activeId === null
      ? null
      : (edits[activeId] ?? profiles.find((profile) => profile.id === activeId) ?? null);

  if (profiles.length === 0) {
    return <EmptyState message="还没有盲审席位画像：内置席位会在服务端首次启动时写入配置。" />;
  }

  const update = (patch: Partial<SeatProfile>) => {
    if (!draft) return;
    setEdits({ ...edits, [draft.id]: { ...draft, ...patch } });
  };

  const save = async () => {
    if (!draft) return;
    setNotice(null);
    const saved = await actions.upsertProfile(draft);
    if (saved) setNotice(`已保存席位 ${saved.profile.label}`);
  };

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 @min-[44rem]:grid-cols-[13rem_minmax(0,1fr)]">
      <ul className="grid min-w-0 grid-cols-2 gap-1.5 @min-[44rem]:block @min-[44rem]:space-y-1">
        {profiles.map((profile) => (
          <li key={profile.id} className="min-w-0">
            <Card
              role="button"
              tabIndex={0}
              aria-pressed={activeId === profile.id}
              onClick={() => {
                setSelectedId(profile.id);
                setNotice(null);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                setSelectedId(profile.id);
                setNotice(null);
              }}
              className={`min-w-0 cursor-pointer px-2.5 py-2 ${
                activeId === profile.id ? "border-primary ring-1 ring-primary/30" : "hover:border-primary/50"
              }`}
            >
              <span className="flex w-full min-w-0 items-center justify-between gap-1">
                <span className="truncate text-left text-xs font-medium">{profile.label}</span>
                {profile.enabled ? null : <Badge variant="outline">禁用</Badge>}
              </span>
              <span className="block w-full truncate text-left font-mono text-[11px] text-subtle-foreground">
                {profile.providerId}:{profile.model}
              </span>
            </Card>
          </li>
        ))}
      </ul>

      {draft ? (
        <div className="min-w-0 space-y-2.5 rounded-lg border border-border p-3">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-foreground">{draft.label}</p>
              <p className="truncate font-mono text-[11px] text-muted-foreground">{draft.id}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-[11px] text-muted-foreground">启用席位</span>
              <Switch
                checked={draft.enabled}
                aria-label="启用席位"
                onCheckedChange={(checked) => update({ enabled: checked })}
              />
            </div>
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-2 @min-[32rem]:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <span className="block text-[11px] text-muted-foreground">席位名称</span>
              <Input
                value={draft.label}
                aria-label="席位名称"
                onChange={(event) => update({ label: event.target.value })}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <span className="block text-[11px] text-muted-foreground">Seat Key</span>
              <Input
                value={draft.seatKey}
                aria-label="Seat Key"
                onChange={(event) => update({ seatKey: event.target.value })}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <span className="block text-[11px] text-muted-foreground">异构家族标识（可选）</span>
              <Input
                value={draft.vendorFamily ?? ""}
                aria-label="异构家族标识"
                placeholder="例如 primary / secondary"
                onChange={(event) =>
                  update({
                    ...(event.target.value.trim()
                      ? { vendorFamily: event.target.value.trim() }
                      : { vendorFamily: undefined }),
                  })
                }
              />
            </div>
          </div>

          <div className="min-w-0 space-y-1">
            <span className="block text-[11px] text-muted-foreground">职责说明</span>
            <Input
              value={draft.description}
              aria-label="职责说明"
              onChange={(event) => update({ description: event.target.value })}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-xs font-medium text-foreground">模型与服务商（实时目录）</p>
              {providers.length > 0 && !profileMatchesProvider(draft, providers) ? (
                <Badge
                  variant="outline"
                  className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                >
                  当前机器未匹配
                </Badge>
              ) : null}
            </div>
            <ProviderModelPicker
              providers={providers}
              value={{
                providerId: draft.providerId,
                model: draft.model,
                ...(draft.reasoningLevel ? { reasoningLevel: draft.reasoningLevel } : {}),
              }}
              onChange={(next) =>
                update({
                  providerId: next.providerId,
                  model: next.model || "auto",
                  ...(next.reasoningLevel ? { reasoningLevel: next.reasoningLevel } : { reasoningLevel: undefined }),
                })
              }
            />
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button type="button" size="sm" disabled={actions.pending !== null} onClick={() => void save()}>
              保存席位
            </Button>
            {notice ? <span className="text-xs text-emerald-700 dark:text-emerald-300">{notice}</span> : null}
            {actions.error ? <span className="text-xs text-destructive">{actions.error}</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
