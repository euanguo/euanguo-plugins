import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  ComposerAttachment,
  ComposerDraftReplacement,
  ComposerDraftSnapshot,
} from "@get-bb/plugin-sdk/app";
import {
  MAX_MARKUP_UPLOAD_BYTES,
  addMarkupToComposerDraft,
  formatMarkupQuote,
  mergeAttachmentsDedupe,
  type MarkupUploadBlobInput,
  type UploadMarkupAttachment,
} from "../lib/add-to-chat.ts";
import {
  canonicalPathFromUrl,
  countGifFrames,
  detectImageMimeType,
  fileNameFromUrl,
  fingerprintImage,
  isAnimatedGifBytes,
} from "../lib/browser-fingerprint.ts";
import { LOCAL_STORAGE_DRAFT_KEY } from "../lib/constants.ts";
import {
  DEFAULT_MAX_DRAFTS,
  createDraftCache,
  findDraftForImage,
  rekeyDraft,
  resolveDraftKey,
  type DraftStorageAdapter,
} from "../lib/draft-cache.ts";
import {
  baseLayerObjectFilter,
  canReuseOriginalLayeredBase,
  copyImageBlobToClipboard,
  ensurePngBlob,
  exportLayeredImages,
  extractNormalizedItemsFromCanvas,
  overlayLayerObjectFilter,
} from "../lib/export-markup.ts";
import type {
  MarkupDraftEntry,
  NormalizedAnnotationItem,
} from "../lib/types.ts";

function makeItem(
  overrides: Partial<NormalizedAnnotationItem> = {},
): NormalizedAnnotationItem {
  return {
    id: "item-1",
    order: 0,
    kind: "comment",
    x: 0.5,
    y: 0.5,
    w: 0.2,
    h: 0.1,
    color: "#ff0000",
    text: null,
    ...overrides,
  };
}

function makeDraft(
  overrides: Partial<MarkupDraftEntry> = {},
): MarkupDraftEntry {
  return {
    draftKey: "sha256:default",
    projectId: null,
    threadId: null,
    scopeKey: null,
    assetKey: "sha256:default",
    fileName: "hero.png",
    imageSrc: "https://example.com/images/hero.png",
    editorStateJson: { version: "6.0.0", objects: [] },
    items: [makeItem({ text: "整体对齐" })],
    updatedAt: 100,
    ...overrides,
  };
}

function makeAttachment(path: string): ComposerAttachment {
  const name = path.split("/").pop() ?? "image.png";
  return {
    type: "localImage",
    path,
    name,
    mimeType: "image/png",
    sourceProjectId: "proj_sample0001",
  };
}

function createMemoryStorage(): DraftStorageAdapter & {
  values: Map<string, string>;
} {
  const values = new Map<string, string>();
  return {
    values,
    getItem(key) {
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
    removeItem(key) {
      values.delete(key);
    },
  };
}

function createQuotaStorage(maxChars: number): DraftStorageAdapter & {
  values: Map<string, string>;
  rejectedWrites: number;
} {
  const values = new Map<string, string>();
  let rejectedWrites = 0;
  return {
    values,
    get rejectedWrites() {
      return rejectedWrites;
    },
    getItem(key) {
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      if (value.length > maxChars) {
        rejectedWrites += 1;
        const error = new Error("quota exceeded");
        error.name = "QuotaExceededError";
        throw error;
      }
      values.set(key, value);
    },
    removeItem(key) {
      values.delete(key);
    },
  };
}

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function makeGifBytes(frameCount: number): Uint8Array {
  const bytes: number[] = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, // 1x1, no GCT
  ];
  for (let frame = 0; frame < frameCount; frame += 1) {
    if (frameCount > 1) {
      bytes.push(
        0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00,
      );
    }
    bytes.push(
      0x2c,
      0x00, 0x00, 0x00, 0x00,
      0x01, 0x00, 0x01, 0x00,
      0x00,
      0x02,
      0x02, 0x4c, 0x01,
      0x00,
    );
  }
  bytes.push(0x3b);
  return new Uint8Array(bytes);
}

describe("formatMarkupQuote", () => {
  it("formats numbered items, aliases, and positions without duplicating blockquote markers", () => {
    const quote = formatMarkupQuote({
      fileName: "hero-v2.png",
      aliases: ["hero-v2.png", "a.png", "a.png"],
      matchKind: "none",
      items: [
        makeItem({
          order: 2,
          kind: "step",
          x: 0.8,
          y: 0.2,
          w: 0.05,
          h: 0.05,
          text: "1",
        }),
        makeItem({
          order: 0,
          kind: "comment",
          x: 0.5,
          y: 0.5,
          text: "订单通知按钮偏移",
        }),
        makeItem({
          order: 1,
          kind: "circle",
          x: 0.25,
          y: 0.3,
          w: 0.1,
          h: 0.1,
          text: null,
        }),
      ],
      outputMode: "composited",
    });

    assert.ok(
      quote.startsWith("图片批注（hero-v2.png，曾用名：a.png）"),
      quote,
    );
    assert.match(quote, /1\. \[备注\] 订单通知按钮偏移/u);
    assert.match(quote, /2\. \[圆\/椭圆标记\] \(25%, 30%\)/u);
    assert.match(quote, /3\. \[步骤\] 1/u);
    assert.doesNotMatch(quote, /已附原图与透明标注层/u);
    assert.equal(quote.includes("> "), false);
  });

  it("adds layered guidance, user notes, and match-kind notes", () => {
    const quote = formatMarkupQuote({
      fileName: "hero.png",
      aliases: ["hero-old.png"],
      matchKind: "similar",
      items: [
        makeItem({
          kind: "arrow",
          x: 0.4,
          y: 0.6,
          text: null,
        }),
      ],
      outputMode: "layered",
      userNote: "先看右上角\n再看底部",
    });

    assert.ok(quote.startsWith("图片批注（hero.png，曾用名：hero-old.png）"));
    assert.ok(quote.includes("整体备注：先看右上角\n再看底部"));
    assert.ok(quote.includes("批注由相似历史图片迁移"));
    assert.ok(quote.includes("1. [箭头] (40%, 60%)"));
    assert.ok(
      quote.includes(
        "已附原图与透明标注层，红圈/箭头仅指示位置，请不要将其保留在最终输出中",
      ),
    );
  });

  it("falls back when there are no items and notes weak bindings", () => {
    const quote = formatMarkupQuote({
      fileName: null,
      aliases: ["old-name.png"],
      matchKind: "weak_url",
      items: [],
      outputMode: "composited",
    });

    assert.ok(quote.startsWith("图片批注（old-name.png）"));
    assert.ok(quote.includes("跨域受限，当前按 URL 弱绑定"));
    assert.ok(quote.includes("未添加具体标注。"));
  });
});

