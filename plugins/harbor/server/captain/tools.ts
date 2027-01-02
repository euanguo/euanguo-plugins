/**
 * Registers the 4 Harbor Captain agent tools directly via `bb.agents.registerTool`
 * (never added to `registry.tools` so Harbor's 14 ordinary tools firewall stays intact).
 *
 * All 4 tools enforce `presentation.suppress: true`, `z.strictObject` schemas,
 * live `enabled && tier && isActiveCaptain` gating, ownership verification,
 * `adopted` archive refusal, Feature Captain spawn scope confinement, and
 * spill-to-file handles under `<pluginDataDir>/spills/`.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { AgentAccessTier } from "../../lib/domain/constants.ts";
import {
  CAPTAIN_SPILL_THRESHOLD_BYTES,
  MAX_CAPTAIN_SPILL_FILES,
  isCaptainToolAllowed,
  sanitizeCaptainSingleLine,
  wrapCaptainCrewData,
} from "../../lib/domain/captain.ts";
import {
  CAPTAIN_TOOL_SPECS,
  formatCaptainInboxList,
  formatCaptainRosterSummary,
  formatCaptainStatusSummary,
  type CrewRosterRow,
} from "../../lib/domain/captain-tools.ts";
import { describeActionError } from "../../lib/domain/rpc-error.ts";
import {
  captainControlToolInputSchema,
  captainDispatchToolInputSchema,
  captainRosterToolInputSchema,
  captainStatusToolInputSchema,
} from "../../lib/schemas/captain.ts";
import type { CaptainSettingsStore } from "../../lib/stores/captain-settings-store.ts";
import type { CaptainStore } from "../../lib/stores/captain-store.ts";
import { assertCrewOwnership } from "./guards.ts";
import type { CaptainService } from "./service.ts";

function safeFileSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 64) || "output";
}

async function writeCaptainSpill(
  bb: BbPluginApi,
  label: string,
  content: string,
): Promise<string> {
  const baseDir = bb.storage.experimental_directory();
  const spillsDir = path.join(baseDir, "spills");
  await mkdir(spillsDir, { recursive: true, mode: 0o700 });
  const fileName = `captain-${safeFileSegment(label)}-${Date.now()}.txt`;
  const target = path.join(spillsDir, fileName);
  const temp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(temp, content, { encoding: "utf8", mode: 0o600 });
  await rename(temp, target);

  // Prune oldest spill files beyond MAX_CAPTAIN_SPILL_FILES.
  const entries = await readdir(spillsDir).catch(() => [] as string[]);
  const captainFiles = entries.filter((name) => name.startsWith("captain-") && name.endsWith(".txt"));
  if (captainFiles.length > MAX_CAPTAIN_SPILL_FILES) {
    const dated = await Promise.all(
      captainFiles.map(async (name) => {
        const full = path.join(spillsDir, name);
        const info = await stat(full).catch(() => null);
        return { full, mtimeMs: info?.mtimeMs ?? 0 };
      }),
    );
    dated.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of dated.slice(MAX_CAPTAIN_SPILL_FILES)) {
      await unlink(stale.full).catch(() => undefined);
    }
  }
  return target;
}

async function maybeSpill(
  bb: BbPluginApi,
  label: string,
  summaryLine: string,
  fullText: string,
): Promise<string> {
  const byteLength = Buffer.byteLength(fullText, "utf8");
  if (byteLength <= CAPTAIN_SPILL_THRESHOLD_BYTES) return fullText;
  const spillPath = await writeCaptainSpill(bb, label, fullText);
  const kb = (byteLength / 1024).toFixed(1);
  return [
    summaryLine,
    `full_payload: ${spillPath} (${kb} KB) — inspect selectively with read_file(StartLine, EndLine)`,
  ].join("\n");
}

function specDescription(name: string): string {
  return CAPTAIN_TOOL_SPECS.find((spec) => spec.name === name)?.description ?? name;
}

export function registerCaptainTools(input: {
  readonly bb: BbPluginApi;
  readonly getTier: () => AgentAccessTier;
  readonly settingsStore: CaptainSettingsStore;
  readonly store: CaptainStore;
  readonly service: CaptainService;
}): void {
  const { bb, getTier, settingsStore, store, service } = input;

  const gateOrRefuse = (toolName: string, threadId: string): string | null => {
    const settings = settingsStore.current();
    if (!settings.enabled) {
      return "Error: Harbor Captain is disabled. Enable it in Harbor Settings first.";
    }
    const tier = getTier();
    const isActive = service.isActiveCaptain(threadId);
    if (!isActive) {
      return `Error: Thread ${threadId} is not an active Harbor Captain; ${toolName} is restricted to active captains.`;
    }
    if (!isCaptainToolAllowed(toolName, tier, settings.enabled, isActive)) {
      return `Error: Harbor agent access tier "${tier}" does not allow ${toolName}. Ask the user to enable "full" access if mutations are needed.`;
    }
    return null;
  };

  bb.agents.registerTool({
    name: "harbor_captain_roster",
    description: specDescription("harbor_captain_roster"),
    presentation: { suppress: true },
    parameters: captainRosterToolInputSchema,
    async execute(params, context) {
      const refusal = gateOrRefuse("harbor_captain_roster", context.threadId);
      if (refusal !== null) return refusal;
      try {
        const captain = store.getCaptain(context.threadId);
        if (captain === undefined) return "Error: Captain record not found.";
        const detailed = params.format === "detailed";

        if (params.mode === "inbox") {
          if (params.crewThreadId !== undefined) {
            assertCrewOwnership(store, context.threadId, params.crewThreadId);
          }
          const rows = store.listInbox(context.threadId, {
            onlyUndelivered: params.onlyUndelivered,
            crewThreadId: params.crewThreadId,
            limit: params.limit,
          });
          const body = formatCaptainInboxList(rows, detailed);
          return maybeSpill(
            bb,
            `inbox-${context.threadId}`,
            `inbox: ${rows.length} event(s) for captain ${context.threadId}`,
            body,
          );
        }

        if (params.mode === "read") {
          if (params.crewThreadId === undefined) {
            return 'Error: mode="read" requires crewThreadId from harbor_captain_roster(mode="list").';
          }
          const member = assertCrewOwnership(store, context.threadId, params.crewThreadId);
          const [threadInfo, outputRes] = await Promise.all([
            typeof bb.sdk.threads?.get === "function"
              ? bb.sdk.threads.get({ threadId: member.crewThreadId }).catch(() => null)
              : Promise.resolve(null),
            typeof bb.sdk.threads?.output === "function"
              ? bb.sdk.threads.output({ threadId: member.crewThreadId }).catch(() => null)
              : Promise.resolve(null),
          ]);
          const title = threadInfo?.title ? sanitizeCaptainSingleLine(threadInfo.title, 120) : "(untitled)";
          const status = threadInfo?.status ?? "unknown";
          const rawOutput = outputRes?.output ?? "(no output yet)";
          const wrapped = detailed
            ? wrapCaptainCrewData(rawOutput, 20_000)
            : wrapCaptainCrewData(rawOutput, 1_200);
          const full = [
            `crew: ${member.crewThreadId} (${member.origin}, epoch ${member.epoch}, status=${status})`,
            `title: ${title}`,
            wrapped,
          ].join("\n");
          return maybeSpill(
            bb,
            `crew-${member.crewThreadId}`,
            `crew: ${member.crewThreadId} (${status}) | title: ${title}`,
            full,
          );
        }

        // mode === "list"
        const activeMembers = store.listMembers(context.threadId, ["active"]);
        const liveById = new Map<string, { status: string; title: string | null; pending: number }>();
        if (typeof bb.sdk.threads?.list === "function" && activeMembers.length > 0) {
          const ids = activeMembers.map((member) => member.crewThreadId).slice(0, 200);
          const threads = await bb.sdk.threads
            .list({ threadIds: ids, limit: 200 })
            .catch(() => []);
          for (const thread of threads) {
            liveById.set(thread.id, {
              status: thread.status,
              title: thread.title ?? null,
              pending: thread.hasPendingInteraction ? 1 : 0,
            });
          }
        }
        const rows: CrewRosterRow[] = activeMembers.slice(0, params.limit).map((member) => {
          const live = liveById.get(member.crewThreadId);
          return {
            crewThreadId: member.crewThreadId,
            origin: member.origin,
            epoch: member.epoch,
            state: member.state,
            retryCount: member.retryCount,
            status: live?.status ?? member.state,
            title: live?.title ?? null,
            pendingInteractions: live?.pending ?? 0,
          };
        });
        const body = formatCaptainRosterSummary({
          captain,
          rows,
          undeliveredCount: store.countUndelivered(context.threadId),
          detailed,
        });
        return maybeSpill(
          bb,
          `roster-${context.threadId}`,
          `captain: ${captain.threadId} | active_crew: ${activeMembers.length}`,
          body,
        );
      } catch (error) {
        return `Error: ${describeActionError(error)}`;
      }
    },
  });

  bb.agents.registerTool({
    name: "harbor_captain_dispatch",
    description: specDescription("harbor_captain_dispatch"),
    presentation: { suppress: true },
    parameters: captainDispatchToolInputSchema,
    async execute(params, context) {
      const refusal = gateOrRefuse("harbor_captain_dispatch", context.threadId);
      if (refusal !== null) return refusal;
      try {
        const result = await service.dispatchCrew({
          captainThreadId: context.threadId,
          mode: params.mode,
          prompt: params.prompt,
          title: params.title,
          crewThreadId: params.crewThreadId,
          projectId: params.projectId,
          environmentId: params.environmentId,
          directory: params.directory,
          providerId: params.providerId,
          model: params.model,
          reasoningLevel: params.reasoningLevel,
        });
        return [
          `result: ${result.delivery}`,
          `threadId: ${result.threadId ?? "unknown"}`,
          `next: monitor updates via harbor_captain_roster or wait for coalesced wake.`,
        ].join("\n");
      } catch (error) {
        return `Error: ${describeActionError(error)}`;
      }
    },
  });

  bb.agents.registerTool({
    name: "harbor_captain_control",
    description: specDescription("harbor_captain_control"),
    presentation: { suppress: true },
    parameters: captainControlToolInputSchema,
    async execute(params, context) {
      const refusal = gateOrRefuse("harbor_captain_control", context.threadId);
      if (refusal !== null) return refusal;
      try {
        const result = await service.controlCrew({
          captainThreadId: context.threadId,
          crewThreadId: params.crewThreadId,
          action: params.action,
        });
        return result.message;
      } catch (error) {
        return `Error: ${describeActionError(error)}`;
      }
    },
  });

  bb.agents.registerTool({
    name: "harbor_captain_status",
    description: specDescription("harbor_captain_status"),
    presentation: { suppress: true },
    parameters: captainStatusToolInputSchema,
    async execute(params, context) {
      const refusal = gateOrRefuse("harbor_captain_status", context.threadId);
      if (refusal !== null) return refusal;
      try {
        if (params.action === "set") {
          if (getTier() !== "full") {
            return 'Error: action="set" requires Harbor agent access tier "full".';
          }
          const updated = service.setStatus(context.threadId, params.statusText ?? "");
          return `status_text: ${updated.statusText ?? "(cleared)"}`;
        }
        const captain = store.getCaptain(context.threadId);
        if (captain === undefined) return "Error: Captain record not found.";
        const detailed = params.format === "detailed";
        const body = formatCaptainStatusSummary({
          captain,
          activeCrewCount: store.listMembers(context.threadId, ["active"]).length,
          undeliveredCount: store.countUndelivered(context.threadId),
          pendingInteractions: service.snapshot().pendingCounts[context.threadId] ?? 0,
          recentWakes: store.listWakeLogs(context.threadId, detailed ? 50 : 10),
          detailed,
        });
        return maybeSpill(
          bb,
          `status-${context.threadId}`,
          `captain: ${captain.threadId} | state: ${captain.state}`,
          body,
        );
      } catch (error) {
        return `Error: ${describeActionError(error)}`;
      }
    },
  });
}
