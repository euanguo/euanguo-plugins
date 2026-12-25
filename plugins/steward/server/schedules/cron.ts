import { CronExpressionParser } from "cron-parser";
import { stewardInvalid } from "../rpc-errors.ts";

/**
 * Parse a cron expression (and optional IANA timezone) with cron-parser@5 and
 * return the next scheduled execution timestamp in epoch milliseconds.
 */
export function computeNextCronRunAt(
  cronExpr: string,
  timezone?: string | null,
  currentDateMs = Date.now(),
): number {
  const trimmed = cronExpr.trim();
  if (!trimmed) {
    throw stewardInvalid("A cron schedule requires a non-empty cronExpr.");
  }
  const tz = timezone?.trim();
  try {
    const parsed = CronExpressionParser.parse(trimmed, {
      currentDate: new Date(currentDateMs),
      ...(tz ? { tz } : {}),
    });
    const next = parsed.next().getTime();
    if (!Number.isFinite(next)) {
      throw new Error("Next run timestamp was not finite.");
    }
    return next;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw stewardInvalid(`Invalid cron expression "${trimmed}"${tz ? ` (tz=${tz})` : ""}: ${detail}`);
  }
}