describe("mergeAttachmentsDedupe", () => {
  it("dedupes by path while preserving first-seen order and not mutating inputs", () => {
    const existing = [
      makeAttachment("/uploads/a.png"),
      makeAttachment("/uploads/b.png"),
    ];
    const additions = [
      makeAttachment("/uploads/b.png"),
      makeAttachment("/uploads/c.png"),
      makeAttachment("/uploads/a.png"),
      makeAttachment("/uploads/d.png"),
    ];
    const merged = mergeAttachmentsDedupe(existing, additions);

    assert.deepEqual(
      merged.map((attachment) => attachment.path),
      [
        "/uploads/a.png",
        "/uploads/b.png",
        "/uploads/c.png",
        "/uploads/d.png",
      ],
    );
    assert.equal(existing.length, 2);
    assert.equal(additions.length, 4);
  });
});

describe("addMarkupToComposerDraft", () => {
  it("uploads blobs, writes quote and attachments, focuses, and never submits", async () => {
    const existing = makeAttachment("/uploads/existing.png");
    const draft: ComposerDraftSnapshot = {
      text: "已有内容",
      mentions: [],
      attachments: [existing],
    };
    let replaced: ComposerDraftReplacement | null = null;
    let focused = false;
    let submitted = false;
    const composer = {
      replace(
        next:
          | ComposerDraftReplacement
          | ((current: ComposerDraftSnapshot) => ComposerDraftReplacement),
      ) {
        replaced =
          typeof next === "function" ? next(draft) : next;
      },
      focus() {
        focused = true;
      },
      submit() {
        submitted = true;
        return Promise.resolve();
      },
    };

    const uploads: Array<{
      projectId: string;
      fileName: string;
      mimeType: string;
      size: number;
    }> = [];
    const uploadAttachment: UploadMarkupAttachment = async (input) => {
      uploads.push({
        projectId: input.projectId,
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: input.blob.size,
      });
      return {
        path: `/uploads/${input.fileName}`,
        name: input.fileName,
        mimeType: input.mimeType,
        sizeBytes: input.blob.size,
      };
    };

    const blobs: MarkupUploadBlobInput[] = [
      {
        blob: new Blob(["original"], { type: "image/png" }),
        fileName: "hero.png",
        mimeType: "image/png",
      },
      {
        blob: new Blob(["overlay"], { type: "image/png" }),
        fileName: "hero-markup.png",
        mimeType: "image/png",
      },
    ];

    const attachments = await addMarkupToComposerDraft({
      composer,
      uploadAttachment,
      projectId: "proj_sample0001",
      fileName: "hero.png",
      quote: "图片批注（hero.png）\n1. [备注] 对齐",
      blobs,
    });

    assert.equal(uploads.length, 2);
    assert.deepEqual(uploads, [
      {
        projectId: "proj_sample0001",
        fileName: "hero.png",
        mimeType: "image/png",
        size: 8,
      },
      {
        projectId: "proj_sample0001",
        fileName: "hero-markup.png",
        mimeType: "image/png",
        size: 7,
      },
    ]);
    assert.deepEqual(
      attachments.map((attachment) => attachment.path),
      ["/uploads/hero.png", "/uploads/hero-markup.png"],
    );
    assert.ok(replaced, "composer.replace should be called");
    const nextDraft = replaced as ComposerDraftReplacement;
    assert.ok(nextDraft.text.startsWith("已有内容\n> 图片批注（hero.png）"));
    assert.ok(nextDraft.text.includes("> 1. [备注] 对齐"));
    assert.deepEqual(
      nextDraft.attachments?.map((attachment) => attachment.path),
      [
        "/uploads/existing.png",
        "/uploads/hero.png",
        "/uploads/hero-markup.png",
      ],
    );
    assert.equal(nextDraft.attachments?.[0]?.sourceProjectId, "proj_sample0001");
    assert.equal(focused, true);
    assert.equal(submitted, false);
  });

  it("supports raw Blob inputs and derives layered output names", async () => {
    const draft: ComposerDraftSnapshot = {
      text: "",
      mentions: [],
      attachments: [],
    };
    let replaced: ComposerDraftReplacement | null = null;
    const composer = {
      replace(
        next:
          | ComposerDraftReplacement
          | ((current: ComposerDraftSnapshot) => ComposerDraftReplacement),
      ) {
        replaced =
          typeof next === "function" ? next(draft) : next;
      },
      focus() {},
    };
    const uploadedNames: string[] = [];
    const uploadAttachment: UploadMarkupAttachment = async (input) => {
      uploadedNames.push(input.fileName);
      return {
        path: `/uploads/${input.fileName}`,
        name: input.fileName,
        mimeType: "image/png",
      };
    };

    const blobs: MarkupUploadBlobInput[] = [
      new Blob(["original"], { type: "image/png" }),
      new Blob(["overlay"], { type: "image/png" }),
    ];
    await addMarkupToComposerDraft({
      composer,
      uploadAttachment,
      projectId: "proj_sample0001",
      fileName: "hero.png",
      quote: "图片批注（hero.png）",
      blobs,
    });

    assert.deepEqual(uploadedNames, ["hero.png", "hero-markup.png"]);
    assert.ok(replaced);
    const nextDraft = replaced as ComposerDraftReplacement;
    assert.ok(nextDraft.text.startsWith("> 图片批注（hero.png）"));
    assert.equal(nextDraft.attachments?.length, 2);
  });

  it("validates every blob before uploading and never auto-submits", async () => {
    const draft: ComposerDraftSnapshot = {
      text: "",
      mentions: [],
      attachments: [],
    };
    let replaced = false;
    let focused = false;
    let submitted = false;
    const composer = {
      replace() {
        replaced = true;
      },
      focus() {
        focused = true;
      },
      submit() {
        submitted = true;
        return Promise.resolve();
      },
    };
    let uploadCalls = 0;
    const uploadAttachment: UploadMarkupAttachment = async (input) => {
      uploadCalls += 1;
      return {
        path: `/uploads/${input.fileName}`,
        name: input.fileName,
        mimeType: input.mimeType,
      };
    };

    await assert.rejects(
      () =>
        addMarkupToComposerDraft({
          composer,
          uploadAttachment,
          projectId: "proj_sample0001",
          fileName: "hero.png",
          quote: "图片批注（hero.png）",
          blobs: [
            new Blob(["original"], { type: "image/png" }),
            new Blob([], { type: "image/png" }),
          ],
        }),
      /为空/u,
    );
    assert.equal(uploadCalls, 0);
    assert.equal(replaced, false);
    assert.equal(submitted, false);

    const oversized = {
      size: MAX_MARKUP_UPLOAD_BYTES + 1,
      type: "image/png",
      arrayBuffer: async () => new ArrayBuffer(0),
    } as unknown as Blob;
    await assert.rejects(
      () =>
        addMarkupToComposerDraft({
          composer,
          uploadAttachment,
          projectId: "proj_sample0001",
          fileName: "hero.png",
          quote: "图片批注（hero.png）",
          blobs: [
            new Blob(["original"], { type: "image/png" }),
            { blob: oversized, fileName: "large.png" },
          ],
        }),
      /20 MiB/u,
    );
    assert.equal(uploadCalls, 0);
    assert.equal(submitted, false);

    await addMarkupToComposerDraft({
      composer,
      uploadAttachment,
      projectId: "proj_sample0001",
      fileName: "hero.png",
      quote: "图片批注（hero.png）",
      blobs: [new Blob(["markup"], { type: "image/png" })],
    });
    assert.equal(uploadCalls, 1);
    assert.equal(replaced, true);
    assert.equal(focused, true);
    assert.equal(submitted, false);
  });

  it("attaches images without inserting a blockquote when quote is empty", async () => {
    let draft: ComposerDraftSnapshot = {
      text: "原有内容",
      attachments: [],
      mentions: [],
    };
    let appendCalled = false;
    const composer = {
      replace(
        updater: (current: ComposerDraftSnapshot) => ComposerDraftSnapshot,
      ) {
        draft = updater(draft);
      },
      focus() {},
    };
    await addMarkupToComposerDraft({
      composer,
      uploadAttachment: async ({ fileName, mimeType }) => ({
        path: `.bb/attachments/${fileName}`,
        name: fileName,
        mimeType,
        sizeBytes: 6,
      }),
      projectId: "proj_sample0001",
      fileName: "hero.png",
      quote: "   ",
      blobs: [new Blob(["markup"], { type: "image/png" })],
      appendQuoteToDraft: () => {
        appendCalled = true;
        return draft;
      },
    });
    assert.equal(appendCalled, false);
    assert.equal(draft.text, "原有内容");
    assert.equal(draft.attachments.length, 1);
    assert.equal(draft.attachments[0]?.path, ".bb/attachments/hero-markup.png");
  });
});

