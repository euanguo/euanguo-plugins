import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { DataSourceDto, DataSourceKind } from "../../lib/schemas/concierge.ts";
import type { ConciergeService } from "../service.ts";
import type { ConciergeStore } from "../store.ts";
import { preflightCalendar, syncCalendar } from "./calendar.ts";
import { preflightEmail, syncEmail } from "./email.ts";
import {
  preflightLocalVault,
  preflightNotion,
  syncLocalVault,
  syncNotion,
} from "./knowledge.ts";
import { preflightMcpCli, syncMcpCli } from "./mcp-cli.ts";
import { preflightRss, syncRss } from "./rss.ts";
import type {
  SourceCursorState,
  SourcePreflightResult,
  SourceSyncResult,
} from "./types.ts";

export function createSourceManager(args: {
  readonly bb: BbPluginApi;
  readonly store: ConciergeStore;
  readonly service: ConciergeService;
}) {
  const { bb, store, service } = args;

  async function preflightTarget(
    kind: DataSourceKind,
    target: string,
  ): Promise<SourcePreflightResult> {
    switch (kind) {
      case "rss":
        return preflightRss(target);
      case "calendar":
        return preflightCalendar(target);
      case "email":
        return preflightEmail(target);
      case "local_vault":
        return preflightLocalVault(target);
      case "notion":
        return preflightNotion(target);
      case "mcp_cli":
        return preflightMcpCli(target);
    }
  }

  async function runSourcePreflight(sourceId: string): Promise<DataSourceDto> {
    const source = store.getDataSource(sourceId);
    if (!source) {
      throw new Error(`Data source not found: ${sourceId}`);
    }
    const res = await preflightTarget(source.kind, source.target);
    const updated = store.updateDataSourceSyncState(source.id, {
      preflightStatus: res.status,
      preflightMessage: res.message,
    });
    service.publishAll();
    return updated;
  }

  async function executeAdapterSync(
    source: DataSourceDto,
    cursor: SourceCursorState,
  ): Promise<SourceSyncResult> {
    switch (source.kind) {
      case "rss":
        return syncRss(source, cursor);
      case "calendar":
        return syncCalendar(source, cursor);
      case "email":
        return syncEmail(source, cursor);
      case "local_vault":
        return syncLocalVault(source, cursor);
      case "notion":
        return syncNotion(source, cursor);
      case "mcp_cli":
        return syncMcpCli(source, cursor);
    }
  }

  async function syncDataSource(sourceId: string): Promise<{
    source: DataSourceDto;
    syncedCount: number;
    auditNote: string | null;
  }> {
    const source = store.getDataSource(sourceId);
    if (!source) {
      throw new Error(`Data source not found: ${sourceId}`);
    }

    const cursorRow = store.getSourceCursor(source.id);
    const cursorState: SourceCursorState = {
      cursor: cursorRow?.cursor ?? null,
      etag: cursorRow?.etag ?? null,
      lastModified: cursorRow?.lastModified ?? null,
      seen: cursorRow?.seen ?? [],
    };

    try {
      const result = await executeAdapterSync(source, cursorState);
      for (const item of result.items) {
        store.upsertBriefingItem({
          sourceId: source.id,
          sourceKind: source.kind,
          agentId: source.agentId,
          horizon: item.horizon,
          dedupeKey: item.dedupeKey,
          title: item.title,
          summary: item.summary,
          sourceUrl: item.sourceUrl ?? null,
          draftReply: item.draftReply ?? null,
          actions: item.actions ?? [],
        });
      }

      store.saveSourceCursor(source.id, {
        cursor: result.cursor !== undefined ? result.cursor : cursorState.cursor,
        etag: result.etag !== undefined ? result.etag : cursorState.etag,
        lastModified:
          result.lastModified !== undefined
            ? result.lastModified
            : cursorState.lastModified,
        seen: result.seen ?? cursorState.seen,
      });

      const updated = store.updateDataSourceSyncState(source.id, {
        preflightStatus: "passed",
        preflightMessage: result.auditNote ?? source.preflightMessage,
        lastSyncAt: Date.now(),
        lastError: null,
      });
      service.publishAll();
      return {
        source: updated,
        syncedCount: result.items.length,
        auditNote: result.auditNote ?? null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      store.updateDataSourceSyncState(source.id, {
        lastError: msg,
      });
      service.publishAll();
      throw err;
    }
  }

  async function syncAllEnabledSources(): Promise<{
    syncedSources: number;
    syncedItems: number;
  }> {
    const sources = store.listDataSources().filter((s) => s.enabled);
    let syncedSources = 0;
    let syncedItems = 0;
    for (const src of sources) {
      try {
        const res = await syncDataSource(src.id);
        syncedSources += 1;
        syncedItems += res.syncedCount;
      } catch {
        // Error recorded per source in last_error
      }
    }
    return { syncedSources, syncedItems };
  }

  async function syncDueDataSources(nowMs = Date.now()): Promise<number> {
    if (store.getGlobalSettings().globalPaused) return 0;
    const due = store.listDueDataSources(nowMs);
    let totalItems = 0;
    for (const src of due) {
      try {
        const res = await syncDataSource(src.id);
        totalItems += res.syncedCount;
      } catch {
        // Error captured on source record
      }
    }
    return totalItems;
  }

  async function delegateBriefingToAgent(
    itemId: string,
    agentId: string,
  ): Promise<{ ok: true }> {
    const item = store.getBriefingItem(itemId);
    if (!item) {
      throw new Error(`Briefing item not found: ${itemId}`);
    }
    const agent = store.getAgentSummary(agentId);
    if (!agent) {
      throw new Error(`Assistant not found: ${agentId}`);
    }

    store.appendChatEntry({
      agentId: agent.id,
      kind: "briefing_card",
      senderLabel: `Briefing · ${item.sourceKind}`,
      body: `${item.title}\n\n${item.summary}`,
      incrementUnread: true,
      payloadJson: JSON.stringify({
        briefingId: item.id,
        sourceUrl: item.sourceUrl,
        draftReply: item.draftReply,
      }),
    });

    if (agent.rootThreadId && !agent.paused) {
      const msgLines = [
        `[Delegated Briefing: ${item.title} (${item.horizon})]`,
        item.summary,
        item.sourceUrl ? `Source URL: ${item.sourceUrl}` : null,
        item.draftReply ? `Suggested draft reply:\n${item.draftReply}` : null,
        "Summarize the best next action concisely for the user.",
      ]
        .filter(Boolean)
        .join("\n");
      await bb.sdk.threads
        .send({
          threadId: agent.rootThreadId,
          mode: "queue-if-active",
          input: [{ type: "text", text: msgLines, mentions: [] }],
        })
        .catch(() => {});
    }

    service.publishAll();
    return { ok: true as const };
  }

  return {
    preflightTarget,
    runSourcePreflight,
    syncDataSource,
    syncAllEnabledSources,
    syncDueDataSources,
    delegateBriefingToAgent,
  };
}

export type ConciergeSourceManager = ReturnType<typeof createSourceManager>;
