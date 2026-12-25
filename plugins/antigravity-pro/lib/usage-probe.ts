import { createHash } from "node:crypto";
import { experimental_execHostFile } from "@get-bb/plugin-sdk/process";
import type { ProviderUsageResult } from "@get-bb/plugin-sdk/provider-bridge";
import { z } from "zod";
import { resolveAntigravityCommand, resolveAntigravityProfileArgs } from "./cli.ts";
import { createAbortError, raceWithCallerSignal } from "./rpc-errors.ts";
import { sanitizeSubprocessEnv } from "./runtime-primitives.ts";

const USAGE_TIMEOUT_MS = 15_000;

const agyBucketSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  window: z.string().min(1).optional(),
  remaining_fraction: z.number().min(0).max(1).optional(),
  remaining_amount: z.union([z.number(), z.string()]).optional(),
  reset_time: z.string().min(1).optional(),
  disabled: z.boolean().optional(),
  period: z.string().min(1).optional(),
}).passthrough();

const agyGroupSchema = z.object({
  name: z.string().min(1),
  buckets: z.array(agyBucketSchema),
}).passthrough();

const agyUsageCommandSchema = z.object({
  status: z.string().optional(),
  num_turns: z.number().optional(),
  usage: z.record(z.string(), z.number()).optional(),
  error: z.unknown().optional(),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      plan: z.string().min(1).optional(),
      groups: z.array(agyGroupSchema),
      buckets: z.array(agyBucketSchema).optional(),
    }).passthrough(),
  }),
}).passthrough();

type AgyBucket = z.infer<typeof agyBucketSchema>;

function clampUsedPercent(remainingFraction: number): number {
  if (!Number.isFinite(remainingFraction)) return 0;
  return Math.round(Math.min(100, Math.max(0, (1 - remainingFraction) * 100)));
}

function normalizeResetIso(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function collapseWhitespace(text: string): string {
  return text.trim().split(/\s+/u).join(" ");
}

function stripTrailingToken(text: string, tokenLower: string): string {
  const suffix = ` ${tokenLower}`;
  if (text.toLowerCase().endsWith(suffix)) {
    return text.slice(0, -suffix.length);
  }
  return text;
}

function shortenGroupName(groupName: string): string {
  const normalized = collapseWhitespace(groupName);
  const lower = normalized.toLowerCase();
  if (lower === "gemini models") return "Gemini";
  if (lower === "claude and gpt models") return "Claude/GPT";
  if (lower === "gemini 4 argon") return "Argon";
  return stripTrailingToken(normalized, "models");
}

function formatWindowSuffix(bucket: AgyBucket): string {
  const win = bucket.window?.trim().toLowerCase() ?? bucket.period?.trim().toLowerCase();
  const normalizedName = collapseWhitespace(bucket.name);
  const lowerName = normalizedName.toLowerCase();
  if (win === "5h" || win === "five-hour" || lowerName.startsWith("five hour")) return "5h";
  if (win === "weekly" || win === "7d" || lowerName.includes("weekly")) return "7d";
  if (win === "daily" || win === "1d" || lowerName.includes("daily")) return "1d";
  if (win) return win;
  const withoutRemaining = stripTrailingToken(normalizedName, "remaining");
  const withoutLimit = stripTrailingToken(withoutRemaining, "limit");
  return withoutLimit.toLowerCase() === "limit" ? "" : withoutLimit;
}

function orderedUsageBuckets(buckets: AgyBucket[]): AgyBucket[] {
  const visible = buckets.filter(
    (bucket) => !bucket.disabled && (bucket.remaining_fraction !== undefined || bucket.remaining_amount === undefined),
  );
  const slots: number[] = [];
  const fiveHour: AgyBucket[] = [];
  const weekly: AgyBucket[] = [];
  for (const [index, bucket] of visible.entries()) {
    const period = formatWindowSuffix(bucket);
    if (period !== "5h" && period !== "7d") continue;
    slots.push(index);
    const samePeriod = period === "5h" ? fiveHour : weekly;
    samePeriod.push(bucket);
  }
  const ordered = fiveHour.concat(weekly);
  slots.forEach((slot, index) => {
    visible[slot] = ordered[index];
  });
  return visible;
}

export function formatBucketWindowLabel(groupName: string | null, bucket: AgyBucket): string {
  const suffix = formatWindowSuffix(bucket);
  if (!groupName) return suffix || bucket.name;
  const shortGroup = shortenGroupName(groupName);
  if (!suffix || shortGroup.toLowerCase() === suffix.toLowerCase()) return shortGroup;
  return `${shortGroup} ${suffix}`;
}

function extractCommandFailureMessage(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim();
    if (
      parsed.error &&
      typeof parsed.error === "object" &&
      "message" in parsed.error &&
      typeof parsed.error.message === "string" &&
      parsed.error.message.trim()
    ) {
      return parsed.error.message.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message.trim();
    if (typeof parsed.result === "string" && parsed.result.trim()) return parsed.result.trim();
  } catch {
    // Non-JSON error output.
  }
  const firstLine = raw.trim().split(/\r?\n/)[0]?.trim();
  return firstLine || null;
}

function isUnauthenticatedFailure(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes("not signed in") ||
    lower.includes("not logged in") ||
    lower.includes("authentication required") ||
    (lower.includes("login") && lower.includes("required")) ||
    lower.includes("unauthenticated")
  );
}