describe("draft cache", () => {
  it("supports CRUD, persistence, and independent multi-image drafts", () => {
    const storage = createMemoryStorage();
    const cache = createDraftCache({ storage });
    const entryA = makeDraft({
      draftKey: "sha256:a",
      assetKey: "sha256:a",
      fileName: "a.png",
      imageSrc: "https://example.com/a.png",
      updatedAt: 100,
    });
    const entryB = makeDraft({
      draftKey: "sha256:b",
      assetKey: "sha256:b",
      fileName: "b.png",
      imageSrc: "https://example.com/b.png",
      updatedAt: 200,
    });
    cache.set(entryA);
    cache.set(entryB);

    assert.equal(cache.get("sha256:a")?.fileName, "a.png");
    assert.equal(cache.get("sha256:b")?.fileName, "b.png");
    assert.deepEqual(
      cache.list().map((entry) => entry.draftKey),
      ["sha256:b", "sha256:a"],
    );

    cache.set({
      ...entryA,
      updatedAt: 300,
      items: [makeItem({ text: "更新后的 A" })],
    });
    assert.equal(cache.get("sha256:a")?.items[0]?.text, "更新后的 A");
    assert.equal(cache.get("sha256:b")?.items[0]?.text, "整体对齐");

    const restored = createDraftCache({ storage });
    assert.deepEqual(
      restored.list().map((entry) => entry.draftKey),
      ["sha256:a", "sha256:b"],
    );

    cache.remove("sha256:b");
    assert.equal(cache.get("sha256:b"), undefined);
    cache.clear();
    assert.equal(cache.list().length, 0);
    assert.equal(storage.values.has(LOCAL_STORAGE_DRAFT_KEY), false);
  });

  it("caps stored drafts at 30 and evicts the oldest updatedAt entries", () => {
    const storage = createMemoryStorage();
    const cache = createDraftCache({ storage });
    for (let index = 0; index < 35; index += 1) {
      const key = `draft:${String(index).padStart(2, "0")}`;
      cache.set(
        makeDraft({
          draftKey: key,
          assetKey: key,
          fileName: `${key}.png`,
          imageSrc: `https://example.com/${key}.png`,
          updatedAt: 1_000 + index,
        }),
      );
    }

    assert.equal(DEFAULT_MAX_DRAFTS, 30);
    assert.equal(cache.list().length, 30);
    assert.equal(cache.get("draft:00"), undefined);
    assert.equal(cache.get("draft:04"), undefined);
    assert.equal(cache.get("draft:05")?.updatedAt, 1_005);
    assert.equal(cache.get("draft:34")?.updatedAt, 1_034);
    assert.equal(cache.list()[0]?.draftKey, "draft:34");

    const persisted = JSON.parse(
      storage.values.get(LOCAL_STORAGE_DRAFT_KEY) ?? "{}",
    ) as { entries?: MarkupDraftEntry[] };
    assert.equal(persisted.entries?.length, 30);
  });

  it("falls back to memory when injected storage throws", () => {
    const errors: string[] = [];
    const broken: DraftStorageAdapter = {
      getItem() {
        throw new Error("storage denied");
      },
      setItem() {
        throw new Error("quota exceeded");
      },
      removeItem() {
        throw new Error("storage denied");
      },
    };
    const cache = createDraftCache({
      storage: broken,
      onError: (message) => errors.push(message),
    });
    const entry = makeDraft({
      draftKey: "sha256:memory",
      assetKey: "sha256:memory",
      updatedAt: 42,
    });
    cache.set(entry);
    assert.equal(cache.get("sha256:memory")?.fileName, "hero.png");
    assert.equal(cache.list().length, 1);
    assert.ok(errors.length > 0);
    cache.remove("sha256:memory");
    assert.equal(cache.get("sha256:memory"), undefined);
  });

  it("resolves draft keys by priority and finds imageSrc fallback drafts", () => {
    assert.equal(
      resolveDraftKey({
        assetKey: "sha256:a",
        weakUrlKey: "https://example.com/a.png",
        canonicalPath: "/images/a.png",
        imageSrc: "blob:a",
      }),
      "sha256:a",
    );
    assert.equal(
      resolveDraftKey({
        weakUrlKey: "https://example.com/a.png",
        canonicalPath: "/images/a.png",
        imageSrc: "blob:a",
      }),
      "https://example.com/a.png",
    );
    assert.equal(
      resolveDraftKey({
        canonicalPath: "/images/a.png",
        imageSrc: "blob:a",
      }),
      "/images/a.png",
    );
    assert.equal(resolveDraftKey({ imageSrc: "blob:a" }), "blob:a");

    const cache = createDraftCache({ storage: createMemoryStorage() });
    cache.set(
      makeDraft({
        draftKey: "https://example.com/old.png",
        assetKey: null,
        imageSrc: "https://example.com/old.png",
      }),
    );
    const found = findDraftForImage(cache, {
      assetKey: "sha256:new",
      weakUrlKey: "https://example.com/old.png",
      canonicalPath: "/images/old.png",
      imageSrc: "https://example.com/old.png",
    });
    assert.equal(found?.draftKey, "https://example.com/old.png");
  });

  it("isolates drafts by projectId and by threadId in thread scope", () => {
    const storage = createMemoryStorage();
    const cache = createDraftCache({ storage });
    const projectAKey = resolveDraftKey({
      assetKey: "sha256:shared",
      projectId: "proj_sample0001",
      threadId: "thr_a",
      scope: "project",
    });
    const projectBKey = resolveDraftKey({
      assetKey: "sha256:shared",
      projectId: "proj_sample0002",
      threadId: "thr_a",
      scope: "project",
    });
    const threadAKey = resolveDraftKey({
      assetKey: "sha256:shared",
      projectId: "proj_sample0001",
      threadId: "thr_a",
      scope: "thread",
    });
    const threadBKey = resolveDraftKey({
      assetKey: "sha256:shared",
      projectId: "proj_sample0001",
      threadId: "thr_b",
      scope: "thread",
    });
    assert.notEqual(projectAKey, projectBKey);
    assert.notEqual(threadAKey, threadBKey);
    assert.notEqual(projectAKey, threadAKey);

    cache.set(
      makeDraft({
        draftKey: projectAKey,
        projectId: "proj_sample0001",
        threadId: "thr_a",
        scopeKey: "proj::sha256:shared",
        assetKey: "sha256:shared",
        fileName: "project-a.png",
        updatedAt: 100,
      }),
    );
    cache.set(
      makeDraft({
        draftKey: threadAKey,
        projectId: "proj_sample0001",
        threadId: "thr_a",
        scopeKey: "thr:thr_a::sha256:shared",
        assetKey: "sha256:shared",
        fileName: "thread-a.png",
        updatedAt: 200,
      }),
    );
    cache.set(
      makeDraft({
        draftKey: threadBKey,
        projectId: "proj_sample0001",
        threadId: "thr_b",
        scopeKey: "thr:thr_b::sha256:shared",
        assetKey: "sha256:shared",
        fileName: "thread-b.png",
        updatedAt: 300,
      }),
    );

    const foundForProjectB = findDraftForImage(cache, {
      assetKey: "sha256:shared",
      projectId: "proj_sample0002",
      threadId: "thr_a",
      scope: "project",
    });
    assert.equal(foundForProjectB, null);

    const foundForThreadA = findDraftForImage(cache, {
      assetKey: "sha256:shared",
      projectId: "proj_sample0001",
      threadId: "thr_a",
      scope: "thread",
    });
    assert.equal(foundForThreadA?.fileName, "thread-a.png");

    const foundForThreadB = findDraftForImage(cache, {
      assetKey: "sha256:shared",
      projectId: "proj_sample0001",
      threadId: "thr_b",
      scope: "thread",
    });
    assert.equal(foundForThreadB?.fileName, "thread-b.png");

    const foundProjectScopeSameThread = findDraftForImage(cache, {
      assetKey: "sha256:shared",
      projectId: "proj_sample0001",
      threadId: "thr_a",
      scope: "project",
    });
    assert.equal(foundProjectScopeSameThread?.fileName, "project-a.png");
  });

  it("finds a weak-key draft by strong assetKey and rekeys it", () => {
    const storage = createMemoryStorage();
    const cache = createDraftCache({ storage });
    const weakKey = resolveDraftKey({
      weakUrlKey: "https://example.com/images/hero.png",
      imageSrc: "https://example.com/images/hero.png",
      projectId: "proj_sample0001",
      scope: "project",
    });
    cache.set(
      makeDraft({
        draftKey: weakKey,
        projectId: "proj_sample0001",
        assetKey: null,
        fileName: "hero.png",
        updatedAt: 100,
      }),
    );

    const foundByAssetKey = findDraftForImage(cache, {
      assetKey: "sha256:" + "a".repeat(64),
      weakUrlKey: "https://example.com/images/hero.png",
      imageSrc: "https://example.com/images/hero.png",
      projectId: "proj_sample0001",
      scope: "project",
    });
    assert.equal(foundByAssetKey?.draftKey, weakKey);

    const strongKey = resolveDraftKey({
      assetKey: "sha256:" + "a".repeat(64),
      weakUrlKey: "https://example.com/images/hero.png",
      projectId: "proj_sample0001",
      scope: "project",
    });
    const rekeyed = rekeyDraft(cache, weakKey, {
      ...foundByAssetKey!,
      draftKey: strongKey,
      assetKey: "sha256:" + "a".repeat(64),
      updatedAt: 200,
    });
    assert.equal(rekeyed?.draftKey, strongKey);
    assert.equal(cache.get(weakKey), undefined);
    assert.equal(
      findDraftForImage(cache, {
        assetKey: "sha256:" + "a".repeat(64),
        projectId: "proj_sample0001",
        scope: "project",
      })?.draftKey,
      strongKey,
    );

    // Even if a legacy draft key still points at a weak URL, matching
    // entry.assetKey must locate it once the strong hash is known.
    const legacyKey = resolveDraftKey({
      weakUrlKey: "https://example.com/images/legacy.png",
      projectId: "proj_sample0001",
      scope: "project",
    });
    const strongHash = "sha256:" + "b".repeat(64);
    cache.set(
      makeDraft({
        draftKey: legacyKey,
        projectId: "proj_sample0001",
        assetKey: strongHash,
        imageSrc: "https://example.com/images/legacy.png",
        updatedAt: 300,
      }),
    );
    assert.equal(
      findDraftForImage(cache, {
        assetKey: strongHash,
        projectId: "proj_sample0001",
        scope: "project",
      })?.draftKey,
      legacyKey,
    );
  });

  it("evicts the oldest drafts one by one on quota errors and retries", () => {
    const storage = createQuotaStorage(2_600);
    const errors: string[] = [];
    const cache = createDraftCache({
      storage,
      onError: (message) => errors.push(message),
    });
    const padding = "x".repeat(420);
    for (let index = 0; index < 10; index += 1) {
      const key = `sha256:quota-${index}`;
      cache.set(
        makeDraft({
          draftKey: key,
          assetKey: key,
          imageSrc: `https://example.com/${key}.png`,
          editorStateJson: { version: "6.0.0", padding },
          updatedAt: 1_000 + index,
        }),
      );
    }

    assert.ok(storage.rejectedWrites > 0);
    assert.deepEqual(errors, []);
    const persisted = JSON.parse(
      storage.values.get(LOCAL_STORAGE_DRAFT_KEY) ?? "{}",
    ) as { entries?: MarkupDraftEntry[] };
    const keys = new Set(
      (persisted.entries ?? []).map((entry) => entry.draftKey),
    );
    assert.ok(keys.size > 0);
    assert.ok(keys.size < 10);
    assert.equal(keys.has("sha256:quota-9"), true);
    assert.equal(keys.has("sha256:quota-0"), false);
    assert.equal(cache.list().length, keys.size);
  });

  it("merges concurrent instances and syncs cross-tab storage events", () => {
    const storage = createMemoryStorage();
    const cacheA = createDraftCache({ storage });
    const cacheB = createDraftCache({ storage });
    cacheA.set(
      makeDraft({
        draftKey: "sha256:instance-a",
        assetKey: "sha256:instance-a",
        projectId: "proj_sample0001",
        updatedAt: 100,
      }),
    );
    cacheB.set(
      makeDraft({
        draftKey: "sha256:instance-b",
        assetKey: "sha256:instance-b",
        projectId: "proj_sample0001",
        updatedAt: 200,
      }),
    );
    cacheA.set(
      makeDraft({
        draftKey: "sha256:instance-a",
        assetKey: "sha256:instance-a",
        projectId: "proj_sample0001",
        updatedAt: 300,
        items: [makeItem({ text: "A 的新版本" })],
      }),
    );

    const merged = createDraftCache({ storage }).list();
    assert.deepEqual(
      merged.map((entry) => entry.draftKey),
      ["sha256:instance-a", "sha256:instance-b"],
    );
    assert.equal(merged[0]?.items[0]?.text, "A 的新版本");

    const eventTarget = new EventTarget();
    const cacheC = createDraftCache({
      storage,
      storageEventTarget: eventTarget,
    });
    cacheA.set(
      makeDraft({
        draftKey: "sha256:from-a",
        assetKey: "sha256:from-a",
        projectId: "proj_sample0001",
        updatedAt: 400,
      }),
    );
    eventTarget.dispatchEvent(new Event("storage"));
    assert.ok(cacheC.get("sha256:from-a"));
    cacheC.dispose();
  });
});

