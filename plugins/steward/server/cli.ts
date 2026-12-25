import {
  cliCommand,
  defineCli,
  PluginCliError,
  type PluginCliRegistration,
} from "@get-bb/plugin-sdk";
import { classifyItemGroup, normalizeDecisions } from "../lib/domain/items.ts";
import { normalizeMemoryLine } from "../lib/domain/memory.ts";
import { findStewardTemplate } from "../lib/domain/templates.ts";
import { slugifyStewardName } from "../lib/domain/memory.ts";
import {
  STEWARD_ITEM_GROUPS,
  STEWARD_ITEM_STATES,
  STEWARD_REALTIME_CHANNEL,
  STEWARD_SCHEDULE_KINDS,
  type StewardItemAnswerInput,
  type StewardRecord,
} from "../lib/domain/types.ts";
import { stewardHomeTag } from "./contract.ts";
import type { StewardStore } from "./db.ts";
import type { StewardItemService } from "./items/item-service.ts";
import {
  createProviderPermissionResolver,
  type StewardPermissionModeResolver,
} from "./provider-permission.ts";
import type { StewardHomeService } from "./steward-home/steward-home.ts";
import { formatToonTable } from "./toon.ts";

export interface StewardCliDeps {
  readonly store: StewardStore;
  readonly itemService: StewardItemService;
  readonly homeService: Pick<
    StewardHomeService,
    "getHomeFiles" | "saveHomeFile" | "forgetMemoryFact" | "provisionStewardHome" | "setCachedMemory" | "bestEffortDeleteEnvironment"
  >;
  readonly ensureHomeChat: (steward: StewardRecord) => { readonly id: string };
  readonly onStewardCreated?: (steward: StewardRecord) => void;
  readonly invalidate?: (tags: readonly string[]) => void;
  readonly publish?: (channel: string, payload: unknown) => void;
  readonly now?: () => number;
  readonly resolvePermissionMode?: StewardPermissionModeResolver;
}

const SAFE_TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,64}$/i;

function resolveStewardOrThrow(store: StewardStore, ref: string): StewardRecord {
  const key = ref.trim();
  const bySlug = store.getStewardBySlug(key);
  if (bySlug) return bySlug;
  const byId = store.getSteward(key);
  if (byId) return byId;
  const slugs = store.listStewards().map((s) => s.slug);
  throw new PluginCliError(`Steward "${key}" not found.`, {
    code: "steward_not_found",
    hint:
      slugs.length > 0
        ? `Available stewards: ${slugs.join(", ")}.`
        : "No stewards exist yet. Create one with `bb steward create`.",
  });
}

function parseAnswerFlags(
  rawAnswers: readonly string[],
  singleValue: string | undefined,
  decisionIds: readonly string[],
): StewardItemAnswerInput[] {
  const parsed: StewardItemAnswerInput[] = [];
  for (const entry of rawAnswers) {
    const eqIdx = entry.indexOf("=");
    if (eqIdx <= 0) {
      throw new PluginCliError(`Invalid --answer value "${entry}".`, {
        code: "invalid_answer_format",
        hint: "Use `--answer decisionId=value` (repeatable) or `--value <val>` for single-decision items.",
      });
    }
    const decisionId = entry.slice(0, eqIdx).trim();
    const value = entry.slice(eqIdx + 1).trim();
    if (!decisionId || !value) {
      throw new PluginCliError(`Invalid --answer value "${entry}".`, {
        code: "invalid_answer_format",
        hint: "Both decisionId and value must be non-empty.",
      });
    }
    parsed.push({ decisionId, value });
  }
  if (parsed.length === 0 && singleValue?.trim()) {
    const fallbackId = decisionIds[0] ?? "dec_1";
    parsed.push({ decisionId: fallbackId, value: singleValue.trim() });
  }
  return parsed;
}

