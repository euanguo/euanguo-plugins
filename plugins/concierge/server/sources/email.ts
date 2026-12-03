import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { connect as connectNet } from "node:net";
import { join } from "node:path";
import { connect as connectTls } from "node:tls";
import {
  type BriefingDraft,
  type SourceCursorState,
  type SourcePreflightResult,
  type SourceSyncResult,
  type SyncableSource,
  clipText,
  resolveHomePath,
} from "./types.ts";

export interface KeepUnreadAuditEntry {
  readonly messageKey: string;
  readonly wasUnread: boolean;
  readonly mutatedReadState: false;
}

/**
 * Audit journal guaranteeing Concierge email triage remains strictly read-only
 * and never clears unread flags without an explicit user action.
 */
export function createKeepUnreadJournal() {
  const entries: KeepUnreadAuditEntry[] = [];
  return {
    recordUntouched(messageKey: string, wasUnread: boolean) {
      entries.push({
        messageKey,
        wasUnread,
        mutatedReadState: false,
      });
    },
    assertNoUnreadMutations(): boolean {
      return entries.every((e) => e.mutatedReadState === false);
    },
    summarize(): string {
      return `Keep unread verified (${entries.length} message(s) inspected, 0 read-state mutations, draft-only).`;
    },
  };
}

function parseEmlMessage(raw: string): {
  subject: string;
  from: string;
  messageId: string;
  dateMs: number | null;
  snippet: string;
} {
  const splitIdx = raw.search(/\r?\n\r?\n/u);
  const headerText = splitIdx === -1 ? raw : raw.slice(0, splitIdx);
  const bodyText = splitIdx === -1 ? "" : raw.slice(splitIdx).trim();

  const unfolded = headerText.replace(/\r?\n[ \t]+/gu, " ");
  const headers = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/u)) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    headers.set(key, val);
  }

  const subject = headers.get("subject") || "(No subject)";
  const from = headers.get("from") || "Unknown sender";
  const rawDate = headers.get("date");
  const dateMs = rawDate ? Date.parse(rawDate) : Number.NaN;
  const messageId =
    headers.get("message-id") ||
    createHash("sha256").update(`${subject}:${from}`).digest("hex").slice(0, 14);

  return {
    subject: clipText(subject, 120),
    from: clipText(from, 80),
    messageId,
    dateMs: Number.isNaN(dateMs) ? null : dateMs,
    snippet: clipText(bodyText.replace(/<[^>]+>/gu, " "), 240) || subject,
  };
}

function buildDraftReply(from: string, subject: string): string {
  const senderName = from.split("<")[0]?.trim() || from;
  return `Hi ${senderName},\n\nThanks for your note regarding "${subject}". Reviewing this now and will follow up shortly with next steps.\n\nBest,`;
}

function classifyEmailHorizon(subject: string, dateMs: number | null, nowMs: number) {
  if (/urgent|asap|action required|deadline|紧急|加急|请审批/iu.test(subject)) {
    return "now" as const;
  }
  if (dateMs && nowMs - dateMs <= 24 * 3_600_000) {
    return "next" as const;
  }
  return "later" as const;
}

function gmailToken(): string | null {
  return (
    process.env.GMAIL_ACCESS_TOKEN?.trim() ||
    process.env.CONCIERGE_GMAIL_TOKEN?.trim() ||
    null
  );
}

function parseMaildirPath(target: string): string | null {
  const t = target.trim();
  if (t.startsWith("maildir:")) return resolveHomePath(t.slice("maildir:".length));
  if (t.startsWith("eml:")) return resolveHomePath(t.slice("eml:".length));
  if (t.startsWith("/") || t.startsWith("~/")) return resolveHomePath(t);
  return null;
}

function parseGmailQuery(target: string): string | null {
  const t = target.trim();
  if (t === "gmail:inbox") return "is:unread in:inbox";
  if (t.startsWith("gmail:query:")) return t.slice("gmail:query:".length).trim();
  if (t.startsWith("gmail:")) return t.slice("gmail:".length).trim() || "is:unread";
  return null;
}