describe("export markup primitives", () => {
  it("normalizes serialized fabric objects and ignores transient helpers", () => {
    const serialized = {
      objects: [
        {
          id: "circle-1",
          shapeType: "circle",
          left: 100,
          top: 50,
          width: 100,
          height: 100,
          scaleX: 1,
          scaleY: 1,
          stroke: "#ff0000",
        },
        {
          id: "blur-helper",
          shapeType: "blur_inner_part",
          left: 0,
          top: 0,
          width: 40,
          height: 40,
        },
        {
          id: "arrow-head",
          shapeType: "advanced_arrow_head",
          left: 0,
          top: 0,
          width: 10,
          height: 10,
          excludeFromExport: true,
        },
        {
          id: "crop-1",
          shapeType: "crop_rectangle",
          left: 0,
          top: 0,
          width: 100,
          height: 100,
        },
        {
          id: "step-1",
          shapeType: "steps_creator",
          left: 20,
          top: 40,
          width: 30,
          height: 30,
          scaleX: 1,
          scaleY: 1,
          fill: "#ff0000",
          objects: [{ shapeType: "text_steps_creator", text: "1" }],
        },
        {
          id: "comment-1",
          shapeType: "comment_box",
          left: 300,
          top: 200,
          width: 100,
          height: 60,
          scaleX: 1,
          scaleY: 1,
          fill: "#ff0000",
          stroke: "#0386b5",
          test: { text: "看这里", fill: "#ffffff" },
        },
      ],
    };

    const items = extractNormalizedItemsFromCanvas(
      serialized,
      1000,
      500,
    );
    assert.deepEqual(
      items.map((item) => item.kind),
      ["circle", "step", "comment"],
    );
    assert.deepEqual(items[0], {
      id: "circle-1",
      order: 0,
      kind: "circle",
      x: 0.15,
      y: 0.2,
      w: 0.1,
      h: 0.2,
      color: "#ff0000",
      text: null,
    });
    assert.equal(items[1]?.text, "1");
    assert.equal(items[1]?.x, 0.035);
    assert.equal(items[1]?.y, 0.11);
    assert.equal(items[2]?.text, "看这里");
    assert.equal(items[2]?.color, "#ff0000");
    assert.equal(items[2]?.x, 0.35);
    assert.equal(items[2]?.y, 0.46);
  });

  it("safely reports clipboard unavailability", async () => {
    const copied = await copyImageBlobToClipboard(
      new Blob(["png"], { type: "image/png" }),
    );
    assert.equal(copied, false);
  });

  it("validates real PNG bytes instead of trusting blob.type", async () => {
    const relabeled = await ensurePngBlob(
      new Blob([PNG_BYTES], { type: "application/octet-stream" }),
    );
    assert.equal(relabeled.type, "image/png");
    assert.equal((await relabeled.arrayBuffer()).byteLength, PNG_BYTES.byteLength);

    await assert.rejects(
      () =>
        ensurePngBlob(
          new Blob(["<html>login</html>"], {
            type: "image/png",
          }),
        ),
      /PNG/u,
    );
  });

  it("filters overlay helpers and bakes blur patches into the base layer", () => {
    const blurPatch = { shapeType: "blur_inner_part", visible: true };
    const blurRect = { shapeType: "blur", visible: true };
    const circle = { shapeType: "circle", visible: true };
    const arrowHead = { shapeType: "advanced_arrow_head", visible: true };
    const cropHelper = { shapeType: "crop_rectangle", visible: true };
    const transient = { shapeType: "temp_line_path", transient: true };

    assert.equal(baseLayerObjectFilter(blurPatch), true);
    assert.equal(baseLayerObjectFilter(blurRect), false);
    assert.equal(baseLayerObjectFilter(circle), false);

    assert.equal(overlayLayerObjectFilter(blurPatch), false);
    assert.equal(overlayLayerObjectFilter(circle), true);
    assert.equal(overlayLayerObjectFilter(arrowHead), true);
    assert.equal(overlayLayerObjectFilter(cropHelper), false);
    assert.equal(overlayLayerObjectFilter(transient), false);
  });

  it("reuses original layered bytes only without geometry, filters, or blur", () => {
    const identityCanvas = {
      backgroundImage: {
        scaleX: 0.5,
        scaleY: 0.5,
        angle: 0,
        flipX: false,
        flipY: false,
        filters: [],
        fpFilters: {},
      },
      clipPath: undefined,
      backgroundColor: "",
      overlayColor: "",
      overlayImage: undefined,
      getObjects: () => [{ shapeType: "circle" }],
    } as unknown as Parameters<typeof canReuseOriginalLayeredBase>[0];
    const identityEditor = {
      getNaturalSize: () => ({ width: 2000, height: 1000 }),
      getOutputSize: () => ({ width: 2000, height: 1000 }),
      getOutputScale: () => ({ x: 1, y: 1 }),
    };
    assert.equal(
      canReuseOriginalLayeredBase(identityCanvas, identityEditor),
      true,
    );

    assert.equal(
      canReuseOriginalLayeredBase(
        {
          ...identityCanvas,
          getObjects: () => [{ shapeType: "blur_inner_part" }],
        } as unknown as typeof identityCanvas,
        identityEditor,
      ),
      false,
    );
    assert.equal(
      canReuseOriginalLayeredBase(
        {
          ...identityCanvas,
          clipPath: { left: 0, top: 0, width: 10, height: 10 },
        } as unknown as typeof identityCanvas,
        identityEditor,
      ),
      false,
    );
    assert.equal(
      canReuseOriginalLayeredBase(
        {
          ...identityCanvas,
          backgroundImage: {
            ...(identityCanvas.backgroundImage as object),
            angle: 90,
          },
        } as unknown as typeof identityCanvas,
        identityEditor,
      ),
      false,
    );
    assert.equal(
      canReuseOriginalLayeredBase(
        {
          ...identityCanvas,
          backgroundImage: {
            ...(identityCanvas.backgroundImage as object),
            filters: [{ type: "brightness" }],
          },
        } as unknown as typeof identityCanvas,
        identityEditor,
      ),
      false,
    );
  });

  it("exports layered geometry with blur baked in and restores upper ctx on failure", async () => {
    const blurPatch = { shapeType: "blur_inner_part", visible: true };
    const circle = { shapeType: "circle", visible: true };
    const cropHelper = { shapeType: "crop_rectangle", transient: true };
    const calls: Array<{
      multiplier: number;
      options: {
        left: number;
        top: number;
        width: number;
        height: number;
        filter: (object: unknown) => boolean;
      };
    }> = [];
    const upperCtx = { name: "upper-ctx" };
    const background = {
      scaleX: 0.5,
      scaleY: 0.5,
      angle: 0,
      flipX: false,
      flipY: false,
      filters: [],
      fpFilters: {},
    };
    let throwOnRender = false;
    const canvas = {
      width: 1000,
      height: 500,
      viewportTransform: [1, 0, 0, 1, 0, 0],
      enableRetinaScaling: true,
      skipControlsDrawing: false,
      backgroundImage: background,
      backgroundColor: "",
      overlayColor: "",
      overlayImage: undefined,
      clipPath: undefined,
      elements: {
        upper: {
          ctx: upperCtx as unknown,
          el: { isConnected: true, getContext: () => upperCtx },
        },
      },
      getObjects: () => [blurPatch, circle, cropHelper],
      setViewportTransform(transform: number[]) {
        this.viewportTransform = [...transform];
      },
      calcViewportBoundaries() {},
      requestRenderAll() {},
      toCanvasElement(
        multiplier: number,
        options: (typeof calls)[number]["options"],
      ) {
        calls.push({ multiplier, options });
        if (throwOnRender) throw new Error("render failed");
        return {
          width: Math.round(options.width * multiplier),
          height: Math.round(options.height * multiplier),
          toBlob(
            callback: (blob: Blob | null) => void,
            type: string,
          ) {
            callback(new Blob([PNG_BYTES], { type }));
          },
        } as unknown as HTMLCanvasElement;
      },
    };
    const editor = {
      canvas: canvas as never,
      exportImage: async () =>
        new Blob([PNG_BYTES], { type: "image/png" }),
      getNaturalSize: () => ({ width: 2000, height: 1000 }),
      getOutputSize: () => ({ width: 2000, height: 1000 }),
      getOutputScale: () => ({ x: 1, y: 1 }),
      getSceneSize: () => ({ width: 1000, height: 500 }),
    };

    const layered = await exportLayeredImages(editor, {
      originalSource: new Blob([PNG_BYTES], { type: "image/png" }),
    });
    assert.ok(layered);
    assert.equal(layered.baseMode, "processed");
    assert.equal(layered.base.type, "image/png");
    assert.equal(layered.overlay.type, "image/png");
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.multiplier, calls[1]?.multiplier);
    assert.deepEqual(
      {
        left: calls[0]?.options.left,
        top: calls[0]?.options.top,
        width: calls[0]?.options.width,
        height: calls[0]?.options.height,
      },
      {
        left: calls[1]?.options.left,
        top: calls[1]?.options.top,
        width: calls[1]?.options.width,
        height: calls[1]?.options.height,
      },
    );
    assert.equal(calls[0]?.options.filter(blurPatch), false);
    assert.equal(calls[0]?.options.filter(circle), true);
    assert.equal(calls[1]?.options.filter(blurPatch), true);
    assert.equal(calls[1]?.options.filter(circle), false);
    assert.equal(canvas.backgroundImage, background);
    assert.deepEqual(canvas.viewportTransform, [1, 0, 0, 1, 0, 0]);

    // A throw inside Fabric's toCanvasElement must not leave upper.ctx unset.
    calls.length = 0;
    throwOnRender = true;
    canvas.elements.upper.ctx = undefined as unknown;
    const failed = await exportLayeredImages(editor, {
      originalSource: new Blob([PNG_BYTES], { type: "image/png" }),
    });
    assert.equal(failed, null);
    assert.equal(canvas.elements.upper.ctx, upperCtx);
    assert.equal(canvas.backgroundImage, background);
    assert.deepEqual(canvas.viewportTransform, [1, 0, 0, 1, 0, 0]);
  });

  it("reuses verified original bytes for unmodified layered exports", async () => {
    const calls: unknown[] = [];
    const background = {
      scaleX: 0.5,
      scaleY: 0.5,
      angle: 0,
      flipX: false,
      flipY: false,
      filters: [],
      fpFilters: {},
    };
    const canvas = {
      width: 1000,
      height: 500,
      viewportTransform: [1, 0, 0, 1, 0, 0],
      enableRetinaScaling: true,
      backgroundImage: background,
      backgroundColor: "",
      overlayColor: "",
      overlayImage: undefined,
      clipPath: undefined,
      elements: {
        upper: {
          ctx: {},
          el: { isConnected: true, getContext: () => ({}) },
        },
      },
      getObjects: () => [{ shapeType: "circle" }],
      setViewportTransform(transform: number[]) {
        this.viewportTransform = [...transform];
      },
      calcViewportBoundaries() {},
      requestRenderAll() {},
      toCanvasElement(multiplier: number, options: { width: number; height: number }) {
        calls.push({ multiplier, options });
        return {
          width: Math.round(options.width * multiplier),
          height: Math.round(options.height * multiplier),
          toBlob(cb: (blob: Blob | null) => void, type: string) {
            cb(new Blob([PNG_BYTES], { type }));
          },
        };
      },
    };
    const editor = {
      canvas: canvas as never,
      exportImage: async () =>
        new Blob([PNG_BYTES], { type: "image/png" }),
      getNaturalSize: () => ({ width: 2000, height: 1000 }),
      getOutputSize: () => ({ width: 2000, height: 1000 }),
      getOutputScale: () => ({ x: 1, y: 1 }),
      getSceneSize: () => ({ width: 1000, height: 500 }),
    };
    const original = new Blob([PNG_BYTES], { type: "image/png" });
    const layered = await exportLayeredImages(editor, {
      originalSource: original,
    });
    assert.ok(layered);
    assert.equal(layered.baseMode, "original");
    assert.equal(calls.length, 1);
    assert.equal(layered.base.size, PNG_BYTES.byteLength);
  });
});

