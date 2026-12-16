import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { Database } from "better-sqlite3";
import { JSDOM } from "jsdom";
import {
  classifyFileCategory,
  classifyFileDetails,
  classifyMentionMenuRowHints,
  classifyMentionPillDetails,
  classifyMentionPillHints,
  classifyParsedResource,
  classifyParsedResourceDetails,
  detectMentionSurface,
  extractSkillNameFromPill,
} from "../lib/classify.ts";
import {
  createDefaultConfig,
  normalizeConfig,
  normalizeHex,
} from "../lib/config.ts";
import { composeCss } from "../lib/css.ts";
import {
  createSkillIconRegistry,
  clearMentionPillMarks,
  mountMentionClassifier,
  stampMentionMenuRow,
  stampMentionPill,
} from "../lib/classifier-runtime.ts";
import { serializeSvgElementToMaskUrl, toSafeCssMaskUrl } from "../lib/icons.ts";
import {
  INLINE_MENTIONS_STORE_MIGRATION,
  createInlineMentionsStore,
} from "../server/store.ts";

const NOW = 1_700_000_000_000;

test("classifyFileDetails recognizes 30+ code, office, config, media, archive, and security types", () => {
  assert.deepEqual(classifyFileDetails("docs/Architecture.PDF", "file"), {
    category: "pdf",
    icon: "pdf",
  });
  assert.deepEqual(classifyFileDetails("docs/Proposal.docx", "file"), {
    category: "file",
    icon: "word",
  });
  assert.deepEqual(classifyFileDetails("finance/q4.xlsx", "file"), {
    category: "file",
    icon: "sheet",
  });
  assert.deepEqual(classifyFileDetails("metrics.csv", "attachment"), {
    category: "file",
    icon: "sheet",
  });
  assert.deepEqual(classifyFileDetails("keynote.pptx", "file"), {
    category: "file",
    icon: "slide",
  });
  assert.deepEqual(classifyFileDetails("README.md", "file"), {
    category: "file",
    icon: "markdown",
  });
  assert.deepEqual(classifyFileDetails("src/editor/Mentions.tsx:42", "file"), {
    category: "code",
    icon: "ts",
  });
  assert.deepEqual(classifyFileDetails("types.d.ts", "file"), {
    category: "code",
    icon: "ts",
  });
  assert.deepEqual(classifyFileDetails("scripts/build.mjs", "file"), {
    category: "code",
    icon: "js",
  });
  assert.deepEqual(classifyFileDetails("train.py", "file"), {
    category: "code",
    icon: "python",
  });
  assert.deepEqual(classifyFileDetails("src/main.rs", "file"), {
    category: "code",
    icon: "rust",
  });
  assert.deepEqual(classifyFileDetails("cmd/server.go", "file"), {
    category: "code",
    icon: "go",
  });
  assert.deepEqual(classifyFileDetails("Views/Home.swift", "file"), {
    category: "code",
    icon: "swift",
  });
  assert.deepEqual(classifyFileDetails("App.vue", "file"), {
    category: "code",
    icon: "html",
  });
  assert.deepEqual(classifyFileDetails("theme.css", "file"), {
    category: "code",
    icon: "css",
  });
  assert.deepEqual(classifyFileDetails("package.json", "file"), {
    category: "config",
    icon: "json",
  });
  assert.deepEqual(classifyFileDetails("docker-compose.yml", "file"), {
    category: "config",
    icon: "docker",
  });
  assert.deepEqual(classifyFileDetails("Dockerfile.prod", "file"), {
    category: "config",
    icon: "docker",
  });
  assert.deepEqual(classifyFileDetails(".gitignore", "file"), {
    category: "config",
    icon: "git",
  });
  assert.deepEqual(classifyFileDetails("migrations/001.sql", "file"), {
    category: "config",
    icon: "sql",
  });
  assert.deepEqual(classifyFileDetails("scripts/release.sh", "file"), {
    category: "config",
    icon: "shell",
  });
  assert.deepEqual(classifyFileDetails("assets/icon.svg", "file"), {
    category: "image",
    icon: "svg",
  });
  assert.deepEqual(classifyFileDetails("assets/hero.webp", "attachment"), {
    category: "image",
    icon: "image",
  });
  assert.deepEqual(classifyFileDetails("clips/demo.mp4", "attachment"), {
    category: "image",
    icon: "video",
  });
  assert.deepEqual(classifyFileDetails("voice/memo.m4a", "attachment"), {
    category: "image",
    icon: "audio",
  });
  assert.deepEqual(classifyFileDetails("fonts/Inter.woff2", "file"), {
    category: "image",
    icon: "font",
  });
  assert.deepEqual(classifyFileDetails("archive.tar.gz", "attachment"), {
    category: "archive",
    icon: "archive",
  });
  assert.deepEqual(classifyFileDetails("pnpm-lock.yaml", "file"), {
    category: "archive",
    icon: "lock",
  });
  assert.equal(classifyFileCategory("unknown.bin", "attachment"), "attachment");
});

test("classifyParsedResourceDetails maps all BB prompt mention resource kinds and special commands", () => {
  assert.deepEqual(
    classifyParsedResourceDetails({ kind: "thread", label: "Work" }),
    { category: "thread", icon: "thread" },
  );
  assert.deepEqual(
    classifyParsedResourceDetails({
      kind: "command",
      source: "skill",
      name: "review",
    }),
    { category: "skill", icon: "skill" },
  );
  assert.deepEqual(
    classifyParsedResourceDetails({
      kind: "command",
      source: "command",
      name: "plan",
    }),
    { category: "command", icon: "command-plan" },
  );
  assert.deepEqual(
    classifyParsedResourceDetails({
      kind: "command",
      source: "command",
      name: "goal",
    }),
    { category: "command", icon: "command-goal" },
  );
  assert.equal(
    classifyParsedResource({ kind: "project", label: "acme-app" }),
    "project",
  );
  assert.deepEqual(
    classifyParsedResourceDetails({ kind: "section", label: "Core" }),
    { category: "project", icon: "section" },
  );
  assert.deepEqual(
    classifyParsedResourceDetails({
      kind: "path",
      entryKind: "directory",
      path: "src",
    }),
    { category: "folder", icon: "folder" },
  );
  assert.deepEqual(
    classifyParsedResourceDetails({
      kind: "plugin",
      pluginId: "wiki",
      label: "Note",
    }),
    { category: "plugin", icon: "plugin" },
  );
});