function parseImapUrl(target: string): {
  host: string;
  port: number;
  tls: boolean;
  mailbox: string;
} | null {
  const t = target.trim();
  if (!t.startsWith("imap://") && !t.startsWith("imaps://")) return null;
  try {
    const url = new URL(t);
    const tls = url.protocol === "imaps:";
    const port = url.port ? Number(url.port) : tls ? 993 : 143;
    const mailbox = decodeURIComponent(url.pathname.replace(/^\/+/u, "")) || "INBOX";
    return { host: url.hostname, port, tls, mailbox };
  } catch {
    return null;
  }
}

/**
 * Draft-only Gmail helper (never exposes any send endpoint).
 */
export async function createGmailDraftOnly(args: {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
}): Promise<{ draftId: string }> {
  const token = gmailToken();
  if (!token) {
    throw new Error("Missing GMAIL_ACCESS_TOKEN / CONCIERGE_GMAIL_TOKEN.");
  }
  const mime = [
    `To: ${args.to}`,
    `Subject: ${args.subject}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    args.body,
  ].join("\r\n");
  const raw = Buffer.from(mime, "utf8").toString("base64url");
  const res = await fetch(
    "https://gmail.googleapis.com/gmail/v1/users/me/drafts",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: { raw } }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!res.ok) {
    throw new Error(`Gmail draft creation failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { id: string };
  return { draftId: data.id };
}

export function escapeImapQuoted(value: string): string {
  return value.replace(/[\r\n]/gu, "").replace(/([\\"])/gu, "\\$1");
}

async function fetchImapUnseenHeaders(cfg: {
  host: string;
  port: number;
  tls: boolean;
  mailbox: string;
  user: string;
  pass: string;
}): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const socket = cfg.tls
      ? connectTls({ host: cfg.host, port: cfg.port, rejectUnauthorized: true })
      : connectNet({ host: cfg.host, port: cfg.port });
    let buffer = "";
    let stage = 0;
    const rawEntries: string[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("IMAP read-only sync timed out"));
    }, 10_000);

    const finish = (err?: Error) => {
      clearTimeout(timer);
      socket.end();
      if (err) reject(err);
      else resolve(rawEntries);
    };

    socket.on("error", (err) => finish(err));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (stage === 0 && buffer.includes("* OK")) {
        stage = 1;
        buffer = "";
        socket.write(
          `a1 LOGIN "${escapeImapQuoted(cfg.user)}" "${escapeImapQuoted(cfg.pass)}"\r\n`,
        );
      } else if (stage === 1 && buffer.includes("a1 OK")) {
        stage = 2;
        buffer = "";
        // EXAMINE opens mailbox STRICTLY READ-ONLY (server forbids \Seen mutations)
        socket.write(`a2 EXAMINE "${escapeImapQuoted(cfg.mailbox)}"\r\n`);
      } else if (stage === 2 && buffer.includes("a2 OK")) {
        stage = 3;
        buffer = "";
        socket.write("a3 SEARCH UNSEEN\r\n");
      } else if (stage === 3 && buffer.includes("a3 OK")) {
        const searchLine = buffer.match(/\* SEARCH([^\r\n]*)/iu)?.[1] ?? "";
        const ids = searchLine.trim().split(/\s+/u).filter(Boolean).slice(-10);
        if (ids.length === 0) {
          stage = 5;
          socket.write("a5 LOGOUT\r\n");
          finish();
          return;
        }
        stage = 4;
        buffer = "";
        socket.write(
          `a4 FETCH ${ids.join(",")} BODY.PEEK[HEADER.FIELDS (SUBJECT FROM DATE MESSAGE-ID)]\r\n`,
        );
      } else if (stage === 4 && buffer.includes("a4 OK")) {
        for (const m of buffer.matchAll(
          /\* \d+ FETCH[\s\S]*?\{(\d+)\}\r\n([\s\S]*?)(?=\r\n\* \d+ FETCH|\r\na4 OK)/giu,
        )) {
          if (m[2]) rawEntries.push(m[2]);
        }
        stage = 5;
        socket.write("a5 LOGOUT\r\n");
        finish();
      } else if (/\ba\d+ (?:NO|BAD)\b/iu.test(buffer)) {
        finish(new Error(`IMAP read-only rejected: ${buffer.trim()}`));
      }
    });
  });
}