describe("magic bytes and URL helpers", () => {
  it("detects PNG, JPEG, GIF, WebP, and SVG from bytes and rejects HTML", () => {
    assert.equal(detectImageMimeType(PNG_BYTES), "image/png");
    assert.equal(
      detectImageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])),
      "image/jpeg",
    );
    assert.equal(detectImageMimeType(makeGifBytes(1)), "image/gif");
    const encoder = new TextEncoder();
    assert.equal(
      detectImageMimeType(
        new Uint8Array([
          ...encoder.encode("RIFF"),
          0, 0, 0, 0,
          ...encoder.encode("WEBP"),
        ]),
      ),
      "image/webp",
    );
    assert.equal(
      detectImageMimeType(
        encoder.encode(
          '<?xml version="1.0"?><!-- comment --><svg xmlns="http://www.w3.org/2000/svg"><rect /></svg>',
        ),
      ),
      "image/svg+xml",
    );
    assert.equal(
      detectImageMimeType(
        encoder.encode(
          "<!doctype html><html><body><svg></svg></body></html>",
        ),
      ),
      null,
    );
  });

  it("counts GIF frames for conservative animated-GIF detection", () => {
    assert.equal(countGifFrames(makeGifBytes(1)), 1);
    assert.equal(countGifFrames(makeGifBytes(3)), 3);
    assert.equal(isAnimatedGifBytes(makeGifBytes(1)), false);
    assert.equal(isAnimatedGifBytes(makeGifBytes(2)), true);
  });

  it("extracts filenames and distinct canonical paths from path query params", () => {
    const urlA =
      "https://example.com/attachments/content?path=images/a.png&token=abc";
    const urlB =
      "https://example.com/attachments/content?path=images/b.png&token=abc";
    assert.equal(fileNameFromUrl(urlA), "a.png");
    assert.equal(fileNameFromUrl(urlB), "b.png");
    const pathA = canonicalPathFromUrl(urlA);
    const pathB = canonicalPathFromUrl(urlB);
    assert.ok(pathA);
    assert.ok(pathB);
    assert.notEqual(pathA, pathB);
    assert.equal(
      canonicalPathFromUrl(
        "https://example.com/images/hero.png?token=abc",
      ),
      null,
    );
  });
});

