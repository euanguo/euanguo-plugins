import type {
  BbPluginApi,
  PluginAgentToolContext,
  PluginAgentToolResult,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  classifyItemGroup,
} from "../lib/domain/items.ts";
import {
  normalizeMemoryLine,
  renderFencedMemoryBlock,
} from "../lib/domain/memory.ts";
import {
  STEWARD_ITEM_STATES,
  STEWARD_REALTIME_CHANNEL,
  STEWARD_SCHEDULE_KINDS,
  type StewardChatKind,
  type StewardItemRecord,
  type StewardRecord,
  type StewardScheduleRecord,
} from "../lib/domain/types.ts";
import { stewardHomeTag } from "./contract.ts";
import type { StewardChannelStore } from "./channels/channel-store.ts";
import type { StewardStore } from "./db.ts";
import type { StewardItemService } from "./items/item-service.ts";
import { stewardNotFound } from "./rpc-errors.ts";
import type { SpillStore } from "./spills.ts";
import type { MemoryReaddGuard } from "./steward-home/readd-guard.ts";
import type { StewardHomeService } from "./steward-home/steward-home.ts";
import {
  formatKvHeader,
  formatPlainError,
  formatToonTable,
  okTextResult,
  TOON_CONCISE_BUDGET_BYTES,
  utf8Bytes,
} from "./toon.ts";
import type { StewardWorkPort } from "./work/work-port.ts";

export const STEWARD_AGENT_TOOL_NAMES = [
  "steward_items",
  "steward_memory",
  "steward_work",
  "steward_schedules",
] as const;

export const STEWARD_WORKER_TOOL_NAMES = [
  "steward_items",
  "steward_memory",
] as const;

export const STEWARD_AGENT_SKILL_NAMES = ["steward"] as const;

const SAFE_TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,64}$/i;

const linkSchema = z.strictObject({
  kind: z.enum(["pr", "issue", "branch", "commit", "thread", "url", "file"]),
  label: z.string().min(1).max(160),
  target: z.string().min(1).max(500),
});

const decisionOptionSchema = z.strictObject({
  id: z.string().min(1).max(64).optional(),
  label: z.string().min(1).max(120),
  value: z.string().min(1).max(240).optional(),
  description: z.string().max(400).optional(),
  recommended: z.boolean().optional(),
  style: z.enum(["default", "primary", "destructive"]).optional(),
});

const decisionSchema = z.strictObject({
  id: z.string().min(1).max(64).optional(),
  prompt: z.string().min(1).max(1_000),
  options: z.array(decisionOptionSchema).max(12).default([]),
  allowFreeText: z.boolean().optional(),
});

export const stewardItemsToolSchema = z.strictObject({
  action: z.enum(["list", "get", "create", "update", "ask", "comment", "reassign"]),
  itemUid: z.string().min(1).max(80).optional(),
  expectedVersion: z.number().int().positive().optional(),
  state: z.enum(STEWARD_ITEM_STATES).optional(),
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(20_000).optional(),
  statusNote: z.string().max(2_000).optional(),
  waitReason: z.string().max(500).optional(),
  decisions: z.array(decisionSchema).max(8).optional(),
  commentBody: z.string().min(1).max(4_000).optional(),
  targetStewardSlug: z.string().min(1).max(64).optional(),
  links: z.array(linkSchema).max(20).optional(),
  query: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  format: z.enum(["concise", "detailed"]).optional(),
});

export const stewardMemoryToolSchema = z.strictObject({
  action: z.enum(["read", "search", "remember", "forget", "topics"]),
  topic: z.string().min(1).max(64).optional(),
  fact: z.string().min(1).max(2_000).optional(),
  content: z.string().max(64_000).optional(),
  query: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  format: z.enum(["concise", "detailed"]).optional(),
});

export const stewardWorkToolSchema = z.strictObject({
  action: z.enum(["list", "spawn", "status", "steer", "watch_pr", "close"]),
  workerChatId: z.string().min(1).max(80).optional(),
  title: z.string().min(1).max(160).optional(),
  prompt: z.string().min(1).max(20_000).optional(),
  projectId: z.string().min(1).max(80).optional(),
  baseBranch: z.string().min(1).max(160).optional(),
  prUrl: z.string().min(1).max(500).optional(),
  itemUid: z.string().min(1).max(80).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  format: z.enum(["concise", "detailed"]).optional(),
});

export const stewardSchedulesToolSchema = z.strictObject({
  action: z.enum(["list", "create", "update", "pause", "resume", "delete"]),
  scheduleId: z.string().min(1).max(80).optional(),
  kind: z.enum(STEWARD_SCHEDULE_KINDS).optional(),
  name: z.string().min(1).max(160).optional(),
  prompt: z.string().max(20_000).optional(),
  cronExpr: z.string().min(1).max(120).optional(),
  runAtIso: z.string().min(1).max(64).optional(),
  eventSpec: z.record(z.string(), z.unknown()).optional(),
  itemUid: z.string().min(1).max(80).optional(),
  quietWhenOk: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
  format: z.enum(["concise", "detailed"]).optional(),
});

export interface StewardToolsDeps {
  readonly store: StewardStore;
  readonly channelStore?: StewardChannelStore;
  readonly homeService: Pick<StewardHomeService, "getHomeFiles" | "saveHomeFile" | "forgetMemoryFact">;
  readonly readdGuard: Pick<MemoryReaddGuard, "filterContent">;
  readonly itemService: StewardItemService;
  readonly workPort: StewardWorkPort;
  readonly spillStore: SpillStore;
  readonly invalidate?: (tags: readonly string[]) => void;
  readonly publish?: (channel: string, payload: unknown) => void;
  readonly now?: () => number;
}