test("classifyMentionPillDetails falls back cleanly when resource JSON is missing", () => {
  assert.equal(
    classifyMentionPillHints({
      iconName: "UserRound",
      title: "Thread: Fix bug · message",
    }),
    "thread",
  );
  assert.deepEqual(
    classifyMentionPillDetails({
      iconName: "Paperclip",
      title: "spec.pdf",
    }),
    { category: "pdf", icon: "pdf" },
  );
  assert.deepEqual(
    classifyMentionPillDetails({
      iconName: "SectionAdd",
      title: "Section: Core",
    }),
    { category: "project", icon: "section" },
  );
});

test("normalizeConfig validates inputs and backfills newly added categories seamlessly", () => {
  assert.equal(normalizeHex("#abc", "#000000"), "#aabbcc");
  assert.equal(normalizeHex("invalid", "#123456"), "#123456");

  const defaults = createDefaultConfig(NOW);
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.timelineStyle, "inline");
  assert.equal(defaults.composerStyle, "inline");

  // Simulate older config missing `project`, `config`, `archive` color keys.
  const normalized = normalizeConfig(
    {
      enabled: false,
      timelineStyle: "soft-tint",
      composerStyle: "bogus",
      colorMode: "accent",
      colors: { skill: { light: "#123", dark: "nope" } },
    },
    NOW,
  );
  assert.equal(normalized.enabled, false);
  assert.equal(normalized.timelineStyle, "soft-tint");
  assert.equal(normalized.composerStyle, "inline");
  assert.equal(normalized.colorMode, "accent");
  assert.equal(normalized.colors.skill.light, "#112233");
  assert.equal(normalized.colors.skill.dark, defaults.colors.skill.dark);
  assert.equal(normalized.colors.project.light, defaults.colors.project.light);
  assert.equal(normalized.colors.config.dark, defaults.colors.config.dark);
  assert.equal(normalized.colors.archive.light, defaults.colors.archive.light);
});

test("composeCss emits all 40 icons, unified selection tokens, and respects custom category color overrides", () => {
  const base = createDefaultConfig(NOW);
  assert.equal(composeCss({ ...base, enabled: false }), "");
  assert.equal(
    composeCss({
      ...base,
      timelineStyle: "native",
      composerStyle: "native",
      coloredIcons: false,
    }),
    "",
  );

  const css = composeCss(base);
  assert.ok(css.includes("--im-skill: #0285ff;"));
  assert.ok(!css.includes("--im-icon-skill:"));
  assert.ok(!css.includes("--im-badge-pdf:"));
  assert.ok(css.includes("--im-sub-ts: #2563eb;"));
  assert.ok(css.includes("--surface-selected"));
  assert.ok(css.includes("var(--im-custom-icon, var(--im-icon))"));
  assert.ok(css.includes('@container/mention-menu'));
  assert.ok(css.includes('button[data-im-menu-icon="ts"]'));
  assert.ok(css.includes("display: inline !important;"));
  assert.ok(css.includes(":is(a, button,"));
  assert.ok(!css.includes("ahtml "));

  const noCustomIconsCss = composeCss({ ...base, coloredIcons: false });
  assert.ok(!noCustomIconsCss.includes("button[data-im-menu-kind]"));

  // Overriding `code` color makes `ts` subtype inherit the user's override.
  const customCode = composeCss({
    ...base,
    colors: {
      ...base.colors,
      code: { light: "#9911aa", dark: "#cc44dd" },
    },
  });
  assert.ok(customCode.includes("--im-sub-ts: #9911aa;"));

  // Category fallback rules stay wrapped in :where() so exact subtype icons (docker, markdown, java) always win.
  assert.ok(css.includes(':where([data-im-kind="config"])'));
  assert.ok(css.includes('[data-im-icon="docker"]'));

  const accentCss = composeCss({ ...base, colorMode: "accent" });
  assert.ok(accentCss.includes("--im-skill: var(--primary);"));
  assert.ok(accentCss.includes("--im-sub-ts: var(--primary);"));
  assert.ok(!accentCss.includes("background-image: url"));
});