function toCliError(error: unknown, fallbackHint: string): never {
  if (error instanceof PluginCliError) throw error;
  const message = error instanceof Error ? error.message : String(error);
  const code =
    error instanceof Error && "code" in error
      ? String((error as { code?: unknown }).code ?? "steward_error")
      : "steward_error";
  throw new PluginCliError(message, { code, hint: fallbackHint });
}

function jsonOut(data: unknown) {
  return { exitCode: 0, stdout: JSON.stringify(data), stderr: "" };
}

function resolveTopicPath(topic: string | undefined): string {
  if (!topic) return "MEMORY.md";
  const cleaned = topic.trim().replace(/\.md$/i, "");
  if (!SAFE_TOPIC_SLUG_RE.test(cleaned) || cleaned.includes("..")) {
    throw new PluginCliError(`Invalid topic slug "${topic}".`, {
      code: "invalid_topic",
      hint: "Use letters, numbers, hyphens, underscores, or dots without slashes.",
    });
  }
  return `memory/${cleaned}.md`;
}

export function createStewardCli(deps: StewardCliDeps): PluginCliRegistration {
  const now = deps.now ?? (() => Date.now());
  const resolvePermissionMode =
    deps.resolvePermissionMode ?? createProviderPermissionResolver();

  return defineCli({
    name: "steward",
    summary: "Inspect and manage Steward assistants, work items, memory, and schedules",
    commands: {
      list: cliCommand({
        summary: "List configured stewards and their active item counts",
        aliases: ["status"],
        options: {
          json: { type: "boolean", description: "Emit JSON output" },
        },
        run({ options }) {
          const rows = deps.store.listStewards().map((steward) => ({
            id: steward.id,
            slug: steward.slug,
            name: steward.name,
            provider: steward.providerId,
            model: steward.model,
            firstRunState: steward.firstRunState,
            paused: steward.paused,
            now: deps.store.summarizeNow(steward.id),
          }));
          if (options.json) return jsonOut({ stewards: rows });
          if (rows.length === 0) {
            return { exitCode: 0, stdout: "stewards: none configured", stderr: "" };
          }
          return {
            exitCode: 0,
            stdout: formatToonTable(
              "stewards",
              ["slug", "runtime", "first_run", "headline"],
              rows.map((row) => [
                row.slug,
                `${row.provider}/${row.model}`,
                row.firstRunState,
                row.now.headline,
              ]),
            ),
            stderr: "",
          };
        },
      }),

      show: cliCommand({
        summary: "Show details for a single steward by slug or id",
        positionals: [
          { name: "steward", description: "Steward slug or id", required: true },
        ],
        options: {
          json: { type: "boolean", description: "Emit JSON output" },
        },
        run({ positionals, options }) {
          const steward = resolveStewardOrThrow(deps.store, positionals.steward);
          const summary = deps.store.summarizeNow(steward.id);
          const homeChat = deps.store.getHomeChat(steward.id);
          if (options.json) return jsonOut({ steward, now: summary, homeChat });
          return {
            exitCode: 0,
            stdout: [
              `slug: ${steward.slug}`,
              `name: ${steward.name}`,
              `runtime: ${steward.providerId}/${steward.model} (${steward.reasoningLevel})`,
              `first_run: ${steward.firstRunState}`,
              `paused: ${steward.paused}`,
              `home_chat: ${homeChat?.id ?? "-"}`,
              `now: ${summary.headline}`,
            ].join("\n"),
            stderr: "",
          };
        },
      }),

      create: cliCommand({
        summary: "Create a new persistent file-backed steward",
        options: {
          name: { type: "string", required: true, description: "Display name for the steward" },
          provider: { type: "string", required: true, description: "Provider id" },
          model: { type: "string", required: true, description: "Model id" },
          tagline: { type: "string", description: "Short role description" },
          folder: { type: "string", description: "Optional sidebar folder name" },
          host: { type: "string", description: "Optional host id" },
          reasoning: { type: "string", description: "Reasoning level (default: high)" },
          template: { type: "string", description: "Optional built-in template id" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run({ options }) {
          const template = findStewardTemplate(options.template);
          const slug = deps.store.createUniqueSlug(slugifyStewardName(options.name));
          const tagline = options.tagline ?? template?.tagline ?? "";
          const folderName =
            options.folder !== undefined ? options.folder : (template?.folderName ?? null);
          const provisioned = await deps.homeService.provisionStewardHome({
            slug,
            name: options.name,
            tagline,
            folderName,
            hostId: options.host ?? null,
            template,
          });
          try {
            const permissionMode = await resolvePermissionMode(
              options.provider,
              "auto",
            );
            const steward = deps.store.insertSteward({
              slug,
              name: options.name,
              tagline,
              folderName,
              avatar: template?.avatar ?? {},
              hostId: provisioned.hostId,
              homeEnvironmentId: provisioned.homeEnvironmentId,
              homePath: provisioned.homePath,
              projectId: provisioned.projectId,
              providerId: options.provider,
              model: options.model,
              reasoningLevel: options.reasoning ?? "high",
              permissionMode,
              firstRunState: "pending",
            });
            deps.homeService.setCachedMemory(steward.id, provisioned.initialMemory);
            const homeChat = deps.ensureHomeChat(steward);
            deps.onStewardCreated?.(steward);
            if (options.json) return jsonOut({ steward, homeChat });
            return {
              exitCode: 0,
              stdout: `created steward "${steward.slug}" (id=${steward.id}, homeChat=${homeChat.id})`,
              stderr: "",
            };
          } catch (error) {
            await deps.homeService.bestEffortDeleteEnvironment(provisioned.homeEnvironmentId);
            return toCliError(error, "Verify provider/model ids and retry `bb steward create`.");
          }
        },
      }),

      "item list": cliCommand({
        summary: "List work items for a steward",
        options: {
          steward: { type: "string", required: true, description: "Steward slug or id" },
          state: { type: "enum", values: STEWARD_ITEM_STATES, description: "Filter by persisted state" },
          group: { type: "enum", values: STEWARD_ITEM_GROUPS, description: "Filter by derived group" },
          query: { type: "string", description: "Substring search in title/description/note" },
          limit: { type: "integer", min: 1, max: 100, default: 25, description: "Maximum rows" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        run({ options }) {
          const steward = resolveStewardOrThrow(deps.store, options.steward);
          const ts = now();
          let items = deps.itemService.listItems(steward.id, {
            state: options.state,
            query: options.query,
          });
          if (options.group) {
            items = items.filter((item) => classifyItemGroup(item, ts) === options.group);
          }
          const limited = items.slice(0, options.limit);
          if (options.json) {
            return jsonOut({
              steward: steward.slug,
              total: items.length,
              items: limited.map((item) => ({ ...item, group: classifyItemGroup(item, ts) })),
            });
          }
          return {
            exitCode: 0,
            stdout: formatToonTable(
              "items",
              ["uid", "group", "ver", "assignee", "title"],
              limited.map((item) => [
                item.uid,
                classifyItemGroup(item, ts),
                `v${item.version}`,
                item.assigneeKind === "owner" ? "owner" : steward.slug,
                item.title,
              ]),
            ),
            stderr: "",
          };
        },
      }),

      "item create": cliCommand({
        summary: "Create a work item for a steward",
        options: {
          steward: { type: "string", required: true, description: "Steward slug or id" },
          title: { type: "string", required: true, description: "Item title" },
          description: { type: "string", description: "Optional details" },
          state: { type: "enum", values: STEWARD_ITEM_STATES, default: "planned", description: "Initial state" },
          note: { type: "string", description: "Optional status note" },
          "wait-reason": { type: "string", description: "Optional wait reason" },
          decision: {
            type: "string",
            repeatable: true,
            description: "Optional decision prompt (repeatable) for needs_you items",
          },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run({ options }) {
          const steward = resolveStewardOrThrow(deps.store, options.steward);
          try {
            const decisions = options.decision
              ? normalizeDecisions(
                  options.decision.map((prompt) => ({ prompt, allowFreeText: true, options: [] })),
                )
              : undefined;
            const item = await deps.itemService.createItem({
              stewardId: steward.id,
              title: options.title,
              description: options.description,
              state: options.state,
              statusNote: options.note,
              waitReason: options["wait-reason"] ?? null,
              decisions,
              actor: "owner",
            });
            if (options.json) return jsonOut({ item });
            return {
              exitCode: 0,
              stdout: `created item ${item.uid} (state=${item.state}, ver=v${item.version})`,
              stderr: "",
            };
          } catch (error) {
            return toCliError(error, "Check --steward and --state flags and retry.");
          }
        },
      }),

      "item update": cliCommand({
        summary: "Update a work item with optimistic version CAS",
        options: {
          uid: { type: "string", required: true, description: "Work item uid" },
          version: { type: "integer", min: 1, max: 1_000_000, required: true, description: "Expected version" },
          state: { type: "enum", values: STEWARD_ITEM_STATES, description: "Next state" },
          title: { type: "string", description: "Updated title" },
          description: { type: "string", description: "Updated description" },
          note: { type: "string", description: "Updated status note" },
          "wait-reason": { type: "string", description: "Updated wait reason" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run({ options }) {
          try {
            const item = await deps.itemService.updateItem({
              uid: options.uid,
              expectedVersion: options.version,
              title: options.title,
              description: options.description,
              state: options.state,
              statusNote: options.note,
              waitReason: options["wait-reason"],
              actor: "owner",
            });
            if (options.json) return jsonOut({ item });
            return {
              exitCode: 0,
              stdout: `updated item ${item.uid} (state=${item.state}, ver=v${item.version})`,
              stderr: "",
            };
          } catch (error) {
            return toCliError(
              error,
              "Fetch the latest item version via `bb steward item list --steward <slug>` and retry.",
            );
          }
        },
      }),

      "item answer": cliCommand({
        summary: "Answer a needs_you item decision via CAS",
        options: {
          uid: { type: "string", required: true, description: "Work item uid" },
          version: { type: "integer", min: 1, max: 1_000_000, required: true, description: "Expected version" },
          answer: {
            type: "string",
            repeatable: true,
            description: "Decision answer formatted as decisionId=value (repeatable)",
          },
          value: { type: "string", description: "Shorthand answer value for single-decision items" },
          comment: { type: "string", description: "Optional owner note" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run({ options }) {
          try {
            const existing = deps.itemService.getItem(options.uid).item;
            const answers = parseAnswerFlags(
              options.answer ?? [],
              options.value,
              existing.decisions.map((d) => d.id),
            );
            const result = await deps.itemService.answerItem({
              uid: options.uid,
              expectedVersion: options.version,
              answers,
              comment: options.comment,
              actor: "owner",
            });
            if (options.json) return jsonOut(result);
            return {
              exitCode: 0,
              stdout: `answered item ${result.item.uid} (state=${result.item.state}, ver=v${result.item.version}, woke=${result.wokeSteward})`,
              stderr: "",
            };
          } catch (error) {
            return toCliError(
              error,
              "Inspect the item's decision IDs and latest version before calling `bb steward item answer`.",
            );
          }
        },
      }),

      "memory read": cliCommand({
        summary: "Read MEMORY.md or a memory/<topic>.md file",
        options: {
          steward: { type: "string", required: true, description: "Steward slug or id" },
          topic: { type: "string", description: "Optional topic slug under memory/" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run({ options }) {
          const steward = resolveStewardOrThrow(deps.store, options.steward);
          const relPath = resolveTopicPath(options.topic);
          try {
            const snapshot = await deps.homeService.getHomeFiles(steward);
            const entry =
              relPath === "MEMORY.md"
                ? snapshot.memory
                : snapshot.topics.find((t) => t.path === relPath);
            if (!entry) {
              throw new PluginCliError(`Memory file "${relPath}" not found.`, {
                code: "memory_not_found",
                hint: "Omit --topic to read MEMORY.md or check available topics.",
              });
            }
            if (options.json) return jsonOut({ file: entry.path, content: entry.content, sha256: entry.sha256 });
            return { exitCode: 0, stdout: entry.content, stderr: "" };
          } catch (error) {
            return toCliError(error, "Verify the steward has a provisioned home directory.");
          }
        },
      }),

      "memory remember": cliCommand({
        summary: "Append a durable fact to MEMORY.md or memory/<topic>.md",
        options: {
          steward: { type: "string", required: true, description: "Steward slug or id" },
          fact: { type: "string", required: true, description: "Fact text to append" },
          topic: { type: "string", description: "Optional topic slug under memory/" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run({ options }) {
          const steward = resolveStewardOrThrow(deps.store, options.steward);
          const relPath = resolveTopicPath(options.topic);
          try {
            const snapshot = await deps.homeService.getHomeFiles(steward);
            const existing =
              relPath === "MEMORY.md"
                ? snapshot.memory
                : snapshot.topics.find((t) => t.path === relPath);
            const bullet = options.fact.trim().startsWith("- ")
              ? options.fact.trim()
              : `- ${options.fact.trim().replace(/\r?\n/g, " ")}`;
            const normalized = normalizeMemoryLine(bullet);
            if (
              existing?.content.split("\n").some((line) => normalizeMemoryLine(line) === normalized)
            ) {
              if (options.json) return jsonOut({ file: relPath, status: "already_present" });
              return { exitCode: 0, stdout: `already present in ${relPath}`, stderr: "" };
            }
            const base = existing ? existing.content : `# ${options.topic?.trim() || "Notes"}\n\n`;
            const sep = base.endsWith("\n") ? "" : "\n";
            const saved = await deps.homeService.saveHomeFile({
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
            if (options.json) return jsonOut({ file: saved.path, sha256: saved.sha256, status: "saved" });
            return { exitCode: 0, stdout: `saved fact to ${saved.path}`, stderr: "" };
          } catch (error) {
            return toCliError(error, "Retry after reloading memory files.");
          }
        },
      }),

      "memory forget": cliCommand({
        summary: "Forget matching facts from MEMORY.md and memory/*.md with re-add suppression",
        options: {
          steward: { type: "string", required: true, description: "Steward slug or id" },
          query: { type: "string", required: true, description: "Phrase (>= 3 chars) matching facts to forget" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run({ options }) {
          const steward = resolveStewardOrThrow(deps.store, options.steward);
          try {
            const outcome = await deps.homeService.forgetMemoryFact({
              steward,
              queryOrLine: options.query,
            });
            if (outcome.removedCount > 0) {
              deps.invalidate?.([stewardHomeTag(steward.id)]);
              deps.publish?.(STEWARD_REALTIME_CHANNEL, {
                stewardId: steward.id,
                scopes: ["home"],
              });
            }
            if (options.json) return jsonOut(outcome);
            return {
              exitCode: 0,
              stdout: `removed ${outcome.removedCount} line(s) across ${outcome.touchedFiles.join(", ") || "none"}`,
              stderr: "",
            };
          } catch (error) {
            return toCliError(error, "Provide a query of at least 3 characters.");
          }
        },
      }),

      "schedule list": cliCommand({
        summary: "List schedules for a steward",
        options: {
          steward: { type: "string", required: true, description: "Steward slug or id" },
          kind: { type: "enum", values: STEWARD_SCHEDULE_KINDS, description: "Filter by schedule kind" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        run({ options }) {
          const steward = resolveStewardOrThrow(deps.store, options.steward);
          const schedules = deps.itemService.listSchedules(steward.id, options.kind);
          if (options.json) return jsonOut({ steward: steward.slug, schedules });
          return {
            exitCode: 0,
            stdout: formatToonTable(
              "schedules",
              ["id", "kind", "state", "name"],
              schedules.map((s) => [s.id, s.kind, s.enabled ? "on" : "paused", s.name]),
            ),
            stderr: "",
          };
        },
      }),
    },
  });
}