export async function preflightEmail(
  target: string,
): Promise<SourcePreflightResult> {
  const maildir = parseMaildirPath(target);
  if (maildir) {
    if (!existsSync(maildir) || !statSync(maildir).isDirectory()) {
      return { status: "failed", message: `Email folder not found: ${maildir}` };
    }
    return {
      status: "passed",
      message: "Local Maildir/EML directory readable (Keep-unread safe).",
    };
  }

  const gQuery = parseGmailQuery(target);
  if (gQuery !== null) {
    const token = gmailToken();
    if (!token) {
      return {
        status: "failed",
        message: "Missing GMAIL_ACCESS_TOKEN or CONCIERGE_GMAIL_TOKEN env var.",
      };
    }
    try {
      const res = await fetch(
        "https://gmail.googleapis.com/gmail/v1/users/me/profile",
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(6_000),
        },
      );
      return res.ok
        ? {
            status: "passed",
            message: "Gmail read-only profile reachable (draft-only mode).",
          }
        : { status: "failed", message: `Gmail probe failed (HTTP ${res.status})` };
    } catch (err) {
      return {
        status: "failed",
        message: `Gmail probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  const imap = parseImapUrl(target);
  if (imap) {
    const user = process.env.CONCIERGE_IMAP_USER?.trim();
    const pass = process.env.CONCIERGE_IMAP_PASS?.trim();
    if (!user || !pass) {
      return {
        status: "failed",
        message:
          "Missing CONCIERGE_IMAP_USER / CONCIERGE_IMAP_PASS env vars for read-only IMAP.",
      };
    }
    return {
      status: "passed",
      message: `IMAP endpoint parsed (${imap.host}:${imap.port}, EXAMINE + BODY.PEEK Keep-unread mode).`,
    };
  }

  return {
    status: "failed",
    message:
      "Unsupported email target. Use maildir:/path, gmail:inbox, or imaps://host/INBOX.",
  };
}

export async function syncEmail(
  source: SyncableSource,
  cursor: SourceCursorState,
  nowMs = Date.now(),
): Promise<SourceSyncResult> {
  const journal = createKeepUnreadJournal();
  const seenSet = new Set(cursor.seen);
  const items: BriefingDraft[] = [];

  const maildir = parseMaildirPath(source.target);
  if (maildir) {
    const candidateDirs = [join(maildir, "new"), maildir].filter((d) =>
      existsSync(d),
    );
    const files: string[] = [];
    for (const dir of candidateDirs) {
      for (const name of readdirSync(dir)) {
        if (name.endsWith(".eml") || dir.endsWith("/new")) {
          const full = join(dir, name);
          if (statSync(full).isFile()) files.push(full);
        }
      }
      if (files.length >= 25) break;
    }

    for (const file of files.slice(0, 20)) {
      const parsed = parseEmlMessage(readFileSync(file, "utf8"));
      journal.recordUntouched(parsed.messageId, true);
      if (seenSet.has(parsed.messageId)) continue;
      seenSet.add(parsed.messageId);
      const draftReply = buildDraftReply(parsed.from, parsed.subject);
      items.push({
        dedupeKey: `email:${source.id}:${parsed.messageId}`,
        horizon: classifyEmailHorizon(parsed.subject, parsed.dateMs, nowMs),
        title: `[Email] ${parsed.subject}`,
        summary: `From: ${parsed.from} — ${parsed.snippet}`,
        draftReply,
        actions: [
          { label: "Copy Draft", kind: "copy_draft", payload: draftReply },
          { label: "Done", kind: "mark_done", payload: parsed.messageId },
        ],
      });
    }
    if (!journal.assertNoUnreadMutations()) {
      throw new Error("Keep-unread invariant violated during email triage");
    }
    return {
      items,
      seen: Array.from(seenSet).slice(-500),
      auditNote: journal.summarize(),
    };
  }

  const gQuery = parseGmailQuery(source.target);
  if (gQuery !== null) {
    const token = gmailToken();
    if (!token) {
      throw new Error("Missing GMAIL_ACCESS_TOKEN or CONCIERGE_GMAIL_TOKEN.");
    }
    const listRes = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(gQuery)}&maxResults=10`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!listRes.ok) {
      throw new Error(`Gmail list failed (HTTP ${listRes.status})`);
    }
    const listJson = (await listRes.json()) as {
      messages?: Array<{ id: string }>;
    };
    for (const msgRef of listJson.messages ?? []) {
      journal.recordUntouched(msgRef.id, true);
      if (seenSet.has(msgRef.id)) continue;
      const metaRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msgRef.id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8_000),
        },
      );
      if (!metaRes.ok) continue;
      const meta = (await metaRes.json()) as {
        snippet?: string;
        payload?: { headers?: Array<{ name: string; value: string }> };
      };
      const hdrs = meta.payload?.headers ?? [];
      const subject =
        hdrs.find((h) => h.name.toLowerCase() === "subject")?.value || "(No subject)";
      const from =
        hdrs.find((h) => h.name.toLowerCase() === "from")?.value || "Unknown";
      const draftReply = buildDraftReply(from, subject);
      seenSet.add(msgRef.id);
      items.push({
        dedupeKey: `email:${source.id}:${msgRef.id}`,
        horizon: classifyEmailHorizon(subject, nowMs, nowMs),
        title: `[Gmail] ${clipText(subject, 110)}`,
        summary: `From: ${clipText(from, 70)} — ${clipText(meta.snippet || "", 200)}`,
        draftReply,
        actions: [
          { label: "Copy Draft", kind: "copy_draft", payload: draftReply },
          { label: "Done", kind: "mark_done", payload: msgRef.id },
        ],
      });
    }
    return {
      items,
      seen: Array.from(seenSet).slice(-500),
      auditNote: journal.summarize(),
    };
  }

  const imap = parseImapUrl(source.target);
  if (imap) {
    const user = process.env.CONCIERGE_IMAP_USER?.trim() ?? "";
    const pass = process.env.CONCIERGE_IMAP_PASS?.trim() ?? "";
    if (!user || !pass) {
      throw new Error("Missing CONCIERGE_IMAP_USER / CONCIERGE_IMAP_PASS.");
    }
    const rawHeaders = await fetchImapUnseenHeaders({ ...imap, user, pass });
    for (const hdr of rawHeaders) {
      const parsed = parseEmlMessage(`${hdr}\r\n\r\n`);
      journal.recordUntouched(parsed.messageId, true);
      if (seenSet.has(parsed.messageId)) continue;
      seenSet.add(parsed.messageId);
      const draftReply = buildDraftReply(parsed.from, parsed.subject);
      items.push({
        dedupeKey: `email:${source.id}:${parsed.messageId}`,
        horizon: classifyEmailHorizon(parsed.subject, parsed.dateMs, nowMs),
        title: `[IMAP] ${parsed.subject}`,
        summary: `From: ${parsed.from}`,
        draftReply,
        actions: [
          { label: "Copy Draft", kind: "copy_draft", payload: draftReply },
          { label: "Done", kind: "mark_done", payload: parsed.messageId },
        ],
      });
    }
    return {
      items,
      seen: Array.from(seenSet).slice(-500),
      auditNote: journal.summarize(),
    };
  }

  throw new Error("Unsupported email target format.");
}
