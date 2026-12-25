import { useMemo, useState } from "react";
import {
  experimental_showErrorToast,
  experimental_usePluginId,
  useBbContext,
  type ExperimentalCodeFenceRendererProps,
  type PluginMessageDirectiveProps,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import {
  invalidateStewardScopes,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import {
  parseStewardCardDirective,
  parseStewardCardFence,
} from "../../lib/domain/card.ts";
import type { StewardCardPayload } from "../../lib/domain/types.ts";
import {
  isValidScheduleOffer,
  parseScheduleOfferFromObject,
  type ParsedScheduleOffer,
} from "../../lib/ui/file-and-schedule.ts";
import {
  setPendingInspectorIntent,
  type StewardSettingsSubpage,
} from "../../lib/ui/panel-tabs.ts";
import { parseStewardSubPath } from "../../lib/ui/route.ts";

interface CardTargetMeta {
  readonly stewardId?: string;
  readonly stewardSlug?: string;
  readonly scheduleOffer: ParsedScheduleOffer | null;
}

function parseCardTargetMeta(
  rawCode?: string,
  attributes?: Readonly<Record<string, string>>,
): CardTargetMeta {
  if (rawCode) {
    try {
      const parsed: unknown = JSON.parse(rawCode);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        return {
          stewardId: typeof obj.stewardId === "string" && obj.stewardId.trim() ? obj.stewardId.trim() : undefined,
          stewardSlug: typeof obj.stewardSlug === "string" && obj.stewardSlug.trim() ? obj.stewardSlug.trim() : undefined,
          scheduleOffer: parseScheduleOfferFromObject(obj),
        };
      }
    } catch {
      return { scheduleOffer: null };
    }
  }
  if (attributes) {
    return {
      stewardId: attributes.stewardId?.trim() || undefined,
      stewardSlug: attributes.stewardSlug?.trim() || undefined,
      scheduleOffer: parseScheduleOfferFromObject(attributes),
    };
  }
  return { scheduleOffer: null };
}

function StewardCardView({
  card,
  meta,
}: {
  readonly card: StewardCardPayload;
  readonly meta: CardTargetMeta;
}) {
  const bbContext = useBbContext();
  const pluginId = experimental_usePluginId();
  const navigate = useStewardNavigate();
  const rpc = useStewardRpcClient();
  const { stewards } = useStewardsList();
  const [enabling, setEnabling] = useState(false);
  const [enabled, setEnabled] = useState(false);

  const kind = (card.kind ?? "").toLowerCase();
  const insideStewardPanel =
    bbContext.experimental_pluginPanel?.pluginId === pluginId &&
    bbContext.experimental_pluginPanel?.path === "steward";
  const currentRouteSlug = useMemo(() => {
    if (!insideStewardPanel) return null;
    return (
      parseStewardSubPath(bbContext.experimental_pluginPanel?.subPath).slug ??
      null
    );
  }, [insideStewardPanel, bbContext.experimental_pluginPanel?.subPath]);

  const resolvedSteward = useMemo(() => {
    if (meta.stewardId) {
      return stewards.find((entry) => entry.steward.id === meta.stewardId)?.steward ?? null;
    }
    if (meta.stewardSlug) {
      return stewards.find((entry) => entry.steward.slug === meta.stewardSlug)?.steward ?? null;
    }
    if (insideStewardPanel && currentRouteSlug) {
      return stewards.find((entry) => entry.steward.slug === currentRouteSlug)?.steward ?? null;
    }
    return null;
  }, [meta.stewardId, meta.stewardSlug, insideStewardPanel, currentRouteSlug, stewards]);

  const targetStewardId = resolvedSteward?.id ?? meta.stewardId;
  const targetSlug = resolvedSteward?.slug ?? meta.stewardSlug ?? null;

  const openPanelDeepLink = (input: {
    readonly itemUid?: string | null;
    readonly openSettings?: StewardSettingsSubpage | null;
  }) => {
    if (!targetStewardId && !targetSlug) return;
    setPendingInspectorIntent({
      ...(targetStewardId ? { stewardId: targetStewardId } : {}),
      ...(targetSlug ? { stewardSlug: targetSlug } : {}),
      itemUid: input.itemUid ?? null,
      openSettings: input.openSettings ?? null,
    });
    if (!targetSlug) return;
    if (!insideStewardPanel || currentRouteSlug !== targetSlug) {
      navigate.toSteward(targetSlug);
    }
  };

  if (kind === "item-chip" && card.itemUid) {
    const targetUid = card.itemUid;
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="my-1 gap-1.5"
        disabled={!targetSlug}
        onClick={() => openPanelDeepLink({ itemUid: targetUid })}
      >
        <Icon name="ListTodo" className="size-3.5" aria-hidden="true" />
        <span className="max-w-64 truncate">{card.title}</span>
        {card.status ? <Badge variant="secondary">{card.status}</Badge> : null}
      </Button>
    );
  }

  const offer = meta.scheduleOffer;
  const offerValid = isValidScheduleOffer(offer);
  const canEnableSchedule = Boolean(resolvedSteward) && offerValid;

  const handleEnableSchedule = async () => {
    if (!resolvedSteward || !offer || !offerValid || enabling || enabled) return;
    setEnabling(true);
    try {
      await rpc.call("createSchedule", {
        stewardId: resolvedSteward.id,
        kind: offer.kind,
        name: card.title,
        prompt: offer.prompt ?? card.summary ?? card.title,
        cronExpr: offer.cronExpr ?? null,
        runAt: offer.runAt ?? null,
        eventSpec: offer.eventSpec ?? null,
        enabled: true,
      });
      setEnabled(true);
      invalidateStewardScopes(resolvedSteward.id, ["schedules"]);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not enable schedule",
      });
    } finally {
      setEnabling(false);
    }
  };

  return (
    <Card className="my-2">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Icon
              name={
                kind === "schedule-offer"
                  ? "Clock"
                  : kind === "memory-updated"
                    ? "FileText"
                    : "Star"
              }
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <CardTitle className="truncate text-sm font-medium">{card.title}</CardTitle>
          </div>
          {card.status ? <Badge variant="secondary">{card.status}</Badge> : null}
        </div>
        {card.kind ? <CardDescription>{card.kind}</CardDescription> : null}
      </CardHeader>
      <CardContent className="space-y-2.5 pt-0">
        {card.summary ? (
          <p className="whitespace-pre-wrap text-sm text-muted-foreground">{card.summary}</p>
        ) : null}

        <div className="flex flex-wrap items-center gap-1.5">
          {kind === "schedule-offer" ? (
            <Button
              type="button"
              variant={enabled ? "secondary" : "default"}
              size="sm"
              disabled={enabling || enabled || !canEnableSchedule}
              onClick={() => void handleEnableSchedule()}
            >
              <Icon
                name={enabled ? "Check" : "Clock"}
                className="size-3.5"
                aria-hidden="true"
              />
              <span>
                {enabled
                  ? "Enabled ✓"
                  : enabling
                    ? "Enabling..."
                    : !resolvedSteward
                      ? "Open in Steward to enable"
                      : !offerValid
                        ? "Incomplete schedule offer"
                        : "Enable schedule"}
              </span>
            </Button>
          ) : null}

          {kind === "memory-updated" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!targetSlug}
              onClick={() => openPanelDeepLink({ openSettings: "soul-memory" })}
            >
              <Icon name="FileText" className="size-3.5" aria-hidden="true" />
              <span>Open Memory</span>
            </Button>
          ) : null}

          {card.itemUid && kind !== "item-chip" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!targetSlug}
              onClick={() => openPanelDeepLink({ itemUid: card.itemUid })}
            >
              <span>Open item</span>
            </Button>
          ) : null}

          {card.actions.map((action) => (
            <Pill
              key={action.id}
              variant={action.style === "destructive" ? "destructive" : "outline"}
              size="sm"
            >
              {action.label}
            </Pill>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

export function StewardCardFenceShell({
  code,
  status,
  Original,
}: ExperimentalCodeFenceRendererProps) {
  if (status === "streaming") {
    return <Original />;
  }
  const parsed = parseStewardCardFence(code);
  if (!parsed) {
    return <Original />;
  }
  return <StewardCardView card={parsed} meta={parseCardTargetMeta(code)} />;
}

export function StewardCardDirectiveShell({
  attributes,
  source,
}: PluginMessageDirectiveProps) {
  const parsed = parseStewardCardDirective(attributes);
  if (!parsed) {
    return <span className="text-xs text-muted-foreground">{source}</span>;
  }
  return <StewardCardView card={parsed} meta={parseCardTargetMeta(undefined, attributes)} />;
}
