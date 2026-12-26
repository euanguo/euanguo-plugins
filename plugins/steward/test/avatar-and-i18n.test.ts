import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createTranslator,
  enMessages,
  getStewardLocalePreference,
  resetStewardLocalePreference,
  resolveLocale,
  setStewardLocalePreference,
  subscribeStewardLocale,
  zhMessages,
} from "../lib/i18n/index.ts";
import {
  buildSymbolAvatarPatch,
  coerceDotcraftAppearance,
  estimateBase64DataUrlBytes,
  isSupportedAvatarUploadFile,
  isValidUploadAvatarDataUrl,
  mapStewardStatusToDotcraft,
  normalizeStewardAvatarSpec,
  resolveDotcraftMotion,
} from "../lib/ui/avatar-spec.ts";
import { attachWindowEscapeGuard } from "../lib/ui/escape-guard.ts";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = path.join(PLUGIN_ROOT, "dist");
const CHUNKS_DIR = path.join(DIST_DIR, "chunks");

const FORBIDDEN_ZOD_MARKERS = [
  "Zod" + "Error",
  "$Zod" + "Type",
  "Zod" + "Object",
  "safeParse" + "Async",
];

function base64OfSize(bytes: number): string {
  const raw = Buffer.alloc(bytes, 0x61);
  return raw.toString("base64");
}

describe("Steward zh/en i18n engine", () => {
  it("keeps zh and en dictionaries at 100% identical keys with zero empty values", () => {
    const zhKeys = Object.keys(zhMessages).sort();
    const enKeys = Object.keys(enMessages).sort();
    assert.deepEqual(enKeys, zhKeys, "enMessages must have the exact same key set as zhMessages");
    assert.ok(zhKeys.length >= 120, `expected comprehensive dictionary, got ${zhKeys.length} keys`);
    for (const key of zhKeys) {
      const zhValue = zhMessages[key as keyof typeof zhMessages];
      const enValue = enMessages[key as keyof typeof enMessages];
      assert.equal(typeof zhValue, "string", `zh value for ${key} must be a string`);
      assert.equal(typeof enValue, "string", `en value for ${key} must be a string`);
      assert.ok(zhValue.trim().length > 0, `zh value for ${key} must not be empty`);
      assert.ok(enValue.trim().length > 0, `en value for ${key} must not be empty`);
    }
  });

  it("creates localized translators with variable interpolation", () => {
    const tZh = createTranslator("zh");
    const tEn = createTranslator("en");
    assert.equal(tZh("nav.chats"), "对话");
    assert.equal(tEn("nav.chats"), "Chats");
    assert.equal(tZh("newSteward.quick.starterScheduleHint", { cron: "0 8 * * *" }), "Cron：0 8 * * * · 正常完成时静默归档");
    assert.equal(tEn("newChannel.selectedCount", { count: 3 }), "3 selected");
    assert.equal(tEn("newChannel.selectedCount"), "{count} selected");
    assert.equal(tZh("avatarStudio.uploadErrorGeneric", { message: "boom" }), "图片处理失败：boom");
    assert.equal(
      (tEn as (key: string) => string)("unknown.runtime.key"),
      "unknown.runtime.key",
    );
  });

  it("syncs the module-level locale preference across independent multi-root subscribers", () => {
    resetStewardLocalePreference();
    let rootA = 0;
    let rootB = 0;
    const unsubA = subscribeStewardLocale(() => {
      rootA += 1;
    });
    const unsubB = subscribeStewardLocale(() => {
      rootB += 1;
    });
    try {
      assert.equal(getStewardLocalePreference(), "auto");
      setStewardLocalePreference("zh");
      assert.equal(getStewardLocalePreference(), "zh");
      assert.equal(rootA, 1);
      assert.equal(rootB, 1);

      setStewardLocalePreference("zh");
      assert.equal(rootA, 1);
      assert.equal(rootB, 1);

      setStewardLocalePreference("en-US");
      assert.equal(getStewardLocalePreference(), "en");
      assert.equal(rootA, 2);
      assert.equal(rootB, 2);

      resetStewardLocalePreference();
      assert.equal(getStewardLocalePreference(), "auto");
      assert.equal(rootA, 3);
      assert.equal(rootB, 3);

      unsubA();
      setStewardLocalePreference("zh");
      assert.equal(rootA, 3);
      assert.equal(rootB, 4);
    } finally {
      unsubA();
      unsubB();
      resetStewardLocalePreference();
    }
  });

  it("resolves auto, zh, en, zh-CN, and en-US locales deterministically", () => {
    assert.equal(resolveLocale("zh"), "zh");
    assert.equal(resolveLocale("en"), "en");
    assert.equal(resolveLocale("zh-CN"), "zh");
    assert.equal(resolveLocale("en-US"), "en");
    assert.equal(resolveLocale("auto", "zh-CN"), "zh");
    assert.equal(resolveLocale("auto", "en-US"), "en");
    assert.equal(resolveLocale("auto", "fr-FR"), "en");
    assert.equal(resolveLocale("auto", "zh"), "zh");
    assert.equal(resolveLocale("auto", "en"), "en");
    assert.equal(resolveLocale("auto"), "zh");
    assert.equal(resolveLocale("auto", undefined), "zh");
    assert.equal(resolveLocale(undefined, "en-GB"), "en");
    assert.equal(resolveLocale(null, "zh-TW"), "zh");
  });
});