function isExpiredFailure(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes("token expired") ||
    lower.includes("session expired") ||
    lower.includes("invalid_grant") ||
    lower.includes("reauthenticate")
  );
}

function isApiKeyQuotaFailure(text: string): boolean {
  const lower = text.toLowerCase();
  return lower.includes("gemini_api_key") || lower.includes("no account quota");
}

function apiKeyQuotaResult(): ProviderUsageResult {
  return {
    supported: true,
    usage: {
      status: "error",
      message: "GEMINI_API_KEY sign-in has no Antigravity subscription quota.",
      planLabel: "GEMINI_API_KEY",
      accountEmail: null,
    },
  };
}

export function normalizeAntigravityUsageOutput(stdout: string): ProviderUsageResult {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: "Antigravity CLI returned empty usage output.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch {
    if (isUnauthenticatedFailure(trimmed)) return { supported: true, usage: { status: "unauthenticated" } };
    if (isExpiredFailure(trimmed)) return { supported: true, usage: { status: "expired" } };
    return {
      supported: true,
      usage: {
        status: "error",
        message: extractCommandFailureMessage(trimmed) ?? "Antigravity CLI returned invalid usage JSON.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  const parsed = agyUsageCommandSchema.safeParse(json);
  if (!parsed.success) {
    if (isUnauthenticatedFailure(trimmed)) return { supported: true, usage: { status: "unauthenticated" } };
    if (isExpiredFailure(trimmed)) return { supported: true, usage: { status: "expired" } };
    return {
      supported: true,
      usage: {
        status: "error",
        message: extractCommandFailureMessage(trimmed) ?? "Antigravity CLI returned an unrecognized usage payload.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  if (
    (parsed.data.num_turns !== undefined && parsed.data.num_turns !== 0) ||
    (parsed.data.usage !== undefined &&
      Object.values(parsed.data.usage).some((n) => typeof n === "number" && n !== 0))
  ) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: "Antigravity /usage ran model generation unexpectedly.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  const windows: Array<{
    label: string;
    usedPercent: number;
    resetsAt: string | null;
    kind: "custom";
    model: null;
  }> = [];

  const data = parsed.data.command.data;
  const groups = data.groups.length ? data.groups : [{ name: null, buckets: data.buckets ?? [] }];
  for (const group of groups) {
    for (const bucket of orderedUsageBuckets(group.buckets)) {
      windows.push({
        label: formatBucketWindowLabel(group.name, bucket),
        usedPercent: clampUsedPercent(bucket.remaining_fraction ?? 0),
        resetsAt: normalizeResetIso(bucket.reset_time),
        kind: "custom",
        model: null,
      });
    }
  }

  return {
    supported: true,
    usage: {
      status: "ok",
      planLabel: data.plan?.trim() ?? null,
      accountEmail: null,
      windows,
    },
  };
}

const fnIds = new WeakMap<Function, number>();
let nextFnId = 1;

function fnIdentity(fn: Function | undefined): number {
  if (!fn) return 0;
  let id = fnIds.get(fn);
  if (id === undefined) {
    id = nextFnId;
    nextFnId += 1;
    fnIds.set(fn, id);
  }
  return id;
}

function buildUsageProbeKey(
  command: string,
  cwd: string,
  env: Record<string, string>,
  execFn: Function | undefined,
  resolveFn: Function | undefined,
): string {
  const envDigest = createHash("sha256")
    .update(JSON.stringify(Object.entries(env).sort(([a], [b]) => a.localeCompare(b))))
    .digest("hex");
  return `${command}\0${cwd}\0${envDigest}\0${fnIdentity(execFn)}\0${fnIdentity(resolveFn)}`;
}

const pendingUsageProbes = new Map<string, Promise<ProviderUsageResult>>();

export async function readAntigravityProviderUsage(options?: {
  command?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Per-caller detach signal; never aborts the shared child subprocess for other callers. */
  signal?: AbortSignal;
  /** Host shutdown signal bound to the shared child subprocess. */
  disposeSignal?: AbortSignal;
  execFile?: (
    ...args: Parameters<typeof experimental_execHostFile>
  ) => Promise<Awaited<ReturnType<typeof experimental_execHostFile>>>;
  resolveCommand?: (command: string, opts?: { cwd?: string; env?: NodeJS.ProcessEnv }) => string | null;
}): Promise<ProviderUsageResult> {
  if (options?.signal?.aborted) {
    throw createAbortError(options.signal);
  }
  if (options?.disposeSignal?.aborted) {
    throw createAbortError(options.disposeSignal);
  }
  const command = options?.command ?? "agy";
  const cwd = options?.cwd ?? process.cwd();
  const env = sanitizeSubprocessEnv(options?.env);
  const resolveCommand = options?.resolveCommand ?? resolveAntigravityCommand;
  const execFile = options?.execFile ?? experimental_execHostFile;
  const disposeSignal = options?.disposeSignal;
  const probeKey = buildUsageProbeKey(command, cwd, env, options?.execFile, options?.resolveCommand);

  let pending = pendingUsageProbes.get(probeKey);
  if (!pending) {
    pending = (async (): Promise<ProviderUsageResult> => {
      try {
        const resolvedCommand = command ? resolveCommand(command, { cwd, env }) : null;
        if (!resolvedCommand) {
          return { supported: true, usage: { status: "not_installed" } };
        }
        const usageArgs = ["-p", "/usage", "--output-format", "json", ...resolveAntigravityProfileArgs(env)];
        const { stdout, stderr } = await execFile(resolvedCommand, usageArgs, {
          cwd,
          env,
          timeout: USAGE_TIMEOUT_MS,
          maxBuffer: 1024 * 1024,
          ...(disposeSignal ? { signal: disposeSignal } : {}),
        });
        const combined = `${stdout}\n${stderr}`;
        const normalized = normalizeAntigravityUsageOutput(stdout);
        const usage = normalized.usage as { status: string };
        if (usage.status === "error" && isApiKeyQuotaFailure(combined)) {
          return apiKeyQuotaResult();
        }
        if (usage.status === "error" && isUnauthenticatedFailure(combined)) {
          return { supported: true, usage: { status: "unauthenticated" } };
        }
        if (usage.status === "error" && isExpiredFailure(combined)) {
          return { supported: true, usage: { status: "expired" } };
        }
        return normalized;
      } catch (error) {
        if (disposeSignal?.aborted) {
          throw createAbortError(disposeSignal);
        }
        const errno = error && typeof error === "object" && "code" in error ? error.code : undefined;
        if (errno === "ENOENT") {
          return { supported: true, usage: { status: "not_installed" } };
        }
        const stdout =
          error && typeof error === "object" && "stdout" in error && typeof error.stdout === "string" ? error.stdout : "";
        const stderr =
          error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
        const message = error instanceof Error ? error.message : String(error);
        const combined = `${message}\n${stdout}\n${stderr}`;
        if (isApiKeyQuotaFailure(combined)) {
          return apiKeyQuotaResult();
        }
        if (isUnauthenticatedFailure(combined)) {
          return { supported: true, usage: { status: "unauthenticated" } };
        }
        if (isExpiredFailure(combined)) {
          return { supported: true, usage: { status: "expired" } };
        }
        if (stdout.trim()) {
          const normalized = normalizeAntigravityUsageOutput(stdout);
          if ((normalized.usage as { status: string }).status === "ok") return normalized;
        }
        return {
          supported: true,
          usage: {
            status: "error",
            message: extractCommandFailureMessage(combined) || "Antigravity CLI usage could not be collected.",
            planLabel: null,
            accountEmail: null,
          },
        };
      }
    })().finally(() => {
      if (pendingUsageProbes.get(probeKey) === pending) {
        pendingUsageProbes.delete(probeKey);
      }
    });
    pending.catch(() => {});
    pendingUsageProbes.set(probeKey, pending);
  }

  return raceWithCallerSignal(pending, options?.signal);
}