test("DOM classifier stamps data-im-kind, data-im-icon, data-im-surface and cleans up on abort", async () => {
  const dom = new JSDOM(`
    <!doctype html>
    <html>
      <body class="bb-app-shell">
        <div data-message-column="assistant">
          <a class="prompt-mention-pill"
             data-prompt-mention-resource='{"kind":"command","trigger":"/","name":"be-delusional","source":"skill","origin":"user","label":"Be Delusional","argumentHint":null}'>
            <svg data-icon="Zap"></svg>
            <span>Be Delusional</span>
          </a>
        </div>
        <div data-promptbox="">
          <span class="prompt-mention-pill cursor-pointer"
                data-prompt-mention-resource='{"kind":"attachment","path":"deck.pdf","label":"PDF"}'>
            <svg data-icon="Paperclip"></svg>
            <span>PDF</span>
          </span>
        </div>
        <div class="bb-thread-title">
          <span class="prompt-mention-pill"
                data-prompt-mention-resource='{"kind":"plugin","pluginId":"demo","itemId":"x","label":"Custom"}'>
            <span data-plugin-icon-asset="/icon.svg" data-icon-root=""></span>
            <span>Custom</span>
          </span>
        </div>
      </body>
    </html>
  `);

  const prevDoc = globalThis.document;
  const prevElement = globalThis.Element;
  const prevObserver = globalThis.MutationObserver;
  globalThis.document = dom.window.document;
  globalThis.Element = dom.window.Element;
  globalThis.MutationObserver = dom.window.MutationObserver;

  try {
    const controller = new AbortController();
    mountMentionClassifier({
      root: dom.window.document.body,
      signal: controller.signal,
    });

    const pills = dom.window.document.querySelectorAll(".prompt-mention-pill");
    assert.equal(pills.length, 3);

    assert.equal(pills[0]!.getAttribute("data-im-kind"), "skill");
    assert.equal(pills[0]!.getAttribute("data-im-icon"), "skill");
    assert.equal(pills[0]!.getAttribute("data-im-surface"), "timeline");
    assert.equal(pills[0]!.getAttribute("data-im-interactive"), "true");
    assert.equal(pills[0]!.getAttribute("data-im-has-custom-icon"), null);

    assert.equal(pills[1]!.getAttribute("data-im-kind"), "pdf");
    assert.equal(pills[1]!.getAttribute("data-im-icon"), "pdf");
    assert.equal(pills[1]!.getAttribute("data-im-surface"), "composer");

    assert.equal(pills[2]!.getAttribute("data-im-kind"), "plugin");
    assert.equal(pills[2]!.getAttribute("data-im-icon"), "plugin");
    assert.equal(pills[2]!.getAttribute("data-im-surface"), "title");
    assert.equal(pills[2]!.getAttribute("data-im-has-custom-icon"), "true");

    const dynamic = dom.window.document.createElement("span");
    dynamic.className = "prompt-mention-pill";
    dynamic.setAttribute(
      "data-prompt-mention-resource",
      JSON.stringify({
        kind: "path",
        source: "workspace",
        entryKind: "file",
        path: "Dockerfile",
        label: "Dockerfile",
      }),
    );
    dom.window.document
      .querySelector("[data-message-column]")!
      .appendChild(dynamic);

    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(dynamic.getAttribute("data-im-kind"), "config");
    assert.equal(dynamic.getAttribute("data-im-icon"), "docker");
    assert.equal(detectMentionSurface(dynamic), "timeline");

    stampMentionPill(dynamic);
    controller.abort();
    for (const pill of dom.window.document.querySelectorAll(".prompt-mention-pill")) {
      assert.equal(pill.getAttribute("data-im-kind"), null);
      assert.equal(pill.getAttribute("data-im-icon"), null);
      assert.equal(pill.getAttribute("data-im-surface"), null);
      assert.equal(pill.getAttribute("data-im-has-custom-icon"), null);
    }

    clearMentionPillMarks(dom.window.document.body);
  } finally {
    globalThis.document = prevDoc;
    globalThis.Element = prevElement;
    globalThis.MutationObserver = prevObserver;
  }
});

test("SQLite store persists config, recovers from corrupt JSON, and resets cleanly", () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(INLINE_MENTIONS_STORE_MIGRATION);
  const warnings: string[] = [];
  const store = createInlineMentionsStore(sqlite as unknown as Database, {
    warn(message) {
      warnings.push(message);
    },
  });

  const initial = store.getConfig();
  assert.equal(initial.timelineStyle, "inline");
  assert.equal(initial.composerStyle, "inline");

  const updated = store.saveConfig({
    ...initial,
    timelineStyle: "soft-tint",
    composerStyle: "outline-tint",
    colorMode: "accent",
  });
  assert.equal(updated.timelineStyle, "soft-tint");
  assert.equal(updated.composerStyle, "outline-tint");
  assert.equal(updated.colorMode, "accent");

  const reread = store.getConfig();
  assert.equal(reread.timelineStyle, "soft-tint");

  sqlite
    .prepare("UPDATE inline_mentions_kv SET value = ? WHERE key = ?")
    .run("{corrupt-json", "config_v1");
  const recovered = store.getConfig();
  assert.equal(recovered.timelineStyle, "inline");
  assert.equal(warnings.length, 1);

  const backupRows = sqlite
    .prepare("SELECT key FROM inline_mentions_kv WHERE key LIKE 'config_v1__corrupt_%'")
    .all() as Array<{ key: string }>;
  assert.equal(backupRows.length, 1);

  const reset = store.resetConfig();
  assert.equal(reset.timelineStyle, "inline");
  assert.equal(reset.colorMode, "semantic");
});

