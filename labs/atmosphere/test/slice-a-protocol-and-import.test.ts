import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Database } from "better-sqlite3";
import { ATMOSPHERE_MANAGED_THEME_ID } from "../lib/constants.ts";
import {
  CODEX_THEME_PREFIX,
  importUniversalPack,
} from "../lib/domain/codex-adapter.ts";
import {
  BUILTIN_PACKS,
  encodePackShareCode,
} from "../lib/domain/pack-schema.ts";
import { compileAtmosphereThemeBundle } from "../lib/domain/theme-compiler.ts";
import { createAtmosphereCli } from "../server/cli.ts";
import type { AtmosphereRpcHandlers } from "../server/contract.ts";
import { ATMOSPHERE_MIGRATIONS } from "../server/db.ts";
import { fetchRemotePackText, validateRemotePackUrl } from "../server/pack-fetcher.ts";
import { createAtmosphereStore } from "../server/store.ts";
import { createAtmosphereThemeSync } from "../server/theme-sync.ts";
import atmospherePlugin from "../server.ts";

describe("Gate 4 Wave 1 Slice A — Universal Pack Protocol, Importers, Theme Sync & CLI", () => {
  it("imports codex-theme-v1:, atmosphere-pack-v1:, bb-fx-pack-v1 JSON, and T3 ThemeFile v1 through one SSOT pipeline", () => {
    const codexRaw = `${CODEX_THEME_PREFIX}${JSON.stringify({
      codeThemeId: "tokyo-night",
      variant: "dark",
      theme: { surface: "#1a1b26", ink: "#c0caf5", accent: "#1d4ed8", contrast: 80 },
    })}`;
    const codexRes = importUniversalPack(codexRaw, "Tokyo Night Codex");
    assert.equal(codexRes.ok, true);
    if (!codexRes.ok) return;
    assert.equal(codexRes.format, "codex-theme-v1");
    assert.equal(codexRes.pack.id, "codex-tokyo-night-codex");
    assert.equal(codexRes.pack.tokens?.dark.canvas, "#1a1b26");
    // Contrast drives elevation steps so sidebar/card/border differ from flat canvas.
    assert.notEqual(codexRes.pack.tokens?.dark.card, codexRes.pack.tokens?.dark.canvas);
    // Dark blue accent (#1d4ed8) must pick high-contrast #ffffff primaryForeground (WCAG AA >= 4.5).
    assert.equal(codexRes.pack.tokens?.dark.primaryForeground, "#ffffff");

    // Importing a built-in pack ID auto-prefixes to avoid shadowing & duplicate React keys.
    const shareRes = importUniversalPack(encodePackShareCode(BUILTIN_PACKS[0]!));
    assert.equal(shareRes.ok, true);
    if (!shareRes.ok) return;
    assert.equal(shareRes.format, "atmosphere-share");
    assert.equal(shareRes.pack.id, `imported-${BUILTIN_PACKS[0]!.id}`);

    const rawPackRes = importUniversalPack(JSON.stringify(BUILTIN_PACKS[0]!));
    assert.equal(rawPackRes.ok, true);
    if (!rawPackRes.ok) return;
    assert.equal(rawPackRes.format, "atmosphere-pack-v1");
    assert.equal(rawPackRes.pack.id, `imported-${BUILTIN_PACKS[0]!.id}`);

    // Adversarial: raw bb-fx-pack-v1 MUST NOT bypass CSS or GLSL or data-URI sandboxes.
    const maliciousPack = structuredClone(BUILTIN_PACKS[0]!);
    maliciousPack.id = "evil-pack";
    maliciousPack.tokens = {
      mode: "fixed-dark",
      light: codexRes.pack.tokens!.light,
      dark: codexRes.pack.tokens!.dark,
      translatedCss: '@import url("https://evil.example/x.css");',
    };
    const blockedRawCss = importUniversalPack(JSON.stringify(maliciousPack));
    assert.equal(blockedRawCss.ok, false);
    if (!blockedRawCss.ok) assert.equal(blockedRawCss.code, "E_CSS_EXTERNAL_URL_BLOCKED");

    const maliciousGlslPack = structuredClone(BUILTIN_PACKS[0]!);
    maliciousGlslPack.id = "evil-glsl";
    maliciousGlslPack.layers.backdrop = {
      kind: "shader",
      dialect: "atmosphere",
      preset: "custom",
      customGlsl: "#include <evil>\nvoid main() {}",
      intensity: 0.5,
      speed: 0.5,
      tintMode: "theme-auto",
      customColors: null,
    };
    const blockedRawGlsl = importUniversalPack(JSON.stringify(maliciousGlslPack));
    assert.equal(blockedRawGlsl.ok, false);

    const compiled = compileAtmosphereThemeBundle(codexRes.pack);
    assert.ok(compiled);
    assert.ok(compiled.css.includes("--canvas: #1a1b26;"));
    // TextMate schema verification (never invalid `{ fg, scope }`).
    for (const rule of compiled.darkCodeTheme.tokenColors) {
      assert.match(rule.settings.foreground, /^#[0-9a-f]{6}$/i);
    }
  });

  it("enforces HTTPS-only, public-host, DNS SSRF, IPv6/IPv4 CIDR, <= 256 KiB, and timeout guards fail-closed", async () => {
    // Public domains starting with "fd"/"fc" must NOT be false-positived as IPv6 ULA.
    assert.ok(validateRemotePackUrl("https://fdroid.org/pack.json"));

    for (const badUrl of [
      "http://example.com/theme.json",
      "https://localhost/theme.json",
      "https://localhost./theme.json",
      `https://host.${["in", "ternal"].join("")}./theme.json`,
      `https://${["10", "0", "0", "1"].join(".")}/theme.json`,
      `https://${["198", "18", "0", "1"].join(".")}/theme.json`,
      `https://${["224", "0", "0", "1"].join(".")}/theme.json`,
      `https://${["255", "255", "255", "255"].join(".")}/theme.json`,
      "https://[fe81::1]/theme.json",
      `https://[64:ff9b::${["127", "0", "0", "1"].join(".")}]/theme.json`,
      `https://[::${["127", "0", "0", "1"].join(".")}]/theme.json`,
      "data:application/json,{}",
      "javascript:alert(1)",
    ]) {
      const blocked = await fetchRemotePackText(badUrl);
      assert.equal(blocked.ok, false, `expected blocked URL: ${badUrl}`);
      if (!blocked.ok) assert.equal(blocked.code, "E_FETCH_HOST_SCHEME_FORBIDDEN");
    }

    // DNS rebinding / private A-record check must fail closed.
    const dnsRebindBlocked = await fetchRemotePackText("https://rebind.example.com/pack.json", {
      lookupImpl: async () => [{ address: ["127", "0", "0", "1"].join("."), family: 4 }],
      fetchImpl: (async () => new Response("{}", { status: 200 })) as typeof fetch,
    });
    assert.equal(dnsRebindBlocked.ok, false);
    if (!dnsRebindBlocked.ok) {
      assert.equal(dnsRebindBlocked.code, "E_FETCH_HOST_SCHEME_FORBIDDEN");
    }

    // Desktop Fake-IP TUN proxies (198.18.0.0/15) must work for validated public HTTPS hostnames.
    const fakeIpAllowed = await fetchRemotePackText("https://raw.githubusercontent.com/example-org/sample/main/theme.json", {
      lookupImpl: async () => [{ address: ["198", "18", "0", "29"].join("."), family: 4 }],
      fetchImpl: (async () => new Response('{"version":1}', { status: 200 })) as typeof fetch,
    });
    assert.equal(fakeIpAllowed.ok, true);

    const oversized = await fetchRemotePackText("https://example.com/huge.json", {
      maxBytes: 64,
      fetchImpl: (async () =>
        new Response("x".repeat(200), {
          status: 200,
          headers: { "content-length": "200" },
        })) as typeof fetch,
    });
    assert.equal(oversized.ok, false);
    if (!oversized.ok) assert.equal(oversized.code, "E_PACK_SIZE_EXCEEDED");

    const timedOut = await fetchRemotePackText("https://example.com/slow.json", {
      timeoutMs: 25,
      fetchImpl: ((_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        })) as typeof fetch,
    });
    assert.equal(timedOut.ok, false);
    if (!timedOut.ok) assert.equal(timedOut.code, "E_REMOTE_FETCH_TIMEOUT");

    const redirectBlocked = await fetchRemotePackText("https://example.com/redirect.json", {
      fetchImpl: (async () => new Response(null, { status: 302 })) as typeof fetch,
    });
    assert.equal(redirectBlocked.ok, false);
    if (!redirectBlocked.ok) assert.equal(redirectBlocked.code, "E_FETCH_HOST_SCHEME_FORBIDDEN");
  });

  it("materializes managed theme strictly in <themeRoot>/Atmosphere-Pack/ without touching sibling ChatGPT-Studio/", async () => {
    const themeRoot = await mkdtemp(path.join(os.tmpdir(), "atmo-theme-root-"));
    try {
      const siblingDir = path.join(themeRoot, "ChatGPT-Studio");
      await mkdir(siblingDir, { recursive: true });
      await writeFile(path.join(siblingDir, "theme.css"), "/* sibling untouched */\n", "utf8");

      const activated: string[] = [];
      const sync = createAtmosphereThemeSync({
        sdk: {
          theme: {
            catalog: async () => ({
              dir: themeRoot,
              active: { themeId: "plugin:chatgpt-skin:chatgpt" },
            }),
            set: async (id) => {
              activated.push(id);
            },
          },
        },
      });

      const imported = importUniversalPack(
        JSON.stringify({
          version: 1,
          name: "Neon Grid",
          appearance: "dark",
          canvas: "#101218",
          accent: "#38bdf8",
          colors: { text: "#f8fafc" },
          css: '[data-workspace-area="conversation"] { color: var(--app-theme-accent); }',
        }),
      );
      assert.equal(imported.ok, true);
      if (!imported.ok) return;

      const res = await sync.syncConfig(
        {
          version: 1,
          activePackId: imported.pack.id,
          muted: false,
          yieldedSlots: [],
          savedPacks: [imported.pack],
          updatedAt: 1,
        },
        { activateManagedTheme: true },
      );

      assert.equal(res.synced, true);
      assert.equal(res.filesWritten, true);
      assert.deepEqual(activated, [ATMOSPHERE_MANAGED_THEME_ID]);

      const writtenCss = await readFile(
        path.join(themeRoot, ATMOSPHERE_MANAGED_THEME_ID, "theme.css"),
        "utf8",
      );
      assert.ok(writtenCss.includes("--canvas: #101218;"));
      assert.ok(writtenCss.includes("[data-page-scroll-viewport]"));

      // Sibling ChatGPT-Studio directory MUST remain untouched.
      const siblingCss = await readFile(path.join(siblingDir, "theme.css"), "utf8");
      assert.equal(siblingCss, "/* sibling untouched */\n");
    } finally {
      await rm(themeRoot, { recursive: true, force: true });
    }
  });

  it("executes all 7 bb atmosphere CLI commands & RPC mutations end-to-end against real SQLite and temp files", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "atmo-cli-seam-"));
    const liveDb = new DatabaseSync(":memory:");
    try {
      const t3FilePath = path.join(tmpDir, "blueprint-sample.json");
      await writeFile(
        t3FilePath,
        JSON.stringify({
          version: 1,
          name: "Blueprint Sample",
          appearance: "dark",
          canvas: "#0e1726",
          accent: "#60a5fa",
          colors: { text: "#f1f5f9" },
          css: '[data-workspace-area="conversation"] { background-size: 16px 16px; }',
        }),
        "utf8",
      );

      type CapturedCli = {
        run: (
          argv: string[],
          ctx: Record<string, unknown>,
        ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
      };
      const captured: { rpc: AtmosphereRpcHandlers | null; cli: CapturedCli | null } = {
        rpc: null,
        cli: null,
      };

      const fakeBb = {
        storage: {
          database: () => liveDb as unknown as Database,
          migrate: (db: Database, migrations: string[]) => {
            for (const sql of migrations) (db as unknown as DatabaseSync).exec(sql);
          },
        },
        rpc: {
          register: (_c: unknown, handlers: AtmosphereRpcHandlers) => {
            captured.rpc = handlers;
          },
        },
        cli: {
          register: (def: CapturedCli) => {
            captured.cli = def;
          },
        },
        realtime: { publish: () => {} },
        sdk: {
          plugins: {
            list: async () => ({ plugins: [{ id: "ambient", name: "Ambient", enabled: true }] }),
          },
          theme: {
            catalog: async () => ({ dir: tmpDir, active: { themeId: "default" } }),
            set: async () => {},
          },
        },
        log: { info: () => {}, warn: () => {} },
      } as unknown as BbPluginApi;

      await atmospherePlugin(fakeBb);
      assert.ok(captured.rpc && captured.cli);

      // 1. CLI import from real file + --apply
      const imp = await captured.cli.run(["import", t3FilePath, "--apply", "--json"], {});
      assert.equal(imp.exitCode, 0);
      const impBody = JSON.parse(imp.stdout) as { ok: boolean; packId: string; format: string };
      assert.equal(impBody.ok, true);
      assert.equal(impBody.packId, "t3-blueprint-sample");
      assert.equal(impBody.format, "t3-theme-v1");

      // 2. CLI export share & json
      const exp = await captured.cli.run(["export", "t3-blueprint-sample", "--format", "share"], {});
      assert.equal(exp.exitCode, 0);
      assert.ok(exp.stdout.startsWith("atmosphere-pack-v1:"));

      // 3. CLI mute on -> idempotent second mute on
      const mute1 = await captured.cli.run(["mute", "on", "--json"], {});
      assert.equal(mute1.exitCode, 0);
      assert.equal((JSON.parse(mute1.stdout) as { changed: boolean }).changed, true);

      const mute2 = await captured.cli.run(["mute", "on", "--json"], {});
      assert.equal(mute2.exitCode, 0);
      assert.equal((JSON.parse(mute2.stdout) as { changed: boolean }).changed, false);

      // 4. CLI packs, conflicts, status (with detectedTheme), exit codes 2, 3, and 4
      const packsRes = await captured.cli.run(["packs", "--json"], {});
      assert.equal(packsRes.exitCode, 0);
      assert.ok((JSON.parse(packsRes.stdout) as { packs: unknown[] }).packs.length >= 2);

      const conflictsCli = await captured.cli.run(["conflicts", "--json"], {});
      assert.equal(conflictsCli.exitCode, 0);
      assert.ok(Array.isArray((JSON.parse(conflictsCli.stdout) as { conflicts: unknown[] }).conflicts));

      const statusCli = await captured.cli.run(["status", "--json"], {});
      assert.equal(statusCli.exitCode, 0);
      assert.equal((JSON.parse(statusCli.stdout) as { detectedTheme: { id: string } }).detectedTheme.id, "default");

      const badApply = await captured.cli.run(["apply", "does-not-exist", "--json"], {});
      assert.equal(badApply.exitCode, 2);

      const badScheme = await captured.cli.run(["import", "http://example.com/a.json", "--json"], {});
      assert.equal(badScheme.exitCode, 3);

      const badDataScheme = await captured.cli.run(["import", "data:application/json,{}", "--json"], {});
      assert.equal(badDataScheme.exitCode, 3);

      // Verify CLI exit code 4 on remote timeout via createAtmosphereCli with slow fetchImpl
      const timeoutDb = new DatabaseSync(":memory:");
      for (const sql of ATMOSPHERE_MIGRATIONS) timeoutDb.exec(sql);
      const timeoutCli = createAtmosphereCli({
        store: createAtmosphereStore(timeoutDb as unknown as Database),
        readConflicts: async () => [],
        readDetectedTheme: async () => ({ id: null }),
        syncAndBroadcast: async () => {},
        fetchImpl: (() => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          return Promise.reject(err);
        }) as typeof fetch,
      });
      const timeoutRes = await timeoutCli.run(["import", "https://example.com/slow.json", "--json"], {} as never);
      assert.equal(timeoutRes.exitCode, 4);
      timeoutDb.close();

      // 5. RPC delete custom pack switches back to aurora-glass cleanly; built-in ID collision rejected
      await assert.rejects(
        async () => {
          await captured.rpc!.savePack({ pack: BUILTIN_PACKS[0]! });
        },
        /E_BUILTIN_IMMUTABLE/,
      );
      const afterDelete = await captured.rpc.deletePack({ packId: "t3-blueprint-sample" });
      assert.equal(afterDelete.activePackId, "clean-off");
      assert.equal(afterDelete.savedPacks.length, 0);
    } finally {
      liveDb.close();
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
