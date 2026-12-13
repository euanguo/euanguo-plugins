import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import register from "../server.ts";
import {
  createKeepUnreadJournal,
  escapeImapQuoted,
} from "../server/sources/email.ts";

function createSourcesHarness() {
  const db = new DatabaseSync(":memory:");
  let rpcHandlers: Record<string, (...args: unknown[]) => unknown> = {};

  const bb = {
    pluginId: "concierge",
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    storage: {
      database: () => db,
      migrate: (database: DatabaseSync, migrations: string[]) => {
        for (const sql of migrations) database.exec(sql);
      },
    },
    realtime: { publish: () => {} },
    agents: { configure: () => {}, registerTool: () => {} },
    events: { on: () => {} },
    experimental_hooks: { on: () => {}, recheck: async () => {} },
    background: { schedule: () => {} },
    rpc: {
      register: (
        _contract: unknown,
        handlers: Record<string, (...args: unknown[]) => unknown>,
      ) => {
        rpcHandlers = handlers;
      },
    },
    cli: { register: () => {} },
    sdk: {
      hosts: { list: async () => [] },
      projects: { list: async () => [] },
      providers: { list: async () => [], models: async () => ({ models: [] }) },
      threads: {
        spawn: async () => ({ id: "thr_1", status: "active" }),
        send: async () => ({ queued: false }),
        get: async () => ({ id: "thr_1", status: "idle" }),
        stop: async () => ({ ok: true }),
        archive: async () => ({}),
        output: async () => ({ output: null }),
        interactions: { resolve: async () => ({}) },
        experimental_headState: async () => ({ contextWindowUsage: null }),
      },
    },
  };

  register(bb as unknown as BbPluginApi);
  return { db, rpc: rpcHandlers };
}