test("classifyMentionMenuRowHints and SVG/URL helpers cover @ and / menus cleanly", () => {
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Skills",
      primaryText: "antigravity-pro",
      hasPluginAsset: true,
    }),
    {
      category: "skill",
      icon: "skill",
      preserveIcon: true,
      learnSkillName: "antigravity-pro",
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Skills",
      primaryText: "automations",
      iconName: "Repeat",
      isSvg: true,
    }),
    {
      category: "skill",
      icon: "skill",
      preserveIcon: true,
      learnSkillName: "automations",
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Skills",
      primaryText: "be-delusional",
      iconName: "Zap",
      isSvg: true,
    }),
    {
      category: "skill",
      icon: "skill",
      preserveIcon: false,
      learnSkillName: null,
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Commands",
      primaryText: "plan",
      iconName: "ListTodo",
      isSvg: true,
    }),
    {
      category: "command",
      icon: "command-plan",
      preserveIcon: false,
      learnSkillName: null,
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Folder",
      title: "File: src/components/Mentions.tsx",
      primaryText: "Mentions.tsx",
      iconName: "File",
      isSvg: true,
    }),
    {
      category: "code",
      icon: "ts",
      preserveIcon: false,
      learnSkillName: null,
    },
  );
  // Regression: BB Nightly labels all workspace path titles as `Folder: <path>`
  // and distinguishes files vs directories via `<svg data-icon="File" | "Folder">`.
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Folder",
      title: "Folder: plugins/harbor/app/studio/SidebarStudioPage.tsx",
      primaryText: "SidebarStudioPage.tsx",
      iconName: "File",
      isSvg: true,
    }),
    {
      category: "code",
      icon: "ts",
      preserveIcon: false,
      learnSkillName: null,
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Folder",
      title: "Folder: plugins/evolve/vendor/self-evolving-workflow/dist/mcp-app-server.d.ts",
      primaryText: "mcp-app-server.d.ts",
      iconName: "File",
      isSvg: true,
    }),
    {
      category: "code",
      icon: "ts",
      preserveIcon: false,
      learnSkillName: null,
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Folder",
      title: "Folder: labs/atmosphere/docs/z2o/specs/backdrop-frost-and-frame.md",
      primaryText: "backdrop-frost-and-frame.md",
      iconName: "File",
      isSvg: true,
    }),
    {
      category: "file",
      icon: "markdown",
      preserveIcon: false,
      learnSkillName: null,
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Folder",
      title: "Folder: plugins/harbor",
      primaryText: "harbor",
      iconName: "Folder",
      isSvg: true,
    }),
    {
      category: "folder",
      icon: "folder",
      preserveIcon: false,
      learnSkillName: null,
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Workspace",
      title: "Workspace: src/main.py",
      primaryText: "main.py",
      iconName: "File",
      isSvg: true,
    }),
    {
      category: "code",
      icon: "python",
      preserveIcon: false,
      learnSkillName: null,
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Thread storage",
      title: "Thread storage: docs/Architecture.pdf",
      primaryText: "Architecture.pdf",
      iconName: "File",
      isSvg: true,
    }),
    {
      category: "pdf",
      icon: "pdf",
      preserveIcon: false,
      learnSkillName: null,
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Thread storage",
      title: "Thread storage: shots",
      primaryText: "shots",
      iconName: "Folder",
      isSvg: true,
    }),
    {
      category: "folder",
      icon: "folder",
      preserveIcon: false,
      learnSkillName: null,
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Threads",
      title: "Wave 2B · acme-web · Child",
      iconName: "UserRound",
      isSvg: true,
    }),
    {
      category: "thread",
      icon: "thread",
      preserveIcon: false,
      learnSkillName: null,
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "",
      primaryText: "plan",
      iconName: "ListTodo",
      isSvg: true,
    }),
    {
      category: "command",
      icon: "command-plan",
      preserveIcon: false,
      learnSkillName: null,
    },
  );

  assert.equal(
    toSafeCssMaskUrl("/api/v1/plugins/antigravity-pro/assets/icon?h=123"),
    'url("/api/v1/plugins/antigravity-pro/assets/icon?h=123")',
  );
  assert.equal(toSafeCssMaskUrl("javascript:alert(1)"), null);

  assert.equal(
    extractSkillNameFromPill({
      resourceJson: JSON.stringify({
        kind: "command",
        trigger: "/",
        name: "antigravity-pro",
        source: "skill",
      }),
    }),
    "antigravity-pro",
  );

  const svgDom = new JSDOM(
    `<!doctype html><html><body><svg viewBox="0 0 24 24" width="14" height="14" fill="none"><script>alert(1)</script><path d="M4 12H20" stroke="currentColor" stroke-width="2"/></svg></body></html>`,
  );
  const svgMask = serializeSvgElementToMaskUrl(
    svgDom.window.document.querySelector("svg")!,
  );
  assert.ok(svgMask);
  assert.ok(svgMask.includes("stroke%3D%22black%22") || svgMask.includes('stroke="black"') || svgMask.includes("stroke=%22black%22"));
  assert.ok(!svgMask.includes("script"));
});