describe("StewardAvatarSpec normalization and fallbacks", () => {
  const pngDataUrl = `data:image/png;base64,${Buffer.from("fake-png-bytes").toString("base64")}`;

  it("normalizes dotcraft specs, clamping palette and dropping unknown appearance keys", () => {
    const normalized = normalizeStewardAvatarSpec({
      kind: "dotcraft",
      seed: "  pr-shepherd  ",
      appearance: { palette: 99, baseFace: 8, head: "cowboy-hat", face: "none", bogus: true },
    });
    assert.equal(normalized.kind, "dotcraft");
    assert.equal(normalized.seed, "pr-shepherd");
    assert.deepEqual(normalized.appearance, {
      version: 1,
      palette: 11,
      baseFace: 4,
      head: "cowboy-hat",
      face: "none",
    });

    const withFallback = normalizeStewardAvatarSpec(
      { kind: "dotcraft", seed: "" },
      { name: "Release Warden" },
    );
    assert.equal(withFallback.kind, "dotcraft");
    assert.equal(withFallback.seed, "Release Warden");
    assert.equal(withFallback.appearance, undefined);
  });

  it("accepts valid upload data URLs and falls back cleanly on SVG, malformed, or oversized uploads", () => {
    const upload = normalizeStewardAvatarSpec({ kind: "upload", dataUrl: pngDataUrl });
    assert.deepEqual(upload, { kind: "upload", dataUrl: pngDataUrl });

    const svg = normalizeStewardAvatarSpec(
      { kind: "upload", dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" },
      { name: "Risk Guard" },
    );
    assert.equal(svg.kind, "dotcraft");
    assert.equal(svg.seed, "Risk Guard");

    const malformed = normalizeStewardAvatarSpec(
      { kind: "upload", dataUrl: "data:image/png;base64,***not-base64***" },
      { symbol: "RG", color: "emerald", name: "Risk Guard" },
    );
    assert.equal(malformed.kind, "symbol");
    assert.equal(malformed.glyph, "RG");
    assert.equal(malformed.color, "emerald");

    const oversizedDataUrl = `data:image/png;base64,${base64OfSize(300 * 1024)}`;
    assert.equal(isValidUploadAvatarDataUrl(oversizedDataUrl), false);
    const oversized = normalizeStewardAvatarSpec(
      { kind: "upload", dataUrl: oversizedDataUrl },
      { name: "Big Image" },
    );
    assert.equal(oversized.kind, "dotcraft");
    assert.equal(oversized.seed, "Big Image");
  });

  it("normalizes symbol specs and legacy fields without dropping color or glyph", () => {
    const symbol = normalizeStewardAvatarSpec(
      { kind: "symbol", glyph: "", color: "amber" },
      { name: "PR Shepherd" },
    );
    assert.equal(symbol.kind, "symbol");
    assert.equal(symbol.glyph, "PS");
    assert.equal(symbol.color, "amber");
    assert.equal(symbol.tone, "amber");

    const legacyGlyph = normalizeStewardAvatarSpec({ glyph: "RC", tone: "violet" });
    assert.equal(legacyGlyph.kind, "symbol");
    assert.equal(legacyGlyph.glyph, "RC");
    assert.equal(legacyGlyph.color, "violet");
    assert.equal(legacyGlyph.tone, "violet");

    const legacySeed = normalizeStewardAvatarSpec({ seed: "research-curator" });
    assert.equal(legacySeed.kind, "dotcraft");
    assert.equal(legacySeed.seed, "research-curator");

    const legacyProps = normalizeStewardAvatarSpec(null, {
      name: "Chief of Staff",
      symbol: "CS",
      color: "emerald",
    });
    assert.equal(legacyProps.kind, "symbol");
    assert.equal(legacyProps.glyph, "CS");
    assert.equal(legacyProps.color, "emerald");

    const unknownKind = normalizeStewardAvatarSpec(
      { kind: "unknown-kind", glyph: "ZZ", tone: "rose" },
      { name: "Fallback" },
    );
    assert.equal(unknownKind.kind, "symbol");
    assert.equal(unknownKind.glyph, "ZZ");
    assert.equal(unknownKind.color, "rose");
  });

  it("builds clean symbol patches from dotcraft and upload avatars without leaking legacy payload fields", () => {
    const dotcraft = {
      kind: "dotcraft" as const,
      seed: "pr-shepherd",
      appearance: { palette: 2, head: "cowboy-hat" },
    };
    const upload = {
      kind: "upload" as const,
      dataUrl: pngDataUrl,
    };

    const tonePatch = buildSymbolAvatarPatch(
      dotcraft,
      { tone: "amber" },
      { name: "PR Shepherd", avatarSymbol: null, avatarColor: null },
    );
    assert.deepEqual(tonePatch, {
      kind: "symbol",
      glyph: "P",
      color: "amber",
      tone: "amber",
    });
    assert.equal("seed" in tonePatch, false);
    assert.equal("appearance" in tonePatch, false);
    assert.equal("dataUrl" in tonePatch, false);

    const uploadPatch = buildSymbolAvatarPatch(
      upload,
      { tone: "rose" },
      { name: "Risk Guard", avatarSymbol: "RG", avatarColor: "emerald" },
    );
    assert.deepEqual(uploadPatch, {
      kind: "symbol",
      glyph: "RG",
      color: "rose",
      tone: "rose",
    });
    assert.equal("dataUrl" in uploadPatch, false);

    const glyphOnlyPatch = buildSymbolAvatarPatch(
      upload,
      { glyph: "QA" },
      { name: "QA Verifier", avatarSymbol: null, avatarColor: "violet" },
    );
    assert.deepEqual(glyphOnlyPatch, {
      kind: "symbol",
      glyph: "QA",
      color: "violet",
      tone: "violet",
    });

    const preserveSymbol = buildSymbolAvatarPatch(
      { kind: "symbol", glyph: "CS", tone: "emerald", color: "emerald" },
      { tone: "blue" },
      { name: "Chief of Staff" },
    );
    assert.deepEqual(preserveSymbol, {
      kind: "symbol",
      glyph: "CS",
      color: "blue",
      tone: "blue",
    });
  });

  it("preserves blueprint domain tone on dotcraft specs while keeping appearance sanitized", () => {
    const spec = normalizeStewardAvatarSpec(
      { kind: "dotcraft", seed: "ops-steward", appearance: { tone: "amber" } },
      { name: "Operations Steward" },
    );
    assert.equal(spec.kind, "dotcraft");
    assert.equal(spec.seed, "ops-steward");
    assert.equal(spec.tone, "amber");
    assert.equal(spec.color, "amber");
    assert.equal(spec.appearance, undefined);
  });

  it("validates upload file types and appearance coercion helpers", () => {
    assert.equal(isSupportedAvatarUploadFile({ type: "image/png", name: "a.png" }), true);
    assert.equal(isSupportedAvatarUploadFile({ type: "image/jpeg", name: "a.jpg" }), true);
    assert.equal(isSupportedAvatarUploadFile({ type: "image/webp", name: "a.webp" }), true);
    assert.equal(isSupportedAvatarUploadFile({ type: "image/svg+xml", name: "a.svg" }), false);
    assert.equal(isSupportedAvatarUploadFile({ type: "", name: "a.svg" }), false);
    assert.equal(isSupportedAvatarUploadFile({ type: "text/plain", name: "a.txt" }), false);
    assert.equal(isSupportedAvatarUploadFile({ type: "", name: "photo.png" }), true);

    assert.equal(coerceDotcraftAppearance(null), undefined);
    assert.equal(coerceDotcraftAppearance({}), undefined);
    assert.deepEqual(coerceDotcraftAppearance({ palette: -5, antenna: "star", bad: 1 }), {
      version: 1,
      palette: 0,
      antenna: "star",
    });
    assert.equal(
      estimateBase64DataUrlBytes(`data:image/png;base64,${Buffer.from("abc").toString("base64")}`),
      3,
    );
    assert.equal(estimateBase64DataUrlBytes("data:image/svg+xml;base64,AAAA"), null);
  });

  it("maps avatar runtime statuses to dotcraft poses/expressions and motion modes", () => {
    assert.deepEqual(mapStewardStatusToDotcraft("working"), {
      state: "working",
      expression: "operator",
    });
    assert.deepEqual(mapStewardStatusToDotcraft("needs_you"), {
      state: "waiting",
      expression: "base",
    });
    assert.deepEqual(mapStewardStatusToDotcraft("paused"), {
      state: "sleep",
      expression: "sleep",
    });
    assert.deepEqual(mapStewardStatusToDotcraft("error"), {
      state: "blocked",
      expression: "base",
    });
    assert.deepEqual(mapStewardStatusToDotcraft("idle", "happy"), {
      state: "greeting",
      expression: "happy",
    });

    assert.equal(resolveDotcraftMotion(32, false), "off");
    assert.equal(resolveDotcraftMotion(36, false), "off");
    assert.equal(resolveDotcraftMotion(44, false), "system");
    assert.equal(resolveDotcraftMotion(44, true), "off");
  });
});

describe("Steward Escape guard lazy container resolution", () => {
  it("resolves a late-attached container getter at keydown time and respects portaled overlays", () => {
    const globals = globalThis as unknown as {
      window?: unknown;
      document?: unknown;
    };
    const originalWindow = globals.window;
    const originalDocument = globals.document;
    let keydownListener: ((event: KeyboardEvent) => void) | null = null;
    let overlayPresent = true;
    const fakeOverlay = {
      contains: () => false,
      getBoundingClientRect: () => ({ width: 120, height: 80 }),
    };
    globals.window = {
      addEventListener: (
        type: string,
        listener: (event: KeyboardEvent) => void,
        capture?: boolean,
      ) => {
        if (type === "keydown" && capture) {
          keydownListener = listener;
        }
      },
      removeEventListener: (
        type: string,
        _listener: (event: KeyboardEvent) => void,
        capture?: boolean,
      ) => {
        if (type === "keydown" && capture) {
          keydownListener = null;
        }
      },
    };
    globals.document = {
      querySelectorAll: (selector: string) => {
        if (selector.includes("radix-popper")) {
          return overlayPresent ? [fakeOverlay] : [];
        }
        return [];
      },
      activeElement: null,
    };

    try {
      const lateContainer = {
        isConnected: true,
        contains: () => false,
      } as unknown as Element;
      let current: Element | null = null;
      let backed = 0;
      const dispose = attachWindowEscapeGuard(
        () => current,
        () => {
          backed += 1;
        },
      );
      assert.ok(keydownListener, "guard must register a window keydown capture listener");

      const pressEscape = (): boolean => {
        let prevented = false;
        const event = {
          key: "Escape",
          defaultPrevented: false,
          isComposing: false,
          preventDefault: () => {
            prevented = true;
          },
          stopPropagation: () => {},
          stopImmediatePropagation: () => {},
        } as unknown as KeyboardEvent;
        keydownListener?.(event);
        return prevented;
      };

      // Container was null at attach time and mounts asynchronously later (mobile Vaul drawer).
      current = lateContainer;
      assert.equal(pressEscape(), false, "portaled Select/menu must keep Escape blocked");
      assert.equal(backed, 0);

      overlayPresent = false;
      assert.equal(pressEscape(), true, "Escape should close the dialog once overlay is gone");
      assert.equal(backed, 1);
      dispose();
      assert.equal(keydownListener, null);
    } finally {
      globals.window = originalWindow;
      globals.document = originalDocument;
    }
  });
});

describe("Steward frontend bundle boundaries", () => {
  it("keeps dist/app.js below 80 KB with zero runtime Zod and splits @dotcraft/avatar into a lazy chunk", (t) => {
    const appPath = path.join(DIST_DIR, "app.js");
    if (!existsSync(appPath)) {
      t.skip("dist/app.js not built (run `bb plugin build .` locally)");
      return;
    }
    const appSize = statSync(appPath).size;
    assert.ok(
      appSize < 80 * 1024,
      `dist/app.js must stay < 80 KB, got ${appSize} bytes`,
    );

    const appContent = readFileSync(appPath, "utf8");
    for (const marker of FORBIDDEN_ZOD_MARKERS) {
      assert.equal(
        appContent.includes(marker),
        false,
        `dist/app.js must not contain runtime Zod marker "${marker}"`,
      );
    }
    assert.equal(
      appContent.includes("dca-robot"),
      false,
      "@dotcraft/avatar runtime must not be inlined into dist/app.js",
    );

    assert.equal(existsSync(CHUNKS_DIR), true, "dist/chunks must exist after build");
    const chunkFiles = readdirSync(CHUNKS_DIR).filter((name) => name.endsWith(".js"));
    assert.ok(chunkFiles.length > 0, "expected lazy JS chunks");
    const dotcraftChunks = chunkFiles.filter((name) => {
      const content = readFileSync(path.join(CHUNKS_DIR, name), "utf8");
      return content.includes("dca-robot") || content.includes("dca-rig");
    });
    assert.ok(
      dotcraftChunks.length > 0,
      "expected @dotcraft/avatar renderer to live in a lazy dist/chunks/*.js chunk",
    );
    for (const chunk of dotcraftChunks) {
      const content = readFileSync(path.join(CHUNKS_DIR, chunk), "utf8");
      for (const marker of FORBIDDEN_ZOD_MARKERS) {
        assert.equal(
          content.includes(marker),
          false,
          `Lazy chunk ${chunk} must not contain runtime Zod marker "${marker}"`,
        );
      }
    }
  });
});