type ResolveCallerResult =
  | {
      readonly ok: true;
      readonly steward: StewardRecord;
      readonly chatId: string | null;
      readonly chatKind: StewardChatKind | "channel_projection";
      readonly channelId?: string | null;
    }
  | { readonly ok: false; readonly result: PluginAgentToolResult };

function fitConciseToonList(
  headerLines: readonly string[],
  label: string,
  columns: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
  totalCount: number,
  footerHint: string,
): string {
  let shown = rows.length;
  while (shown >= 0) {
    const slice = rows.slice(0, shown);
    const lines = [
      ...headerLines,
      formatToonTable(label, columns, slice, { maxCellLen: shown > 6 ? 38 : 56 }),
    ];
    if (shown < totalCount) {
      lines.push(`showing ${shown} of ${totalCount} — ${footerHint}`);
    } else if (footerHint && rows.length > 0) {
      lines.push(`next: ${footerHint}`);
    }
    const candidate = lines.join("\n");
    if (utf8Bytes(candidate) <= TOON_CONCISE_BUDGET_BYTES || shown === 0) {
      return candidate;
    }
    shown -= 1;
  }
  return headerLines.join("\n");
}

function resolveTopicRelPath(topic: string | undefined): string | null {
  if (!topic) return "MEMORY.md";
  const cleaned = topic.trim().replace(/\.md$/i, "");
  if (!SAFE_TOPIC_SLUG_RE.test(cleaned) || cleaned.includes("..")) {
    return null;
  }
  return `memory/${cleaned}.md`;
}

function formatErrorFromCaught(error: unknown, fallbackHint: string): PluginAgentToolResult {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && "code" in error) {
    const code = String((error as { code?: unknown }).code ?? "ERROR").toUpperCase();
    return formatPlainError(code, message, fallbackHint);
  }
  return formatPlainError("STEWARD_ERROR", message, fallbackHint);
}

function renderDetailedItem(
  item: StewardItemRecord,
  events: ReadonlyArray<{ readonly kind: string; readonly actor: string; readonly body: string }>,
  nowMs: number,
): string {
  const group = classifyItemGroup(item, nowMs);
  const lines = formatKvHeader([
    ["item_uid", item.uid],
    ["state", item.state],
    ["group", group],
    ["version", `v${item.version}`],
    ["assignee", item.assigneeKind === "owner" ? "owner" : item.assigneeStewardId ?? "steward"],
    ["title", item.title],
    ["status_note", item.statusNote],
    ["wait_reason", item.waitReason],
    ["snoozed_until", item.snoozedUntil ? new Date(item.snoozedUntil).toISOString() : null],
  ]);
  if (item.description.trim()) {
    lines.push("", "description:", item.description.trim());
  }
  if (item.decisions.length > 0) {
    lines.push("", `decisions[${item.decisions.length}]:`);
    for (const dec of item.decisions) {
      const status = dec.resolvedValue ? `answered=${dec.resolvedValue}` : "pending";
      const opts = dec.options.map((o) => o.label).join(", ");
      lines.push(`  - ${dec.id} (${status}): ${dec.prompt}${opts ? ` [${opts}]` : ""}`);
    }
  }
  if (item.links.length > 0) {
    lines.push(
      "",
      formatToonTable(
        "links",
        ["kind", "label", "target"],
        item.links.map((link) => [link.kind, link.label, link.target]),
        { maxCellLen: 120 },
      ),
    );
  }
  if (events.length > 0) {
    lines.push(
      "",
      formatToonTable(
        "events",
        ["kind", "actor", "body"],
        events.map((ev) => [ev.kind, ev.actor, ev.body]),
        { maxCellLen: 160 },
      ),
    );
  }
  return lines.join("\n");
}

function renderScheduleRow(schedule: StewardScheduleRecord): readonly unknown[] {
  const trigger =
    schedule.kind === "cron"
      ? schedule.cronExpr ?? "-"
      : schedule.kind === "once" && schedule.runAt
        ? new Date(schedule.runAt).toISOString()
        : schedule.kind === "watch_pr"
          ? String(schedule.state.prUrl ?? schedule.eventSpec?.prUrl ?? "-")
          : "event";
  return [schedule.id, schedule.kind, schedule.enabled ? "on" : "paused", trigger, schedule.name];
}