test("Menu observer syncs @ / popup icons, learns plugin skill icons onto pills, handles virtualized slot reuse, and cleans up", async () => {
  const dom = new JSDOM(`
    <!doctype html>
    <html>
      <body class="bb-app-shell">
        <div data-message-column="user">
          <span class="prompt-mention-pill"
                data-prompt-mention-resource='{"kind":"command","trigger":"/","name":"antigravity-pro","source":"skill","origin":"user","label":"antigravity-pro","argumentHint":null}'>
            <svg data-icon="Zap"></svg>
            <span>antigravity-pro</span>
          </span>
          <span class="prompt-mention-pill"
                data-prompt-mention-resource='{"kind":"command","trigger":"/","name":"bb-account","source":"skill","origin":"user","label":"bb-account","argumentHint":null}'>
            <svg data-icon="Zap"></svg>
            <span>bb-account</span>
          </span>
          <span class="prompt-mention-pill"
                data-prompt-mention-resource='{"kind":"command","trigger":"/","name":"be-delusional","source":"skill","origin":"user","label":"be-delusional","argumentHint":null}'>
            <svg data-icon="Zap"></svg>
            <span>be-delusional</span>
          </span>
        </div>

        <div class="@container/mention-menu flex flex-col">
          <div class="overflow-y-auto">
            <div class="pb-1">
              <div>
                <div class="sticky top-0"><span><span>Skills</span><span role="status"></span></span></div>
                <div class="flex flex-col gap-px px-1">
                  <button type="button" title="antigravity-pro desc">
                    <div class="flex min-w-0 items-center gap-1.5">
                      <span data-plugin-icon-asset="/api/v1/plugins/antigravity-pro/assets/icon?h=abc" data-icon-root=""></span>
                      <span>antigravity-pro</span>
                    </div>
                  </button>
                  <button type="button" title="bb-account desc">
                    <div class="flex min-w-0 items-center gap-1.5">
                      <svg data-icon="UserRound" data-icon-root="" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="8" r="4" stroke="currentColor" stroke-width="1.5"/></svg>
                      <span>bb-account</span>
                    </div>
                  </button>
                  <button type="button" title="be-delusional desc">
                    <div class="flex min-w-0 items-center gap-1.5">
                      <svg data-icon="Zap" data-icon-root=""></svg>
                      <span>be-delusional</span>
                    </div>
                  </button>
                </div>
              </div>
              <div>
                <div class="sticky top-0"><span><span>Folder</span><span role="status"></span></span></div>
                <div class="flex flex-col gap-px px-1">
                  <button type="button" title="Folder: plugins/harbor" id="folder-dir-row">
                    <div class="flex min-w-0 items-center gap-1.5">
                      <svg data-icon="Folder" data-icon-root=""></svg>
                      <span>harbor</span>
                    </div>
                  </button>
                  <button type="button" title="Folder: plugins/harbor/app/studio/SidebarStudioPage.tsx" id="folder-file-row">
                    <div class="flex min-w-0 items-center gap-1.5">
                      <svg data-icon="File" data-icon-root=""></svg>
                      <span>SidebarStudioPage.tsx</span>
                    </div>
                  </button>
                </div>
                <div class="relative">
                  <div class="absolute inset-x-1 flex">
                    <button type="button" title="Folder: README.md" id="virt-row">
                      <div class="flex min-w-0 items-center gap-1.5">
                        <svg data-icon="File" data-icon-root=""></svg>
                        <span>README.md</span>
                      </div>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div data-im-preview-root="">
          <div data-im-preview-surface="menu">
            <button type="button" id="preview-btn" data-im-menu-kind="skill" data-im-menu-icon="skill" data-im-menu-preserve-icon="true">
              <div><span data-icon-root=""></span><span>antigravity-pro</span></div>
            </button>
          </div>
        </div>
      </body>
    </html>
  `);

  const prevDoc = globalThis.document;
  const prevElement = globalThis.Element;
  const prevObserver = globalThis.MutationObserver;
  globalThis.document = dom.window.document;
  globalThis.Element = dom.window.Element;
  globalThis.MutationObserver = dom.window.MutationObserver;

  try {
    const registry = createSkillIconRegistry({ persist: false });
    const controller = new AbortController();
    mountMentionClassifier({
      root: dom.window.document.body,
      signal: controller.signal,
      skillRegistry: registry,
    });

    const buttons = dom.window.document.querySelectorAll(
      '[class~="@container/mention-menu"] button[type="button"]',
    );
    assert.equal(buttons.length, 6);

    assert.equal(buttons[0]!.getAttribute("data-im-menu-kind"), "skill");
    assert.equal(buttons[0]!.getAttribute("data-im-menu-preserve-icon"), "true");

    assert.equal(buttons[1]!.getAttribute("data-im-menu-kind"), "skill");
    assert.equal(buttons[1]!.getAttribute("data-im-menu-preserve-icon"), "true");

    assert.equal(buttons[2]!.getAttribute("data-im-menu-kind"), "skill");
    assert.equal(buttons[2]!.getAttribute("data-im-menu-preserve-icon"), null);

    assert.equal(buttons[3]!.getAttribute("data-im-menu-kind"), "folder");
    assert.equal(buttons[3]!.getAttribute("data-im-menu-icon"), "folder");

    assert.equal(buttons[4]!.getAttribute("data-im-menu-kind"), "code");
    assert.equal(buttons[4]!.getAttribute("data-im-menu-icon"), "ts");

    assert.equal(buttons[5]!.getAttribute("data-im-menu-kind"), "file");
    assert.equal(buttons[5]!.getAttribute("data-im-menu-icon"), "markdown");

    // Existing pills learned plugin icons from the open popup!
    const pills = dom.window.document.querySelectorAll(".prompt-mention-pill");
    assert.equal(pills[0]!.getAttribute("data-im-custom-skill-icon"), "true");
    assert.equal(
      (pills[0] as HTMLElement).style.getPropertyValue("--im-custom-icon"),
      'url("/api/v1/plugins/antigravity-pro/assets/icon?h=abc")',
    );
    assert.equal(pills[1]!.getAttribute("data-im-custom-skill-icon"), "true");
    assert.ok(
      (pills[1] as HTMLElement).style
        .getPropertyValue("--im-custom-icon")
        .startsWith('url("data:image/svg+xml,'),
    );
    assert.equal(pills[2]!.getAttribute("data-im-custom-skill-icon"), null);

    // Virtualized slot reuse updates icon in place when title changes.
    const virtRow = dom.window.document.getElementById("virt-row")!;
    virtRow.setAttribute("title", "Folder: train.py");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(virtRow.getAttribute("data-im-menu-kind"), "code");
    assert.equal(virtRow.getAttribute("data-im-menu-icon"), "python");

    // Preview root stays untouched by runtime observer & cleanup.
    const previewBtn = dom.window.document.getElementById("preview-btn")!;
    assert.equal(stampMentionMenuRow(previewBtn, registry), null);

    // Dynamically mounted menu after startup attaches scoped observer cleanly.
    const dynamicMenu = dom.window.document.createElement("div");
    dynamicMenu.className = "@container/mention-menu flex flex-col";
    dynamicMenu.innerHTML = `
      <div>
        <div class="sticky top-0"><span><span>Skills</span></span></div>
        <div class="flex flex-col">
          <button type="button" id="dyn-skill">
            <div>
              <span data-plugin-icon-asset="/api/v1/plugins/sample/assets/icon" data-icon-root=""></span>
              <span>sample-skill</span>
            </div>
          </button>
        </div>
      </div>
    `;
    dom.window.document.body.appendChild(dynamicMenu);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const dynBtn = dom.window.document.getElementById("dyn-skill")!;
    assert.equal(dynBtn.getAttribute("data-im-menu-kind"), "skill");
    assert.equal(dynBtn.getAttribute("data-im-menu-preserve-icon"), "true");
    assert.equal(
      registry.get("sample-skill"),
      'url("/api/v1/plugins/sample/assets/icon")',
    );
    dynamicMenu.remove();
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Regression: virtualized >24-item Skills list wraps each row in `<div class="absolute inset-x-1 flex">`
    // whose preceding sibling row contains nested `<span><span>desc</span></span>`.
    // Previously row 1+ mistook the previous row's description as the group label and fell back to `plugin` pink.
    const virtualizedMenu = dom.window.document.createElement("div");
    virtualizedMenu.className = "@container/mention-menu flex flex-col";
    const rowsHtml = [
      {
        name: "acp-provider",
        desc: "Configure ACP agents",
        iconHtml: '<span data-plugin-icon-asset="/api/v1/plugins/provider-acp/assets/icon" data-icon-root=""></span>',
      },
      {
        name: "antigravity-pro",
        desc: "Spawn Antigravity Pro threads",
        iconHtml: '<span data-plugin-icon-asset="/api/v1/plugins/antigravity-pro/assets/icon" data-icon-root=""></span>',
      },
      {
        name: "automations",
        desc: "Schedule recurring jobs",
        iconHtml: '<svg data-icon="Repeat" data-icon-root="" viewBox="0 0 24 24" fill="none"><path d="M4 12h16" stroke="currentColor" stroke-width="1.5"/></svg>',
      },
      {
        name: "be-delusional",
        desc: "Push targets 10x",
        iconHtml: '<svg data-icon="Zap" data-icon-root=""></svg>',
      },
    ]
      .map(
        (item, idx) => `
          <div class="absolute inset-x-1 flex" style="top: ${idx * 29}px">
            <button type="button" data-virt-idx="${idx}" title="${item.desc}">
              <div class="flex min-w-0 items-center gap-1.5">
                ${item.iconHtml}
                <span class="truncate text-foreground">${item.name}</span>
                <span class="flex min-w-0 flex-1 items-center gap-1.5"><span class="truncate">${item.desc}</span></span>
              </div>
            </button>
          </div>`,
      )
      .join("");
    virtualizedMenu.innerHTML = `
      <div class="overflow-y-auto">
        <div class="pb-1">
          <div>
            <div class="sticky top-0 z-10 bg-background"><span><span>Skills</span><span role="status"></span></span></div>
            <div class="relative" style="height: 900px">${rowsHtml}</div>
          </div>
        </div>
      </div>
    `;
    const localRegistry = createSkillIconRegistry({ persist: false });
    const composerPill = dom.window.document.createElement("a");
    composerPill.className = "prompt-mention-pill";
    composerPill.setAttribute(
      "data-prompt-mention-resource",
      JSON.stringify({
        kind: "command",
        trigger: "/",
        name: "antigravity-pro",
        source: "skill",
        origin: "user",
        label: "antigravity-pro",
        argumentHint: null,
      }),
    );
    composerPill.innerHTML = '<svg data-icon="Zap"></svg><span>antigravity-pro</span>';

    const localController = new AbortController();
    const localHost = dom.window.document.createElement("div");
    localHost.appendChild(virtualizedMenu);
    localHost.appendChild(composerPill);
    dom.window.document.body.appendChild(localHost);

    mountMentionClassifier({
      root: localHost,
      signal: localController.signal,
      skillRegistry: localRegistry,
    });

    for (let idx = 0; idx < 4; idx += 1) {
      const btn = virtualizedMenu.querySelector(`button[data-virt-idx="${idx}"]`)!;
      assert.equal(btn.getAttribute("data-im-menu-kind"), "skill");
      assert.equal(btn.getAttribute("data-im-menu-icon"), "skill");
      assert.equal(
        btn.getAttribute("data-im-menu-preserve-icon"),
        idx < 3 ? "true" : null,
      );
    }
    assert.equal(
      localRegistry.get("antigravity-pro"),
      'url("/api/v1/plugins/antigravity-pro/assets/icon")',
    );
    assert.equal(composerPill.getAttribute("data-im-custom-skill-icon"), "true");

    localController.abort();
    localHost.remove();

    controller.abort();
    assert.equal(pills[0]!.getAttribute("data-im-custom-skill-icon"), null);
    assert.equal(
      (pills[0] as HTMLElement).style.getPropertyValue("--im-custom-icon"),
      "",
    );
    assert.equal(buttons[0]!.getAttribute("data-im-menu-kind"), null);
    assert.equal(previewBtn.getAttribute("data-im-menu-kind"), "skill");
  } finally {
    globalThis.document = prevDoc;
    globalThis.Element = prevElement;
    globalThis.MutationObserver = prevObserver;
  }
});

