import {
  deriveAvatarColor,
  deriveAvatarSymbol,
} from "../lib/domain/avatar.ts";
import { isValidQuietHoursTime } from "../lib/domain/settings.ts";
import {
  STEWARD_LOCALES,
  type GlobalInboxFilter,
  type GlobalInboxItem,
  type GlobalInboxResponse,
  type GlobalScheduleItem,
  type StewardItemState,
  type StewardLocale,
  type StewardSettings,
} from "../lib/domain/types.ts";
import type { StewardStore } from "./db.ts";
import { stewardInvalid } from "./rpc-errors.ts";

export interface StewardSettingsServiceDeps {
  readonly store: StewardStore;
  readonly now?: () => number;
}

const INBOX_FILTER_STATES: Record<GlobalInboxFilter, readonly StewardItemState[]> = {
  needs_you: ["needs_you"],
  active: ["planned", "working", "waiting"],
  closed: ["done", "canceled"],
};

export function createStewardSettingsService(deps: StewardSettingsServiceDeps) {
  const now = deps.now ?? (() => Date.now());

  const getSettings = (): StewardSettings => deps.store.getSettings();

  const updateSettings = (patch: {
    readonly locale?: StewardLocale;
    readonly globalPaused?: boolean;
    readonly quietHoursStart?: string | null;
    readonly quietHoursEnd?: string | null;
    readonly defaultHostId?: string | null;
  }): StewardSettings => {
    if (patch.locale !== undefined) {
      if (!(STEWARD_LOCALES as readonly string[]).includes(patch.locale)) {
        throw stewardInvalid(`Unsupported locale "${String(patch.locale)}".`);
      }
    }
    const normalizeQuietTime = (
      value: string | null | undefined,
      field: string,
    ): string | null | undefined => {
      if (value === undefined) return undefined;
      if (value === null) return null;
      const trimmed = value.trim();
      if (!isValidQuietHoursTime(trimmed)) {
        throw stewardInvalid(`${field} must be in "HH:MM" 24-hour format or null.`);
      }
      return trimmed;
    };
    const quietHoursStart = normalizeQuietTime(patch.quietHoursStart, "quietHoursStart");
    const quietHoursEnd = normalizeQuietTime(patch.quietHoursEnd, "quietHoursEnd");
    let defaultHostId: string | null | undefined;
    if (patch.defaultHostId !== undefined) {
      if (patch.defaultHostId === null) {
        defaultHostId = null;
      } else {
        const trimmed = patch.defaultHostId.trim();
        if (!trimmed || trimmed.length > 120) {
          throw stewardInvalid("defaultHostId must be a non-empty host id or null.");
        }
        defaultHostId = trimmed;
      }
    }
    const current = deps.store.getSettings();
    const nextQuietStart =
      quietHoursStart !== undefined ? quietHoursStart : current.quietHoursStart;
    const nextQuietEnd =
      quietHoursEnd !== undefined ? quietHoursEnd : current.quietHoursEnd;
    if ((nextQuietStart === null) !== (nextQuietEnd === null)) {
      throw stewardInvalid(
        "quietHoursStart and quietHoursEnd must both be set to HH:MM or both be null.",
      );
    }
    return deps.store.updateSettings({
      ...(patch.locale !== undefined ? { locale: patch.locale } : {}),
      ...(patch.globalPaused !== undefined ? { globalPaused: patch.globalPaused } : {}),
      ...(quietHoursStart !== undefined ? { quietHoursStart } : {}),
      ...(quietHoursEnd !== undefined ? { quietHoursEnd } : {}),
      ...(defaultHostId !== undefined ? { defaultHostId } : {}),
    });
  };

  const getGlobalInbox = (args: {
    readonly filter?: GlobalInboxFilter;
    readonly stewardId?: string;
    readonly query?: string;
    readonly channelId?: string;
    readonly limit?: number;
  }): GlobalInboxResponse => {
    const filter = args.filter;
    if (filter && !(filter in INBOX_FILTER_STATES)) {
      throw stewardInvalid(`Unsupported inbox filter "${String(filter)}".`);
    }
    const limit = Math.min(200, Math.max(1, Math.floor(args.limit ?? 100)));
    const states = filter ? INBOX_FILTER_STATES[filter] : undefined;
    const items = deps.store.listAllItems({
      ...(args.stewardId ? { stewardId: args.stewardId } : {}),
      ...(states ? { states } : {}),
      ...(args.query ? { query: args.query } : {}),
      ...(args.channelId ? { channelId: args.channelId } : {}),
      limit,
    });
    const stewards = new Map(deps.store.listStewards().map((steward) => [steward.id, steward]));
    const enriched: GlobalInboxItem[] = [];
    for (const item of items) {
      const steward = stewards.get(item.stewardId);
      if (!steward) continue;
      enriched.push({
        ...item,
        stewardName: steward.name,
        stewardSlug: steward.slug,
        stewardAvatar: steward.avatar,
        stewardAvatarSymbol: deriveAvatarSymbol(steward.avatar),
        stewardAvatarColor: deriveAvatarColor(steward.avatar),
      });
    }
    const counts = deps.store.getGlobalInboxCounts();
    return {
      items: enriched,
      needsYouCount: counts.needsYouCount,
      activeCount: counts.activeCount,
      closedCount: counts.closedCount,
      unseenTotal: counts.unseenTotal,
    };
  };

  const listAllSchedules = (): GlobalScheduleItem[] => {
    const stewards = new Map(deps.store.listStewards().map((steward) => [steward.id, steward]));
    const schedules = deps.store.listAllSchedules();
    const enriched: GlobalScheduleItem[] = [];
    for (const schedule of schedules) {
      const steward = stewards.get(schedule.stewardId);
      if (!steward) continue;
      enriched.push({
        ...schedule,
        stewardName: steward.name,
        stewardSlug: steward.slug,
        stewardAvatar: steward.avatar,
        stewardAvatarSymbol: deriveAvatarSymbol(steward.avatar),
        stewardAvatarColor: deriveAvatarColor(steward.avatar),
      });
    }
    return enriched;
  };

  return {
    now,
    getSettings,
    updateSettings,
    getGlobalInbox,
    listAllSchedules,
  };
}

export type StewardSettingsService = ReturnType<typeof createStewardSettingsService>;
