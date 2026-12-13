import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { Database } from "better-sqlite3";
import {
  classifyBbVisualPlugin,
  classifyRepoThemeFile,
  parseGitHubRepoInput,
} from "../lib/domain/catalog-types.ts";
import { scanAndSanitizeT3Css } from "../lib/domain/css-sanitizer.ts";
import { importT3ThemeFileV1 } from "../lib/domain/t3-adapter.ts";
import { compileAtmosphereThemeBundle } from "../lib/domain/theme-compiler.ts";
import {
  listBbMarketplaceThemesFromSdk,
  listHostThemesFromSdk,
} from "../server/bb-market.ts";
import { createAtmosphereCli } from "../server/cli.ts";
import { ATMOSPHERE_MIGRATIONS } from "../server/db.ts";
import { createRepoCatalogService } from "../server/repo-catalog.ts";
import { createAtmosphereStore } from "../server/store.ts";

describe("Theme Hub, T3/GitHub Repo Browser, BB Marketplace & High-Fidelity Compiler", () => {
  it("derives harmonious tonal surfaces for minimal T3 themes (no neutral gray patches) and emits full BB semantic variables", () => {
    const res = importT3ThemeFileV1({
      version: 1,
      id: "pond-sample",
      name: "Pond Sample",
      appearance: "dark",
      canvas: "#0f1c1e",
      accent: "#f08fa9",
      colors: {
        error: "#f28b7d",
        border: "rgb(255 251 254 / 0.102)",
        sidebarRowActive: "rgb(255 251 254 / 0.078)",
      },
      css: `
        [data-workspace-area="conversation"] { isolation: isolate; overflow: clip; background-color: var(--background); }
        [data-chat-composer-surface="true"]::before { content: ""; top: -70px; height: 132px; }
        .dark [data-slot="composer-host"] [data-chat-composer-main-surface] { background-repeat: no-repeat; }
        .dark [data-slot="scroll-area-thumb"] { background-color: rgba(255, 255, 255, 0.16) !important; }
      `,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    const dark = res.pack.tokens!.dark;
    // Card/secondary/muted must inherit the teal canvas hue rather than falling back to neutral #232323 gray.
    assert.notEqual(dark.card, "#232323");
    assert.notEqual(dark.sidebar, "#202020");
    // Translucent rgb(... / 0.102) MUST be alpha-composited onto canvas/sidebar, never stripped to solid white #fffbfe!
    assert.notEqual(dark.border, "#fffbfe");
    assert.notEqual(dark.sidebarRowActive, "#fffbfe");
    assert.ok(dark.secondary && dark.muted && dark.messageSurface);

    const compiled = compileAtmosphereThemeBundle(res.pack);
    assert.ok(compiled);
    for (const token of [
      "--secondary:",
      "--muted:",
      "--accent:",
      "--input:",
      "--surface-recessed-solid:",
      "--surface-raised-solid:",
      "--sidebar-accent:",
      "--chatgpt-composer:",
    ]) {
      assert.ok(compiled.css.includes(token), `compiled theme.css must include ${token}`);
    }

    // Selector fidelity checks:
    // 1. Roof overlay `[data-chat-composer-surface="true"]::before` (`top: -70px`) maps to outer stacked roof + unstacked promptbox
    assert.ok(compiled.css.includes("[data-app-composer]:has(> :not([data-follow-up-composer-anchor]) > :not(:empty), > section:not(:empty))::before"));
    assert.ok(compiled.css.includes("[data-promptbox]::before"));
    // 2. `.dark [data-slot="composer-host"] [data-chat-composer-main-surface]` maps cleanly to `.dark [data-promptbox]`
    assert.ok(compiled.css.includes(".dark [data-promptbox]"));
    assert.ok(!compiled.css.includes("[data-promptbox] [data-promptbox]"));
    // 3. Conversation backdrop maps to the non-scrolling viewport shell and strips `overflow: clip`
    assert.ok(compiled.css.includes("div:has(> [data-page-scroll-viewport])"));
    assert.ok(!compiled.css.includes("overflow: clip") && !compiled.css.includes("overflow-x: clip"));
    // 4. `[data-slot="scroll-area-thumb"]` targets scrollbar thumb, never painting the main `.thread-scrollbar` canvas!
    assert.ok(compiled.css.includes(".thread-scrollbar::-webkit-scrollbar-thumb"));
    // 5. Card-frame overlays (`Somnus · Hanami` `inset: -1px` / `border-radius`) target `[data-promptbox]` only, never wrapping BB stacked banners or bottom status footer
    assert.equal(scanAndSanitizeT3Css('[data-slot="composer-shell"]::before { border-radius: 16px; }').sanitizedCss.includes("[data-promptbox]::before"), true);
    const frameCss = scanAndSanitizeT3Css('[data-slot="composer-host"]::after { content: ""; inset: -1px; border-radius: inherit; }').sanitizedCss;
    assert.ok(frameCss.includes("[data-promptbox]::after"));
    assert.ok(!frameCss.includes("[data-app-composer]::after"));
  });

  it("parses GitHub repo inputs safely and classifies repo theme assets accurately", () => {
    assert.deepEqual(parseGitHubRepoInput("example-org/sample-themes"), {
      id: "example-org/sample-themes",
      owner: "example-org",
      repo: "sample-themes",
      branch: "main",
    });
    assert.deepEqual(
      parseGitHubRepoInput("https://github.com/example-org/sample-themes/tree/dev/themes/dark"),
      {
        id: "example-org/sample-themes/themes/dark",
        owner: "example-org",
        repo: "sample-themes",
        branch: "dev",
        subpath: "themes/dark",
      },
    );
    assert.equal(parseGitHubRepoInput("http://github.com/a/b"), null);
    assert.equal(parseGitHubRepoInput("example-org/repo/../../etc"), null);
    assert.equal(parseGitHubRepoInput("https://evil.example/a/b"), null);

    assert.equal(classifyRepoThemeFile("themes/ocean.json", "themes"), "t3-json");
    assert.equal(classifyRepoThemeFile("package.json"), null);
    assert.equal(classifyRepoThemeFile("themes/nord/theme.css"), "bb-css");
    assert.equal(classifyRepoThemeFile("shaders/waves.glsl"), "glsl");
    assert.equal(classifyRepoThemeFile("node_modules/pkg/theme.json"), null);

    assert.equal(
      classifyBbVisualPlugin({ pluginId: "ayu", displayName: "Ayu", description: "Light and dark theme" }),
      "theme-skin",
    );
    assert.equal(
      classifyBbVisualPlugin({ pluginId: "ambient", displayName: "Ambient", description: "Animated shader backdrop" }),
      "backdrop-fx",
    );
    assert.equal(
      classifyBbVisualPlugin({ pluginId: "agent-icons", displayName: "Agent Icons", description: "Custom SVG icons" }),
      "icons-ui",
    );
  });

  it("scans Mako themes.json, scans custom GitHub repos, caches in SQLite, and hydrates swatches", async () => {
    const db = new DatabaseSync(":memory:");
    for (const sql of ATMOSPHERE_MIGRATIONS) db.exec(sql);
    try {
      const fetchCalls: string[] = [];
      const mockFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        fetchCalls.push(url);
        if (url.endsWith("/mako-code/t3code-themes/main/themes.json")) {
          return new Response(
            JSON.stringify([
              {
                id: "somnus-demo",
                name: "Somnus · Demo",
                group: "Scenes",
                appearance: "dark",
                about: "Sample scene theme",
                file: "themes/somnus-demo.json",
                preview: "screenshots/somnus-demo/preview.webp",
              },
            ]),
            { status: 200 },
          );
        }
        if (url.includes("/repos/example-org/sample-bb-themes/git/trees/main")) {
          return new Response(
            JSON.stringify({
              tree: [
                { path: "package.json", type: "blob" },
                { path: "themes/ocean/theme.css", type: "blob" },
                { path: "themes/aurora.json", type: "blob" },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.endsWith("/themes/ocean/theme.css")) {
          return new Response(
            ":root { --canvas: #f4f7fb; --primary: #1d4ed8; }\n.dark { --canvas: #0b1320; --primary: #60a5fa; }",
            { status: 200 },
          );
        }
        if (url.endsWith("/themes/aurora.json")) {
          return new Response(
            JSON.stringify({
              version: 1,
              name: "Aurora Sample",
              appearance: "dark",
              author: "demo-author",
              canvas: "#101624",
              accent: "#7dd3fc",
              colors: { surface: "#172033", text: "#e2e8f0" },
            }),
            { status: 200 },
          );
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const catalog = createRepoCatalogService({
        db: db as unknown as Database,
        fetchImpl: mockFetch,
      });

      // Add custom repository and browse it
      const added = catalog.addCustomRepo({
        repo: "https://github.com/example-org/sample-bb-themes",
        label: "Sample Repo",
      });
      assert.equal(added.id, "example-org/sample-bb-themes");

      const customRes = await catalog.browseRepos({ repoId: added.id });
      assert.equal(customRes.errors.length, 0);
      assert.equal(customRes.entries.length, 2);
      const t3Entry = customRes.entries.find((e) => e.format === "t3-json");
      assert.equal(t3Entry?.name, "Aurora Sample");
      assert.equal(t3Entry?.swatches?.canvas, "#101624");
      assert.equal(t3Entry?.swatches?.accent, "#7dd3fc");

      // Second read hits SQLite cache without extra network requests
      const callsBeforeCacheRead = fetchCalls.length;
      const cachedRes = await catalog.browseRepos({ repoId: added.id });
      assert.equal(cachedRes.entries.length, 2);
      assert.equal(fetchCalls.length, callsBeforeCacheRead);

      // Browse built-in Mako index (zero GitHub API calls)
      const makoRes = await catalog.browseRepos({ repoId: "mako-code/t3code-themes" });
      assert.equal(makoRes.entries.length, 1);
      assert.equal(
        makoRes.entries[0]?.previewUrl,
        "https://raw.githubusercontent.com/mako-code/t3code-themes/main/screenshots/somnus-demo/preview.webp",
      );

      // Built-in source cannot be removed; custom source removes cleanly
      assert.throws(() => catalog.removeCustomRepo("mako-code/t3code-themes"), /E_BUILTIN_IMMUTABLE/);
      const afterRemove = catalog.removeCustomRepo(added.id);
      assert.equal(afterRemove.some((r) => r.id === added.id), false);
    } finally {
      db.close();
    }
  });

  it("lists BB host themes and filters BB marketplace Themes & Appearance plugins via SDK", async () => {
    const fakeSdk = {
      theme: {
        catalog: async () => ({
          active: { themeId: "nord" },
          builtInThemes: [
            { id: "default", name: "Default", description: "Standard look" },
            { id: "nord", name: "Nord", description: "Arctic blues" },
          ],
          custom: ["Atmosphere-Pack", "Local-Custom"],
          plugins: [{ id: "plugin:sample-skin:main", pluginId: "sample-skin", name: "Sample Skin" }],
        }),
        set: async () => {},
      },
      plugins: {
        list: async () => ({
          plugins: [{ id: "sample-skin", name: "Sample Skin", enabled: true }],
        }),
        catalog: {
          search: async () => ({
            results: [
              {
                entryId: "sample-skin",
                pluginId: "sample-skin",
                displayName: "Sample Skin",
                description: "A calm theme skin",
                categoryId: "themes-appearance",
                marketplace: "bb-community",
                marketplaceDisplayName: "BB Community",
                official: false,
                author: { name: "example-org", url: "https://github.com/example-org" },
                repositoryUrl: "https://github.com/example-org/sample-portal",
                screenshots: ["https://example.com/shot.png"],
                installs: 120,
                installed: true,
                source: "git:https://github.com/example-org/sample-portal.git",
              },
              {
                entryId: "unrelated-tool",
                pluginId: "unrelated-tool",
                displayName: "Unrelated Tool",
                description: "Not a theme",
                categoryId: "utilities",
                marketplace: "bb-community",
                official: false,
                installs: 999,
              },
              {
                entryId: "atmosphere",
                pluginId: "atmosphere",
                displayName: "Atmosphere",
                description: "Self entry must be excluded",
                categoryId: "themes-appearance",
                marketplace: "bb-community",
                official: false,
              },
            ],
          }),
          installPlan: async () => ({}),
          startInstall: async () => ({ id: "job_1", displayName: "Sample", state: "queued" }),
        },
      },
    };

    const host = await listHostThemesFromSdk(fakeSdk);
    assert.equal(host.activeThemeId, "nord");
    // Atmosphere-Pack must be excluded from host themes list.
    assert.equal(host.themes.some((t) => t.id === "Atmosphere-Pack"), false);
    assert.equal(host.themes.some((t) => t.id === "Local-Custom"), true);
    assert.equal(host.themes.find((t) => t.id === "nord")?.active, true);

    const market = await listBbMarketplaceThemesFromSdk(fakeSdk);
    assert.equal(market.length, 1);
    assert.equal(market[0]?.pluginId, "sample-skin");
    assert.equal(market[0]?.subCategory, "theme-skin");
    assert.equal(market[0]?.repoSlug, "example-org/sample-portal");
    assert.equal(market[0]?.installed, true);
  });

  it("resolves relative file paths against ctx.cwd in `bb atmosphere import`", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "atmo-rel-cwd-"));
    const db = new DatabaseSync(":memory:");
    for (const sql of ATMOSPHERE_MIGRATIONS) db.exec(sql);
    try {
      await writeFile(
        path.join(tmpDir, "relative-theme.json"),
        JSON.stringify({
          version: 1,
          name: "Relative Path Theme",
          appearance: "dark",
          canvas: "#111622",
          accent: "#38bdf8",
          colors: { text: "#f1f5f9" },
        }),
        "utf8",
      );
      const cli = createAtmosphereCli({
        store: createAtmosphereStore(db as unknown as Database),
        readConflicts: async () => [],
        readDetectedTheme: async () => ({ id: "default" }),
        syncAndBroadcast: async () => {},
      });
      const res = await cli.run(["import", "./relative-theme.json", "--apply", "--json"], {
        cwd: tmpDir,
      } as never);
      assert.equal(res.exitCode, 0);
      const body = JSON.parse(res.stdout ?? "{}") as { ok: boolean; packId: string };
      assert.equal(body.ok, true);
      assert.equal(body.packId, "t3-relative-path-theme");
    } finally {
      db.close();
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles CSS Nesting, @starting-style, :is() ARIA recovery, and onyx surface/snow hierarchy", () => {
    const astCheck = scanAndSanitizeT3Css(`
      [data-chat-header] {
        position: relative;
        &:after { content: ""; height: 12px; }
      }
      @starting-style {
        [data-slot="dialog-popup"] { opacity: 0; }
      }
      :is([data-slot="combobox-item"], [role="option"]) { border-radius: 6px; }
      :is([data-popup-open], [aria-expanded="true"]) { outline: 1px solid #2f71e3; }
      [data-chat-composer-form]::before { content: ""; left: 10px !important; right: 10px !important; top: -9px; }
      [data-chat-composer-form]::after { content: ""; top: -101px; }
      [data-chat-composer-form] button[type="submit"] { border-radius: 999px; }
      [data-slot="sidebar-inset"] { background: radial-gradient(circle, #112233, #070708); }
      [data-slot="sidebar-gap"] { border-color: transparent; }
    `);
    assert.equal(astCheck.ok, true);
    assert.ok(astCheck.sanitizedCss.includes("&:after"));
    assert.ok(astCheck.sanitizedCss.includes("@starting-style"));
    assert.ok(astCheck.sanitizedCss.includes('[role="option"]'));
    assert.ok(astCheck.sanitizedCss.includes('[aria-expanded="true"]'));
    assert.ok(astCheck.sanitizedCss.includes("[data-app-composer]:has(> :not([data-follow-up-composer-anchor]) > :not(:empty), > section:not(:empty))::before"));
    assert.ok(astCheck.sanitizedCss.includes("left: 3px !important;"));
    assert.ok(astCheck.sanitizedCss.includes("left: 8px !important;"));
    assert.ok(astCheck.sanitizedCss.includes('[data-sidebar="inset"]'));
    assert.ok(astCheck.sanitizedCss.includes('[data-sidebar="gap"]'));
    assert.ok(astCheck.sanitizedCss.includes("[data-app-composer]:not(:has(> :not([data-follow-up-composer-anchor]) > :not(:empty), > section:not(:empty))) [data-promptbox]::before"));
    assert.ok(astCheck.sanitizedCss.includes("[data-app-composer]:has(> :not([data-follow-up-composer-anchor]) > :not(:empty), > section:not(:empty))::after"));
    assert.ok(astCheck.sanitizedCss.includes("[data-app-composer]:not(:has(> :not([data-follow-up-composer-anchor]) > :not(:empty), > section:not(:empty))) [data-promptbox]::after"));
    assert.ok(astCheck.sanitizedCss.includes('[data-promptbox] button[type="submit"]'));

    const onyxTheme = importT3ThemeFileV1({
      version: 1,
      name: "Onyx Frost Test",
      appearance: "dark",
      colors: {
        canvas: "#070708",
        chrome: "#070708",
        surface: "#131317",
        surfaceRaised: "#15151a",
        surfaceOverlay: "#191920",
        sidebar: "#111114",
        muted: "#111115",
        secondary: "#1a1a20",
        border: "#1f1f25",
        input: "#2b2c34",
        text: "#ffffff",
        textMuted: "#8e9099",
        accent: "#2f71e3",
        messageSurface: "#15151a",
      },
      css: `[data-chat-composer-form]::after { content: ""; top: -101px; height: 119px; }`,
    });
    assert.equal(onyxTheme.ok, true);
    if (!onyxTheme.ok) return;
    assert.equal(onyxTheme.pack.tokens?.dark.surfaceRaised, "#15151a");
    assert.equal(onyxTheme.pack.tokens?.dark.chrome, "#070708");

    const compiled = compileAtmosphereThemeBundle(onyxTheme.pack);
    assert.ok(compiled);
    assert.ok(compiled.css.includes("--atmo-composer-surface: #15151a;"));
    assert.ok(compiled.css.includes("--surface-recessed-solid: #111115;"));
    assert.ok(compiled.css.includes("border-radius: 1rem;"));
    assert.ok(compiled.css.includes("background-origin: border-box;"));
    assert.ok(compiled.css.includes(":is(.ProseMirror, [data-promptbox-editor-content], textarea):is(:focus, :focus-visible)"));
    assert.ok(compiled.css.includes("[data-scroll-footer] > .bg-background"));
    assert.ok(compiled.css.includes("[data-harbor-workspace-tabs]"));
    assert.ok(compiled.css.includes("[data-app-composer]:has(> :not([data-follow-up-composer-anchor]) > :not(:empty), > section:not(:empty))::after"));
    assert.ok(compiled.css.includes("[data-promptbox]::after"));
  });
});