describe("browser fingerprinting", () => {
  function makeFakeImage(src: string): HTMLImageElement {
    return {
      currentSrc: src,
      src,
      alt: "anim.gif",
      className: "",
      naturalWidth: 10,
      naturalHeight: 10,
      width: 10,
      height: 10,
      complete: true,
      getAttribute: () => null,
      closest: () => null,
    } as unknown as HTMLImageElement;
  }

  it("conservatively degrades animated GIFs without a frame timestamp", async () => {
    const originalFetch = globalThis.fetch;
    const originalWindow = (globalThis as { window?: unknown }).window;
    try {
      (globalThis as { window?: unknown }).window = {
        location: { href: "https://example.com/app" },
      };
      let capturedInit: RequestInit | undefined;
      globalThis.fetch = (async (
        _input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        capturedInit = init;
        const gifBytes = makeGifBytes(2);
        const buffer = new ArrayBuffer(gifBytes.byteLength);
        new Uint8Array(buffer).set(gifBytes);
        return new Response(buffer, {
          status: 200,
          headers: { "content-type": "image/gif" },
        });
      }) as typeof fetch;

      const result = await fingerprintImage({
        img: makeFakeImage("https://example.com/anim.gif"),
      });
      assert.equal(capturedInit?.credentials, "same-origin");
      assert.equal(result.mimeType, "image/gif");
      assert.equal(result.isAnimatedGif, true);
      assert.equal(result.frameTimestampDegraded, true);
      assert.match(result.frameDegradedReason ?? "", /dHash/u);
      assert.equal(result.dHash, null);
      assert.match(result.contentHash ?? "", /^[a-f0-9]{64}$/u);
      assert.equal(result.safeBlob?.type, "image/gif");
      assert.equal(result.editorSrc, result.safeBlob);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    }
  });

  it("rejects a 200 HTML login page instead of treating it as image bytes", async () => {
    const originalFetch = globalThis.fetch;
    const originalWindow = (globalThis as { window?: unknown }).window;
    try {
      delete (globalThis as { window?: unknown }).window;
      let capturedInit: RequestInit | undefined;
      globalThis.fetch = (async (
        _input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        capturedInit = init;
        return new Response(
          "<!doctype html><html><body>Sign in</body></html>",
          {
            status: 200,
            headers: { "content-type": "text/html" },
          },
        );
      }) as typeof fetch;

      const src = "https://cdn.example.com/private/image.png";
      const result = await fingerprintImage({
        img: makeFakeImage(src),
      });
      assert.equal(capturedInit?.credentials, "omit");
      assert.equal(result.safeBlob, null);
      assert.equal(result.contentHash, null);
      assert.equal(result.editorSrc, src);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    }
  });
});
