const RATE_LIMIT_PATTERNS: readonly RegExp[] = [
  /\b429\b/u,
  /rate[\s_-]?limit/iu,
  /\bquota\b/iu,
  /too many requests/iu,
  /\boverloaded\b/iu,
  /\bcapacity\b/iu,
  /credit balance/iu,
  /\bthrottl/iu,
];

export function isRateLimitOrQuotaError(
  errorText: string | null | undefined,
): boolean {
  if (!errorText) return false;
  return RATE_LIMIT_PATTERNS.some((re) => re.test(errorText));
}

export function summarizeWorkerOutput(
  text: string | null | undefined,
  maxChars = 1800,
): string {
  const trimmed = (text ?? "").trim();
  if (!trimmed) {
    return "Completed without assistant text output.";
  }
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`;
}
