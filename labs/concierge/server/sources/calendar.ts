import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import {
  type BriefingDraft,
  type SourceCursorState,
  type SourcePreflightResult,
  type SourceSyncResult,
  type SyncableSource,
  clipText,
  resolveHomePath,
} from "./types.ts";

const execFileAsync = promisify(execFile);

export interface ParsedCalendarEvent {
  readonly uid: string;
  readonly summary: string;
  readonly startMs: number;
  readonly endMs: number | null;
  readonly location: string | null;
  readonly description: string | null;
}

function parseIcsTimestamp(raw: string): number | null {
  const val = raw.trim();
  // YYYYMMDDTHHMMSSZ or YYYYMMDDTHHMMSS
  const dtMatch = val.match(
    /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/u,
  );
  if (dtMatch) {
    const [, y, m, d, hh, mm, ss, z] = dtMatch;
    if (z === "Z") {
      return Date.UTC(
        Number(y),
        Number(m) - 1,
        Number(d),
        Number(hh),
        Number(mm),
        Number(ss),
      );
    }
    return new Date(
      Number(y),
      Number(m) - 1,
      Number(d),
      Number(hh),
      Number(mm),
      Number(ss),
    ).getTime();
  }
  const dateOnly = val.match(/^(\d{4})(\d{2})(\d{2})$/u);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    return new Date(Number(y), Number(m) - 1, Number(d), 9, 0, 0).getTime();
  }
  return null;
}

export function parseIcsEvents(icsText: string): ParsedCalendarEvent[] {
  const unfolded = icsText.replace(/\r?\n[ \t]/gu, "");
  const lines = unfolded.split(/\r?\n/u);
  const events: ParsedCalendarEvent[] = [];

  let inEvent = false;
  let uid = "";
  let summary = "";
  let startMs: number | null = null;
  let endMs: number | null = null;
  let location: string | null = null;
  let description: string | null = null;

  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      inEvent = true;
      uid = "";
      summary = "";
      startMs = null;
      endMs = null;
      location = null;
      description = null;
      continue;
    }
    if (line === "END:VEVENT") {
      if (inEvent && startMs !== null) {
        const eventUid =
          uid ||
          createHash("sha256")
            .update(`${summary}:${startMs}`)
            .digest("hex")
            .slice(0, 12);
        events.push({
          uid: eventUid,
          summary: summary || "(Calendar Event)",
          startMs,
          endMs,
          location,
          description,
        });
      }
      inEvent = false;
      continue;
    }
    if (!inEvent) continue;

    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const keyPart = line.slice(0, colonIdx).split(";")[0]?.toUpperCase() ?? "";
    const val = line
      .slice(colonIdx + 1)
      .replace(/\\n/gu, " ")
      .replace(/\\,/gu, ",")
      .trim();

    if (keyPart === "UID") uid = val;
    else if (keyPart === "SUMMARY") summary = val;
    else if (keyPart === "DTSTART") startMs = parseIcsTimestamp(val);
    else if (keyPart === "DTEND") endMs = parseIcsTimestamp(val);
    else if (keyPart === "LOCATION") location = val || null;
    else if (keyPart === "DESCRIPTION") description = val || null;
  }

  return events;
}

function classifyCalendarHorizon(
  startMs: number,
  endMs: number | null,
  nowMs: number,
): BriefingDraft["horizon"] | null {
  const effectiveEnd = endMs ?? startMs + 3_600_000;
  if (effectiveEnd < nowMs - 5 * 60_000) return null;
  const deltaMs = startMs - nowMs;
  if (deltaMs <= 15 * 60_000) return "now";
  if (deltaMs <= 12 * 3_600_000) return "next";
  if (deltaMs <= 7 * 86_400_000) return "later";
  return null;
}