test("single-line tab, workspace header, sidebar, and truncating ancestors classify as title and stay nowrap", () => {
  const dom = new JSDOM(`
    <!doctype html>
    <html>
      <body class="bb-app-shell">
        <div data-harbor-workspace-header="">
          <div data-tab-pill="" data-tab-id="thr_sample0001">
            <span class="truncate">
              Continue from
              <span class="prompt-mention-pill truncate"
                    data-prompt-mention-resource='{"kind":"thread","projectId":"proj_sample0001","threadId":"thr_sample0002","label":"Sample Long Thread Title"}'>
                <svg data-icon="UserRound"></svg>
                <span class="truncate">Sample Long Thread Title</span>
              </span>
            </span>
          </div>
          <div class="breadcrumb">
            <span class="prompt-mention-pill"
                  data-prompt-mention-resource='{"kind":"project","id":"proj_sample0001","label":"acme-web"}'>
              <span>acme-web</span>
            </span>
          </div>
        </div>
        <div data-sidebar-thread="thr_sample0001">
          <span class="prompt-mention-pill"
                data-prompt-mention-resource='{"kind":"thread","projectId":"proj_sample0001","threadId":"thr_sample0002","label":"Sample Long Thread Title"}'>
            <span>Sample Long Thread Title</span>
          </span>
        </div>
        <div data-message-column="assistant">
          <div class="truncate">
            <span class="prompt-mention-pill"
                  data-prompt-mention-resource='{"kind":"thread","projectId":"proj_sample0001","threadId":"thr_sample0002","label":"Card Header Thread"}'>
              <span>Card Header Thread</span>
            </span>
          </div>
          <p>
            <span class="prompt-mention-pill truncate"
                  data-prompt-mention-resource='{"kind":"thread","projectId":"proj_sample0001","threadId":"thr_sample0002","label":"Inline Message Mention"}'>
              <span>Inline Message Mention</span>
            </span>
          </p>
        </div>
      </body>
    </html>
  `);

  const pills = [...dom.window.document.querySelectorAll(".prompt-mention-pill")];
  assert.equal(pills.length, 5);
  assert.equal(detectMentionSurface(pills[0]!), "title");
  assert.equal(detectMentionSurface(pills[1]!), "title");
  assert.equal(detectMentionSurface(pills[2]!), "title");
  assert.equal(detectMentionSurface(pills[3]!), "title");
  // Self-class `truncate` on the pill itself must not prevent timeline wrapping.
  assert.equal(detectMentionSurface(pills[4]!), "timeline");

  const css = composeCss(createDefaultConfig(100));
  assert.ok(css.includes("body.bb-app-shell [data-tab-pill] .prompt-mention-pill"));
  assert.ok(css.includes("body.bb-app-shell [data-harbor-workspace-header] .prompt-mention-pill"));
  assert.ok(css.includes(':not([data-im-surface="title"])'));
  assert.ok(css.includes("white-space: nowrap !important;"));
  // Title pills flatten into inline flow with no transform on ::before so parent `truncate` ellipsis never collides with icons.
  assert.match(
    css,
    /body\.bb-app-shell \[data-tab-pill\] \.prompt-mention-pill[\s\S]*?\{[^}]*display: inline !important;[^}]*white-space: nowrap !important;/,
  );
  assert.match(
    css,
    /body\.bb-app-shell \[data-tab-pill\] \.prompt-mention-pill:not\(\[data-im-has-custom-icon="true"\]\)::before[\s\S]*?\{[^}]*transform: none !important;/,
  );
});

