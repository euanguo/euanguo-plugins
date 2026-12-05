import { experimental_planStepsPresentation } from "@get-bb/plugin-sdk/provider-bridge";
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveAgyAppDataDir } from "./agy-fork.ts";
import { resolveAntigravityLaunchProfile } from "./cli.ts";
import { BoundedSet } from "./runtime-primitives.ts";
import { parsePlanStepsInput, type PlanStepStatus } from "./telemetry-contract.ts";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_MAX_READ_BYTES = 256 * 1024;
const MAX_SEEN_STEPS = 256;

interface BridgeTelemetryState {
  enabled: boolean;
  appDataDir: string;
  providerThreadId: string | null;
  transcriptPath: string | null;
  offset: number;
  seenUsageSteps: Set<number>;
  seenErrorSteps: Set<number>;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  contextWindowTokens: number | undefined;
}

function mapStepStatusToBb(
  status: PlanStepStatus,
): "active" | "completed" | "failed" | "pending" {
  switch (status) {
    case "in_progress":
      return "active";
    case "done":
    case "skipped":
      return "completed";
    case "failed":
      return "failed";
    case "pending":
      return "pending";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function defaultTranscriptPath(providerThreadId: string, appDataDir: string): string {
  return join(
    appDataDir,
    "brain",
    providerThreadId,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
}

function fileSizeOrZero(path: string): number {
  if (!existsSync(path)) return 0;
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    return fstatSync(fd).size;
  } catch {
    return 0;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Optional native `thread/delta` enrichment (disabled by default; strictly opt-in).
 * When enabled per-thread via `enrichNativeBridgeDeltas`, upgrades live `update_steps`
 * into suppressed `planSteps` and forwards incremental `usage` + `provider.error` retries.
 */
export function createTelemetryBridgeEnricher(options?: { home?: string }) {
  const home = options?.home ?? homedir();
  const threads = new Map<string, BridgeTelemetryState>();

  function getOrCreate(threadId: string, appDataDir?: string): BridgeTelemetryState {
    let state = threads.get(threadId);
    if (!state) {
      state = {
        enabled: false,
        appDataDir: appDataDir ?? resolveAgyAppDataDir([], home),
        providerThreadId: null,
        transcriptPath: null,
        offset: 0,
        seenUsageSteps: new BoundedSet<number>(MAX_SEEN_STEPS),
        seenErrorSteps: new BoundedSet<number>(MAX_SEEN_STEPS),
        totalInputTokens: 0,
        totalCacheReadTokens: 0,
        totalOutputTokens: 0,
        contextWindowTokens: undefined,
      };
      threads.set(threadId, state);
    } else if (appDataDir) {
      state.appDataDir = appDataDir;
    }
    return state;
  }

  function bindProviderThread(state: BridgeTelemetryState, providerThreadId: string): void {
    if (!UUID_PATTERN.test(providerThreadId)) return;
    if (state.providerThreadId === providerThreadId && state.transcriptPath) return;
    state.providerThreadId = providerThreadId;
    state.transcriptPath = defaultTranscriptPath(providerThreadId, state.appDataDir);
    state.offset = fileSizeOrZero(state.transcriptPath);
    state.seenUsageSteps.clear();
    state.seenErrorSteps.clear();
  }

  function scanIncrementalTranscriptDeltas(
    state: BridgeTelemetryState,
  ): Record<string, unknown>[] {
    if (!state.enabled || !state.transcriptPath || !existsSync(state.transcriptPath)) {
      return [];
    }
    let fd: number | null = null;
    try {
      fd = openSync(state.transcriptPath, "r");
      const size = fstatSync(fd).size;
      if (size < state.offset) state.offset = 0;
      if (size <= state.offset) return [];
      const toRead = Math.min(DEFAULT_MAX_READ_BYTES, size - state.offset);
      const buf = Buffer.allocUnsafe(toRead);
      const bytesRead = readSync(fd, buf, 0, toRead, state.offset);
      const chunk = buf.subarray(0, bytesRead).toString("utf8");
      const lastNewline = chunk.lastIndexOf("\n");
      if (lastNewline < 0) return [];
      const complete = chunk.slice(0, lastNewline);
      state.offset += Buffer.byteLength(chunk.slice(0, lastNewline + 1), "utf8");

      const out: Record<string, unknown>[] = [];
      for (const rawLine of complete.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        let parsed: any;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        if (!parsed || typeof parsed !== "object") continue;
        const step = typeof parsed.step_index === "number" ? parsed.step_index : null;
        if (step === null) continue;

        if (parsed.type === "PLANNER_RESPONSE" && !state.seenUsageSteps.has(step)) {
          state.seenUsageSteps.add(step);
          const input =
            typeof parsed.input_tokens === "number" && Number.isFinite(parsed.input_tokens)
              ? Math.max(0, Math.round(parsed.input_tokens))
              : 0;
          const cached =
            typeof parsed.cache_read_tokens === "number" &&
            Number.isFinite(parsed.cache_read_tokens)
              ? Math.max(0, Math.round(parsed.cache_read_tokens))
              : 0;
          const output =
            typeof parsed.output_tokens === "number" && Number.isFinite(parsed.output_tokens)
              ? Math.max(0, Math.round(parsed.output_tokens))
              : 0;
          if (input > 0 || cached > 0 || output > 0) {
            state.totalInputTokens += input;
            state.totalCacheReadTokens += cached;
            state.totalOutputTokens += output;
            out.push({
              kind: "usage",
              last: {
                inputTokens: input,
                cachedInputTokens: cached,
                cacheReadInputTokens: cached,
                outputTokens: output,
                reasoningOutputTokens: 0,
                totalTokens: input + cached + output,
              },
              total: {
                inputTokens: state.totalInputTokens,
                cachedInputTokens: state.totalCacheReadTokens,
                cacheReadInputTokens: state.totalCacheReadTokens,
                outputTokens: state.totalOutputTokens,
                reasoningOutputTokens: 0,
                totalTokens:
                  state.totalInputTokens +
                  state.totalCacheReadTokens +
                  state.totalOutputTokens,
              },
              modelContextWindow: state.contextWindowTokens ?? null,
            });
          }
        } else if (
          parsed.type === "ERROR_MESSAGE" &&
          typeof parsed.error === "string" &&
          !state.seenErrorSteps.has(step)
        ) {
          state.seenErrorSteps.add(step);
          out.push({
            kind: "provider.error",
            message: parsed.error,
            willRetry: true,
          });
        }
      }
      return out;
    } catch {
      return [];
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
  }

  return {
    handleInboundRequest(parsed: any): void {
      const threadId = parsed?.params?.threadId;
      if (typeof threadId !== "string" || !threadId) return;
      const appDataDir = resolveAntigravityLaunchProfile(parsed, home).appDataDir;
      const state = getOrCreate(threadId, appDataDir);
      const enrichFlag = parsed?.params?.options?.providerOptions?.enrichNativeBridgeDeltas;
      if (typeof enrichFlag === "boolean") {
        state.enabled = enrichFlag;
      }
      const providerThreadId = parsed?.params?.providerThreadId;
      if (typeof providerThreadId === "string" && providerThreadId) {
        bindProviderThread(state, providerThreadId);
      }
    },

    processStdoutMessage(message: any): boolean {
      const params = message?.params;
      if (
        message?.method !== "thread/delta" ||
        typeof params?.threadId !== "string" ||
        !Array.isArray(params.deltas)
      ) {
        return false;
      }
      const state = getOrCreate(params.threadId);
      let modified = false;
      const nextDeltas: Record<string, unknown>[] = [];

      for (const delta of params.deltas as Record<string, any>[]) {
        if (
          delta?.kind === "thread.identity" &&
          typeof delta.providerThreadId === "string"
        ) {
          bindProviderThread(state, delta.providerThreadId);
        }
        if (
          delta?.kind === "contextWindow" &&
          typeof delta.size === "number" &&
          Number.isFinite(delta.size)
        ) {
          state.contextWindowTokens = Math.max(0, Math.round(delta.size));
        }

        if (
          state.enabled &&
          (delta?.kind === "item.open" || delta?.kind === "item.close") &&
          delta.item?.type === "tool" &&
          delta.item.tool === "update_steps"
        ) {
          const parsedSteps = parsePlanStepsInput(
            delta.item.args?.steps ?? delta.item.arguments?.steps,
          );
          if (parsedSteps.length > 0) {
            const mapped = parsedSteps.map((step) => ({
              step: step.title,
              status: mapStepStatusToBb(step.status),
            }));
            nextDeltas.push({
              ...delta,
              item: {
                type: "planSteps",
                steps: mapped,
              },
              presentation: experimental_planStepsPresentation(mapped),
            });
            modified = true;
            continue;
          }
        }
        nextDeltas.push(delta);
      }

      if (state.enabled) {
        const hasTurnActivity = nextDeltas.some(
          (d) =>
            d.kind === "item.textDelta" ||
            d.kind === "item.open" ||
            d.kind === "item.close" ||
            d.kind === "turn.boundary",
        );
        if (hasTurnActivity) {
          const extra = scanIncrementalTranscriptDeltas(state);
          if (extra.length > 0) {
            nextDeltas.push(...extra);
            modified = true;
          }
        }
      }

      if (modified) {
        params.deltas = nextDeltas;
      }
      return modified;
    },

    onThreadDiscard(threadId: string): void {
      threads.delete(threadId);
    },

    dispose(): void {
      threads.clear();
    },
  };
}