function eventsToBriefings(
  sourceId: string,
  events: readonly ParsedCalendarEvent[],
  nowMs: number,
): BriefingDraft[] {
  const items: BriefingDraft[] = [];
  for (const ev of events) {
    const horizon = classifyCalendarHorizon(ev.startMs, ev.endMs, nowMs);
    if (!horizon) continue;
    const startLabel = new Date(ev.startMs).toLocaleString();
    const parts = [
      startLabel,
      ev.location ? `@ ${ev.location}` : null,
      ev.description ? clipText(ev.description, 180) : null,
    ].filter(Boolean);

    items.push({
      dedupeKey: `cal:${sourceId}:${ev.uid}`,
      horizon,
      title: clipText(ev.summary, 120),
      summary: parts.join(" · "),
      actions: [{ label: "Done", kind: "mark_done", payload: ev.uid }],
    });
    if (items.length >= 20) break;
  }
  return items;
}

function googleCalendarToken(): string | null {
  return (
    process.env.GOOGLE_CALENDAR_ACCESS_TOKEN?.trim() ||
    process.env.CONCIERGE_GOOGLE_CALENDAR_TOKEN?.trim() ||
    null
  );
}

function isMacCalendarTarget(target: string): boolean {
  const t = target.trim().toLowerCase();
  return t === "calendar:macos" || t === "macos://calendar" || t === "macos";
}

function parseGoogleCalendarId(target: string): string | null {
  const t = target.trim();
  if (t.startsWith("google-calendar:")) {
    return t.slice("google-calendar:".length).trim() || "primary";
  }
  if (t.startsWith("gcal:")) {
    return t.slice("gcal:".length).trim() || "primary";
  }
  return null;
}