export function createStewardToolDefinitions(deps: StewardToolsDeps) {
  const now = deps.now ?? (() => Date.now());

  const resolveCaller = (ctx: PluginAgentToolContext): ResolveCallerResult => {
    const chat = deps.store.getChatByThreadId(ctx.threadId);
    if (chat) {
      const steward = deps.store.getSteward(chat.stewardId);
      if (!steward) {
        return {
          ok: false,
          result: formatPlainError(
            "STEWARD_NOT_FOUND",
            `Steward "${chat.stewardId}" bound to this thread no longer exists.`,
            "Use `bb steward list` to verify configured stewards.",
          ),
        };
      }
      return { ok: true, steward, chatId: chat.id, chatKind: chat.kind };
    }
    const projection = deps.channelStore?.findChannelProjectionByThreadId(ctx.threadId);
    if (projection) {
      const steward = deps.store.getSteward(projection.stewardId);
      if (!steward) {
        return {
          ok: false,
          result: formatPlainError(
            "STEWARD_NOT_FOUND",
            `Steward "${projection.stewardId}" bound to this channel projection no longer exists.`,
            "Use `bb steward list` to verify configured stewards.",
          ),
        };
      }
      return {
        ok: true,
        steward,
        chatId: null,
        chatKind: "channel_projection",
        channelId: projection.channelId,
      };
    }
    return {
      ok: false,
      result: formatPlainError(
        "NOT_STEWARD_THREAD",
        "steward_* tools can only run inside a Steward session.",
        "Use `bb steward` from the terminal for cross-project inspection.",
      ),
    };
  };

  const itemsTool = {
    name: "steward_items",
    description:
      "Inspect, create, update, comment on, reassign, or ask the owner a blocking decision on Steward work items.",
    experimental_alwaysListed: true,
    parameters: stewardItemsToolSchema,
    async execute(
      params: z.output<typeof stewardItemsToolSchema>,
      ctx: PluginAgentToolContext,
    ): Promise<PluginAgentToolResult> {
      const resolved = resolveCaller(ctx);
      if (!resolved.ok) return resolved.result;
      const { steward, chatId, channelId } = resolved;
      const format = params.format ?? "concise";
      const limit = params.limit ?? 15;

      try {
        switch (params.action) {
          case "list": {
            const allItems = deps.itemService.listItems(steward.id, {
              state: params.state,
              query: params.query,
            });
            const sliced = allItems.slice(0, limit);
            const ts = now();
            const rows = sliced.map((item) => [
              item.uid,
              item.state,
              classifyItemGroup(item, ts),
              `v${item.version}`,
              item.assigneeKind === "owner" ? "owner" : steward.slug,
              item.title,
            ]);
            if (format === "detailed") {
              const fullText = [
                ...formatKvHeader([
                  ["steward", steward.slug],
                  ["total", allItems.length],
                ]),
                formatToonTable("items", ["uid", "state", "group", "ver", "assignee", "title"], rows, {
                  maxCellLen: 160,
                }),
                ...sliced.map((item) => `\n---\n${renderDetailedItem(item, [], ts)}`),
              ].join("\n");
              const spilled = deps.spillStore.maybeSpill("steward_items", fullText, [
                `steward: ${steward.slug} | items: ${allItems.length}`,
                `showing: ${sliced.length} item(s) in detailed mode`,
              ]);
              return okTextResult(spilled.text);
            }
            const header = formatKvHeader([
              ["steward", steward.slug],
              ["total", allItems.length],
              ["filter_state", params.state],
              ["query", params.query],
            ]);
            return okTextResult(
              fitConciseToonList(
                header,
                "items",
                ["uid", "state", "group", "ver", "assignee", "title"],
                rows,
                allItems.length,
                'steward_items(action="get", itemUid="...") or pass format="detailed"',
              ),
            );
          }

          case "get": {
            if (!params.itemUid) {
              return formatPlainError(
                "MISSING_ITEM_UID",
                'action="get" requires itemUid.',
                'Call steward_items(action="list") first to find the itemUid.',
              );
            }
            const { item, events } = deps.itemService.getItem(params.itemUid);
            if (item.stewardId !== steward.id) {
              return formatPlainError(
                "ITEM_WRONG_STEWARD",
                `Item "${item.uid}" belongs to another Steward.`,
                'Call steward_items(action="list") to inspect this Steward\'s items.',
              );
            }
            if (format === "detailed") {
              const fullText = renderDetailedItem(item, events, now());
              const spilled = deps.spillStore.maybeSpill("steward_items", fullText, [
                `item_uid: ${item.uid} | state: ${item.state} | ver: v${item.version}`,
                `title: ${item.title}`,
              ]);
              return okTextResult(spilled.text);
            }
            const conciseLines = formatKvHeader([
              ["item_uid", item.uid],
              ["state", item.state],
              ["group", classifyItemGroup(item, now())],
              ["ver", `v${item.version}`],
              ["assignee", item.assigneeKind === "owner" ? "owner" : steward.slug],
              ["title", item.title.slice(0, 160)],
              ["status_note", item.statusNote ? item.statusNote.slice(0, 120) : null],
              ["wait_reason", item.waitReason ? item.waitReason.slice(0, 120) : null],
              ["decisions", item.decisions.length > 0 ? item.decisions.length : null],
              ["links", item.links.length > 0 ? item.links.length : null],
              ["events", events.length > 0 ? events.length : null],
            ]);
            conciseLines.push('next: pass format="detailed" for full description, decisions, links, and events');
            return okTextResult(conciseLines.join("\n"));
          }

          case "create": {
            if (!params.title?.trim()) {
              return formatPlainError(
                "MISSING_TITLE",
                'action="create" requires title.',
                'Pass title and optional state ("planned"|"working"|"waiting"|"needs_you"|"done"|"canceled").',
              );
            }
            const created = await deps.itemService.createItem({
              stewardId: steward.id,
              title: params.title,
              description: params.description,
              state: params.state ?? "planned",
              statusNote: params.statusNote,
              waitReason: params.waitReason,
              decisions: params.decisions,
              originChatId: chatId,
              ...(channelId ? { channelId } : {}),
              links: params.links,
              askedBy: steward.slug,
              actor: steward.slug,
            });
            return okTextResult(
              formatKvHeader([
                ["item_uid", created.uid],
                ["state", created.state],
                ["ver", `v${created.version}`],
                ["next", `steward_items(action="update", itemUid="${created.uid}", state="working")`],
              ]).join("\n"),
            );
          }

          case "update": {
            if (!params.itemUid) {
              return formatPlainError(
                "MISSING_ITEM_UID",
                'action="update" requires itemUid.',
                'Call steward_items(action="list") to find the itemUid.',
              );
            }
            const existing = deps.itemService.getItem(params.itemUid).item;
            if (existing.stewardId !== steward.id) {
              return formatPlainError(
                "ITEM_WRONG_STEWARD",
                `Item "${existing.uid}" belongs to another Steward.`,
                'Call steward_items(action="list") to see your items.',
              );
            }
            if (
              existing.state === "needs_you" &&
              params.state &&
              params.state !== "needs_you"
            ) {
              return formatPlainError(
                "OWNER_DECISION_REQUIRED",
                `Item "${existing.uid}" is in needs_you and cannot be moved to "${params.state}" by the agent.`,
                "Wait for the owner to answer, reassign, or cancel via the composer, right panel, or `bb steward item`.",
              );
            }
            const updated = await deps.itemService.updateItem({
              uid: existing.uid,
              expectedVersion: params.expectedVersion,
              title: params.title,
              description: params.description,
              state: params.state,
              statusNote: params.statusNote,
              waitReason: params.waitReason,
              appendLinks: params.links,
              actor: steward.slug,
            });
            return okTextResult(
              formatKvHeader([
                ["item_uid", updated.uid],
                ["state", updated.state],
                ["ver", `v${updated.version}`],
                ["status", "updated"],
              ]).join("\n"),
            );
          }

          case "ask": {
            if (!params.itemUid && !params.title?.trim()) {
              return formatPlainError(
                "MISSING_TITLE",
                'action="ask" requires title when creating a new item (omit title only when passing an existing itemUid).',
                "Provide a concise title (or an existing itemUid) and 1-8 decisions with options.",
              );
            }
            if (!params.decisions || params.decisions.length === 0) {
              return formatPlainError(
                "MISSING_DECISIONS",
                'action="ask" requires at least one entry in decisions.',
                'Pass decisions: [{ prompt: "...", options: [{ label: "...", recommended: true }] }].',
              );
            }
            const outcome = await deps.itemService.askOwner({
              steward,
              threadId: ctx.threadId,
              callId: ctx.callId,
              originChatId: chatId,
              ...(channelId ? { channelId } : {}),
              uid: params.itemUid,
              ...(params.title?.trim() ? { title: params.title.trim() } : {}),
              description: params.description,
              decisions: params.decisions,
              signal: ctx.signal,
            });
            if (outcome.outcome === "interrupted" || outcome.outcome === "disposed") {
              return formatPlainError(
                "WAIT_INTERRUPTED",
                outcome.summary,
                `Item "${outcome.item.uid}" remains in "${outcome.item.state}"; do not treat this as an owner rejection.`,
              );
            }
            const rendered = [
              ...formatKvHeader([
                ["item_uid", outcome.item.uid],
                ["outcome", outcome.outcome],
                ["source", outcome.source],
                ["state", outcome.item.state],
                ["ver", `v${outcome.item.version}`],
              ]),
              outcome.summary,
            ].join("\n");
            const spilled = deps.spillStore.maybeSpill("steward_items", rendered, [
              `item_uid: ${outcome.item.uid} | outcome: ${outcome.outcome} | state: ${outcome.item.state}`,
            ]);
            return okTextResult(spilled.text);
          }

          case "comment": {
            if (!params.itemUid || !params.commentBody?.trim()) {
              return formatPlainError(
                "MISSING_FIELDS",
                'action="comment" requires itemUid and commentBody.',
                'Pass itemUid and a concise commentBody string.',
              );
            }
            const existing = deps.itemService.getItem(params.itemUid).item;
            if (existing.stewardId !== steward.id) {
              return formatPlainError(
                "ITEM_WRONG_STEWARD",
                `Item "${existing.uid}" belongs to another Steward.`,
                'Call steward_items(action="list") to inspect your items.',
              );
            }
            const { item, event } = deps.itemService.commentOnItem({
              uid: existing.uid,
              body: params.commentBody,
              actor: steward.slug,
            });
            return okTextResult(
              formatKvHeader([
                ["item_uid", item.uid],
                ["event_id", event.id],
                ["ver", `v${item.version}`],
              ]).join("\n"),
            );
          }

          case "reassign": {
            if (!params.itemUid) {
              return formatPlainError(
                "MISSING_ITEM_UID",
                'action="reassign" requires itemUid.',
                "Provide itemUid and targetStewardSlug (omit targetStewardSlug to assign to owner).",
              );
            }
            const existing = deps.itemService.getItem(params.itemUid).item;
            if (existing.stewardId !== steward.id) {
              return formatPlainError(
                "ITEM_WRONG_STEWARD",
                `Item "${existing.uid}" belongs to another Steward.`,
                'Call steward_items(action="list") to inspect your items.',
              );
            }
            if (!params.targetStewardSlug || params.targetStewardSlug.toLowerCase() === "owner") {
              const res = await deps.itemService.reassignItem({
                uid: existing.uid,
                target: { kind: "owner" },
                actor: steward.slug,
              });
              return okTextResult(
                formatKvHeader([
                  ["item_uid", res.item.uid],
                  ["assignee", "owner"],
                  ["state", res.item.state],
                  ["ver", `v${res.item.version}`],
                ]).join("\n"),
              );
            }
            const target = deps.store.getStewardBySlug(params.targetStewardSlug.trim());
            if (!target) {
              const slugs = deps.store.listStewards().map((s) => s.slug).join(", ");
              return formatPlainError(
                "TARGET_STEWARD_NOT_FOUND",
                `Steward slug "${params.targetStewardSlug}" does not exist.`,
                `Available stewards: ${slugs || "none"}.`,
              );
            }
            const res = await deps.itemService.reassignItem({
              uid: existing.uid,
              target: { kind: "steward", targetStewardId: target.id },
              actor: steward.slug,
            });
            return okTextResult(
              formatKvHeader([
                ["item_uid", res.item.uid],
                ["assignee", target.slug],
                ["woke_target", res.wokeTarget],
                ["ver", `v${res.item.version}`],
              ]).join("\n"),
            );
          }
        }
      } catch (error) {
        return formatErrorFromCaught(
          error,
          'Call steward_items(action="list") to verify valid itemUid and current state.',
        );
      }
    },
  };

  const memoryTool = {
    name: "steward_memory",
    description:
      "Read, search, remember, or forget persistent facts in this Steward's markdown memory files.",
    parameters: stewardMemoryToolSchema,
    async execute(
      params: z.output<typeof stewardMemoryToolSchema>,
      ctx: PluginAgentToolContext,
    ): Promise<PluginAgentToolResult> {
      const resolved = resolveCaller(ctx);
      if (!resolved.ok) return resolved.result;
      const { steward } = resolved;
      const format = params.format ?? "concise";
      const limit = params.limit ?? 15;

      try {
        switch (params.action) {
          case "topics": {
            const snapshot = await deps.homeService.getHomeFiles(steward);
            const rows = snapshot.topics.map((topic) => [
              topic.path.replace(/^memory\//, "").replace(/\.md$/i, ""),
              topic.content.split("\n").length,
              utf8Bytes(topic.content),
            ]);
            return okTextResult(
              fitConciseToonList(
                formatKvHeader([
                  ["steward", steward.slug],
                  ["index_lines", snapshot.memory.content.split("\n").length],
                  ["journals", snapshot.journalMonths.length > 0 ? snapshot.journalMonths.join(", ") : null],
                  ["skills", snapshot.skills.length > 0 ? snapshot.skills.join(", ") : null],
                ]),
                "topics",
                ["topic", "lines", "bytes"],
                rows,
                rows.length,
                'steward_memory(action="read", topic="...")',
              ),
            );
          }

          case "read": {
            const relPath = resolveTopicRelPath(params.topic);
            if (!relPath) {
              return formatPlainError(
                "INVALID_TOPIC",
                `Topic "${params.topic}" is not a valid memory slug.`,
                "Use alphanumeric letters, hyphens, underscores, or dots without slashes (e.g. \"repos\").",
              );
            }
            const snapshot = await deps.homeService.getHomeFiles(steward);
            const entry =
              relPath === "MEMORY.md"
                ? snapshot.memory
                : snapshot.topics.find((t) => t.path === relPath);
            if (!entry) {
              const available = snapshot.topics
                .map((t) => t.path.replace(/^memory\//, "").replace(/\.md$/i, ""))
                .join(", ");
              return formatPlainError(
                "MEMORY_TOPIC_NOT_FOUND",
                `Memory file "${relPath}" does not exist.`,
                `Available topics: ${available || "none"} (omit topic to read MEMORY.md).`,
              );
            }
            const fenced = renderFencedMemoryBlock(entry.content);
            if (format === "detailed") {
              const spilled = deps.spillStore.maybeSpill("steward_memory", fenced, [
                `steward: ${steward.slug} | file: ${relPath}`,
                `lines: ${entry.content.split("\n").length} | bytes: ${utf8Bytes(entry.content)}`,
              ]);
              return okTextResult(spilled.text);
            }
            if (utf8Bytes(fenced) <= TOON_CONCISE_BUDGET_BYTES) {
              return okTextResult(`file: ${relPath}\n${fenced}`);
            }
            const previewLines: string[] = [];
            for (const line of entry.content.split("\n")) {
              const next = [...previewLines, line].join("\n");
              if (utf8Bytes(renderFencedMemoryBlock(next)) > TOON_CONCISE_BUDGET_BYTES - 180) {
                break;
              }
              previewLines.push(line);
            }
            return okTextResult(
              [
                `file: ${relPath} (showing ${previewLines.length} of ${entry.content.split("\n").length} lines)`,
                renderFencedMemoryBlock(previewLines.join("\n")),
                'next: pass format="detailed" to read full file (auto-spills if > 4 KB)',
              ].join("\n"),
            );
          }

          case "search": {
            const needle = params.query?.trim().toLowerCase() ?? "";
            if (!needle) {
              return formatPlainError(
                "MISSING_QUERY",
                'action="search" requires query.',
                'Pass a keyword in query, or call action="topics" to list files.',
              );
            }
            const snapshot = await deps.homeService.getHomeFiles(steward);
            const sources = [snapshot.memory, ...snapshot.topics];
            const matches: Array<[string, number, string]> = [];
            for (const src of sources) {
              const lines = src.content.split("\n");
              for (let i = 0; i < lines.length; i += 1) {
                const line = lines[i] ?? "";
                if (line.toLowerCase().includes(needle)) {
                  matches.push([src.path, i + 1, line.trim()]);
                }
              }
            }
            const shown = matches.slice(0, limit);
            return okTextResult(
              fitConciseToonList(
                formatKvHeader([
                  ["steward", steward.slug],
                  ["query", params.query],
                  ["matches_total", matches.length],
                ]),
                "matches",
                ["file", "line", "text"],
                shown,
                matches.length,
                'steward_memory(action="read", topic="...")',
              ),
            );
          }

          case "remember": {
            const relPath = resolveTopicRelPath(params.topic);
            if (!relPath) {
              return formatPlainError(
                "INVALID_TOPIC",
                `Topic "${params.topic}" is not a valid memory slug.`,
                "Use alphanumeric letters, hyphens, or underscores without slashes.",
              );
            }
            const text = (params.fact ?? params.content ?? "").trim();
            if (!text) {
              return formatPlainError(
                "MISSING_FACT",
                'action="remember" requires fact or content.',
                "Provide a concise durable fact to store.",
              );
            }
            const bullet = text.startsWith("- ") ? text : `- ${text.replace(/\r?\n/g, " ")}`;
            const filtered = deps.readdGuard.filterContent(steward.id, bullet, null);
            if (filtered.strippedLines.length > 0) {
              return formatPlainError(
                "FORGOTTEN_FACT_BLOCKED",
                "That fact matches an entry the owner explicitly forgot.",
                "Do not re-add it unless the owner clearly re-states it in the conversation.",
              );
            }
            const snapshot = await deps.homeService.getHomeFiles(steward);
            const existing =
              relPath === "MEMORY.md"
                ? snapshot.memory
                : snapshot.topics.find((t) => t.path === relPath);
            const normalizedBullet = normalizeMemoryLine(bullet);
            if (existing) {
              const duplicate = existing.content
                .split("\n")
                .some((line) => normalizeMemoryLine(line) === normalizedBullet);
              if (duplicate) {
                return okTextResult(
                  formatKvHeader([
                    ["file", relPath],
                    ["status", "already_present"],
                  ]).join("\n"),
                );
              }
            }
            const base = existing
              ? existing.content
              : `# ${params.topic?.trim() || "Notes"}\n\n`;
            const sep = base.endsWith("\n") ? "" : "\n";
            await deps.homeService.saveHomeFile({
              steward,
              relPath,
              content: `${base}${sep}${bullet}\n`,
              expectedSha256: existing?.sha256 ?? null,
            });
            deps.invalidate?.([stewardHomeTag(steward.id)]);
            deps.publish?.(STEWARD_REALTIME_CHANNEL, {
              stewardId: steward.id,
              scopes: ["home"],
            });
            return okTextResult(
              formatKvHeader([
                ["file", relPath],
                ["status", "saved"],
              ]).join("\n"),
            );
          }

          case "forget": {
            const needle = (params.query ?? params.fact ?? "").trim();
            if (needle.length < 3) {
              return formatPlainError(
                "QUERY_TOO_SHORT",
                'action="forget" requires query (or fact) with at least 3 characters.',
                "Provide a distinctive phrase matching the line to forget.",
              );
            }
            const outcome = await deps.homeService.forgetMemoryFact({
              steward,
              queryOrLine: needle,
            });
            if (outcome.removedCount > 0) {
              deps.invalidate?.([stewardHomeTag(steward.id)]);
              deps.publish?.(STEWARD_REALTIME_CHANNEL, {
                stewardId: steward.id,
                scopes: ["home"],
              });
            }
            return okTextResult(
              formatKvHeader([
                ["removed", outcome.removedCount],
                ["files", outcome.touchedFiles.length > 0 ? outcome.touchedFiles.join(", ") : "none"],
              ]).join("\n"),
            );
          }
        }
      } catch (error) {
        return formatErrorFromCaught(
          error,
          'Call steward_memory(action="topics") to verify valid topic names.',
        );
      }
    },
  };

  const workTool = {
    name: "steward_work",
    description:
      "Spawn, inspect, steer, attach a PR watch loop to, or close code-repository worker sessions for this Steward.",
    parameters: stewardWorkToolSchema,
    async execute(
      params: z.output<typeof stewardWorkToolSchema>,
      ctx: PluginAgentToolContext,
    ): Promise<PluginAgentToolResult> {
      const resolved = resolveCaller(ctx);
      if (!resolved.ok) return resolved.result;
      if (resolved.chatKind === "worker" || resolved.chatKind === "channel_projection") {
        return formatPlainError(
          "WORKER_TOOL_FORBIDDEN",
          "Workers and channel projections cannot spawn nested workers or modify Steward schedules.",
          "Report progress or blockers via steward_items instead.",
        );
      }
      const { steward, chatId } = resolved;
      const format = params.format ?? "concise";
      const limit = params.limit ?? 15;

      try {
        switch (params.action) {
          case "list": {
            const workers = deps.workPort.listWorkers(steward.id);
            const shown = workers.slice(0, limit);
            const rows = shown.map((w) => [
              w.id,
              w.status,
              w.branchName ?? "-",
              w.itemUid ?? "-",
              w.title,
            ]);
            if (format === "detailed") {
              const fullText = [
                ...formatKvHeader([
                  ["steward", steward.slug],
                  ["workers_total", workers.length],
                ]),
                formatToonTable("workers", ["chatId", "status", "branch", "itemUid", "title"], rows, {
                  maxCellLen: 160,
                }),
              ].join("\n");
              const spilled = deps.spillStore.maybeSpill("steward_work", fullText, [
                `steward: ${steward.slug} | workers: ${workers.length}`,
              ]);
              return okTextResult(spilled.text);
            }
            return okTextResult(
              fitConciseToonList(
                formatKvHeader([
                  ["steward", steward.slug],
                  ["total", workers.length],
                ]),
                "workers",
                ["chatId", "status", "branch", "itemUid", "title"],
                rows,
                workers.length,
                'steward_work(action="status", workerChatId="...")',
              ),
            );
          }

          case "spawn": {
            if (!params.title?.trim() || !params.prompt?.trim()) {
              return formatPlainError(
                "MISSING_FIELDS",
                'action="spawn" requires title and prompt.',
                "Provide a concise title and task prompt (projectId defaults to this Steward's project).",
              );
            }
            const worker = await deps.workPort.spawnWorker({
              steward,
              title: params.title,
              prompt: params.prompt,
              projectId: params.projectId,
              baseBranch: params.baseBranch,
              itemUid: params.itemUid,
              parentChatId: chatId,
            });
            return okTextResult(
              formatKvHeader([
                ["worker_chat_id", worker.id],
                ["status", worker.status],
                ["branch", worker.branchName],
                ["item_uid", worker.itemUid],
              ]).join("\n"),
            );
          }

          case "status": {
            if (!params.workerChatId) {
              return formatPlainError(
                "MISSING_WORKER_ID",
                'action="status" requires workerChatId.',
                'Call steward_work(action="list") first to find the workerChatId.',
              );
            }
            const worker = deps.workPort.getWorker(steward.id, params.workerChatId);
            return okTextResult(
              formatKvHeader([
                ["worker_chat_id", worker.id],
                ["title", worker.title],
                ["status", worker.status],
                ["branch", worker.branchName],
                ["pr_url", worker.prUrl],
                ["item_uid", worker.itemUid],
              ]).join("\n"),
            );
          }

          case "steer": {
            if (!params.workerChatId || !params.prompt?.trim()) {
              return formatPlainError(
                "MISSING_FIELDS",
                'action="steer" requires workerChatId and prompt.',
                'Call steward_work(action="list") to find an active workerChatId.',
              );
            }
            const worker = await deps.workPort.steerWorker({
              stewardId: steward.id,
              workerChatId: params.workerChatId,
              prompt: params.prompt,
            });
            return okTextResult(
              formatKvHeader([
                ["worker_chat_id", worker.id],
                ["status", worker.status],
                ["steered", true],
              ]).join("\n"),
            );
          }

          case "watch_pr": {
            if (!params.prUrl?.trim()) {
              return formatPlainError(
                "MISSING_PR_URL",
                'action="watch_pr" requires prUrl.',
                "Pass an https PR URL plus optional workerChatId or itemUid.",
              );
            }
            const schedule = deps.workPort.watchPr({
              steward,
              prUrl: params.prUrl,
              workerChatId: params.workerChatId,
              itemUid: params.itemUid,
              prompt: params.prompt,
            });
            return okTextResult(
              formatKvHeader([
                ["schedule_id", schedule.id],
                ["kind", schedule.kind],
                ["enabled", schedule.enabled],
                ["item_uid", schedule.itemUid],
              ]).join("\n"),
            );
          }

          case "close": {
            if (!params.workerChatId) {
              return formatPlainError(
                "MISSING_WORKER_ID",
                'action="close" requires workerChatId.',
                'Call steward_work(action="list") to find the workerChatId to close.',
              );
            }
            const closed = await deps.workPort.closeWorker({
              stewardId: steward.id,
              workerChatId: params.workerChatId,
            });
            return okTextResult(
              formatKvHeader([
                ["worker_chat_id", closed.id],
                ["status", closed.status],
              ]).join("\n"),
            );
          }
        }
      } catch (error) {
        return formatErrorFromCaught(
          error,
          'Call steward_work(action="list") to inspect valid workerChatId values.',
        );
      }
    },
  };

  const schedulesTool = {
    name: "steward_schedules",
    description:
      "List, create, pause, resume, or delete recurring cron, one-shot, or event-wait schedules for this Steward.",
    parameters: stewardSchedulesToolSchema,
    async execute(
      params: z.output<typeof stewardSchedulesToolSchema>,
      ctx: PluginAgentToolContext,
    ): Promise<PluginAgentToolResult> {
      const resolved = resolveCaller(ctx);
      if (!resolved.ok) return resolved.result;
      if (resolved.chatKind === "worker" || resolved.chatKind === "channel_projection") {
        return formatPlainError(
          "WORKER_TOOL_FORBIDDEN",
          "Workers and channel projections cannot spawn nested workers or modify Steward schedules.",
          "Report progress or blockers via steward_items instead.",
        );
      }
      const { steward } = resolved;
      const format = params.format ?? "concise";
      const limit = params.limit ?? 15;

      try {
        switch (params.action) {
          case "list": {
            const all = deps.itemService.listSchedules(steward.id, params.kind);
            const shown = all.slice(0, limit);
            const rows = shown.map(renderScheduleRow);
            if (format === "detailed") {
              const fullText = [
                ...formatKvHeader([
                  ["steward", steward.slug],
                  ["total", all.length],
                ]),
                formatToonTable("schedules", ["id", "kind", "state", "trigger", "name"], rows, {
                  maxCellLen: 160,
                }),
                ...shown.map((s) => `\n- ${s.id} (${s.name}): ${s.prompt || "(no prompt)"}`),
              ].join("\n");
              const spilled = deps.spillStore.maybeSpill("steward_schedules", fullText, [
                `steward: ${steward.slug} | schedules: ${all.length}`,
              ]);
              return okTextResult(spilled.text);
            }
            return okTextResult(
              fitConciseToonList(
                formatKvHeader([
                  ["steward", steward.slug],
                  ["total", all.length],
                ]),
                "schedules",
                ["id", "kind", "state", "trigger", "name"],
                rows,
                all.length,
                'steward_schedules(action="pause"|"resume"|"delete", scheduleId="...")',
              ),
            );
          }

          case "create": {
            if (!params.kind || !params.name?.trim()) {
              return formatPlainError(
                "MISSING_FIELDS",
                'action="create" requires kind and name.',
                'Pass kind ("cron"|"once"|"event_wait") plus cronExpr, runAtIso, or eventSpec.',
              );
            }
            let runAt: number | null = null;
            if (params.runAtIso) {
              const parsed = Date.parse(params.runAtIso);
              if (!Number.isFinite(parsed)) {
                return formatPlainError(
                  "INVALID_RUN_AT",
                  `Invalid runAtIso timestamp "${params.runAtIso}".`,
                  "Use ISO-8601 format, e.g. \"2026-12-26T09:00:00Z\".",
                );
              }
              runAt = parsed;
            }
            const created = deps.itemService.createSchedule({
              stewardId: steward.id,
              kind: params.kind,
              name: params.name,
              prompt: params.prompt,
              cronExpr: params.cronExpr,
              runAt,
              eventSpec: params.eventSpec,
              itemUid: params.itemUid,
              quietWhenOk: params.quietWhenOk,
            });
            return okTextResult(
              formatKvHeader([
                ["schedule_id", created.id],
                ["kind", created.kind],
                ["enabled", created.enabled],
                ["quiet_when_ok", created.quietWhenOk],
              ]).join("\n"),
            );
          }

          case "update": {
            if (!params.scheduleId) {
              return formatPlainError(
                "MISSING_SCHEDULE_ID",
                'action="update" requires scheduleId.',
                'Call steward_schedules(action="list") first to find the scheduleId.',
              );
            }
            const existing = deps.store.getSchedule(params.scheduleId);
            if (!existing || existing.stewardId !== steward.id) {
              throw stewardNotFound(`Schedule "${params.scheduleId}" not found for this Steward.`);
            }
            const updated = deps.itemService.updateSchedule({
              scheduleId: existing.id,
              ...(params.name !== undefined ? { name: params.name } : {}),
              ...(params.prompt !== undefined ? { prompt: params.prompt } : {}),
              ...(params.quietWhenOk !== undefined ? { quietWhenOk: params.quietWhenOk } : {}),
            });
            return okTextResult(
              formatKvHeader([
                ["schedule_id", updated.id],
                ["enabled", updated.enabled],
                ["quiet_when_ok", updated.quietWhenOk],
              ]).join("\n"),
            );
          }

          case "pause":
          case "resume": {
            if (!params.scheduleId) {
              return formatPlainError(
                "MISSING_SCHEDULE_ID",
                `action="${params.action}" requires scheduleId.`,
                'Call steward_schedules(action="list") first to find the scheduleId.',
              );
            }
            const existing = deps.store.getSchedule(params.scheduleId);
            if (!existing || existing.stewardId !== steward.id) {
              throw stewardNotFound(`Schedule "${params.scheduleId}" not found for this Steward.`);
            }
            const updated = deps.itemService.updateSchedule({
              scheduleId: existing.id,
              enabled: params.action === "resume",
            });
            return okTextResult(
              formatKvHeader([
                ["schedule_id", updated.id],
                ["enabled", updated.enabled],
              ]).join("\n"),
            );
          }

          case "delete": {
            if (!params.scheduleId) {
              return formatPlainError(
                "MISSING_SCHEDULE_ID",
                'action="delete" requires scheduleId.',
                'Call steward_schedules(action="list") first to find the scheduleId.',
              );
            }
            const existing = deps.store.getSchedule(params.scheduleId);
            if (!existing || existing.stewardId !== steward.id) {
              throw stewardNotFound(`Schedule "${params.scheduleId}" not found for this Steward.`);
            }
            deps.itemService.deleteSchedule(existing.id);
            return okTextResult(
              formatKvHeader([
                ["schedule_id", existing.id],
                ["deleted", true],
              ]).join("\n"),
            );
          }
        }
      } catch (error) {
        return formatErrorFromCaught(
          error,
          'Call steward_schedules(action="list") to check valid scheduleId values and fields.',
        );
      }
    },
  };

  return [itemsTool, memoryTool, workTool, schedulesTool] as const;
}

export function registerStewardTools(bb: BbPluginApi, deps: StewardToolsDeps): void {
  const [itemsTool, memoryTool, workTool, schedulesTool] = createStewardToolDefinitions(deps);
  bb.agents.registerTool(itemsTool);
  bb.agents.registerTool(memoryTool);
  bb.agents.registerTool(workTool);
  bb.agents.registerTool(schedulesTool);
}