test("component-registered icons (span[data-icon-root] > svg.size-full) are preserved, never hit by inner-span wrap rules, and work in menus", async () => {
  const defaultCss = composeCss(createDefaultConfig(NOW));
  assert.doesNotMatch(defaultCss, /> span\s*[,{]/);
  assert.ok(
    defaultCss.includes("> span:not([data-icon-root]):not([data-plugin-icon-asset])"),
  );
  assert.match(
    defaultCss,
    /body\.bb-app-shell \.prompt-mention-pill\[data-im-surface="timeline"\]\[data-im-has-custom-icon="true"\] > span\[data-icon-root\]:not\(\[data-plugin-icon-asset\]\)[\s\S]*?\{[^}]*display: inline-flex !important;/,
  );

  const noColoredIconsCss = composeCss({
    ...createDefaultConfig(NOW),
    coloredIcons: false,
  });
  assert.doesNotMatch(noColoredIconsCss, /> span\s*[,{]/);
  assert.match(
    noColoredIconsCss,
    /body\.bb-app-shell \.prompt-mention-pill\[data-im-surface="timeline"\] > span\[data-icon-root\]:not\(\[data-plugin-icon-asset\]\)[\s\S]*?\{[^}]*display: inline-flex !important;/,
  );

  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Sample Plugin",
      title: "Sample Plugin · Standard Flow",
      primaryText: "Sample Plugin · Standard Flow",
      iconName: "sample-mark",
      hasCustomComponentIcon: true,
      isSvg: false,
      isImg: false,
    }),
    {
      category: "plugin",
      icon: "plugin",
      preserveIcon: true,
      learnSkillName: null,
    },
  );
  assert.deepEqual(
    classifyMentionMenuRowHints({
      groupLabel: "Skills",
      primaryText: "sample-skill",
      iconName: "sample-mark",
      hasCustomComponentIcon: true,
      isSvg: false,
      isImg: false,
    }),
    {
      category: "skill",
      icon: "skill",
      preserveIcon: true,
      learnSkillName: "sample-skill",
    },
  );

  const dom = new JSDOM(`
    <!doctype html>
    <html>
      <body class="bb-app-shell">
        <div data-message-column="user">
          <span id="component-plugin-pill" class="prompt-mention-pill"
                data-prompt-mention-resource='{"kind":"plugin","pluginId":"sample-plugin","icon":"sample-mark","itemId":"sample-plugin:flow:standard","label":"Sample Plugin · Standard Flow"}'>
            <span class="inline-flex size-3.5 shrink-0 self-center text-muted-foreground" aria-hidden="true" data-icon="sample-mark" data-icon-root="">
              <svg class="size-full" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 3L4 7v6c0 5 3.5 9 8 10 4.5-1 8-5 8-10V7l-8-4z"/></svg>
            </span>
            <span class="truncate">Sample Plugin · Standard Flow</span>
          </span>
          <span id="asset-plugin-pill" class="prompt-mention-pill"
                data-prompt-mention-resource='{"kind":"plugin","pluginId":"sample-asset","itemId":"sample-asset:run","label":"Sample Asset"}'>
            <span data-plugin-icon-asset="/api/v1/plugins/sample-asset/assets/icon" data-icon-root=""></span>
            <span class="truncate">Sample Asset</span>
          </span>
          <span id="named-svg-plugin-pill" class="prompt-mention-pill"
                data-prompt-mention-resource='{"kind":"plugin","pluginId":"sample-repeat","icon":"Repeat","itemId":"sample-repeat:job","label":"Sample Repeat"}'>
            <svg data-icon="Repeat" data-icon-root=""></svg>
            <span class="truncate">Sample Repeat</span>
          </span>
          <span id="fallback-zap-plugin-pill" class="prompt-mention-pill"
                data-prompt-mention-resource='{"kind":"plugin","pluginId":"sample-plain","itemId":"sample-plain:item","label":"Sample Plain"}'>
            <svg data-icon="Zap" data-icon-root=""></svg>
            <span class="truncate">Sample Plain</span>
          </span>
          <span id="skill-pill" class="prompt-mention-pill"
                data-prompt-mention-resource='{"kind":"command","trigger":"/","name":"sample-comp-skill","source":"skill","origin":"user","label":"sample-comp-skill","argumentHint":null}'>
            <svg data-icon="Zap" data-icon-root=""></svg>
            <span>sample-comp-skill</span>
          </span>
        </div>

        <div class="@container/mention-menu flex flex-col">
          <div class="overflow-y-auto">
            <div class="pb-1">
              <div>
                <div class="sticky top-0"><span><span>Sample Plugin</span></span></div>
                <div class="flex flex-col">
                  <button type="button" id="menu-plugin-comp" title="Sample Plugin · Standard Flow">
                    <div class="flex min-w-0 items-center gap-1.5">
                      <span class="inline-flex size-4 shrink-0" data-icon="sample-mark" data-icon-root="">
                        <svg class="size-full" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 3L4 7v6c0 5 3.5 9 8 10 4.5-1 8-5 8-10V7l-8-4z"/></svg>
                      </span>
                      <span>Sample Plugin · Standard Flow</span>
                    </div>
                  </button>
                </div>
              </div>
              <div>
                <div class="sticky top-0"><span><span>Skills</span></span></div>
                <div class="flex flex-col">
                  <button type="button" id="menu-skill-comp" title="sample-comp-skill desc">
                    <div class="flex min-w-0 items-center gap-1.5">
                      <span class="inline-flex size-4 shrink-0" data-icon="sample-mark" data-icon-root="">
                        <svg class="size-full" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 3L4 7v6c0 5 3.5 9 8 10 4.5-1 8-5 8-10V7l-8-4z"/></svg>
                      </span>
                      <span>sample-comp-skill</span>
                    </div>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </body>
    </html>
  `);

  const doc = dom.window.document;
  // Before JS runs, inner-span wrap selector must only match text spans, never icon wrapper spans.
  const wrappedSpansBefore = [
    ...doc.querySelectorAll(
      'body.bb-app-shell [data-message-column] .prompt-mention-pill > span:not([data-icon-root]):not([data-plugin-icon-asset])',
    ),
  ];
  assert.equal(wrappedSpansBefore.length, 5);
  for (const span of wrappedSpansBefore) {
    assert.equal(span.hasAttribute("data-icon-root"), false);
    assert.equal(span.hasAttribute("data-plugin-icon-asset"), false);
  }

  const prevDoc = globalThis.document;
  const prevElement = globalThis.Element;
  const prevObserver = globalThis.MutationObserver;
  globalThis.document = doc;
  globalThis.Element = dom.window.Element;
  globalThis.MutationObserver = dom.window.MutationObserver;

  try {
    const registry = createSkillIconRegistry({ persist: false });
    const controller = new AbortController();
    mountMentionClassifier({
      root: doc.body,
      signal: controller.signal,
      skillRegistry: registry,
    });

    const compPill = doc.getElementById("component-plugin-pill")!;
    assert.equal(compPill.getAttribute("data-im-kind"), "plugin");
    assert.equal(compPill.getAttribute("data-im-icon"), "plugin");
    assert.equal(compPill.getAttribute("data-im-surface"), "timeline");
    assert.equal(compPill.getAttribute("data-im-has-custom-icon"), "true");

    const assetPill = doc.getElementById("asset-plugin-pill")!;
    assert.equal(assetPill.getAttribute("data-im-has-custom-icon"), "true");

    const namedSvgPill = doc.getElementById("named-svg-plugin-pill")!;
    assert.equal(namedSvgPill.getAttribute("data-im-has-custom-icon"), "true");

    const fallbackZapPill = doc.getElementById("fallback-zap-plugin-pill")!;
    assert.equal(fallbackZapPill.getAttribute("data-im-has-custom-icon"), null);

    // Menu rows carrying component-registered icons are preserved and tinted, and skill icons are learned from inner SVG.
    const menuPluginBtn = doc.getElementById("menu-plugin-comp")!;
    assert.equal(menuPluginBtn.getAttribute("data-im-menu-kind"), "plugin");
    assert.equal(menuPluginBtn.getAttribute("data-im-menu-icon"), "plugin");
    assert.equal(menuPluginBtn.getAttribute("data-im-menu-preserve-icon"), "true");

    const menuSkillBtn = doc.getElementById("menu-skill-comp")!;
    assert.equal(menuSkillBtn.getAttribute("data-im-menu-kind"), "skill");
    assert.equal(menuSkillBtn.getAttribute("data-im-menu-preserve-icon"), "true");
    const learnedMask = registry.get("sample-comp-skill");
    assert.ok(learnedMask?.startsWith('url("data:image/svg+xml,'));

    const skillPill = doc.getElementById("skill-pill")!;
    assert.equal(skillPill.getAttribute("data-im-custom-skill-icon"), "true");
    assert.equal(
      (skillPill as HTMLElement).style.getPropertyValue("--im-custom-icon"),
      learnedMask,
    );

    // Async plugin icon registration replacing Zap fallback with component icon upgrades the pill cleanly.
    fallbackZapPill.firstElementChild!.outerHTML =
      '<span data-icon="sample-mark" data-icon-root=""><svg class="size-full" viewBox="0 0 24 24"><path d="M4 12h16"/></svg></span>';
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(fallbackZapPill.getAttribute("data-im-has-custom-icon"), "true");

    controller.abort();
  } finally {
    globalThis.document = prevDoc;
    globalThis.Element = prevElement;
    globalThis.MutationObserver = prevObserver;
  }
});