export async function preflightCalendar(
  target: string,
): Promise<SourcePreflightResult> {
  const trimmed = target.trim();
  if (!trimmed) {
    return { status: "failed", message: "Calendar target is empty." };
  }

  if (isMacCalendarTarget(trimmed)) {
    if (process.platform !== "darwin") {
      return {
        status: "failed",
        message: "macOS native Calendar adapter requires macOS (darwin).",
      };
    }
    try {
      await execFileAsync("osascript", ["-e", "return 1"], { timeout: 4_000 });
      return {
        status: "passed",
        message: "macOS osascript ready (read-only Calendar queries).",
      };
    } catch (err) {
      return {
        status: "failed",
        message: `macOS Calendar check failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  const gcalId = parseGoogleCalendarId(trimmed);
  if (gcalId !== null) {
    const token = googleCalendarToken();
    if (!token) {
      return {
        status: "failed",
        message:
          "Missing GOOGLE_CALENDAR_ACCESS_TOKEN (or CONCIERGE_GOOGLE_CALENDAR_TOKEN) env var.",
      };
    }
    try {
      const res = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(gcalId)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(6_000),
        },
      );
      if (res.ok) {
        return {
          status: "passed",
          message: `Google Calendar reachable (${gcalId}, read-only)`,
        };
      }
      return {
        status: "failed",
        message: `Google Calendar returned HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        status: "failed",
        message: `Google Calendar probe failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("webcal://")
  ) {
    const httpUrl = trimmed.replace(/^webcal:\/\//iu, "https://");
    try {
      let res = await fetch(httpUrl, {
        method: "HEAD",
        signal: AbortSignal.timeout(6_000),
      });
      if (res.status === 405 || res.status === 501) {
        res = await fetch(httpUrl, {
          method: "GET",
          signal: AbortSignal.timeout(6_000),
        });
      }
      return res.ok || res.status === 304
        ? { status: "passed", message: `ICS feed reachable (${res.status})` }
        : { status: "failed", message: `ICS URL returned HTTP ${res.status}` };
    } catch (err) {
      return {
        status: "failed",
        message: `ICS URL error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  const resolved = resolveHomePath(trimmed);
  if (!existsSync(resolved)) {
    return { status: "failed", message: `ICS file not found: ${resolved}` };
  }
  const text = readFileSync(resolved, "utf8");
  const count = parseIcsEvents(text).length;
  return {
    status: "passed",
    message: `Local ICS readable (${count} event(s) parsed)`,
  };
}

export async function syncCalendar(
  source: SyncableSource,
  _cursor: SourceCursorState,
  nowMs = Date.now(),
): Promise<SourceSyncResult> {
  const trimmed = source.target.trim();

  if (isMacCalendarTarget(trimmed)) {
    const script = [
      'const app = Application("Calendar");',
      "const now = new Date();",
      "const end = new Date(now.getTime() + 48 * 3600 * 1000);",
      "const out = [];",
      "for (const cal of app.calendars()) {",
      "  const evs = cal.events.whose({ _and: [{ startDate: { _greaterThan: new Date(now.getTime() - 3600000) } }, { startDate: { _lessThan: end } }] })();",
      "  for (const ev of evs) {",
      "    out.push({ uid: String(ev.uid()), summary: String(ev.summary()), startMs: ev.startDate().getTime(), endMs: ev.endDate() ? ev.endDate().getTime() : null, location: ev.location() ? String(ev.location()) : null, description: null });",
      "  }",
      "}",
      "JSON.stringify(out);",
    ].join("\n");
    const { stdout } = await execFileAsync(
      "osascript",
      ["-l", "JavaScript", "-e", script],
      { timeout: 10_000, maxBuffer: 256 * 1024 },
    );
    const parsed = JSON.parse(stdout || "[]") as ParsedCalendarEvent[];
    return {
      items: eventsToBriefings(source.id, parsed, nowMs),
      auditNote: `macOS Calendar read-only query (${parsed.length} event(s))`,
    };
  }

  const gcalId = parseGoogleCalendarId(trimmed);
  if (gcalId !== null) {
    const token = googleCalendarToken();
    if (!token) {
      throw new Error(
        "Missing GOOGLE_CALENDAR_ACCESS_TOKEN (or CONCIERGE_GOOGLE_CALENDAR_TOKEN) env var.",
      );
    }
    const timeMin = new Date(nowMs - 30 * 60_000).toISOString();
    const timeMax = new Date(nowMs + 7 * 86_400_000).toISOString();
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(gcalId)}/events?singleEvents=true&orderBy=startTime&maxResults=20&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) {
      throw new Error(`Google Calendar sync failed (HTTP ${res.status})`);
    }
    const json = (await res.json()) as {
      items?: Array<{
        id?: string;
        summary?: string;
        location?: string;
        description?: string;
        start?: { dateTime?: string; date?: string };
        end?: { dateTime?: string; date?: string };
      }>;
    };
    const parsed: ParsedCalendarEvent[] = [];
    for (const ev of json.items ?? []) {
      const sRaw = ev.start?.dateTime ?? ev.start?.date;
      if (!sRaw) continue;
      const startMs = Date.parse(sRaw);
      if (Number.isNaN(startMs)) continue;
      const eRaw = ev.end?.dateTime ?? ev.end?.date;
      const endMs = eRaw ? Date.parse(eRaw) : null;
      parsed.push({
        uid: ev.id || `${startMs}`,
        summary: ev.summary || "(Event)",
        startMs,
        endMs: endMs && !Number.isNaN(endMs) ? endMs : null,
        location: ev.location ?? null,
        description: ev.description ?? null,
      });
    }
    return { items: eventsToBriefings(source.id, parsed, nowMs) };
  }

  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("webcal://")
  ) {
    const httpUrl = trimmed.replace(/^webcal:\/\//iu, "https://");
    const res = await fetch(httpUrl, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      throw new Error(`ICS fetch failed with HTTP ${res.status}`);
    }
    const ics = await res.text();
    const events = parseIcsEvents(ics);
    return { items: eventsToBriefings(source.id, events, nowMs) };
  }

  const resolved = resolveHomePath(trimmed);
  const ics = readFileSync(resolved, "utf8");
  const events = parseIcsEvents(ics);
  return { items: eventsToBriefings(source.id, events, nowMs) };
}