test("4+1 adapters run live preflight and sync RSS(ETag/304), ICS Calendar, Keep-unread Email, MD Vault, and CLI", async () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "concierge-sources-"));
  let rssHits = 0;
  const server = createServer((req, res) => {
    if (req.url === "/feed.xml") {
      rssHits += 1;
      if (req.headers["if-none-match"] === '"etag-v1"') {
        res.statusCode = 304;
        res.end();
        return;
      }
      res.setHeader("Content-Type", "application/rss+xml");
      res.setHeader("ETag", '"etag-v1"');
      res.end(
        `<rss version="2.0"><channel><title>Sample</title><item><guid>item-1</guid><title>Release Notes 2.0</title><link>https://example.com/posts/2</link><description>Zero drift updates.</description><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`,
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const h = createSourcesHarness();
  try {
    const overview = h.rpc.getWorkspace({}) as { agents: Array<{ id: string }> };
    const chief = overview.agents[0];
    assert.ok(chief);

    // 1. RSS + ETag 304 conditional cache hit
    const rssSrc = (await h.rpc.saveDataSource({
      name: "Local RSS",
      kind: "rss",
      target: `${baseUrl}/feed.xml`,
      enabled: true,
    })) as { id: string; preflightStatus: string };
    assert.equal(rssSrc.preflightStatus, "passed");

    const rssFirst = (await h.rpc.syncDataSource({ sourceId: rssSrc.id })) as {
      syncedCount: number;
    };
    assert.equal(rssFirst.syncedCount, 1);

    const rssSecond = (await h.rpc.syncDataSource({ sourceId: rssSrc.id })) as {
      syncedCount: number;
      auditNote: string | null;
    };
    assert.equal(rssSecond.syncedCount, 0);
    assert.ok(rssSecond.auditNote?.includes("304"));
    assert.ok(rssHits >= 2);

    // 2. Local ICS Calendar (event starting in 10 min -> "now")
    const nowPlus10 = new Date(Date.now() + 10 * 60_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const dtStart = `${nowPlus10.getUTCFullYear()}${pad(nowPlus10.getUTCMonth() + 1)}${pad(nowPlus10.getUTCDate())}T${pad(nowPlus10.getUTCHours())}${pad(nowPlus10.getUTCMinutes())}00Z`;
    const icsPath = join(tmpRoot, "personal.ics");
    writeFileSync(
      icsPath,
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        "UID:ev-now-1",
        "SUMMARY:Design Sync",
        `DTSTART:${dtStart}`,
        "LOCATION:Studio A",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    );
    const calSrc = (await h.rpc.saveDataSource({
      name: "Personal ICS",
      kind: "calendar",
      target: icsPath,
      enabled: true,
    })) as { id: string; preflightStatus: string };
    assert.equal(calSrc.preflightStatus, "passed");
    await h.rpc.syncDataSource({ sourceId: calSrc.id });

    // 3. Read-only Maildir (.eml) + Keep-unread invariant
    const mailNew = join(tmpRoot, "mail", "new");
    mkdirSync(mailNew, { recursive: true });
    const emlFile = join(mailNew, "msg1.eml");
    writeFileSync(
      emlFile,
      [
        "From: Alex <alex@example.com>",
        "Subject: Urgent invoice review",
        `Date: ${new Date().toUTCString()}`,
        "Message-ID: <msg-1@example.com>",
        "",
        "Could you confirm the quarterly invoice by 4pm?",
      ].join("\r\n"),
    );
    const beforeMtime = statSync(emlFile).mtimeMs;
    const emailSrc = (await h.rpc.saveDataSource({
      name: "Local Mail",
      kind: "email",
      target: `maildir:${join(tmpRoot, "mail")}`,
      enabled: true,
    })) as { id: string; preflightStatus: string };
    assert.equal(emailSrc.preflightStatus, "passed");
    const emailSync = (await h.rpc.syncDataSource({ sourceId: emailSrc.id })) as {
      syncedCount: number;
      auditNote: string | null;
    };
    assert.equal(emailSync.syncedCount, 1);
    assert.ok(emailSync.auditNote?.includes("Keep unread verified"));
    assert.equal(statSync(emlFile).mtimeMs, beforeMtime);

    const journal = createKeepUnreadJournal();
    journal.recordUntouched("msg-1", true);
    assert.equal(journal.assertNoUnreadMutations(), true);

    // 4. Local Markdown / Obsidian Vault
    const vaultDir = join(tmpRoot, "vault");
    mkdirSync(vaultDir, { recursive: true });
    writeFileSync(
      join(vaultDir, "weekly.md"),
      "---\ntitle: Weekly Focus\n---\n# Weekly Focus\n- [ ] Finalize release checklist\n",
    );
    const vaultSrc = (await h.rpc.saveDataSource({
      name: "Notes Vault",
      kind: "local_vault",
      target: vaultDir,
      enabled: true,
    })) as { id: string; preflightStatus: string };
    assert.equal(vaultSrc.preflightStatus, "passed");
    const vaultSync = (await h.rpc.syncDataSource({ sourceId: vaultSrc.id })) as {
      syncedCount: number;
    };
    assert.equal(vaultSync.syncedCount, 1);

    // Notion without env token fails preflight gracefully without crashing
    const prevNotion = process.env.NOTION_TOKEN;
    delete process.env.NOTION_TOKEN;
    delete process.env.CONCIERGE_NOTION_TOKEN;
    const notionSrc = (await h.rpc.saveDataSource({
      name: "Notion Inbox",
      kind: "notion",
      target: "notion:search",
      enabled: false,
    })) as { preflightStatus: string };
    assert.equal(notionSrc.preflightStatus, "failed");
    if (prevNotion) process.env.NOTION_TOKEN = prevNotion;

    // 5. Safe CLI source + dangerous preflight rejection
    const badCli = (await h.rpc.saveDataSource({
      name: "Dangerous CLI",
      kind: "mcp_cli",
      target: "rm -rf /",
      enabled: false,
    })) as { preflightStatus: string };
    assert.equal(badCli.preflightStatus, "failed");

    const cliScript = join(tmpRoot, "probe.mjs");
    writeFileSync(
      cliScript,
      `console.log(JSON.stringify([{ id: "cli-1", title: "Disk Check OK", summary: "42GB free", horizon: "later" }]));`,
    );
    const cliSrc = (await h.rpc.saveDataSource({
      name: "Local CLI Probe",
      kind: "mcp_cli",
      target: `node ${cliScript}`,
      enabled: true,
    })) as { id: string; preflightStatus: string };
    assert.equal(cliSrc.preflightStatus, "passed");
    const cliSync1 = (await h.rpc.syncDataSource({ sourceId: cliSrc.id })) as {
      syncedCount: number;
    };
    assert.equal(cliSync1.syncedCount, 1);
    const cliSync2 = (await h.rpc.syncDataSource({ sourceId: cliSrc.id })) as {
      syncedCount: number;
    };
    assert.equal(cliSync2.syncedCount, 0);

    // Verify all horizons + delegateBriefing
    const allBriefings = h.rpc.listBriefings({}) as {
      items: Array<{ id: string; horizon: string; draftReply: string | null }>;
    };
    assert.equal(allBriefings.items.length, 5);
    const emailCard = allBriefings.items.find((i) => i.draftReply !== null);
    assert.ok(emailCard);
    await h.rpc.delegateBriefing({ itemId: emailCard.id, agentId: chief.id });

    const detail = h.rpc.getAgentDetail({ agentId: chief.id }) as {
      chatEntries: Array<{ kind: string }>;
    };
    assert.ok(detail.chatEntries.some((c) => c.kind === "briefing_card"));
  } finally {
    server.close();
    h.db.close();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("escapeImapQuoted strips CR/LF and escapes quotes and backslashes", () => {
  assert.equal(escapeImapQuoted('pa"ss\\w\r\nord'), 'pa\\"ss\\\\word');
  assert.equal(escapeImapQuoted('INBOX/"Test"'), 'INBOX/\\"Test\\"');
});
