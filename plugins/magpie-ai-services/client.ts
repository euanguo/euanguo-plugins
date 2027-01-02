export type ReasoningEffortSetting = "none" | "default" | "low";

export interface RawMagpieSettings {
  readonly baseUrl?: string | undefined;
  readonly model?: string | undefined;
  readonly apiKey?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly maxTokens?: number | undefined;
  readonly temperature?: number | undefined;
  readonly statusTimeoutMs?: number | undefined;
}

export interface MagpieConfig {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly reasoningEffort: ReasoningEffortSetting;
  readonly maxTokens: number;
  readonly temperature: number;
  readonly statusTimeoutMs: number;
}

export type MagpieStatusResult =
  | { readonly ready: true }
  | { readonly ready: false; readonly message: string };

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export const DEFAULT_BASE_URL = "http://127.0.0.1:3425/v1";
export const DEFAULT_MODEL = "group/deepseek-v4.1-flash-free";
export const DEFAULT_REASONING_EFFORT: ReasoningEffortSetting = "none";
export const DEFAULT_MAX_TOKENS = 512;
export const DEFAULT_TEMPERATURE = 0.2;
export const DEFAULT_STATUS_TIMEOUT_MS = 1500;

const MAX_ERROR_BODY_CHARS = 300;
const VALID_REASONING_EFFORTS = new Set<ReasoningEffortSetting>([
  "none",
  "default",
  "low",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Base URL must not be empty");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Base URL: ${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Base URL must use http:// or https://");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Base URL must not contain embedded credentials");
  }
  return parsed.toString().replace(/\/+$/, "");
}

function resolveFiniteRange(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
  label: string,
  integer: boolean,
): number {
  const candidate = value === undefined ? fallback : value;
  if (typeof candidate !== "number" || !Number.isFinite(candidate)) {
    throw new Error(`${label} must be a finite number`);
  }
  if (integer && !Number.isInteger(candidate)) {
    throw new Error(`${label} must be an integer`);
  }
  if (candidate < min || candidate > max) {
    throw new Error(`${label} must be between ${min} and ${max}`);
  }
  return candidate;
}

export function resolveMagpieConfig(raw: RawMagpieSettings): MagpieConfig {
  const baseUrl = normalizeBaseUrl(raw.baseUrl ?? DEFAULT_BASE_URL);
  const model = (raw.model ?? DEFAULT_MODEL).trim();
  if (!model) {
    throw new Error("Model must not be empty");
  }
  const apiKey = (raw.apiKey ?? "").trim();
  const effortRaw = (raw.reasoningEffort ?? DEFAULT_REASONING_EFFORT).trim();
  if (!VALID_REASONING_EFFORTS.has(effortRaw as ReasoningEffortSetting)) {
    throw new Error(`Unsupported reasoningEffort: ${effortRaw}`);
  }
  return {
    baseUrl,
    model,
    apiKey,
    reasoningEffort: effortRaw as ReasoningEffortSetting,
    maxTokens: resolveFiniteRange(
      raw.maxTokens,
      DEFAULT_MAX_TOKENS,
      16,
      4096,
      "maxTokens",
      true,
    ),
    temperature: resolveFiniteRange(
      raw.temperature,
      DEFAULT_TEMPERATURE,
      0,
      2,
      "temperature",
      false,
    ),
    statusTimeoutMs: resolveFiniteRange(
      raw.statusTimeoutMs,
      DEFAULT_STATUS_TIMEOUT_MS,
      300,
      10_000,
      "statusTimeoutMs",
      true,
    ),
  };
}

export function redactSecret(text: string, secret: string): string {
  let out = text;
  if (secret) {
    out = out.split(secret).join("[REDACTED]");
  }
  out = out.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[REDACTED]");
  return out;
}

function buildAuthHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

export function buildChatCompletionRequest(
  config: MagpieConfig,
  prompt: string,
): { readonly url: string; readonly init: RequestInit } {
  const body: Record<string, unknown> = {
    model: config.model,
    messages: [{ role: "user", content: prompt }],
    max_tokens: config.maxTokens,
    temperature: config.temperature,
  };
  if (config.reasoningEffort !== "default") {
    body.reasoning_effort = config.reasoningEffort;
  }
  return {
    url: `${config.baseUrl}/chat/completions`,
    init: {
      method: "POST",
      headers: {
        ...buildAuthHeaders(config.apiKey),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    },
  };
}

function extractMessageContent(content: unknown): string {
  if (typeof content === "string") {
    return content.trim();
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (isPlainRecord(item) && typeof item.text === "string") {
        parts.push(item.text);
      }
    }
    return parts.join("").trim();
  }
  return "";
}

export function extractCompletionText(payload: unknown): string {
  if (!isPlainRecord(payload)) {
    throw new Error("Invalid completion response: expected JSON object");
  }
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error("Invalid completion response: missing choices");
  }
  const first = choices[0];
  if (!isPlainRecord(first) || !isPlainRecord(first.message)) {
    throw new Error("Invalid completion response: missing choices[0].message");
  }
  const text = extractMessageContent(first.message.content);
  if (text.length > 0) {
    return text;
  }
  const hasReasoning =
    typeof first.message.reasoning_content === "string" &&
    first.message.reasoning_content.trim().length > 0;
  if (first.finish_reason === "length" && hasReasoning) {
    throw new Error(
      "Model exhausted maxTokens on reasoning_content and returned empty content; raise maxTokens or pick a non-reasoning model",
    );
  }
  throw new Error("Completion response returned empty content");
}

function formatErrorMessage(err: unknown, apiKey: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactSecret(raw, apiKey).slice(0, MAX_ERROR_BODY_CHARS);
}

export async function completeWithMagpie(
  raw: RawMagpieSettings,
  prompt: string,
  options: { readonly signal: AbortSignal },
  fetchFn: FetchLike = fetch,
): Promise<string> {
  if (!prompt.trim()) {
    throw new Error("Prompt must not be empty");
  }
  const config = resolveMagpieConfig(raw);
  const { url, init } = buildChatCompletionRequest(config, prompt);
  const res = await fetchFn(url, { ...init, signal: options.signal });
  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    const summary = redactSecret(errBody.trim(), config.apiKey).slice(
      0,
      MAX_ERROR_BODY_CHARS,
    );
    throw new Error(
      summary
        ? `Magpie HTTP ${res.status}: ${summary}`
        : `Magpie HTTP ${res.status}`,
    );
  }
  const payload: unknown = await res.json();
  return extractCompletionText(payload);
}

export async function checkMagpieStatus(
  raw: RawMagpieSettings,
  fetchFn: FetchLike = fetch,
): Promise<MagpieStatusResult> {
  let config: MagpieConfig;
  try {
    config = resolveMagpieConfig(raw);
  } catch (err) {
    return { ready: false, message: formatErrorMessage(err, raw.apiKey ?? "") };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(
      new Error(`Timed out after ${config.statusTimeoutMs}ms`),
    );
  }, config.statusTimeoutMs);

  try {
    const res = await fetchFn(`${config.baseUrl}/models`, {
      method: "GET",
      headers: buildAuthHeaders(config.apiKey),
      signal: controller.signal,
    });
    void res.body?.cancel().catch(() => undefined);
    if (!res.ok) {
      return {
        ready: false,
        message: `Gateway at ${config.baseUrl} returned HTTP ${res.status}`,
      };
    }
    return { ready: true };
  } catch (err) {
    return {
      ready: false,
      message: `Gateway unreachable at ${config.baseUrl}: ${formatErrorMessage(err, config.apiKey)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
